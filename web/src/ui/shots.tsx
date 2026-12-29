import { createContext, memo, useContext, useEffect, useRef } from "react";
import type { Agent, Shot } from "../../../server/types.ts";
import { shotUrl } from "../data/links.ts";
import { useNow } from "../data/live.ts";
import { ago, captionOf } from "../data/words.ts";
import { ArrowIcon, BackIcon, CloseIcon } from "./shapes.tsx";

export const ShotViewer = createContext<(id: string) => void>(() => {});
const caption = (s: Shot) => s.caption || "Screenshot";
export const newestFirst = (shots: Shot[]) => [...shots].sort((a, b) => b.at.localeCompare(a.at));

export const ShotCard = memo(({ shot, known = [], again = false }: { shot: Shot; known?: string[]; again?: boolean }) => {
  const show = useContext(ShotViewer), now = useNow(), says = again ? "" : captionOf(caption(shot), known);
  return (
    <button className="shot" onClick={() => show(shot.id)} aria-label={`Open screenshot: ${caption(shot)}`}>
      <img src={shotUrl(shot.id)} alt="" loading="lazy" decoding="async" /><span className="mono">{says && <span>{says}</span>}<span>{ago(shot.at, now)}</span></span>
    </button>
  );
}, (a, b) => a.shot === b.shot && a.again === b.again && String(a.known) === String(b.known));

export function ShotDialog({ id, shots, agents, onMove, onClose }: { id: string | null; shots: Shot[]; agents: Record<string, Agent>; onMove: (id: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null), now = useNow();
  const i = shots.findIndex((s) => s.id === id), shot = shots[i];
  useEffect(() => {
    if (shot && !ref.current?.open) ref.current?.showModal();
    if (!shot && ref.current?.open) ref.current.close();
  }, [shot]);
  const step = (by: number) => { const to = shots[i + by]; if (to) onMove(to.id); };
  const agent = shot?.agentId ? agents[shot.agentId] : null;
  return (
    <dialog ref={ref} aria-label="Screenshot" onClose={onClose} onClick={(e) => e.target === e.currentTarget && ref.current?.close()}
      onKeyDown={(e) => { if (e.key === "ArrowLeft") step(-1); if (e.key === "ArrowRight") step(1); }}>
      {shot && <>
        <div className="dialog-bar">
          <h2 className="clip">{caption(shot)}</h2><span className="mono soft">{agent && `${agent.name}, `}{ago(shot.at, now)}</span><span className="sp" />
          <button className="icon" aria-disabled={i === 0} onClick={() => step(-1)} aria-label="Previous screenshot"><BackIcon /></button>
          <button className="icon" aria-disabled={i === shots.length - 1} onClick={() => step(1)} aria-label="Next screenshot"><ArrowIcon /></button>
          <button className="icon" onClick={() => ref.current?.close()} aria-label="Close"><CloseIcon /></button>
        </div>
        <img key={shot.id} src={shotUrl(shot.id)} alt={caption(shot)} width={shot.width ?? undefined} height={shot.height ?? undefined} />
      </>}
    </dialog>
  );
}
