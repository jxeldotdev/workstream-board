import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import type { Brief, Decision, Option } from "../../../server/messages/types.ts";
import { safeUrl } from "../data/links.ts";
import { useNow } from "../data/live.ts";
import { useMessages } from "../data/messages.ts";
import { addDraft, answeredHere, answerOf, discard, retry, setDraft, submit, useDraft, useOutbox } from "../data/outbox.ts";
import { clock, day, duration } from "../data/words.ts";
import { Go } from "../parts/link.tsx";
import { threadUrl } from "../route.ts";
import { Text, type PlanTarget } from "../ui/markdown.tsx";
import { ArrowIcon, CloseIcon, DownIcon, RightIcon, Square, WarnIcon } from "../ui/shapes.tsx";
import { called, inOrder, isFinal, letter, nameOf, optionOf, others, viaWords, yesTo } from "./words.ts";
import { Grow } from "./writing.tsx";

export type OnOpen = (to: PlanTarget) => boolean;
type Ask = { key: string | null; go: () => void; stop: () => void };

const verbOf = (d: Decision, key: string) => (key === d.brief.recommend.key && d.state === "open" && !d.holds ? "Keep" : d.brief.waits === null ? "Change to" : "Choose");

// The answer to an open decision, for its card and for the bar below the messages.
function useAnswer(d: Decision) {
  const note = useDraft(d.id).trim(), u = answerOf(useOutbox(), d);
  return {
    note, busy: u?.state === "sending" || u?.state === "sent", held: u?.state === "failed", going: u?.draft.type === "answer" ? u.draft.key : undefined,
    send: (key: string | null) => { submit({ type: "answer", thread: d.thread, decision: d.id, key, text: note }); setDraft(d.id, ""); },
  };
}

const Facts = ({ option: o, onOpen, only }: { option: Option; onOpen: OnOpen; only?: "Risk" }) => (
  <dl className="opt-facts">{([["How", o.what], ["Result", o.result], ["Risk", o.risk]] as const).filter(([name]) => !only || name === only).map(([name, text]) => <div key={name}><dt>{name}</dt><dd><Text onOpen={onOpen}>{text}</Text></dd></div>)}</dl>
);

// Asked in the place of the button. The words come first and take the focus, so a double press cannot confirm.
function Confirm({ says, yes, go, stop, children }: { says: string; yes: string; go: () => void; stop: () => void; children?: ReactNode }) {
  const text = useRef<HTMLDivElement>(null);
  useEffect(() => { text.current?.focus({ preventScroll: true }); text.current?.parentElement?.scrollIntoView({ block: "nearest" }); }, []);
  return (
    <div className="sure" role="group" aria-label="Are you sure?" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); stop(); } }}>
      <div className="sure-t" ref={text} tabIndex={-1}><p><WarnIcon /><span>{says}</span></p>{children}</div>
      <div className="acts"><button className="btn ink" onClick={go}>{yes}</button><button className="btn" onClick={stop}>Not yet</button></div>
    </div>
  );
}

// One option with its button. In a closed decision it shows whether it was the one.
function Choice({ d, option: o, onOpen, picked, act, busy, sending, sure, noted }: { d: Decision; option: Option; onOpen: OnOpen; picked: string | null; act?: () => void; busy?: boolean; sending?: boolean; sure?: Ask | null; noted?: boolean }) {
  const { recommend } = d.brief, best = o.key === recommend.key, verb = verbOf(d, o.key);
  return (
    <li className={`opt${best ? " best" : ""}`} tabIndex={-1}>
      <div className="opt-h"><span className="opt-k" aria-hidden="true">{letter(o.key)}</span>
        <h4><span className="sr">{letter(o.key)}, </span>{o.label}</h4>
        {best && <span className="opt-tag">Recommended</span>}{picked === o.key && <span className="opt-tag">Your answer</span>}
      </div>
      {best && d.state !== "open" && <div className="opt-why"><Text onOpen={onOpen}>{recommend.why}</Text></div>}
      <Facts option={o} onOpen={onOpen} />
      {act && (sure ? <Confirm says={`This cannot be undone: ${o.label}.`} yes={yesTo(o)} go={sure.go} stop={sure.stop} />
        : <div className="acts"><button className={`btn${best ? " ink" : ""}`} data-pick={o.key} aria-disabled={busy} aria-label={`${verb} ${letter(o.key)}, ${o.label}${noted ? ", with your note" : ""}`} onClick={busy ? undefined : act}>{verb} {letter(o.key)}{noted && " with your note"}</button>{sending && <span role="status">Sending your answer</span>}</div>)}
    </li>
  );
}

// Text that stops after some lines, with a button for the rest. The style sets how many.
function Long({ name, children, onOpen }: { name: string; children: string; onOpen: OnOpen }) {
  const box = useRef<HTMLDivElement>(null), [whole, setWhole] = useState(false), [more, setMore] = useState(false);
  useEffect(() => {
    const el = box.current!, size = new ResizeObserver(() => setMore(el.scrollHeight > el.clientHeight + 4));
    size.observe(el);
    return () => size.disconnect();
  }, [whole]);
  return <div>
    <div className={`fold-t${whole ? "" : " cut"}${more ? " more-below" : ""}`} ref={box} tabIndex={-1}><Text onOpen={onOpen}>{children}</Text></div>
    {more && !whole && <button className="more" aria-label={`Read the rest: ${name}`} onClick={() => { setWhole(true); box.current?.focus({ preventScroll: true }); }}>Read the rest <DownIcon /></button>}
  </div>;
}

// What somebody needs who knows nothing about the work: the situation and the impact, then the rest in small rows.
function Story({ brief: b, open, onOpen }: { brief: Brief; open: boolean; onOpen: OnOpen }) {
  const rows: [string, string | null][] = [["Why it waits", b.waits], [open ? "Until you answer" : "Until the answer", b.meanwhile], ["How to go back", b.undo]];
  const links = b.links.flatMap((l) => { const url = safeUrl(l.url); return url ? [{ ...l, url }] : []; });
  return (
    <div className="tale">
      {([["What this is about", b.situation], ["What it changes", b.impact]] as const).map(([name, text]) => <section key={name}><h4>{name}</h4>{open && text === b.situation ? <div className="fold-t"><Text onOpen={onOpen}>{text}</Text></div> : <Long name={name} onOpen={onOpen}>{text}</Long>}</section>)}
      <dl className="tale-rows">
        {rows.map(([name, text]) => text && <div key={name}><dt>{name}</dt><dd><Long name={name} onOpen={onOpen}>{text}</Long></dd></div>)}
        {links.length > 0 && <div><dt>Links</dt><dd>{links.map((l, i) => <a key={i} className="lnk" href={l.url} target="_blank" rel="noreferrer">{l.text}</a>)}</dd></div>}
      </dl>
    </div>
  );
}

// An answer that was not sent, or came too late.
function Outcome({ d }: { d: Decision }) {
  const u = answerOf(useOutbox(), d), box = useRef<HTMLDivElement>(null), was = useRef(u?.state);
  // The button can be far below this, so an error that just came moves into sight.
  useEffect(() => { if (was.current === "sending" && u && u.state !== "sent") box.current?.scrollIntoView({ block: "nearest" }); was.current = u?.state; }, [u?.state]);
  if (!u || u.draft.type !== "answer" || u.state === "sent" || u.state === "sending") return null;
  const { key, text } = u.draft, what = key ? called(d.brief, key) : "your own words";
  const late = d.state !== "open";
  return (
    <div className="card-news bad" role="alert" ref={box}>
      <p><WarnIcon /><span><b>{late ? "Your answer came too late and was not used" : "Your answer was not sent"}: {what}.</b> {late ? "The answer above counts." : `${u.why} It is kept here.`}</span></p>
      {text && key && <p className="card-note">{text}</p>}
      <div className="acts">{!late && <button className="btn ink" onClick={() => retry(u)}>Try again</button>}
        {late && text && <button className="btn" onClick={() => { toMessage(d, text); discard(u.id); }}>Write your note as a message</button>}
        <button className="btn" onClick={() => { if (!late && text) setDraft(d.id, text); discard(u.id); }}>{late ? "Close" : "Do not send it"}</button></div>
    </div>
  );
}
function toMessage(d: Decision, text: string): void {
  addDraft(d.thread, text);
  setDraft(d.id, "");
}

function Open({ d, onOpen }: { d: Decision; onOpen: OnOpen }) {
  const b = d.brief, final = isFinal(b), note = useDraft(d.id), { busy, held, going, send: answer } = useAnswer(d);
  const [asked, setAsked] = useState<string | null | undefined>(undefined), box = useRef<HTMLDivElement>(null), [first, ...rest] = inOrder(b);
  const send = (key: string | null) => {
    setAsked(undefined);
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-pick="${key}"]`)?.focus({ preventScroll: true }));
    answer(key);
  };
  const pick = (key: string | null) => (final ? setAsked(key) : send(key));
  const stop = () => {
    const back = asked ? `[data-pick="${asked}"]` : ".note .btn";
    setAsked(undefined);
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(back)?.focus());
  };
  const toBest = () => {
    const el = box.current?.querySelector<HTMLElement>(".opt.best");
    el?.scrollIntoView({ block: "start" });
    el?.focus({ preventScroll: true });
  };
  const choice = (o: Option) => <Choice key={o.key} d={d} option={o} onOpen={onOpen} picked={null} busy={busy} sending={busy && going === o.key} noted={!!note.trim()} act={held ? undefined : () => pick(o.key)} sure={asked === o.key ? { key: o.key, go: () => send(o.key), stop } : null} />;
  return (
    <div ref={box}>
      <div className="card-jump"><button className="card-best" onClick={toBest}><span>Recommended: <b>{called(b, b.recommend.key)}</b></span><DownIcon /></button><div className="card-why"><Long name="Why" onOpen={onOpen}>{b.recommend.why}</Long></div>{final && <span className="card-final"><WarnIcon />Cannot be undone</span>}</div>
      <Outcome d={d} />
      <Story brief={b} open onOpen={onOpen} />
      <ul className="opts">{first && choice(first)}</ul>
      <h4 className="cap opts-h">{d.holds ? others(b) : "Change it if you like"}</h4>
      <ul className="opts">{rest.map(choice)}</ul>
      {busy && going === null && <p className="card-news" role="status">Sending your answer</p>}
      {!held && <div className="note">
        <label htmlFor={`note-${d.id}`}>Your own words</label>
        <p id={`help-${d.id}`}>They go along with the option that you choose, or alone as your answer.</p>
        <Grow id={`note-${d.id}`} aria-describedby={`help-${d.id}`} value={note} readOnly={busy} onChange={(e) => setDraft(d.id, e.target.value)} placeholder="Add a note or another answer" />
        {note.trim() && (asked === null ? <Confirm says="This cannot be undone. Your words are the whole answer." yes="Yes, send it" go={() => send(null)} stop={stop} />
          : <div className="acts"><button className="btn" aria-disabled={busy} onClick={busy ? undefined : () => pick(null)}>Send only my words</button></div>)}
      </div>}
    </div>
  );
}

// The way to decide while the buttons of the card are out of sight. An answer to a question that waits asks once more here.
export function Decide({ d, moved, onOpen }: { d: Decision; moved: () => void; onOpen: OnOpen }) {
  const b = d.brief, best = optionOf(b, b.recommend.key), { note, busy, held, send } = useAnswer(d), [asked, setAsked] = useState(false), box = useRef<HTMLDivElement>(null);
  if (!best || held) return null;
  const go = () => { setAsked(false); send(best.key); };
  const stop = () => { setAsked(false); requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(".ink")?.focus()); };
  const toRest = () => {
    moved();
    const card = document.getElementById(`q-${d.id}`)?.closest(".card");
    card?.querySelector(".opts-h")?.scrollIntoView({ block: "start" });
    card?.querySelector<HTMLElement>(".opt:not(.best)")?.focus({ preventScroll: true });
  };
  return (
    <div className="decide" role="group" aria-label={`Answer: ${d.title}`} ref={box}>
      {asked ? <Confirm says={`${isFinal(b) ? "This cannot be undone" : "This is your answer"}: ${best.label}${note ? ", with your note" : ""}.`} yes={yesTo(best)} go={go} stop={stop}>{isFinal(b) && <Facts option={best} only="Risk" onOpen={onOpen} />}</Confirm>
        : <><span className="clip">{d.title}</span><button className="btn" onClick={toRest}>{others(b)}</button>
          <button className="btn ink" aria-disabled={busy} onClick={busy ? undefined : d.holds ? () => setAsked(true) : go}><span className="clip">{verbOf(d, best.key)} {called(b, best.key)}{note && ", with your note"}</span></button></>}
    </div>
  );
}

// After an answer: the next question that work waits for.
function Next({ d }: { d: Decision }) {
  const { waiting } = useMessages(), next = waiting.find((w) => w.id !== d.id);
  if (!next) return <p className="card-next">Nothing else waits for you.</p>;
  return <p className="card-next"><Go className="lnk" to={threadUrl(next.thread, next.id)}>Next: {next.title}</Go></p>;
}

function Closed({ d, onOpen, watched }: { d: Decision; onOpen: OnOpen; watched: boolean }) {
  const c = d.closing!, chosen = c.type === "answer" ? optionOf(d.brief, c.key) : undefined, mine = answeredHere(d.id), tried = answerOf(useOutbox(), d), left = useDraft(d.id);
  return <>
    {watched && !mine && !tried && <p className="card-news" role="status">{c.type === "answer" ? "This was just answered in another place." : "This question was just taken back."}</p>}
    <div className="done">
      {chosen && <p className="done-pick"><span className="opt-k" aria-hidden="true">{letter(chosen.key)}</span><b>{chosen.label}</b></p>}
      {c.type === "answer" ? c.text && <p className="card-note">{c.text}</p> : <p className="card-note">{c.why}</p>}
      <p className="mono">{day(c.at)}, {clock(c.at)}{c.type === "answer" ? `, ${viaWords(c.via)}` : `, by ${nameOf(c.by)}`}</p>
    </div>
    <Outcome d={d} />
    {left && <div className="card-news"><p>Your note was not sent: “{left}”</p><div className="acts"><button className="btn" onClick={() => toMessage(d, left)}>Write it as a message</button><button className="btn" onClick={() => setDraft(d.id, "")}>Delete it</button></div></div>}
    {mine && <Next d={d} />}
    <details className="whole"><summary><span className="tw"><RightIcon /></span>Show the whole question</summary>
      <Story brief={d.brief} open={false} onOpen={onOpen} />
      <ul className="opts">{inOrder(d.brief).map((o) => <Choice key={o.key} d={d} option={o} onOpen={onOpen} picked={c.type === "answer" ? c.key : null} />)}</ul>
    </details>
  </>;
}

function Bar({ d }: { d: Decision }) {
  const now = useNow(), age = duration(now - Date.parse(d.at)), is = (look: string, mark: ReactNode, words: string, end = "") => <div className={`card-bar ${look}`}>{mark}<span className="card-state">{words}</span>{end && <span className="mono">{end}</span>}</div>;
  if (d.holds) return is("you", <i />, "Waiting for you", age);
  if (d.state === "open") return is("ahead", <ArrowIcon />, `Going ahead with ${letter(d.brief.recommend.key)}`, age);
  return d.state === "answered" ? is("", <Square look="done" size={16} />, d.closing?.type === "answer" && d.closing.key ? `You chose ${letter(d.closing.key)}` : "You answered") : is("", <CloseIcon />, "Taken back");
}

// The whole of a decision: what is asked and recommended on top, then the story, then the options.
export const DecisionCard = memo(({ d, onOpen }: { d: Decision; onOpen: OnOpen }) => {
  const [was] = useState(d.state), head = useRef<HTMLHeadingElement>(null), last = useRef(d.state);
  // The buttons are gone after an answer, so the focus goes to the question.
  useEffect(() => {
    if (last.current === "open" && d.state !== "open" && answeredHere(d.id)) {
      head.current?.focus({ preventScroll: true });
      head.current?.closest(".card")?.scrollIntoView({ block: "nearest" });
    }
    last.current = d.state;
  }, [d.state, d.id]);
  return (
    <article className={`card${d.holds ? " you" : ""}${d.state === "open" ? "" : " shut"}`} aria-labelledby={`q-${d.id}`}>
      <Bar d={d} />
      <div className="card-q"><h3 id={`q-${d.id}`} ref={head} tabIndex={-1}>{d.brief.question}</h3></div>
      {d.state === "open" ? <Open d={d} onOpen={onOpen} /> : <Closed d={d} onOpen={onOpen} watched={was === "open"} />}
    </article>
  );
});
