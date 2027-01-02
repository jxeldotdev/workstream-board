import type { Entry, Live } from "./transcripts.ts";
import type { Pane } from "./tmux.ts";
import type { AgentStatus } from "./types.ts";

const STALE_MS = 20 * 60_000;

type Signals = {
  pane: Pane | undefined;
  live: Live | undefined; // of its session, for a subagent too
  prompted: boolean; // a permission prompt is open in the tmux pane of its session
  finishedAt: string | null; // when the parent heard that this subagent finished
  failedAt: string | null; // or that it failed or was killed
  lastChildAt: number;
  now: number;
};

// The order of these checks is the order of the status rules in docs/data.md.
export function statusOf(e: Entry, s: Signals): AgentStatus {
  const { log } = e;
  const lastAt = Date.parse(log.lastAt ?? "") || e.mtime;
  const old = s.now - Math.max(lastAt, s.lastChildAt) > STALE_MS;
  const dead = s.live?.alive === false;
  if (e.sub) {
    const heard = (at: string | null) => at !== null && Date.parse(at) >= lastAt - 1000;
    if (log.handedBack) return "done";
    if (log.stopped || heard(s.failedAt)) return "stale";
    if (log.ended || heard(s.finishedAt)) return "done";
    if (dead) return "stale";
    if (log.asking) return "waiting";
  } else {
    if (dead) return old && !log.ended ? "stale" : "idle";
    if (log.asking || s.pane?.status === "waiting") return "waiting";
    if (log.question && (s.live?.alive || s.pane?.status)) return "waiting";
    if (!s.pane?.status && s.live?.status === "waiting") return "waiting";
    const live = s.live && s.live.at >= lastAt - 1000 ? s.live.status : "";
    const said = s.pane?.status || live;
    if (said === "ready" || said === "idle") return "idle";
    if (log.ended && said !== "working" && said !== "busy") return "idle";
  }
  if (!old || inCommand(e, s, lastAt)) return "working";
  return log.ended ? "idle" : "stale";
}

// A command can be silent for hours. Its process must run, and have run before the last record: a resume does not go on with an open call.
function inCommand({ sub, log }: Entry, { live, prompted }: Signals, lastAt: number): boolean {
  if (!log.openCall || !live?.alive || live.process.startedAt > lastAt) return false;
  // The session of a subagent can rest. When it waits for a permission, that can be for the call of this subagent.
  return sub ? live.status !== "waiting" && !prompted : live.status === "busy";
}
