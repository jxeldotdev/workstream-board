// Finds out what a sync would do, and changes nothing: not here, and not in the bucket.
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Bucket } from "../bucket.ts";
import { isDoc } from "../doc.ts";
import { openMemory, type Memory } from "./base.ts";
import { DiskError, isCaseBlind, listDocs, readDoc } from "./disk.ts";
import { MOST } from "./engine.ts";
import { decide, heldAs, refusedNames } from "./rules.ts";
import { versionOf, type SecretCheck } from "./secrets.ts";
import { DELETED, type Decision, type Held, type HoldReason } from "./types.ts";

// The names, as <plan>/<path>. bytes: of what would be sent.
export type Preview = { send: string[]; bytes: number; fetch: string[]; merge: string[]; deleteHere: string[]; deleteThere: string[]; held: Held[] };
type Options = { plans: string; state: string; bucket: Bucket; secretIn: SecretCheck };

const DOCS = "plans/"; // as in engine.ts
const AT_ONCE = 6;

// The id that the first sync gave the bucket.
export const identityOf = async (bucket: Bucket) => (await bucket.get("sync.json"))?.body.toString().match(/"id":\s*"([\w-]{8,})"/)?.[1];

export async function previewSync({ plans: folder, state, bucket, secretIn }: Options): Promise<Preview> {
  const plans = resolve(folder);
  const identity = await identityOf(bucket);
  const memory = existsSync(join(state, "sync.db")) ? await openMemory(state) : null;
  try {
    // What this computer last saw counts only for the same bucket and plans folder.
    const bases = identity && memory?.isOf(identity, plans) ? memory : null;
    return await look(plans, bases, bucket, async (text) => (memory?.isReleased(versionOf(text)) ? null : secretIn(text)));
  } finally {
    memory?.close();
  }
}

const LISTS: Partial<Record<Decision["do"], "send" | "fetch" | "merge" | "deleteHere" | "deleteThere">> = {
  send: "send", fetch: "fetch", merge: "merge", "delete here": "deleteHere", "delete there": "deleteThere",
};

async function look(plans: string, bases: Memory | null, bucket: Bucket, secretIn: SecretCheck): Promise<Preview> {
  const found = existsSync(plans) ? listDocs(plans) : { docs: new Map<string, unknown>(), odd: new Map<string, string>(), plans: [] };
  const remote = new Map((await bucket.list(DOCS)).map((o) => [o.key.slice(DOCS.length), o] as const).filter(([name]) => name.includes("/") && isDoc(name.slice(name.indexOf("/") + 1))));
  const preview: Preview = { send: [], bytes: 0, fetch: [], merge: [], deleteHere: [], deleteThere: [], held: [] };
  const hold = (name: string, reason: HoldReason, why: string, line: number | null = null, version: string | null = null) => void preview.held.push({ ...heldAs(name, reason, why), line, version });
  for (const [name, why] of found.odd) hold(name, "disk", why);
  const isOdd = (name: string) => [...found.odd.keys()].some((odd) => name === odd || (odd.endsWith("/") && name.startsWith(odd)));
  const isBlind = isCaseBlind(plans, found.plans), refused = refusedNames(found.docs.keys(), [], isBlind);
  const mayBe = [...remote.keys()].filter((name) => !found.docs.has(name));
  const refusedThere = refusedNames(mayBe, [...found.docs.keys()].filter((name) => !refused.has(name)), isBlind);

  async function sort(name: string): Promise<void> {
    const why = refused.get(name);
    if (why) return hold(name, "name", why);
    const here = found.docs.has(name) ? readDoc(plans, name) : null;
    if (here && here.bytes.length > MOST) return hold(name, "too big", `It has more than ${MOST / 1024 / 1024} MB`);
    if (here && !isUtf8(here.bytes)) return hold(name, "not text", "It is not a text in UTF-8");
    const disk = here ? here.bytes.toString() : null;
    const known = bases?.base(name) ?? null;
    let base = known?.text ?? null;
    let r2: string | null | typeof DELETED = null;
    const there = remote.get(name);
    if (there && known?.etag === there.etag) r2 = known.text ?? DELETED;
    else if (there && here && there.etag === `"${createHash("md5").update(here.bytes).digest("hex")}"`) r2 = disk;
    else if (there && there.size > MOST) return hold(name, "too big", `The one in the bucket has more than ${MOST / 1024 / 1024} MB`);
    else if (there) {
      const got = await bucket.get(there.key);
      if (got && got.metadata.deleted === undefined && !isUtf8(got.body)) return hold(name, "not text", "The one in the bucket is not a text in UTF-8");
      r2 = got ? (got.metadata.deleted === undefined ? got.body.toString() : DELETED) : null;
      // An old copy of a text that was deleted elsewhere, as in engine.ts.
      if (!known && disk !== null && r2 === DELETED && got!.metadata.was === versionOf(disk)) base = disk;
    }
    const whyThere = refusedThere.get(name);
    if (whyThere && typeof r2 === "string") return hold(name, "name", whyThere);
    const todo = await decide({ disk, base, r2 }, secretIn);
    if (todo.do === "hold") return hold(name, todo.reason, todo.why, todo.line, versionOf(disk!));
    const list = LISTS[todo.do];
    if (list) preview[list].push(name);
    if (todo.do === "send") preview.bytes += here!.bytes.length;
  }

  const names = [...new Set([...found.docs.keys(), ...remote.keys()])].filter((name) => !isOdd(name));
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let name = names.shift(); name !== undefined; name = names.shift()) {
      try {
        await sort(name);
      } catch (error) {
        if (!(error instanceof DiskError)) throw error;
        hold(name, "disk", error.message);
      }
    }
  }));
  preview.held.sort((a, b) => `${a.plan}/${a.path}`.localeCompare(`${b.plan}/${b.path}`));
  return preview;
}
