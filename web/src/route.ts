import { useSyncExternalStore } from "react";
import type { Lane } from "./data/model.ts";
import type { PlanTarget } from "./ui/markdown.tsx";

export type PageName = "all" | "needs" | "agents" | "timeline" | "messages" | "sync" | "workstream" | "lost";
export type Route = { page: PageName; id: string; q: URLSearchParams };

export function routeFrom(path: string, search: string): Route {
  const q = new URLSearchParams(search), id = path.match(/^\/w\/([^/]+)\/?$/)?.[1], view = q.get("view");
  try {
    if (id) return { page: "workstream", id: decodeURIComponent(id), q };
  } catch {}
  return { page: path !== "/" ? "lost" : view === "needs" || view === "agents" || view === "timeline" || view === "messages" || view === "sync" ? view : "all", id: "", q };
}

const CHANGED = "board:route";
const listen = (f: () => void) => {
  addEventListener("popstate", f);
  addEventListener(CHANGED, f);
  return () => (removeEventListener("popstate", f), removeEventListener(CHANGED, f));
};
const address = () => location.pathname + location.search;
let last = "", route = routeFrom("/", "");
const current = () => {
  if (address() !== last) route = routeFrom(location.pathname, (last = address(), location.search));
  return route;
};
export const useRoute = () => useSyncExternalStore(listen, current);

export function go(to: string, how: "push" | "replace" = "push", state: { opened: boolean } | null = null): void {
  if (to === address()) return;
  history[how === "push" ? "pushState" : "replaceState"](state, "", to);
  dispatchEvent(new Event(CHANGED));
}

// Changes parts of the address and keeps the rest. An empty value removes the part.
export function setQuery(parts: Record<string, string | null>, how: "push" | "replace" = "push", state?: { opened: boolean }): void {
  const q = new URLSearchParams(location.search);
  for (const [k, v] of Object.entries(parts)) v ? q.set(k, v) : q.delete(k);
  go(location.pathname + searchOf(q), how, state ?? null);
}
// The page of a long list. Back from a workstream then finds the same page again.
export const goPage = (page: string) => setQuery({ page: page || null }, "replace", history.state ?? undefined);
export function searchOf(q: URLSearchParams): string {
  const s = q.toString().replaceAll("%2F", "/").replaceAll("%3A", ":");
  return s && `?${s}`;
}
export const workstreamUrl = (id: string) => `/w/${encodeURIComponent(id)}`;
// One plan alone. The main one has the id of its whole workstream.
export const planUrl = (l: Lane) => `${workstreamUrl(l.id)}${l.top === l.id ? "?alone=1" : ""}`;
export const prsUrl = (id: string) => `${workstreamUrl(id)}?pane=prs`;
// A thread in the chat, at one message or decision when `at` names it.
export const threadUrl = (thread: string, at?: string) => `/?view=messages&thread=${encodeURIComponent(thread)}${at ? `&at=${encodeURIComponent(at)}` : ""}`;
// The open window goes along to another page. The rest of the address belongs to the page that is left.
export function withOpen(to: string, q: URLSearchParams): string {
  const open = q.get("open"), url = new URL(to, "http://board");
  if (open) url.searchParams.set("open", open);
  return url.pathname + searchOf(url.searchParams);
}

// Looks in the full screen view when it is open, because the page behind it has the same rows.
export const find = (selector: string) => (document.querySelector(".full") ?? document).querySelector<HTMLElement>(selector);

/* The window: the address names the open task, agent or workstream */
export type OpenKey = `task:${string}` | `agent:${string}` | `ws:${string}`;
let opener: { el: HTMLElement; key: string } | null = null;
let wantsFocus = false;
const isOpen = () => new URLSearchParams(location.search).has("open");

// The first press adds one step to the history. The next task takes its place, so Back always closes the window.
export function openItem(key: OpenKey, doc: string | null = null): void {
  const el = document.activeElement as HTMLElement | null, again = isOpen();
  if (!el?.closest(".win")) opener = { el: el ?? document.body, key: el?.dataset.open ?? key };
  wantsFocus = true;
  setQuery({ open: key, doc }, again ? "replace" : "push", { opened: again ? !!history.state?.opened : true });
}
export const takeFocus = () => wantsFocus && !(wantsFocus = false);
export function closeItem(): void {
  if (history.state?.opened) history.back();
  else setQuery({ open: null, doc: null }, "replace");
}
// The focus goes back to the row that opened the window. It may have been drawn again in another place since then.
export function returnFocus(): void {
  const back = opener;
  opener = null;
  if (document.activeElement !== document.body) return;
  const same = back && find(`[data-open="${CSS.escape(back.key)}"]`), el = back?.el.isConnected && back.el !== document.body ? back.el : same;
  (el ?? find(".full-bar .icon, h1"))?.focus({ preventScroll: true });
}

// A link in a plan or task to another file of the same plan.
export function openTarget(lane: Lane, to: PlanTarget): boolean {
  const task = "task" in to && lane.tasks.find((t) => t.nn === to.task);
  if (task) openItem(`task:${task.id}`);
  else if (to.doc) openItem(`ws:${lane.id}`, to.doc);
  return !!task || !!to.doc;
}

/* Full screen: a plan, or one workstream on the timeline. The address holds which. */
export const PLAN = "plan";
export function openFull(id: string): void {
  setQuery({ full: id });
}
export const closeFull = () => setQuery({ full: null });
export const isFull = () => new URLSearchParams(location.search).has("full");

// What Escape does: the screenshot, then the window, then full screen.
export function closeTop(): void {
  const shot = document.querySelector<HTMLDialogElement>("dialog[open]");
  if (shot) shot.close();
  else if (document.querySelector(".win")) closeItem();
  else if (isFull()) closeFull();
}
