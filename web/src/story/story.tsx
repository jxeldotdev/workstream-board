import { Fragment, memo, useMemo, useState, type ReactNode } from "react";
import type { Agent, Shot, StoryStep } from "../../../server/types.ts";
import { safeUrl } from "../data/links.ts";
import { useNow } from "../data/live.ts";
import { ago, bare, clock, day, goalOf } from "../data/words.ts";
import { Square } from "../ui/shapes.tsx";
import { newestFirst, ShotCard } from "../ui/shots.tsx";
import { leadOf, linkOf, pairOf } from "./story-text.ts";
import "./story.css";

// What stops the work, and what clears it. Orange only when the person must act.
export const Blocked = ({ you, title, children }: { you: boolean; title?: string; children: ReactNode }) => (
  <div className={`st-stop${you ? " you" : ""}`}>{you ? <i /> : <Square look="blocked" size={20} />}<div><b>{title ?? (you ? "Waits on you" : "Blocked")}</b><p>{children}</p></div></div>
);
export const Say = ({ name, children, note, live = false }: { name: string; children: ReactNode; note?: string; live?: boolean }) => (
  <div className="st-say"><dt>{live && <i className="st-live" />}{name}</dt><dd>{children}{note && <span className="mono">{note}</span>}</dd></div>
);

const NOW: Record<Agent["status"], string> = { working: "Now", waiting: "Last", idle: "Last", stale: "Last known", done: "Last" };

// Blocked, goal, now. Draws nothing that only repeats the name of the agent or its task.
export function StoryHead({ agent: a, title = "" }: { agent: Agent; title?: string }) {
  const now = useNow(), { now: doing, blocked, at, needsYou: you } = a.story, goal = goalOf(a.story.goal, a.name, title);
  const stop = blocked || (you ? a.question ?? "It waits for your answer." : null);
  return <>
    {stop && a.status !== "done" && <Blocked you={you}>{you ? bare(stop) : stop}</Blocked>}
    <dl className="st-head">
      {goal && <Say name="Goal">{goal}</Say>}
      {a.status !== "done" && doing && <Say name={NOW[a.status]} live={a.status === "working"} note={at ? ago(at, now) : undefined}>{doing}</Say>}
      {a.status === "working" && !doing && !stop && <Say name="Now" live>It works, but has not said on what yet.</Say>}
    </dl>
  </>;
}

// One moment: a mark, the time, one sentence, and its link. `children` go under the sentence, such as a screenshot.
export const Step = memo(({ step: s, children }: { step: StoryStep; children?: ReactNode }) => {
  const url = safeUrl(s.url), lead = leadOf(s);
  return (
    <li className={`st-step st-${s.kind}`}><time dateTime={s.at}>{clock(s.at)}</time><i className="st-mark" aria-hidden="true" />
      <div><p>{lead && <b>{lead}</b>} {s.text}{url && <> <a href={url} target="_blank" rel="noreferrer">{linkOf(url)}</a></>}</p>{children}</div></li>
  );
});
// Draws the steps in the order they come, with a line where another day starts. It loads nothing and names no agent.
export function StorySteps({ steps }: { steps: StoryStep[] }) {
  let last = day(useNow());
  return <ol className="st-steps">{steps.map((s) => {
    const on = day(s.at), turned = on !== last;
    last = on;
    return <Fragment key={s.id}>{turned && <li className="st-day cap">{on}</li>}<Step step={s} /></Fragment>;
  })}</ol>;
}

// The newest one large, the others in a row under it. If an earlier one shows the same page, the two swap in place.
export function ShotStrip({ shots, known }: { shots: Shot[]; known: string[] }) {
  const all = useMemo(() => newestFirst(shots), [shots]), [before, setBefore] = useState(false);
  const top = all[0], old = top && pairOf(top, all);
  if (!top) return null;
  const big = before && old ? old : top, rest = all.slice(1), tab = (on: boolean, name: string, to: boolean) => <button aria-pressed={on} onClick={() => setBefore(to)}>{name}</button>;
  return (
    <div className="st-shots">
      {old && <div className="st-swap" role="group" aria-label="Compare the same page">{tab(big === old, "Before", true)}{tab(big === top, "Now", false)}</div>}
      <div className="st-big"><ShotCard shot={big} known={known} /></div>
      {rest.length > 0 && <ul className="st-strip" tabIndex={0} aria-label="Earlier screenshots">{rest.map((s, i) => <li key={s.id}><ShotCard shot={s} known={known} again={all[i]!.caption === s.caption} /></li>)}</ul>}
    </div>
  );
}
