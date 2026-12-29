import type { IncomingMessage, ServerResponse } from "node:http";
import type { Board } from "./board.ts";
import type { Machines } from "./machines.ts";

const MAX_MISSED = 100;

// GET /api/events?own=1, for boards from before /api/live. Remove it when every machine has a newer one.
export class OldStreams {
  #board: Board;
  #machines: Machines;
  #changed: () => void;
  #streams = new Set<ServerResponse>();
  #behind = new Map<ServerResponse, Map<string, unknown[]>>(); // with the items it missed, by event

  constructor(board: Board, machines: Machines, changed: () => void) {
    this.#board = board;
    this.#machines = machines;
    this.#changed = changed;
    board.on("change", () => this.#streams.forEach((res) => this.#push(res)));
    for (const event of ["activity", "story"]) board.on(event, (items: unknown[]) => this.#streams.forEach((res) => this.#tell(res, event, items)));
  }

  get size(): number {
    return this.#streams.size;
  }

  async open(req: IncomingMessage, res: ServerResponse): Promise<void> {
    await this.#board.current().catch(() => {});
    if (req.destroyed) return;
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
    this.#streams.add(res);
    this.#changed();
    res.on("close", () => {
      this.#streams.delete(res);
      this.#behind.delete(res);
      this.#changed();
    });
    this.#push(res);
    this.#board.summarise();
  }

  check(): void {
    this.#streams.forEach((res) => this.#behind.has(res) || res.write("event: alive\ndata: {}\n\n"));
  }

  #push(res: ServerResponse): void {
    if (!this.#board.built || this.#behind.has(res)) return;
    const sent = this.#machines.own(this.#board.built);
    if (res.write(`event: snapshot\ndata: ${JSON.stringify(sent)}\n\n`)) return;
    // A slow reader gets the newest snapshot and the newest items once it has caught up.
    const missed = new Map<string, unknown[]>();
    this.#behind.set(res, missed);
    res.once("drain", () => {
      this.#behind.delete(res);
      for (const [event, items] of missed) this.#tell(res, event, items);
      if (this.#board.built && this.#machines.own(this.#board.built) !== sent) this.#push(res);
    });
  }

  #tell(res: ServerResponse, event: string, items: unknown[]): void {
    const missed = this.#behind.get(res);
    if (missed) missed.set(event, [...items, ...(missed.get(event) ?? [])].slice(0, MAX_MISSED));
    else res.write(`event: ${event}\ndata: ${JSON.stringify(items)}\n\n`);
  }
}
