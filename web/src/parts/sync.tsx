import type { SyncStatus } from "../../../server/sync/types.ts";
import { useLive, useNow } from "../data/live.ts";
import type { View } from "../data/model.ts";
import { failedFor, hereOf, pausedFor, SYNC, useMood, waitWords, type Mood } from "../data/sync.ts";
import { WarnIcon } from "../ui/shapes.tsx";
import { Go } from "./link.tsx";

const WORD: Record<Mood, string> = { starting: "starting", first: "first sync", synced: "in sync", syncing: "syncing", paused: "paused", retrying: "trying again", failing: "not in sync" };
const DOT: Partial<Record<Mood, string>> = { synced: "done", paused: "stale" };

// "Remote, in sync", under the connection of the page. It says what waits in the words of Needs you, and leads to the page of the sync.
export function SyncSign({ sync, view }: { sync: SyncStatus; view: View }) {
  const mood = useMood(sync), now = useNow(), isKnown = useLive().state !== "lost", waits = waitWords(sync), isCalm = mood === "synced" || mood === "syncing";
  if (!isKnown) return <p className="conn mono"><i className="dot" />Remote, not known now</p>;
  if (mood === "failing") return <p className="miss"><WarnIcon /><span><b>{failedFor(sync, now)}.</b> Changes stay on {hereOf(view)}.{waits && ` ${waits}.`} <Go className="sync-why" to={SYNC}>See why</Go></span></p>;
  const words = [!(isCalm && waits) && (mood === "paused" ? pausedFor(sync, now) : WORD[mood]), waits].filter(Boolean).join(", ");
  return <Go className="conn mono" to={SYNC}><i className={`dot ${waits ? "" : (DOT[mood] ?? "")}`} /><span>Remote, {words}</span></Go>;
}
