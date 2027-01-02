import { Fragment, useRef, useState, type ReactNode } from "react";
import type { Agent, Ask } from "../../../server/types.ts";
import { safeUrl } from "../data/links.ts";
import { useLive, useNow } from "../data/live.ts";
import { planWith } from "../data/linked-plans.ts";
import { askKey, isFinished, laneIdOf, taskAt, type Lane, type TaskView } from "../data/model.ts";
import { ago, askLink, jobOf, tone, toneWord } from "../data/words.ts";
import { Place } from "../parts/who.tsx";
import { openItem } from "../route.ts";
import { Pager } from "../ui/pager.tsx";
import { usePages } from "../ui/pages.ts";
import { RightIcon } from "../ui/shapes.tsx";
import { runningFirst } from "./command-log.ts";
import { CommandLog } from "./commands.tsx";
import { tellFrom } from "./story-text.ts";
import { Blocked, Say, ShotStrip, StoryHead, StorySteps } from "./story.tsx";
import { useStory } from "./use-story.ts";

const listOf = (titles: string[]) => new Intl.ListFormat("en").format(titles.map((t) => `“${t}”`));
const useLane = (id: string) => planWith(useLive().view, id);
const Part = ({ title, children }: { title: string; children: ReactNode }) => <section className="st-part"><h4 className="cap">{title}</h4>{children}</section>;

function Commands({ agent }: { agent: Agent }) {
  const [open, setOpen] = useState(false);
  return <details className="st-cmds" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}><summary><span className="tw"><RightIcon /></span>Commands</summary>{open && <CommandLog agent={agent} />}</details>;
}

const FEW = 8; // steps shown at first
// Result, steps, commands. For a task, only the steps from the time the agent had it.
function Told({ agent: a, task }: { agent: Agent; task?: TaskView }) {
  const [all, setAll] = useState(false);
  const { steps, problem, more, busy, loadMore, again } = useStory(`/api/agents/${encodeURIComponent(a.id)}/story`);
  const left = task !== undefined && a.taskId !== task.id, done = a.status === "done";
  const told = tellFrom((steps ?? []).filter((s) => !task || taskAt(a, s.at) === task.id), done || left), result = told.result?.text ?? (steps && done && !left ? a.story.now : ""), retry = <button className="out-more" onClick={again}>Try again</button>;
  const few = !all && told.steps.length > FEW + 2;
  return <>
    {result && <Part title="Result"><p className="st-result">{result}</p></Part>}
    <Part title="Steps">
      {problem && <p className="soft">{steps ? "Newer steps did not load." : "The steps did not load."} {problem} {retry}</p>}
      {!steps && !problem && <div className="st-wait" role="status"><span className="sr">Loading the steps.</span><i className="sk" /><i className="sk" /><i className="sk" /></div>}
      {steps && (told.steps.length ? <StorySteps steps={few ? told.steps.slice(0, FEW) : told.steps} /> : <p className="soft">{a.status === "working" ? "No steps yet. The first one shows here by itself." : result ? "It told no other steps." : "It told no steps."}</p>)}
      {few ? <button className="out-more" onClick={() => setAll(true)}>{told.steps.length - FEW}{more && "+"} more steps</button> : more && <button className="out-more" disabled={busy} onClick={loadMore}>{busy ? "Loading" : "Earlier steps"}</button>}
    </Part>
    <Commands agent={a} />
  </>;
}

function Away({ agent }: { agent: Agent }) {
  const m = useLive().view?.machines.find((x) => x.name === agent.machine), now = useNow();
  if (!m || m.ok || agent.status === "done") return null;
  return <p className="st-away">{m.name} is asleep or offline{m.heardAt && `, last heard from ${ago(m.heardAt, now)}`}. This is what was known then.</p>;
}

// Words on one side and pictures on the other when there is room. In a narrow box the pictures follow the goal, or with `last` all words.
const Story = ({ label, known, head, shots, last = false, children }: { label: string; known: string[]; head: ReactNode; shots: Lane["shots"]; last?: boolean; children: ReactNode }) => (
  <section className="st" aria-label={label}><div className={`st-in${shots.length ? " pics" : ""}${last ? " pics-last" : ""}`}><div className="st-top">{head}</div>{shots.length > 0 && <div className="st-side"><ShotStrip shots={shots} known={known} /></div>}<div className="st-rest">{children}</div></div></section>
);

export function AgentOutput({ agent }: { agent: Agent }) {
  const lane = useLane(agent.workstreamId);
  return <Story label={`Story of ${agent.name}`} known={[agent.name, lane ? jobOf(agent, lane) : ""]} shots={lane?.shots.filter((s) => s.agentId === agent.id) ?? []} head={<><Away agent={agent} /><StoryHead agent={agent} /></>}><Told key={agent.id} agent={agent} /></Story>;
}

const AskOf = ({ ask }: { ask: Ask }) => {
  const url = safeUrl(ask.url);
  return <Blocked you>{ask.text}{url && <> <a href={url} target="_blank" rel="noreferrer">{askLink(ask)}</a></>}</Blocked>;
};

// The plan can still say "blocked by 02" after task 02 is finished. Then nobody moved it on.
function reasonOf(t: TaskView, lane: Lane | undefined): string {
  const past = (t.stateText.match(/blocked by ([\d, and]+)/i)?.[1]?.match(/\d+/g) ?? []).flatMap((n) => lane?.tasks.find((o) => o.nn === n) ?? []);
  if (past.length) return `The plan says that it waits for ${listOf(past.map((o) => o.title))}.${past.every(isFinished) ? " That is finished, so it can probably go on." : ""}`;
  return t.stateText ? t.stateText.charAt(0).toUpperCase() + t.stateText.slice(1) : "The plan does not say why.";
}

// The task first: what the person must do and what blocks it. Said once, even if an agent says it too.
// Beside the spec, `brief` does not count on an agent to say it, and adds what the task comes after.
function TaskHead({ task: t, lane, alone, brief = false }: { task: TaskView; lane: Lane | undefined; alone?: Agent; brief?: boolean }) {
  const after = !brief ? [] : t.deps.flatMap((d) => lane?.tasks.find((o) => o.nn === d.nn) ?? []);
  const agents = brief ? [] : t.agents, asks = t.asks.filter((a) => !agents.some((x) => x.id === a.agentId && x.story.needsYou));
  const waits = t.blockedBy.map((n) => lane?.tasks.find((o) => o.nn === n)?.title ?? `task ${n}`), names = listOf(waits);
  const stuck = t.state === "blocked" && (t.stands === "blocked" || t.agents.some((a) => a.story.blocked)) && !agents.some((a) => a.story.blocked && a.status !== "done");
  return <>
    {asks.map((a) => <AskOf key={askKey(a)} ask={a} />)}
    {stuck && <Blocked you={false}>{waits.length ? `It can go on when ${names} ${waits.length === 1 ? "is" : "are"} finished.` : reasonOf(t, lane)}</Blocked>}
    {!t.agents.length && t.stands === "waiting" && waits.length > 0 && <Blocked you={false} title="Not started">It starts after {names}.</Blocked>}
    {alone && <><Away agent={alone} /><StoryHead agent={alone} title={t.title} /></>}
    <dl className="st-head">
      {alone && <Say name="Agent"><button className="lnk" title={alone.name} data-open={`agent:${alone.id}`} onClick={() => openItem(`agent:${alone.id}`)}>{alone.short}</button></Say>}
      {after.length > 0 && <Say name="After">{after.map((o, i) => <Fragment key={o.id}>{i > 0 && ", "}<button className="lnk" data-open={`task:${o.id}`} onClick={() => openItem(`task:${o.id}`)}>{o.title}</button></Fragment>)}</Say>}
    </dl>
  </>;
}

export const TaskBrief = ({ task }: { task: TaskView }) => <div className="st-top win-brief"><TaskHead task={task} lane={useLane(laneIdOf(task.id))} brief /></div>;

const AGENTS = 8; // on one page
export function TaskOutput({ task: t }: { task: TaskView }) {
  // An agent keeps its place from when it was first seen, also when it stops or gets another task. A new one goes last.
  const places = useRef(new Map<string, number>()), now = useNow(), lane = useLane(laneIdOf(t.id)), all = [...runningFirst(t.agents), ...runningFirst(t.before)];
  for (const a of all) if (!places.current.has(a.id)) places.current.set(a.id, places.current.size);
  all.sort((a, b) => places.current.get(a.id)! - places.current.get(b.id)!);
  const [who, setWho] = useState<string | null>(null), [met, setMet] = useState(false), alone = all.length === 1 && t.agents.length ? all[0] : undefined;
  // The first agent opens, also when it starts after the tab did. After that only the reader opens and closes.
  if (!met && all[0]) (setMet(true), setWho(all[0].id));
  const shots = lane?.shots.filter((s) => s.taskId === t.id) ?? [], { shown, paging } = usePages(alone ? [] : all, AGENTS, (a) => a.id, { open: who ?? undefined });
  return (
    <Story label={`Story of ${t.title}`} known={[t.title]} shots={shots} last head={<TaskHead task={t} lane={lane} alone={alone} />}>
      {alone && <Told key={alone.id} agent={alone} task={t} />}
      {shown.map((a) => {
        const open = a.id === who, left = a.taskId !== t.id, stops = a.story.blocked || a.story.needsYou;
        return (
          <section className={`st-agent${open ? " open" : ""}`} key={a.id}>
            <h4><button aria-expanded={open} onClick={() => setWho(open ? null : a.id)}>
              <i className={`dot ${left ? "done" : tone(a)}`} /><b>{a.name}</b><Place agent={a} className="mono" /><span className="mono">{left ? "Has another task now" : a.status === "done" && a.lastAt ? `Finished ${ago(a.lastAt, now)}` : toneWord(a)}</span><span className="tw"><RightIcon /></span></button></h4>
            {!left && (open || stops) && <><Away agent={a} /><StoryHead agent={a} title={t.title} /></>}{open && <Told agent={a} task={t} />}
          </section>
        );
      })}
      <Pager {...paging} label="Agents of this task" />
    </Story>
  );
}
