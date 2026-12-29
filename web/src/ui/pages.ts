import { useLayoutEffect, useRef, useState } from "react";

/* A long list in pages. Page numbers start at 1 */

export const pagesIn = (count: number, size: number) => Math.max(1, Math.ceil(count / size));
export const pageWithin = (page: number, pages: number) => Math.min(Math.max(1, Math.trunc(page) || 1), pages);
export const cut = <T>(items: T[], page: number, size: number): T[] => items.slice((page - 1) * size, page * size);

// Where a key on the pager leads. Null when the key means nothing here.
export function pageFor(key: string, page: number, pages: number): number | null {
  const to = { ArrowLeft: page - 1, ArrowRight: page + 1, Home: 1, End: pages }[key];
  return to === undefined ? null : pageWithin(to, pages);
}

export type Paging = { page: number; pages: number; onPage: (page: number) => void };

/* New data moves rows to other pages. The reader stays with the rows, not with the number of the page */
export type Place = { page: number; first: string | null; near?: string[] }; // the rows when the reader turned to this page: the first one, and the ones after it
// Where the reader is after new data: on the page that has most of the rows of then, or of two such pages the nearest one.
// Page 1 stays the top of the list. `pages` has the keys on each page. It gives back the same `place` when nothing changed.
export function follow(pages: string[][], place: Place): Place {
  if (!pages.length || place.page === 1) return place;
  const mine = new Set([place.first, ...(place.near ?? [])]), far = (i: number) => Math.abs(i + 1 - place.page), has = pages.map((rows) => rows.filter((k) => mine.has(k)).length);
  const best = has.reduce((b, n, i) => (n > has[b]! || (n === has[b] && far(i) < far(b)) ? i : b), 0);
  if (!has[best]) return placeOf(pages, pageWithin(place.page, pages.length));
  return best + 1 === place.page ? place : { ...place, page: best + 1 };
}
export const placeOf = (pages: string[][], page: number): Place => { const [first = null, ...near] = pages[page - 1] ?? []; return { page, first, near }; };

// `asked` is the page that you keep, and `onPage` must store what it gets: this also calls it when the rows of the reader moved.
// `open` is the row that the reader has open. Its page wins.
export function useHeldPage(pages: string[][], asked: number, onPage: (page: number) => void, open?: string): Paging {
  const held = useRef<{ place: Place; rows: string[] }>(null), was = held.current, count = Math.max(1, pages.length);
  const turned = !was || asked !== was.place.page, kept = turned ? placeOf(pages, pageWithin(asked, count)) : follow(pages, was.place);
  const home = !turned && open !== undefined && was.rows.includes(open) ? pages.findIndex((rows) => rows.includes(open)) + 1 : 0, place = home && home !== kept.page ? placeOf(pages, home) : kept;
  useLayoutEffect(() => {
    if (!pages.some((rows) => rows.length)) return; // before the first data there is no page to keep
    held.current = { place, rows: pages[place.page - 1] ?? [] };
    if (place.page !== asked) onPage(place.page);
  });
  return { page: pageWithin(place.page, count), pages: count, onPage };
}
// One page of a list, and what <Pager> needs. `key` names a row. Give `about` what the list is filtered by: a new filter starts at page 1.
export function usePages<T>(items: T[], size: number, key: (item: T) => string, { about = "", open }: { about?: string; open?: string } = {}): { shown: T[]; paging: Paging } {
  const [at, setAt] = useState({ page: 1, about }), asked = at.about === about ? at.page : 1;
  if (at.about !== about) setAt({ page: 1, about });
  const pages = Array.from({ length: pagesIn(items.length, size) }, (_, i) => cut(items, i + 1, size).map(key));
  const paging = useHeldPage(pages, asked, (page) => setAt({ page, about }), open);
  return { shown: cut(items, paging.page, size), paging };
}
