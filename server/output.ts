import { open, type FileHandle } from "node:fs/promises";
import { brief, clip } from "./mask.ts";
import { lines, MAX_LINE, NEWLINE, range, STEP } from "./tail.ts";
import { blocks, imageId, promptIn, promptText, toolTitle, type Rec } from "./records.ts";
import type { OutputEntry, OutputError, OutputPage } from "./types.ts";

const MAX_SCAN = 32 * 1024 * 1024;
const MAX_AHEAD = 8 * 1024 * 1024;
const PAGE = { text: 16_000, input: 8_000 };
const WHOLE = { text: 400_000, input: 400_000 };

type Line = { offset: number; raw: Buffer | null }; // null when the line is too long to read
type Result = { text: string; ok: boolean; shotId: string | null };
type Max = { text: number; input: number };
type Source = { path: string; agentId: string; sub: boolean; hasShot: (id: string) => boolean };
type Page = Source & { before: number | null; limit: number };

export class OutputFailure extends Error {
  status: number;
  code: OutputError["code"];
  constructor(status: number, code: OutputError["code"], message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// One page of what an agent did, newest first. It reads backwards from a line start and never the whole file.
export const outputPage = (p: Page): Promise<OutputPage> => using(p.path, (file) => read(file, p));

// One entry with its whole text. `offset` is where its line starts, and `index` its place on that line.
export const outputEntry = (s: Source, offset: number, index: number): Promise<OutputEntry> =>
  using(s.path, async (file) => {
    const { size } = await file.stat();
    const gone = new OutputFailure(400, "deleted", "This entry is not there any more. Open the output again.");
    if (offset && !(await startsLine(file, offset, size))) throw gone;
    const line = await lineAt(file, offset, size);
    const r = line && parse(line);
    if (!line || !r) throw line === null ? new OutputFailure(422, "unreadable", "This entry is too long to show.") : gone;
    const waiting = new Map<string, OutputEntry>();
    const entry = entriesIn(r, offset, s, new Map(), waiting, WHOLE).find((e) => e.id === `${offset}-${index}`);
    if (!entry) throw gone;
    if (waiting.size) await lookAhead(file, offset + line.length + 1, size, s, waiting, WHOLE);
    return entry;
  });

async function using<T>(path: string, run: (file: FileHandle) => Promise<T>): Promise<T> {
  const file = await open(path, "r").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new OutputFailure(410, "deleted", "The transcript of this agent was deleted.");
    throw new OutputFailure(500, "unreadable", "The transcript of this agent cannot be opened.");
  });
  try {
    return await run(file);
  } finally {
    await file.close();
  }
}

// The line at an offset, or null when it is too long.
async function lineAt(file: FileHandle, offset: number, size: number): Promise<Buffer | null> {
  const parts: Buffer[] = [];
  for (let at = offset; at < size && at - offset <= MAX_LINE; at += STEP) {
    const buf = await range(file, at, Math.min(size, at + STEP));
    const stop = buf.indexOf(NEWLINE);
    parts.push(stop === -1 ? buf : buf.subarray(0, stop));
    if (stop !== -1) return Buffer.concat(parts);
  }
  return size - offset > MAX_LINE ? null : Buffer.concat(parts);
}

async function read(file: FileHandle, p: Page): Promise<OutputPage> {
  const { size } = await file.stat();
  const end = p.before ?? size;
  if (p.before !== null && !(await startsLine(file, p.before, size))) {
    throw new OutputFailure(400, "deleted", "This page of the output is not there any more. Open the output again.");
  }
  const results = new Map<string, Result>();
  const waiting = new Map<string, OutputEntry>(); // tool calls whose result comes after this page
  const entries: OutputEntry[] = [];
  let gap = false;
  let good = 0;
  let next: number | null = null;
  let last = end;
  for await (const { offset, raw } of linesBack(file, end)) {
    const r = raw && parse(raw);
    if (r) {
      good++;
      for (const [id, result] of resultsIn(r, p)) results.set(id, result);
      const found = entriesIn(r, offset, p, results, waiting, PAGE).reverse();
      if (found.length && entries.length >= p.limit) {
        next = last;
        break;
      }
      if (found.length) last = offset;
      entries.push(...found);
    } else if (!raw || p.before !== null || offset + raw.length < size) gap = true; // the last line can still be half written
    if (offset > 0 && end - offset > MAX_SCAN) {
      next = offset;
      break;
    }
  }
  if (gap && !good && next === null && p.before === null) throw new OutputFailure(422, "unreadable", "The transcript of this agent is damaged, so its output cannot be shown.");
  if (waiting.size && end < size) gap = !(await lookAhead(file, end, size, p, waiting, PAGE)) || gap;
  return { entries, next: next === null ? null : String(next), gap };
}

async function startsLine(file: FileHandle, at: number, size: number): Promise<boolean> {
  return at > 0 && at <= size && (await range(file, at - 1, at))[0] === NEWLINE;
}

// Gives each open call its result. False when the read limit came first.
async function lookAhead(file: FileHandle, from: number, size: number, p: Source, waiting: Map<string, OutputEntry>, max: Max): Promise<boolean> {
  const to = Math.min(size, from + MAX_AHEAD);
  lines(await range(file, from, to), from, (raw) => {
    const r = waiting.size ? parse(raw) : null;
    if (!r) return;
    for (const [id, result] of resultsIn(r, p)) {
      const entry = waiting.get(id);
      if (entry) Object.assign(entry, withResult(entry, result, max));
      waiting.delete(id);
    }
  });
  return !waiting.size || to === size;
}

async function* linesBack(file: FileHandle, end: number): AsyncGenerator<Line> {
  let parts: Buffer[] = [];
  let held = 0;
  const line = (offset: number, head: Buffer): Line | null => {
    const long = held + head.length > MAX_LINE;
    const raw = long ? null : Buffer.concat([head, ...parts]);
    parts = [];
    held = 0;
    return raw && !raw.length ? null : { offset, raw };
  };
  for (let to = end; to > 0; ) {
    const from = Math.max(0, to - STEP);
    const buf = await range(file, from, to);
    let stop = buf.length;
    while (stop > 0) {
      const at = buf.lastIndexOf(NEWLINE, stop - 1);
      if (at === -1) break;
      const whole = line(from + at + 1, buf.subarray(at + 1, stop));
      if (whole) yield whole;
      stop = at;
    }
    held += stop;
    if (held > MAX_LINE) parts = [];
    else if (stop) parts.unshift(buf.subarray(0, stop));
    to = from;
  }
  const first = line(0, Buffer.alloc(0));
  if (first) yield first;
}

function parse(raw: Buffer): Rec | null {
  try {
    const r = JSON.parse(raw.toString("utf8"));
    return r && typeof r === "object" ? r : null;
  } catch {
    return null;
  }
}

function resultsIn(r: Rec, p: Source): [string, Result][] {
  if (r.type !== "user") return [];
  return blocks(r.message?.content).filter((b) => b.type === "tool_result").map((b) => {
    const parts = blocks(b.content);
    const image = parts.find((x) => x.type === "image" && typeof x.source?.data === "string");
    const id = image ? imageId(p.agentId, image.source.data) : "";
    const text = parts.filter((x) => typeof x.text === "string").map((x) => x.text).join("\n");
    return [String(b.tool_use_id), { text, ok: !b.is_error, shotId: p.hasShot(id) ? id : null }];
  });
}

const EMPTY = { text: null, input: null, output: null, ok: null, cut: false, shotId: null };

function withResult(entry: OutputEntry, result: Result, max: Max): Partial<OutputEntry> {
  const out = clip(result.text, max.text, withoutReminders);
  return { output: out.text || null, ok: result.ok, cut: entry.cut || out.cut, shotId: result.shotId };
}

function entriesIn(r: Rec, offset: number, p: Source, results: Map<string, Result>, waiting: Map<string, OutputEntry>, max: Max): OutputEntry[] {
  const at = typeof r.timestamp === "string" ? r.timestamp : "";
  if (r.type === "user" || r.type === "attachment") {
    const text = promptText(promptIn(r));
    if (!text) return [];
    const said = clip(text, max.text);
    const title = /^\[Request interrupted/.test(text) ? "Interrupted" : p.sub ? "Brief" : "Prompt";
    return [{ ...EMPTY, id: `${offset}-0`, at, kind: "prompt", title, ...said }];
  }
  if (r.type !== "assistant") return [];
  const out: OutputEntry[] = [];
  blocks(r.message?.content).forEach((b, i) => {
    const id = `${offset}-${i}`;
    if (b.type === "text" && b.text?.trim()) {
      out.push({ ...EMPTY, id, at, kind: "text", title: r.isApiErrorMessage ? "Error" : "Says", ...clip(b.text.trim(), max.text), ok: r.isApiErrorMessage ? false : null });
    } else if (b.type === "tool_use") {
      const input: Rec = b.input && typeof b.input === "object" ? b.input : {};
      const given = clip(inputText(input), max.input);
      const entry: OutputEntry = { ...EMPTY, id, at, kind: "tool", title: brief(toolTitle(String(b.name ?? "Tool"), input), 160), input: given.text || null, cut: given.cut };
      const result = results.get(b.id);
      if (result) Object.assign(entry, withResult(entry, result, max));
      else waiting.set(b.id, entry);
      out.push(entry);
    }
  });
  return out;
}

// A command stands alone. Any other input is one "name: value" line for each field.
function inputText(input: Rec): string {
  if (typeof input.command === "string") return input.command;
  const rows = Object.entries(input).filter(([k, v]) => k !== "description" && v !== null && v !== "");
  return rows.map(([k, v]) => {
    const text = typeof v === "string" ? v : JSON.stringify(v, null, 2);
    return `${k}:${text.includes("\n") ? "\n" : " "}${text}`;
  }).join("\n");
}

// Claude Code adds its own notes to tool output. `part` is true when the text was shortened.
function withoutReminders(text: string, part: boolean): string {
  const out = text.replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder\b[^>]*>/g, "").replace(/<\/?tool_use_error>/g, "");
  return (part ? out.replace(/<system-reminder\b[^>]*>[\s\S]*$/, "") : out).trim();
}
