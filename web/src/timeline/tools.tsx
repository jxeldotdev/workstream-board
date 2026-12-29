import { useSecond } from "../data/live.ts";
import { clock } from "../data/words.ts";
import { setQuery } from "../route.ts";
import { RightIcon, Square } from "../ui/shapes.tsx";
import { ShotIcon } from "./rows.tsx";
import { ZOOMS, type Bar, type Zoom } from "./time.ts";

export const zoomTo = (z: Zoom) => setQuery({ zoom: z === "6h" ? null : z }, "replace");
export function Tools({ zoom, back, onBack }: { zoom: Zoom; back: number; onBack: (ms: number) => void }) {
  const half = ZOOMS[zoom].span / 2;
  return <div className="tl-tools">
    <div className="tl-zoom" role="group" aria-label="How far back">
      {(Object.keys(ZOOMS) as Zoom[]).map((z) => <button key={z} aria-pressed={z === zoom} aria-label={`${ZOOMS[z].label}, last ${ZOOMS[z].words}`} onClick={() => { onBack(0); zoomTo(z); }}>{ZOOMS[z].label}</button>)}
    </div>
    <div className="tl-pan">
      <button className="icon" aria-label="Earlier" onClick={() => onBack(back + half)}><RightIcon /></button>
      <button className="icon" aria-label="Later" disabled={!back} onClick={() => onBack(Math.max(0, back - half))}><RightIcon /></button>
      {back > 0 && <button className="clear" onClick={() => onBack(0)}>Now</button>}
    </div>
  </div>;
}

export const NowLabel = ({ at }: { at: number | null }) => { const now = useSecond(); return <b className="tl-now-label mono num">{clock(at ?? now)}</b>; };

const KEY: [kind: Bar["kind"], words: string][] = [["work", "At work"], ["idle", "Not at work"], ["waits", "Waits on you"], ["waited", "Waited on you"], ["block", "Blocked"], ["review", "In review"], ["unread", "Not known"]];
export const Key = () => (
  <ul className="key tl-key" aria-label="What the marks mean">
    {KEY.map(([kind, words]) => <li key={kind}><span className="tl-sample"><i className={`tl-bar ${kind}`} />{kind === "work" && <i className="tl-head" />}</span>{words}</li>)}
    <li><Square look="review" size={14} />Pull request opened</li><li><Square look="main" size={14} />Merged</li>
    <li><ShotIcon />Screenshot</li>
    <li><span className="tl-sample moment"><i className="tl-tick" /></span>State changed</li>
  </ul>
);
