// Reads and writes objects in an S3 bucket, such as one of Cloudflare R2. Every write has a condition, so no writer overwrites another.
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { readKeys, whereKeys } from "./keys.ts";
import { optional } from "./messages/store.ts";

const PATIENCE = 15_000; // milliseconds for one request, with its retries
const RETRIES = 3;
const LOST = [409, 412]; // another writer was first
const SAME_KEY = 1_100; // milliseconds between two writes of one key. R2 takes about one in a second, and then answers 429
const LAST_CHECK = "check-match.json"; // made after check.json, so when it is there, both are
// The write may be stored or not, as when no answer comes. 501 means that the server cannot do it at all.
const isUnsure = (status: number) => status === 408 || status === 429 || (status >= 500 && status !== 501);

export type Found = { body: Buffer; etag: string; metadata: Record<string, string> };
export type Listed = { key: string; etag: string; size: number };
// "lost": another writer was first, so nothing was stored. "unsure": it may be stored or not, so read again.
export type Put = { state: "stored"; etag: string } | { state: "lost" } | { state: "unsure" };
export type PutOptions = { type?: string; metadata?: Record<string, string> };

// A key is relative to the folder in the address, such as plans/trains/STATE.md. Every failure is a BucketError.
export interface Bucket {
  who: string; // what an error calls the server, such as "Cloudflare R2"
  // null: there is no such object. "same": it still has the ETag `known`.
  get(key: string): Promise<Found | null>;
  get(key: string, known: string | undefined): Promise<Found | "same" | null>;
  // Writes only if the object still has the ETag `old`, or for null only if there is no object.
  // The names of metadata become lower case. Its values can hold only ASCII.
  put(key: string, body: string | Uint8Array, old: string | null, options?: PutOptions): Promise<Put>;
  // Really deletes the object, whoever wrote it. Only for what nobody can lose, and never for a document. One that is gone is no error.
  remove(key: string): Promise<void>;
  // All objects whose key starts with `prefix`. It rejects when it cannot read all of them.
  list(prefix?: string): Promise<Listed[]>;
  // Rejects when the server ignores the conditions of `put`, because writes would then be lost. False: unsure, so try again.
  checkConditions(): Promise<boolean>;
}

export class BucketError extends Error {
  unsure: boolean; // no answer, or a fault of the server that can pass. False: the server refused.
  constructor(message: string, unsure: boolean) {
    super(message);
    this.name = "BucketError";
    this.unsure = unsure;
  }
}

// `what` is what the bucket keeps, such as "the messages". Errors name it or R2, and never show a key or the address.
export async function openBucket(address: string, what: string, patience = PATIENCE): Promise<Bucket> {
  const { root, folder, region, isR2 } = place(address, what);
  const keys = readKeys(what, isR2 ? "R2" : "S3");
  const who = isR2 ? "Cloudflare R2" : `the S3 server of ${what}`;
  const { AwsClient } = await optional("aws4fetch");
  const signer: { sign(url: string, init: RequestInit): Promise<Request> } = new AwsClient({ ...keys, region, service: "s3" });
  const url = (key: string) => `${root}/${encodePath(folder + checkKey(key))}`;

  // `read` gets the last answer, and whether an earlier try can have reached the server.
  async function ask<T>(to: string, init: RequestInit, read: (answer: Response, again: boolean) => Promise<T>): Promise<T> {
    const signal = AbortSignal.timeout(patience);
    for (let i = 0; ; i++) {
      const request = await signer.sign(to, { ...init, signal });
      try {
        const answer = await fetch(request);
        if (!isUnsure(answer.status) || i === RETRIES) return await read(answer, i > 0);
        await answer.body?.cancel();
      } catch (error) {
        if (error instanceof BucketError) throw error;
        const code = signal.aborted ? "timeout" : ((error as { cause?: { code?: unknown } }).cause?.code ?? "no connection");
        throw new BucketError(`${who} did not answer (${code})`, true);
      }
      await sleep(Math.random() * 50 * 2 ** i);
    }
  }

  function refuse(status: number, code: string, needs = "s3:GetObject, s3:PutObject and s3:ListBucket"): never {
    if (isR2 && (status === 401 || status === 403)) {
      throw new BucketError(`Cloudflare refused the key. Check ${whereKeys()}. The key needs the permission Object Read & Write for this bucket. The answer was ${status} ${code}`.trim(), false);
    }
    const hint = status === 403 ? `. The key needs ${needs}` : "";
    throw new BucketError(`${who} answered ${status} ${code}${hint}`, isUnsure(status));
  }

  async function get(key: string): Promise<Found | null>;
  async function get(key: string, known: string | undefined): Promise<Found | "same" | null>;
  async function get(key: string, known?: string): Promise<Found | "same" | null> {
    return ask(url(key), { headers: known ? { "If-None-Match": known } : {} }, async (answer) => {
      if (known && answer.status === 304) return "same";
      if (!answer.ok) {
        const code = codeIn(await answer.text());
        return answer.status === 404 && code !== "NoSuchBucket" ? null : refuse(answer.status, code);
      }
      const metadata = [...answer.headers].filter(([name]) => name.startsWith(META)).map(([name, value]) => [name.slice(META.length), value]);
      return { body: Buffer.from(await answer.arrayBuffer()), etag: strong(answer.headers.get("etag")), metadata: Object.fromEntries(metadata) };
    });
  }

  async function put(key: string, body: string | Uint8Array, old: string | null, { type = "application/octet-stream", metadata = {} }: PutOptions = {}): Promise<Put> {
    // Some servers ignore an empty condition, and would then overwrite the object.
    if (old === "") throw new BucketError(`${who} gave no ETag, so a change could overwrite another`, false);
    const headers: Record<string, string> = {
      ...(old === null ? { "If-None-Match": "*" } : { "If-Match": old }),
      "Content-Type": type,
      "X-Amz-Content-Sha256": createHash("sha256").update(body).digest("hex"),
    };
    for (const [name, value] of Object.entries(metadata)) {
      if (!/^[\w-]+$/.test(name) || !/^[\x20-\x7e]*$/.test(value)) throw new RangeError("metadata of an object can hold only ASCII");
      headers[META + name.toLowerCase()] = value;
    }
    try {
      return await ask<Put>(url(key), { method: "PUT", body: body as BodyInit, headers }, async (answer, again) => {
        if (answer.ok) return { state: "stored", etag: strong(answer.headers.get("etag")) };
        const code = codeIn(await answer.text().catch(() => ""));
        // S3 answers 404 when the object that should change is gone.
        const lost = LOST.includes(answer.status) || (old !== null && code === "NoSuchKey");
        // An earlier try may have stored it, whatever the server says now.
        if (again) return { state: "unsure" };
        return lost ? { state: "lost" } : refuse(answer.status, code);
      });
    } catch (error) {
      if (error instanceof BucketError && error.unsure) return { state: "unsure" };
      throw error;
    }
  }

  async function remove(key: string): Promise<void> {
    await ask(url(key), { method: "DELETE" }, async (answer) => {
      if (!answer.ok && answer.status !== 404) refuse(answer.status, codeIn(await answer.text()), "s3:DeleteObject");
    });
  }

  async function list(prefix = ""): Promise<Listed[]> {
    const found: Listed[] = [];
    let token = "";
    do {
      const query = Object.entries({ "list-type": "2", prefix: folder + prefix, ...(token && { "continuation-token": token }) });
      const page = await ask(`${root}/?${query.map(([k, v]) => `${k}=${encode(v)}`).join("&")}`, {}, async (answer) => {
        const text = await answer.text();
        return answer.ok ? text : refuse(answer.status, codeIn(text));
      });
      const more = textOf(page, "IsTruncated");
      const next = more === "true" ? textOf(page, "NextContinuationToken") || null : more === "false" ? "" : null;
      // A list with a gap would look as if objects were deleted.
      if (!/<\/ListBucketResult>\s*$/.test(page) || next === null || (next && next === token)) throw new BucketError(`${who} gave a list that is not complete`, true);
      for (const [, item] of page.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const key = textOf(item!, "Key")?.slice(folder.length);
        if (key) found.push({ key, etag: strong(textOf(item!, "ETag")), size: Number(textOf(item!, "Size")) });
      }
      token = next;
    } while (token);
    return found;
  }

  async function checkConditions(): Promise<boolean> {
    const write = async (key: string, old: string | null) => (await put(key, "{}", old, { type: "application/json" })).state;
    // Each condition has an object of its own, so no key is written twice in a row. Only a new bucket has none.
    const wrong = [["check.json", null], [LAST_CHECK, '"0"']] as const;
    try {
      if (!(await get(LAST_CHECK))) {
        for (const [key] of wrong) if ((await write(key, null)) === "unsure") return false;
        await sleep(SAME_KEY);
      }
    } catch (error) {
      if (error instanceof BucketError && error.unsure) return false;
      throw error;
    }
    for (const [key, old] of wrong) {
      const state = await write(key, old);
      if (state === "unsure") return false;
      if (state === "stored") throw new BucketError(`${isR2 ? who : "this S3 server"} ignores If-None-Match or If-Match, so it cannot keep ${what}`, false);
    }
    return true;
  }

  return { who, get, put, remove, list, checkConditions };
}

const META = "x-amz-meta-";

// Cloudflare marks an ETag as weak when it compresses the answer, and a condition needs the strong one. Some lists leave out the quotes.
const strong = (etag: string | null) => etag?.replace(/^W\//, "").replace(/^"?([^"]+)"?$/, '"$1"') ?? "";

// A signature needs these five signs encoded too, and encodeURIComponent leaves them as they are.
const encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`);
const encodePath = (path: string) => path.split("/").map(encode).join("/");

// An address drops such parts, so the key would name another object, also outside the folder.
function checkKey(key: string): string {
  if (key.split("/").some((part) => ["", ".", ".."].includes(part))) throw new RangeError("the key of an object cannot have an empty part, . or ..");
  return key;
}

const codeIn = (xml: string) => xml.match(/<Code>(\w+)<\/Code>/)?.[1] ?? "";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function textOf(xml: string, tag: string): string | null {
  const text = xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1];
  return text?.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, decimal, name) => (name ? (ENTITIES[name] ?? all) : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(decimal)))) ?? null;
}

class NotSafe extends Error {}
const isThisComputer = (host: string) => /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/.test(host);

// The server that gets what is sent to this address, such as <account id>.r2.cloudflarestorage.com.
export const hostOf = (address: string, what: string) => new URL(place(address, what).root).host;

// Amazon has the bucket in the name of the host. Other servers, and names with a dot, have it in the path.
function place(address: string, what: string): { root: string; folder: string; region: string; isR2: boolean } {
  try {
    const { hostname: bucket, pathname, searchParams, username, password, port, hash } = new URL(address);
    const known = [...searchParams.keys()].every((k) => k === "region" || k === "endpoint");
    if (!/^[a-z0-9][a-z0-9.-]+$/.test(bucket) || username || password || port || hash || !known) throw new Error();
    // Only the address names the server. AWS_ENDPOINT_URL can be for other work, and the documents would go there.
    const endpoint = searchParams.get("endpoint");
    // R2 refuses the regions of Amazon, which the environment of an agent can name for other work.
    const isR2 = /\.r2\.cloudflarestorage\.com$/i.test(endpoint ? new URL(endpoint).hostname : "");
    const region = searchParams.get("region") || (isR2 ? "auto" : process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1");
    if (!/^[a-z0-9-]+$/i.test(region)) throw new Error(); // it is a part of the name of the host
    const host = new URL(endpoint || `https://s3.${region}.amazonaws.com`);
    if (!/^https?:$/.test(host.protocol) || host.username || host.password || host.search) throw new Error();
    if (host.protocol === "http:" && !isThisComputer(host.hostname)) throw new NotSafe();
    const folder = pathname.split("/").filter(Boolean).map((part) => `${decodeURIComponent(part)}/`).join("");
    const server = `${host.origin}${host.pathname.replace(/\/+$/, "")}`;
    return { isR2, region, folder, root: endpoint || bucket.includes(".") ? `${server}/${bucket}` : server.replace("://", `://${bucket}.`) };
  } catch (error) {
    if (error instanceof NotSafe) throw new Error(`the endpoint in the address of ${what} must start with https://, because everybody on the way can read and change what goes over http://`);
    throw new Error(`the address of ${what} must be like s3://bucket/folder?region=eu-west-1, with &endpoint=https://... for a server that is not Amazon's, and without a key`);
  }
}
