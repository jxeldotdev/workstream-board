import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Held, SyncStatus } from "../../../server/sync/types.ts";
import { useNow } from "../data/live.ts";
import { plansIn } from "../data/linked-plans.ts";
import type { View } from "../data/model.ts";
import { confirmOf, failedFor, fileOf, hereOf, isRefused, keepOf, releaseOf, RESTART, RESUME, rowsOf, titleOf, useMood, visible, type GoneRow, type GroupName, type Row } from "../data/sync.ts";
import { ago, plural } from "../data/words.ts";
import { Go } from "../parts/link.tsx";
import { find, goPage, workstreamUrl } from "../route.ts";
import { LaneHead } from "../shell/split.tsx";
import { Copy, Said } from "../ui/copy.tsx";
import { Message } from "../ui/message.tsx";
import { Pager } from "../ui/pager.tsx";
import { cut, pagesIn, useHeldPage } from "../ui/pages.ts";
import { CopyIcon } from "../ui/shapes.tsx";
import "./sync.css";

const SIZE = 10;
const FEW = 10; // documents of one plan, before "Show more"

function Command({ text }: { text: string }) {
  const [said, say] = useState("");
  const copy = async () => {
    say(await Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => "Copied", () => "Not copied"));
    setTimeout(() => say(""), 1500);
  };
  return <button className="cmd" onClick={copy} title="Copy the command"><span className="line"><Said said={said}>{text}</Said></span><CopyIcon /></button>;
}

// `here` is the name of the computer of the board.
const GROUPS: Record<GroupName, { name: string | ((here: string) => string); todo: (here: string) => string }> = {
  deletion: { name: (here) => `Deletions on ${here} to confirm`, todo: (here) => `These documents are gone from ${here}. The other computers keep them until you decide. Run one of the two commands in a terminal on ${here}. It shows the list first, and changes nothing yet. What you delete stays in the trash for 30 days.` },
  "deletion there": { name: "Deletions in the bucket to confirm", todo: (here) => `Another computer deleted these documents in the bucket. They stay on ${here} until you decide. Run one of the two commands in a terminal on ${here}. It shows the list first, and changes nothing yet. What you delete stays in the trash for 30 days.` },
  conflict: { name: "Changed on two computers", todo: (here) => `The document has the text from the bucket. The text of ${here} is in a copy there. Move what you need into the document, then delete the copy.` },
  secret: { name: "Looks like a secret", todo: (here) => `These documents stay on ${here}. Take the secret out, and the document syncs by itself. If it is no secret, run the command under it in a terminal on ${here}. It shows how to let this version go.` },
  name: { name: "Names that cannot sync", todo: () => "The reason is under each document. Give it another name, on the computer that has it. It then syncs by itself." },
  other: { name: "Documents that cannot sync", todo: () => "Each one syncs by itself when its fault is gone." },
  quiet: { name: "Not synced on purpose", todo: () => "These stay where they are, and you have nothing to do." },
};
const FIX: Partial<Record<Held["reason"], string>> = { "too big": "Split it, or make it smaller.", "not text": "Save it as UTF-8.", disk: "Put a normal document or folder in its place, one that you can read and write." };

function Gone({ row: { group, plan, files, all }, title, here, why }: { row: GoneRow; title: string; here: string; why: (h: Held) => string }) {
  const [isWhole, setWhole] = useState(false), isHere = group === "deletion", isBoth = all > files.length;
  const acts = [
    [isBoth ? `Keep all ${all}` : isHere ? `Bring back to ${here}` : `Keep on ${here}`, keepOf(plan)],
    [isBoth ? `Delete all ${all}` : isHere ? "Delete in the bucket too" : `Delete on ${here} too`, confirmOf(plan)],
  ] as const;
  return <>
    <details><summary><b>{title}</b><span className="soft">{plural(files.length, "document")}</span></summary>
      <ul className="mono sync-files">{(isWhole ? files : files.slice(0, FEW)).map((f) => <li key={f.path}>{fileOf(f.path)}</li>)}</ul>
      {files.length > FEW && <button className="more" aria-expanded={isWhole} onClick={() => setWhole(!isWhole)}>{isWhole ? "Show fewer" : `Show ${files.length - FEW} more`}</button>}</details>
    <p>{[...new Set(files.map((f) => `${why(f)}.`))].join(" ")}</p>
    {isBoth && <p>This plan also has {plural(all - files.length, "deletion")} {isHere ? "in the bucket" : `on ${here}`}. Each command is for all {all}.</p>}
    <dl className="sync-do">{acts.map(([name, command]) => <div key={name}><dt>{name}</dt><dd><Copy text={() => command} label={visible(command)} what="the command" /></dd></div>)}</dl>
  </>;
}

function Line({ row, view }: { row: Row; view: View }) {
  const now = useNow(), { plan } = row, lane = view.lanes.find((l) => plansIn(l).some((p) => p.id === plan)), title = titleOf(view, plan), here = hereOf(view);
  const from = lane ? <Go className="sync-plan" to={workstreamUrl(plan)}>{title}</Go> : <span className="sync-plan">{title}</span>;
  const why = (h: Held) => visible(h.why).replaceAll("this computer", here);
  if ("files" in row) return <Gone row={row} title={title} here={here} why={why} />;
  if ("conflict" in row) { const { path, copy, at } = row.conflict; return <>
    <div className="sync-l"><b>{fileOf(path)}</b>{from}<span className="mono">{ago(at, now)}</span></div>
    <Copy text={() => `${plan}/${copy}`} label={visible(`${plan}/${copy}`)} what="the path of the copy" />
  </>; }
  const { held } = row, fix = row.group === "quiet" ? "" : FIX[held.reason];
  return <>
    <div className="sync-l"><b>{fileOf(held.path)}</b>{from}</div><p>{held.line ? `Line ${held.line}: ${why(held)}` : `${why(held)}. ${fix ?? ""}`}</p>
    {row.group === "secret" && <Copy text={() => releaseOf(held)} label={visible(releaseOf(held))} what="the command" />}
  </>;
}

// What the whole sync does, when it is not simply in sync.
function State({ sync, here }: { sync: SyncStatus; here: string }): ReactNode {
  const mood = useMood(sync), now = useNow();
  if (mood === "failing" || mood === "retrying") return (
    <section className="sync-state"><h3>{mood === "failing" ? failedFor(sync, now) : "Trying again"}</h3>
      {isRefused(sync) ? <><p>The bucket refused the key. Your documents are safe, and changes stay on {here} until the sync works.</p>
        <p>In Cloudflare, check that the token of {here} still exists, and that it has Object Read &amp; Write for this bucket. Its key must be in <span className="mono">~/.config/workstream-board/r2.env</span>. After you change that file, run this in a terminal on {here}.</p><Command text={RESTART} /></>
        : <p>Your documents are safe. Changes stay on {here} until the sync works, and it tries again by itself.</p>}
      {sync.lastError && <div className="sync-error"><p className="mono">{visible(sync.lastError)}</p><Copy text={() => sync.lastError!} what="the error" /></div>}</section>
  );
  if (mood === "paused") return <section className="sync-state"><h3>The sync is paused</h3><p>{sync.lastSync && `The last sync was ${ago(sync.lastSync, now)}. `}Changes stay on each computer until you start it again. Run this in a terminal on {here}.</p><Command text={RESUME} /></section>;
  if (mood === "first" || mood === "starting") return <section className="sync-state"><h3>{mood === "first" ? "The first sync is running" : "The sync is starting"}</h3><p>With many documents this takes some minutes. You and your agents can go on with your work.</p></section>;
  return null;
}

// A row leaves the list when its problem is solved. When it had the focus, the next row gets it, or the one before the end.
function useNextRow(keys: string[]) {
  const held = useRef<string | null>(null), before = useRef(keys);
  useLayoutEffect(() => {
    const old = before.current, key = held.current;
    before.current = keys;
    if (key === null || keys.includes(key) || document.activeElement !== document.body) return;
    const next = old.slice(old.indexOf(key) + 1).find((k) => keys.includes(k)) ?? keys.at(-1);
    held.current = null;
    (next === undefined ? find("h1") : find(`[data-row="${CSS.escape(next)}"]`))?.focus();
  }, [keys.join("\n")]);
  return {
    onFocus: (e: React.FocusEvent) => { held.current = (e.target as Element).closest<HTMLElement>("[data-row]")?.dataset.row ?? null; },
    onBlur: (e: React.FocusEvent) => { if (e.relatedTarget) held.current = null; },
  };
}

// Every document that the sync leaves to the person, with the reason and what to do.
export function SyncLane({ view, sync, q }: { view: View; sync: SyncStatus; q: URLSearchParams }) {
  const mood = useMood(sync), here = hereOf(view), rows = rowsOf(sync), keys = rows.length ? Array.from({ length: pagesIn(rows.length, SIZE) }, (_, i) => cut(rows, i + 1, SIZE).map((r) => r.key)) : [];
  const paging = useHeldPage(keys, Number(q.get("page")) || 1, (to) => goPage(to > 1 ? String(to) : "")), shown = cut(rows, paging.page, SIZE), focus = useNextRow(shown.map((r) => r.key));
  const countOf = (group: GroupName) => rows.filter((r) => r.group === group).reduce((n, r) => n + ("files" in r ? r.files.length : 1), 0);
  return <>
    <LaneHead title="Sync with your bucket" />
    <div className="scroll"><div className="paged" {...focus}>
      <p className="lane-note">Your plans are copied between your computers through your bucket in Cloudflare R2.</p>
      <State sync={sync} here={here} />
      {rows.every((r) => r.group === "quiet") && (mood === "synced" || mood === "syncing") && <Message title={rows.length ? "Everything else is in sync" : "Everything is in sync"}><p>When a document cannot sync, or changed on two computers, it shows here with what to do.</p></Message>}
      {[...Map.groupBy(shown, (r) => r.group)].map(([group, list]) => { const { name, todo } = GROUPS[group]; return (
        <section key={group}><h3 className="cap needs-h">{typeof name === "string" ? name : name(here)}<span>{countOf(group)}</span></h3>
          <div className="sync-todo"><p>{todo(here)}</p></div>
          <ul className="sync">{list.map((r) => <li key={r.key} data-row={r.key} tabIndex={-1}><Line row={r} view={view} /></li>)}</ul></section>
      ); })}
      <Pager {...paging} label="Documents" />
    </div></div>
  </>;
}
