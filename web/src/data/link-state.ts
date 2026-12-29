// What the page knows about its data. `at` is when the data was last known to be right.
// `old` means that the server answers but cannot read its files, so there is no next try to count down to.
export type Link = { state: "connecting" | "live" | "lost"; at: number; retryAt: number; old: boolean };

export const fresh = (now: number): Link => ({ state: "live", at: now, retryAt: 0, old: false });
export const stale = (link: Link, since: string): Link => ({ state: "lost", at: Date.parse(since) || link.at, retryAt: 0, old: true });
// A tab that comes back has no news yet: if its stream drops first, the data is as old as when the tab was hidden.
export const dropped = (link: Link, heard: boolean, now: number, wait: number): Link =>
  ({ state: "lost", at: heard && link.state === "live" ? now : link.at, retryAt: now + wait, old: false });
export const hidden = (link: Link, heard: boolean, now: number): Link => (heard && link.state === "live" ? { ...link, at: now } : link);
