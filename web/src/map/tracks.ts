type Row = { top: number; bottom: number };

// Where lines run when they pass a column. Each source gets its own height in the space between two
// rows, so two lines never look like one, and no line touches a row.
const CLEAR = 4, NEAR = 5, WIDE = 8, SMALL = 28, AIR = 4;
export type Pass = { from: string; y1: number; y2: number; cols: number[] };

export function gapsOf(rows: Row[], top: number, bottom: number): Row[] {
  const out: Row[] = [];
  let y = top;
  for (const r of [...rows].sort((a, b) => a.top - b.top)) {
    if (r.top - CLEAR >= y) out.push({ top: y, bottom: r.top - CLEAR });
    y = Math.max(y, r.bottom + CLEAR);
  }
  return bottom >= y ? [...out, { top: y, bottom }] : out;
}

const within = (g: Row, y: number) => Math.min(g.bottom, Math.max(g.top, y));
const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;

// The height of each line in each column that it passes. A gap that is full takes more lines only when
// all are full; then they run closer together. Null when a column has no gap at all.
export function tracks(passes: Pass[], gaps: Row[][]): (number | null)[][] {
  const users = new Map<Row, Map<string, Pass[]>>();
  const picks = passes.map((p) => {
    let y = p.y1;
    return p.cols.map((c) => {
      const cost = (g: Row) => {
        const at = within(g, p.y2), here = users.get(g), room = Math.floor((g.bottom - g.top) / NEAR) + 1, n = here?.has(p.from) ? 0 : (here?.size ?? 0);
        return Math.abs(at - p.y2) + 0.3 * Math.abs(at - y) + (n >= room ? 1e5 * (n / room) : 0);
      };
      const best = gaps[c]!.reduce<Row | null>((a, g) => (!a || cost(g) < cost(a) ? g : a), null);
      if (!best) return null;
      y = within(best, p.y2);
      const here = users.get(best) ?? new Map<string, Pass[]>();
      users.set(best, here.set(p.from, [...(here.get(p.from) ?? []), p]));
      return best;
    });
  });
  // In one gap the lines keep the order of the tasks they go to.
  const heights = new Map<Row, Map<string, number>>();
  for (const [g, here] of users) {
    const order = [...here].map(([from, list]) => ({ from, to: mean(list.map((p) => p.y2)), y1: list[0]!.y1 })).sort((a, b) => a.to - b.to || a.y1 - b.y1);
    const tall = g.bottom - g.top, step = Math.min(WIDE, tall / Math.max(1, order.length - 1)), half = (step * (order.length - 1)) / 2;
    const mid = tall < SMALL ? (g.top + g.bottom) / 2 : within({ top: g.top + half + AIR, bottom: g.bottom - half - AIR }, mean(order.map((o) => o.to)));
    heights.set(g, new Map(order.map((o, i) => [o.from, mid - half + i * step])));
  }
  return picks.map((list, i) => list.map((g) => g && heights.get(g)!.get(passes[i]!.from)!));
}
