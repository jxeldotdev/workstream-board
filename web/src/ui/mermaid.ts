import mermaid from "@mermaid-js/mermaid-base";

const ready = mermaid.registerPlugins([
  { id: "flowchart", loader: () => import("@mermaid-js/diagram-flowchart") },
  { id: "sequence", loader: () => import("@mermaid-js/diagram-sequence") },
  { id: "state", loader: () => import("@mermaid-js/diagram-state") },
  { id: "class", loader: () => import("@mermaid-js/diagram-class") },
  { id: "er", loader: () => import("@mermaid-js/diagram-er") },
  { id: "gantt", loader: () => import("@mermaid-js/diagram-gantt") },
]);
mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base" });

// Mermaid returns the drawing as text and takes its colours from --mermaid-* in the CSS, so a theme
// change needs no new drawing. Style attributes are set through the DOM, which a strict
// Content-Security-Policy allows; the same attributes in parsed HTML are refused.
export async function draw(id: string, source: string, font: string): Promise<SVGElement> {
  await ready;
  const { svg, width } = await mermaid.render(id, source, { config: { fontFamily: font, themeVariables: { fontFamily: font, fontSize: "14px" } } });
  const doc = new DOMParser().parseFromString(svg.replaceAll(/<[a-zA-Z][^<>]*>/g, (tag) => tag.replace(/\sstyle="/, ' data-css="')), "image/svg+xml");
  if (doc.querySelector("parsererror, script, foreignObject")) throw new Error("The drawing is not valid");
  const root = document.importNode(doc.documentElement, true) as unknown as SVGElement;
  for (const el of [root, ...root.querySelectorAll<SVGElement>("[data-css]")]) {
    el.style.cssText = el.dataset.css ?? "";
    delete el.dataset.css;
  }
  root.style.minWidth = `${Math.round(width * 0.8)}px`; // 14px text stays above 11px; a wide drawing scrolls
  return root;
}
