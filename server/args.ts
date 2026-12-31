import { existsSync, readdirSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join, resolve } from "node:path";
import type { Here } from "./share.ts";

export type Options = { port: number; plans: string; claude: string[]; days: number; state: string; messages: string; summaries: boolean; summaryLimit: number } & Machine;

const SUMMARY_LIMIT = 1500; // updates in one day

// strictPort: fail when the port is taken. quiet: seconds of silence before another machine counts as asleep.
// socket: listen on this file and open no port.
type Machine = { strictPort: boolean; socket: string | null; here: Here; owner: string | null; peers: { name: string; url: string }[]; discover: boolean; quiet: number };

export const USAGE =
  "usage: node server/main.ts [--version | --check] [--port 4317] [--plans dir] [--claude dir (repeatable)] [--days 3] [--state dir] [--messages address] [--summaries on|off] [--summary-limit 1500]\n" +
  "  [--strict-port] [--socket file] [--owner login] [--name machine] [--session-url url] [--discover] [--peer name=url (repeatable)] [--quiet 40]";

const expand = (p: string) => resolve(p.replace(/^~(?=\/|$)/, homedir()));

// ~/.claude and every ~/.claude-* folder that holds transcripts.
function claudeDirs(): string[] {
  const home = homedir();
  const names = existsSync(home) ? readdirSync(home) : [];
  return names
    .filter((n) => n === ".claude" || (n.startsWith(".claude-") && existsSync(join(home, n, "projects"))))
    .map((n) => join(home, n));
}

const stateDir = () => join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "workstream-board");

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const machineName = (name: string) => name.split(".")[0].toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63) || "this-computer";

function peer(value: string): Options["peers"][number] {
  const [name, address = ""] = value.split(/=(.*)/s);
  const url = URL.canParse(address) ? new URL(address) : null;
  if (!NAME.test(name) || !url || !/^https?:$/.test(url.protocol)) throw new Error("--peer must be name=http(s)://address, with a name of a-z, 0-9 and -");
  return { name, url: url.origin };
}

// Where the messages are. `msg` runs in other folders, so a file needs its full path. No error shows the address.
function messagesAt(address: string): string {
  if (!/^[a-z0-9]+:[^\0-\x1f]+$/.test(address)) throw new Error("the address of the messages must be like sqlite:/full/path/messages.db");
  if (/^(?:sqlite|files):(?!\/|~\/)/.test(address)) throw new Error("the address of the messages needs a full path, such as sqlite:/home/ada/messages.db");
  return address;
}

// Every program on this computer can read the arguments of a process, and install writes them to a file.
function openAddress(address: string): string {
  const secret = /^[a-z0-9]+:\/\/[^/?#]*:[^/?#]*@|[?&][^=&]*(?:password|secret|token|key)[^=&]*=/i;
  if (secret.test(address)) throw new Error("--messages must not hold a password or key. Keep it where the service looks for it, such as ~/.pgpass or ~/.aws");
  return address;
}

export function parseArgs(argv: string[]): Options {
  const o: Options = { port: 4317, plans: join(homedir(), ".agents/plans"), claude: [], days: 3, state: stateDir(), messages: "", summaries: false, summaryLimit: SUMMARY_LIMIT,
    strictPort: false, socket: null, here: { name: machineName(hostname()), url: null }, owner: process.env.BOARD_OWNER?.trim() || null, peers: [], discover: false, quiet: 40 };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s);
    if (flag === "--strict-port" || flag === "--discover") {
      o[flag === "--discover" ? "discover" : "strictPort"] = true;
      continue;
    }
    const value = inline ?? argv[++i];
    if (value === undefined || value === "") throw new Error(`${flag} needs a value`);
    if (flag === "--port") o.port = Number(value);
    else if (flag === "--plans") o.plans = expand(value);
    else if (flag === "--claude") o.claude.push(expand(value));
    else if (flag === "--days") o.days = Number(value);
    else if (flag === "--state") o.state = expand(value);
    else if (flag === "--messages") o.messages = openAddress(value);
    else if (flag === "--owner") o.owner = value;
    else if (flag === "--name") o.here.name = machineName(value);
    else if (flag === "--session-url") o.here.url = value;
    else if (flag === "--peer") o.peers.push(peer(value));
    else if (flag === "--socket") o.socket = expand(value);
    else if (flag === "--quiet") o.quiet = Number(value);
    else if (flag === "--summaries" && /^(?:on|off)$/.test(value)) o.summaries = value === "on";
    else if (flag === "--summaries") throw new Error("--summaries must be on or off");
    else if (flag === "--summary-limit") o.summaryLimit = Number(value);
    else throw new Error(`unknown option ${flag}`);
  }
  if (!Number.isInteger(o.port) || o.port < 0 || o.port > 65535) throw new Error("--port must be 0 to 65535");
  if (!(o.quiet > 0)) throw new Error("--quiet must be more than 0");
  if (o.here.url && !/^https:\/\/claude\.ai\/[\w/-]+$/.test(o.here.url)) throw new Error("--session-url must be a page on https://claude.ai/");
  if (!Number.isInteger(o.summaryLimit) || o.summaryLimit < 0) throw new Error("--summary-limit must be 0 or more");
  if (!(o.days > 0)) throw new Error("--days must be more than 0");
  // The default of `msg` is the same file, as long as --state is not given.
  o.messages = messagesAt(o.messages || process.env.BOARD_MESSAGES || `sqlite:${join(o.state, "messages.db")}`);
  if (!o.claude.length) o.claude = claudeDirs();
  return o;
}
