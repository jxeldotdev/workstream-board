import { useEffect, useState } from "react";
import { goPage, type Route } from "../route.ts";
import { cut, pagesIn, pageWithin, useHeldPage, type Paging } from "../ui/pages.ts";
import { setOpen, settle, useHeld, useHidden, type Held } from "./hidden.ts";
import { holds } from "./linked-plans.ts";
import type { Lane, View } from "./model.ts";

/* The workstreams in pages. The hidden ones have pages of their own, so opening them moves no other row */
export const PAGE = 10; // as many as the sidebar has room for at 1440 by 900
export type LanePage = { lanes: Lane[]; away: boolean };
const split = (lanes: Lane[], away: boolean): LanePage[] => (lanes.length ? Array.from({ length: pagesIn(lanes.length, PAGE) }, (_, i) => ({ lanes: cut(lanes, i + 1, PAGE), away })) : []);
export const lanePages = (shown: Lane[], hidden: Lane[], open: boolean): LanePage[] => [...split(shown, false), ...(open ? split(hidden, true) : [])];

// The page in the address: nothing for the first one, "2", or "h1" for the first hidden one. More shown pages do not change "h1".
export function pageName(pages: LanePage[], page: number): string {
  const before = pages.filter((p) => !p.away).length;
  return pages[page - 1]?.away ? `h${page - before}` : page > 1 ? String(page) : "";
}
export function pageNamed(pages: LanePage[], name: string): number {
  const shown = pages.filter((p) => !p.away).length, away = pages.length - shown;
  return name.startsWith("h") ? (away ? shown + pageWithin(Number(name.slice(1)), away) : 1) : pageWithin(Number(name), Math.max(1, shown));
}

export type LaneList = { here: LanePage | undefined; paging: Paging; hidden: Lane[]; held: Held; quiet: View["quiet"]; onFold: () => void };
const NONE: Lane[] = [];
// One list for the sidebar and the page of all workstreams, so both always show the same page.
export function useLanePages(view: View | null, { page: at, id: asked, q }: Route): LaneList {
  const lanes = view?.lanes ?? NONE, id = lanes.find((l) => holds(l, asked))?.id ?? asked, quiet = view?.quiet, { hidden, open } = useHidden({ lanes, quiet }), held = useHeld(), all = at === "all";
  // A row that was just hidden or shown keeps its place until the reader goes on.
  const away = (l: Lane) => held.get(l.id)?.away ?? hidden.includes(l);
  // The page of all workstreams keeps its page in the address. Elsewhere the sidebar keeps it, and goes once to a workstream that is opened.
  const [side, setSide] = useState({ name: "", id: "", opens: false });
  const pages = lanePages(lanes.filter((l) => !away(l)), lanes.filter(away), open || side.opens), home = !all && id !== side.id ? pages.findIndex((p) => p.lanes.some((l) => l.id === id)) + 1 : 0;
  const name = all ? (q.get("page") ?? "") : home ? pageName(pages, home) : side.name, known = lanes.length > 0;
  // An address with a hidden page opens Hidden, also in a browser where it was closed.
  if (known && (name !== side.name || id !== side.id)) setSide({ name, id, opens: all && name.startsWith("h") && hidden.length > 0 });
  useEffect(() => {
    if (!side.opens) return;
    if (!open) setOpen(true);
    setSide((s) => ({ ...s, opens: false }));
  }, [side.opens, open]);
  const store = (to: string) => (all ? goPage(to) : setSide({ name: to, id, opens: false }));
  const { page, pages: count } = useHeldPage(pages.map((p) => p.lanes.map((l) => l.id)), pageNamed(pages, name), (to) => store(pageName(pages, to)), id || undefined);
  const here = pages[page - 1], now = pageName(pages, page);
  useEffect(() => { if (known && now !== name) store(now); }); // such as page 99, or a hidden page after Hidden was closed
  useEffect(settle, [at, id]);
  const onPage = (to: number) => (settle(), store(pageName(pages, to)));
  const onFold = () => (settle(), setOpen(!here?.away), store(here?.away ? "" : "h1"));
  return { here, paging: { page, pages: count, onPage }, hidden, held, quiet, onFold };
}
