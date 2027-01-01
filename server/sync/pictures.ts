// Sends the pictures that the board shows to the bucket, and brings those of other computers when somebody opens one.
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BucketError, type Bucket } from "../bucket.ts";
import { imageSize, imageType, MAX_IMAGES, type PlanImage } from "../image.ts";
import { mask } from "../mask.ts";
import { statOf } from "../watch.ts";
import { MOST, openCompressor, Unfit, type Compressor } from "./compress.ts";
import { PictureCache } from "./picture-cache.ts";
import { lookAtMemory, openPictureMemory, type PictureMemory } from "./picture-memory.ts";
import { unsafe } from "./rules.ts";

// The keys in the bucket. Each computer writes only in its own folder, so two never overwrite each other.
const ALL = "pictures/"; // then <computer>/<file>, and <computer>/lists/<plan>.json: the pictures that it shows of this plan
const INDEX = `${ALL}index.json`; // the ETag of every list, so one small read tells all that is new. All computers write it
const MOST_READ = 30 * 1024 * 1024; // bytes of an original. The board shows no larger one
const MOST_CACHED = 300 * 1024 * 1024;
const TRIES = 8; // for the index, when other computers write it too
const SAMPLE = 6; // pictures that are compressed to estimate the size of all
const DAY = 24 * 60 * 60 * 1000;

// In milliseconds. Only tests change them.
export const PICTURE_TIMES = {
  look: 30_000, // between two looks at the index and at the plans
  settle: 3_000, // a file that changed more recently can be half written
  keep: 30 * DAY, // that a picture stays in the bucket after the board stopped to show it
  longest: 600_000, // wait after many errors
};

// A picture of another computer. from: its folder in the bucket.
export type FarPicture = PlanImage & { from: string; file: string };
type Plan = { id: string; dir: string; images: PlanImage[] };
export type PictureSource = {
  plans: () => Promise<ReadonlyMap<string, Plan> | null>; // as they are on disk now, or null when that is not known
  read: (dir: string, name: string) => Promise<Buffer | null>; // a file of a plan, such as planBytes
};
export type Opened = { image: Buffer } | { status: number; error: string };
export type PictureOptions = {
  state: string; // the folder of the sync
  bucket: Bucket;
  source: PictureSource;
  maySend: () => boolean; // false in a pause, after an error, and while another process does the sync
  mayLook: () => boolean;
  onNews?: () => void; // other pictures of other computers
  onError?: (error: string) => void; // each new one once
  times?: Partial<typeof PICTURE_TIMES>;
};

export async function openPictures(options: PictureOptions): Promise<Pictures> {
  return new Pictures(options, await openPictureMemory(options.state), await openCompressor());
}

type Index = { id: string; lists: Record<string, string> }; // by <computer>/<plan>
type Far = { told: string; plan: string; pictures: FarPicture[] };

export class Pictures {
  #o: Required<PictureOptions>;
  #times: typeof PICTURE_TIMES;
  #memory: PictureMemory;
  #cache: PictureCache;
  #compressor: Compressor;
  #index: Index | null = null;
  #indexEtag: string | undefined;
  #far = new Map<string, Far>(); // by <computer>/<plan>
  #news = 0; // grows when `of` can give something else
  #shown = new Map<string, { plan: Plan; news: number; pictures: FarPicture[] }>();
  #fetching = new Map<string, Promise<Opened>>();
  #stop = new AbortController();
  #running: Promise<void> | null = null;
  #error: string | null = null;

  constructor(options: PictureOptions, memory: PictureMemory, compressor: Compressor) {
    this.#o = { onNews: () => {}, onError: () => {}, times: {}, ...options };
    this.#times = { ...PICTURE_TIMES, ...options.times };
    this.#memory = memory;
    this.#compressor = compressor;
    this.#cache = new PictureCache(join(options.state, "pictures"), MOST_CACHED);
  }

  start(): void {
    this.#running ??= this.#loop();
  }

  // Sends all there is without a rest between two pictures. Rejects with the first error.
  async once(): Promise<void> {
    this.#running = (async () => {
      for (let i = 0; i < 5 && !(await this.#turn(false)) && !this.#stop.signal.aborted; i++) await this.#wait(this.#times.settle);
    })();
    try {
      await this.#running;
      this.#tell(null);
    } catch (error) {
      this.#tell(messageOf(error));
      throw error;
    }
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#running?.catch(() => {});
    this.#memory.close();
  }

  async #loop(): Promise<void> {
    let errors = 0;
    while (!this.#stop.signal.aborted) {
      const { look, longest } = this.#times;
      try {
        const isReady = this.#o.mayLook();
        if (isReady) await this.#turn(true);
        if (isReady) this.#tell(null);
        errors = 0;
        await this.#wait(isReady ? look : Math.min(look, 1000));
      } catch (error) {
        this.#tell(messageOf(error));
        await this.#wait(Math.min(look * 2 ** errors++, longest));
      }
    }
  }

  #wait(time: number): Promise<void> {
    return sleep(time, undefined, { signal: this.#stop.signal }).catch(() => {});
  }

  #tell(error: string | null): void {
    if (error !== this.#error && error) this.#o.onError(error);
    this.#error = error;
    try {
      this.#memory.saveError(error);
    } catch {
      // The state folder is the problem, and the error says so.
    }
  }

  #maySend = () => !this.#stop.signal.aborted && this.#o.maySend();

  // False when a picture is too young, or something stopped it.
  async #turn(isSlow: boolean): Promise<boolean> {
    await this.#readIndex();
    if (!this.#maySend()) return false;
    const plans = await this.#o.source.plans();
    if (!plans) return false;
    if (!this.#index) {
      await this.#o.bucket.put(INDEX, JSON.stringify({ id: randomUUID(), lists: {} }), null, { type: "application/json" });
      await this.#readIndex();
      if (!this.#index) throw new Error(`${INDEX} cannot be made in the bucket`);
    }
    this.#checkBucket();
    let isDone = true;
    const known = [...plans.values()].filter((p) => !unsafe(`${p.id}/STATE.md`));
    for (const plan of known) {
      let isNew = false;
      for (const image of plan.images) {
        if (this.#memory.isSeen(image.id)) continue;
        if (!this.#maySend()) return false;
        if (Date.now() - Date.parse(image.at) < this.#times.settle && Date.parse(image.at) <= Date.now()) {
          isDone = false;
          continue;
        }
        const begin = performance.now();
        await this.#send(plan, image);
        isNew = true;
        // So it takes at most half of one processor.
        if (isSlow) await this.#wait(performance.now() - begin);
      }
      await this.#saveList(plan.id, plan.images);
      if (isNew) {
        this.#news++;
        this.#o.onNews();
        await this.#saveIndex();
      }
    }
    const ids = new Set(known.map((p) => p.id));
    for (const { plan } of this.#memory.lists()) if (!ids.has(plan)) await this.#saveList(plan, []);
    await this.#saveIndex();
    // A real delete, without a mark or a copy in the trash: the original is a file of the computer that sent it.
    for (const { hash, file } of this.#memory.tidy(known.flatMap((p) => p.images.map((i) => i.id)), Date.now() - this.#times.keep)) {
      if (!this.#maySend()) return false;
      await this.#o.bucket.remove(this.#keyOf(file));
      this.#memory.dropSent(hash);
    }
    return isDone;
  }

  #keyOf = (file: string) => `${ALL}${this.#memory.computer}/${file}`;
  #keyOfList = (plan: string) => this.#keyOf(`lists/${plan}.json`);

  // Somebody can empty the bucket, or choose another one. Then everything goes there again.
  #checkBucket(): void {
    if (!this.#memory.isOf(this.#index!.id)) this.#memory.belongsTo(this.#index!.id);
  }

  async #send(plan: Plan, image: PlanImage): Promise<void> {
    const see = (found: { hash?: string; why?: string }) => this.#memory.see(image.id, plan.id, image.name, found);
    if ((statOf(image.path)?.size ?? 0) > MOST_READ) return see({ why: `It has more than ${MOST_READ / 1024 / 1024} MB` });
    const bytes = await this.#o.source.read(plan.dir, image.name);
    if (!bytes) return; // it is gone, and the next scan of the plans knows that
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (!this.#memory.isSent(hash)) {
      try {
        const { bytes: copy, type, width, height } = await this.#compressor.compress(bytes);
        const file = `${hash.slice(0, 32)}.${type.slice("image/".length)}`;
        // "lost": it is there already, from a run that ended before it could note that.
        const put = await this.#o.bucket.put(this.#keyOf(file), copy, null, { type });
        if (put.state === "unsure") throw new BucketError(`${this.#o.bucket.who} did not answer clearly`, true);
        this.#memory.addSent({ hash, file, width, height });
      } catch (error) {
        if (error instanceof Unfit) return see({ why: error.message });
        throw error;
      }
    }
    see({ hash });
  }

  // Writes the list of a plan only when it changed. Without a picture, the plan needs no list.
  async #saveList(plan: string, images: PlanImage[]): Promise<void> {
    const pictures = images.flatMap(({ id, name, nn, at }) => {
      const sent = this.#memory.sentAs(id);
      return sent ? [{ id, file: sent.file, name: mask(name), nn, at, width: sent.width, height: sent.height }] : [];
    });
    const old = this.#memory.listOf(plan), body = pictures.length ? JSON.stringify({ plan, pictures }) : "";
    if ((old?.body ?? "") === body) return;
    const etag = body ? await this.#replace(this.#keyOfList(plan), body, old?.etag ?? null) : (old?.etag ?? null);
    this.#memory.saveList({ plan, etag, body, told: old?.told ?? null });
  }

  // For an object that only this computer writes. It can be another one than it remembers after a crash.
  async #replace(key: string, body: string, old: string | null): Promise<string> {
    for (let i = 0; i < TRIES; i++) {
      const put = await this.#o.bucket.put(key, body, old, { type: "application/json" });
      if (put.state === "stored") return put.etag;
      const there = await this.#o.bucket.get(key);
      if (there?.body.toString() === body) return there.etag;
      old = there?.etag ?? null;
    }
    throw new Error("the list of the pictures of a plan could not be written");
  }

  // Tells the other computers which lists are new, and then deletes those that are not needed any more.
  async #saveIndex(): Promise<void> {
    for (let i = 0; i < TRIES; i++) {
      const own = this.#memory.lists(), { id, lists } = this.#index!;
      const keyOf = (plan: string) => `${this.#memory.computer}/${plan}`;
      const isTold = (l: (typeof own)[number]) => (l.body ? Object.hasOwn(lists, keyOf(l.plan)) && (l.told === l.etag || lists[keyOf(l.plan)] === l.etag) : !Object.hasOwn(lists, keyOf(l.plan)));
      const left = own.filter((l) => !isTold(l));
      if (left.length) {
        const gone = new Set(own.filter((l) => !l.body).map((l) => keyOf(l.plan)));
        const next: Index = { id, lists: Object.fromEntries([...Object.entries(lists).filter(([key]) => !gone.has(key)), ...left.filter((l) => l.body).map((l) => [keyOf(l.plan), l.etag!])]) };
        const put = await this.#o.bucket.put(INDEX, JSON.stringify(next), this.#indexEtag ?? null, { type: "application/json" });
        if (put.state !== "stored") {
          await this.#readIndex();
          if (!this.#index) throw new Error(`${INDEX} vanished from the bucket`);
          this.#checkBucket();
          continue;
        }
        [this.#index, this.#indexEtag] = [next, put.etag];
      }
      for (const l of own) {
        if (l.body && l.told !== l.etag) this.#memory.saveList({ ...l, told: l.etag });
        if (l.body) continue;
        await this.#o.bucket.remove(this.#keyOfList(l.plan));
        this.#memory.dropList(l.plan);
      }
      return;
    }
    throw new Error("other computers change the index of the pictures all the time");
  }

  // One small read when nothing is new. Else it reads the lists that changed.
  async #readIndex(): Promise<void> {
    const found = await this.#o.bucket.get(INDEX, this.#indexEtag);
    if (found === "same") return;
    const index = found && indexIn(found.body.toString());
    if (found && !index) throw new Error(`${INDEX} in the bucket cannot be read. Delete it, and every computer sends its pictures again`);
    const far = new Map<string, Far>();
    for (const [key, told] of Object.entries(index?.lists ?? {})) {
      const [, from, plan] = key.match(/^([0-9a-f]{12})\/([^/]+)$/) ?? [];
      if (!from || !plan || from === this.#memory.computer || unsafe(`${plan}/STATE.md`)) continue;
      const known = this.#far.get(key);
      if (known?.told === told) far.set(key, known);
      else {
        const list = await this.#o.bucket.get(`${ALL}${from}/lists/${plan}.json`);
        far.set(key, { told, plan, pictures: list ? picturesIn(list.body.toString(), from) : [] });
      }
    }
    const isNew = far.size !== this.#far.size || [...far].some(([key, f]) => this.#far.get(key) !== f);
    [this.#far, this.#index, this.#indexEtag] = [far, index, found?.etag];
    if (!isNew) return;
    this.#news++;
    this.#o.onNews();
  }

  // The pictures of other computers that belong to the newest of this plan, without those that this computer has too.
  // It gives the same list again until something changed.
  of(plan: Plan): FarPicture[] {
    const known = this.#shown.get(plan.id);
    if (known?.plan === plan && known.news === this.#news) return known.pictures;
    const ids = new Set(plan.images.map((i) => i.id)), files = new Set<string>();
    const found = [...this.#far.values()].filter((f) => f.plan === plan.id).flatMap((f) => f.pictures);
    if (found.length) for (const id of ids) files.add(hashIn(this.#memory.sentAs(id)?.file ?? ""));
    const others = found.filter((p) => !ids.has(p.id) && !files.has(hashIn(p.file)) && (ids.add(p.id), files.add(hashIn(p.file))));
    const newest = new Set([...plan.images, ...others].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_IMAGES));
    const pictures = others.filter((p) => newest.has(p));
    this.#shown.set(plan.id, { plan, news: this.#news, pictures });
    return pictures;
  }

  // The bytes of a picture of another computer, from the cache or from the bucket.
  open({ from, file }: FarPicture): Promise<Opened> {
    const name = `${from}-${file}`;
    const fetching = this.#fetching.get(name) ?? this.#open(name, `${ALL}${from}/${file}`).finally(() => this.#fetching.delete(name));
    this.#fetching.set(name, fetching);
    return fetching;
  }

  async #open(name: string, key: string): Promise<Opened> {
    const kept = this.#cache.get(name);
    if (kept && isPicture(kept)) return { image: kept };
    try {
      const found = await this.#o.bucket.get(key);
      if (!found) return { status: 404, error: "This picture is not in the bucket any more." };
      if (found.body.length > MOST || !isPicture(found.body)) return { status: 502, error: "What the bucket has in the place of this picture is no picture that the board can show." };
      this.#cache.put(name, found.body);
      return { image: found.body };
    } catch (error) {
      if (!(error instanceof BucketError)) throw error;
      return { status: 503, error: "The bucket does not answer, so this picture of another computer cannot be shown now." };
    }
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const hashIn = (file: string) => file.slice(0, file.indexOf("."));
const isPicture = (bytes: Buffer) => imageType(bytes) !== null && imageSize(bytes).width !== null;

// What other computers wrote is not trusted: only known fields, and only in their form.
function indexIn(text: string): Index | null {
  try {
    const { id, lists } = JSON.parse(text);
    if (typeof id !== "string" || !/^[\w-]{8,64}$/.test(id) || !lists || typeof lists !== "object") return null;
    return { id, lists: Object.fromEntries(Object.entries(lists).filter((e): e is [string, string] => typeof e[1] === "string")) };
  } catch {
    return null;
  }
}

function picturesIn(text: string, from: string): FarPicture[] {
  let list: unknown;
  try {
    list = JSON.parse(text)?.pictures;
  } catch {
    return [];
  }
  const size = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 && (v as number) < 1e6 ? (v as number) : null);
  return (Array.isArray(list) ? list : []).slice(0, MAX_IMAGES).flatMap((p): FarPicture[] => {
    const { id, file, name, nn, at, width, height } = p ?? {};
    if (![id, file, name, at].every((v) => typeof v === "string")) return [];
    if (!/^[0-9a-f]{20}$/.test(id) || !/^[0-9a-f]{32}\.(?:png|jpeg|gif|webp)$/.test(file)) return [];
    if (name.length > 1000 || /\p{Cc}/u.test(name) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(at) || Number.isNaN(Date.parse(at))) return [];
    return [{ id, from, file, name, path: "", nn: typeof nn === "string" && /^\w{1,24}$/.test(nn) ? nn : null, at, width: size(width), height: size(height) }];
  });
}

// ---- What a sync would send

// How many pictures wait to go to the bucket, or to be told to the other computers. Not those that cannot go.
export async function picturesLeft({ state, source }: Pick<PictureOptions, "state" | "source">): Promise<number> {
  const plans = await source.plans(), memory = await lookAtMemory(state);
  try {
    const all = [...(plans ?? new Map<string, Plan>()).values()].filter((p) => !unsafe(`${p.id}/STATE.md`)).flatMap((p) => p.images);
    return all.filter((i) => !memory?.isSeen(i.id)).length || (memory?.lists().filter((l) => l.body && l.told !== l.etag).length ?? 0);
  } finally {
    memory?.close();
  }
}

// bytes: on disk. estimate: in the bucket, from a few of them. isCompressed: false without the package for it.
export type PicturePreview = { count: number; plans: number; bytes: number; estimate: number; isCompressed: boolean };

// Counts the pictures that are not in the bucket yet, and changes nothing. It asks the bucket once.
export async function previewPictures({ state, bucket, source }: Pick<PictureOptions, "state" | "bucket" | "source">): Promise<PicturePreview> {
  const plans = await source.plans(), memory = await lookAtMemory(state), { isOn, compress } = await openCompressor();
  try {
    const index = memory && indexIn((await bucket.get(INDEX))?.body.toString() ?? "");
    const isSeen = (id: string) => index !== null && memory!.isOf(index.id) && memory!.isSeen(id);
    const all = [...(plans ?? new Map<string, Plan>()).values()].filter((p) => !unsafe(`${p.id}/STATE.md`))
      .flatMap((plan) => plan.images.filter((i) => !isSeen(i.id)).map((image) => ({ plan, image, size: statOf(image.path)?.size ?? 0 })))
      .filter((p) => p.size <= MOST_READ).sort((a, b) => a.size - b.size);
    const bytes = all.reduce((n, p) => n + p.size, 0);
    let before = 0, after = 0;
    // From the middle of equal parts, by size, so that small and large ones count.
    const some = Math.min(SAMPLE, all.length);
    for (let i = 0; i < some; i++) {
      const { plan, image } = all[Math.floor(((i + 0.5) * all.length) / some)]!;
      const original = await source.read(plan.dir, image.name);
      const copy = original && (await compress(original).catch(() => null));
      if (copy) [before, after] = [before + original.length, after + copy.bytes.length];
    }
    return { count: all.length, plans: new Set(all.map((p) => p.plan.id)).size, bytes, estimate: before ? Math.round((bytes * after) / before) : bytes, isCompressed: isOn };
  } finally {
    memory?.close();
  }
}
