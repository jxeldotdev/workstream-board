import { memo, useRef, useState, type ReactNode } from "react";
import type { Agent, TaskDoc } from "../../../server/types.ts";
import { goalOfLane } from "../data/brief.ts";
import { withoutHead, safeUrl, tmuxCommand } from "../data/links.ts";
import { useNow } from "../data/live.ts";
import { useJson } from "../data/load.ts";
import { holds, plansIn, plansOf, planWith } from "../data/linked-plans.ts";
import { askKey, isFinished, type Lane, type PlanAsk, type TaskView, type View } from "../data/model.ts";
import { plansAbove } from "../../../server/work.ts";
import { atWork, doneOf, statusOf } from "../data/status.ts";
import { ago, askLink, halted, jobOf, model, tone, toneWord, wordOf, workWords } from "../data/words.ts";
import { AgentRow, AgentRows } from "../parts/agents.tsx";
import { GateRow, PrList, TaskList } from "../parts/task.tsx";
import { accountOf } from "../parts/who.tsx";
import { go, openItem, openTarget, prsUrl, useRoute } from "../route.ts";
import { Copy } from "../ui/copy.tsx";
import { AgentOutput, TaskBrief, TaskOutput } from "../ui/lazy.tsx";
import { Text, type PlanTarget } from "../ui/markdown.tsx";
import { Square } from "../ui/shapes.tsx";
import { Files } from "./files.tsx";

const Part = ({ title, note, children }: { title: string; note?: string | number; children: ReactNode }) => (
  <section><div className="cap"><h3>{title}</h3>{note !== undefined && <span>{note}</span>}</div>{children}</section>
);

function AskBox({ ask, question }: { ask: PlanAsk; question?: string | null }) {
  const url = safeUrl(ask.url);
  return <div className="yours"><i /><b>{ask.text}</b>{question && !ask.text.includes(question) && <span>{question}</span>}{url && <a href={url} target="_blank" rel="noreferrer">{askLink(ask)}</a>}</div>;
}

function TaskText({ lane, task }: { lane: Lane; task: TaskView }) {
  const { data, failed } = useJson<TaskDoc>(`/api/workstreams/${encodeURIComponent(lane.id)}/tasks/${encodeURIComponent(task.nn)}`, lane.filesStamp);
  const now = useRef(lane);
  now.current = lane;
  const [onOpen] = useState(() => (to: PlanTarget) => openTarget(now.current, to));
  if (data?.markdown) return <Text onOpen={onOpen}>{withoutHead(data.markdown)}</Text>;
  return <p className="soft">{failed ? "The file of this task could not be read." : data ? "This task has no file." : "Reading the task."}</p>;
}

// What to say beside the agents of a task. `near` are at work on the plan, but the board does not know their task.
export function whoWords(t: TaskView, near: number, now: number): string | null {
  const words = workWords(t, near > 0, now);
  if (isFinished(t)) return words ?? (t.agents.length || t.before.length ? null : "The board does not know which agent did this task.");
  if (t.work) return words;
  return t.agents.length ? words : [words, near ? "No agent has this task yet, as far as the board can tell." : "No agent is at work on this task now."].filter(Boolean).join(" ");
}

// The spec comes first. The other tab has the agents of this task, and its dot tells whether one is at work.
function TaskDetails({ lane, task: t, view }: { lane: Lane; task: TaskView; view: View }) {
  const [tab, setTab] = useState<"spec" | "agent">("spec");
  const plans = new Map(plansOf(view).map((l) => [l.id, l])), above = plansAbove(lane.id, new Map([...plans].map(([id, l]) => [id, l.partOf]))).map((id) => plans.get(id)!);
  const after = lane.tasks.filter((o) => o.deps.some((d) => d.nn === t.nn));
  const lead = t.agents.find((a) => a.status === "working") ?? t.agents[0], near = isFinished(t) ? [] : atWork([lane, ...above].flatMap((l) => l.own)), now = useNow(), words = tab === "agent" ? whoWords(t, near.length, now) : workWords(t, near.length > 0, now);
  return <>
      <h2 id="win-name" tabIndex={-1}>{t.title}</h2>
      <p className="win-state"><Square look={t.look} size={14} /><span>{t.look === "stopped" ? halted(t, now) : wordOf(t)}</span>{t.proof && <span className="faint">{t.proof}</span>}</p>
      <div className="win-tabs" role="group" aria-label="Show">
        <button aria-pressed={tab === "spec"} onClick={() => setTab("spec")}>Spec</button>
        <button aria-pressed={tab === "agent"} onClick={() => setTab("agent")}>{t.agents.length > 1 ? `${t.agents.length} agents` : "Agent"}{lead && <><i className={`dot ${tone(lead)}`} /><span className="clip">{toneWord(lead)}</span></>}</button>
      </div>
      {words && <div className="win-who"><p>{words}</p>{tab === "agent" && near.length > 0 && !t.agents.some((a) => a.status === "working") && <AgentRows agents={near} label="At work on this plan" />}</div>}
      {tab === "agent" ? <>
        <div><TaskOutput task={t} /></div>
      </> : <>
        <TaskBrief task={t} />
        {t.hasDoc ? <TaskText lane={lane} task={t} /> : <p className="soft">This task has no file.</p>}
        {t.notes && <Part title="Notes"><p className="pad">{t.notes}</p></Part>}
        {t.prs.length > 0 && <Part title="Pull requests"><PrList prs={t.prs} lane={lane} /></Part>}
        {after.length > 0 && <Part title="Then"><TaskList tasks={after} label="Then" /></Part>}
      </>}
  </>;
}

function AgentDetails({ lane, agent: a, view }: { lane: Lane; agent: Agent; view: View }) {
  const now = useNow();
  const task = lane.tasks.find((t) => t.id === a.taskId), parent = a.parentId ? view.agents[a.parentId] : undefined;
  const kids = Object.values(view.agents).filter((o) => o.parentId === a.id);
  const machine = view.machines.find((m) => m.name === a.machine) ?? (a.machine ? undefined : view.machines[0]), session = safeUrl(a.url);
  const facts: [string, ReactNode][] = [
    ["Account", <>{accountOf(a)}{a.account.email && a.account.email !== accountOf(a) && <><br />{a.account.email}</>}</>],
    ["Runs on", `${a.machine || machine?.name || ""}${machine && !machine.ok ? `, last heard from ${machine.heardAt ? ago(machine.heardAt, now) : "never"}` : ""}`],
    ["Session", session && <a className="lnk" href={session} target="_blank" rel="noreferrer">Open the session</a>],
    ["tmux", a.tmux && <Copy text={() => tmuxCommand(a.tmux!)} label={a.tmux} what="the command for this session" />],
    ["Branch", a.branch], ["Folder", a.cwd], ["Model", model(a.model)],
  ];
  return <>
      <h2 id="win-name" tabIndex={-1}>{a.name}</h2>
      <p className="win-state"><i className={`dot ${tone(a)}`} /><span>{toneWord(a)}</span>{a.startedAt && <span className="faint">started {ago(a.startedAt, now)}</span>}</p>
      <div><AgentOutput key={a.id} agent={a} /></div>
      {task ? <Part title="Works on"><TaskList tasks={[task]} label="Works on" /></Part> : jobOf(a, lane) && <Part title="Works on"><p className="pad">{jobOf(a, lane)}</p></Part>}
      <Part title="Where"><dl className="facts">
        {facts.map(([k, v]) => v && <div key={k}><dt>{k}</dt><dd className="mono">{v}</dd></div>)}
        <div><dt>Matched by</dt><dd>{a.linkedBy}</dd></div>
      </dl></Part>
      {parent && <Part title="Started by"><div className="agents"><AgentRow agent={parent} /></div></Part>}
      {kids.length > 0 && <Part title="Subagents" note={kids.length}><AgentRows agents={kids} label="Subagents" /></Part>}
  </>;
}

// Everything about a plan that is not on its page: documents, pull requests, approvals, stages and agents.
function WorkstreamDetails({ lane: l, view }: { lane: Lane; view: View }) {
  const doc = useRoute().q.get("doc"), others = plansIn(view.lanes.find((x) => holds(x, l.id)) ?? l).filter((p) => p.id !== l.id);
  return <>
      <h2 id="win-name" tabIndex={-1}>{l.title}</h2>{goalOfLane(l.summary) && <p className="intro">{goalOfLane(l.summary)}</p>}
      {others.length > 0 && <Part title="Other plans of this workstream"><ul className="rows">{others.map((p) => <li key={p.id}><button className="trow" data-open={`ws:${p.id}`} onClick={() => openItem(`ws:${p.id}`)}><Square look={statusOf(p).look} size={14} /><span className="clip">{p.title}</span><span className="mono">{doneOf(p)} of {p.tasks.length}</span></button></li>)}</ul></Part>}
      {l.asks.map((a) => <AskBox key={askKey(a)} ask={a} question={a.agentId ? view.agents[a.agentId]?.question : null} />)}
      {l.problems.length > 0 && <Part title="Rows that could not be read" note={l.problems.length}>
        <p className="pad">Fix {l.problems.length === 1 ? "this row" : "these rows"} in STATE.md. The other tasks are fine.</p>
        <div className="md">{l.problems.map((p) => <pre key={p} tabIndex={0}>{p}</pre>)}</div></Part>}
      {l.kind === "plan" && <Part title="Documents"><Files lane={l} wanted={doc} /></Part>}
      {l.gates.length > 0 && <Part title="Your approvals"><ul className="rows">{l.gates.map((g) => <GateRow key={g.name} gate={g} />)}</ul></Part>}
      {l.stages.length > 0 && <Part title="Stages"><ul className="rows">{l.stages.map((s) => <li className="trow" key={s.n}><span className="mono">{s.n}</span><span>{s.name}</span><span className="mono">{s.state}</span></li>)}</ul></Part>}
      {l.prs.length > 0 && <Part title="Pull requests" note={l.prs.length}><PrList prs={l.prs} lane={l} all={() => go(l.top === l.id ? `${prsUrl(l.id)}&alone=1` : prsUrl(l.id))} /></Part>}
      {l.agents.length > 0 && <Part title="Agents" note={l.agents.length}><AgentRows agents={l.agents} label="Agents" /></Part>}
      {l.log.length > 0 && <Part title="Latest notes"><ul className="rows notes">{l.log.slice(0, 5).map((n, i) => <li key={i}>{n}</li>)}</ul></Part>}
  </>;
}

export type Found = { lane: Lane; task?: TaskView; agent?: Agent };
export function findOpen(view: View, key: string | null): Found | null {
  const [kind, id] = [key?.slice(0, key.indexOf(":")), key?.slice(key.indexOf(":") + 1)];
  if (kind === "agent") {
    const agent = view.agents[id!], lane = planWith(view, agent?.workstreamId);
    return agent && lane ? { lane, agent } : null;
  }
  const lane = plansOf(view).find((l) => (kind === "ws" ? l.id === id : l.tasks.some((t) => t.id === id)));
  if (!lane) return null;
  return kind === "ws" ? { lane } : kind === "task" ? { lane, task: lane.tasks.find((t) => t.id === id) } : null;
}

export const Details = memo(({ view, found: { lane, task, agent } }: { view: View; found: Found }) =>
  task ? <TaskDetails lane={lane} task={task} view={view} /> : agent ? <AgentDetails lane={lane} agent={agent} view={view} /> : <WorkstreamDetails lane={lane} view={view} />);
