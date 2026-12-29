import { open, type FileHandle } from "node:fs/promises";

const HEAD = 256 * 1024;
const MIN_LINES = 20;
const MAX_TAIL = 16 * 1024 * 1024;
const MAX_STEP = 32 * 1024 * 1024;
export const STEP = 1024 * 1024;
export const MAX_LINE = 8 * 1024 * 1024;
export const NEWLINE = 10;

type OnLine = (line: Buffer, offset: number) => void;
type OnSkip = (from: number, to: number) => void;

export async function range(file: FileHandle, start: number, end: number): Promise<Buffer> {
  const buf = Buffer.allocUnsafe(Math.max(0, end - start));
  let got = 0;
  while (got < buf.length) {
    const { bytesRead } = await file.read(buf, got, buf.length - got, start + got);
    if (!bytesRead) break;
    got += bytesRead;
  }
  return buf.subarray(0, got);
}

// Calls onLine for each complete line and returns the offset after the last one.
export function lines(buf: Buffer, base: number, onLine: OnLine): number {
  let from = 0;
  for (let to = buf.indexOf(NEWLINE); to !== -1; to = buf.indexOf(NEWLINE, from)) {
    if (to > from) onLine(buf.subarray(from, to), base + from);
    from = to + 1;
  }
  return base + from;
}

function countLines(buf: Buffer): number {
  let n = 0;
  for (let i = buf.indexOf(NEWLINE); i !== -1 && n < MIN_LINES; i = buf.indexOf(NEWLINE, i + 1)) n++;
  return n;
}

// Follows one append-only file: a bounded head and tail first, then only new bytes.
export class Tail {
  path: string;
  offset = 0;
  started = false;

  constructor(path: string) {
    this.path = path;
  }

  async read(tailBytes: number, onLine: OnLine, onSkip: OnSkip): Promise<void> {
    const file = await open(this.path, "r");
    try {
      const { size } = await file.stat();
      if (!this.started) {
        this.offset = size <= HEAD + tailBytes ? 0 : await this.#skim(file, size, tailBytes, onLine, onSkip);
        this.started = true;
      } else if (size - this.offset > MAX_STEP) {
        this.offset = await this.#skim(file, size, tailBytes, onLine, onSkip);
      }
      if (size > this.offset) this.offset = lines(await range(file, this.offset, size), this.offset, onLine);
    } finally {
      await file.close();
    }
  }

  // Reads the head once, then a tail with enough whole lines, and returns the offset after the last one.
  async #skim(file: FileHandle, size: number, tailBytes: number, onLine: OnLine, onSkip: OnSkip): Promise<number> {
    const floor = this.started ? this.offset : lines(await range(file, 0, HEAD), 0, onLine);
    let start = Math.max(floor, size - tailBytes);
    let buf = await range(file, start, size);
    while (start > floor && size - start < MAX_TAIL && countLines(buf) < MIN_LINES) {
      const next = Math.max(floor, size - (size - start) * 2);
      buf = Buffer.concat([await range(file, next, start), buf]);
      start = next;
    }
    if (start === floor) return lines(buf, start, onLine);
    const cut = buf.indexOf(NEWLINE);
    if (cut === -1) return start;
    onSkip(floor, start + cut + 1);
    return lines(buf.subarray(cut + 1), start + cut + 1, onLine);
  }
}

export type Time = { at: number; offset: number };

// The record times between two offsets, one megabyte at a time. A time inside older text can only go back, so it is left out.
// onLine gets each line of the same bytes, up to 8 MB long, as latin1 text.
export async function times(path: string, from: number, to: number, after: number, before: number, onLine: (line: string, offset: number) => void): Promise<Time[]> {
  const out: Time[] = [];
  const file = await open(path, "r");
  try {
    let carry = "";
    let line: string | null = ""; // null in a line that is too long
    let begin = from;
    for (let at = from; at < to; at += STEP) {
      const part = (await range(file, at, Math.min(to, at + STEP))).toString("latin1");
      const text = carry + part;
      for (const m of text.matchAll(/"timestamp": ?"([^"]{20,30})"/g)) {
        const ms = Date.parse(m[1]);
        if (ms > after && ms <= before) out.push({ at: (after = ms), offset: at - carry.length + m.index });
      }
      carry = text.slice(-50);
      let past = 0;
      for (let end = part.indexOf("\n"); end !== -1; end = part.indexOf("\n", past)) {
        if (line !== null) onLine(line + part.slice(past, end), begin);
        line = "";
        past = end + 1;
        begin = at + past;
      }
      line = line === null || line.length + part.length - past > MAX_LINE ? null : line + part.slice(past);
    }
  } finally {
    await file.close();
  }
  return out;
}

export async function readLine(path: string, offset: number, length: number): Promise<string> {
  const file = await open(path, "r");
  try {
    return (await range(file, offset, offset + length)).toString("utf8");
  } finally {
    await file.close();
  }
}
