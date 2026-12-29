// The sums of moving the plan. x and y are where its top left corner is in the box, k is the zoom.
export type View = { x: number; y: number; k: number };
export type Size = { w: number; h: number };
export type Point = { x: number; y: number };
type Area = Point & Size;

// NEARLY: the smallest text on a card is 12px, and the page never opens with it under 11px.
export const SMALLEST = 0.4, LARGEST = 2, CLICK = 5;
const NEARLY = 11 / 12, STAYS = 90, AIR = 16, BUTTONS = 66;
const between = (low: number, v: number, high: number) => Math.min(high, Math.max(low, v));

// Some of the plan always stays in sight, so it never gets lost.
export function keepIn(v: View, plan: Size, box: Size): View {
  const one = (at: number, size: number, room: number) => {
    const stays = Math.min(STAYS, size * v.k, room / 2);
    return between(stays - size * v.k, at, room - stays);
  };
  return { k: v.k, x: one(v.x, plan.w, box.w), y: one(v.y, plan.h, box.h) };
}

// Fit can go under the smallest zoom for a very long plan. From there it only goes in, never further out.
export const within = (k: number, now: number) => between(Math.min(SMALLEST, now), k, LARGEST);

// Zooms so that what is under the point stays under it.
export function zoomAt(v: View, k: number, p: Point): View {
  const next = within(k, v.k);
  return { k: next, x: p.x - ((p.x - v.x) * next) / v.k, y: p.y - ((p.y - v.y) * next) / v.k };
}

// Two fingers: what each finger held stays under it.
export function pinch(v: View, was: [Point, Point], now: [Point, Point]): View {
  const far = ([a, b]: [Point, Point]) => Math.hypot(a.x - b.x, a.y - b.y) || 1, mid = ([a, b]: [Point, Point]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const from = mid(was), to = mid(now), z = zoomAt(v, (v.k * far(now)) / far(was), from);
  return { k: z.k, x: z.x + to.x - from.x, y: z.y + to.y - from.y };
}

const room = (box: Size): Size => ({ w: Math.max(1, box.w - 2 * AIR), h: Math.max(1, box.h - AIR - BUTTONS) });

// The whole plan, above the buttons, and never larger than life.
export function fitIn(plan: Size, box: Size): View {
  const r = room(box), k = Math.min(1, r.w / plan.w, r.h / plan.h);
  return { k, x: (box.w - plan.w * k) / 2, y: AIR + (r.h - plan.h * k) / 2 };
}

// Where the plan opens: in full size, with `now` in sight. All of it when that stays easy to read.
// `rows` are the tops of its rows. One of them is then at the top of the box, so no card is cut there.
export function startAt(plan: Size, box: Size, now: Area | null, rows: number[] = []): View {
  const all = fitIn(plan, box);
  if (all.k >= NEARLY) return { ...all, y: Math.min(all.y, AIR) };
  const across = plan.w <= box.w || !now ? (box.w - plan.w) / 2 : between(box.w - plan.w, box.w / 2 - (now.x + now.w / 2), 0);
  const last = box.h - BUTTONS - plan.h;
  const down = now ? between(Math.min(0, last), box.h * 0.36 - (now.y + now.h / 2), 0) : 0;
  const from = rows.filter((top) => !now || top <= now.y).reduce((best, top) => (Math.abs(top + down) < Math.abs(best + down) ? top : best), rows[0] ?? -down);
  return { k: 1, x: plan.w > box.w && !now ? 0 : across, y: rows.length ? Math.min(0, AIR - from) : down };
}

// The smallest move that brings a card into sight.
export function reveal(v: View, card: Area, box: Size): View {
  const one = (at: number, from: number, size: number, space: number) => {
    const start = at + from * v.k, end = start + size * v.k;
    if (start < AIR || size * v.k > space - 2 * AIR) return at + AIR - start;
    return end > space - AIR ? at + space - AIR - end : at;
  };
  return { k: v.k, x: one(v.x, card.x, card.w, box.w), y: one(v.y, card.y, card.h, box.h) };
}
