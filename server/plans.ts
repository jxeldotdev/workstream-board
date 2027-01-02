import { createHash } from "node:crypto";
import { close, lstatSync, read, readdirSync, readFile, type Dirent, type Stats } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { setImmediate as next } from "node:timers/promises";
import { promisify } from "node:util";
import { isDoc } from "./doc.ts";
import { openPlanFile, parseState, planVersion, type PlanState } from "./state.ts";
import { HEADER_BYTES, imageSize, imageType, MAX_IMAGES, type PlanImage, type Size } from "./image.ts";
import { brief, mask } from "./mask.ts";
import { stemIn } from "./mentions.ts";
import type { Docs, TaskDoc } from "./types.ts";
import { statOf, timeOf, Watches } from "./watch.ts";
import { cutAt, isOutcome, say } from "./words.ts";
import { plain } from "./work.ts";

const DOC_ORDER = ["plan.md", "goal.md", "brief.md", "outline.md", "options.md", "review.md"];
const MAX_DOC = 1024 * 1024;
const DEEPEST = 3;
const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
const BUILT = new Set(["node_modules", "dist"]); // a folder "build" can hold pictures of the work
const PROJECT = new Set(["package.json", ".git", "Cargo.toml", "go.mod", "pyproject.toml"]);

export type Plan = {
  id: string;
  dir: string;
  state: PlanState;
  version: string; // what an approval names, or empty when a file of the plan cannot be read
  problem: string | null; // set when STATE.md cannot be read at all
  updatedAt: string; // when STATE.md changed
  filesAt: string | null; // the newest change of a document or ticket file
  summary: string;
  tickets: string[]; // file names in tickets/
  aims: Map<string, string>; // what must be true when a task is done, by ticket file name
  docs: string[]; // paths inside the folder
  filesStamp: string; // changes when a document or ticket file does
  images: PlanImage[];
  text: string; // goal.md, brief.md and plan.md, to find the repository and worktree it names
};

type Cached = { stamp: string; state: PlanState; problem: string | null; text: string; summary: string };
type Picture = { name: string; mtimeMs: number; size: number; at: string }; // the name is a path inside the plan
// One folder of a plan, as it was when it was last read. A project has nothing that the board shows.
// `odd` are entries with the name of a document that are no regular files, and so take the version away.
type Folder = { project: boolean; odd: string[]; docs: string[]; dirs: string[]; pictures: Picture[] };
type Kept = { dir: string; folders: Map<string, Folder>; stale: Set<string>; cached: Cached | null; stamp: string; plan: Plan | null };
export const EMPTY: PlanState = { title: "", partOf: null, stages: [], tickets: [], rows: [], gates: [], log: [], problems: [] };

// Reads every folder under the root that holds a STATE.md, and later only what changed in them.
export class Plans {
  root: string;
  plans = new Map<string, Plan>(); // a plan that did not change stays the same object
  ok = true;
  note = "";
  watches: Watches | null = null;
  #kept = new Map<string, Kept>(); // every folder under the root, also without a STATE.md
  #rootStamp = "";
  #rootIno: number | undefined;
  #pause = performance.now();

  // onChange: something that the next scan reads has changed. Without it, nothing is watched.
  constructor(root: string, onChange?: () => void) {
    this.root = root;
    if (onChange) this.watches = new Watches((path, renamed) => this.mark(path, renamed) && onChange());
  }

  // Forgets the lists of files, so the next scan finds also what no event told.
  recheck(): void {
    this.#rootStamp = "";
    for (const k of this.#kept.values()) for (const f of k.folders.keys()) k.stale.add(f);
  }

  // Notes what a file event says. False when the board shows nothing of it.
  mark(path: string, renamed: boolean): boolean {
    const inside = relative(this.root, path);
    const [id = "", ...rest] = inside.split("/");
    if (id.startsWith(".")) return false;
    const kept = this.#kept.get(id);
    if (!kept || !rest.length) {
      if (kept && !renamed) return false;
      this.#kept.delete(id); // a folder of the same name can be another one
      this.#rootStamp = "";
      return true;
    }
    const at = rest.join("/");
    const above = dirname(at) === "." ? "" : dirname(at);
    const folder = kept.folders.get(above);
    if (above && (!folder || folder.project)) return false;
    if (!renamed && !IMAGE.test(at) && !isDoc(at)) return false;
    if (renamed) for (const f of kept.folders.keys()) if (f === at || f.startsWith(`${at}/`)) kept.stale.add(f); // a new folder under an old name
    kept.stale.add(above);
    return true;
  }

  // Reads what is new since the last scan. True when a plan changed.
  async scan(): Promise<boolean> {
    const before = `${this.ok} ${this.note}`;
    const plans = new Map<string, Plan>();
    this.#list();
    for (const [id, kept] of this.#kept) {
      const plan = await this.#plan(id, kept);
      if (plan) plans.set(id, plan);
    }
    const same = plans.size === this.plans.size && [...plans].every(([id, p]) => this.plans.get(id) === p);
    if (!same) this.plans = plans;
    this.note = this.ok ? `${plans.size} ${plans.size === 1 ? "plan" : "plans"}` : "The plans folder does not exist";
    return !same || `${this.ok} ${this.note}` !== before;
  }

  // The folders under the root, by name. It looks again only when the root changed.
  #list(): void {
    const s = statOf(this.root);
    const stamp = s ? `${s.ino} ${s.mtimeMs}` : "gone";
    this.ok = Boolean(s);
    if (stamp === this.#rootStamp) return;
    this.watches?.add(this.root);
    const all = list(this.root).filter((e) => !e.name.startsWith(".") && (e.isDirectory() || e.isSymbolicLink()));
    const links = new Set(all.filter((e) => e.isSymbolicLink()).map((e) => e.name));
    const old = this.#rootIno === s?.ino ? this.#kept : new Map<string, Kept>(); // another root has other folders
    this.#rootIno = s?.ino;
    this.#kept = new Map(all.map((e) => e.name).sort().map((id) => [id, old.get(id) ?? { dir: join(this.root, id), folders: new Map(), stale: new Set(), cached: null, stamp: "", plan: null }]));
    for (const [id, k] of this.#kept) this.watches?.add(k.dir, links.has(id));
    this.#rootStamp = stamp;
    this.#keepWatches();
  }

  #keepWatches(): void {
    this.watches?.keep(new Set([this.root, ...[...this.#kept.values()].flatMap((k) => [k.dir, ...[...k.folders].filter(([, f]) => !f.project).map(([f]) => join(k.dir, f))])]));
  }

  async #plan(id: string, kept: Kept): Promise<Plan | null> {
    const { dir } = kept;
    const state = statOf(join(dir, "STATE.md"));
    const stateStamp = stampOf(join(dir, "STATE.md"));
    if (state && kept.plan && !kept.stale.size && kept.cached?.stamp.startsWith(`${stateStamp} `)) return kept.plan;
    const stale = kept.stale;
    kept.stale = new Set(); // an event during this scan counts for the next one
    const folders = new Map<string, Folder>();
    const before = new Set(kept.folders.keys());
    if (state?.isFile()) await this.#walk(kept, stale, "", 0, folders);
    const same = folders.size === before.size && [...folders.keys()].every((f) => before.has(f));
    kept.folders = folders;
    if (!same) this.#keepWatches();
    if (!state?.isFile()) return (kept.plan = null);
    const found = [...folders.values()];

    const stamp = [stateStamp, ...["goal.md", "brief.md", "plan.md"].map((n) => stampOf(join(dir, n)))].join(" ");
    if (kept.cached?.stamp !== stamp) kept.cached = await load(dir, stamp, kept.cached ?? undefined);
    const files = found.flatMap((f) => f.docs);
    const tickets = files.filter((f) => f.startsWith("tickets/")).map((f) => basename(f)).sort();
    const docs = [
      ...files.filter((n) => !n.includes("/")).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)),
      ...files.filter((f) => f.startsWith("research/")).sort(),
    ];
    const { filesStamp, filesAt } = stampAll(dir, [...docs, ...tickets.map((t) => `tickets/${t}`)]);
    const images = await planImages(dir, id, found.flatMap((f) => f.pictures), tickets, kept.cached.state);
    const whole = [stamp, filesStamp, ...found.flatMap((f) => f.odd), ...images.map((i) => i.id)].join("\n");
    if (kept.plan && kept.stamp === whole) return kept.plan;
    const { state: parsed, problem, text, summary } = kept.cached;
    const aims = new Map(await Promise.all(tickets.map(async (t) => [t, await aimOf(dir, `tickets/${t}`)] as const)));
    kept.stamp = whole;
    return (kept.plan = { id, dir, state: parsed, version: versionOf(dir, parsed), problem, text, summary, updatedAt: timeOf(state.mtimeMs), filesAt, tickets, aims, docs, filesStamp, images });
  }

  // Goes through the folders of a plan, up to three deep, and reads those that changed or are new.
  async #walk(kept: Kept, stale: Set<string>, inside: string, depth: number, out: Map<string, Folder>): Promise<void> {
    let folder = kept.folders.get(inside);
    if (!folder || stale.has(inside)) {
      if (inside) this.watches?.add(join(kept.dir, inside));
      folder = readFolder(kept.dir, inside);
      kept.folders.set(inside, folder); // so an event in it counts from now on
      if (performance.now() - this.#pause > 10) {
        await next(); // lets requests go first
        this.#pause = performance.now();
      }
    }
    out.set(inside, folder);
    if (depth < DEEPEST) for (const d of folder.dirs) await this.#walk(kept, stale, d, depth + 1, out);
  }

  async docs(id: string): Promise<Docs | null> {
    const plan = this.plans.get(id);
    if (!plan) return null;
    const docs = await Promise.all(plan.docs.map(async (name) => ({ name, markdown: await doc(plan.dir, name) })));
    return { version: versionOf(plan.dir, plan.state), docs };
  }

  async task(id: string, nn: string): Promise<TaskDoc | null> {
    const plan = this.plans.get(id);
    if (!plan?.state.tickets.some((t) => t.nn === nn)) return null;
    const file = ticketFile(plan, nn);
    return file ? { markdown: await doc(plan.dir, `tickets/${file}`), file: `tickets/${file}` } : { markdown: null, file: null };
  }
}

// The file a row links to, or the one whose name starts with its number. Only names found on disk are returned.
export function ticketFile(plan: Pick<Plan, "state" | "tickets">, nn: string): string | null {
  const row = plan.state.rows.find((r) => r.nn === nn);
  const linked = row?.ticket?.match(/\]\((?:\.\/)?tickets\/([^)/]+)\)/)?.[1];
  return plan.tickets.find((f) => f === linked) ?? plan.tickets.find((f) => f.startsWith(`${nn}-`)) ?? null;
}

// The sync gives a file the time of another computer, so the time of the last change alone does not tell a new text.
const timesOf = (s: Stats | null | undefined) => `${s?.mtimeMs}:${s?.ctimeMs}:${s?.size}`;

// Of the entry itself, so a link in the place of a file has another stamp, also when it leads to the same file.
function stampOf(path: string): string {
  const s = lstatSync(path, { throwIfNoEntry: false });
  return `${s?.mode}:${timesOf(s)}`;
}

function stampAll(dir: string, files: string[]): Pick<Plan, "filesStamp" | "filesAt"> {
  const stats = files.map((f) => statOf(join(dir, f))), lines = files.map((f, i) => `${f} ${timesOf(stats[i])}`);
  const newest = stats.reduce((n, s) => Math.max(n, s?.mtimeMs ?? 0), 0);
  return { filesStamp: createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 12), filesAt: newest ? timeOf(newest) : null };
}

function versionOf(dir: string, state: PlanState): string {
  try {
    return planVersion(dir, state.tickets);
  } catch {
    return "";
  }
}

// Gives an open file of a plan to `use`, or null when it is not a regular file inside the plan.
async function withFile<T>(dir: string, name: string, use: (file: number) => Promise<T>): Promise<T | null> {
  let file: number;
  try {
    file = openPlanFile(dir, name);
  } catch {
    return null;
  }
  try {
    return await use(file);
  } catch {
    return null;
  } finally {
    close(file);
  }
}

const readAll = promisify(readFile);
export const planBytes = (dir: string, name: string): Promise<Buffer | null> => withFile(dir, name, (file) => readAll(file));
const planText = async (dir: string, name: string) => (await planBytes(dir, name))?.toString("utf8") ?? null;

async function doc(dir: string, name: string): Promise<string> {
  const text = (await planText(dir, name)) ?? "";
  return mask(text.length > MAX_DOC ? `${text.slice(0, MAX_DOC)}\n\n(The rest of this file is not shown.)` : text);
}

const aimCache = new Map<string, { stamp: string; text: string }>();

// The first point under "Acceptance", as a heading or a bold line, when it tells an outcome in plain words.
async function aimOf(dir: string, name: string): Promise<string> {
  const path = join(dir, name);
  const stamp = stampOf(path);
  const known = aimCache.get(path);
  if (known?.stamp === stamp) return known.text;
  const first = (await doc(dir, name)).match(/^(?:#+\s*|\*\*)Acceptance\b[^\n]*\n\s*(?:[-*+]|\d+[.)])\s+(.*(?:\n[ \t]+\S.*)*)/m)?.[1] ?? "";
  const aim = say(first.replace(/^\[[ xX]\]\s+/, ""));
  const text = isOutcome(aim) ? aim : "";
  aimCache.set(path, { stamp, text });
  return text;
}

const rank = (name: string) => {
  const i = DOC_ORDER.indexOf(name);
  return i !== -1 ? i : name === "STATE.md" ? 99 : 50;
};

async function load(dir: string, stamp: string, old: Cached | undefined): Promise<Cached> {
  const [found, ...others] = await Promise.all(["STATE.md", "goal.md", "brief.md", "plan.md"].map((n) => planText(dir, n)));
  const [md = "", goal = "", brief_ = "", plan = ""] = [found, ...others].map((text) => text ?? "");
  let state = old?.state ?? EMPTY;
  let problem: string | null = null;
  try {
    if (md.trim() || !old) state = parseState(md);
  } catch (error) {
    problem = error instanceof Error ? error.message : "STATE.md could not be read";
  }
  if (found === null) problem = "STATE.md could not be read. It must be a regular file in the plan folder, not a link";
  return { stamp, state, problem, text: `${goal}\n${brief_}\n${plan}`, summary: summarize(md, goal, brief_) };
}

function summarize(md: string, goal: string, outcome: string): string {
  const found =
    outcome.match(/^Outcome:\s*(.+)$/m)?.[1] ??
    goal.match(/^[-*\s]*End state:?[*:\s]*(.+)$/im)?.[1] ??
    goal.match(/^# (?:Goal:\s*)?(.+)$/m)?.[1] ??
    md.match(/^Argument:\s*(.+)$/m)?.[1] ??
    "";
  return cutAt(brief(plain(found).replaceAll("**", ""), 1000), 280);
}

function list(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

// Links are skipped, so nothing outside the plan is listed. So are built files and copies of whole projects.
function readFolder(dir: string, inside: string): Folder {
  const all = list(join(dir, inside));
  const folder: Folder = { project: Boolean(inside) && all.some((e) => PROJECT.has(e.name)), odd: [], docs: [], dirs: [], pictures: [] };
  if (folder.project) return folder;
  for (const e of all) {
    const path = inside ? `${inside}/${e.name}` : e.name;
    if (!e.isFile() && (isDoc(path) || (path === "tickets" && !e.isDirectory()))) folder.odd.push(path);
    if (e.isDirectory() && !e.name.startsWith(".") && !BUILT.has(e.name)) folder.dirs.push(path);
    else if (!e.isFile()) continue;
    else if (isDoc(path)) folder.docs.push(path);
    else if (IMAGE.test(path)) {
      const s = statOf(join(dir, path));
      if (s) folder.pictures.push({ name: path, mtimeMs: s.mtimeMs, size: s.size, at: timeOf(s.mtimeMs) });
    }
  }
  return folder;
}

// The newest images. Only their headers are read, from the newest on, until there are enough.
async function planImages(dir: string, id: string, pictures: Picture[], tickets: string[], state: PlanState): Promise<PlanImage[]> {
  const stems = new Map(state.tickets.map(({ nn }) => [ticketFile({ state, tickets }, nn)?.slice(0, -3) ?? "", nn]));
  stems.delete("");
  const images: PlanImage[] = [];
  for (const { name, mtimeMs, size: bytes, at } of pictures.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? -1 : 1))) {
    if (images.length === MAX_IMAGES) break;
    const key = createHash("sha256").update(`${id}\n${name}\n${mtimeMs}\n${bytes}`).digest("hex").slice(0, 20);
    const size = await header(key, dir, name);
    if (size) images.push({ ...size, id: key, path: join(dir, name), name, nn: stems.get(stemIn(name, stems.keys()) ?? "") ?? null, at });
  }
  return images;
}

const readPart = promisify(read);
const sizes = new Map<string, Size | null>();

// The size of an image file, or null when its bytes are not an image. The key changes when the file does.
async function header(key: string, dir: string, name: string): Promise<Size | null> {
  const known = sizes.get(key);
  if (known !== undefined) return known;
  return withFile(dir, name, async (file) => {
    const { buffer, bytesRead } = await readPart(file, Buffer.alloc(HEADER_BYTES), 0, HEADER_BYTES, 0);
    const bytes = buffer.subarray(0, bytesRead);
    const size = imageType(bytes) ? imageSize(bytes) : null;
    sizes.set(key, size);
    return size;
  });
}
