import type { Machine, Source } from "../../../server/types.ts";
import { connect, useLive, useNow, useSecond } from "../data/live.ts";
import { ago, clock, duration } from "../data/words.ts";
import { WarnIcon } from "../ui/shapes.tsx";

// "Live, updated just now". A shape and a word say it together.
export function Conn() {
  const { state, at, view, old } = useLive(), now = useSecond(), s = Math.round((now - at) / 1000);
  const word = state === "live" ? "Live" : state === "lost" ? (old ? "Not up to date" : "Not connected") : "Connecting";
  return (
    <div className="conn mono"><i className={`dot ${state === "live" ? "working" : ""}`} /><span><span role="status">{word}</span>
      {state === "live" ? <span aria-hidden="true">, updated {s < 2 ? "just now" : s < 60 ? `${s} s ago` : ago(new Date(at).toISOString(), now)}</span> : view && `, last news at ${clock(at)}`}</span></div>
  );
}

export function LostBar() {
  const { state, at, retryAt, view, old } = useLive(), now = useSecond();
  if (state !== "lost") return null;
  const seconds = Math.ceil((retryAt - now) / 1000);
  return (
    <div className="lost">
      <span role="alert">{view ? `${old ? "The board cannot read its files." : "Connection lost."} This is how things were at ${clock(at)}.` : old ? "The board cannot read its files." : "The board server does not answer."}</span>
      {view && now - at > 60_000 && <span className="old num">{duration(now - at)} old.</span>}
      <span className="num">{old ? "It tries again by itself" : seconds > 0 ? `Trying again in ${seconds} s` : "Trying again"}</span>
      <button onClick={connect}>Try now</button>
    </div>
  );
}

// A cloud session ends when its work is done, so only a computer that went quiet is news.
const awayOf = (machines: Machine[]) => machines.filter((m) => !m.ok && m.kind === "computer");
// Only what the person can put right. A machine without tmux is not a fault.
const MISSING: Partial<Record<Source["name"], [name: string, effect: string]>> = {
  plans: ["No plans folder.", "Only sessions show."],
  claude: ["No Claude Code sessions.", "Tasks show, but not who works on them."],
  github: ["No GitHub.", "Pull request states are unknown."],
};
export function Missing({ machines, sources }: { machines: Machine[]; sources: Source[] }) {
  const now = useNow(), off = sources.flatMap((s) => { const says = MISSING[s.name]; return s.ok || !says ? [] : [{ ...s, says }]; });
  return <>
    {awayOf(machines).map((m) => <p className="miss" key={m.name}><WarnIcon /><span><b>{m.heardAt ? `${m.name} last heard from ${ago(m.heardAt, now)}.` : `${m.name} has not answered yet.`}</b> Its agents do not count as at work.{m.note && <span className="mono">{m.note}</span>}</span></p>)}
    {off.map((s) => <p className="miss" key={s.name}><WarnIcon /><span><b>{s.says[0]}</b> {s.says[1]}{s.note && <span className="mono">{s.note}</span>}</span></p>)}
  </>;
}
