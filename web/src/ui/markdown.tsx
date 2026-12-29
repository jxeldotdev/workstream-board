import { memo, type JSX, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { planLink, safeUrl } from "../data/links.ts";
import { Diagram } from "./diagram.tsx";

export type PlanTarget = { task: string } | { doc: string };
type Node = { type: string; value?: string; children?: Node[] };

// Raw HTML is never run: it shows as the text it is. Comments go, and <br> breaks the line.
const plainHtml = () => (tree: Node) => {
  const walk = (n: Node) => {
    n.children = n.children?.filter((c) => !(c.type === "html" && /^<!--[\s\S]*-->$/.test(c.value ?? "")));
    for (const c of n.children ?? []) {
      if (c.type === "html" && /^<br\s*\/?>$/i.test(c.value ?? "")) Object.assign(c, { type: "break", value: undefined });
      walk(c);
    }
  };
  walk(tree);
};

const words = (n: ReactNode): string => (Array.isArray(n) ? n.map(words).join("") : typeof n === "string" || typeof n === "number" ? String(n) : n && typeof n === "object" && "props" in n ? words((n.props as { children?: ReactNode }).children) : "");
const slug = (s: string) => `at-${s.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, "-").replaceAll(/^-|-$/g, "")}`;

const heading = (Tag: "h3" | "h4" | "h5") => ({ children }: JSX.IntrinsicElements["h3"]) => <Tag id={slug(words(children))}>{children}</Tag>;
const H3 = heading("h3"), H4 = heading("h4"), H5 = heading("h5");

// The page title is an h1 and its sections are h2, so headings in a file start at h3.
const fixed: Components = {
  h1: H3, h2: H3, h3: H4, h4: H5, h5: H5, h6: H5,
  img: ({ alt }) => <span>{alt ? `[Image: ${alt}]` : "[Image]"}</span>,
  table: ({ children }) => <div className="wide" tabIndex={0} role="region" aria-label="Table"><table>{children}</table></div>,
  input: ({ checked }) => <span className={`tick${checked ? " on" : ""}`} role="img" aria-label={checked ? "Done" : "Not done"} />,
  pre: ({ children, node }) => {
    const code = node?.children[0];
    const diagram = code?.type === "element" && Array.isArray(code.properties.className) && code.properties.className.includes("language-mermaid");
    return diagram ? <Diagram source={words(children).trim()} /> : <pre tabIndex={0}>{children}</pre>;
  },
};

export const Text = memo(({ children, onOpen }: { children: string; onOpen: (to: PlanTarget) => boolean }) => {
  const a: Components["a"] = ({ href = "", children: label }) => {
    const url = safeUrl(href), inPlan = url ? null : planLink(href);
    if (url?.startsWith("#")) {
      return <a href={url} onClick={(e) => { e.preventDefault(); e.currentTarget.closest(".md")?.querySelector(`#${CSS.escape(slug(decodeURIComponent(url.slice(1))))}`)?.scrollIntoView(); }}>{label}</a>;
    }
    if (url) return <a href={url} target="_blank" rel="noreferrer">{label}</a>;
    if (inPlan) return <button className="inline" onClick={() => onOpen(inPlan)}>{label}</button>;
    return <>{label}</>;
  };
  return <div className="md"><Markdown remarkPlugins={[remarkGfm, plainHtml]} components={{ ...fixed, a }} urlTransform={(u) => u}>{children}</Markdown></div>;
});
