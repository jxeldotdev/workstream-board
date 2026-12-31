import type { ReactNode } from "react";
import type { Lane, View } from "../data/model.ts";
import { safeUrl } from "../data/links.ts";
import { openPrs } from "../data/prs.ts";
import { doneOf } from "../data/status.ts";
import { Go } from "../parts/link.tsx";
import { prsUrl } from "../route.ts";
import { toggleTheme } from "../theme.ts";
import { MenuIcon, ThemeIcon } from "../ui/shapes.tsx";
import { Finder } from "./finder.tsx";

export const Meter = ({ done, of }: { done: number; of: number }) => <span className="meter" aria-hidden="true"><i style={{ width: `${of ? (done / of) * 100 : 0}%` }} /></span>;

// One pull request is a link. Several lead to their list.
function PullRequests({ lane }: { lane: Lane }) {
  const open = openPrs(lane), [one] = open.length ? open : lane.prs, url = safeUrl(one?.url), look = `btn${open.length ? " ink" : ""}`;
  if (!one) return null;
  if (lane.prs.length > 1) return <Go className={look} to={prsUrl(lane.id)}><span><span className="long">Pull requests</span><span className="brief">PRs</span></span> {open.length ? `${open.length} open` : lane.prs.length}</Go>;
  return url ? <a className={look} href={url} target="_blank" rel="noreferrer"><span className="long">Pull request </span>#{one.number}</a> : <span className={look}>#{one.number}</span>;
}

export function Top({ title, lane, view, waiting = 0, onMenu, children }: { title: string; lane?: Lane | null; view: View | null; waiting?: number; onMenu: () => void; children?: ReactNode }) {
  const done = lane ? doneOf(lane) : 0;
  return (
    <header className="top">
      <button className="icon menu-b" onClick={onMenu} aria-label={waiting ? `Menu, ${waiting} need you` : "Menu"} aria-controls="side"><MenuIcon />{waiting > 0 && <i />}</button>
      <h1 tabIndex={-1} className="clip" title={title}>{title}</h1>
      {lane && lane.tasks.length > 0 && <span className="far"><Meter done={done} of={lane.tasks.length} /><span className="mono">{done} of {lane.tasks.length} done</span></span>}
      {children}<span className="sp" />
      {view && <Finder view={view} />}
      <button className="icon" onClick={toggleTheme} aria-label="Light or dark" title="Light or dark"><ThemeIcon /></button>
      {lane && <PullRequests lane={lane} />}
    </header>
  );
}
