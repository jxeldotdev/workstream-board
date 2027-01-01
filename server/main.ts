import { lstatSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { parseArgs, USAGE, type Options } from "./args.ts";
import { Board } from "./board.ts";
import { serve } from "./http.ts";
import { Machines } from "./machines.ts";
import { Messages } from "./messages/api.ts";
import { planBytes } from "./plans.ts";
import { appVersion } from "./version.ts";

const TRIES = 10;

if (process.argv[2] === "--version") {
  console.log(appVersion());
  process.exit(0);
}

let options: Options;
try {
  const check = process.argv[2] === "--check"; // only says whether the options after it are right
  options = parseArgs(process.argv.slice(check ? 3 : 2));
  if (check && options.bucket) await (await import("./sync/board.ts")).checkPlace(options.bucket);
  if (check) process.exit(0);
} catch (error) {
  console.error(`${(error as Error).message}\n${USAGE}`);
  process.exit(2);
}

const HOST = "127.0.0.1"; // the board has no login, so it opens only on this computer
const { port } = options;
const board = new Board(options);
const machines = new Machines(board, options);
const messages = new Messages(options.messages, options.owner, options.state);
const server = serve(board, appVersion(), machines, messages, options.owner);
const tries = options.strictPort ? 1 : TRIES;

function listen(at: number): Promise<number> {
  return new Promise((done, fail) => {
    const ready = () => {
      server.off("error", failed);
      done((server.address() as AddressInfo).port);
    };
    const failed = (error: Error) => {
      server.off("listening", ready);
      fail(error);
    };
    server.once("error", failed);
    server.once("listening", ready);
    server.listen(at, HOST);
  });
}

if (options.socket) {
  const path = options.socket;
  const old = lstatSync(path, { throwIfNoEntry: false });
  if (old && !old.isSocket()) {
    console.error(`${path} is there already and is no socket`);
    process.exit(1);
  }
  rmSync(path, { force: true });
  process.umask(0o077);
  server.listen(path, () => console.log(`Workstream board: ${path}`));
}
for (let i = 0; !options.socket; i++) {
  try {
    const used = await listen(port ? port + i : 0);
    console.log(`Workstream board: http://${HOST}:${used}`);
    break;
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    if (code === "EADDRINUSE" && port && i < tries - 1) continue;
    console.error(code === "EADDRINUSE" ? (tries === 1 ? `Port ${port} is in use` : `Ports ${port} to ${port + tries - 1} are in use`) : message);
    process.exit(1);
  }
}
board.start();
machines.start();
messages.start();

const LONGEST_STOP = 3000; // milliseconds for the files that are synced right now
let stopSync: (() => Promise<void>) | null = null;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (!stopSync) process.exit(0);
    setTimeout(() => process.exit(0), LONGEST_STOP);
    void stopSync().finally(() => process.exit(0));
    stopSync = null; // a second signal does not wait
  });
}
if (options.bucket) {
  const { BoardSync } = await import("./sync/board.ts");
  // Before the first scan, the plans are not known.
  const source = options.pictures ? { plans: async () => (board.built && board.plans.ok ? board.plans.plans : null), read: planBytes } : null;
  const sync: InstanceType<typeof BoardSync> = new BoardSync({ plans: options.plans, state: options.state, bucket: options.bucket }, board.followSync(() => sync.status(), () => sync.pictures), source);
  stopSync = () => sync.stop();
  void sync.start();
}
