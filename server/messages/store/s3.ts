// Keeps the messages in an S3 bucket. An object holds up to 200 events and grows, so reading all needs few requests.
import { setTimeout as sleep } from "node:timers/promises";
import { openBucket } from "../../bucket.ts";
import { MaybeStored, type Store } from "../store.ts";
import { openCopy, type Part } from "./copy.ts";
import { logStore, Replaced, type Piece } from "./files.ts";

const FULL = { events: 200, characters: 256 * 1024 }; // each new event sends its whole object again
const PATIENCE = 5000; // milliseconds for one answer, and for writes that get none. An agent waits for it

export async function openS3(address: string, state?: string): Promise<Store> {
  const bucket = await openBucket(address, "the messages", PATIENCE);
  const copy = state === undefined ? null : openCopy(address, state);
  const key = (n: number) => `${String(n).padStart(9, "0")}.json`;
  let newest: { n: number; part: Part } | null = null; // the last part that was read or written, to ask only for changes
  let asked = 0; // the part that the last request was for
  let unsureSince = 0;

  const known = (n: number) => (newest?.n === n ? newest.part : (copy?.read(n) ?? null));
  const keep = (n: number, part: Part) => {
    newest = { n, part };
    copy?.keep(n, part);
  };

  async function ask(n: number, old: Part | null): Promise<Part | null> {
    const found = await bucket.get(key(n), old?.etag || undefined);
    asked = n;
    if (found === "same") return old;
    const part: Part | null = found && { ...(JSON.parse(found.body.toString()) as Piece), etag: found.etag };
    if (old?.events.some((e, i) => part?.events[i]?.id !== e.id)) {
      newest = null;
      copy?.clear();
      throw new Replaced();
    }
    if (part) keep(n, part);
    return part;
  }

  // Nobody knows if the earlier write arrived, so it must end soon and say so.
  function unsure(): Promise<0> {
    unsureSince ||= Date.now();
    if (Date.now() - unsureSince > PATIENCE) throw new MaybeStored(`${bucket.who} did not answer`);
    return pause();
  }

  const store = logStore<Part>({
    async read(n) {
      const old = known(n);
      if (old?.full) return old;
      // A new part after an old one: the old one must still be there, or the store was replaced.
      const before = !old && n > 1 && asked !== n - 1 ? known(n - 1) : null;
      if (before) await ask(n - 1, before);
      return ask(n, old);
    },
    async write(n, events, old) {
      // A server that ignores the conditions would lose messages without a word, so a new store tries them first.
      if (n === 1 && !old && !(await bucket.checkConditions())) return unsure();
      const all = [...(old?.events ?? [])];
      let length = JSON.stringify(all).length, taken = 0, full = false;
      while (!full && taken < events.length) {
        length += JSON.stringify(events[taken]).length + 1;
        all.push(events[taken++]!);
        full = all.length >= FULL.events || length >= FULL.characters;
      }
      const put = await bucket.put(key(n), JSON.stringify({ full, events: all }), old?.etag ?? null, { type: "application/json" });
      if (put.state === "unsure") return unsure();
      unsureSince = 0;
      if (put.state === "lost") return pause();
      if (put.etag) keep(n, { full, events: all, etag: put.etag });
      else newest = null;
      return taken;
    },
  });
  if (!copy) return store;

  const noted = async <T>(work: Promise<T>): Promise<T> => {
    const result = await work;
    copy.done();
    return result;
  };
  return {
    append: (event) => noted(store.append(event)),
    appendMany: (events) => noted(store.appendMany!(events)),
    since: (cursor, limit) => noted(store.since(cursor, limit)),
    close: () => store.close(),
  };
}

// Random, so that writers who met once do not meet again.
async function pause(): Promise<0> {
  await sleep(Math.random() * 150);
  return 0;
}
