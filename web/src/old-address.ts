import { PLAN, searchOf, workstreamUrl } from "./route.ts";

const KEEP = ["open", "doc", "tab", "show", "pane", "prs", "stage", "page", "alone"], TIMELINE = ["open", "doc", "tab", "full", "zoom", "ws", "state", "you", "account", "machine"];

// Links to pages that are gone lead to the nearest page of today. null: the address is fine as it is.
export function newAddress(path: string, search: string): string | null {
  const q = new URLSearchParams(search), view = q.get("view"), full = q.get("full"), id = path.match(/^\/w\/([^/]+)\/?$/)?.[1];
  const only = (keys: string[], more: Record<string, string> = {}) => {
    const next = new URLSearchParams(more);
    for (const k of keys) if (q.get(k) && !next.has(k)) next.set(k, q.get(k)!);
    return searchOf(next);
  };
  const to = () => {
    if (view === "timeline") return `/${only(TIMELINE, { view, ...(id && { ws: decodeURIComponent(id) }) })}`;
    if (!id && (view === "needs" || q.get("you"))) return `/${only([...KEEP, "kind", "stopped"], { view: "needs" })}`;
    if (!id && view === "agents") return `/${only([...KEEP, "kind"], { view })}`;
    if (!id && view === "sync") return `/${only(["open", "doc", "tab", "show", "page"], { view })}`;
    if (!id && view === "messages") return `/${only(["open", "doc", "tab", "thread", "at"], { view })}`;
    const kind = q.get("kind"), feed: Record<string, string> = q.get("feed") === "shots" || kind === "shot" ? { kind: "shot" } : kind === "blocked" || kind === "asked" ? { kind: "asked" } : {};
    // The old map could show one workstream alone, or over the whole window.
    const one: string | null = id ? decodeURIComponent(id) : full && full !== "live" ? full : q.get("ws"), doc: Record<string, string> = one && q.get("doc") && !q.get("open") ? { open: `ws:${one}` } : {};
    return (one ? workstreamUrl(one) : "/") + only(KEEP, { ...doc, ...feed, ...(one && full && full !== "live" ? { full: PLAN } : {}) });
  };
  if (path !== "/" && !id) return null;
  try {
    const next = to(), same = (a: string, b: string) => String([...new URL(a, "http://b").searchParams].sort()) === String([...new URL(b, "http://b").searchParams].sort());
    return new URL(next, "http://b").pathname === path && same(next, path + search) ? null : next;
  } catch {
    return null;
  }
}
