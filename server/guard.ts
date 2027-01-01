import type { IncomingMessage } from "node:http";

const TAILNET = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net$/;
const PRIVATE = "This board is private";

// True for a call that a page of another website makes. curl and other boards send no such header.
export const isForeign = (req: IncomingMessage) => ["cross-site", "same-site"].includes(String(req.headers["sec-fetch-site"]));

// Browsers let every website open a WebSocket to any address, and name the website in Origin. Other programs send none.
export function isOwnPage(req: IncomingMessage): boolean {
  const { origin, host } = req.headers;
  if (origin === undefined) return true;
  if (!/^https?:\/\//.test(origin) || !URL.canParse(origin)) return false;
  const page = new URL(origin), here = `${page.protocol}//${host}`;
  return URL.canParse(here) && new URL(here).host === page.host;
}

// Only the page writes. A browser always names the page of a POST in Origin, so a request without one is refused too.
export const isPagePost = (req: IncomingMessage) =>
  req.headers.origin !== undefined && isOwnPage(req) && ["same-origin", undefined].includes(req.headers["sec-fetch-site"] as string | undefined);

// It came through `tailscale serve`, which adds these. Without them it began on this computer.
export const isRemote = (req: IncomingMessage) => req.headers["x-forwarded-for"] !== undefined || req.headers["tailscale-user-login"] !== undefined;

// Says why a request gets no answer, or null. `tailscale serve` sets the login itself and replaces a forged one.
export function refusal(req: IncomingMessage, allowed: Set<string>, owner: string | null): string | null {
  const h = req.headers;
  if (h["tailscale-funnel-request"] !== undefined) return PRIVATE;
  const name = (h.host ?? "").toLowerCase().replace(/:\d+$/, "");
  // Serve also adds X-Forwarded-For, so a visitor that asks for "localhost" through it still needs the login.
  if (allowed.has(name) && !isRemote(req)) return null;
  if (!allowed.has(name) && !TAILNET.test(name)) return "This host is not allowed";
  if (!owner) return "This board has no owner yet, so it opens only on its own computer. Start it with --owner.";
  const login = h["tailscale-user-login"];
  return typeof login === "string" && login.trim().toLowerCase() === owner.toLowerCase() ? null : PRIVATE;
}
