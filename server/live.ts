import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { Board } from "./board.ts";
import { Channel } from "./channel.ts";
import type { Machines } from "./machines.ts";
import type { Messages } from "./messages/api.ts";
import { OldStreams } from "./old-stream.ts";
import { shown } from "./share.ts";

const KEEP_ALIVE = 15_000; // a page gives up after 35 seconds of silence, another board after 40

// Everybody who listens: pages, and boards of other machines, which get only what this computer has.
export class Live {
  old: OldStreams;
  #board: Board;
  #machines: Machines;
  #messages: Messages;
  #pages: Channel;
  #boards: Channel;
  #stale = false; // the readers were told that the data is old
  // A reader sends nothing, so its messages have a small limit. Large ones to it are packed, and no memory is kept for that.
  #sockets = new WebSocketServer({
    noServer: true, clientTracking: false, maxPayload: 1024,
    perMessageDeflate: { threshold: 4096, serverNoContextTakeover: true, clientNoContextTakeover: true, zlibDeflateOptions: { level: 4 } },
  });

  constructor(board: Board, machines: Machines, messages: Messages) {
    this.#board = board;
    this.#machines = machines;
    this.#messages = messages;
    this.#pages = new Channel(() => board.built && shown(machines.all(board.built)));
    this.#boards = new Channel(() => board.built && shown(machines.own(board.built)));
    this.old = new OldStreams(board, machines, () => this.#count());
    board.on("change", () => {
      this.#boards.push(this.#stale);
      if (this.#stale) this.#pages.push(true);
      this.#stale = false;
    });
    machines.on("change", () => this.#pages.push());
    board.on("stale", () => {
      this.#stale = true;
      for (const c of [this.#pages, this.#boards]) this.#warn(c);
    });
    for (const event of ["activity", "story"] as const) {
      board.on(event, (items: unknown[]) => this.#boards.tell(event, items));
      machines.on(event, (items: unknown[]) => this.#pages.tell(event, items));
    }
    // It only says that there is news. `tell` keeps it for a slow page, and needs one of its own names for that.
    messages.on("news", () => this.#pages.tell("messages" as "story", []));
    setInterval(() => [this.#pages, this.#boards, this.old].forEach((c) => c.check()), KEEP_ALIVE).unref();
  }

  open(req: IncomingMessage, socket: Duplex, head: Buffer, own: boolean): void {
    this.#sockets.handleUpgrade(req, socket, head, (ws: WebSocket) => void this.#join(ws, own ? this.#boards : this.#pages));
  }

  async #join(ws: WebSocket, channel: Channel): Promise<void> {
    let open = true;
    ws.on("error", () => {}); // "close" follows
    ws.on("message", () => ws.close(1008, "This address only sends"));
    ws.on("pong", () => channel.heard(ws));
    ws.on("close", () => {
      open = false;
      channel.remove(ws);
      this.#count();
    });
    if (channel === this.#pages) this.#machines.seen();
    await this.#board.current().catch(() => {});
    if (!open) return;
    channel.add(ws);
    this.#count();
    this.#warn(channel, ws);
    this.#board.summarise();
  }

  #warn(channel: Channel, to?: WebSocket): void {
    if (this.#board.stale) channel.say({ event: "stale", data: this.#board.stale }, to);
  }

  #count(): void {
    this.#machines.viewers = this.#messages.viewers = this.#pages.readers.size;
    this.#board.viewers = this.#pages.readers.size + this.#boards.readers.size + this.old.size;
  }
}
