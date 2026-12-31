import type { Hub, Link } from "./plan-steps.ts";
import { gapsOf, tracks, type Pass } from "./tracks.ts";

// The lines between the cards, in the plan's own pixels. A line leaves under a card, passes other
// rows only between their cards, and arrives on top of a card.
export type Box = { x: number; y: number; w: number; h: number };
export type Row = { head?: number; top: number; bottom: number; step: number; keys: string[] };
export type Wire = { key: string; d: string; look: string; from: string[]; to: string[] };
type End = { x: number; y: number; row: number }; // the row of a hub is between two rows: 2.5
type Way = { key: string; look: string; from: string[]; to: string[]; a: End; b: End; share: string };

const SIDE = 13, HUBS_APART = 14;
const r = (v: number) => Math.round(v * 10) / 10;
const bend = (x1: number, y1: number, x2: number, y2: number) => {
  const k = Math.min(32, (y2 - y1) * 0.64);
  return Math.abs(x1 - x2) < 0.5 ? `V${r(y2)}` : `C${r(x1)} ${r(y1 + k)} ${r(x2)} ${r(y2 - k)} ${r(x2)} ${r(y2)}`;
};
const lookOf = (l: { stop: boolean; hot: boolean; partial?: boolean }) => (l.stop ? "stop" : l.hot ? "hot" : l.partial ? "partial" : "");

export function wiresOf(boxes: Map<string, Box>, rows: Row[], links: Link[], hubs: Hub[], wide: number): Wire[] {
  const rowOf = new Map(rows.flatMap((row, i) => row.keys.map((k) => [k, i] as const))), ways: Way[] = [], out: Wire[] = [];
  const under = (key: string): End => { const b = boxes.get(key)!; return { x: b.x + b.w / 2, y: b.y + b.h, row: rowOf.get(key)! }; };
  const over = (key: string): End => { const b = boxes.get(key)!; return { x: b.x + b.w / 2, y: b.y, row: rowOf.get(key)! }; };
  const there = (key: string) => boxes.has(key) && rowOf.has(key);

  for (const l of links) {
    if (!there(l.from) || !there(l.to)) continue;
    const a = under(l.from), b = over(l.to), own = { key: `${l.from}>${l.to}`, look: lookOf(l), from: [l.from], to: [l.to] };
    if (!l.back && b.row > a.row) ways.push({ ...own, a, b, share: l.from });
    else out.push({ ...own, look: `${own.look} back`.trim(), d: around(a, b) });
  }
  for (const h of placed(hubs.filter((h) => [...h.from, ...h.to.map((t) => t.key)].every(there)), rows, under, wide)) {
    for (const f of h.from) ways.push({ key: `${f}>${h.key}`, look: "", from: [f], to: h.to.map((t) => t.key), a: under(f), b: h.at, share: f });
    for (const t of h.to) ways.push({ key: `${h.key}>${t.key}`, look: lookOf(t), from: h.from, to: [t.key], a: h.at, b: over(t.key), share: h.key });
  }

  // The same sums as for columns, on their side: a free height there is a free place from left to right here.
  const free = rows.map((row) => gapsOf(row.keys.map((k) => ({ top: boxes.get(k)!.x, bottom: boxes.get(k)!.x + boxes.get(k)!.w })), -SIDE, wide + SIDE));
  const passed = (w: Way) => rows.map((_, i) => i).filter((i) => i > w.a.row && i < w.b.row);
  ways.sort((p, q) => Number(q.look === "stop") - Number(p.look === "stop") || Number(q.look === "hot") - Number(p.look === "hot"));
  const picks = tracks(ways.map((w): Pass => ({ from: w.share, y1: w.a.x, y2: w.b.x, cols: passed(w) })), free);
  ways.forEach((w, i) => {
    let { x, y } = w.a, d = `M${r(x)} ${r(y)}`;
    for (const [n, at] of passed(w).entries()) {
      const next = picks[i]![n] ?? wide + SIDE, row = rows[at]!;
      d += bend(x, y, next, row.top) + `V${r(row.bottom)}`;
      [x, y] = [next, row.bottom];
    }
    out.push({ key: w.key, look: w.look, from: w.from, to: w.to, d: d + bend(x, y, w.b.x, w.b.y) });
  });
  return out;
}

// A link of a loop goes down, along the side and up again.
function around(a: End, b: End): string {
  return `M${r(a.x)} ${r(a.y)}C${r(a.x)} ${r(a.y + 28)} ${-SIDE} ${r(a.y + 28)} ${-SIDE} ${r(a.y)}V${r(b.y)}C${-SIDE} ${r(b.y - 28)} ${r(b.x)} ${r(b.y - 28)} ${r(b.x)} ${r(b.y)}`;
}

// Each hub stands under the last row of the step it waits for, in the middle of its lines.
function placed(hubs: Hub[], rows: Row[], under: (key: string) => End, wide: number): (Hub & { at: End })[] {
  const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
  const all = hubs.map((h) => {
    const row = rows.findLastIndex((x) => x.step === h.after), y = (rows[row]!.bottom + (rows[row + 1]?.top ?? rows[row]!.bottom + 50)) / 2;
    return { ...h, at: { x: mean([...h.from, ...h.to.map((t) => t.key)].map((k) => under(k).x)), y, row: row + 0.5 } };
  }).sort((a, b) => a.at.row - b.at.row || a.at.x - b.at.x);
  for (const [i, h] of all.entries()) {
    const left = all[i - 1];
    if (left && left.at.row === h.at.row && h.at.x - left.at.x < HUBS_APART) h.at.x = Math.min(wide, left.at.x + HUBS_APART);
  }
  return all;
}
