import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Stands in for the connection to the server. The newest one is `sockets.at(-1)`.
export const sockets: FakeSocket[] = [];
class FakeSocket {
  closed = false;
  n = 0;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) { sockets.push(this); }
  // A real one tells it later, when the page may have a new connection.
  close(): void { this.closed = true; setTimeout(() => this.onclose?.()); }
}
vi.stubGlobal("WebSocket", FakeSocket);
// Without `n`, a diff has the next number.
export const send = (event: string, data: unknown = {}, n?: number) => act(() => {
  const s = sockets.at(-1)!;
  if (event === "diff") s.n = n ?? s.n + 1;
  s.onmessage!({ data: JSON.stringify({ event, n: s.n, data }) });
});

export const drop = () => act(() => sockets.at(-1)!.onclose!());

let away = false;
Object.defineProperty(document, "hidden", { get: () => away });
export const hideTab = (hidden: boolean) => act(() => {
  away = hidden;
  document.dispatchEvent(new Event("visibilitychange"));
});

// `answers` says what an address gives: a value, or null when the read fails.
export function serve(answers: (url: string) => unknown): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    const body = answers(url);
    return body === null ? new Response("", { status: 500 }) : Response.json(body);
  });
  return asked;
}

const open = new Set<() => Promise<void>>();
afterEach(async () => {
  for (const leave of open) await leave();
  vi.useRealTimers();
});

export async function mount(node: ReactNode) {
  const box = document.body.appendChild(document.createElement("div")), root = createRoot(box);
  await act(async () => root.render(node));
  const leave = () => act(async () => {
    open.delete(leave);
    root.unmount();
    box.remove();
  });
  open.add(leave);
  return { box, leave, draw: (next: ReactNode) => act(async () => root.render(next)) };
}
export const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
