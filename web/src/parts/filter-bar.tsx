import { useEffect, useRef, useState } from "react";
import { countOf, filtersFrom, narrows, STATES } from "../data/filters.ts";
import { useHidden } from "../data/hidden.ts";
import type { View } from "../data/model.ts";
import { setQuery } from "../route.ts";
import { CloseIcon, DownIcon, LinesIcon } from "../ui/shapes.tsx";
import { accountOf } from "./who.tsx";

type Option = [value: string, label: string];
const FILTERS = ["you", "state", "ws", "account", "machine"];
export const clearFilters = () => setQuery(Object.fromEntries(FILTERS.map((k) => [k, null])));

const Pick = ({ name, every, value, options }: { name: string; every: string; value: string; options: Option[] }) => (
  <label className="field"><span className="sr">{every}</span>
    <select value={value} onChange={(e) => setQuery({ [name]: e.target.value })}><option value="">{every}</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select><DownIcon /></label>
);

const some = (options: Option[], value: string) => options.length > 1 || value !== "";
function Picks({ view, q }: { view: View; q: URLSearchParams }) {
  const f = filtersFrom(q), all = Object.values(view.agents);
  const accounts = [...new Set(all.map(accountOf))].sort().map((n): Option => [n, n.includes("@") ? n : `Account ${n}`]);
  const used = new Set(all.map((a) => a.machine));
  const machines = view.machines.filter((m) => used.has(m.name) || !m.ok).map((m): Option => [m.name, `${m.name}${m.ok ? "" : ", away"}`]);
  return <>
    <Pick name="ws" every="Every workstream" value={f.ws} options={view.lanes.map((l) => [l.id, l.title])} />
    {some(accounts, f.account) && <Pick name="account" every="Every account" value={f.account} options={accounts} />}
    {some(machines, f.machine) && <Pick name="machine" every="Every machine" value={f.machine} options={machines} />}
  </>;
}

function Sheet({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), close = () => ref.current?.close();
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog className="sheet" ref={ref} aria-label="Filters" onClose={onClose} onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog-bar"><h2 className="cap">Filters</h2><span className="sp" /><button className="icon" onClick={close} aria-label="Close"><CloseIcon /></button></div>
      <div className="sheet-body">{children}<div className="sheet-end"><button className="clear" onClick={clearFilters}>Clear all</button><button className="cta" onClick={close}>Show</button></div></div>
    </dialog>
  );
}

// What the timeline shows: tasks in one state, of one workstream, account or machine.
export function FilterBar({ view, q }: { view: View; q: URLSearchParams }) {
  const f = filtersFrom(q), [sheet, setSheet] = useState(false), { listed } = useHidden(view, "timeline"), inSheet = ["ws", "account", "machine"].filter((k) => q.get(k)).length;
  return (
    <div className="filters" role="search" aria-label="Filters">
      <button className="toggle" aria-pressed={f.you} onClick={() => setQuery({ you: f.you ? null : "1" })}><i />Needs you</button>
      <div className="states" role="group" aria-label="State">
        {STATES.map(([s, label]) => <button key={s} aria-pressed={f.state === s} onClick={() => setQuery({ state: s === "all" ? null : s })}>{label} <span className="mono num">{countOf(f.ws ? view.lanes : listed, s, f)}</span></button>)}
      </div>
      <span className="sp" />
      {(narrows(f) || f.ws !== "") && <button className="clear" onClick={clearFilters}>Clear</button>}
      <span className="picks"><Picks view={view} q={q} /></span>
      <button className="toggle more-f" onClick={() => setSheet(true)}><LinesIcon />Filters{inSheet > 0 && <span className="mono">{inSheet}</span>}</button>
      {sheet && <Sheet onClose={() => setSheet(false)}><Picks view={view} q={q} /></Sheet>}
    </div>
  );
}
