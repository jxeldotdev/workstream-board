import { memo, useMemo, useState, type ReactNode } from "react";
import type { Agent, Machine, OutputEntry, Shot } from "../../../server/types.ts";
import { safeUrl } from "../data/links.ts";
import { useNow } from "../data/live.ts";
import { ago, clock } from "../data/words.ts";
import { Copy } from "../ui/copy.tsx";
import { Text, type PlanTarget } from "../ui/markdown.tsx";
import { RightIcon } from "../ui/shapes.tsx";
import { ShotCard } from "../ui/shots.tsx";
import { wholeEntry, type Problem } from "./command-load.ts";
import { lineOf, shorten } from "./command-log.ts";

export type OnOpen = (to: PlanTarget) => boolean;

function Block({ name, text }: { name: string; text: string }) {
  const [all, setAll] = useState(false), part = useMemo(() => shorten(text), [text]);
  return (
    <div className="out-io">
      <div className="out-io-h"><span className="cap">{name}</span><Copy text={() => text} what={`the ${name.toLowerCase()}`} /></div>
      <pre tabIndex={0} aria-label={name}>{all ? text : part.text}</pre>
      {part.more && <button className="out-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : `Show all ${part.lines} lines`}</button>}
    </div>
  );
}

// The inside is drawn only while it is open, so a long list stays light.
function Fold({ line, mark, children }: { line: ReactNode; mark?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details className="out-fold" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}><summary><span className="tw"><RightIcon /></span>{line}{mark}</summary>{open && <div>{children}</div>}</details>;
}
const Failed = () => <span className="out-fail">Failed</span>;

type EntryProps = { agentId: string; entry: OutputEntry; shot: Shot | undefined; onOpen: OnOpen; works: boolean };
export const Entry = memo(({ agentId, entry, shot, onOpen, works }: EntryProps) => {
  const [whole, setWhole] = useState<OutputEntry | null>(null), [state, setState] = useState("");
  const e = whole ?? entry;
  const loadWhole = () => {
    setState("Loading the rest.");
    wholeEntry(agentId, entry.id).then((w) => { setWhole(w); setState(""); }, (p: Problem) => setState(p.text || "The rest did not load."));
  };
  const cut = e.cut && <p className="out-cut">{whole ? "Cut here. The rest is only in the transcript, because it is very long." : <>{state || "Cut here, because it is long."} <button className="out-more" onClick={loadWhole}>Load the rest</button></>}</p>;
  const text = <Text onOpen={onOpen}>{e.text ?? ""}</Text>;
  let body: ReactNode;
  if (e.kind === "tool") {
    const { verb, rest, code } = lineOf(e);
    body = (
      <Fold line={<span className="clip">{verb && <b>{verb}</b>} {code ? <code>{rest}</code> : rest}</span>} mark={e.ok === false && <Failed />}>
        {e.input && <Block name="Input" text={e.input} />}
        {e.output ? <Block name="Output" text={e.output} /> : <p className="out-cut">{e.ok !== null ? "It gave no output." : works ? "No output yet." : "Its output was not recorded."}</p>}
        {cut}
      </Fold>
    );
  } else if (e.kind === "prompt" && e.title !== "Interrupted") {
    body = <Fold line={<span className="clip"><b>{e.title}</b> {e.text?.slice(0, 300)}</span>}>{text}{cut}</Fold>;
  } else {
    body = <>{e.ok === false && <Failed />}{text}{cut}</>;
  }
  return <li className={`out-en ${e.kind}`} data-e={e.id}><time dateTime={e.at || undefined}>{e.at && clock(e.at)}</time><div className="out-what">{body}{shot && <ShotCard shot={shot} />}</div></li>;
});

export const Note = ({ children }: { children: ReactNode }) => <li className="out-note"><span>{children}</span></li>;
export const Message = ({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) => <div className="out-msg" role="status"><h3>{title}</h3>{children && <p>{children}</p>}{action}</div>;
export const Again = ({ onClick, label = "Try again" }: { onClick: () => void; label?: string }) => <button className="out-btn" onClick={onClick}>{label}</button>;
export const Skeleton = () => (
  <div className="out-scroll"><span className="sr" role="status">Reading the output.</span>
    <ol className="out-list" aria-hidden="true">{Array.from({ length: 11 }, (_, i) => <li className="out-en" key={i}><span className="sk out-sk-t" /><span className={`sk out-sk w${i % 4}`} /></li>)}</ol></div>
);

// Why there is nothing to read. A button shows only where it can help.
export function Trouble({ problem: { status, code, text }, agent, machine, again }: { problem: Problem; agent: Agent; machine: Machine | undefined; again: () => void }) {
  const now = useNow(), session = safeUrl(agent.url), name = agent.machine;
  if (code === "deleted") return <Message title="The transcript is gone">{text}</Message>;
  if (code === "ended") return <Message title="This cloud session has ended" action={session && <a className="out-btn" href={session} target="_blank" rel="noreferrer">Open the session</a>}>{text}</Message>;
  if (status === 0) return <Message title="The board does not answer" action={<Again onClick={again} />}>This output did not load. The agent itself is not affected.</Message>;
  if (code === "away" || (machine && !machine.ok && status !== 403)) {
    return <Message title={`This output is on ${name}`} action={<Again onClick={again} label="Try now" />}>{text || `${name} is asleep or offline.`}{machine?.heardAt && ` It was last heard from ${ago(machine.heardAt, now)}.`} The output loads when {name} is back.</Message>;
  }
  if (status === 403) return <Message title="This output cannot be opened here">{text}</Message>;
  return <Message title="This output could not be read" action={<Again onClick={again} />}>{text || "The board gave no reason."}</Message>;
}
