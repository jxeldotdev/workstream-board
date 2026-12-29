// A plan or a ticket is text that somebody else may have written. Only these addresses become links.
export function safeUrl(url: string | null | undefined): string | null {
  const s = (url ?? "").trim();
  if (/^#[^\s]/.test(s)) return s;
  try {
    const u = new URL(s);
    return ["http:", "https:", "mailto:"].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}

// "tickets/03-build.md" opens task 03; "research/facts.md" opens that file's tab.
export function planLink(url: string): { task: string } | { doc: string } | null {
  if (/^[a-z][\w+.-]*:|^[/#]/i.test(url)) return null;
  const path = url.split("#")[0]!.replace(/^(?:\.\.?\/)+/, "");
  const task = path.match(/^(?:tickets\/)?(\d+)-[^/]*\.md$/)?.[1];
  if (task) return { task };
  return path.endsWith(".md") ? { doc: path } : null;
}

// The window already shows the title and the dependencies, so the text starts after them.
export const withoutHead = (md: string) => md.replace(/^\s*# .*\n+/, "").replace(/^\s*Depends on:.*(?:\n|$)/, "").trimStart();

export const shotUrl = (id: string) => `/api/shots/${encodeURIComponent(id)}`;
