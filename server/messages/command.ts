// `workstream-board msg`: agents write to the store directly, so it also works when the board is off.
// No command makes an "answer" event: only the page does.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { mask, maskDeep } from "../mask.ts";
import { checkBrief, oneLine, plain, TEMPLATE, TEMPLATE_HELP } from "./brief.ts";
import { askerKey, closes, concerned, concernsFrom, messageState, newsFor, readerKey, takesPart, unread, type News } from "./state.ts";
import { AlreadyClosed, appendAll, MaybeStored, newEvent, openStore, stateFolder, storeAddress, UnknownCursor, type Store } from "./store.ts";
import type { Author, Decision, Item, MessageState, Thread } from "./types.ts";

const EXIT = { failed: 1, wrong: 2, noAnswer: 3, withdrawn: 4, message: 5 };
const TIMEOUT = 100; // seconds. A shell tool of an agent often stops a command after 120
const SHOWN = 20; // threads, or items of one thread
const LONGEST = 20_000; // characters of one message
const HOOK = { time: 2000, item: 2000, all: 9000, away: 60_000, lock: 10_000 }; // milliseconds, but characters for item and all. Claude Code takes 10,000 in one go
const SENDS = ["new", "say", "ask", "withdraw"];
const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "PostToolBatch", "Stop"];
const me = `${process.env.BOARD_COMMAND || "workstream-board"} msg`;

const USES = {
  new: `new "<title>" [--plan <name>] [--ticket 03] [--text <text or ->]`,
  say: `say <thread> <text or ->`,
  ask: `ask <thread> --file <brief.json or ->`,
  inbox: `inbox`,
  read: `read <thread or decision> [--all]`,
  list: `list [--open] [--all]`,
  wait: `wait <decision> [--timeout ${TIMEOUT}]`,
  withdraw: `withdraw <decision> "<why>"`,
  copy: `copy <address of a store> <address of another>`,
  hook: `hook`,
};
type Name = keyof typeof USES;

const TO_ASK = `  ${me} ask --template > brief.json
  ${me} ${USES.ask}
Fill in the brief for a reader who knows nothing about the work. Then go on at once with the option that you recommend, and change course if the answer is another one. Look in the inbox between steps and before you finish.`;
const SHARED = `A - reads the text from standard input, which is safest for text with quotes or backticks: ... - <<'EOF'
--json prints JSON. --as <name> is your name. Without CLAUDE_CODE_SESSION_ID you need one that no other agent uses. A subagent needs its own too, the same in every call. --messages <address> is another store.
Exit codes: 0 good, 1 failed, 2 refused, and the error says what to write.`;
const WAIT_CODES = "For wait: 3 no answer yet, 4 withdrawn, 5 the person wrote a message and did not answer yet.";

const HELP = `Write to the person on the workstream board, and ask for decisions. Only the person can answer, on the page.

  ${USES.new}
        Start a thread, one for each piece of work, and print its id.
  ${USES.say}
        Write in it, in Markdown.
  ask --template
        Print a brief to fill in.
  ${USES.ask}
        Ask for a decision, and print its id.
  ${USES.inbox}
        Show the answers and messages that are new for you.
  ${USES.read}
        Show a thread, or one decision with its whole brief.
  ${USES.list}
        Show the threads, or only those with an open decision.
  ${USES.wait}
        Wait for an answer, only when you have nothing else to do.
  ${USES.withdraw}
        Take a question back.
  ${USES.copy}
        Copy all messages of one store to another. You can run it again.
  hook
        For the hooks of Claude Code. See: hook --help

To get a decision:
${TO_ASK}

${SHARED} ${WAIT_CODES}
More about one command, such as: ${me} ask --help`;

// What the help of one command says under its use.
const ABOUT: Record<Exclude<Name, "hook">, string> = {
  new: `Starts a thread, one for each piece of work, and prints its id.
--plan is the name of a plan folder and --ticket a number in it, so the thread links to them on the board. --text is a first message.`,
  say: "Writes a message in a thread, in Markdown.",
  ask: `Asks for a decision in a thread, and prints its id. It refuses a brief that is not complete, and says what is missing.
${TO_ASK}

${TEMPLATE_HELP}`,
  inbox: "Shows the answers and messages that are new for you, in the threads that you began or wrote in. It then counts them as read.",
  read: "Shows a thread with its last items and all that is new for you, or one decision with its whole brief. --all shows every item.",
  list: `Shows the ${SHOWN} newest threads, or all of them with --all. --open shows only those with an open decision.`,
  wait: `Waits for the answer to a decision and prints it. Use it only when you have nothing else to do.
--timeout is in seconds. Without it, it waits ${TIMEOUT} seconds, and not at all when you went ahead.
${WAIT_CODES}`,
  withdraw: "Takes a question back, with the reason. An answer that came first stays.",
  copy: `Copies every message, question and answer of the first store to the second, and changes nothing in the first.
Run it again to add what came later. Nothing is there twice. A decision that is closed in the second store keeps the answer that it has there.
An address is such as sqlite:/full/path/messages.db or s3://bucket/folder?region=auto&endpoint=https://...`,
};
const helpOf = (name: Name) => (name === "hook" ? HOOK_HELP : `${me} ${USES[name]}\n\n${ABOUT[name]}\n\n${SHARED}`);

const HOOK_HELP = `Prints what is new for the session, and nothing when nothing is. Add it to the "hooks" in ~/.claude/settings.json:
${JSON.stringify(Object.fromEntries(["UserPromptSubmit", "PostToolUse", "Stop"].map((e) => [e, [{ hooks: [{ type: "command", command: `${me} hook`, timeout: 5 }] }]])), null, 2)}`;

// A call that cannot work as it is written. The text says what to write.
class Refused extends Error {}

type Call = { args: string[]; as?: string; plan?: string; ticket?: string; text?: string; file?: string; timeout?: string; template?: boolean; open?: boolean; all?: boolean; refresh?: boolean; json?: boolean; messages?: string };

const FLAGS: Record<Name, string[]> = { new: ["plan", "ticket", "text"], say: [], ask: ["file", "template"], inbox: [], read: ["all"], list: ["open", "all"], wait: ["timeout"], withdraw: [], copy: [], hook: ["refresh"] };
const YES_NO = ["template", "open", "all", "refresh", "json", "help"];

function parse(name: Name, argv: string[]): Call & { help?: boolean } {
  const flags = [...FLAGS[name], "as", "json", "messages", "help"];
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: Object.fromEntries(flags.map((f) => [f, { type: YES_NO.includes(f) ? "boolean" : "string" } as const])) });
    return { ...values, args: positionals };
  } catch (error) {
    throw new Refused(`${(error as Error).message.split(/\. (?=To )/)[0]}\nWrite: ${me} ${USES[name]}\nText that begins with - goes in through standard input: give - in its place.`);
  }
}

// The arguments of a call, as many as it needs.
function take(call: Call, name: Name, count: number): string[] {
  if (call.args.length > count) throw new Refused(`There are too many words. Put text in quotes.\nWrite: ${me} ${USES[name]}`);
  if (call.args.length < count || call.args.some((a) => !a.trim())) throw new Refused(`Something is missing.\nWrite: ${me} ${USES[name]}`);
  return call.args;
}

function author(call: Call, session = process.env.CLAUDE_CODE_SESSION_ID?.trim() || null): Author {
  if (call.as === undefined && !session) throw new Refused("The board does not know who you are. Add --as <name> with a name that no other agent uses, such as late-trains-map, and the same one in every call. Agents with one name take the answers of each other.");
  const name = oneLine(call.as ?? "Claude");
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u.test(name)) throw new Refused("--as takes a name of letters, digits, spaces, dots and hyphens, at most 40.");
  return { kind: "agent", name, session, machine: hostname().split(".")[0]!.toLowerCase() || "this-computer" };
}

async function input(): Promise<string> {
  if (process.stdin.isTTY) throw new Refused("There is no standard input. Give the text itself, or: ... - <<'EOF'");
  let all = "";
  process.stdin.setEncoding("utf8");
  for await (const part of process.stdin) all += part;
  return all;
}

async function words(given: string): Promise<string> {
  const text = plain(given === "-" ? await input() : given);
  if (!text) throw new Refused("The text is empty. Write what the reader needs to know.");
  if (text.length > LONGEST) throw new Refused(`The text has ${text.length} characters, and ${LONGEST} is the most. Write a summary and link to the rest.`);
  return text;
}

// Hides secrets in what an agent wrote, and tells the agent where. The value itself is never printed.
function hide<T>(value: T): T {
  const safe = maskDeep(value);
  const places = hiddenIn(value, safe, "");
  if (places.length) console.error(`What looks like a secret is stored as [hidden]:\n${places.map((p) => `- ${p}`).join("\n")}\nIf it was a real secret, tell the person where it is, never its value. If it was not, write it again in other words.`);
  return safe;
}

function hiddenIn(before: unknown, after: unknown, name: string): string[] {
  if (typeof before === "string" && typeof after === "string") {
    if (before === after) return [];
    return [...oneLine(after).matchAll(/(?:(?<!\S)\S.{0,59})?\[hidden\](?:.{0,59}\S(?!\S))?/g)].map((m) => `${name}: "${m[0]}"`);
  }
  if (typeof before !== "object" || before === null) return [];
  return Object.entries(before).flatMap(([k, v]) => hiddenIn(v, (after as Record<string, unknown>)[k], name ? `${name}.${k}` : k));
}

// True when the messages are in a bucket, where everybody with its key can write an answer.
let isInBucket = false;
const withBucket = (name: string, value: unknown) => (name === "via" && isInBucket ? `${value}, through the bucket` : value);
const print = (call: Call, value: unknown, text: string) => console.log(call.json ? JSON.stringify(value, withBucket) : text);

async function using<T>(call: Call, work: (store: Store) => Promise<T>): Promise<T> {
  const address = storeAddress(call.messages);
  isInBucket = address.startsWith("s3:");
  const store = await openStore(address, stateFolder());
  try {
    return await work(store);
  } finally {
    await store.close();
  }
}

const load = async (store: Store): Promise<MessageState> => messageState((await store.since(null)).events);
const allDecisions = (state: MessageState) => state.threads.flatMap((t) => t.decisions);

// An id of anything in a thread also finds the thread.
function findThread(state: MessageState, given: string): Thread {
  const id = given.toUpperCase();
  const thread = state.threads.find((t) => t.id === id || t.items.some((e) => e.id === id));
  if (!thread) throw new Refused(`There is no thread ${oneLine(given).slice(0, 60)}. See the ids with: ${me} list\nOr start one: ${me} ${USES.new}`);
  return thread;
}

function findDecision(state: MessageState, given: string): Decision {
  const id = given.toUpperCase();
  const decision = allDecisions(state).find((d) => d.id === id);
  if (decision) return decision;
  const open = (state.threads.find((t) => t.id === id)?.decisions ?? []).filter((d) => d.state === "open");
  if (open.length) throw new Refused(`That is a thread. Its open decisions are:\n${open.map((d) => `  ${d.id} ${d.title}`).join("\n")}`);
  throw new Refused(`There is no decision ${oneLine(given).slice(0, 60)}. See the open ones with: ${me} list --open`);
}

// ---- What an agent reads. Lines after the first are indented, so a text cannot look like a message of somebody else.

const indent = (text: string) => text.replace(/[\n\u2028\u2029]/g, "\n  ");
const who = (a: Author) => (a.kind === "person" ? a.name : `agent ${a.name}`);
const when = (at: string) => `${at.slice(0, 16).replace("T", " ")}Z`;
const place = (t: Thread) => (t.plan ? ` (${t.plan}${t.ticket ? ` ${t.ticket}` : ""})` : "");
const chosen = (d: Decision, key: string) => `${key} (${d.brief.options.find((o) => o.key === key)?.label ?? "?"})`;

function status(d: Decision): string {
  if (d.state === "open") return d.holds ? "waits for an answer" : `went ahead with ${chosen(d, d.brief.recommend.key)}, open to change`;
  if (d.closing?.type === "answer") return d.closing.key ? `answered ${chosen(d, d.closing.key)}` : "answered in words";
  return "withdrawn";
}

// What an answer means for the agent that asked.
function next(d: Decision, key: string | null, text: string): string {
  const { recommend, options, meanwhile, waits } = d.brief;
  if (key === null) return "This is an answer in words, not one of your options. Do what it says.";
  const also = text ? "\nWhere the words above say something else, do what the words say." : "";
  if (key === recommend.key) return (waits === null ? "This is what you went ahead with, so go on." : "This is what you recommended. Go on with it now.") + also;
  return `You recommended ${recommend.key}, so change to ${key}: ${options.find((o) => o.key === key)?.what ?? ""}\nYour plan for this: ${meanwhile}${also}`;
}

// Another agent in the session of this reader.
const isAnother = (a: Author, reader: Author) => readerKey(a) === readerKey(reader) && askerKey(a) !== askerKey(reader);

// Names the other agents of the session that a message of the person is for, and that did not see it yet.
function passOn(e: Item, t: Thread, reader: Author): string[] {
  if (e.by.kind !== "person") return [];
  const at = t.items.indexOf(e);
  return concerned(t).filter((a) => isAnother(a, reader) && concernsFrom(t, a) <= at && (t.seen[askerKey(a)] ?? 0) <= at).map((a) => {
    const open = t.decisions.find((d) => d.state === "open" && askerKey(d.by) === askerKey(a));
    const why = open ? `has an open question here: "${open.title}",` : askerKey(t.by) === askerKey(a) ? "began this thread" : "asked in this thread";
    return `(Agent ${a.name} ${why} and has not seen this. If that is not you, pass it on.)`;
  });
}

function show(e: Item, t: Thread, reader: Author): string {
  const head = `${when(e.at)} ${who(e.by)}`;
  if (e.type === "message") return indent([`${head}: ${e.text}`, ...passOn(e, t, reader)].join("\n"));
  if (e.type === "decision") {
    const d = t.decisions.find((x) => x.id === e.id)!;
    return indent(`${head} asks: ${e.title} [decision ${e.id}, ${status(d)}]\n${e.brief.question}\n${e.brief.options.map((o) => `${o.key}: ${o.label}`).join("\n")}`);
  }
  const d = t.decisions.find((x) => x.id === e.decision);
  if (!d) return head;
  const pass = isAnother(d.by, reader) ? [`(Agent ${d.by.name} asked this. If that is not you, pass it on.)`] : [];
  if (e.type === "withdrawn") return indent([`${head} took back "${d.title}": ${e.why}`, ...pass].join("\n"));
  const lines = [`${head} answered "${d.title}": ${e.key ? chosen(d, e.key) : "in words"}`];
  if (e.text) lines.push(e.text);
  if (isInBucket) lines.push("(This came through the bucket, so it is no proof for a step that cannot be undone. Confirm such a step with the person in your session.)");
  lines.push(...pass);
  if (readerKey(d.by) === readerKey(reader)) lines.push(next(d, e.key, e.text));
  return indent(lines.join("\n"));
}

function whole(d: Decision, t: Thread): string {
  const b = d.brief;
  return [
    `${d.title} [decision ${d.id}, ${status(d)}]`,
    `In the thread ${t.id} ${t.title}${place(t)}, asked by ${who(d.by)} at ${when(d.at)}`,
    `Situation: ${b.situation}`,
    `Question: ${b.question}`,
    `Impact: ${b.impact}`,
    ...b.options.map((o) => `${o.key}: ${o.label}\nDoes: ${o.what}\nResult: ${o.result}\nRisk: ${o.risk}`),
    `Recommended: ${b.recommend.key}. ${b.recommend.why}`,
    `To go back after ${b.recommend.key}: ${b.undo}`,
    b.waits === null ? `Needs an answer first: no. The agent went ahead with ${b.recommend.key} and changes it if the answer is another option.` : `Needs an answer first: yes. ${b.waits}`,
    `Until the answer comes: ${b.meanwhile}`,
    ...b.links.map((l) => `Link: ${l.text} ${l.url}`),
  ].map(indent).join("\n");
}

// ---- What is new for one agent.

const newsText = (news: News[], reader: Author) => news.map(({ thread: t, items }) => `${t.title}${place(t)} [thread ${t.id}]\n${items.map((e) => show(e, t, reader)).join("\n")}`).join("\n\n");
const markRead = (store: Store, thread: Thread, by: Author, last: Item | undefined) => (last ? store.append(newEvent({ type: "read", thread: thread.id, by, upTo: last.id })) : undefined);

// Prints first, because news that shows twice is better than news that is lost.
async function catchUp(store: Store, news: News[], by: Author): Promise<void> {
  for (const { thread, items } of news) await markRead(store, thread, by, items.at(-1));
}

// ---- The commands. Each gives its exit code, or nothing for 0.

const COMMANDS: Record<Name, (call: Call) => Promise<number | void>> = {
  async new(call) {
    const by = author(call);
    const title = oneLine(take(call, "new", 1)[0]!);
    if (title.length < 4 || title.length > 120) throw new Refused("Give the thread a title of 4 to 120 characters that says what the work is.");
    if (call.ticket && !call.plan) throw new Refused("A ticket belongs to a plan. Add --plan <name>, the name of its folder.");
    const plan = call.plan ? oneLine(basename(call.plan)) : null;
    const ticket = call.ticket ? oneLine(call.ticket).padStart(2, "0") : null;
    const text = call.text === undefined ? null : await words(call.text);
    const safe = hide({ title, plan, ticket, text });
    const thread = newEvent({ type: "thread", by, title: safe.title, plan: safe.plan, ticket: safe.ticket });
    await using(call, async (store) => {
      await appendAll(store, [thread, ...(safe.text ? [newEvent({ type: "message", thread: thread.id, by, text: safe.text })] : [])]);
    });
    print(call, { thread: thread.id }, thread.id);
  },

  async say(call) {
    const by = author(call);
    const [id, given] = take(call, "say", 2);
    const { text } = hide({ text: await words(given!) });
    await using(call, async (store) => {
      const state = await load(store);
      const thread = findThread(state, id!);
      const event = newEvent({ type: "message", thread: thread.id, by, text });
      await store.append(event);
      const count = unread(thread, by).length;
      print(call, { message: event.id, thread: thread.id, unread: count }, count ? `Sent. This thread has ${count} new for you: ${me} read ${thread.id}` : "Sent.");
    });
  },

  async ask(call) {
    if (call.template) {
      console.log(JSON.stringify(TEMPLATE, null, 2));
      console.error(`\n${TEMPLATE_HELP}\nThen: ${me} ${USES.ask}`);
      return;
    }
    const by = author(call);
    const [id] = take(call, "ask", 1);
    if (!call.file) throw new Refused(`A decision needs a brief.\nGet the form: ${me} ask --template > brief.json\nThen: ${me} ask ${id} --file brief.json`);
    const brief = await readBrief(call.file);
    await using(call, async (store) => {
      const thread = findThread(await load(store), id!);
      const checked = checkBrief(brief, thread.plan);
      if ("wrong" in checked) throw new Refused(`Not asked. The reader needs more, so correct ${checked.wrong.length === 1 ? "this" : "these"} and ask again:\n${checked.wrong.map((w) => `- ${w}`).join("\n")}`);
      const safe = hide(checked);
      const same = thread.decisions.find((d) => d.state === "open" && d.title === safe.title);
      if (same) throw new Refused(`This question is open already: ${same.id}. Go on with your work.\nTo ask it in another way, first: ${me} withdraw ${same.id} "<why>"`);
      const event = newEvent({ type: "decision", thread: thread.id, by, ...safe });
      await store.append(event);
      const key = safe.brief.recommend.key;
      const go = `${key} (${safe.brief.options.find((o) => o.key === key)!.label})`;
      print(call, { decision: event.id, thread: thread.id, waits: safe.brief.waits !== null, goOnWith: safe.brief.waits === null ? key : null }, [
        `Asked. Decision ${event.id}`,
        ...(safe.brief.waits === null
          ? [`Go on now with ${go}. Do not wait for the answer.`, `Look between steps and before you finish: ${me} inbox`]
          : ["Only this step waits. Do everything around it now, then other work.", `Look between steps: ${me} inbox`, `With nothing else left, run this in the background: ${me} wait ${event.id} --timeout 1700`]),
      ].join("\n"));
    });
  },

  async inbox(call) {
    const by = author(call);
    take(call, "inbox", 0);
    await using(call, async (store) => {
      const news = newsFor(await load(store), by);
      print(call, news.map(({ thread: t, items }) => ({ thread: t.id, title: t.title, items })), newsText(news, by) || "Nothing new.");
      await catchUp(store, news, by);
    });
  },

  async read(call) {
    const by = author(call);
    const [id] = take(call, "read", 1);
    await using(call, async (store) => {
      const state = await load(store);
      const thread = findThread(state, id!);
      const decision = thread.decisions.find((d) => d.id === id!.toUpperCase());
      if (decision) return print(call, decision, `${whole(decision, thread)}${decision.closing ? `\n${show(decision.closing, thread, by)}` : ""}`);
      const news = unread(thread, by);
      const last = Math.max(0, thread.items.length - SHOWN);
      // Somebody who takes part sees everything that is new. A new reader starts with the last items.
      const from = news.length && takesPart(thread, readerKey(by)) ? Math.min(last, thread.items.indexOf(news[0]!)) : last;
      const items = call.all || call.json ? thread.items : thread.items.slice(from);
      const hidden = thread.items.length - items.length;
      const { seen: _, ...rest } = thread;
      print(call, rest, [
        `${thread.title}${place(thread)} [thread ${thread.id}], begun by ${who(thread.by)}`,
        ...(hidden ? [`${hidden} older: ${me} read ${thread.id} --all`] : []),
        ...items.map((e) => show(e, thread, by)),
        ...(thread.items.length ? [] : ["No messages yet."]),
      ].join("\n"));
      // Also what another agent of the session saw first, so that it is not new again when this agent asks here.
      const mine = thread.seen[askerKey(by)] ?? 0;
      await markRead(store, thread, by, thread.items.findLast((e, i) => i >= mine && askerKey(e.by) !== askerKey(by)));
    });
  },

  async list(call) {
    take(call, "list", 0);
    const by = call.as || process.env.CLAUDE_CODE_SESSION_ID ? author(call) : null;
    await using(call, async (store) => {
      const open = (t: Thread) => t.decisions.filter((d) => d.state === "open");
      const found = (await load(store)).threads.filter((t) => !call.open || open(t).length);
      const threads = call.all ? found : found.slice(0, SHOWN);
      const rows = threads.map((t) => ({ thread: t, fresh: by ? unread(t, by).length : 0 }));
      const line = ({ thread: t, fresh }: (typeof rows)[number]) => {
        const counts = [`${t.items.length} item${t.items.length === 1 ? "" : "s"}`, ...(fresh ? [`${fresh} new for you`] : []), ...(open(t).length && !call.open ? [`${open(t).length} open`] : []), when(t.lastAt)];
        return [`${t.id} ${t.title}${place(t)} - ${counts.join(", ")}`, ...(call.open ? open(t).map((d) => `  ${d.id} ${d.title} - ${status(d)}`) : [])].join("\n");
      };
      print(call, rows.map(({ thread: t, fresh }) => ({ thread: t.id, title: t.title, plan: t.plan, ticket: t.ticket, lastAt: t.lastAt, items: t.items.length, unread: fresh, open: open(t).map((d) => ({ decision: d.id, title: d.title, waits: d.holds })) })), [
        ...rows.map(line),
        ...(found.length > threads.length ? [`${found.length - threads.length} older: ${me} list ${call.open ? "--open " : ""}--all`] : []),
        ...(found.length ? [] : [call.open ? "No open decisions." : `No threads yet. Start one: ${me} ${USES.new}`]),
      ].join("\n"));
    });
  },

  async wait(call) {
    const by = author(call);
    const [id] = take(call, "wait", 1);
    const timeout = call.timeout === undefined ? null : Number(call.timeout);
    if (timeout !== null && !(call.timeout!.trim() && timeout >= 0 && timeout <= 86_400)) throw new Refused("--timeout takes seconds, from 0 to 86400.");
    return await using(call, async (store) => {
      const local = /^(?:sqlite|files):/.test(storeAddress(call.messages));
      let { events, cursor } = await store.since(null);
      let state = messageState(events);
      const first = findDecision(state, id!);
      const goOn = first.brief.waits === null;
      const end = Date.now() + (timeout ?? (goOn ? 0 : TIMEOUT)) * 1000;
      for (let failure: unknown = null; ; ) {
        const decision = findDecision(state, id!);
        const thread = findThread(state, id!);
        const items = unread(thread, by);
        const wrote = items.some((e) => e.type === "message" && e.by.kind === "person");
        if (decision.state !== "open" || wrote) {
          // The answer comes first, also when this agent saw it before.
          const closing = decision.closing;
          const lines = [...(closing ? [closing] : []), ...items.filter((e) => e.id !== closing?.id)].map((e) => show(e, thread, by));
          if (!closing) lines.push(`No answer yet, but a message. Reply with: ${me} say ${thread.id} <text or ->\nThen wait again.`);
          print(call, { state: decision.state, answer: closing?.type === "answer" ? { key: closing.key, text: closing.text, ...(isInBucket && { via: closing.via }) } : null, news: items }, lines.join("\n"));
          await markRead(store, thread, by, items.at(-1));
          return decision.state === "answered" ? 0 : closing ? EXIT.withdrawn : EXIT.message;
        }
        const left = end - Date.now();
        if (left <= 0) {
          if (failure) throw failure;
          print(call, { state: "open", answer: null, news: [] }, goOn
            ? `No answer yet, and you do not need one. Go on with ${chosen(decision, decision.brief.recommend.key)}.${timeout === null ? " To wait all the same, add --timeout <seconds>." : ""}`
            : `No answer yet. Do other work and look again later: ${me} inbox\nWith nothing else left, run this in the background: ${me} wait ${decision.id} --timeout 1700`);
          return EXIT.noAnswer;
        }
        await sleep(Math.min(left, local ? 500 : 3000));
        // A store on the network can be away for a moment. Only a failure at the end counts.
        try {
          const page = await store.since(cursor);
          failure = null;
          cursor = page.cursor;
          if (page.events.length) state = messageState((events = events.concat(page.events)));
        } catch (error) {
          failure = error;
        }
      }
    });
  },

  async withdraw(call) {
    const by = author(call);
    const [id, given] = take(call, "withdraw", 2);
    const { why } = hide({ why: await words(given!) });
    if (why.length < 10) throw new Refused("Say in a few words why the question is no longer needed.");
    await using(call, async (store) => {
      const refuse = (state: MessageState, d: Decision) => new Refused(`Too late, this decision is closed:\n${show(d.closing!, findThread(state, d.id), by)}`);
      const state = await load(store);
      const decision = findDecision(state, id!);
      if (decision.closing) throw refuse(state, decision);
      try {
        await store.append(newEvent({ type: "withdrawn", thread: decision.thread, by, decision: decision.id, why }));
      } catch (error) {
        if (!(error instanceof AlreadyClosed)) throw error;
        const now = await load(store);
        throw refuse(now, findDecision(now, decision.id));
      }
      print(call, { decision: decision.id, state: "withdrawn" }, "Withdrawn.");
    });
  },

  async copy(call) {
    const [from, to] = take(call, "copy", 2).map((address) => storeAddress(address));
    const open = async <T>(address: string, work: (store: Store) => Promise<T>) => {
      const store = await openStore(address);
      try {
        return await work(store);
      } finally {
        await store.close();
      }
    };
    const { events } = await open(from!, (store) => store.since(null));
    if (!events.length) throw new Refused("There are no messages in the first store. See if its address is right.");
    await open(to!, async (store) => {
      const there = (await store.since(null)).events;
      const ids = new Set(there.map((e) => e.id)), closed = new Set(there.map(closes));
      const missing = events.filter((e) => !ids.has(e.id));
      const wanted = missing.filter((e) => closes(e) === null || !closed.has(closes(e)));
      await appendAll(store, wanted);
      const other = missing.length - wanted.length;
      print(call, { copied: wanted.length, there: events.length - missing.length, otherAnswer: other }, [
        `Copied ${wanted.length} of ${events.length}. ${events.length - missing.length} were there already.`,
        ...(other ? [`${other} not copied, because the decision is closed in the second store with another answer.`] : []),
      ].join("\n"));
    });
  },

  async hook(call) {
    const address = storeAddress(call.messages);
    const far = (isInBucket = address.startsWith("s3:"));
    // bin/workstream-board starts this in the background, so that no agent waits for the network.
    if (call.refresh) return far ? void (await using(call, (store) => store.since(null))) : undefined;
    // A slow store must never hold up the agent. What is not shown now comes with the next call.
    let slow = () => {};
    setTimeout(() => (slow(), process.exit(0)), HOOK.time).unref();
    const about = process.stdin.isTTY ? {} : (JSON.parse((await input()) || "{}") as { session_id?: string; agent_id?: string; hook_event_name?: string });
    const event = about.hook_event_name ?? "PostToolUse";
    // A subagent shares the session. The news is for the agent that leads it.
    if (about.agent_id || !HOOK_EVENTS.includes(event)) return;
    const session = about.session_id || process.env.CLAUDE_CODE_SESSION_ID;
    if (!session) return;
    const by = author(call, session);
    const files = hookFiles(address, session);
    // Hooks of parallel tool calls run at the same time. One of them tells the news.
    // The last look before the agent stops is never skipped.
    if ((event !== "Stop" && files.isAway()) || !files.lock()) return;
    slow = files.setAway;
    // Only the last look before the agent stops asks a store on the network itself.
    const copied = far && event !== "Stop";
    // The news is told, so a failure now must not make the whole hook fail: Claude Code would throw the news away.
    const tellStore = async (news: News[], store?: Store) => {
      try {
        await (copied ? news.length && using(call, (real) => catchUp(real, news, by)) : catchUp(store!, news, by));
      } catch {
        slow();
      }
    };
    const look = async (store: Store) => {
      const mark = files.looked();
      const read = (await nothingSince(store, mark.cursor)) ? null : await store.since(null);
      // The store answered. If only the writing is slow now, the next hook may ask again. A copy always answers.
      if (!copied) slow = () => {};
      if (!read) {
        // What was told can still count as new, when the store did not answer then.
        if (copied) await tellStore(newsFor(await load(store), by));
        return;
      }
      const { events, cursor } = read;
      const all = newsFor(messageState(events), by);
      const { news, text } = fit(all, by);
      const done = news.reduce((n, x) => n + x.items.length, 0) === all.reduce((n, x) => n + x.items.length, 0);
      if (!news.length) return mark.save(cursor);
      const additionalContext = `New on the workstream board, in the threads of this session:\n\n${text}\n\nTo reply: ${me} ${USES.say}`;
      console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext } }));
      // Saved first, so that a store that cannot be written does not bring the same news again.
      if (done) mark.save(cursor);
      await tellStore(news, store);
    };
    await (copied ? look((await import("./store/copy.ts")).openCopyAlone(address, stateFolder())) : using(call, look));
  },
};

// What the hooks of a session tell each other. Without these files a hook only takes longer or says something twice.
function hookFiles(address: string, session: string) {
  const folder = join(stateFolder(), "looked");
  const name = (text: string) => join(folder, createHash("sha256").update(text).digest("hex").slice(0, 32));
  const file = name(`${address}\n${session}`), lock = `${file}.lock`, away = `${name(address)}.away`;
  const write = (path: string, text: string, flag = "w") => {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(path, text, { mode: 0o600, flag });
  };
  const isYoung = (path: string, age: number) => Math.abs(Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0)) < age;
  return {
    // The store did not answer in time a moment ago, in any session.
    isAway: () => isYoung(away, HOOK.away),
    setAway() {
      try {
        write(away, "");
      } catch {}
    },
    // False when another hook of this session is at work.
    lock(): boolean {
      try {
        // A hook ends long before this, so an old lock is of one that was killed.
        // One that is not there is left alone, because another hook can make it right now.
        const old = statSync(lock, { throwIfNoEntry: false });
        if (old && Math.abs(Date.now() - old.mtimeMs) >= HOOK.lock) rmSync(lock, { force: true });
        write(lock, "", "wx");
      } catch (error) {
        return (error as NodeJS.ErrnoException).code !== "EEXIST";
      }
      process.on("exit", () => rmSync(lock, { force: true }));
      return true;
    },
    // Up to where the hook has looked, so that a call without news does not read the whole history.
    looked() {
      let cursor: string | null = null;
      try {
        cursor = readFileSync(file, "utf8") || null;
      } catch {}
      return {
        cursor,
        save(now: string | null) {
          if (now === null || now === cursor) return;
          try {
            write(file, now);
            if (cursor === null) for (const f of readdirSync(folder)) if (Date.now() - statSync(join(folder, f)).mtimeMs > 30 * 86_400_000) rmSync(join(folder, f), { force: true });
          } catch {}
        },
      };
    },
  };
}

async function nothingSince(store: Store, cursor: string | null): Promise<boolean> {
  if (cursor === null) return false;
  try {
    return (await store.since(cursor)).events.every((e) => e.type === "read");
  } catch (error) {
    if (error instanceof UnknownCursor) return false;
    throw error;
  }
}

// As much of the news as one hook can carry. The rest stays new.
function fit(news: News[], reader: Author): { news: News[]; text: string } {
  const shown: News[] = [];
  const blocks: string[] = [];
  let left = HOOK.all;
  for (const { thread, items } of news) {
    const head = `${thread.title}${place(thread)} [thread ${thread.id}]`;
    const lines: string[] = [];
    left -= head.length + 2;
    for (const e of items) {
      let line = show(e, thread, reader);
      if (line.length > HOOK.item) line = `${line.slice(0, HOOK.item)}...\n  The rest: ${me} read ${thread.id}`;
      if (line.length + 1 > left) break;
      left -= line.length + 1;
      lines.push(line);
    }
    if (!lines.length) break;
    shown.push({ thread, items: items.slice(0, lines.length) });
    blocks.push([head, ...lines].join("\n"));
    if (lines.length < items.length) break;
  }
  return { news: shown, text: blocks.join("\n\n") };
}

async function readBrief(file: string): Promise<unknown> {
  let text: string;
  try {
    text = file === "-" ? await input() : readFileSync(file, "utf8");
  } catch (error) {
    if (error instanceof Refused) throw error;
    throw new Refused(`Cannot read ${file}. Get the form: ${me} ask --template > brief.json`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Refused(`The brief is not valid JSON: ${oneLine((error as Error).message).slice(0, 200)}\nInside a text, write a new line as \\n and a quote as \\".`);
  }
}

async function main([name = "", ...argv]: string[]): Promise<number | void> {
  if (["help", "--help", "-h"].includes(name)) return console.log(HELP);
  if (!name) throw new Refused(HELP);
  if (/^(?:answer|approve|reject|decide)$/.test(name)) throw new Refused("Only the person can answer a decision, on the page of the board. Go on with the option that you recommended, or do other work.");
  if (!Object.hasOwn(USES, name)) throw new Refused(`There is no "${oneLine(name).slice(0, 40)}". Use one of: ${Object.keys(USES).join(", ")}. More: ${me} --help`);
  const call = parse(name as Name, argv);
  if (call.help) return console.log(helpOf(name as Name));
  return await COMMANDS[name as Name](call);
}

try {
  process.exitCode = (await main(process.argv.slice(2))) ?? 0;
} catch (error) {
  const { message, code } = error as NodeJS.ErrnoException;
  if (error instanceof Refused) console.error(message);
  else {
    const name = process.argv[2] ?? "";
    const maybe = error instanceof MaybeStored;
    console.error([
      ...(SENDS.includes(name) ? [maybe ? "Nobody knows if this was sent." : "Not sent. The person does not see this."] : []),
      `The messages cannot be reached: ${mask(message)}`,
      ...(code === "ERR_MODULE_NOT_FOUND" ? ["Run this once: workstream-board packages"] : []),
      name === "ask" ? "This does not hold you up. Go on with the option that you recommend. If that step needs a yes, leave it and do other work." : "Nothing waits for this. Go on with your work.",
      SENDS.includes(name) ? (maybe ? `Before you send it again, look if it is there: ${me} ${name === "new" ? "list" : "read <thread>"}` : "Send it again later with the same command.") : "Try again later.",
    ].join("\n"));
  }
  // 2 from a hook would stop the tool call of the agent.
  process.exitCode = error instanceof Refused && process.argv[2] !== "hook" ? EXIT.wrong : EXIT.failed;
}
