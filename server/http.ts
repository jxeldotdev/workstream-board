import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { Board } from "./board.ts";
import { isForeign, isOwnPage, refusal } from "./guard.ts";
import { imageType } from "./image.ts";
import { feed } from "./feed.ts";
import { Live } from "./live.ts";
import type { Machines } from "./machines.ts";
import type { Messages } from "./messages/api.ts";
import { outputEntry, OutputFailure, outputPage } from "./output.ts";
import type { Built, ShotSource } from "./snapshot.ts";
import { planBytes } from "./plans.ts";
import { serveApp } from "./static.ts";
import { storyPage } from "./story.ts";
import { readLine } from "./tail.ts";
import { blocks } from "./records.ts";
import type { OutputError } from "./types.ts";

const LOOPBACK = /^(?:127\.|::1$|::ffff:127\.)/;
const MAX_IMAGE = 30 * 1024 * 1024;
// Safari does not count a WebSocket to the same address as 'self', so that address is named too.
const policy = (sockets = "") => [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'",
  `connect-src 'self'${sockets}`, "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join("; ");
const CSP = policy();

export function serve(board: Board, version: string, machines: Machines, messages: Messages, owner: string | null): Server {
  const allowed = new Set(["localhost", "127.0.0.1", "[::1]"]);
  const live = new Live(board, machines, messages);

  const route = async (req: IncomingMessage, res: ServerResponse) => {
    const refused = refusal(req, allowed, owner);
    if (refused) return fail(res, 403, refused);
    const host = String(req.headers.host).toLowerCase(); // it passed the check above, so it holds only a name and a port
    if (!host.startsWith("[")) res.setHeader("Content-Security-Policy", policy(` ws://${host} wss://${host}`));
    const url = URL.canParse(req.url ?? "/", "http://localhost") ? new URL(req.url ?? "/", "http://localhost") : null;
    const writes = url?.pathname === "/api/messages"; // the only address that takes something
    if (req.method !== "GET" && !(writes && req.method === "POST")) {
      res.setHeader("Allow", writes ? "GET, POST" : "GET");
      return fail(res, 405, writes ? "Only GET and POST are allowed" : "Only GET is allowed");
    }
    const parts = url && decode(url.pathname);
    if (!parts) return fail(res, 400, "The address is not valid");
    if (parts[0] !== "api") return serveApp(`/${parts.join("/")}`, res);
    if (isForeign(req)) return fail(res, 403, "Another website cannot read this board");
    const [, kind, id, more, nn] = parts;
    const n = parts.length;
    if (kind === "health" && n === 2) return json(res, { app: "workstream-board", pid: process.pid, version, boot: machines.boot, summaries: board.summaries.health });
    if (kind === "messages" && n === 2) {
      const { status, body } = await messages.answer(req, url.searchParams.get("since"));
      if (status === 408 || status === 413) res.setHeader("Connection", "close"); // a part of the body can still be on its way
      return json(res, body, status);
    }
    // Another board asks with own=1. It never gets what this one read from other machines, so nothing goes in a circle.
    const own = url.searchParams.get("own") === "1";
    if (!own) machines.seen();
    if (kind === "snapshot" && n === 2) return json(res, own ? machines.own(await board.current()) : machines.all(await board.current()));
    if (kind === "events" && n === 2 && own) return live.old.open(req, res);
    if (kind === "live" && n === 2) return fail(res, 426, "This address answers only a WebSocket");
    const built = await board.current();
    const limit = Math.min(300, Math.max(1, Math.trunc(Number(url.searchParams.get("limit") ?? 100)) || 100));
    const storyLimit = url.searchParams.has("limit") ? limit : 50;
    const before = url.searchParams.get("before") ?? undefined;
    if (before !== undefined && (kind === "activity" || kind === "workstreams" || more === "story" || kind === "story") && !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(before)) return fail(res, 400, "This time is not valid");
    const mine = (event: "activity" | "story", ids: string[] | null) =>
      event === "story" ? storyPage(built, ids ?? built.story.keys(), storyLimit, before) : feed(built, ids ?? built.activity.keys(), limit, before);
    const far = own || n > 5 ? null : await machines.answer(built, parts, url.searchParams, kind === "story" || more === "story" ? storyLimit : limit, mine);
    if (far) return "json" in far ? json(res, far.json) : "image" in far ? sendImage(res, far.image) : fail(res, far.status, far.error, far.code);
    const only = own ? (url.searchParams.get("agents")?.split(",") ?? null) : null;
    if ((kind === "activity" || kind === "story") && n === 2) return json(res, mine(kind, only));
    if (kind === "agents" && more === "story" && n === 4 && built.transcripts.has(id)) return json(res, storyPage(built, [id], storyLimit, before));
    if (kind === "agents" && more === "output" && (n === 4 || n === 5)) return output(req, res, built, id, nn, url.searchParams);
    if (kind === "workstreams" && more === "activity" && n === 4) {
      const w = built.snapshot.workstreams.find((x) => x.id === id);
      if (w) return json(res, feed(built, w.agentIds, limit, before));
    }
    if (kind === "workstreams" && more === "story" && n === 4) {
      const w = built.snapshot.workstreams.find((x) => x.id === id);
      if (w) return json(res, storyPage(built, w.agentIds, storyLimit, before));
    }
    if (kind === "workstreams" && more === "docs" && n === 4) {
      const docs = await board.plans.docs(id);
      if (docs) return json(res, docs);
      if (built.snapshot.workstreams.some((w) => w.id === id)) return json(res, { version: "", docs: [] });
    }
    if (kind === "workstreams" && more === "tasks" && n === 5) {
      const task = await board.plans.task(id, nn);
      if (task) return json(res, task);
    }
    if (kind === "shots" && n === 3) {
      const source = built.shots.get(id);
      if (source?.far) {
        const opened = (await board.farPictures?.open(source.far)) ?? { status: 404, error: "Not found" };
        return "image" in opened ? sendImage(res, opened.image) : fail(res, opened.status, opened.error);
      }
      const image = source && (await readShot(source).catch(() => null));
      if (image) return sendImage(res, image);
    }
    return fail(res, 404, "Not found");
  };

  const server = createServer((req, res) => {
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("X-Frame-Options", "DENY");
    route(req, res).catch((error) => {
      // Without the query and the ids, which can hold private words.
      const place = (req.url ?? "").split("?")[0].split("/").slice(0, 3).join("/");
      console.error(`Workstream board: ${req.method} ${place} failed: ${error instanceof Error ? error.message : "unknown error"}`);
      if (res.headersSent) res.destroy();
      else fail(res, 500, "The server could not answer");
    });
  });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => {});
    const refused = refusal(req, allowed, owner) ?? (isForeign(req) || !isOwnPage(req) ? "Another website cannot read this board" : null);
    if (refused) return refuse(socket, "403 Forbidden", refused);
    const url = URL.canParse(req.url ?? "/", "http://localhost") ? new URL(req.url ?? "/", "http://localhost") : null;
    if (url?.pathname !== "/api/live") return refuse(socket, "404 Not Found", "Not found");
    live.open(req, socket, head, url.searchParams.get("own") === "1");
  });
  return server;
}

// The answer to a WebSocket that does not open.
function refuse(socket: Duplex, status: string, error: string): void {
  const body = `${JSON.stringify({ error })}\n`;
  socket.end(`HTTP/1.1 ${status}\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
}

// Output can hold more than a label can, so it goes only to this computer.
async function output(req: IncomingMessage, res: ServerResponse, built: Built, id: string, entry: string | undefined, query: URLSearchParams): Promise<void> {
  try {
    // A Unix socket has no address, and only programs on this computer can open it.
    const from = req.socket.remoteAddress;
    if (from !== undefined && !LOOPBACK.test(from)) throw new OutputFailure(403, "unreadable", "Output opens only on the computer that runs the board.");
    const transcript = built.transcripts.get(id);
    if (!transcript) throw new OutputFailure(404, "deleted", "This agent is not on the board any more.");
    const source = { ...transcript, agentId: id, hasShot: (s: string) => built.shots.has(s) };
    const wrong = new OutputFailure(400, "deleted", "The address of this output is not valid.");
    if (entry !== undefined) {
      const place = entry.match(/^(\d{1,15})-(\d{1,4})$/);
      if (!place) throw wrong;
      return json(res, await outputEntry(source, Number(place[1]), Number(place[2])));
    }
    const before = query.get("before");
    if (before !== null && !/^\d{1,15}$/.test(before)) throw wrong;
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(query.get("limit") ?? 50)) || 50));
    return json(res, await outputPage({ ...source, before: before === null ? null : Number(before), limit }));
  } catch (error) {
    if (error instanceof OutputFailure) return fail(res, error.status, error.message, error.code);
    return fail(res, 500, "The transcript of this agent cannot be read.", "unreadable");
  }
}

function decode(path: string): string[] | null {
  try {
    const parts = path.split("/").slice(1).map(decodeURIComponent);
    return parts.some((p) => p === ".." || p === "." || /[/\\\0]/.test(p)) ? null : parts;
  } catch {
    return null;
  }
}

function json(res: ServerResponse, value: unknown, status = 200): void {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": body.length });
  res.end(body);
}

function fail(res: ServerResponse, status: number, error: string, code?: OutputError["code"]): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(`${JSON.stringify({ error, code })}\n`);
}

// Reads one image that a snapshot listed: a plan file, or an image block on one transcript line.
async function readShot(s: ShotSource): Promise<Buffer | null> {
  if (s.plan !== undefined) return planBytes(s.plan, s.path);
  const record = JSON.parse(await readLine(s.path, s.offset as number, s.length as number));
  const images = blocks(record.message?.content)
    .filter((p) => p.type === "tool_result")
    .flatMap((p) => blocks(p.content).filter((b) => b.type === "image"));
  return Buffer.from(images[s.index as number].source.data, "base64");
}

function sendImage(res: ServerResponse, image: Buffer): void {
  const type = imageType(image);
  if (!type || image.length > MAX_IMAGE) return fail(res, 404, "Not found");
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "private, max-age=86400", "Content-Length": image.length });
  res.end(image);
}
