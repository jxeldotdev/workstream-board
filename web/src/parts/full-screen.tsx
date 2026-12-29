import { memo, useLayoutEffect, useRef } from "react";
import { closeTop, isFull, openFull } from "../route.ts";
import { ExpandIcon } from "../ui/shapes.tsx";

// The browser gives real full screen only on a click. Without it (an iPhone, a reload) the view fills the window.
function enter(id: string): void {
  document.documentElement.requestFullscreen?.({ navigationUI: "hide" }).catch(() => {});
  openFull(id);
}
export const FullButton = memo(({ id }: { id: string }) => (
  <button className="icon expand" data-full={id} title="Full screen" aria-label="Full screen" onClick={() => enter(id)}><ExpandIcon /></button>
));

type Keyboard = { lock?: (keys: string[]) => Promise<void> };

// Give the returned ref to the button that leaves full screen.
export function useFullScreen(id: string) {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const y = scrollY, page = location.pathname;
    let real = !!document.fullscreenElement;
    button.current?.focus();
    const change = () => {
      if (document.fullscreenElement) {
        real = true;
        // Chrome and Edge then send Escape to the page, so it can close an open window first.
        void (navigator as Navigator & { keyboard?: Keyboard }).keyboard?.lock?.(["Escape"]).catch(() => {});
      } else if (real) {
        real = false;
        closeTop();
      }
    };
    document.addEventListener("fullscreenchange", change);
    return () => {
      document.removeEventListener("fullscreenchange", change);
      const back = () => {
        if (location.pathname !== page || isFull()) return;
        scrollTo({ top: y, behavior: "instant" });
        document.querySelector<HTMLElement>(`[data-full="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
      };
      requestAnimationFrame(back);
      // The window gets its old size back a moment later.
      if (document.fullscreenElement) void document.exitFullscreen().then(() => requestAnimationFrame(back)).catch(() => {});
    };
  }, [id]);
  return button;
}
