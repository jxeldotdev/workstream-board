// Reads and writes the documents in the plans folder, so that no text of an agent is lost.
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, utimesSync, writeFileSync, type Dirent, type Stats } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { isDoc } from "../doc.ts";
import { statOf, timeOf } from "../watch.ts";
import { LINK } from "./rules.ts";
import type { Trash } from "./trash.ts";
import type { Conflict } from "./types.ts";

// A name is <plan>/<path>. The stamp changes with the file.
export type Listed = { stamp: string; changedAt: number };
export type Doc = { bytes: Buffer; stamp: string; mode: number; changedAt: number };
// odd: what is there but cannot be synced, with the reason. A folder ends with "/", and stands for all that is in it.
export type Found = { docs: Map<string, Listed>; odd: Map<string, string>; folders: Set<string>; plans: string[] };

// The message says in plain words why a file cannot be read or written.
export class DiskError extends Error {}
// Another program keeps the lock of the plan folder. It can pass at any moment.
export class LockedError extends DiskError {}

const INSIDE = ["tickets", "research"];
// The own folder of the sync in the plans folder. The board and the lists of plans skip it, because it is hidden.
const ASIDE = ".workstream-sync";
const NOT_UTF_8 = "Its name is not UTF-8"; // in such a name, Node has the sign \ufffd
const KEPT = 60_000; // milliseconds that a replaced file stays there, for a program that still writes to it
const PATIENCE = 10_000; // milliseconds for the lock of a plan folder, and for mv
const TRIES = 5;

// An entry there is <time>-<random id>-new for a text that is not at its place yet, or has the hashes of the texts and the kind.
const ENTRY = /^((\d+)-[\w-]{36})-(?:new|([0-9a-f]{64})(?:-([0-9a-f]{64}))?(?:-(swap|replace|delete))?)$/;
type Entry = {
  path: string;
  stem: string; // the path up to the random id
  at: number;
  old: string | null; // the hash of the text that leaves its place
  next: string | null; // the hash of the one that comes there
  // swap: it holds the next text, and after the exchange the old one. replace and delete: it holds the old one.
  // null: nobody needs it. After KEPT it is removed if it still holds `old`, and else a person must see it.
  kind: string | null;
  names: string[];
};

const hashOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const stampOf = (s: Stats) => `${s.ino} ${s.size} ${s.mtimeMs} ${s.ctimeMs}`;
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "unknown error";
const lookAt = (path: string) => lstatSync(path, { throwIfNoEntry: false });

// Throws when the plans folder itself cannot be read. Any other fault is in `odd`, so that it never looks like a deletion.
export function listDocs(root: string): Found {
  const found: Found = { docs: new Map(), odd: new Map(), folders: new Set([root]), plans: [] };
  for (const e of readdirSync(root, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    if (e.isDirectory()) listFolder(root, e.name, "", found);
    else if (e.isSymbolicLink() && statOf(join(root, e.name))?.isDirectory()) found.odd.set(`${e.name}/`, LINK);
  }
  return found;
}

function listFolder(root: string, plan: string, inside: string, found: Found): void {
  const folder = inside ? `${plan}/${inside}` : plan;
  let all: Dirent[];
  try {
    all = readdirSync(join(root, folder), { withFileTypes: true });
  } catch (error) {
    if (codeOf(error) === "ENOENT" && plan.includes("\ufffd")) found.odd.set(`${folder}/`, NOT_UTF_8);
    else if (codeOf(error) !== "ENOENT") found.odd.set(`${folder}/`, `It cannot be read (${codeOf(error)})`);
    return;
  }
  found.folders.add(join(root, folder));
  if (!inside) found.plans.push(plan);
  for (const e of all) {
    const name = `${folder}/${e.name}`;
    if (e.name.startsWith(".")) continue;
    if (!inside && INSIDE.includes(e.name)) {
      if (e.isDirectory()) listFolder(root, plan, e.name, found);
      else found.odd.set(`${name}/`, e.isSymbolicLink() ? LINK : "It is not a folder");
    } else if (isDoc(name.slice(plan.length + 1))) {
      const s = statOrError(join(root, name));
      if (typeof s === "string") found.odd.set(name, `It cannot be read (${s})`);
      else if (!s) {
        if (e.name.includes("\ufffd")) found.odd.set(name, NOT_UTF_8);
      } else if (s.isFile()) found.docs.set(name, { stamp: stampOf(s), changedAt: s.mtimeMs });
      else found.odd.set(name, s.isSymbolicLink() ? LINK : "It is not a file");
    }
  }
}

// Whether this disk finds agents.md also as AGENTS.md. True when that is not sure. `plans` are names in the folder.
export function isCaseBlind(root: string, plans: string[]): boolean {
  if (process.platform !== "linux") return true;
  const swapped = (name: string) => (name === name.toLowerCase() ? name.toUpperCase() : name.toLowerCase());
  const inside = plans.find((plan) => swapped(plan) !== plan);
  const here = statOf(root), above = statOf(dirname(root));
  if (inside === undefined && (here?.dev !== above?.dev || swapped(basename(root)) === basename(root))) return here !== undefined;
  const path = inside === undefined ? root : join(root, inside), twin = lookAt(join(dirname(path), swapped(basename(path))));
  return twin !== undefined && twin.ino === lookAt(path)?.ino;
}

function statOrError(path: string): Stats | undefined | string {
  try {
    return lookAt(path);
  } catch (error) {
    return codeOf(error);
  }
}

const worded = (what: string, error: unknown) => (error instanceof DiskError ? error : new DiskError(`It cannot be ${what} (${codeOf(error)})`));

function inWords<T>(what: string, work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw worded(what, error);
  }
}

async function inWordsToo<T>(what: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw worded(what, error);
  }
}

// Null when it is not there, also when only a file is there whose name has other capitals.
export const readDoc = (root: string, name: string): Doc | null => inWords("read", () => read(root, name));

function read(root: string, name: string): Doc | null {
  for (let folder = dirname(name); folder !== "."; folder = dirname(folder)) {
    const s = lookAt(join(root, folder));
    if (!s) return null;
    if (!s.isDirectory()) throw new DiskError(LINK);
  }
  let file: number;
  try {
    file = openSync(join(root, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return null;
    if (codeOf(error) === "ELOOP") throw new DiskError(LINK);
    throw error;
  }
  try {
    if (!hasExactName(root, name)) return null;
    const before = fstatSync(file);
    if (!before.isFile()) throw new DiskError("It is not a file");
    // With a stamp from before the read, a change during it is seen later.
    return { bytes: readFileSync(file), stamp: stampOf(before), mode: before.mode & 0o777, changedAt: before.mtimeMs };
  } finally {
    closeSync(file);
  }
}

// A Mac finds Plan.md under the name plan.md too. Only the list of a folder tells the real name.
// The folder in between is not checked: the lists leave out a folder Tickets, so its files would look deleted.
function hasExactName(root: string, name: string): boolean {
  const plan = name.slice(0, name.indexOf("/"));
  return readdirSync(join(root, dirname(name))).includes(basename(name)) && readdirSync(root).includes(plan);
}

// On such a disk a new file of the plan Trains would come into the folder trains, and look like one of another plan.
// A folder without documents gets the new name, and one with documents stays.
function claimFolder(root: string, plan: string): void {
  const inode = lookAt(join(root, plan))?.ino, all = inode === undefined ? [] : readdirSync(root);
  const twin = all.includes(plan) ? undefined : all.find((other) => lookAt(join(root, other))?.ino === inode);
  if (twin === undefined) return;
  const found: Found = { docs: new Map(), odd: new Map(), folders: new Set(), plans: [] };
  listFolder(root, twin, "", found);
  if (!found.docs.size) renameSync(join(root, twin), join(root, plan));
  if (!readdirSync(root).includes(plan)) throw new DiskError(`The folder "${twin}" is there, and its name differs only in capitals or accents`);
}

// Replaces the file only if it still holds `old`, or for null only if there is none. False: it changed, so decide again.
// `mode` is for a new file, and one that is replaced keeps its own. What is replaced must be in the trash before.
// `changedAt` is for a new file too. One that is replaced is new from now on, else an agent that read the old text would not notice.
type New = { mode?: number; changedAt?: number | null };
export const writeDoc = (root: string, name: string, bytes: Buffer, old: Buffer | null, as: New = {}): Promise<boolean> => inWordsToo("written", () => write(root, name, bytes, old, as));

async function write(root: string, name: string, bytes: Buffer, old: Buffer | null, { mode = 0o666, changedAt = null }: New): Promise<boolean> {
  claimFolder(root, name.slice(0, name.indexOf("/")));
  makeFolders(root, dirname(name));
  const stem = asideStem(root), next = join(`${stem}-new`, name);
  try {
    mkdirSync(dirname(next), { recursive: true });
    writeWhole(next, bytes, mode);
    if (!old && changedAt !== null) utimesSync(next, changedAt / 1000, changedAt / 1000);
    if (!old) return putNew(next, join(root, name));
    return await locked(join(root, name.slice(0, name.indexOf("/"))), () => replace(root, name, old, stem, hashOf(bytes)));
  } finally {
    rmSync(`${stem}-new`, { recursive: true, force: true });
  }
}

// What can take the lock of a folder. Each says a line when it has it, and keeps it until its input ends. macOS has no flock.
const LOCKERS: [string, (folder: string) => string[]][] = [
  ["flock", (folder) => [folder, "sh", "-c", "echo; exec cat"]],
  ["python3", (folder) => ["-IS", "-c", "import fcntl, os, sys; fcntl.flock(os.open(sys.argv[1], os.O_RDONLY), fcntl.LOCK_EX); print(flush=True); sys.stdin.read()", folder]],
];
let isLockMissing = false;

// state.py takes the same lock, so neither replaces what the other one just wrote.
async function locked<T>(folder: string, work: () => Promise<T>): Promise<T> {
  for (const [program, args] of LOCKERS) {
    // flock makes a file for a name that is not there, and "/." stops that.
    const keeper = spawn(program, args(`${folder}/.`), { stdio: ["pipe", "pipe", "ignore"] });
    keeper.stdin.on("error", () => {});
    const answer = await new Promise<"locked" | "late" | "cannot">((done) => {
      const timer = setTimeout(done, PATIENCE, "late");
      const end = (answer: "locked" | "cannot") => (clearTimeout(timer), done(answer));
      keeper.stdout.once("data", () => end("locked"));
      keeper.once("error", () => end("cannot"));
      keeper.once("close", () => end("cannot"));
    });
    if (answer === "late") {
      keeper.kill("SIGKILL");
      keeper.stdin.destroy();
      keeper.stdout.destroy();
      throw new LockedError("Another program keeps the plan folder locked, or the lock does not answer");
    }
    if (answer === "cannot") continue;
    try {
      return await work();
    } finally {
      keeper.stdin.end();
    }
  }
  if (!isLockMissing) console.error("Workstream board: neither flock nor python3 can lock a plan folder, so state.py can undo a change that the sync writes in the same moment");
  isLockMissing = true;
  return work();
}

// With mv --exchange, the file is there at every moment, also after a crash. Without it, see `moveAndPut`.
async function replace(root: string, name: string, old: Buffer, stem: string, newHash: string): Promise<boolean> {
  const target = join(root, name), oldHash = hashOf(old), now = read(root, name);
  if (!now?.bytes.equals(old)) return false;
  const swap = `${stem}-${oldHash}-${newHash}-swap`, other = join(swap, name);
  chmodSync(join(`${stem}-new`, name), now.mode);
  renameSync(`${stem}-new`, swap);
  await exchange(other, target);
  const out = hashAt(other);
  if (out === oldHash) return finish(swap, stem, oldHash), true;
  if (out === newHash) {
    renameSync(swap, `${stem}-new`);
    return moveAndPut(root, name, old, stem, newHash);
  }
  // An editor that knows no lock saved a moment ago. Its text goes back, and what comes out then must be ours.
  await exchange(other, target);
  finishSwap(root, { path: swap, stem, old: oldHash, next: newHash, names: [name] });
  return false;
}

// It can fail or be stopped after it exchanged, so only the files tell what happened.
const exchange = (a: string, b: string): Promise<void> => new Promise((done) => execFile("mv", ["--exchange", "-T", a, b], { timeout: PATIENCE, killSignal: "SIGKILL" }, () => done()));

// What a swap leaves, also after a crash. A text that is not one of the two is new to us, so a person must see it.
function finishSwap(root: string, { path, stem, old, next, names }: Omit<Entry, "at" | "kind">): void {
  const name = names[0], hash = name === undefined ? null : hashAt(join(path, name));
  if (hash !== null && hash !== old && hash !== next) keepFile(root, name!, join(path, name!));
  finish(path, stem, hash ?? old!);
}

// The way without an exchange. The file is away for less than a millisecond, and after a crash until `finishMoves`.
// When a program makes a new file in that time, its text goes to conflicts/.
function moveAndPut(root: string, name: string, old: Buffer, stem: string, newHash: string): boolean {
  const next = join(`${stem}-new`, name), oldHash = hashOf(old);
  const taken = `${stem}-${oldHash}-${newHash}-replace`;
  if (!takeAway(root, name, old, taken)) return false;
  chmodSync(next, lstatSync(join(taken, name)).mode & 0o777);
  while (!putNew(next, join(root, name))) setAsideOther(root, name, join(taken, name));
  finish(taken, stem, oldHash);
  return true;
}

// Moves the file into the folder `to`. False: it does not hold `old`, and it stays where it is.
function takeAway(root: string, name: string, old: Buffer, to: string): boolean {
  if (!read(root, name)?.bytes.equals(old)) return false;
  const file = join(to, name);
  let isMoved = false;
  mkdirSync(dirname(file), { recursive: true });
  try {
    // It can have got other capitals since it was read, and then it is another document.
    if (hasExactName(root, name)) {
      renameSync(join(root, name), file);
      isMoved = true;
    }
  } catch (error) {
    if (codeOf(error) !== "ENOENT") throw error;
  } finally {
    if (!isMoved) rmSync(to, { recursive: true, force: true });
  }
  if (!isMoved) return false;
  if (hashAt(file) === hashOf(old)) return true;
  putBack(root, name, to);
  return false;
}

// A program made a new file in the short time without one. It can hold all of the text or only a new line, so a person must look.
// When that cannot be done, the file `ours` goes to conflicts/.
function setAsideOther(root: string, name: string, ours: string): void {
  try {
    const other = read(root, name);
    if (!other) {
      if (!lookAt(join(root, name))) return;
      throw new DiskError("A file came to its place whose name differs only in capitals or accents");
    }
    keepCopy(root, name, other.bytes, other.mode);
    takeAway(root, name, other.bytes, `${asideStem(root)}-${hashOf(other.bytes)}`);
  } catch (error) {
    keepFile(root, name, ours);
    throw error;
  }
}

function putBack(root: string, name: string, taken: string): void {
  const file = join(taken, name);
  makeFolders(root, dirname(name));
  if (!putNew(file, join(root, name))) keepFile(root, name, file);
  rmSync(taken, { recursive: true, force: true });
}

// From now on, the entry waits only for programs that still write to its file.
const finish = (path: string, stem: string, hash: string): void => renameSync(path, `${stem}-${hash}`);

// Null when there is no file.
function hashAt(path: string): string | null {
  return lookAt(path)?.isFile() ? hashOf(readFileSync(path)) : null;
}

// Each folder on the way must be a real one. The plans folder itself is never made here, because it can be a disk that is gone.
function makeFolders(root: string, inside: string, mode = 0o777): void {
  let folder = root;
  for (const part of inside.split("/")) {
    folder = join(folder, part);
    try {
      mkdirSync(folder, { mode });
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
      if (!lstatSync(folder).isDirectory()) throw new DiskError(`${relative(root, folder)} is a link or no folder, and only real ones are synced`);
    }
  }
}

function asideStem(root: string): string {
  makeFolders(root, ASIDE, 0o700);
  return join(root, ASIDE, `${Date.now()}-${randomUUID()}`);
}

function writeWhole(path: string, bytes: Buffer, mode: number): void {
  const file = openSync(path, "wx", mode);
  try {
    writeFileSync(file, bytes);
    fsyncSync(file); // else a power cut can leave an empty file under the new name
  } finally {
    closeSync(file);
  }
}

// False when there is a file already. A link never replaces one, and a rename would.
function putNew(from: string, to: string): boolean {
  try {
    linkSync(from, to);
    return true;
  } catch (error) {
    if (codeOf(error) === "EEXIST") return false;
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK"].includes(codeOf(error))) throw error;
  }
  try {
    copyFileSync(from, to, constants.COPYFILE_EXCL);
    return true;
  } catch (error) {
    if (codeOf(error) === "EEXIST") return false;
    throw error;
  }
}

// What the own folder holds, with the names of the documents in each entry. The oldest first.
function listAside(root: string): Entry[] {
  const aside = join(root, ASIDE);
  if (!lookAt(aside)?.isDirectory()) return [];
  return readdirSync(aside).sort().flatMap((entry) => {
    const [, stem, at, old = null, next = null, kind = null] = entry.match(ENTRY) ?? [];
    if (!stem) return [];
    const path = join(aside, entry);
    const files = old === null ? [] : readdirSync(path, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory());
    return { path, stem: join(aside, stem), at: Number(at), old, next, kind, names: files.map((e) => relative(path, join(e.parentPath, e.name))) };
  });
}

// Returns the files for which it did not work, with the reason. Their entries stay for the next time.
function eachAside(root: string, work: (entry: Entry) => void): Map<string, string> {
  const stuck = new Map<string, string>();
  for (const entry of listAside(root)) {
    try {
      work(entry);
    } catch (error) {
      if (!entry.names.length) throw error;
      for (const name of entry.names) stuck.set(name, `A text of it waits in ${ASIDE}. ${worded("moved from there", error).message}`);
    }
  }
  return stuck;
}

// Ends what a crash left half done. Only the process that syncs calls it, first in each turn, while it writes nothing.
// The files that it returns must wait, because one that is not at its place would look deleted.
export function finishMoves(root: string): Map<string, string> {
  return eachAside(root, (entry) => {
    const { path, stem, old, kind, names: [name] } = entry;
    if (!kind) return;
    if (name === undefined) rmSync(path, { recursive: true, force: true });
    else if (kind === "swap") finishSwap(root, entry);
    else if (!lookAt(join(root, name))) putBack(root, name, path);
    else if (kind === "replace" && !isOurs(root, name, entry)) giveBack(root, name, path);
    else {
      const hash = hashAt(join(path, name));
      if (hash !== null && hash !== old) keepFile(root, name, join(path, name));
      finish(path, stem, hash ?? old!);
    }
  });
}

// Whether the file at its place is the new one of this entry, maybe with a later change.
function isOurs(root: string, name: string, { stem, next }: Entry): boolean {
  const target = join(root, name);
  return lookAt(target)?.ino === lookAt(join(`${stem}-new`, name))?.ino || hashAt(target) === next;
}

// After the crash, a program made a new file. It may have only a new line, so the whole text goes back to its place.
function giveBack(root: string, name: string, taken: string): void {
  try {
    setAsideOther(root, name, join(taken, name));
  } catch (error) {
    if (!(error instanceof DiskError)) throw error;
  }
  putBack(root, name, taken);
}

// Removes what is old in the own folder. When a program still wrote to a replaced file, that text goes to conflicts/.
// Returns the files for which that did not work, with the reason.
export function tidyAside(root: string, now = Date.now()): Map<string, string> {
  const stuck = eachAside(root, ({ path, at, old, names }) => {
    if (now - at < KEPT) return;
    for (const name of names) {
      const hash = hashAt(join(path, name));
      if (hash !== null && hash !== old) keepFile(root, name, join(path, name));
    }
    rmSync(path, { recursive: true, force: true });
  });
  try {
    rmdirSync(join(root, ASIDE));
  } catch {
    // It is not there, or it still holds something.
  }
  return stuck;
}

// Removes the file if it still holds `old`, which must be in the trash before. False: it changed, so decide again.
export const removeDoc = (root: string, name: string, old: Buffer): boolean => inWords("moved to the trash", () => {
  const stem = asideStem(root), hash = hashOf(old), taken = `${stem}-${hash}-delete`;
  if (!takeAway(root, name, old, taken)) return false;
  finish(taken, stem, hash);
  return true;
});

// Writes the copies that a person wants back to their places. Only the process that syncs calls it, after `finishMoves`.
export async function putBackWanted(root: string, trash: Trash): Promise<void> {
  const lockedPlans = new Set<string>();
  for (const id of trash.wanted()) {
    let plan = "";
    try {
      const copy = trash.read(id);
      plan = copy?.name.split("/")[0] ?? "";
      if (lockedPlans.has(plan)) continue;
      if (copy) await putBackOne(root, trash, copy);
      trash.answer(id, null);
    } catch (error) {
      if (!(error instanceof DiskError)) throw error;
      if (error instanceof LockedError) lockedPlans.add(plan);
      else trash.answer(id, error.message);
    }
  }
}

async function putBackOne(root: string, trash: Trash, copy: NonNullable<ReturnType<Trash["read"]>>): Promise<void> {
  const { name, bytes } = copy;
  for (let i = 0; i < TRIES; i++) {
    const here = readDoc(root, name);
    if (here?.bytes.equals(bytes)) return;
    if (here) trash.keep([{ name, bytes: here.bytes, mode: here.mode, why: "An older copy was put back in its place" }]);
    // Of a text that only the bucket had, nobody knows whether its file was private.
    if (await writeDoc(root, name, bytes, here?.bytes ?? null, { mode: copy.mode ?? 0o600 })) return;
  }
  if (lookAt(join(root, name)) && !readDoc(root, name)) throw new DiskError("It cannot be put back, because a file is there whose name differs only in capitals or accents");
  throw new DiskError("It cannot be put back, because the file changes all the time");
}

// Keeps a text in conflicts/ of its plan. The same text again makes no second copy.
export const keepConflict = (root: string, name: string, { bytes, mode }: Pick<Doc, "bytes" | "mode">): void => inWords("copied to conflicts/", () => keepCopy(root, name, bytes, mode));

const keepFile = (root: string, name: string, file: string): void => keepCopy(root, name, readFileSync(file), lstatSync(file).mode & 0o777);

function keepCopy(root: string, name: string, bytes: Buffer, mode: number): void {
  const slash = name.indexOf("/"), folder = join(name.slice(0, slash), "conflicts", dirname(name.slice(slash + 1)));
  const hash = hashOf(bytes), size = 8;
  const stem = Buffer.from(name.slice(name.lastIndexOf("/") + 1, -3)).subarray(0, 255 - size - ".".length - ".md".length).toString().replace(/\ufffd+$/, "");
  makeFolders(root, folder);
  const next = `${asideStem(root)}-new`;
  try {
    writeWhole(next, bytes, mode);
    // A person can have changed the copy that has this name, so then it gets another part of the hash.
    for (let i = 0; i < hash.length; i += size) {
      const copy = join(root, folder, `${stem}.${hash.slice(i, i + size)}.md`);
      if (putNew(next, copy) || hashAt(copy) === hash) return;
    }
    throw new DiskError("There are too many changed copies of it in conflicts/");
  } finally {
    rmSync(next, { force: true });
  }
}

// The copies that a person did not remove yet.
export function listConflicts(root: string, plans: string[]): Conflict[] {
  return plans.flatMap((plan) => ["", ...INSIDE].flatMap((inside) => {
    const folder = inside ? `conflicts/${inside}` : "conflicts";
    let names: string[] = [];
    try {
      names = readdirSync(join(root, plan, folder));
    } catch {
      // Most plans have none.
    }
    return names.sort().flatMap((file) => {
      const stem = file.match(/^(.+)\.[0-9a-f]{8}\.md$/)?.[1], s = stem && statOf(join(root, plan, folder, file));
      return s ? [{ plan, path: `${inside && `${inside}/`}${stem}.md`, copy: `${folder}/${file}`, at: timeOf(s.mtimeMs) }] : [];
    });
  }));
}
