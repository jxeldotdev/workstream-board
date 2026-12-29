// Where the window stands. It hangs from the bottom right corner, so it stays there when the browser changes size.
export type Size = { w: number; h: number };
export type Place = Size & { right: number; bottom: number; big: boolean };
type Box = { left: number; top: number; width: number; height: number };

export const EDGE = 20, LEAST: Size = { w: 320, h: 240 }, STEP = 24;
const between = (v: number, low: number, high: number) => Math.round(Math.max(low, Math.min(high, v)));

// Too little room to stand beside anything: then it is a sheet from the bottom.
export const isSheet = (screen: Size) => screen.w < 720 || screen.h < 420;
// Small, so what is behind it can still be read.
export const firstPlace = (screen: Size): Place => ({ w: 400, h: Math.min(470, screen.h - 2 * EDGE), right: EDGE, bottom: EDGE, big: false });

// The nearest place that is whole on the screen.
export function fit(p: Place, screen: Size): Place {
  const w = between(p.w, Math.min(LEAST.w, screen.w - 2 * EDGE), screen.w - 2 * EDGE), h = between(p.h, Math.min(LEAST.h, screen.h - 2 * EDGE), screen.h - 2 * EDGE);
  return { ...p, w, h, right: between(p.right, EDGE, screen.w - w - EDGE), bottom: between(p.bottom, EDGE, screen.h - h - EDGE) };
}
export function boxOf(p: Place, screen: Size): Box {
  if (p.big) {
    const width = Math.min(1200, screen.w - 4 * EDGE), height = screen.h - 4 * EDGE;
    return { left: Math.round((screen.w - width) / 2), top: 2 * EDGE, width, height };
  }
  const f = fit(p, screen);
  return { left: screen.w - f.right - f.w, top: screen.h - f.bottom - f.h, width: f.w, height: f.h };
}

export const moved = (p: Place, dx: number, dy: number, screen: Size): Place => fit({ ...p, right: p.right - dx, bottom: p.bottom - dy }, screen);

// `side` names the edges that move, such as "nw". The other edges stand still, also when a limit is reached.
export function resized(p: Place, side: string, dx: number, dy: number, screen: Size): Place {
  const b = boxOf({ ...p, big: false }, screen), right = b.left + b.width, bottom = b.top + b.height;
  const l = side.includes("w") ? between(b.left + dx, EDGE, right - LEAST.w) : b.left, r = side.includes("e") ? between(right + dx, l + LEAST.w, screen.w - EDGE) : right;
  const t = side.includes("n") ? between(b.top + dy, EDGE, bottom - LEAST.h) : b.top, d = side.includes("s") ? between(bottom + dy, t + LEAST.h, screen.h - EDGE) : bottom;
  return fit({ ...p, w: r - l, h: d - t, right: screen.w - r, bottom: screen.h - d }, screen);
}

const KEY = "board:task-window";
export function readPlace(store: Pick<Storage, "getItem">, screen: Size): Place {
  try {
    const p = JSON.parse(store.getItem(KEY) ?? "") as Partial<Place>;
    if ([p.w, p.h, p.right, p.bottom].every(Number.isFinite)) return { w: p.w!, h: p.h!, right: p.right!, bottom: p.bottom!, big: p.big === true };
  } catch {} // nothing kept yet, or storage is off
  return firstPlace(screen);
}
export function keepPlace(store: Pick<Storage, "setItem">, p: Place): void {
  try {
    store.setItem(KEY, JSON.stringify(p));
  } catch {} // it then opens in the first place again
}
