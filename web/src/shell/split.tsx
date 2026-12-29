import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { setQuery } from "../route.ts";

const KEY = "board:split", FIRST = 58, LEAST = 28, MOST = 74, STEP = 2;
const between = (v: number) => Math.min(MOST, Math.max(LEAST, Math.round(v * 10) / 10));
export function readSplit(store: Pick<Storage, "getItem">): number {
  try {
    const v = Number(store.getItem(KEY) ?? "");
    return v ? between(v) : FIRST;
  } catch {
    return FIRST; // storage is off
  }
}

// Two lanes and a line between them that the person can move. On a phone they are tabs, and `prs` (is that list open?) adds one for the pull requests.
export function Split({ name, show, left, right, full = false, prs }: { name: string; show: string | null; left: ReactNode; right: ReactNode; full?: boolean; prs?: boolean }) {
  const box = useRef<HTMLDivElement>(null), [at, setAt] = useState(() => readSplit(localStorage)), [busy, setBusy] = useState(false), live = show === "live";
  const keep = (v: number) => {
    setAt(v);
    try { localStorage.setItem(KEY, String(v)); } catch {} // it then starts in the first place again
  };
  const down = (e: PointerEvent<HTMLElement>) => {
    if (e.button) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus({ preventScroll: true });
    setBusy(true);
  };
  const move = (e: PointerEvent) => {
    if (!busy) return;
    const r = box.current!.getBoundingClientRect();
    setAt(between(((e.clientX - r.left) / r.width) * 100));
  };
  const key = (e: KeyboardEvent) => {
    const to = { ArrowLeft: at - STEP, ArrowRight: at + STEP, Home: LEAST, End: MOST }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    keep(between(to));
  };
  const tab = (on: boolean, label: string, to: Record<string, string | null>) => <button aria-pressed={on} onClick={() => setQuery(to, "replace")}>{label}</button>;
  return <>
    <div className="lane-tabs" role="group" aria-label="Show" inert={full}>{tab(!live && !prs, name, { show: null, pane: null, prs: null })}{prs !== undefined && tab(!live && prs, "Pull requests", { show: null, pane: "prs" })}{tab(live, "Live", { show: "live" })}</div>
    <div className={`split${busy ? " busy" : ""}`} data-show={live ? "b" : "a"} ref={box} style={{ "--s": `${at}%` } as React.CSSProperties}>
      <section className={`lane a${full ? " full" : ""}`} aria-label={name} {...(full && { role: "dialog", "aria-modal": true })}>{left}</section>
      <div className="split-line" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="Move the line between the two halves" aria-valuemin={LEAST} aria-valuemax={MOST} aria-valuenow={Math.round(at)} inert={full}
        onPointerDown={down} onPointerMove={move} onLostPointerCapture={() => { setBusy(false); keep(at); }} onDoubleClick={() => keep(FIRST)} onKeyDown={key} />
      <section className="lane b" aria-label="Live" inert={full}>{right}</section>
    </div>
  </>;
}
export const LaneHead = ({ title, tabs, children }: { title: string; tabs?: ReactNode; children?: ReactNode }) => <div className="lane-h"><h2 className={tabs ? "sr" : "cap"}>{title}</h2>{tabs}<span className="sp" />{children}</div>;
