import { CLICK, fitIn, keepIn, pinch, reveal, zoomAt, type Point, type Size, type View } from "./pan.ts";

// Moves the plan with the pointer, the wheel, fingers and keys. It writes to the page itself, so a move
// never waits for React.
export type Pan = ReturnType<typeof panBox>;
const DOTS = 16, KEY_STEP = 60, STEP = 1.2;
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

export function panBox(box: HTMLElement, world: HTMLElement, dots: HTMLElement) {
  let view: View = { x: 0, y: 0, k: 1 }, moved = false; // moved: by the person, not by the page
  let press: { at: Point; view: View } | null = null, dragging = false, skipClick = false, pinched: [Point, Point] | null = null;
  const fingers = new Map<number, Point>();

  let last: Size = { w: 1, h: 1 };
  const size = (): Size => (box.clientWidth ? (last = { w: box.clientWidth, h: box.clientHeight }) : last); // the last one while it is out of sight
  const plan = (): Size => ({ w: world.offsetWidth, h: world.offsetHeight });
  const show = (next: View) => {
    view = keepIn(next, plan(), size());
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
    let pitch = DOTS * view.k;
    while (pitch < DOTS * 0.6) pitch *= 2; // far out, fewer dots
    const at = (v: number) => (((v % pitch) + pitch) % pitch) - pitch;
    dots.style.backgroundSize = `${pitch}px ${pitch}px`;
    dots.style.transform = `translate(${at(view.x)}px, ${at(view.y)}px)`;
  };
  const move = (next: View) => { moved = true; show(next); };
  const pointIn = (e: { clientX: number; clientY: number }): Point => { const r = box.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const middle = (): Point => ({ x: box.clientWidth / 2, y: box.clientHeight / 2 });
  const zoom = (k: number, p = middle()) => move(zoomAt(view, k, p));
  const fit = () => move(fitIn(plan(), size()));

  const two = () => [...fingers.values()].slice(0, 2) as [Point, Point];
  // A new press, or one finger that stays after a pinch, starts from where the plan is now.
  const hold = () => {
    const [only] = fingers.values();
    press = only ? { at: only, view } : null;
    pinched = fingers.size > 1 ? two() : null;
  };
  const grab = (on: boolean) => { dragging = on; box.classList.toggle("moving", on); };

  function down(e: PointerEvent) {
    if (e.button !== 0 || (e.target as Element).closest(".pg-zoom")) return;
    if (!fingers.size) skipClick = false;
    fingers.set(e.pointerId, pointIn(e));
    hold();
    if (fingers.size > 1) start();
  }
  function start() {
    grab(true);
    skipClick = true;
    // The capture waits until here, because it would take the click away from the card.
    for (const id of fingers.keys()) try { box.setPointerCapture(id); } catch {}
  }
  function drag(e: PointerEvent) {
    if (!fingers.has(e.pointerId) || !press) return;
    if (e.pointerType === "mouse" && !(e.buttons & 1)) return up(e); // it was let go outside the window
    const p = pointIn(e);
    fingers.set(e.pointerId, p);
    if (pinched) {
      const now = two();
      move(pinch(view, pinched, now));
      pinched = now;
      return;
    }
    const x = p.x - press.at.x, y = p.y - press.at.y;
    if (!dragging && Math.hypot(x, y) < CLICK) return;
    if (!dragging) start();
    move({ ...press.view, x: press.view.x + x, y: press.view.y + y });
  }
  function up(e: PointerEvent) {
    if (!fingers.delete(e.pointerId)) return;
    hold();
    if (!fingers.size) grab(false);
  }
  // The browser may still send a click after a drag. A key sends one with no count.
  function click(e: MouseEvent) {
    if (skipClick && e.detail) (e.preventDefault(), e.stopPropagation());
    skipClick = false;
  }
  function wheel(e: WheelEvent) {
    e.preventDefault();
    if (dragging) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? box.clientHeight : 1;
    if (e.ctrlKey || e.metaKey) zoom(view.k * Math.exp(-Math.max(-60, Math.min(60, e.deltaY * unit)) * 0.006), pointIn(e));
    else move({ ...view, x: view.x - e.deltaX * unit, y: view.y - e.deltaY * unit });
  }
  function key(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const arrow = ARROWS[e.key], far = e.shiftKey ? 4 : 1;
    if (arrow) move({ ...view, x: view.x + arrow[0] * KEY_STEP * far, y: view.y + arrow[1] * KEY_STEP * far });
    else if (e.key === "+" || e.key === "=") zoom(view.k * STEP);
    else if (e.key === "-") zoom(view.k / STEP);
    else if (e.key === "0") fit();
    else return;
    e.preventDefault();
  }
  // Tab brings a card into sight. The browser would scroll the box for that, which this undoes.
  const unscroll = () => { box.scrollTop = box.scrollLeft = 0; };
  function focus(e: FocusEvent) {
    unscroll();
    const card = (e.target as Element).closest<HTMLElement>(".pg-card");
    if (card && !fingers.size && card.matches(":focus-visible")) move(reveal(view, { x: card.offsetLeft, y: card.offsetTop, w: card.offsetWidth, h: card.offsetHeight }, size()));
  }
  const double = (e: MouseEvent) => { if (!(e.target as Element).closest("button")) fit(); };
  const no = (e: Event) => e.preventDefault();
  // Safari sends a pinch on a trackpad as its own kind of event.
  let first = 1;
  const pinchStart = (e: Event) => { e.preventDefault(); first = view.k; };
  const pinchOn = (e: Event) => {
    e.preventDefault();
    if (!fingers.size) zoom(first * (e as Event & { scale: number }).scale, pointIn(e as Event & { clientX: number; clientY: number }));
  };

  const off = new AbortController(), on = { signal: off.signal };
  box.addEventListener("pointerdown", down, on);
  // On the window, so that a fast first move that leaves the box counts too.
  addEventListener("pointermove", drag, on);
  addEventListener("pointerup", up, on);
  addEventListener("pointercancel", up, on);
  box.addEventListener("click", click, { ...on, capture: true });
  box.addEventListener("dblclick", double, on);
  box.addEventListener("wheel", wheel, { ...on, passive: false });
  box.addEventListener("keydown", key, on);
  box.addEventListener("focusin", focus, on);
  box.addEventListener("scroll", unscroll, on);
  box.addEventListener("dragstart", no, on);
  box.addEventListener("gesturestart", pinchStart, on);
  box.addEventListener("gesturechange", pinchOn, on);

  return {
    get view() { return view; },
    get moved() { return moved; },
    size, plan, show, fit,
    // Puts the plan back where the person left it, or moves it under a drag that goes on.
    shift(x: number, y: number) {
      if (press) press.view = { ...press.view, x: press.view.x + x, y: press.view.y + y };
      show({ ...view, x: view.x + x, y: view.y + y });
    },
    keep(next: View) { move(next); },
    zoomIn: () => zoom(view.k * STEP),
    zoomOut: () => zoom(view.k / STEP),
    stop: () => off.abort(),
  };
}
