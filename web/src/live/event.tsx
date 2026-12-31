import { memo, useContext, useState } from "react";
import type { Agent, Shot, StoryStep } from "../../../server/types.ts";
import { safeUrl, shotUrl } from "../data/links.ts";
import { useNow } from "../data/live.ts";
import { taskAt, type Lane } from "../data/model.ts";
import { bare, captionOf, clock, day, jobOf, plural } from "../data/words.ts";
import { openItem, planUrl } from "../route.ts";
import { Go } from "../parts/link.tsx";
import { leadOf, linkOf, startOf, tellsMore } from "../story/story-text.ts";
import { ShotViewer } from "../ui/shots.tsx";
import type { Event as Moment } from "./feed-lines.ts";

const BESIDE = 2;
// Several pictures can share one caption, and it is said once.
const once = (steps: StoryStep[]) => steps.filter((s, i) => steps.findIndex((x) => x.text === s.text) === i);
function Shots({ shots }: { shots: Shot[] }) {
  const show = useContext(ShotViewer), [all, setAll] = useState(false), some = all ? shots : shots.slice(0, BESIDE);
  if (!shots.length) return null;
  return <>
    <div className={`ev-shots${some.length > 1 ? " two" : ""}`}>{some.map((s) => <button key={s.id} className="ev-shot" onClick={() => show(s.id)} aria-label={`Open screenshot: ${s.caption || "Screenshot"}`} title={s.caption}><img src={shotUrl(s.id)} alt="" loading="lazy" decoding="async" width={s.width ?? undefined} height={s.height ?? undefined} /></button>)}</div>
    {shots.length > BESIDE && <button className="more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : plural(shots.length - BESIDE, "more screenshot")}</button>}
  </>;
}

// A long message shows how it starts. The rest opens on a press.
function Words({ step: s }: { step: StoryStep }) {
  const [all, setAll] = useState(false), url = safeUrl(s.url), lead = leadOf(s), text = s.kind === "asked" ? bare(s.text) : s.text, start = startOf(text), cut = start.length < text.length;
  return <p>{lead && s.kind !== "asked" && <b>{lead}</b>} {all ? text : start}{cut && <> <button className="more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Less" : "More"}</button></>}{url && <> <a className="lnk" href={url} target="_blank" rel="noreferrer">{linkOf(url)}</a></>}</p>;
}

type EventProps = { e: Moment; agent: Agent | null; lane: Lane | null; all: boolean; part: boolean; shots: Shot[]; last: boolean; fresh: boolean };
const sameList = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((x, i) => x === b[i]);
// Events are made again for each paint, but most hold the same steps as before.
const same = (a: EventProps, b: EventProps) =>
  a.agent === b.agent && a.lane === b.lane && a.all === b.all && a.part === b.part && a.last === b.last && a.fresh === b.fresh && a.e.id === b.e.id && sameList(a.e.steps, b.e.steps) && sameList(a.shots, b.shots);

// Who, on what, when, then what happened in plain words with its pictures.
export const Event = memo(({ e, agent, lane, all, part, shots, last, fresh }: EventProps) => {
  const today = day(useNow()), task = agent && lane?.tasks.find((t) => t.id === taskAt(agent, e.steps[0]!.at)), job = task?.title ?? (agent && lane ? jobOf({ ...agent, taskId: null }, lane) : "");
  const said = once(e.steps.filter((s) => s.kind !== "shot"));
  // A picture speaks for itself. Its caption shows only when nothing else was said, and it says more than a name.
  const captions = once(e.steps.map((s) => ({ ...s, text: captionOf(s.text, [job]) }))).filter((s) => !shots.length || s.text !== "" && (tellsMore(s.text) || !e.steps.some((x) => x.text === s.text)));
  const words = said.length ? said : captions.slice(0, BESIDE);
  const you = last && !!agent?.story.needsYou && agent.status !== "done", stuck = last && !you && !!agent?.story.blocked && agent.status !== "done" && e.steps[0]!.kind === "blocked";
  const where = [all && lane?.title, job, part && lane?.title].filter(Boolean).join(" / ");
  return (
    <li className={`ev${you ? " you" : stuck ? " stuck" : ""}${fresh ? " fresh" : ""}`}>
      <div className="ev-h">
        {agent ? <button className="who" title={agent.name} data-open={`agent:${agent.id}`} onClick={() => openItem(`agent:${agent.id}`)}>{agent.short}</button> : <span className="who">Agent</span>}
        {task ? <button className="on clip" data-open={`task:${task.id}`} title={where} onClick={() => openItem(`task:${task.id}`)}>{where}</button> : where && ((all || part) && lane ? <Go className="on clip" to={planUrl(lane)}>{where}</Go> : <span className="on clip">{where}</span>)}
        <time className="mono" dateTime={new Date(e.start).toISOString()}>{day(e.start) !== today && `${day(e.start)}, `}{clock(e.start)}</time>
      </div>
      {words.toReversed().map((s) => <Words key={s.id} step={s} />)}
      <Shots shots={shots} />
    </li>
  );
}, same);
