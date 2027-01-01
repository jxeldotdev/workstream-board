// Reads a plan folder's STATE.md and computes the plan version.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

export type Link = { text: string; url: string };
export type Ticket = {
  nn: string;
  name: string;
  stage: number;
  deps: { nn: string; partial: boolean }[];
  state: string;
  stateText: string;
  note: string;
  met: boolean; // a task that depends on it can start
  links: Link[];
};
export type Stage = { n: number; name: string; state: string; links: Link[] };
export type Gate = { gate: string; state: string; links: Link[] };
// The cells of a row by the name of their column. Only some tables have the other columns.
type Row = { nn: string; ticket: string; state: string; stage: string; gate: string; [column: string]: string };

export type PlanState = {
  title: string;
  partOf: string | null; // the folder name of the plan that this one belongs to
  stages: Stage[];
  tickets: Ticket[];
  rows: Row[]; // the raw Tickets rows, in the order of tickets
  gates: Gate[];
  log: string[]; // every entry, newest first
  problems: string[]; // what could not be read, in plain sentences
};

// A ticket number: digits, with letters before or after them, such as 03, R1 or 24a.
export const TICKET_ID = "[A-Za-z]{0,9}\\d{1,6}[A-Za-z]{0,9}";
const IS_ID = new RegExp(`^${TICKET_ID}$`);
const DEPENDS = new RegExp(`^(?:(\\d+)\\s+to\\s+(\\d+)|(${TICKET_ID}))\\s*(\\(.*\\))?$`);
// The words for the person who approves and decides.
export const PERSON = "(?:you|me|the owner|the user|the person)";

function section(md: string, heading: string): string {
  const re = new RegExp(`^## ${heading}[^\\n]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m");
  return md.match(re)?.[1] ?? "";
}

function table(body: string): Row[] {
  const rows = body
    .split("\n")
    .filter((l) => l.trim().startsWith("|"))
    .map((l) => l.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replaceAll("\\|", "|")));
  const [head, , ...data] = rows;
  if (!head) return [];
  return data.map((r) => Object.fromEntries(head.map((h, i) => [h.toLowerCase(), r[i] ?? ""])) as Row);
}

export const links = (s: string): Link[] =>
  [...s.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map((m) => ({ text: m[1]!, url: m[2]! }));
export const plain = (s: string) => s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/`/g, "");

const WAITS_FOR_PERSON = new RegExp(`^(?:still )?wait(?:s|ing)? (?:on|for) ${PERSON}\\b`);
// "to be merged to main" and "until 02 is merged" tell what comes, not what is.
const NOT_MERGED = /\b(?:not (?:yet )?(?:been )?|(?:to|will|can|must|should) be |(?:when|once|until|till)\b[^,;.]*?\b)merged\b(?: (?:in)?to (?:main|stage))?/g;
const DROPPED = /^(?:dropped|cancell?ed)\b/;
const words = (state: string) => plain(state).toLowerCase().replace(/^[^a-z0-9#]+/, "");
export const isDropped = (state: string) => DROPPED.test(words(state));

// No work is left on the ticket. The same rule as finished() in the state.py of the plan-state skill, which reads only the start of the cell.
export const isFinished = (state: string) => /^[^a-z0-9]*(?:done|merged|dropped|cancell?ed)/.test(plain(state).toLowerCase());

// The start of the cell decides. When it is no known word, the first match anywhere in the cell does.
function classify(text: string): string {
  const t = words(text).replace(/\b(?:unblocked|(?:not|no longer|was|were|previously) blocked)\b[\s,;:.-]*/g, "");
  if (!t || /^(?:not started|to ?do\b|planned\b|ready(?=$|[,;.:(]| to start))/.test(t)) return "waiting";
  if (DROPPED.test(t)) return "done";
  if (t.startsWith("blocked") || WAITS_FOR_PERSON.test(t)) return "blocked";
  if (/^(?:building|in progress)\b/.test(t)) return "building";
  if (/^(?:(?:in )?review|ready to (?:be )?merged?)\b/.test(t)) return "review";
  const said = t.replace(NOT_MERGED, "");
  if (said.includes("merged to main")) return "main";
  if (/merged (?:in)?to stage/.test(said) || said.includes("stage pr")) return "stage";
  if (/^(?:pr\s+)?(?:#\d+\s+)?merged\b/.test(said)) return "main";
  if (said.startsWith("done")) return "done";
  if (said.includes("review")) return "review";
  if (said.includes("blocked")) return "blocked";
  if (said.includes("not started")) return "waiting";
  return "building";
}

// The line "Part of: <folder>" above the first section. A path to the folder counts too.
function partOf(md: string): string | null {
  const said = md.split(/^## /m)[0]!.match(/^Part of:[ \t]*(.*)$/m)?.[1] ?? "";
  const name = plain(said).trim().split("/").filter(Boolean).at(-1);
  return name && !/^none$/i.test(name) ? name : null;
}

// Work with a pull request is met when it has merged. Work without one is met when it is done.
function isMet(state: string, row: Row): boolean {
  if (state === "main" || state === "stage" || isDropped(row.state)) return true;
  return state === "done" && !/\/pull\/\d+|#\d+/.test(`${row.branch ?? ""} ${row.state}`);
}

function numberProblems(rows: Row[]): string[] {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const { nn } of rows) if (nn) (seen.has(nn) ? twice : seen).add(nn);
  return [
    ...rows.filter((r) => !r.nn && Object.values(r).some(Boolean)).map((r) => `This row of Tickets has no number, so it is left out: "${plain(r.ticket)}"`),
    ...[...seen].filter((nn) => !IS_ID.test(nn)).map((nn) => `The number "${nn}" cannot be used. Write digits, with letters at most before or after them, such as 03 or 24a`),
    ...[...twice].map((nn) => `The number ${nn} is on more than one row of Tickets`),
  ];
}

export function parseState(md: string): PlanState {
  const listed = table(section(md, "Tickets"));
  if (listed[0] && ["nn", "ticket", "state"].some((c) => !(c in listed[0]!))) throw new Error("The Tickets table in STATE.md needs the columns NN, Ticket and State");
  const rows = listed.filter((r) => r.nn);
  const ids = rows.map((r) => r.nn);
  const problems = numberProblems(listed);
  const unread = (nn: string, part: string) => problems.push(`Depends on could not be read in task ${nn}: "${part}"`);
  const tickets: Ticket[] = rows.map((r) => {
    const deps: Ticket["deps"] = [];
    for (const part of (r["depends on"] ?? "").split(",")) {
      const p = part.trim();
      if (!p || /^none$/i.test(p)) continue;
      const m = p.match(DEPENDS); // one number, or a range of plain digits
      if (!m || (m[3] && (!ids.includes(m[3]) || m[3] === r.nn))) {
        unread(r.nn, p);
        continue;
      }
      const range = m[3] ? [m[3]] : ids.filter((id) => /^\d+$/.test(id) && +id >= +m[1]! && +id <= +m[2]!);
      if (!range.length) unread(r.nn, p);
      for (const nn of range) {
        if (!deps.some((d) => d.nn === nn)) deps.push({ nn, partial: Boolean(m[4]) });
      }
    }
    const state = classify(r.state);
    return {
      nn: r.nn,
      name: plain(r.ticket),
      stage: Number.parseInt(r.stage, 10),
      deps: deps.filter((d) => d.nn !== r.nn),
      state,
      stateText: plain(r.state),
      note: plain(r.notes || r.proof || ""),
      met: isMet(state, r),
      links: links(r.branch ?? ""),
    };
  });

  // A not-started ticket is ready once every full dependency is met.
  const met = new Set(tickets.filter((t) => t.met).map((t) => t.nn));
  for (const t of tickets) {
    if (t.state === "waiting" && t.deps.every((d) => d.partial || met.has(d.nn))) t.state = "ready";
  }

  const stages = table(section(md, "Stages")).map((r) => {
    const m = plain(r.stage).match(/^(\d+)\s+(.*)$/);
    return { n: Number(m?.[1]), name: m?.[2] ?? plain(r.stage), state: plain(r.state), links: links(r.pr ?? "") };
  });

  const gates = table(section(md, "Human gates")).map((r) => ({
    gate: plain(r.gate),
    state: plain(r.state),
    links: links(`${r.gate} ${r.link ?? ""}`),
  }));

  const log = section(md, "Log")
    .split(/\n(?=- )/)
    .map((e) => plain(e.replace(/^- /, "").replace(/\s+/g, " ").trim()))
    .filter(Boolean);

  const title = md.match(/^# (.*)$/m)?.[1] ?? "Plan state";
  return { title, partOf: partOf(md), stages, tickets, rows, gates, log, problems };
}

// Opens a file of a plan for reading. A link, a pipe or a file behind a linked folder is an error, and is never read.
export function openPlanFile(planDir: string, name: string): number {
  const path = join(planDir, name);
  if (realpathSync(path) !== join(realpathSync(planDir), name)) throw new Error(`${name} is behind a link, so it is not read`);
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  if (fstatSync(file).isFile()) return file;
  closeSync(file);
  throw new Error(`${name} is not a regular file, so it is not read`);
}

function readPlanFile(planDir: string, name: string): string {
  const file = openPlanFile(planDir, name);
  try {
    return readFileSync(file, "utf8");
  } finally {
    closeSync(file);
  }
}

const isThere = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

// The plan version hashes what an approval covers: goal.md, plan.md, tickets/*.md and the ticket graph.
export function planVersion(planDir: string, tickets: Ticket[]): string {
  const ticketDir = join(planDir, "tickets");
  const planFiles = ["goal.md", "plan.md"];
  if (isThere(ticketDir)) {
    if (!lstatSync(ticketDir).isDirectory()) throw new Error("tickets is not a folder of the plan, so the plan has no version");
    planFiles.push(...readdirSync(ticketDir).filter((n) => n.endsWith(".md")).sort().map((n) => join("tickets", n)));
  }
  const hash = createHash("sha256");
  for (const f of planFiles) {
    if (isThere(join(planDir, f))) hash.update(`${f}\n${readPlanFile(planDir, f)}\n`);
  }
  hash.update(JSON.stringify(tickets.map((t) => [t.nn, t.name, t.stage, t.deps])));
  return hash.digest("hex").slice(0, 12);
}

// A version is 12 signs. After the word version, a shorter or longer one counts too, and it never fits.
const VERSION = /\b(?:version\W*|v\W{0,2})([0-9a-f]{6,40})\b|\b([0-9a-f]{12})\b/gi;

// Whether the state of the gate "Plan approval" approves this version. The state.py of the plan-state skill has the same rules.
export function isApproved(state: string, version: string): boolean {
  const text = plain(state).replace(/https?:\/\/\S+|\*/g, "").trim();
  if (!/^approved\b/i.test(text)) return false;
  const request = text.match(/^approved by request\b[^:]*:/i); // what follows is a quote, so a number in it is no version
  const named = [...(request?.[0] ?? text).matchAll(VERSION)].map((m) => (m[1] ?? m[2])!.toLowerCase());
  return named.length ? named.every((v) => v === version) : Boolean(request) || version !== "";
}
