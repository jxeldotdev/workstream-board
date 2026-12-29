import { memo, useEffect, useRef, useState } from "react";

const FONT = "Schibsted Grotesk";
type Mermaid = typeof import("./mermaid.ts");
let loading: Promise<Mermaid> | null = null;
let turn = 0;

// A drawing takes its name from the heading above it.
function nameOf(box: Element): string {
  for (let el: Element | null = box; el && !el.matches(".md"); el = el.parentElement) {
    for (let up = el.previousElementSibling; up; up = up.previousElementSibling) if (/^H\d$/.test(up.tagName)) return `Diagram: ${up.textContent}`;
  }
  return "Diagram";
}

// Draws one mermaid block. The library loads the first time a page needs it.
export const Diagram = memo(({ source }: { source: string }) => {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"wait" | "drawn" | "failed">("wait"), [more, setMore] = useState(false), [name, setName] = useState("Diagram");
  useEffect(() => {
    let alive = true;
    const draw = async () => {
      loading ??= import("./mermaid.ts");
      const [lib] = await Promise.all([loading, document.fonts.load(`14px "${FONT}"`)]);
      const svg = await lib.draw(`diagram-${++turn}`, source, FONT);
      if (!alive || !box.current) return;
      const title = nameOf(box.current);
      if (!svg.hasAttribute("aria-labelledby")) svg.setAttribute("aria-label", title);
      setName(title);
      box.current.replaceChildren(svg);
      setState("drawn");
    };
    draw().catch(() => {
      loading = null;
      if (alive) setState("failed");
    });
    return () => void (alive = false);
  }, [source]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const size = new ResizeObserver(() => setMore(el.scrollWidth > el.clientWidth + 1));
    size.observe(el);
    return () => size.disconnect();
  }, [state]);
  if (state === "failed") return <><p>This diagram could not be drawn. This is its text.</p><pre tabIndex={0}><code>{source}</code></pre></>;
  return <><div className={`mmd${more ? " scrolls" : ""}`} ref={box} tabIndex={0} role="region" aria-label={name} aria-busy={state === "wait"} />{more && <p className="mmd-note">Scroll sideways to see all of it</p>}</>;
});
