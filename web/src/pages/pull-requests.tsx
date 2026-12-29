import { memo, useMemo, useState } from "react";
import { safeUrl } from "../data/links.ts";
import { useNow } from "../data/live.ts";
import type { Lane } from "../data/model.ts";
import { PR_GROUPS, prFits, prViews, type PrGroup, type PrView } from "../data/prs.ts";
import { ago, plural } from "../data/words.ts";
import { PR_LOOK, prTrouble } from "../parts/task.tsx";
import { openItem, setQuery } from "../route.ts";
import { Message } from "../ui/message.tsx";
import { Pager } from "../ui/pager.tsx";
import { usePages } from "../ui/pages.ts";
import { SearchIcon, Square } from "../ui/shapes.tsx";

const ROWS = 15, MANY = 12;

const Row = memo(({ v: { pr: p, group, tasks }, repo }: { v: PrView; repo: boolean }) => {
  const now = useNow(), url = safeUrl(p.url), title = p.title || `Pull request ${p.number}`, when = p.mergedAt ?? p.updatedAt, [task] = tasks;
  return (
    <li className="pr">
      <Square look={group === "you" ? "you" : PR_LOOK[p.state]} size={16} />
      {url ? <a className="pr-t clip" href={url} target="_blank" rel="noreferrer" title={title}>{title}</a> : <span className="pr-t clip" title={title}>{title}</span>}
      <span className="pr-s">{prTrouble(p).map((w) => <span key={w} className={/fail|asked/.test(w) ? "bad" : ""}>{w}</span>)}</span>
      <span className="mono pr-k">{task && <button data-open={`task:${task.id}`} title={task.title} aria-label={`Open task ${task.nn}, ${task.title}`} onClick={() => openItem(`task:${task.id}`)}>Task {task.nn}</button>}</span>
      <span className="mono pr-n">{repo && p.repo.split("/")[1]}#{p.number}</span>
      <span className="mono pr-w">{when && ago(when, now).replace(" ago", "")}</span>
    </li>
  );
});

// `about` is the filter: with another one, the group starts at its first page.
function Group({ label, list, repo, about }: { label: string; list: PrView[]; repo: boolean; about: string }) {
  const { shown, paging } = usePages(list, ROWS, (v) => v.pr.key, { about });
  return <section><h3 className="cap">{label}<span>{list.length}</span></h3><ul>{shown.map((v) => <Row key={v.pr.key} v={v} repo={repo} />)}</ul><Pager {...paging} label={label} /></section>;
}

// All pull requests of a workstream. What needs the person or a fix is on top, and a long group has pages.
export function PullRequests({ lane, group }: { lane: Lane; group: string | null }) {
  const [typed, setTyped] = useState(""), views = useMemo(() => prViews(lane), [lane]);
  const text = typed.trim(), groups = Map.groupBy(views, (v) => v.group), one = PR_GROUPS.find(([g]) => g === group && groups.has(g))?.[0] ?? null;
  const shown = views.filter((v) => (!one || v.group === one) && prFits(v, text)), repo = new Set(lane.prs.map((p) => p.repo)).size > 1;
  const pick = (g: PrGroup | null, label: string, n: number) => <button key={label} className="tab" aria-pressed={one === g} onClick={() => setQuery({ prs: g }, "replace")}>{label} <span className="mono">{n}</span></button>;
  const parts = PR_GROUPS.flatMap(([g, label]) => {
    const mine = shown.filter((v) => v.group === g);
    return mine.length ? [<Group key={g} label={label} list={mine} repo={repo} about={text} />] : [];
  });
  return <>
    <div className="pr-bar">
      <div className="pr-tabs" role="group" aria-label="Show">{pick(null, "All", views.length)}{PR_GROUPS.flatMap(([g, label]) => (groups.has(g) ? [pick(g, label, groups.get(g)!.length)] : []))}</div>
      {views.length > MANY && <label className="field"><span className="sr">Find a pull request</span><SearchIcon /><input type="search" placeholder="Find" value={typed} onChange={(e) => setTyped(e.target.value)} /></label>}
    </div>
    <div className="scroll prs">
      {parts.length ? parts : <Message title="Nothing found"><p>No pull request has these words.</p><button className="btn" onClick={() => setTyped("")}>Clear</button></Message>}
      <p className="sr" role="status">{text && plural(shown.length, "pull request")}</p>
    </div>
  </>;
}
