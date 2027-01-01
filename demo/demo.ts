// Writes an invented world of plans and transcripts for the board to show.
// Usage: node demo.ts <dir> [--show] [--port 4317] [--live] [--tasks 60]
// --show also serves the board on it, on --port or the next free one. --live keeps moving until it is stopped. --tasks is the size of the largest plan: 60, or fewer down to 10.
import { spawn } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { changesFile } from "../server/changes.ts";
import { openStore } from "../server/messages/store.ts";
import { parseState, planVersion } from "../server/state.ts";
import { bigWorkstream } from "./big.ts";
import type { Change, TaskState } from "../server/types.ts";
import { ACCOUNTS, AGENTS as SMALL_AGENTS, PLANS as SMALL_PLANS, PRS as SMALL_PRS, type DemoAgent, type DemoPlan, type DemoPr, type DemoTask } from "./data.ts";
import { DemoMessages } from "./messages.ts";
import { screenshot } from "./png.ts";
import { aimOf, taleOf } from "./stories.ts";
import { ENV, longLog, outputOf } from "./text.ts";

const ORG = "example-org";
const MARK = ".workstream-board-demo";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const USAGE = "usage: node demo.ts <dir> [--show] [--port 4317] [--live] [--tasks 10 to 60]";
const args = process.argv.slice(2);
const live = args.includes("--live");
const show = args.includes("--show");
const valueOf = (flag: string, usual: number) => (args.includes(flag) ? Number(args[args.indexOf(flag) + 1]) : usual);
const size = valueOf("--tasks", 60);
const port = valueOf("--port", 4317);
const rest = args.filter((a, i) => !["--live", "--show", "--tasks", "--port"].includes(a) && !["--tasks", "--port"].includes(args[i - 1]));
const [target] = rest;
if (!target || rest.length > 1 || target.startsWith("--") || !(Number.isInteger(size) && size >= 10 && size <= 60) || !(Number.isInteger(port) && port >= 0 && port <= 65535)) {
  console.error(USAGE);
  process.exit(2);
}
const big = bigWorkstream(size);
const PLANS = [...SMALL_PLANS, big.plan];
const PRS = [...SMALL_PRS, ...big.prs];
const AGENTS = [...SMALL_AGENTS, ...big.agents];
const root = resolve(target);
if (existsSync(root) && readdirSync(root).length && !existsSync(join(root, MARK))) {
  console.error(`${root} is not empty and is not a demo folder`);
  process.exit(2);
}
rmSync(root, { recursive: true, force: true });

let seed = 7;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)];

function put(path: string, body: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}

// The drawn screen of that name in demo/shots, or a plain picture when there is none.
function shotOf(file: string, n: number): Buffer {
  const drawn = join(dirname(fileURLToPath(import.meta.url)), "shots", file);
  return existsSync(drawn) ? readFileSync(drawn) : screenshot(n);
}

const kebab = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const ticketName = (t: DemoTask) => `${t.nn}-${kebab(t.title)}`;
const prUrl = (repo: string, n: number) => `https://github.com/${ORG}/${repo}/pull/${n}`;
const prLink = (repo: string, n?: number) => (n ? `[#${n}](${prUrl(repo, n)})` : "none");

function stateMd(p: DemoPlan): string {
  const stages = p.stages.map((s, i) => `| ${i + 1} ${s.name} | ${prLink(p.repo, s.pr)} | ${s.state} |`);
  const tasks = p.tasks.map((t) =>
    `| ${t.nn} | [${t.title}](tickets/${ticketName(t)}.md) | ${t.stage} | ${t.deps} | ${prLink(p.repo, t.pr)} | ${t.state} | ${t.proof ?? ""} | ${t.notes ?? ""} |`);
  return `# ${p.title}

Argument: ${p.outcome}
Caller: none${p.partOf ? `\nPart of: ${p.partOf}` : ""}

## Stages

| Stage | PR | State |
|---|---|---|
${stages.join("\n")}

## Tickets

| NN | Ticket | Stage | Depends on | Branch | State | Proof | Notes |
|---|---|---|---|---|---|---|---|
${tasks.join("\n")}

## Human gates

| Gate | State | Link |
|---|---|---|
${p.gates.map((g) => `| ${g.name} | ${g.state} | |`).join("\n")}

## Log

${p.log.map((l) => `- ${l}`).join("\n")}
`;
}

function ticketMd(p: DemoPlan, t: DemoTask): string {
  const next = p.tasks.filter((x) => x.deps.includes(t.nn)).map((x) => x.nn).join(", ") || "none";
  return `# ${t.title}

Depends on: ${t.deps}. Unblocks: ${next}.
Verify: \`npm test -- ${kebab(t.title)}\` passes when every test is ok.

## Problem

${p.answer} This task covers one part: **${t.title.toLowerCase()}**.

## Context

- The code lives in \`src/${kebab(t.title).split("-")[0]}/\`.
- The measured numbers are in \`research/numbers.md\`.

## Acceptance requirements

- [ ] ${aimOf(t.title)}
- [ ] It works on a phone and on a wide screen.
- [ ] A failed request keeps what the person typed.

## Steps

1. Write the test that fails today.
2. Make it pass with the smallest change.
3. Take a screenshot of each state.

\`\`\`ts
export function check(input: string): boolean {
  return input.trim().length > 0;
}
\`\`\`

## Open questions

None.
`;
}

function planMd(p: DemoPlan): string {
  const edges = p.tasks.flatMap((t) => (t.deps.match(/\d+/g) ?? []).map((d) => `  T${d} --> T${t.nn}`));
  return `# ${p.title}

## Answer

${p.answer}

**Outcome:** ${p.outcome}

## Tickets

| NN | Ticket | Depends on |
|---|---|---|
${p.tasks.map((t) => `| ${t.nn} | [${t.title}](tickets/${ticketName(t)}.md) | ${t.deps} |`).join("\n")}

## Task DAG

\`\`\`mermaid
flowchart LR
${p.tasks.map((t) => `  T${t.nn}["${t.nn} ${t.title}"]`).join("\n")}
${edges.join("\n")}
\`\`\`

## Human gates

${p.gates.map((g) => `- ${g.name}`).join("\n")}

## Rollback

Each task is one pull request, so a revert undoes it.
`;
}

const planDir = (p: DemoPlan) => join(root, "plans", p.slug);

function writePlan(p: DemoPlan, i: number): void {
  const dir = planDir(p);
  put(join(dir, "goal.md"), `# Goal: ${p.title}\n\n- **End state:** ${p.outcome}\n- **Boundaries:** \`${ORG}/${p.repo}\` only.\n`);
  put(join(dir, "plan.md"), planMd(p));
  put(join(dir, "research/numbers.md"), `# Numbers\n\n| Measure | Today | Goal |\n|---|---|---|\n| Time | ${20 + i * 7} s | ${5 + i} s |\n`);
  for (const t of p.tasks) put(join(dir, "tickets", `${ticketName(t)}.md`), ticketMd(p, t));
  // The board checks the version that an approval names, so it must be the real one.
  const version = planVersion(dir, parseState(stateMd(p)).tickets);
  for (const g of p.gates) g.state = g.state.replace(/^approved, version \w+/, `approved, version ${version}`);
  put(join(dir, "STATE.md"), stateMd(p));
  const shot = `${ticketName(p.tasks[1])}.png`;
  if (i % 2 === 0) put(join(dir, "shots", shot), shotOf(shot, i + 20));
}

type Actor = DemoAgent & { file: string; cwd: string; session: string; calls: number; busy: boolean; tale: ReturnType<typeof taleOf>; said: number; shown: number };
const actors: Actor[] = [];
const uuid = (id: string) => [...id].reduce((h, c) => (h * 33 + c.charCodeAt(0)) >>> 0, 5381).toString(16).padStart(8, "0") + "-0000-4000-8000-000000000000";

// The first records are collected and written in time order. Later ones are added to the files at once.
let waiting: Map<string, { at: number; line: string }[]> | null = new Map();

function write(file: string, at: number, line: string): void {
  if (!waiting) return appendFileSync(file, `${line}\n`);
  waiting.set(file, [...(waiting.get(file) ?? []), { at, line }]);
}

function writeAll(): void {
  for (const [file, list] of waiting ?? []) put(file, list.sort((a, b) => a.at - b.at).map((x) => `${x.line}\n`).join(""));
  waiting = null;
}

const accountOf = (repo: string) => ACCOUNTS.find((a) => a.repos.includes(repo)) ?? ACCOUNTS[0];
const claudeDir = (account: string) => join(root, account === "default" ? ".claude" : `.claude-${account}`);

function writeLogins(): void {
  for (const a of ACCOUNTS) put(join(a.name === "default" ? root : claudeDir(a.name), ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: a.email } }));
}

function record(a: Actor, at: number, type: string, message: object | null, more: object = {}): void {
  const base = {
    type, timestamp: new Date(at).toISOString(), cwd: a.cwd, gitBranch: "main", isSidechain: Boolean(a.parent),
    sessionId: a.session, ...(a.parent ? { agentId: a.id } : {}), ...(message ? { message } : {}), ...more,
  };
  if (!waiting) mkdirSync(dirname(a.file), { recursive: true });
  write(a.file, at, JSON.stringify(base));
}

const say = (a: Actor, at: number, text: string, end = false) =>
  record(a, at, "assistant", { role: "assistant", model: "claude-opus-5-6", content: [{ type: "text", text }], stop_reason: end ? "end_turn" : "tool_use" });

function call(a: Actor, at: number, name: string, input: object): string {
  const id = `toolu_${a.id}_${++a.calls}`;
  record(a, at, "assistant", { role: "assistant", model: "claude-opus-5-6", content: [{ type: "tool_use", id, name, input }], stop_reason: "tool_use" });
  return id;
}

const answer = (a: Actor, at: number, id: string, content: unknown = "ok", more: object = {}, failed = false) =>
  record(a, at, "user", { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, ...(failed ? { is_error: true } : {}) }] }, more);

const WORK: [string, Record<string, string>][] = [
  ["Read", { file_path: "src/page.tsx" }], ["Read", { file_path: "src/server/totals.ts" }], ["Grep", { pattern: "useDraft", path: "src/hooks" }],
  ["Write", { file_path: "tests/page.test.ts" }],
  ["Bash", { command: "npm test", description: "Run the unit tests" }], ["Bash", { command: "npm run build", description: "Build the app" }],
  ["Bash", { command: "npx playwright test", description: "Check the page in a browser" }], ["WebFetch", { url: "https://developer.mozilla.org/en-US/" }],
];

const ownWork = (a: Actor): typeof WORK => Array.from({ length: 4 }, () => ["Edit", { file_path: `src/${kebab(a.name)}.ts` }]);
const LEADING: typeof WORK = [
  ["Read", { file_path: "tickets/03.md" }], ["Read", { file_path: "STATE.md" }], ["Bash", { command: "gh pr view", description: "Look at the pull request" }],
  ["Edit", { file_path: "STATE.md" }], ["Bash", { command: "npm test", description: "Run the unit tests" }],
];
const ENDINGS = [
  "That is all for this round.", "I stop here for today, with everything saved.", "The rest can wait until tomorrow.", "This part is in good shape, so I pause here.",
  "I leave the last small point for the next round.", "Everything so far is saved and checked.", "I pause until the next part is free.",
];

// Each agent tells its own story once, in order.
function tell(a: Actor, at: number): boolean {
  const text = a.tale.says[a.said];
  if (!text) return false;
  a.said++;
  say(a, at, text);
  return true;
}

function picture(a: Actor, at: number, n: number): void {
  const { file, says } = a.tale.pictures[a.shown++] ?? {};
  if (!file) return;
  say(a, at - 2000, says);
  const id = call(a, at, "Read", { file_path: `shots/${file}` });
  answer(a, at + 900, id, [{ type: "image", source: { type: "base64", media_type: "image/png", data: shotOf(file, n).toString("base64") } }]);
}

function step(a: Actor, at: number): void {
  if (!waiting && random() < 0.25 && tell(a, at)) return;
  const [name, input] = pick(a.parent || a.nn ? [...WORK, ...ownWork(a)] : LEADING);
  const { text, failed } = outputOf(name, input, random);
  answer(a, at + 700, call(a, at, name, input), text, {}, failed);
}

function work(a: Actor, from: number, to: number): void {
  const steps = Math.max(8, Math.round((to - from) / (3.5 * MINUTE)));
  for (let n = 1; n < steps; n++) step(a, from + ((to - from) / steps) * n);
  const talk = Math.min(3, a.tale.says.length - a.said);
  for (let n = 1; n <= talk; n++) tell(a, from + ((to - from) / (talk + 0.4)) * n);
}

function addActor(d: DemoAgent, startedAt: number): Actor {
  const parent = d.parent ? actors.find((x) => x.id === d.parent) : undefined;
  const cwd = `/home/demo/code/${d.repo}`;
  const dir = join(claudeDir(accountOf(d.repo).name), "projects", cwd.replace(/[/.]/g, "-"));
  const session = parent?.session ?? uuid(d.id);
  const file = parent ? join(dir, session, "subagents", `agent-${d.id}.jsonl`) : join(dir, `${session}.jsonl`);
  const plan = PLANS.find((p) => p.slug === d.plan);
  const task = plan?.tasks.find((t) => t.nn === d.nn);
  const a: Actor = { ...d, file, cwd, session, calls: 0, busy: !d.end && !d.broken, tale: taleOf(d.id, d.name, task?.title), said: 0, shown: 0 };
  const where = plan ? ` ${join(root, "plans", plan.slug)}${task ? `/tickets/${ticketName(task)}.md` : ""}` : "";
  if (parent) {
    const toolUseId = call(parent, startedAt - 500, "Agent", { description: d.name, subagent_type: d.type ?? "general-purpose", prompt: `${d.prompt}${where}` });
    answer(parent, startedAt - 100, toolUseId, "started", { toolUseResult: { isAsync: true, status: "async_launched", agentId: d.id } });
    put(file.replace(/\.jsonl$/, ".meta.json"), JSON.stringify({ agentType: d.type ?? "general-purpose", description: d.name, toolUseId }));
  } else {
    record(a, startedAt, "custom-title", null, { customTitle: d.name });
  }
  record(a, startedAt, "user", { role: "user", content: `${d.prompt}${where}` });
  actors.push(a);
  return a;
}

function finish(a: Actor, at: number): void {
  a.busy = false;
  say(a, at, a.tale.result, true);
}

// The hours since a merged task reached main.
const landedAgo = (p: DemoPlan, t: DemoTask) => 20 + ((t.pr ?? p.tasks.indexOf(t)) % 7) * 6;
const taskOf = (d: DemoAgent) => {
  const plan = PLANS.find((p) => p.slug === d.plan);
  const task = plan?.tasks.find((t) => t.nn === d.nn);
  return plan && task ? { plan, task } : null;
};

function writeAgent(d: DemoAgent, i: number): void {
  const now = Date.now();
  const own = taskOf(d);
  const merged = d.end === "done" && own && /^merged/.test(own.task.state);
  const length = (merged ? 90 : d.parent ? 50 : 40) * MINUTE;
  const until = merged ? now - (landedAgo(own.plan, own.task) + 4) * HOUR : d.end === "silent" ? now - 50 * MINUTE : d.end ? now - (4 + i) * MINUTE : now - 5000;
  // A session also worked on the days before. A subagent runs once.
  const sittings = d.parent ? [] : [64, 41, 17].map((h, n) => ({ from: now - (h - (i % 4)) * HOUR, minutes: 50 + ((i * 7 + n * 5) % 9) * 10 }));
  const a = addActor(d, sittings[0]?.from ?? until - length);
  if (d.broken) {
    waiting?.delete(a.file);
    write(a.file, until, "The disk was full when this file was written.");
    return;
  }
  sittings.forEach(({ from, minutes }, n) => {
    if (n) record(a, from, "user", { role: "user", content: "Continue where you stopped." });
    const end = from + minutes * MINUTE;
    work(a, from, end);
    if (n === 1) {
      const asked = call(a, end, "AskUserQuestion", { questions: [{ question: "Keep the old address for one more week?" }] });
      answer(a, end + 35 * MINUTE, asked, "Your questions have been answered: Yes, one more week.");
    }
    say(a, end + 36 * MINUTE, ENDINGS[(i + n) % ENDINGS.length], true);
  });
  if (sittings.length) record(a, until - length, "user", { role: "user", content: "Continue with the next task." });
  work(a, until - length, until);
  if (i % 4 === 0) answer(a, until - 6 * MINUTE, call(a, until - 6.1 * MINUTE, "Bash", { command: "npm run check:records", description: "Check every record" }), longLog());
  if (i % 4 === 1) answer(a, until - 7 * MINUTE, call(a, until - 7.1 * MINUTE, "Bash", { command: "cat .env.test", description: "Show the test settings" }), ENV);
  if (i % 5 === 2) write(a.file, until - 9 * MINUTE, '{"type":"user","timestamp":"20');
  for (let n = 0; n < (d.shots ?? 0); n++) picture(a, until - ((d.shots ?? 0) - n) * 2 * MINUTE, i * 3 + n);
  const task = own?.task;
  if (task?.pr) record(a, until - (14 + i) * MINUTE, "pr-link", null, { prNumber: task.pr, prUrl: prUrl(d.repo, task.pr) });
  if (d.end === "done" || d.end === "stuck") finish(a, until);
  if (d.end === "idle") say(a, until, "The plan is ready. I sent it to you for approval.", true);
  if (d.id === "cluster-lead") {
    call(a, until, "AskUserQuestion", { questions: [{ question: "The API changes have been healthy on stage for 24 hours. Merge the API changes to main now?" }] });
  } else if (d.end === "asks") {
    say(a, until, "The list has two date styles. Do you want the year on every date?", true);
  }
  if (d.end === "limit") {
    record(a, until, "assistant", { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "You have reached your usage limit. It resets at 6 pm." }], stop_reason: "stop_sequence" }, { isApiErrorMessage: true });
  }
  if (d.end === "silent") call(a, until, "Bash", { command: "npm run sweep", description: "Delete expired copies in the test bucket" });
}

const STATE: [RegExp, TaskState][] = [
  [/^merged to main/, "main"], [/^merged to stage/, "stage"], [/^done/, "done"], [/^in review/, "review"], [/^building/, "building"],
];

// The history that a server would have saved while these plans moved.
function writeChanges(): void {
  const now = Date.now();
  const all: Record<string, Change[]> = {};
  for (const p of PLANS) {
    for (const t of p.tasks) {
      const state = STATE.find(([re]) => re.test(t.state))?.[1];
      if (!state) continue;
      const ago = landedAgo(p, t);
      const steps: [number, TaskState][] =
        state === "building" ? [[51 / 60, "building"]]
        : state === "review" || state === "done" ? [[3, "building"], [0.9, state]]
        : [[ago + 5.5, "building"], [ago + 4, "review"], [ago, state]];
      all[`${p.slug}/${t.nn}`] = steps.map(([hours, s]) => ({ at: new Date(now - hours * HOUR).toISOString(), state: s }));
    }
  }
  put(changesFile(join(root, "state"), join(root, "plans")), JSON.stringify(all));
}

// What the stand-in gh answers about one pull request.
function writePr(p: DemoPr): void {
  const merged = p.state === "merged";
  const ago = (time: number) => new Date(Date.now() - time).toISOString();
  const run = p.checks === "pending" ? { status: "IN_PROGRESS", conclusion: null } : { status: "COMPLETED", conclusion: p.checks.toUpperCase() };
  put(join(root, "gh", `${ORG}_${p.repo}_${p.number}.json`), JSON.stringify({
    title: p.title, state: p.state === "draft" ? "OPEN" : p.state.toUpperCase(), isDraft: p.state === "draft", headRefName: kebab(p.title),
    createdAt: ago((merged ? 24 + (p.number % 7) * 6 : 2) * HOUR), updatedAt: ago(p.number * MINUTE), mergedAt: merged ? ago((20 + (p.number % 7) * 6) * HOUR) : null,
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [run] } } } }] },
    reviews: { nodes: p.review ? [{ state: p.review, author: { login: "reviewer" } }] : [] },
  }));
}

// Answers the one GraphQL question of the board from the files of writePr.
const GH = `import { existsSync, readFileSync } from "node:fs";
const query = process.argv.find((a) => a.startsWith("query=")) ?? "";
const data = {};
for (const [, key, owner, name, number] of query.matchAll(/(p\\d+): repository\\(owner: "([\\w.-]+)", name: "([\\w.-]+)"\\) { pullRequest\\(number: (\\d+)\\)/g)) {
  const file = new URL("gh/" + owner + "_" + name + "_" + number + ".json", import.meta.url);
  data[key] = { pullRequest: existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null };
}
console.log(JSON.stringify({ data }));
`;

// Stand-ins for gh and tmux, so the demo shows pull request states and panes with no account.
function writeTools(): void {
  PRS.forEach(writePr);
  const panes = AGENTS.filter((a) => a.tmux).map((a) => {
    const status = a.end === "asks" ? "waiting" : a.end ? "ready" : "working";
    return [a.tmux, uuid(a.id), status, a.name].join("\t");
  });
  put(join(root, "tmux.tsv"), `${panes.join("\n")}\n`);
  const here = `dir=$(cd "$(dirname "$0")/.." && pwd)`;
  put(join(root, "bin/tmux"), `#!/bin/sh\n${here}\ncat "$dir/tmux.tsv"\n`);
  put(join(root, "gh.mjs"), GH);
  put(join(root, "bin/gh"), `#!/bin/sh\n${here}\n[ "$1" = api ] || exit 0\nexec "${process.execPath}" "$dir/gh.mjs" "$@"\n`);
  chmodSync(join(root, "bin/tmux"), 0o755);
  chmodSync(join(root, "bin/gh"), 0o755);
}

put(join(root, MARK), "This folder is written by demo.ts and can be deleted.\n");
PLANS.forEach(writePlan);
AGENTS.forEach(writeAgent);
writeAll();
writeLogins();
writeChanges();
writeTools();

// Its own store, given to the server by name, so BOARD_MESSAGES never leads the demo to real messages.
const messagesAt = `sqlite:${join(root, "state/messages.db")}`;
const messages = new DemoMessages(await openStore(messagesAt), uuid, (agent, text) => {
  const a = actors.find((x) => x.id === agent);
  if (!a) return;
  a.busy = true;
  say(a, Date.now(), text);
});
await messages.write();

const server = join(dirname(fileURLToPath(import.meta.url)), "../server/main.ts");
console.log(`Demo world: ${root}`);
const shown = ["--plans", join(root, "plans"), ...ACCOUNTS.flatMap((a) => ["--claude", claudeDir(a.name)]), "--state", join(root, "state"), "--messages", messagesAt, "--summaries", "off", "--name", "desktop"];
if (show) {
  const env = { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}` };
  const board = spawn(process.execPath, [server, "--port", String(port), ...shown], { env, stdio: "inherit" });
  board.on("exit", (code) => process.exit(code ?? 0));
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => board.kill(signal));
} else {
  console.log(`Show it: PATH="${root}/bin:$PATH" node "${server}" ${shown.map((a) => `"${a}"`).join(" ")}`);
}

const first = PLANS.map((p) => p.tasks.map((t) => ({ state: t.state, proof: t.proof })));
const firstPrs = PRS.map((p) => ({ state: p.state, checks: p.checks }));
const landed = (p: DemoPlan, nn: string) => /^merged/.test(p.tasks.find((t) => t.nn === nn)?.state ?? "");
let turn = 0;

// GitHub follows the plan, so the two never say different things about one task.
function movePr(p: DemoPlan, t: DemoTask): void {
  const pr = PRS.find((x) => x.repo === p.repo && x.number === t.pr);
  if (!pr) return;
  pr.state = /^merged/.test(t.state) ? "merged" : t.state === "in review" ? "open" : "draft";
  if (pr.state !== "draft") pr.checks = "success";
  writePr(pr);
}

function startAgent(p: DemoPlan, t: DemoTask): void {
  const lead = actors.find((a) => a.plan === p.slug && !a.parent && !a.nn);
  if (lead) addActor({ id: `${p.slug.slice(0, 4)}${t.nn}n${turn}`, parent: lead.id, name: t.title, repo: p.repo, plan: p.slug, nn: t.nn, prompt: "Build" }, Date.now());
}

// Moves one task one step: not started, building, in review, merged to main. When all are finished, these plans start again.
function moveTask(moving: DemoPlan[]): void {
  const starts = (waits: RegExp) => moving.flatMap((p) => p.tasks
    .filter((t) => waits.test(t.state) && (t.deps.match(/\d+/g) ?? []).every((d) => landed(p, d)))
    .map((t) => ({ p, t, to: "building" })));
  let options = [...starts(/^(not started|blocked by \d)/), ...moving.flatMap((p) => p.tasks.flatMap((t) => {
    if (t.state === "building") return [{ p, t, to: "in review" }];
    // The job that deletes copies does not go live before the person has said so.
    if (p.slug === "image-costs" && t.nn === "04" && messages.deleteWaits) return [];
    return t.state === "in review" || t.state === "done" ? [{ p, t, to: "merged to main" }] : [];
  }))];
  // A task that waits on a person goes on when nothing else can move.
  if (!options.length) options = starts(/^blocked/);
  if (!options.length) {
    for (const p of moving) {
      p.tasks.forEach((t, n) => Object.assign(t, first[PLANS.indexOf(p)][n]));
      writeFileSync(join(planDir(p), "STATE.md"), stateMd(p));
    }
    PRS.forEach((p, i) => moving.some((m) => m.repo === p.repo) && writePr(Object.assign(p, firstPrs[i])));
    for (const p of moving) for (const t of p.tasks) if (t.state === "building") startAgent(p, t);
    return;
  }
  const { p, t, to } = pick(options);
  t.state = to;
  movePr(p, t);
  p.log = [`${t.nn}: ${to}.`, ...p.log].slice(0, 12);
  writeFileSync(join(planDir(p), "STATE.md"), stateMd(p));
  if (to === "building") startAgent(p, t);
  if (to === "in review") for (const a of actors) if (a.parent && a.plan === p.slug && a.nn === t.nn && a.busy) finish(a, Date.now());
}

if (live) {
  console.log("Live: activity every second, a task of the largest plan and one of a small plan move every 8 seconds. An agent asks a question soon, and agents follow your answers. Press Ctrl C to stop.");
  setInterval(() => {
    turn++;
    messages.tick(turn);
    const busy = actors.filter((a) => a.busy);
    if (busy.length) step(pick(busy), Date.now());
    if (busy.length && turn % 13 === 0) picture(pick(busy), Date.now(), turn % 40);
    if (turn % 8 === 0) moveTask([big.plan]);
    if (turn % 8 === 4) moveTask(SMALL_PLANS.slice(0, 4));
  }, 1000);
}
