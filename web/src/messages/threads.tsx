import { memo, useState } from "react";
import type { Decision, Thread } from "../../../server/messages/types.ts";
import { useNow } from "../data/live.ts";
import { unseen } from "../data/messages.ts";
import { ago } from "../data/words.ts";
import { Go } from "../parts/link.tsx";
import { threadUrl } from "../route.ts";
import { Pager } from "../ui/pager.tsx";
import { usePages } from "../ui/pages.ts";
import { ArrowIcon, SearchIcon, Square } from "../ui/shapes.tsx";
import { groupsOf, lastLine } from "./words.ts";

const ROWS = 20, MANY = 12;

// The question stands in the place of the last words while it is open.
const Row = memo(({ t, asks, on }: { t: Thread; asks: Decision[]; on: boolean }) => {
  const now = useNow(), [ask] = asks, news = unseen(t).length;
  return (
    <li><Go className={`th${news ? " new" : ""}`} to={threadUrl(t.id, ask?.id)} aria-current={on ? "page" : undefined}>
      <span className="th-m">{ask?.holds ? <Square look="you" size={16} /> : ask ? <ArrowIcon /> : news > 0 && <i />}</span>
      <span className="th-t clip">{t.title}</span><span className="mono">{ago(t.lastAt, now).replace(" ago", "").replace("just ", "")}</span>
      <span className={`th-l${ask ? " th-q" : " clip"}`}>{ask ? ask.title : lastLine(t)}</span>
      {(news > 0 || asks.length > 1) && <span className="mono th-n">{asks.length > 1 ? `${asks.length} open` : `${news} new`}</span>}
    </Go></li>
  );
});

function Group({ name, list, asks, open, about }: { name: string; list: Thread[]; asks: Decision[]; open: string | null; about: string }) {
  const { shown, paging } = usePages(list, ROWS, (t) => t.id, { about, open: open ?? undefined });
  if (!list.length) return null;
  return <section><h2 className="cap">{name}<span>{list.length}</span></h2>
    <ul>{shown.map((t) => <Row key={t.id} t={t} asks={asks.filter((d) => d.thread === t.id)} on={t.id === open} />)}</ul><Pager {...paging} label={name} /></section>;
}

export function Threads({ threads, waiting, ahead, open }: { threads: Thread[]; waiting: Decision[]; ahead: Decision[]; open: string | null }) {
  const [typed, setTyped] = useState(""), words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (t: Thread) => { const all = `${t.title} ${t.by.name} ${t.decisions.map((d) => d.title).join(" ")} ${lastLine(t)}`.toLowerCase(); return words.every((w) => all.includes(w)); };
  const g = groupsOf(threads.filter(fits), waiting, ahead), about = words.join(" "), rest = g.waiting.length + g.ahead.length ? "Other threads" : "Threads";
  return <>
    {threads.length > MANY && <div className="th-find"><label className="field"><span className="sr">Find a thread</span><SearchIcon /><input type="search" placeholder="Find a thread" value={typed} onChange={(e) => setTyped(e.target.value)} /></label></div>}
    <nav className="scroll" aria-label="Threads">
      <Group name="Waiting for you" list={g.waiting} asks={waiting} open={open} about={about} />
      <Group name="Went ahead, change it if you like" list={g.ahead} asks={ahead} open={open} about={about} />
      <Group name={rest} list={g.rest} asks={[]} open={open} about={about} />
      {about && !(g.waiting.length + g.ahead.length + g.rest.length) && <div className="lane-note" role="status">No thread has these words. <button className="more" onClick={() => setTyped("")}>Clear</button></div>}
    </nav>
  </>;
}
