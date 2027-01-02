import { memo } from "react";
import { useNow } from "../data/live.ts";
import { isFinished, isRunning, type TaskView } from "../data/model.ts";
import { bare, plural, subline, wordOf } from "../data/words.ts";
import { outWord } from "../../../server/work.ts";
import { PlanMark } from "./plan-mark.tsx";
import type { Beyond } from "./plan-pages.ts";
import { numbersOf, type Fold } from "./plan-steps.ts";

const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const plain = (s: string) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*`]/g, "").trim();

// Who has the task, and one short line on it. The name is left out when it only repeats the title or is cut off.
export function lineOf(t: TaskView, now: number): { who: string; line: string } {
  const a = t.agents.find((x) => x.status === "working") ?? t.agents[0], more = t.agents.length - 1;
  const name = a?.short || a?.name || "", same = !name || name.endsWith("…") || t.title.toLowerCase().startsWith(name.toLowerCase());
  const over = isFinished(t) && !isRunning(t), who = same || over ? "" : more > 0 ? `${name} and ${more} more` : name;
  if (t.asks[0]) return { who, line: plain(bare(t.asks[0].text)) };
  if (over) return { who: "", line: plain(t.proof || (outWord(t.stateText) ? t.stateText : "")) };
  if (t.look === "waiting" && t.blockedBy.length) return { who, line: `Starts after ${list(t.blockedBy)}` };
  if (isRunning(t) && a?.status === "working" && a.story.now) return { who, line: plain(a.story.now) };
  return { who, line: plain(subline(t, now)) };
}

type Side = { before: TaskView[]; after: TaskView[] };
const SOME = 5; // numbers shown on each side. The rest is one press away.
// The tasks on other pages that a card is linked to. Each number opens its task, which turns to its page.
function Ends({ ends, onOpen, onMore }: { ends: Side; onOpen: (id: string) => void; onMore: () => void }) {
  const side = (word: string, all: TaskView[]) => all.length > 0 && (
    <span role="group" aria-label={`${word}, on another page`}><span>{word}</span>
      {all.slice(0, all.length > SOME + 1 ? SOME : undefined).map((t) => <button key={t.id} className={isFinished(t) ? "" : "open"} data-open={`task:${t.id}`} title={`${t.title}\n${wordOf(t)}, on another page`} aria-label={`Task ${t.nn}, ${t.title}. ${wordOf(t)}`} onClick={() => onOpen(t.id)}>{t.nn}</button>)}
      {all.length > SOME + 1 && <button title="Show all of them" aria-label={`${all.length - SOME} more`} onClick={onMore}>+{all.length - SOME}</button>}</span>
  );
  return <div className="pg-ends">{side("After", ends.before)}{side("Then", ends.after)}</div>;
}
// What the tasks of a closed fold are linked to on other pages, each one once.
function endsOf(fold: Fold, beyond: Beyond): Side | undefined {
  const all = fold.tasks.flatMap((t) => beyond.get(t.key) ?? []), once = (side: keyof Side) => [...new Set(all.flatMap((e) => e[side]))];
  return !fold.open && all.length ? { before: once("before"), after: once("after") } : undefined;
}

type CardProps = { task: TaskView; open: boolean; ends?: Side; onOpen: (id: string) => void };
export const TaskCard = memo(({ task: t, open, ends, onOpen }: CardProps) => {
  const { who, line } = lineOf(t, useNow()), words = who && line ? `${who}: ${line}` : who || line;
  const after = t.deps.map((d) => d.nn);
  const card = (
    <button className={`pg-card c-${isFinished(t) ? "done" : t.look}${open ? " on" : ""}`} data-key={t.key} data-nn={t.nn} data-open={`task:${t.id}`} title={words ? `${t.title}\n${words}` : t.title}
      aria-label={[`Task ${t.nn}, ${t.title}`, wordOf(t), words, after.length ? `After ${list(after)}` : ""].filter(Boolean).map((s) => s.replace(/\.$/, "")).join(". ")}
      aria-current={open || undefined} onClick={() => onOpen(t.id)}>
      <span className="pg-top"><PlanMark look={t.look} live={isRunning(t)} /><span className="mono">{t.nn}</span></span>
      <b>{t.title}</b>
      <small>{words}</small>
    </button>
  );
  return ends ? <div className="pg-cell" data-key={t.key}>{card}<Ends ends={ends} onOpen={onOpen} onMore={() => onOpen(t.id)} /></div> : card;
});

export const FoldCard = memo(({ fold, holds, beyond, onOpen, onToggle }: { fold: Fold; holds: boolean; beyond?: Beyond; onOpen: (id: string) => void; onToggle: (fold: Fold) => void }) => {
  const ends = beyond && endsOf(fold, beyond), n = plural(fold.tasks.length, "task"), numbers = numbersOf(fold.tasks);
  const card = (
    <button className={`pg-card pg-fold c-done${fold.open ? " unfolded" : ""}${holds ? " on" : ""}`} data-key={fold.key} aria-expanded={fold.open}
      aria-label={`${n} done: ${numbers}`} title={fold.tasks.map((t) => `${t.nn} ${t.title}`).join("\n")} onClick={() => onToggle(fold)}>
      <span className="pg-top"><PlanMark look="done" /><span className="mono">{numbers}</span></span>
      <b>{n} done</b>
      <small>{fold.open ? "Fold them again" : "Show them"}</small>
    </button>
  );
  return ends ? <div className="pg-cell" data-key={fold.key}>{card}<Ends ends={ends} onOpen={onOpen} onMore={() => onToggle(fold)} /></div> : card;
});
