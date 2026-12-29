import { memo, useContext, useMemo, useState, type MouseEvent } from "react";
import type { Agent, Shot } from "../../../server/types.ts";
import { FullButton } from "../parts/full-screen.tsx";
import { Go } from "../parts/link.tsx";
import { agentTree, isFinished, type Lane, type TaskView } from "../data/model.ts";
import { openItem, workstreamUrl, type OpenKey } from "../route.ts";
import { RightIcon, Square } from "../ui/shapes.tsx";
import { ShotViewer } from "../ui/shots.tsx";
import { fullPlace, placesOf } from "../parts/who.tsx";
import { clock, doing, LOOK, tone, toneWord } from "../data/words.ts";
import {
  agentDrawn, byNews, clamp, joined, known, long, noBar, placeAt, restName, restWords, shotMarks, shotsBy, taskDrawn, taskSays, within, workedMs,
  type Away, type Bar, type Drawn, type Rows, type Win,
} from "./time.ts";

const tipOf = (lines: string[]) => lines.join("\n");
export type Shared = { win: Win; now: number; gap: number; away: Away };

/* Marks in the chart. An open bar ends at --now, which moves once a second without a new drawing. */
function BarMark({ bar, win, thin }: { bar: Bar; win: Win; thin: boolean }) {
  if (bar.from > win.to || (bar.to !== null && bar.to < win.from)) return null;
  const left = clamp(placeAt(bar.from, win)), width = bar.to === null ? `calc(var(--now) - ${left}%)` : `${clamp(placeAt(bar.to, win)) - left}%`;
  return <i className={`tl-bar ${bar.kind}${thin ? " thin" : ""}`} style={{ left: `${left}%`, width }} data-tip={tipOf(bar.tip)} />;
}
export const ShotIcon = () => <svg className="tl-shot-icon" width="16" height="12" viewBox="0 0 16 12" aria-hidden="true"><path className="frame" d="M.75.75h14.5v10.5H.75z" /><path d="m1 10 4-4 3 3 2.5-2.5L15 10.5" /></svg>;
// Pointing at it shows the picture, pressing it opens the viewer.
function ShotButton({ shots, left }: { shots: Shot[]; left: number }) {
  const show = useContext(ShotViewer), newest = shots[0]!, title = newest.caption || "Screenshot", more = shots.length > 1 ? `, and ${shots.length - 1} more` : "";
  return (
    <button className="tl-shot" style={{ left: `${left}%` }} data-tip={tipOf([title, `${clock(newest.at)}${more}`])} data-shot={newest.id} aria-label={`Screenshot at ${clock(newest.at)}: ${title}${more}`} onClick={(e) => { e.stopPropagation(); show(newest.id); }}>
      <ShotIcon />
    </button>
  );
}
function Chart({ drawn, shots, at: { win, now, gap }, thin = false, task }: { drawn: Drawn; shots: Shot[] | undefined; at: Shared; thin?: boolean; task: TaskView | null }) {
  const words = noBar(task, drawn, win, now);
  return (
    <div className="tl-chart"><div aria-hidden="true">
      {drawn.bars.map((b, i) => <BarMark key={i} bar={b} win={win} thin={thin} />)}
      {drawn.marks.map((m, i) => within(m.at, win) && (
        <i key={i} className={m.look === "tick" ? "tl-tick" : "tl-mark"} style={{ left: `${placeAt(m.at, win)}%` }} data-tip={tipOf(m.tip)}>{m.look !== "tick" && <Square look={m.look} size={14} />}</i>
      ))}
      {drawn.live && <i className="tl-head" />}
      {words && <span className="tl-words mono">{words}</span>}
    </div>
      {shots && shotMarks(shots, win, 8 * gap).map((m) => <ShotButton key={m.shots.at(-1)!.id} shots={m.shots} left={placeAt(m.at, win)} />)}
    </div>
  );
}

function Where({ agents }: { agents: Agent[] }) {
  const by = [...agents].sort(byNews), all = placesOf(by), full = [...new Set(by.map(fullPlace))];
  return <span className="tl-where mono clip" data-tip={full.length > 1 || full[0] !== all[0] ? tipOf(full) : undefined}>{all[0]}{all.length > 1 && <span className="soft"> +{all.length - 1}</span>}</span>;
}

// The whole row opens it. The first button inside is there for the keyboard, and gets the focus back.
const opens = (key: OpenKey) => (e: MouseEvent<HTMLElement>) => {
  e.currentTarget.querySelector("button")?.focus({ preventScroll: true });
  openItem(key);
};

// Shows the agents under a row, when it has more than one.
type Fold = { unfolded?: boolean | null; onUnfold?: (open: boolean) => void };
function Unfold({ name, unfolded, onUnfold }: Fold & { name: string }) {
  return typeof unfolded === "boolean" && <button className="tl-unfold" aria-expanded={unfolded} aria-label={`Agents of ${name}`} onClick={(e) => { e.stopPropagation(); onUnfold?.(!unfolded); }}><span className="tw"><RightIcon /></span></button>;
}

type AgentProps = Shared & Fold & { agent: Agent; shots: Shot[] | undefined; kid?: boolean; child?: boolean; on: boolean };
const AgentRow = memo(({ agent: a, shots, kid, child, on, unfolded, onUnfold, ...at }: AgentProps) => {
  const { now, gap, away } = at, worked = workedMs(known(a.spans, () => a, away), now), state = doing(a, now), key: OpenKey = `agent:${a.id}`;
  return (
    <div className={`tl-row agent ${tone(a)}${kid ? " in" : ""}${child ? " child" : ""}${on ? " on" : ""}`} onClick={opens(key)}>
      <button className="tl-name" data-open={key} aria-label={`${a.name}, ${fullPlace(a)}. ${toneWord(a)}: ${state}. ${worked ? `Worked ${long(worked)}` : "No work seen"}`}>
        <i className={`dot ${tone(a)}`} /><span className="clip">{a.name}</span>
      </button>
      <Unfold name={a.name} unfolded={unfolded} onUnfold={onUnfold} />
      <Where agents={[a]} />
      <Chart drawn={agentDrawn(a, now, gap, away)} shots={shots} at={at} thin task={null} />
      <span className="tl-worked mono num">{worked > 0 && long(worked)}</span>
      <span className="tl-state mono clip" title={state}>{state}</span>
    </div>
  );
});

const TaskRow = memo(({ task: t, shots, on, unfolded, onUnfold, ...at }: Shared & Fold & { task: TaskView; shots: Shot[] | undefined; on: boolean }) => {
  const { now, gap, away } = at, worked = workedMs(known(t.spans, (s) => t.agents.find((a) => a.id === s.agentId), away), now), says = taskSays(t, now), live = t.agents.some((a) => a.status === "working"), key: OpenKey = `task:${t.id}`;
  return (
    <div className={`tl-row task t-${t.look}${live ? " live" : ""}${on ? " on" : ""}`} data-task={t.id} onClick={opens(key)}>
      <button className="tl-name" data-open={key} aria-label={`Task ${t.nn}, ${t.title}. ${LOOK[t.look]}: ${says} ${worked ? `Worked ${long(worked)}` : "No work seen"}`}>
        <Square look={t.look} size={14} /><span className="mono tl-nn">{t.nn}</span><span className="clip" title={t.title}>{t.title}</span>
      </button>
      <Unfold name={`task ${t.nn}`} unfolded={unfolded} onUnfold={onUnfold} />
      <Where agents={t.agents} />
      <Chart drawn={taskDrawn(t, now, gap, away)} shots={shots} at={at} task={t} />
      <span className="tl-worked mono num">{worked > 0 && long(worked)}</span>
      <span className="tl-state mono clip" title={says}>{says}</span>
    </div>
  );
});

// A row, and the agents under it while it is unfolded.
type FamilyProps = { task: TaskView | null; agents: Agent[]; shots: Map<string, Shot[]>; open: string | null; at: Shared };
function Family({ task, agents, shots, open, at }: FamilyProps) {
  const [unfolded, setUnfolded] = useState(false), many = agents.length > 1, lead = agents[0], key = task ? `task:${task.id}` : `agent:${lead!.id}`;
  const row = { shots: shots.get(key), on: open === key, unfolded: many ? unfolded : null, onUnfold: setUnfolded, ...at };
  const below = many && unfolded ? agentTree(agents).filter(({ agent }) => task || agent !== lead) : [];
  return <>
    {task ? <TaskRow task={task} {...row} /> : <AgentRow agent={lead!} {...row} />}
    {below.map(({ agent, child }) => <AgentRow key={agent.id} agent={agent} shots={shots.get(`agent:${agent.id}`)} kid child={child && (!!task || agent.parentId !== lead!.id)} on={open === `agent:${agent.id}`} {...at} />)}
  </>;
}

// One thin line over a workstream: when anybody was at work.
function Strip({ lane, win, now, gap, away }: Shared & { lane: Lane }) {
  const runs = joined(lane.agents.flatMap((a) => known(a.spans, () => a, away).filter((s) => s.kind === "working").map((s) => ({ ...s, who: "" }))), now, gap);
  return <div className="tl-chart" aria-hidden="true">{runs.map((r) => <BarMark key={r.from} win={win} thin={false} bar={{ from: r.from, to: r.to, kind: "idle", tip: ["Somebody at work"] }} />)}</div>;
}

type GroupProps = { lane: Lane; rows: Rows; alone: boolean; open: string | null; lost: boolean; all: boolean; at: Shared };
export const Group = memo(({ lane, rows, alone, open, lost, all, at }: GroupProps) => {
  const [unfolded, setUnfolded] = useState(false), folded = rows.rest.length + rows.ownRest.length, show = unfolded || all;
  const working = lane.agents.filter((a) => a.status === "working").length, shots = useMemo(() => shotsBy(lane), [lane]);
  // An agent on the whole workstream folds the agents that it started, as a task does.
  const family = (a: Agent) => { const seen = [a]; for (const p of seen) seen.push(...lane.own.filter((x) => x.parentId === p.id && !seen.includes(x))); return seen; };
  const root = (a: Agent) => !lane.own.some((p) => p.id === a.parentId);
  const agents = (some: Agent[]) => some.filter((a) => root(a) || !some.some((p) => p.id === a.parentId)).map((a) => <Family key={a.id} task={null} agents={family(a)} shots={shots} open={open} at={at} />);
  const tasks = (some: TaskView[]) => some.map((t) => <Family key={t.id} task={t} agents={t.agents} shots={shots} open={open} at={at} />);
  return (
    <section className="tl-group" aria-label={lane.title}>
      {!alone && <div className="tl-row tl-lane">
        <div className="tl-name"><Go to={`${workstreamUrl(lane.id)}?view=timeline`} className="clip" title={lane.title}>{lane.title}</Go><FullButton id={lane.id} /></div>
        <span className="tl-where mono">{lane.kind === "plan" ? `${lane.tasks.filter(isFinished).length} of ${lane.tasks.length} done` : "No plan"}</span>
        <Strip lane={lane} {...at} />
        <span className="tl-state mono clip">{working ? `${working} ${lost ? (working === 1 ? "was " : "were ") : ""}working` : "Nobody at work"}</span>
      </div>}
      {agents(rows.own)}
      {tasks(rows.tasks)}
      {folded > 0 && <div className="tl-row tl-fold"><button className="tl-more" aria-expanded={show} onClick={() => setUnfolded(!show)}><span className="tw"><RightIcon /></span>{restName(rows)}</button><p className="mono">{restWords(rows)}</p></div>}
      {folded > 0 && show && <>{tasks(rows.rest)}{agents(rows.ownRest)}</>}
    </section>
  );
});
