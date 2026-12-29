import type { AnchorHTMLAttributes, MouseEvent } from "react";
import { go } from "../route.ts";

// A link inside the app. A click with a modifier key still opens a new tab.
export function Go({ to, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  const click = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
    e.preventDefault();
    go(to);
  };
  return <a href={to} onClick={click} {...rest}>{children}</a>;
}
