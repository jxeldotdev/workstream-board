import { useEffect, useState } from "react";
import type { Conflict, Held, SyncStatus } from "../../../server/sync/types.ts";
import { plansIn } from "./linked-plans.ts";
import type { View } from "./model.ts";
import { ago, duration, plural } from "./words.ts";

export const SYNC = "/?view=sync";
const SHORT = 60_000, LONG = 3_600_000, DAY = 24 * LONG;

// True when `at` is at least that long ago, or never was. It draws again at the moment that this becomes true.
function useOlder(at: string | null, ms: number): boolean {
  const left = at ? Date.parse(at) + ms - Date.now() : 0, [, again] = useState(0);
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => again((n) => n + 1), left + 50);
    return () => clearTimeout(timer);
  }, [at, ms, left > 0]);
  return left <= 0;
}

// What the sync does, without the blinks: a change is sent within seconds, and most errors are over in a minute.
export type Mood = "starting" | "first" | "synced" | "syncing" | "paused" | "retrying" | "failing";
export function useMood({ state, lastSync }: SyncStatus): Mood {
  const isSlow = useOlder(lastSync, 10_000), isLost = useOlder(lastSync, SHORT);
  if (state === "syncing") return !lastSync ? "first" : isSlow ? "syncing" : "synced";
  if (state === "failing") return isLost ? "failing" : "retrying";
  return state;
}

// Some documents stay behind for a good reason, such as one with orders for agents. They need nobody.
const needsYou = (h: Held & { needsYou?: boolean }) => h.needsYou !== false;
const isDeletion = ({ reason }: Held) => reason === "deletion" || reason === "deletion there";
export const hasDeletions = ({ held }: SyncStatus) => held.some((h) => isDeletion(h) && needsYou(h));

// How long nothing may be synced before it needs the person.
const patience = ({ state }: SyncStatus) => (state === "failing" ? LONG : state === "paused" ? DAY : Infinity);

// True when a document waits for the person, when the sync fails for an hour, or when it is paused for a day.
export function useSyncNeed(sync: SyncStatus | null | undefined): boolean {
  const isLong = useOlder(sync?.lastSync ?? null, LONG), isForgotten = useOlder(sync?.lastSync ?? null, DAY);
  return !!sync && (!!waitWords(sync) || (sync.state === "failing" && isLong) || (sync.state === "paused" && isForgotten));
}

export const failedFor = ({ lastSync }: SyncStatus, now: number) => (lastSync ? `No sync for ${duration(now - Date.parse(lastSync))}` : "The sync has not worked yet");

// The server of the bucket answered, and did not take the key. Trying again does not help.
export const isRefused = ({ lastError }: SyncStatus) => /refused the key|answered 40[13]\b/.test(lastError ?? "");
export const pausedFor = ({ lastSync }: SyncStatus, now: number) => (lastSync ? `paused, last sync ${ago(lastSync, now)}` : "paused");

// The documents that wait for the person. The sidebar and Needs you both say these words.
export function waitWords({ held, conflicts }: SyncStatus): string {
  const mine = held.filter(needsYou), gone = mine.filter(isDeletion).length, back = mine.length - gone, two = conflicts.length;
  return [gone && `${plural(gone, "deletion")} to confirm`, two && `${plural(two, "document")} changed on two computers`, back && `${plural(back, "document")} held back`].filter(Boolean).join(", ");
}
export function needWords(sync: SyncStatus, now: number): string {
  const isLong = !sync.lastSync || now - Date.parse(sync.lastSync) >= patience(sync), stop = isLong && (sync.state === "failing" ? failedFor(sync, now) : sync.state === "paused" && pausedFor(sync, now));
  const words = [stop, waitWords(sync)].filter(Boolean).join(", ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const titleOf = (view: View, plan: string) => view.lanes.flatMap(plansIn).find((l) => l.id === plan)?.title ?? visible(plan);
export function plansOfSync(sync: SyncStatus, view: View): string {
  const all = [...new Set([...sync.held.filter(needsYou), ...sync.conflicts].map((x) => x.plan))], more = all.length - 2;
  return all.slice(0, 2).map((p) => titleOf(view, p)).join(", ") + (more > 0 ? ` and ${plural(more, "more plan", "more plans")}` : "");
}

// The computer of the board. The page can be open on another one, so "this computer" would be wrong there.
export const hereOf = (view: View) => { const name = view.machines.find((m) => m.kind === "here")?.name; return name ? visible(name) : "this computer"; };

// A name can have a sign that nobody sees, or one that turns the text around. This shows its number.
export const visible = (name: string) => name.replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\u2800]|(?! )\p{Zs}/gu, (c) => `[U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`);
export const fileOf = (path: string) => (!path ? "The whole folder" : /^(?:tickets|research)$/.test(path) ? `The folder ${path}` : visible(path));

const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
// The last word of a command. After "--", a name that starts with "-" is no option.
const asWord = (name: string) => `${name.startsWith("-") ? "-- " : ""}${quoted(name)}`;
const COMMAND = "workstream-board sync";
export const RESUME = `${COMMAND} resume`, RESTART = "workstream-board stop && workstream-board --no-open";
export const confirmOf = (plan: string) => `${COMMAND} confirm-deletions ${asWord(plan)}`;
export const keepOf = (plan: string) => `${COMMAND} keep-deletions ${asWord(plan)}`;
export const releaseOf = ({ plan, path }: Held) => `${COMMAND} release ${asWord(`${plan}/${path}`)}`;

/* The rows of the page, in the order in which the person should look at them */
export type GroupName = "deletion" | "deletion there" | "conflict" | "secret" | "name" | "other" | "quiet";
type Of<T> = { key: string; group: GroupName; plan: string } & T;
// all: how many deletions the plan has in both directions, because one command takes them together.
export type GoneRow = Of<{ files: Held[]; all: number }>;
export type Row = GoneRow | Of<{ held: Held }> | Of<{ conflict: Conflict }>;
const ORDER: GroupName[] = ["deletion", "deletion there", "conflict", "secret", "name", "other", "quiet"];
const groupOf = (h: Held, { reason } = h): GroupName => (!needsYou(h) ? "quiet" : reason === "deletion" || reason === "deletion there" || reason === "secret" || reason === "name" ? reason : "other");

// Deletions of one plan are one row, because a whole plan can go at once.
export function rowsOf({ held, conflicts }: SyncStatus): Row[] {
  const lost = held.filter((h) => isDeletion(h) && needsYou(h));
  const gone = (group: "deletion" | "deletion there") =>
    [...Map.groupBy(lost.filter((h) => h.reason === group), (h) => h.plan)].map(([plan, files]): Row => ({ key: `${group}|${plan}`, group, plan, files, all: lost.filter((h) => h.plan === plan).length }));
  const rows: Row[] = [
    ...gone("deletion"), ...gone("deletion there"),
    ...conflicts.map((conflict): Row => ({ key: `conflict|${conflict.plan}/${conflict.copy}`, group: "conflict", plan: conflict.plan, conflict })),
    ...held.filter((h) => !lost.includes(h)).map((h): Row => ({ key: `held|${h.plan}/${h.path}`, group: groupOf(h), plan: h.plan, held: h })),
  ];
  return rows.sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group));
}
