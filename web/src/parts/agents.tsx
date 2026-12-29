import { memo, useState } from "react";
import type { Agent } from "../../../server/types.ts";
import { useNow } from "../data/live.ts";
import { agentTree, type Lane } from "../data/model.ts";
import { doing, jobOf, model, tone, toneWord } from "../data/words.ts";
import { openItem } from "../route.ts";
import { Message } from "../ui/message.tsx";
import { Pager } from "../ui/pager.tsx";
import { usePages } from "../ui/pages.ts";
import { Place } from "./who.tsx";

// The line fades in when it changes, but not when the page opens.
function Doing({ agent, className }: { agent: Agent; className: string }) {
  const text = doing(agent, useNow());
  const [first] = useState(text);
  return <span key={text} className={`${className}${text === first ? "" : " fresh"}`}>{text}</span>;
}
const open = (a: Agent) => () => openItem(`agent:${a.id}`);
const status = (a: Agent) => <span className="sr">, {toneWord(a)}: </span>;

export const AgentRow = memo(({ agent, child = false }: { agent: Agent; child?: boolean }) => (
  <button className={`arow ${tone(agent)}${child ? " kid" : ""}`} data-open={`agent:${agent.id}`} onClick={open(agent)}>
    <i className={`dot ${tone(agent)}`} /><span className="cell"><span className="who">{agent.name}</span> <Place agent={agent} />{status(agent)}<Doing agent={agent} className="do clip block" /></span><span className="mono">{model(agent.model)}</span>
  </button>
));

type Leaf = { agent: Agent; child: boolean };
// Families with somebody at work, on the first page. `busy` are the agents at work when the list opened, so no row moves later.
export function busyFirst(agents: Agent[], busy: Set<string>): Agent[] {
  const byId = new Map(agents.map((a) => [a.id, a])), first = new Set<string>();
  for (const id of busy) for (let a = byId.get(id); a && !first.has(a.id); a = byId.get(a.parentId ?? "")) first.add(a.id);
  return [...agents.filter((a) => first.has(a.id)), ...agents.filter((a) => !first.has(a.id))];
}
// A page that starts in the middle of a family repeats the agent that started it.
export function withParent(shown: Leaf[], all: Leaf[]): Leaf[] {
  const [top] = shown, parent = top?.child && all.find((x) => x.agent.id === top.agent.parentId);
  return parent ? [{ ...parent, child: false }, ...shown] : shown;
}
const ROWS = 20;
export function AgentRows({ agents, label }: { agents: Agent[]; label: string }) {
  const [busy] = useState(() => new Set(agents.filter((a) => a.status === "working").map((a) => a.id))), all = agentTree(busyFirst(agents, busy)), { shown, paging } = usePages(all, ROWS, (x) => x.agent.id);
  return <div className="agents">{withParent(shown, all).map(({ agent, child }) => <AgentRow key={agent.id} agent={agent} child={child} />)}<Pager {...paging} label={label} /></div>;
}

const Line = memo(({ agent: a, lane }: { agent: Agent; lane: Lane | undefined }) => {
  const job = lane ? jobOf(a, lane) : "", on = [lane?.title, job !== a.name && job !== "No plan" && job].filter(Boolean).join(" / ");
  // While it works, its state is clear from the dot. Else `do` says for how long it did nothing.
  const said = a.status !== "working" && a.story.now;
  return (
    <li><button className={`aline ${tone(a)}`} data-open={`agent:${a.id}`} onClick={open(a)}>
      <i className={`dot ${tone(a)}`} /><span className="aline-t"><span className="who">{a.name}</span>{status(a)}{on && <span className="on clip">{on}</span>}</span>
      <Place agent={a} /><span className="aline-d"><Doing agent={a} className="do" />{said && <span className="said">{said}</span>}</span>
    </button></li>
  );
});

function Lines({ name, agents, lanes }: { name: string; agents: Agent[]; lanes: Lane[] }) {
  const { shown, paging } = usePages(agents, ROWS, (a) => a.id);
  if (!agents.length) return null;
  return <section><h3 className="cap">{name}<span>{agents.length}</span></h3><ul>{shown.map((a) => <Line key={a.id} agent={a} lane={lanes.find((l) => l.id === a.workstreamId)} />)}</ul><Pager {...paging} label={name} /></section>;
}
const newest = (list: Agent[]) => list.sort((a, b) => (b.lastAt ?? "").localeCompare(a.lastAt ?? ""));
// At work first, then who stopped for now, then who finished.
export function AgentList({ agents, lanes = [] }: { agents: Agent[]; lanes?: Lane[] }) {
  const rest = agents.filter((a) => a.status !== "working" && a.status !== "done");
  if (!agents.length) return <Message title="No agents yet"><p>An agent shows here when it starts, on any of your machines.</p></Message>;
  return (
    <div className="alist">
      <Lines name="At work" agents={newest(agents.filter((a) => a.status === "working"))} lanes={lanes} />
      <Lines name="Not at work" agents={newest(rest)} lanes={lanes} />
      <Lines name="Finished" agents={newest(agents.filter((a) => a.status === "done"))} lanes={lanes} />
    </div>
  );
}
