// Merges two changed texts of one document. It reads and writes nothing.
import { parseState } from "../state.ts";
import type { Merged } from "./types.ts";

// A line, a row of a table or an entry of the log. Items with the same id are versions of one thing.
type Item = { kind: "line" | "row" | "entry"; id: string; text: string; table: string };

const CELL = /(?<!\\)\|/;
const MOST = 25_000_000; // pairs of lines to compare, about 50 MB of memory

// The path is the one inside the plan folder. Without a base nobody knows who changed what, so it is a conflict.
export function mergeTexts(path: string, { disk, base, r2 }: { disk: string; base: string | null; r2: string }): Merged {
  if (disk === r2) return { conflict: false, text: r2 };
  if (base === null) return { conflict: true, text: r2 };
  if (path !== "STATE.md") return mergeDocument({ disk, base, r2 }, false);
  const added = addedToLog(base, disk, r2);
  if (!added) return mergeDocument({ disk, base, r2 }, true);
  const rest = mergeDocument({ disk: added.disk, base, r2: added.r2 }, true);
  const text = withNewLog(rest.text, added.entries);
  return text !== null && hasNoNewProblem(text, disk, r2) ? { ...rest, text } : { conflict: true, text: r2 };
}

function mergeDocument({ disk, base, r2 }: { disk: string; base: string; r2: string }, isState: boolean): Merged {
  if (disk === r2) return { conflict: false, text: r2 };
  const unsure = { conflict: true, text: r2 };
  const sides = [base, disk, r2].map((text) => (isState ? stateItems(text) : text.split("\n").map(lineItem)));
  const [was, here, there] = sides;
  if (!was || !here || !there) return unsure;
  const twice = new Set([was, here, there].flatMap(repeatedRows));
  for (const item of [was, here, there].flat()) if (twice.has(item.id)) item.id += `\n${item.text}`;
  const items = mergeItems(was, here, there);
  if (!items) return unsure;
  const merged = { conflict: items.conflict, text: items.out.map((i) => i.text).join("\n") };
  return !isState || isSound(merged.text, items.out, disk, r2, twice) ? merged : unsure;
}

const lineItem = (text: string): Item => ({ kind: "line", id: text, text, table: "" });

const DATED = /^- \**(\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d)?)/;
const HEADING = /^#{1,6} /m;

// The open code block after this line, or "" outside of one.
function fenceAfter(line: string, fence: string): string {
  if (!fence) return line.match(/^\s*(?:[-*+]\s+)?(`{3,}(?=[^`]*$)|~{3,})/)?.[1] ?? "";
  return line.match(/^\s*(`{3,}|~{3,})\s*$/)?.[1]?.startsWith(fence) ? "" : fence;
}

// Where the lines of the log start and end. Null without a log, or with more than one.
function logIn(lines: string[]): { start: number; end: number } | null {
  const start = lines.findIndex((l) => l.startsWith("## Log")) + 1;
  if (!start || lines.findLastIndex((l) => l.startsWith("## Log")) !== start - 1) return null;
  const end = lines.findIndex((l, i) => i >= start && l.startsWith("## "));
  return { start, end: end < 0 ? lines.length : end };
}

type Added = { entries: string[]; disk: string; r2: string }; // the new entries of both sides, and each side without them

// Both sides put entries above a log that is the same below them. Null when that is not so, or when it is not clear what they are.
function addedToLog(base: string, disk: string, r2: string): Added | null {
  const sides = [base, disk, r2].map((text) => {
    const lines = text.split("\n"), log = logIn(lines);
    return log && { lines, ...log, body: lines.slice(log.start, log.end) };
  });
  const [was, here, there] = sides;
  if (!was || !here || !there) return null;
  const empty = Math.min(...[was, here, there].map(({ body }) => body.findIndex((l) => l.trim())).map((n, i) => (n < 0 ? sides[i]!.body.length : n)));
  const old = was.body.slice(empty);
  const newIn = ({ lines, start, body }: typeof was) => {
    const count = body.length - empty - old.length;
    if (count <= 0 || !old.every((l, i) => l === body[empty + count + i])) return null;
    const entries = entriesIn(body.slice(empty, empty + count));
    return entries && { entries, without: lines.toSpliced(start + empty, count).join("\n") };
  };
  const mine = newIn(here), theirs = newIn(there);
  return mine && theirs && { entries: bothLogs(mine.entries, theirs.entries), disk: mine.without, r2: theirs.without };
}

// Splits new lines of the log before each date. Lines without a date above the first one are one entry.
function entriesIn(lines: string[]): string[] | null {
  if (HEADING.test(lines.join("\n"))) return null;
  const entries: string[] = [];
  let fence = "";
  for (const line of lines) {
    if (!entries.length || (!fence && DATED.test(line))) entries.push(line);
    else entries.push(`${entries.pop()}\n${line}`);
    fence = fenceAfter(line, fence);
  }
  return fence ? null : entries;
}

// The entries of both sides, each side in its own order. An entry with a date that both have is there once.
function bothLogs(mine: string[], theirs: string[]): string[] {
  const hasDate = (entry: string | undefined) => DATED.test(entry ?? "");
  const left = theirs.map((e) => e.trimEnd());
  if (mine.join("\n") === theirs.join("\n")) return theirs;
  const more = mine.filter((entry) => {
    const at = hasDate(entry) ? left.indexOf(entry.trimEnd()) : -1;
    if (at !== -1) left.splice(at, 1);
    return at === -1;
  });
  if ([...more, ...theirs].every(hasDate)) return newestFirst(theirs, more, (e) => e);
  // Below an entry with a date, a line without one would look like a part of it.
  const first = !hasDate(more[0]) && theirs.some(hasDate) && (hasDate(theirs[0]) || !more.some(hasDate));
  return first ? [...more, ...theirs] : [...theirs, ...more];
}

function withNewLog(text: string, entries: string[]): string | null {
  const lines = text.split("\n"), log = logIn(lines);
  if (!log) return null;
  let at = log.start;
  while (at < log.end && !lines[at]!.trim()) at++;
  // In an empty log, the last empty line stays below the entries.
  if (at === log.end && at > log.start + 1) at--;
  return lines.toSpliced(at, 0, ...entries).join("\n");
}

// An entry of the log is a dated line with all that is below it, up to the next dated line. Above the first dated line,
// each line that starts with "- " is an entry. Null when a code block has no end, because then nobody knows what is in it.
function stateItems(text: string): Item[] | null {
  const items: Item[] = [];
  let section = "", table = "", fence = "";
  let open: Item | null = null, isDated = false, empty = 0; // the entry that the next line can belong to, and the empty lines after it
  for (const line of text.split("\n")) {
    const inCode = fence !== "";
    fence = fenceAfter(line, fence);
    if (!inCode && line.startsWith("## ")) section = line;
    const inLog = section.startsWith("## Log") && (inCode || line !== section);
    if (!inLog) open = null;
    const isNew = inLog && !inCode && (DATED.test(line) || (line.startsWith("- ") && !(open && isDated)));
    if (open && !isNew && (line.trim() || inCode)) {
      const more = ["", ...items.splice(items.length - empty).map((i) => i.text), line].join("\n");
      open.text += more;
      open.id += more;
      empty = 0;
      continue;
    }
    const isRow = line.trim().startsWith("|");
    const cells = isRow ? line.trim().split(CELL).map((c) => c.trim()) : [];
    if (!isRow) table = "";
    else table ||= `${section}\n${cells.join("|")}`; // with the column names, so a row never moves to other columns
    const kind = isRow ? "row" : isNew ? "entry" : "line";
    items.push({ kind, id: isRow ? `row ${table}\n${cells[1]}` : `${kind} ${section}\n${line}`, text: line, table });
    if (isNew) [open, isDated, empty] = [items.at(-1)!, DATED.test(line), 0];
    else if (open) empty++;
  }
  return fence ? null : items;
}

function repeatedRows(items: Item[]): string[] {
  const ids = items.filter((i) => i.kind === "row").map((i) => i.id);
  const seen = new Set<string>();
  return ids.filter((id) => seen.has(id) || !seen.add(id));
}

// Each line is still in its own entry, the board can read the text, and it has no problem that neither side had,
// such as a ticket that is there twice.
function isSound(text: string, out: Item[], disk: string, r2: string, twice: Set<string>): boolean {
  const again = stateItems(text);
  if (!again || !same(again, out) || repeatedRows(again).some((id) => !twice.has(id))) return false;
  return hasNoNewProblem(text, disk, r2);
}

function hasNoNewProblem(text: string, disk: string, r2: string): boolean {
  const had = new Set([disk, r2].flatMap(problemsOf));
  return problemsOf(text).every((p) => had.has(p));
}

function problemsOf(text: string): string[] {
  try {
    return parseState(text).problems;
  } catch {
    return ["The board cannot read it"];
  }
}

const same = (a: Item[], b: Item[]) => a.length === b.length && a.every((item, i) => item.text === b[i]!.text);

// Null when the texts are too long to compare.
function mergeItems(base: Item[], disk: Item[], r2: Item[]): { conflict: boolean; out: Item[] } | null {
  const inDisk = placesOf(base, disk), inR2 = placesOf(base, r2);
  if (!inDisk || !inR2) return null;
  const tables = new Set(base.map((i) => i.table));
  const out: Item[] = [];
  let conflict = false;
  const add = (was: Item[], here: Item[], there: Item[]) => {
    if (same(was, here) || same(here, there)) return void out.push(...there);
    if (same(was, there)) return void out.push(...here);
    const both = was.length ? bothInRow(was, here, there) : bothAdded(here, there, out.findLast((i) => i.text.trim())?.kind !== "entry", tables);
    conflict ||= !both;
    out.push(...(both ?? there));
  };
  let b = 0, d = 0, r = 0;
  for (let i = 0; i < base.length; i++) {
    const atDisk = inDisk[i]!, atR2 = inR2[i]!;
    if (atDisk < 0 || atR2 < 0) continue;
    add(base.slice(b, i), disk.slice(d, atDisk), r2.slice(r, atR2));
    add([base[i]!], [disk[atDisk]!], [r2[atR2]!]);
    [b, d, r] = [i + 1, atDisk + 1, atR2 + 1];
  }
  add(base.slice(b), disk.slice(d), r2.slice(r));
  return { conflict, out };
}

// The cells of one row that each side changed, or null when both changed the same cell.
function bothInRow(was: Item[], here: Item[], there: Item[]): Item[] | null {
  if ([was, here, there].some((side) => side.length !== 1 || side[0]!.kind !== "row" || side[0]!.id !== was[0]!.id)) return null;
  const [old, mine, theirs] = [was, here, there].map((side) => side[0]!.text.split(CELL));
  if (old!.length !== mine!.length || old!.length !== theirs!.length) return null;
  const cells: string[] = [];
  for (const [i, cell] of old!.entries()) {
    const [a, b] = [mine![i]!, theirs![i]!];
    if (a.trim() !== cell.trim() && b.trim() !== cell.trim() && a.trim() !== b.trim()) return null;
    const changed = (c: string) => (c.trim() !== cell.trim() ? 2 : c !== cell ? 1 : 0); // other spaces count less than another text
    cells.push(changed(a) > changed(b) ? a : b);
  }
  return [{ ...there[0]!, text: cells.join("|") }];
}

// Both sides added something at one place. Log entries and different rows of one table can both stay. Else null.
function bothAdded(here: Item[], there: Item[], atTop: boolean, tables: Set<string>): Item[] | null {
  if ([...here, ...there].some((i) => i.kind === "entry" && !isClear(i, here, there, atTop))) return null;
  let start = 0, end = 0;
  const shortest = Math.min(here.length, there.length);
  while (start < shortest && here[start]!.text === there[start]!.text) start++;
  while (end < shortest - start && here.at(-1 - end)!.text === there.at(-1 - end)!.text) end++;
  const mine = here.slice(start, here.length - end), theirs = there.slice(start, there.length - end);
  const all = [...mine, ...theirs], { kind, table } = all[0]!;
  if (kind === "line" || all.some((i) => i.kind !== kind || i.table !== table)) return null;
  if (kind === "row" && !tables.has(table)) return null;
  const left = [...theirs];
  const more = mine.filter((item) => {
    const at = left.findIndex((i) => i.text === item.text);
    if (at !== -1) left.splice(at, 1);
    return at === -1;
  });
  if (kind === "row" && more.some((item) => theirs.some((i) => i.id === item.id))) return null;
  const middle = kind === "entry" && atTop && !start ? newestFirst(theirs, more, (i) => i.text) : [...theirs, ...more];
  return [...there.slice(0, start), ...middle, ...there.slice(there.length - end)];
}

// Without a date, a line can belong to the one above it, and equal lines can be about two things.
// A heading in an entry can be about the entries below it. In a code block it counts too, because the board ends the log there.
function isClear({ text }: Item, here: Item[], there: Item[], atTop: boolean): boolean {
  if (HEADING.test(text)) return false;
  return DATED.test(text) || (atTop && ![here, there].every((side) => side.some((i) => i.text === text)));
}

const timeOf = (entry: string) => entry.match(DATED)?.[1]?.replace("T", " ") ?? "";

// Each list keeps its own order.
function newestFirst<T>(a: T[], b: T[], textOf: (entry: T) => string): T[] {
  const out: T[] = [], left = [...a], right = [...b];
  while (left.length && right.length) out.push((timeOf(textOf(right[0]!)) > timeOf(textOf(left[0]!)) ? right : left).shift()!);
  return [...out, ...left, ...right];
}

// For each item of a, its place in b or -1, so that as many as possible are found in the same order. Null when it is too much.
function placesOf(a: Item[], b: Item[]): number[] | null {
  const places = Array<number>(a.length).fill(-1);
  const equal = (i: number, j: number) => a[i]!.id === b[j]!.id;
  let start = 0, endA = a.length, endB = b.length;
  for (; start < endA && start < endB && equal(start, start); start++) places[start] = start;
  while (endA > start && endB > start && equal(endA - 1, endB - 1)) places[--endA] = --endB;
  const wide = endB - start + 1;
  if ((endA - start) * wide > MOST) return null;
  // most[at(i, j)]: how many can be found from i and j on
  const most = new Uint16Array((endA - start + 1) * wide);
  const at = (i: number, j: number) => (i - start) * wide + j - start;
  for (let i = endA - 1; i >= start; i--) {
    for (let j = endB - 1; j >= start; j--) most[at(i, j)] = equal(i, j) ? most[at(i + 1, j + 1)]! + 1 : Math.max(most[at(i + 1, j)]!, most[at(i, j + 1)]!);
  }
  for (let i = start, j = start; i < endA && j < endB; ) {
    if (equal(i, j)) places[i++] = j++;
    else if (most[at(i + 1, j)]! >= most[at(i, j + 1)]!) i++;
    else j++;
  }
  return places;
}
