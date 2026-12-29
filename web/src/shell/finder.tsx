import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { findAll, type Hit } from "../data/find.ts";
import type { View } from "../data/model.ts";
import { tone } from "../data/words.ts";
import { go, openItem, workstreamUrl, type OpenKey } from "../route.ts";
import { SearchIcon, Square } from "../ui/shapes.tsx";

// The task opens on the page of its workstream, so what is around it shows too.
function openHit(h: Hit): void {
  if ("agent" in h) return openItem(h.key as OpenKey);
  if ("url" in h) return void window.open(h.url, "_blank", "noopener,noreferrer");
  const to = workstreamUrl(h.lane.id);
  if (!h.key.startsWith("task:")) go(to);
  else if (location.pathname === to) openItem(h.key as OpenKey);
  else go(`${to}?open=${h.key}`);
}

// Finds a workstream, task or agent from every page. The slash key goes to it.
export function Finder({ view }: { view: View }) {
  const box = useRef<HTMLInputElement>(null), [text, setText] = useState(""), [open, setOpen] = useState(false), [at, setAt] = useState(0);
  const hits = useMemo(() => findAll(view, text), [view, text]), show = open && text.trim() !== "", here = Math.min(at, hits.length - 1);
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName ?? "") || box.current?.closest("[inert]")) return;
      e.preventDefault();
      box.current?.focus();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  const pick = (h: Hit | undefined) => {
    if (!h) return;
    setText("");
    setOpen(false);
    openHit(h);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") return setText("");
    if (e.key === "Enter") return pick(hits[here]);
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    setAt((here + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % (hits.length || 1));
  };
  return (
    <div className="finder" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <label className="field"><span className="sr">Search</span><SearchIcon />
        <input ref={box} type="search" placeholder="Search" value={text} role="combobox" aria-expanded={show} aria-controls="hits" aria-activedescendant={show && hits.length ? `hit-${here}` : undefined} autoComplete="off"
          onChange={(e) => { setText(e.target.value); setAt(0); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={key} /></label>
      {show && <ul className="hits" id="hits" role="listbox" aria-label="Found">
        {hits.map((h, i) => <li key={h.key} id={`hit-${i}`} role="option" aria-selected={i === here} onPointerMove={() => i !== here && setAt(i)} onPointerDown={(e) => { e.preventDefault(); pick(h); }}>
          {"agent" in h ? <i className={`dot ${tone(h.agent)}`} /> : <Square look={h.look} size={16} />}<span className="clip">{h.title}</span><span className="mono clip">{h.note}</span></li>)}
        {!hits.length && <li className="soft" role="presentation">Nothing found. Try another word.</li>}
      </ul>}
    </div>
  );
}
