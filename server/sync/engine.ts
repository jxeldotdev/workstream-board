// Keeps the documents of a plans folder the same as those in a bucket, in both directions.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { relative, resolve } from "node:path";
import { BucketError, type Bucket, type PutOptions } from "../bucket.ts";
import { isDoc } from "../doc.ts";
import { timeOf, Watches } from "../watch.ts";
import { isDeletion, openMemory, type Controls, type Memory } from "./base.ts";
import { DiskError, finishMoves, isCaseBlind, keepConflict, listConflicts, listDocs, LockedError, putBackWanted, readDoc, removeDoc, tidyAside, writeDoc, type Found } from "./disk.ts";
import { mergeTexts } from "./merge.ts";
import { decide, heldAs, IS_ORDERS, LINK, refusedNames, sameOnMac, unsafe } from "./rules.ts";
import { versionOf, type SecretCheck } from "./secrets.ts";
import { DELETED, type Held, type HoldReason, type SyncStatus } from "./types.ts";

// The keys in the bucket. Every other one is left alone.
const DOCS = "plans/"; // then <plan>/<path>: a document, or the mark that it was deleted
const MARKER = "changed.json"; // gets new content after each change, so other computers look only at this
const IDENTITY = "sync.json"; // the id of the bucket. Who finds none makes one before anything else
export const MOST = 5 * 1024 * 1024; // bytes of one document
const MANY = 20; // more deletions than this in a day need a person
const AT_ONCE = 6; // files at one time
const TRIES = 6; // for one file that others change all the time, until the next turn
const PATIENCE = 5_000; // milliseconds until a file that changes all the time is synced anyway

// In milliseconds. Only tests change them. They are measured with performance.now(), because a person can set the clock back.
export const TIMES = {
  look: 5_000, // between two looks at the marker
  list: 600_000, // between two full lists
  settle: 500, // a file that changed more recently can be half written
  gone: 3_000, // that no more files vanish, before a deletion goes to R2
  longest: 60_000, // wait after many errors
};

export type SyncOptions = {
  plans: string; // the plans folder
  state: string; // a folder for what the sync remembers, and the trash
  bucket: Bucket;
  secretIn: SecretCheck; // see openSecretCheck
  onStatus?: (status: SyncStatus) => void; // not for a new lastSync alone
  times?: Partial<typeof TIMES>;
};

export interface Sync {
  start(): void; // syncs until stop
  once(): Promise<SyncStatus>; // syncs until there is nothing left to do, or one error. Not together with start.
  status(): SyncStatus;
  isMine(): boolean; // whether this process does the sync now, and not another one
  controls: Controls; // call wake after a change
  wake(): void;
  stop(): Promise<void>; // after the files in hand
}

// Another process can do the sync of this state folder. Then this one only tells its status, and takes over when it ends.
export async function openSync(options: SyncOptions): Promise<Sync> {
  return new Engine(options, await openMemory(options.state));
}

class PlansGone extends Error {}

// was: the hash of the text that was deleted, when it is known. changedAt: when somebody last changed the file, on any computer.
type There = { text: string | null | typeof DELETED; bytes: Buffer | null; etag: string | null; was?: string; changedAt?: number | null; fault: [HoldReason, string] | null };
type Turn = { next: number; isDone: boolean }; // next: milliseconds until there is something to do

class Engine implements Sync {
  controls: Controls;
  #memory: Memory;
  #plans: string;
  #bucket: Bucket;
  #secretIn: SecretCheck;
  #times: typeof TIMES;
  #onStatus: (status: SyncStatus) => void;
  #status: SyncStatus;
  #savedAt = -Infinity;
  #saved = "";
  #held = new Map<string, Held>(); // by name
  #stuck = new Map<string, string>(); // names of which a text still waits in the own folder of the sync, with the reason

  #isReady = false; // the bucket keeps conditions
  #identity: string | undefined; // the ETag of its id
  #remote = new Map<string, { etag: string; size: number }>();
  #marker: string | null | undefined; // its ETag. undefined: not known
  #lookedAt = -Infinity;
  #listedAt = -Infinity;
  #done = new Map<string, string>(); // by name, the stamp and ETag at which there was nothing more to do
  #youngSince = new Map<string, number>();
  #gone = new Set<string>();
  #goneAt = 0;
  #leaving = new Map<string, string>(); // files to delete here, because R2 has the mark with this version
  #kept = new Map<string, string>(); // deletions that the person does not want, with their versions
  #turnAsked = 0; // the last turn that another process asked for, and that began
  #isFreed = false; // a name went away, so one that differs only in capitals may come
  #living = new Map<string, string>(); // refused names that are no deletion marks, with their ETags
  #errors = 0;

  #watches: Watches | null = null;
  #stopped = false;
  #running: Promise<void> | null = null;
  #wakeUp: (() => void) | null = null;
  #isWoken = false;

  constructor({ plans, bucket, secretIn, onStatus = () => {}, times }: SyncOptions, memory: Memory) {
    this.#memory = this.controls = memory;
    this.#plans = resolve(plans);
    this.#bucket = bucket;
    this.#secretIn = async (text) => (memory.isReleased(versionOf(text)) ? null : secretIn(text));
    this.#onStatus = onStatus;
    this.#times = { ...TIMES, ...times };
    this.#status = { ...memory.status(), state: "starting" };
  }

  status(): SyncStatus {
    return this.#status;
  }

  isMine(): boolean {
    return this.#memory.hasLock;
  }

  start(): void {
    if (this.#running) return;
    this.#watches = new Watches((path) => this.#isOurs(path) && this.#errors === 0 && this.wake());
    this.#running = this.#loop();
  }

  async once(): Promise<SyncStatus> {
    this.#running = (async () => {
      for (let turn = await this.#turn(); !turn.isDone && !this.#stopped; turn = await this.#turn()) await this.#sleep(turn.next);
    })();
    await this.#running;
    this.#running = null;
    return this.#status;
  }

  wake(): void {
    this.#isWoken = true;
    this.#wakeUp?.();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.wake();
    await this.#running;
    this.#watches?.keep(new Set());
    this.#memory.close();
  }

  #isOurs(path: string): boolean {
    const [plan, ...rest] = relative(this.#plans, path).split("/");
    return !plan!.startsWith(".") && (rest.length < 2 || isDoc(rest.join("/")));
  }

  async #loop(): Promise<void> {
    while (!this.#stopped) {
      const { next } = await this.#turn();
      await this.#sleep(next);
      // More changes often follow the first one.
      if (this.#isWoken && !this.#stopped) await this.#sleep(this.#times.settle, false);
      this.#isWoken = false;
    }
  }

  #sleep(time: number, canWake = true): Promise<void> {
    if (canWake && this.#isWoken) return Promise.resolve();
    return new Promise((done) => {
      const end = () => (clearTimeout(timer), (this.#wakeUp = null), done());
      const timer = setTimeout(end, Math.max(time, 1));
      this.#wakeUp = () => (canWake || this.#stopped) && end();
    });
  }

  // Never rejects. An error is in the status, and the wait grows with each one.
  async #turn(): Promise<Turn> {
    const { look, longest } = this.#times;
    try {
      if (!this.#memory.lock()) {
        this.#show(this.#memory.status());
        return { next: look, isDone: true };
      }
      // First, because a pause or a bucket that is away must not leave a file out of its place.
      this.#stuck = new Map([...finishMoves(this.#plans), ...tidyAside(this.#plans)]);
      await putBackWanted(this.#plans, this.#memory.trash);
      if (this.#memory.isPaused) {
        this.#tell({ state: "paused" });
        this.#turnAsked = this.#memory.turnsAsked();
        this.#endTurn();
        return { next: look, isDone: true };
      }
      const asked = this.#memory.turnsAsked();
      if (asked > this.#turnAsked) {
        this.#turnAsked = asked;
        this.#lookedAt = this.#listedAt = -Infinity;
      }
      const wait = await this.#sync();
      this.#errors = 0;
      const isDone = wait === Infinity;
      this.#tell(isDone ? { state: "synced", lastError: null, lastSync: new Date().toISOString() } : { state: this.#memory.isPaused ? "paused" : "syncing", lastError: null });
      if (isDone || this.#memory.isPaused) this.#endTurn();
      return { next: Math.min(wait, Math.max(this.#lookedAt + look - performance.now(), 0)), isDone: isDone || this.#memory.isPaused };
    } catch (error) {
      for (const [name, held] of this.#held) if (held.reason === "disk") this.#done.delete(name);
      const isGone = error instanceof PlansGone;
      if (!isGone) this.#errors++;
      try {
        this.#tell({ state: "failing", lastError: error instanceof Error ? error.message : String(error) });
        this.#endTurn();
      } catch {
        // The state folder itself is the problem, and the next turn tells it.
      }
      return { next: isGone ? look : Math.min(look * 2 ** (this.#errors - 1), longest) * (0.8 + Math.random() * 0.2), isDone: true };
    }
  }

  // After the status is saved, because who asked reads it then.
  #endTurn(): void {
    if (this.#turnAsked > this.#memory.turnsDone()) this.#memory.endTurn(this.#turnAsked);
  }

  #tell(change: Partial<SyncStatus>): void {
    const held = [...this.#held.values()].sort((a, b) => `${a.plan}/${a.path}`.localeCompare(`${b.plan}/${b.path}`));
    const next = { ...this.#status, ...change, held };
    this.#show(next);
    const toSave = JSON.stringify({ ...next, lastSync: null });
    if (toSave === this.#saved && performance.now() - this.#savedAt < 60_000) return;
    this.#memory.saveStatus(next);
    [this.#saved, this.#savedAt] = [toSave, performance.now()];
  }

  #show(next: SyncStatus): void {
    const isNew = JSON.stringify({ ...next, lastSync: null }) !== JSON.stringify({ ...this.#status, lastSync: null });
    this.#status = next;
    if (isNew) this.#onStatus(next);
  }

  // One pass over everything. Returns how long to wait for what is not done yet, or Infinity.
  async #sync(): Promise<number> {
    await this.#getReady();
    let found = this.#listDisk();
    this.#watch(found);
    if (await this.#lookAtBucket()) found = this.#listDisk();
    for (const [name, why] of this.#stuck) found.odd.set(name, why);

    const held = new Map<string, Held>();
    const hold = (name: string, reason: HoldReason, why: string, version: string | null = null) => held.set(name, { ...heldAs(name, reason, why), version });
    for (const [name, why] of found.odd) hold(name, "disk", why);
    // A linked folder needs nobody, but not when it was synced before, or when the bucket has documents of it.
    for (const [name, h] of held) if (h.why === LINK && !h.needsYou) h.needsYou = [this.#memory.known(), this.#remote].some((names) => [...names.keys()].some((other) => other.startsWith(name)));
    const isOdd = (name: string) => found.odd.has(name) || [name.indexOf("/"), name.lastIndexOf("/")].some((i) => found.odd.has(name.slice(0, i + 1)));
    this.#kept = this.#memory.kept();
    await this.#findMarks(found);
    for (const [name, why] of this.#refused(found)) hold(name, "name", why);

    const { mayGo, tooMany, wait: goneWait } = this.#deletions(found, isOdd);
    for (const [name, why] of tooMany) hold(name, "deletion", why, versionAt(this.#memory.known().get(name)!.etag));
    if (!found.docs.size && tooMany.size && !this.#kept.size) {
      this.#held = held;
      throw new PlansGone("The plans folder has no documents any more, so nothing is synced. Is its disk there? If you deleted all of them, confirm the deletions, or keep the files of a plan");
    }

    const confirmed = this.#memory.confirmed();
    const renamed = [...this.#held].filter(([name, h]) => h.reason === "name" && found.docs.has(name) && !held.has(name)).map(([name]) => name);
    const stillRenamed = this.#renamed(renamed, found);
    let wait = goneWait;
    const work: string[] = [];
    for (const name of new Set([...found.docs.keys(), ...this.#remote.keys(), ...this.#memory.known().keys()])) {
      if (held.has(name) || isOdd(name) || (this.#gone.has(name) && !mayGo.has(name))) continue;
      const doc = found.docs.get(name), before = this.#held.get(name);
      const isReleased = (before?.reason === "secret" && this.#memory.isReleased(before.version!)) || (before?.reason === "deletion there" && confirmed.get(name) === before.version) || (before !== undefined && isDeletion(before) && this.#kept.has(name)) || (renamed.includes(name) && !stillRenamed.has(name));
      if (this.#done.get(name) === seenAs(doc?.stamp, this.#remote.get(name)?.etag) && !isReleased) {
        if (before) held.set(name, before);
        continue;
      }
      const young = doc ? this.#youngFor(name, doc.changedAt) : 0;
      if (!young) work.push(name);
      else {
        wait = Math.min(wait, young);
        if (before) held.set(name, before);
      }
    }
    const heldBefore = this.#held;
    this.#held = held;

    if (work.length) {
      this.#tell({ state: "syncing" });
      this.#leaving.clear();
      if (!(await this.#settleAll(work, mayGo, found))) wait = Math.min(wait, this.#times.settle);
      if (!(await this.#deleteHere(heldBefore, found))) wait = Math.min(wait, this.#times.settle);
      if (this.#isFreed && [...held.values()].some((h) => h.reason === "name")) wait = Math.min(wait, this.#times.settle);
      this.#isFreed = false;
    }
    if (this.#memory.isUntold && !this.#stopped && !this.#memory.isPaused && !(await this.#tellOthers())) wait = Math.min(wait, this.#times.settle);
    this.#tell({ conflicts: listConflicts(this.#plans, found.plans) });
    return wait;
  }

  async #getReady(): Promise<void> {
    if (this.#isReady) return;
    if (!(await this.#bucket.checkConditions())) throw new BucketError(`${this.#bucket.who} did not answer clearly, so nothing is written yet`, true);
    await this.#findIdentity();
    this.#held = new Map(this.#memory.held().map((h) => [`${h.plan}/${h.path}`, h]));
    this.#isReady = true;
  }

  // Somebody can empty the bucket while this runs. Without a new base, old text of another computer would then replace newer text here.
  async #findIdentity(): Promise<void> {
    let found = await this.#bucket.get(IDENTITY, this.#identity);
    if (found === "same") return;
    if (!found) {
      await this.#bucket.put(IDENTITY, JSON.stringify({ id: randomUUID() }), null, { type: "application/json" });
      found = await this.#bucket.get(IDENTITY);
    }
    const id = found?.body.toString().match(/"id":\s*"([\w-]{8,})"/)?.[1];
    if (!id) throw new Error(`${IDENTITY} in the bucket cannot be read, so it is not clear what it holds`);
    if (!this.#memory.isOf(id, this.#plans)) {
      this.#keepBases();
      this.#memory.belongsTo(id, this.#plans);
      this.#done.clear();
    }
    this.#identity = found!.etag;
  }

  // A base that is not on disk may be the last copy of its text.
  #keepBases(): void {
    const why = "The bucket or the plans folder is another one than before";
    const isHere = (name: string, text: string) => {
      try {
        return readDoc(this.#plans, name)?.bytes.equals(Buffer.from(text)) ?? false;
      } catch {
        return false;
      }
    };
    const bases = [...this.#memory.known()].filter(([, k]) => k.isLive).map(([name]) => ({ name, text: this.#memory.base(name)!.text! }));
    this.#memory.trash.keep(bases.filter(({ name, text }) => !isHere(name, text)).map(({ name, text }) => ({ name, bytes: Buffer.from(text), why, mode: null })));
  }

  #listDisk(): Found {
    try {
      return listDocs(this.#plans);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const isNew = ![...this.#memory.known().values()].some((k) => k.isLive);
      if (code !== "ENOENT" || !isNew) throw new PlansGone(`The plans folder cannot be read (${code}), so nothing is synced`);
    }
    mkdirSync(this.#plans, { recursive: true });
    return listDocs(this.#plans);
  }

  #watch({ folders }: Found): void {
    if (!this.#watches) return;
    for (const folder of folders) this.#watches.add(folder);
    this.#watches.keep(folders);
  }

  // True when it asked the bucket. The marker is read first, so a change during the list shows in the next look.
  async #lookAtBucket(): Promise<boolean> {
    const now = performance.now();
    if (this.#marker !== undefined && now - this.#lookedAt < this.#times.look) return false;
    const marker = await this.#bucket.get(MARKER, this.#marker ?? undefined);
    const etag = marker === "same" ? this.#marker! : (marker?.etag ?? null);
    if (etag !== this.#marker || now - this.#listedAt >= this.#times.list) {
      const list = await this.#bucket.list(DOCS);
      await this.#findIdentity(); // after the list, so that no list of a new bucket counts for the old one
      this.#remote = new Map(list.map(({ key, ...seen }) => [key.slice(DOCS.length), seen] as const).filter(([name]) => isDoc(name.slice(name.indexOf("/") + 1)) && name.includes("/")));
      this.#listedAt = now;
      this.#memory.trash.tidy();
      for (const [name, held] of this.#held) if (held.reason === "disk") this.#done.delete(name);
    }
    this.#marker = etag;
    this.#lookedAt = now;
    return true;
  }

  // Nothing will be written to disk for these: the deletion marks, and the files that are deleted here.
  // A file that the person keeps comes back when the bucket has its text, and on a blind disk another name can be in its place.
  #isLeaving(name: string, isBlind: boolean): boolean {
    const known = this.#memory.known().get(name);
    return !(isBlind && this.#kept.has(name) && known?.isLive) && known?.etag === this.#remote.get(name)?.etag;
  }

  // Only its content tells that an object is a mark. A mark must not refuse another name, and nobody should hear of it.
  async #findMarks(found: Found): Promise<void> {
    for (const name of this.#refused(found).keys()) {
      const etag = this.#remote.get(name)?.etag;
      const why = unsafe(name);
      if (etag === undefined || (why !== null && why !== IS_ORDERS) || found.docs.has(name) || this.#living.get(name) === etag) continue;
      const there = await this.#there(name, null);
      if (there.text !== DELETED) {
        this.#living.set(name, etag);
        continue;
      }
      const base = this.#memory.base(name);
      if (base?.text) this.#keep(name, base.text, NOWHERE);
      this.#memory.setBase(name, { etag: there.etag!, text: null });
    }
  }

  // Names on disk count too, because another computer would refuse them.
  #refused({ docs, plans }: Found): Map<string, string> {
    const known = this.#memory.known(), isBlind = isCaseBlind(this.#plans, plans);
    const order = (names: Iterable<string>) => [...names].sort((a, b) => Number(known.has(b)) - Number(known.has(a)) || (a < b ? -1 : 1));
    const refused = refusedNames(order(docs.keys()), [], isBlind);
    const here = [...docs.keys()].filter((name) => !refused.has(name));
    for (const [name, why] of refusedNames(order([...this.#remote.keys()].filter((name) => !docs.has(name) && !this.#isLeaving(name, isBlind))), here, isBlind)) refused.set(name, why);
    return refused;
  }

  // Which files that are gone here may be deleted in R2, and which wait for a person, with the reason.
  #deletions({ docs }: Found, isOdd: (name: string) => boolean): { mayGo: Set<string>; tooMany: Map<string, string>; wait: number } {
    const known = this.#memory.known(), confirmed = this.#memory.confirmed();
    for (const [name, version] of confirmed) {
      const k = known.get(name);
      if (!docs.has(name) && k?.isLive && versionAt(k.etag) === version) continue;
      if (docs.has(name) && versionAt(this.#remote.get(name)?.etag ?? "") === version) continue;
      this.#memory.unconfirm(name);
      confirmed.delete(name);
    }
    for (const [name, version] of this.#kept) {
      if (versionAt(this.#remote.get(name)?.etag ?? "") === version) continue;
      this.#memory.unkeep(name);
      this.#kept.delete(name);
    }
    const live = [...known].filter(([, k]) => k.isLive).map(([name]) => name);
    const gone = live.filter((name) => !docs.has(name) && !isOdd(name) && !this.#kept.has(name) && this.#remote.get(name)?.etag === known.get(name)!.etag);
    const now = performance.now();
    if (gone.some((name) => !this.#gone.has(name))) this.#goneAt = now;
    this.#gone = new Set(gone);

    const alive = new Set(live.filter((name) => !this.#gone.has(name)).map(planOf));
    for (const name of docs.keys()) alive.add(planOf(name));
    const open = gone.filter((name) => !confirmed.has(name));
    const count = new Set([...this.#memory.today("deleted"), ...open]).size;
    const tooMany = new Map<string, string>();
    for (const name of open) {
      const before = this.#held.get(name);
      if (before?.reason === "deletion") tooMany.set(name, before.why); // also when a part of the plan came back
      else if (!alive.has(planOf(name))) tooMany.set(name, "Every document of this plan is gone from this computer");
      else if (count > MANY) tooMany.set(name, `${count} documents were deleted on this computer within a day`);
    }
    const wait = this.#goneAt + this.#times.gone - now;
    const may = gone.filter((name) => !tooMany.has(name));
    return wait > 0 && may.length ? { mayGo: new Set(), tooMany, wait } : { mayGo: new Set(may), tooMany, wait: Infinity };
  }

  // Deletes the files of which R2 has the mark, but too many at once wait for a person.
  async #deleteHere(heldBefore: Map<string, Held>, found: Found): Promise<boolean> {
    const confirmed = this.#memory.confirmed(), all = new Map(this.#leaving);
    const open = [...all].filter(([name, version]) => confirmed.get(name) !== version).map(([name]) => name);
    const count = new Set([...this.#memory.today("removed"), ...open]).size;
    for (const name of open) {
      const last = heldBefore.get(name);
      const why = last?.reason === "deletion there" ? last.why : count > MANY ? `${count} documents were deleted in the bucket within a day` : null;
      if (why === null) continue;
      this.#hold({ ...heldAs(name, "deletion there", why), version: all.get(name)! }, found.docs.get(name)?.stamp);
      all.delete(name);
    }
    for (const [name, twin] of this.#renamed(all.keys(), found)) {
      this.#hold(heldAs(name, "name", `In the bucket its name is now "${twin}", which differs only in capitals or accents, and another document here keeps that name away`), found.docs.get(name)?.stamp);
      all.delete(name);
    }
    return !all.size || this.#settleAll([...all.keys()], new Set(all.keys()), found);
  }

  // Which of these files must stay, each with its new name in the bucket: that one could not come here when they are deleted.
  #renamed(leaving: Iterable<string>, { docs, plans }: Found): Map<string, string> {
    const names = new Set(leaving), isBlind = isCaseBlind(this.#plans, plans);
    if (!names.size) return new Map();
    const there = [...this.#remote.keys()].filter((name) => !docs.has(name) && !this.#isLeaving(name, isBlind));
    const refused = refusedNames(there, [...docs.keys()].filter((name) => !names.has(name)), isBlind);
    const twins = new Map([...refused.keys()].map((name) => [sameOnMac(name), name]));
    return new Map([...names].flatMap((name) => (twins.has(sameOnMac(name)) ? [[name, twins.get(sameOnMac(name))!] as const] : [])));
  }

  // Milliseconds to wait for a file that an agent may still be writing, or 0.
  #youngFor(name: string, changedAt: number): number {
    const now = performance.now(), { settle } = this.#times;
    const age = Date.now() - changedAt;
    const since = this.#youngSince.get(name) ?? now;
    if (age >= settle || age < -settle || now - since > PATIENCE) {
      this.#youngSince.delete(name);
      return 0;
    }
    this.#youngSince.set(name, since);
    return Math.max(settle - age, 10);
  }

  // False when a file needs one more turn. After an error of the bucket, no other file starts. In a locked plan, none of its files does.
  async #settleAll(names: string[], mayGo: Set<string>, { docs }: Found): Promise<boolean> {
    const errors: unknown[] = [], locked = new Map<string, LockedError>();
    let isDone = true;
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      while (names.length && !errors.length) {
        if (this.#stopped || this.#memory.isPaused) return void (isDone = false);
        const name = names.shift()!;
        try {
          const lock = locked.get(planOf(name));
          if (lock) throw lock;
          if (!(await this.#settle(name, mayGo.has(name)))) isDone = false;
        } catch (error) {
          if (!(error instanceof DiskError)) errors.push(error);
          else this.#hold(heldAs(name, "disk", error.message), docs.get(name)?.stamp);
          if (!(error instanceof LockedError)) continue;
          locked.set(planOf(name), error);
          this.#done.delete(name); // try again in the next turn
        }
      }
    }));
    if (errors.length) throw errors[0];
    return isDone;
  }

  #hold(held: Held, stamp: string | undefined): void {
    const name = `${held.plan}/${held.path}`;
    this.#held.set(name, held);
    this.#done.set(name, seenAs(stamp, this.#remote.get(name)?.etag));
  }

  // Brings one file to the point where disk, base and R2 agree. Each round reads again, so a crash or another writer in between is no problem.
  async #settle(name: string, mayGo: boolean): Promise<boolean> {
    const memory = this.#memory, path = name.slice(name.indexOf("/") + 1);
    let last: There | null = null;
    for (let i = 0; i < TRIES; i++) {
      const there: There = (last = await this.#there(name, last));
      const here = readDoc(this.#plans, name);
      const hold = (reason: HoldReason, why: string, more: Partial<Held> = {}) => this.#hold({ ...heldAs(name, reason, why), ...more }, here?.stamp);
      if (there.fault) return hold(...there.fault), true;
      if (here && here.bytes.length > MOST) return hold("too big", `It has more than ${MOST / 1024 / 1024} MB`), true;
      const disk = here ? textIn(here.bytes) : null;
      if (here && disk === null) return hold("not text", "It is not a text in UTF-8"), true;

      const planned = memory.planned(name);
      if (planned) {
        if (disk !== null && versionOf(disk) === planned.version) memory.setBase(name, planned);
        memory.dropPlanned(name);
      }
      let base = memory.base(name);
      // Another program can put the same text there again, and then only the ETag is new.
      if (base && there.etag !== null && base.etag !== there.etag && (base.text ?? DELETED) === there.text) memory.setBase(name, (base = { ...base, etag: there.etag }));
      // Without a base, a text that is the deleted one is an old copy, and nobody brought it back.
      const isOldCopy = !base && disk !== null && there.text === DELETED && there.was === versionOf(disk);
      // Without a base, the side that still has the file wins over the deletion.
      const isKept = this.#isKept(name, there.etag) && (disk === null || there.text === DELETED);
      const todo = await decide({ disk, base: isKept ? null : isOldCopy ? disk : (base?.text ?? null), r2: there.text }, this.#secretIn);
      if (todo.do === "hold") return hold(todo.reason, todo.why, { line: todo.line, version: versionOf(disk!) }), true;

      // Each text is in the trash before it is replaced or removed.
      const keepHere = (why: string) => this.#keep(name, here!.bytes, why, here!.mode);
      if (todo.do === "nothing") {
        if (disk === null && base?.text) this.#keep(name, base.text, NOWHERE);
        if (there.etag === null) memory.setBase(name, null);
        else if (base?.etag !== there.etag || base.text !== disk) memory.setBase(name, { etag: there.etag, text: disk });
        if (there.text === DELETED) this.#isFreed = true;
        if (this.#kept.delete(name)) memory.unkeep(name);
        this.#done.set(name, seenAs(here?.stamp, there.etag ?? undefined));
        return true;
      }
      if (todo.do === "send") {
        if (typeof there.text === "string") this.#keep(name, there.text, "This computer sent a newer text to the bucket", here!.mode);
        await this.#put(name, disk!, there.etag, { changedAt: here!.changedAt });
      }
      if (todo.do === "fetch") {
        if (here) keepHere("A newer text came from the bucket");
        await this.#write(name, there.bytes ?? Buffer.from(there.text as string), here?.bytes ?? null, there);
      }
      if (todo.do === "delete here") {
        const version = versionAt(there.etag!);
        if (!mayGo || this.#leaving.get(name) !== version) return this.#leaving.set(name, version), !mayGo;
        if (memory.confirmed().get(name) !== version) memory.count("removed", name);
        keepHere("The file was deleted on another computer");
        // The base is set at once, else the next round keeps the same text a second time.
        if (removeDoc(this.#plans, name, here!.bytes)) memory.setBase(name, { etag: there.etag!, text: null });
      }
      if (todo.do === "delete there") {
        if (!mayGo) return false;
        this.#keep(name, there.text as string, "The file was deleted on this computer");
        if (!memory.confirmed().has(name)) memory.count("deleted", name);
        await this.#put(name, null, there.etag, { was: versionOf(there.text as string) });
      }
      if (todo.do === "merge") {
        const merged = mergeTexts(path, { disk: disk!, base: base?.text ?? null, r2: there.text as string });
        if (merged.conflict) keepConflict(this.#plans, name, here!);
        memory.plan(name, { version: versionOf(merged.text), etag: there.etag!, text: there.text as string });
        if (merged.text !== disk) {
          keepHere("It was merged with the text in the bucket");
          await this.#write(name, Buffer.from(merged.text), here!.bytes, there);
        }
      }
    }
    return false;
  }

  // The base is set at once, because an agent can change the new text before the next round reads it.
  async #write(name: string, bytes: Buffer, old: Buffer | null, there: There): Promise<void> {
    if (await writeDoc(this.#plans, name, bytes, old, { changedAt: there.changedAt })) this.#memory.setBase(name, { etag: there.etag!, text: there.text as string });
  }

  #keep(name: string, text: string | Buffer, why: string, mode: number | null = null): void {
    this.#memory.trash.keep([{ name, bytes: Buffer.from(text as string), why, mode }]);
  }

  #isKept(name: string, etag: string | null): boolean {
    return etag !== null && this.#kept.get(name) === versionAt(etag);
  }

  // What R2 holds. It asks only when the base or the last round does not have it already.
  async #there(name: string, last: There | null): Promise<There> {
    const none: There = { text: null, bytes: null, etag: null, fault: null };
    const seen = this.#remote.get(name);
    if (!seen) return none;
    if (last && last.etag === seen.etag) return last;
    const known = this.#memory.known().get(name);
    const comesBack = known?.isLive && this.#isKept(name, seen.etag); // only the bucket has the time of the file
    if (known?.etag === seen.etag && !comesBack) return { ...none, etag: seen.etag, text: this.#memory.base(name)!.text ?? DELETED };
    if (seen.size > MOST) return { ...none, etag: seen.etag, fault: ["too big", `The one in the bucket has more than ${MOST / 1024 / 1024} MB`] };
    const found = await this.#bucket.get(DOCS + name);
    if (!found) {
      this.#remote.delete(name);
      return none;
    }
    const { etag, body, metadata } = found;
    this.#remote.set(name, { etag, size: body.length });
    if (metadata.deleted !== undefined) return { ...none, etag, text: DELETED, was: metadata.was };
    const text = textIn(body);
    return { text, bytes: body, etag, changedAt: timeIn(metadata.changed), fault: text === null ? ["not text", "The one in the bucket is not a text in UTF-8"] : null };
  }

  // Null is the deleted mark, and `was` the hash of the text that was there. Whatever the answer is, the next round finds out what R2 holds.
  async #put(name: string, text: string | null, old: string | null, { was = "", changedAt = Date.now() } = {}): Promise<void> {
    this.#memory.isUntold = true;
    const at = new Date().toISOString();
    // With equal content the ETag would be the same, and nobody would see the deletion.
    const mark = JSON.stringify({ deleted: at, id: randomUUID() });
    const options: PutOptions = text === null ? { type: "application/json", metadata: { deleted: at, was } } : { type: "text/markdown; charset=utf-8", metadata: { changed: timeOf(Math.min(changedAt, Date.now())) } };
    const put = await this.#bucket.put(DOCS + name, text ?? mark, old, options);
    const isStored = put.state === "stored";
    this.#remote.set(name, { etag: isStored ? put.etag : "", size: 0 });
    if (isStored) this.#memory.setBase(name, { etag: put.etag, text });
  }

  // False when another computer told something first, so look again.
  async #tellOthers(): Promise<boolean> {
    const put = await this.#bucket.put(MARKER, JSON.stringify({ at: new Date().toISOString(), id: randomUUID() }), this.#marker ?? null, { type: "application/json" });
    const isStored = put.state === "stored";
    this.#marker = isStored ? put.etag : undefined;
    if (isStored) this.#memory.isUntold = false;
    return isStored;
  }
}

const NOWHERE = "The file is gone from this computer and from the bucket";
const planOf = (name: string) => name.slice(0, name.indexOf("/"));
// A deletion is of the text that has this ETag in R2.
const versionAt = (etag: string) => etag.replaceAll('"', "");
const seenAs = (stamp = "", etag = "") => `${stamp}|${etag}`;

// Null when the bucket does not tell it. A clock there can be wrong, but no file is from the future.
function timeIn(changed: string | undefined): number | null {
  const at = Date.parse(changed ?? "");
  return at > 0 ? Math.min(at, Date.now()) : null;
}

// Null when it is not UTF-8.
function textIn(bytes: Buffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}
