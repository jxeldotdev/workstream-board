import { maskDeep } from "./mask.ts";
import { ticketFile, type Plans } from "./plans.ts";
import type { Built } from "./snapshot.ts";
import type { Order } from "./transcript.ts";
import type { Snapshot, Workstream } from "./types.ts";

const MAX = 40; // of each kind of clue
const NOTES = 5; // the page shows this many lines of a plan's log

// This computer, and the web page of its session when it is a cloud machine.
export type Here = { name: string; url: string | null };

// What an agent named and touched, so another board can match it to a plan that this computer does not have.
export type Trail = {
  id: string;
  sub: boolean;
  unsure: boolean; // part of a large transcript is not read yet
  branch: string | null;
  made: string[];
  orders: Order[]; // the prompts that name a plan or ticket, oldest first
  touched: (Order["named"][number] & { count: number; last: number })[];
  runs: string[];
  delegates: string[];
  prs: { url: string; at: string }[];
  asked: string; // its open question with the text before it
};
export type PlanRow = { nn: string; branch: string; file: string | null };
export type Own = { kind: "computer" | "cloud"; url: string | null; trails: Trail[]; plans: { id: string; rows: PlanRow[] }[] };

// The answer to ?own=1: this computer only, never what it read from other machines.
export type Whole = Snapshot & { own: Own };

// What goes over the live connection. A workstream that is the same object gives the same object again.
const short = new WeakMap<Workstream, Workstream>();
export function shown<T extends Snapshot>(all: T): T {
  const cut = (w: Workstream) => short.get(w) ?? (short.set(w, { ...w, log: w.log.slice(0, NOTES) }), short.get(w) as Workstream);
  return { ...all, workstreams: all.workstreams.map((w) => (w.log.length > NOTES ? cut(w) : w)) };
}

export function wholeOf(built: Built, plans: Plans, here: Here): Whole {
  const trails = built.snapshot.agents.flatMap(({ id, question }): Trail[] => {
    const e = built.files.get(id);
    if (!e) return [];
    const { branch, made, orders, touched, runs, delegates, prs, unsure } = e.log;
    const most = [...touched.values()].sort((a, b) => b.count - a.count || b.last - a.last).slice(0, MAX);
    return [{ id, sub: e.sub, unsure, branch, made: [...made].slice(-20), orders: orders.slice(-MAX).map((o) => ({ ...o, named: o.named.slice(0, MAX) })), touched: most, runs: [...runs].slice(0, MAX), delegates: [...delegates].slice(0, MAX), prs: [...prs].slice(-50).map(([url, at]) => ({ url, at })), asked: question ? e.log.asked : "" }];
  });
  const rows = [...plans.plans.values()].map((p) => ({
    id: p.id, rows: p.state.tickets.map((t, i) => ({ nn: t.nn, branch: p.state.rows[i]?.branch ?? "", file: ticketFile(p, t.nn) })),
  }));
  // Another board gets the pictures of the bucket from there.
  const isFar = (id: string) => built.shots.get(id)?.far !== undefined;
  const workstreams = built.snapshot.workstreams.map((w) => (w.shotIds.some(isFar) ? { ...w, shotIds: w.shotIds.filter((id) => !isFar(id)) } : w));
  return { ...built.snapshot, workstreams, shots: built.snapshot.shots.filter((s) => !isFar(s.id)), sync: undefined, own: maskDeep({ kind: here.url ? ("cloud" as const) : ("computer" as const), url: here.url, trails, plans: rows }) };
}
