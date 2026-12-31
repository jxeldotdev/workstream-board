// Keeps the messages in an S3 bucket. An object holds up to 200 events and grows, so reading all needs few requests.
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { optional, type Store } from "../store.ts";
import type { Event } from "../types.ts";
import { logStore, type Piece } from "./files.ts";

const FULL = { events: 200, characters: 256 * 1024 }; // each new event sends its whole object again
const PATIENCE = 15_000; // milliseconds for one request
const FIRST = { "If-None-Match": "*" }; // write only if there is no such object
const LOST = [409, 412]; // another writer was first
const UNSURE = [429, 500, 502, 503, 504]; // the event may be stored or not, as when no answer comes

type Client = { fetch(url: string, init: RequestInit): Promise<Response> };
type Part = Piece & { etag: string };

export async function openS3(address: string): Promise<Store> {
  const { base, region } = place(address);
  const { AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey, AWS_SESSION_TOKEN: sessionToken } = process.env;
  if (!accessKeyId || !secretAccessKey) {
    throw new Error("the messages in S3 need AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY. For a profile, run: eval \"$(aws configure export-credentials --format env)\"");
  }
  const { AwsClient } = await optional("aws4fetch");
  const client: Client = new AwsClient({ accessKeyId, secretAccessKey, sessionToken, region, service: "s3", retries: 3 });
  const url = (n: number) => `${base}/${String(n).padStart(9, "0")}.json`;
  let newest: { n: number; part: Part } | null = null; // the last part that was read or written, to ask only for changes

  async function put(to: string, body: string, only: Record<string, string>): Promise<Response | null> {
    const headers = { ...only, "Content-Type": "application/json", "X-Amz-Content-Sha256": createHash("sha256").update(body).digest("hex") };
    return client.fetch(to, { method: "PUT", body, headers, signal: AbortSignal.timeout(PATIENCE) }).catch(() => null);
  }

  // A server that ignores the conditions would lose messages without a word, so a new store tries them first.
  async function checkConditions(): Promise<boolean> {
    for (const [i, only] of [FIRST, FIRST, { "If-Match": '"0"' }].entries()) {
      const answer = await put(`${base}/check.json`, "{}", only);
      if (!answer || UNSURE.includes(answer.status)) return false;
      if (answer.ok && i > 0) throw new Error("this S3 server ignores If-None-Match or If-Match, so it cannot keep the messages");
      if (!answer.ok && !LOST.includes(answer.status)) return refuse(answer);
    }
    return true;
  }

  return logStore<Part>({
    async read(n) {
      const known = newest?.n === n ? newest.part : null;
      if (known?.full) return known;
      const answer = await client.fetch(url(n), { headers: known ? { "If-None-Match": known.etag } : {}, signal: AbortSignal.timeout(PATIENCE) });
      if (known && answer.status === 304) return known;
      if (answer.status === 404 && (await codeOf(answer.clone())) !== "NoSuchBucket") return null;
      if (!answer.ok) return refuse(answer);
      const part: Part = { ...((await answer.json()) as Piece), etag: answer.headers.get("etag") ?? "" };
      newest = { n, part };
      return part;
    },
    async write(n, event, old) {
      if (n === 1 && !old && !(await checkConditions())) return pause();
      const events: Event[] = [...(old?.events ?? []), event];
      const text = JSON.stringify(events);
      const full = events.length >= FULL.events || text.length >= FULL.characters;
      const answer = await put(url(n), `{"full":${full},"events":${text}}`, old ? { "If-Match": old.etag } : FIRST);
      if (answer?.ok) {
        const etag = answer.headers.get("etag");
        newest = etag ? { n, part: { full, events, etag } } : null;
        return true;
      }
      if (answer && ![...LOST, ...UNSURE].includes(answer.status)) return refuse(answer);
      return pause();
    },
  });
}

// Random, so that writers who met once do not meet again.
async function pause(): Promise<false> {
  await sleep(Math.random() * 150);
  return false;
}

// Amazon has the bucket in the name of the host. Other servers, and names with a dot, have it in the path.
function place(address: string): { base: string; region: string } {
  try {
    const { hostname: bucket, pathname, searchParams, username, password, port, hash } = new URL(address);
    const known = [...searchParams.keys()].every((k) => k === "region" || k === "endpoint");
    if (!/^[a-z0-9][a-z0-9.-]+$/.test(bucket) || username || password || port || hash || !known) throw new Error();
    const region = searchParams.get("region") || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1";
    const endpoint = searchParams.get("endpoint") || process.env.AWS_ENDPOINT_URL_S3 || process.env.AWS_ENDPOINT_URL;
    const host = new URL(endpoint || `https://s3.${region}.amazonaws.com`);
    if (!/^https?:$/.test(host.protocol) || host.username || host.password || host.search) throw new Error();
    const folder = pathname.split("/").filter(Boolean).map((part) => `/${encodeURIComponent(decodeURIComponent(part))}`).join("");
    const root = `${host.origin}${host.pathname.replace(/\/+$/, "")}`;
    return { region, base: (endpoint || bucket.includes(".") ? `${root}/${bucket}` : root.replace("://", `://${bucket}.`)) + folder };
  } catch {
    throw new Error("the address of the messages must be like s3://bucket/folder?region=eu-west-1, with &endpoint=https://... for a server that is not Amazon's, and without a key");
  }
}

const codeOf = async (answer: Response) => (await answer.text().catch(() => "")).match(/<Code>(\w+)<\/Code>/)?.[1] ?? "";

async function refuse(answer: Response): Promise<never> {
  const hint = answer.status === 403 ? ". The key needs s3:GetObject, s3:PutObject and s3:ListBucket" : "";
  throw new Error(`the S3 server of the messages answered ${answer.status} ${await codeOf(answer)}${hint}`);
}
