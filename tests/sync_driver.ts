// Runs the sync for the tests. Each line of the input is one request in JSON, and each line of the output is its answer.
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { createInterface } from "node:readline";
import { openBucket } from "../server/bucket.ts";
import type { Sync } from "../server/sync/engine.ts";

let calls = 0, killAt = 0;
function step() {
  if (++calls !== killAt) return;
  process.kill(process.pid, "SIGKILL");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}

// Each change on disk, in the memory of the sync or in the bucket is a step.
type Any = Record<string, (...args: any[]) => any>;
function count(target: Any, names: string[]) {
  for (const name of names) {
    const real = target[name]!;
    target[name] = function (this: unknown, ...args: unknown[]) {
      step();
      return real.apply(this, args);
    };
  }
}
count(fs as unknown as Any, ["renameSync", "linkSync", "unlinkSync", "mkdirSync", "rmSync", "openSync", "writeFileSync", "fsyncSync", "chmodSync"]);
count(StatementSync.prototype as unknown as Any, ["run"]);
count(DatabaseSync.prototype as unknown as Any, ["exec"]);

// What another program does in the worst moment: after an answer with this key, or just before or after the file is replaced.
// afterMove can write to another path. beforeDelete renames a file, in two steps for a disk that ignores capitals.
let hooks: { afterGet?: [string, string, string]; beforeMove?: [string, string]; afterMove?: [string, string, string?]; beforeDelete?: [string, string]; loseAnswers?: number } = {};
const requests: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const { method, url } = input as Request;
  requests.push(`${method} ${new URL(url).pathname}`);
  step();
  const answer = await realFetch(input, init);
  step();
  if (method === "PUT" && hooks.loseAnswers && hooks.loseAnswers-- > 0) throw new TypeError("fetch failed");
  const [key, path, text] = hooks.afterGet ?? [];
  if (method === "GET" && key && url.endsWith(key)) {
    hooks.afterGet = undefined;
    fs.writeFileSync(path!, text!);
  }
  return answer;
};
const realRename = fs.renameSync;
fs.renameSync = (from, to) => {
  const [path, text] = hooks.beforeMove ?? [];
  if (path && from === path) {
    hooks.beforeMove = undefined;
    fs.appendFileSync(path, text!);
  }
  realRename(from, to);
  if (from === hooks.afterMove?.[0]) fs.appendFileSync(hooks.afterMove![2] ?? (from as string), hooks.afterMove![1]);
  if (from === hooks.afterMove?.[0]) hooks.afterMove = undefined;
};
const realMkdir = fs.mkdirSync as (...args: any[]) => any;
fs.mkdirSync = ((path: string, ...more: unknown[]) => {
  const [from, to] = hooks.beforeDelete ?? [];
  if (from && path.includes("-delete/")) {
    hooks.beforeDelete = undefined;
    realRename(from, `${from}.between`);
    realRename(`${from}.between`, to!);
  }
  return realMkdir(path, ...more);
}) as typeof fs.mkdirSync;
const realExecFile = childProcess.execFile as (...args: any[]) => any;
childProcess.execFile = ((file: string, args: string[], ...more: unknown[]) => {
  step();
  const [path, text] = hooks.beforeMove ?? [];
  if (path && file === "mv" && args.includes(path)) {
    hooks.beforeMove = undefined;
    fs.appendFileSync(path, text!);
  }
  return realExecFile(file, args, ...more);
}) as typeof childProcess.execFile;
syncBuiltinESMExports();

const { openSync } = await import("../server/sync/engine.ts");
const { openControls, openMemory } = await import("../server/sync/base.ts");
const { openSecretCheck } = await import("../server/sync/secrets.ts");

const { openPictures, previewPictures } = await import("../server/sync/pictures.ts");
const { openCompressor } = await import("../server/sync/compress.ts");
const { planBytes, Plans } = await import("../server/plans.ts");
const { imageSize, imageType, withoutMetadata } = await import("../server/image.ts");

const findPassword = async (text: string) => {
  const line = text.split("\n").findIndex((l) => l.includes("PASSWORD=")) + 1;
  return line ? { reason: "a password", line } : null;
};
type Place = { plans: string; state: string; address: string };
const QUICK = { settle: 5, gone: 30 };
const open = async ({ plans, state, address }: Place, times: object = QUICK, isReal = false) =>
  openSync({ plans, state, bucket: await openBucket(address, "the plans", 3000), secretIn: isReal ? await openSecretCheck() : findPassword, times, onStatus: (s) => told.push(s.state) });

// The pictures of a computer, as its board sends and shows them. They stay open until "picturesStop".
type Shown = { plans: InstanceType<typeof Plans>; pictures: Awaited<ReturnType<typeof openPictures>>; errors: string[]; maySend: boolean };
const boards = new Map<string, Shown>();
const sourceOf = (plans: InstanceType<typeof Plans>) => ({ plans: async () => (plans.recheck(), await plans.scan(), plans.ok ? plans.plans : null), read: planBytes });
async function boardOf({ plans: folder, state, address }: Place, times: object = {}): Promise<Shown> {
  const known = boards.get(state);
  if (known) return known;
  const plans = new Plans(folder), board: Shown = { plans, errors: [], maySend: true, pictures: null! };
  board.pictures = await openPictures({
    state, bucket: await openBucket(address, "the pictures", 3000), source: sourceOf(plans), maySend: () => board.maySend, mayLook: () => true,
    onError: (error) => board.errors.push(error), times: { settle: 0, look: 50, longest: 200, ...times },
  });
  boards.set(state, board);
  return board;
}
// With sharp, which only makes the pictures of the tests.
async function draw({ width = 64, height = 48, kind = "png", alpha = 1, frames = 1, exif, turned, noise }: any): Promise<Buffer> {
  const sharp = (await import("sharp")).default as any;
  const pixels = Buffer.alloc(width * height * frames * 4);
  let dice = 7;
  for (let i = 0; i < pixels.length; i += 4) {
    const at = i / 4, frame = Math.floor(at / (width * height));
    dice = (dice * 1103515245 + 12345) & 0x7fffffff;
    const grain = noise ? (dice >> 16) & 127 : 0;
    pixels.set([((at % width) * 255) / width + frame * 40, ((Math.floor(at / width) % height) * 255) / height, grain, 255 * alpha].map((v) => v & 255), i);
  }
  let image = sharp(pixels, { raw: { width, height: height * frames, channels: 4, ...(frames > 1 && { pageHeight: height }) }, limitInputPixels: false });
  if (exif) image = image.withExif(exif);
  if (turned) image = image.withMetadata({ orientation: turned });
  return image.toFormat(kind, frames > 1 ? { delay: Array(frames).fill(100), loop: 0 } : {}).toBuffer();
}

const live = new Map<string, Sync>();
const told: string[] = [];
const now = Date.now;
// Asks the bucket for what its client cannot do.
async function raw(address: string, method: string, key: string, query = "", body?: string) {
  const { AwsClient } = await import("aws4fetch");
  const { hostname, pathname, searchParams } = new URL(address);
  const client = new AwsClient({ accessKeyId: process.env.AWS_ACCESS_KEY_ID!, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!, service: "s3", region: "auto" });
  const answer = await realFetch(await client.sign(`${searchParams.get("endpoint")}/${hostname}${pathname}/${key}${query}`, { method, body }));
  const text = await answer.text();
  if (!answer.ok) throw new Error(`${method} ${key}: ${answer.status} ${text}`);
  return { text, etag: answer.headers.get("etag") };
}
const does: Record<string, (r: any) => unknown> = {
  async once({ place, times, real, later = 0, ...more }) {
    hooks = more.hooks ?? {};
    Date.now = () => now() + later;
    const sync = await open(place, times, real);
    try {
      return await sync.once();
    } finally {
      await sync.stop();
      Date.now = now;
      hooks = {};
    }
  },
  async start({ place, times }) {
    const sync = await open(place, times);
    live.set(place.plans, sync);
    sync.start();
  },
  status: ({ place }) => live.get(place.plans)!.status(),
  async stop({ place }) {
    await live.get(place.plans)!.stop();
  },
  async control({ place, call, args = [] }) {
    const controls = await openControls(place.state);
    try {
      return (await (controls as any)[call](...args)) ?? null;
    } finally {
      controls.close();
    }
  },
  async bucket({ address, call, args }) {
    const answer = await ((await openBucket(address, "the plans")) as any)[call](...args);
    return answer?.body ? { ...answer, body: answer.body.toString("latin1") } : answer;
  },
  async copies({ place }) {
    const memory = await openMemory(place.state);
    try {
      return memory.listTrash().map((c) => ({ ...c, name: `${c.plan}/${c.path}`, text: memory.trash.read(c.id)!.bytes.toString("latin1") }));
    } finally {
      memory.close();
    }
  },
  async keep({ place, name, texts }) {
    const memory = await openMemory(place.state);
    const size = () => fs.statSync(`${place.state}/sync.db`).size;
    const before = size();
    for (const text of texts) memory.trash.keep([{ name, bytes: Buffer.from(text), why: "a test", mode: null }]);
    memory.close();
    return size() - before;
  },
  // Puts the same text there in parts, as some programs do, and then the ETag is another one.
  async rewrite({ address, key, text }) {
    const id = (await raw(address, "POST", key, "?uploads")).text.match(/<UploadId>([^<]+)/)![1]!;
    const { etag } = await raw(address, "PUT", key, `?partNumber=1&uploadId=${encodeURIComponent(id)}`, text);
    await raw(address, "POST", key, `?uploadId=${encodeURIComponent(id)}`, `<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>${etag}</ETag></Part></CompleteMultipartUpload>`);
  },
  async empty({ address }) {
    for (const { key } of await (await openBucket(address, "the plans")).list()) await raw(address, "DELETE", key);
  },
  clock({ later }) {
    Date.now = () => now() + later;
  },
  async copy({ from, to }) {
    const [a, b] = await Promise.all([from, to].map((address) => openBucket(address, "the plans")));
    for (const { key } of await a!.list()) {
      const { body, metadata } = (await a!.get(key))!;
      await b!.put(key, body, null, { metadata });
    }
  },
  async picturesOnce({ place, times }) {
    await (await boardOf(place, times)).pictures.once();
  },
  async picturesStart({ place, times }) {
    (await boardOf(place, times)).pictures.start();
  },
  async picturesStop({ place }) {
    await boards.get(place.state)?.pictures.stop();
    boards.delete(place.state);
  },
  async picturesOf({ place, plan }) {
    const { plans, pictures } = await boardOf(place);
    await plans.scan();
    return pictures.of(plans.plans.get(plan)!);
  },
  async pictureOpen({ place, picture }) {
    const opened = await (await boardOf(place)).pictures.open(picture);
    return "image" in opened ? { image: opened.image.toString("base64") } : opened;
  },
  picturesMaySend: ({ place, may }) => void (boards.get(place.state)!.maySend = may),
  pictureErrors: ({ place }) => boards.get(place.state)!.errors,
  async picturePreview({ place }) {
    return previewPictures({ state: place.state, bucket: await openBucket(place.address, "the pictures"), source: sourceOf(new Plans(place.plans)) });
  },
  async draw({ path, ...more }) {
    fs.mkdirSync(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    fs.writeFileSync(path, await draw(more));
  },
  async compress({ path }) {
    const { compress } = await openCompressor();
    try {
      const { bytes, ...more } = await compress(fs.readFileSync(path));
      return { ...more, bytes: bytes.toString("base64") };
    } catch (error) {
      return { why: (error as Error).message };
    }
  },
  // What a program that shows pictures finds in these bytes.
  async look({ bytes }) {
    const sharp = (await import("sharp")).default as any, b = Buffer.from(bytes, "base64");
    const { exif, xmp, iptc, pages = 1, hasAlpha, orientation = 1 } = await sharp(b, { limitInputPixels: false }).metadata();
    const { data } = await sharp(b, { animated: true, limitInputPixels: false }).raw().toBuffer({ resolveWithObject: true });
    return { type: imageType(b), ...imageSize(b), pages, hasAlpha, orientation, metadata: [exif, xmp, iptc].filter(Boolean).length, pixels: createHash("sha256").update(data).digest("hex") };
  },
  bare: ({ bytes }) => withoutMetadata(Buffer.from(bytes, "base64"))?.toString("base64") ?? null,
  async bucketPut({ address, key, body }) {
    const bucket = await openBucket(address, "the plans"), old = await bucket.get(key);
    return bucket.put(key, Buffer.from(body, "base64"), old?.etag ?? null);
  },
  requests: () => requests.splice(0),
  told: () => told.splice(0),
  killAt: ({ step: at }) => void ([calls, killAt] = [0, at]),
  steps: () => calls,
};

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  const answer = await Promise.resolve().then(() => does[request.do]!(request)).then((value) => ({ value: value ?? null }), (error) => ({ error: String(error?.stack ?? error) }));
  console.log(JSON.stringify(answer));
}
process.exit();
