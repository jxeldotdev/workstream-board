import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { brief } from "./mask.ts";
import { run } from "./run.ts";
import { saveJson } from "./save.ts";
import type { PullRequest } from "./types.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOT_SEEN = 30 * MINUTE; // for a pull request that this login cannot see
const SOON = 15_000; // those that are due this soon go in the same call
const BATCH = 20; // pull requests in one call
const PAUSE = 1000; // between two calls
const PAGE = 100;
const MAX_PAGES = 10;
const KEEP = 1000;
const VERSION = 1;

type Seen = { pr: PullRequest; due: number; lost: boolean }; // lost: GitHub says that it is not there
type Problem = { note: string; stop: boolean };
type Page = { nodes: any[]; pageInfo?: { hasNextPage: boolean; endCursor: string | null } };
// One pull request while its pages come in. A list is null when a part of it could not be read.
type Asked = { seen: Seen; data: any; runs: any[] | null; reviews: any[] | null; runsAfter: string | null; reviewsAfter: string | null };

// "https://github.com/o/r/pull/12/files" gives { key: "o/r#12", ... }; anything else gives null.
export function pullRequest(url: string): PullRequest | null {
  const m = url.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#]|$)/);
  if (!m) return null;
  const repo = `${m[1]}/${m[2]}`;
  return {
    key: `${repo}#${m[3]}`, number: Number(m[3]), repo, url: `https://github.com/${repo}/pull/${m[3]}`, title: "",
    state: "unknown", checks: "unknown", review: "unknown", branch: null, createdAt: null, updatedAt: null, mergedAt: null,
  };
}

export class GitHub {
  seen = new Map<string, Seen>();
  onChange: () => void;
  watched: () => boolean;
  ok = true;
  note = "No pull request to check yet";
  #file: string;
  #busy = false;
  #missing = false;

  constructor(stateDir: string, watched: () => boolean, onChange: () => void) {
    this.#file = join(stateDir, "pull-requests.json");
    this.watched = watched;
    this.onChange = onChange;
    this.seen = load(this.#file);
  }

  async probe(): Promise<void> {
    const { error } = await run("gh", ["--version"]);
    if (error !== "ENOENT") return;
    this.#missing = true;
    this.#fail("gh is not installed, so pull request states are not known");
    this.onChange();
  }

  get(pr: PullRequest): PullRequest {
    return this.seen.get(pr.key)?.pr ?? pr;
  }

  // Starts a refresh of the pull requests that are due, while somebody looks. It never waits for GitHub.
  want(list: PullRequest[]): void {
    if (this.#busy || this.#missing || !this.watched()) return;
    const all = [...new Map(list.map((p) => [p.key, p])).values()].map((pr) => { // two workstreams can name the same one
      const seen = this.seen.get(pr.key) ?? { pr, due: 0, lost: false };
      this.seen.set(pr.key, seen);
      return seen;
    });
    const now = Date.now();
    if (!all.some((s) => s.due <= now)) return;
    this.#busy = true;
    this.#refresh(all.filter((s) => s.due <= now + SOON), all).finally(() => (this.#busy = false));
  }

  #fail(note: string): void {
    this.ok = false;
    this.note = note;
  }

  // One call after the other, so a start with many pull requests is no burst.
  async #refresh(due: Seen[], all: Seen[]): Promise<void> {
    const before = this.note;
    let problem: Problem | null = null;
    for (let i = 0; i < due.length && this.watched() && !problem?.stop; i += BATCH) {
      if (i) await sleep(PAUSE, undefined, { ref: false });
      const batch = due.slice(i, i + BATCH);
      const old = batch.map((s) => JSON.stringify(s.pr));
      const failed = await this.#batch(batch);
      problem = failed ?? problem;
      if (failed) for (const s of batch) s.due = Date.now() + MINUTE;
      else this.#save(all);
      if (batch.some((s, n) => JSON.stringify(s.pr) !== old[n])) this.onChange();
    }
    if (problem) this.#fail(problem.note);
    else if (all.some((s) => s.lost)) this.#fail("gh cannot see one of the pull requests");
    else {
      this.ok = true;
      this.note = `${all.length} pull ${all.length === 1 ? "request" : "requests"}`;
    }
    if (this.note !== before) this.onChange();
  }

  async #batch(batch: Seen[]): Promise<Problem | null> {
    const asked = batch.map((seen): Asked => ({ seen, data: null, runs: [], reviews: [], runsAfter: null, reviewsAfter: null }));
    let open = asked;
    for (let page = 0; open.length && page < MAX_PAGES; page++) {
      const { data, errors, problem } = await ask(open);
      if (problem) return problem;
      open = open.filter((a, i) => take(a, data[`p${i}`]?.pullRequest, errors.filter((e) => e.path?.[0] === `p${i}`)));
    }
    // More pages than this are not read, and the part that is left could tell something else.
    for (const a of open) Object.assign(a, { runs: null, reviews: null });
    for (const a of asked) settle(a);
    return null;
  }

  // Those on the board go last, so the limit drops the ones that left it first.
  #save(all: Seen[]): void {
    for (const s of all) {
      this.seen.delete(s.pr.key);
      this.seen.set(s.pr.key, s);
    }
    const known = [...this.seen.values()].filter((s) => s.pr.state !== "unknown").slice(-KEEP);
    saveJson(this.#file, { version: VERSION, prs: known.map(({ pr, due }) => ({ pr, due })) });
  }
}

function load(path: string): Map<string, Seen> {
  try {
    const { version, prs } = JSON.parse(readFileSync(path, "utf8"));
    if (version !== VERSION) return new Map();
    return new Map((prs as { pr: PullRequest; due: number }[]).flatMap(({ pr, due }) => {
      const plain = pullRequest(String(pr?.url));
      const text = (v: unknown) => v === null || typeof v === "string";
      const whole = plain && plain.key === pr.key && [pr.title, pr.state, pr.checks, pr.review].every((v) => typeof v === "string") && [pr.branch, pr.createdAt, pr.updatedAt, pr.mergedAt].every(text);
      return whole ? [[pr.key, { pr: { ...plain, ...pr }, due: Number.isFinite(due) ? due : 0, lost: false }] as const] : [];
    }));
  } catch {
    return new Map();
  }
}

const LIST = "pageInfo { hasNextPage endCursor } nodes";
const FIELDS = `fragment F on PullRequest { title state isDraft headRefName createdAt updatedAt mergedAt }`;

async function ask(list: Asked[]): Promise<{ data: any; errors: any[]; problem: Problem | null }> {
  const page = (after: string | null) => `first: ${PAGE}${after ? `, after: ${JSON.stringify(after)}` : ""}`;
  const parts = list.map(({ seen: { pr }, runsAfter, reviewsAfter }, i) => {
    const [owner, name] = pr.repo.split("/").map((s) => JSON.stringify(s));
    const checks = `commits(last: 1) { nodes { commit { statusCheckRollup { contexts(${page(runsAfter)}) { ${LIST} { ... on CheckRun { status conclusion } ... on StatusContext { state } } } } } } }`;
    const reviews = `reviews(${page(reviewsAfter)}, states: [APPROVED, CHANGES_REQUESTED, DISMISSED]) { ${LIST} { state author { login } } }`;
    return `p${i}: repository(owner: ${owner}, name: ${name}) { pullRequest(number: ${pr.number}) { ...F ${checks} ${reviews} } }`;
  });
  const { error, out, err } = await run("gh", ["api", "graphql", "-f", `query=query { ${parts.join(" ")} } ${FIELDS}`], 30_000);
  let answer: any = null;
  try {
    answer = JSON.parse(out); // gh prints the answer also when a part of it is an error
  } catch {}
  if (answer?.data) return { data: answer.data, errors: Array.isArray(answer.errors) ? answer.errors : [], problem: null };
  return { data: null, errors: [], problem: problemOf(error, err) };
}

// The error text of gh can hold private values, so only a fixed sentence leaves this function.
function problemOf(error: string | null, err: string): Problem {
  const code = err.match(/HTTP (\d{3})/)?.[1];
  if (error === "ENOENT") return { note: "gh is not installed, so pull request states are not known", stop: true };
  if (code === "401" || /gh auth login/.test(err)) return { note: "gh is not signed in. Run: gh auth login", stop: true };
  return { note: code ? `GitHub answered ${code}` : "GitHub did not answer", stop: false };
}

// Adds one page. True when a list has more pages.
function take(a: Asked, data: any, errors: any[]): boolean {
  if (!data) return false;
  a.data = data;
  const broken = (part: string) => errors.some((e) => e.path.includes(part));
  const add = (list: any[] | null, page: Page | null | undefined, part: string) => (list && !broken(part) ? [...list, ...(page?.nodes ?? [])] : null);
  const contexts: Page | undefined = data.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
  a.runs = add(a.runs, contexts, "commits");
  a.reviews = add(a.reviews, data.reviews, "reviews");
  a.runsAfter = contexts?.pageInfo?.endCursor ?? a.runsAfter;
  a.reviewsAfter = data.reviews?.pageInfo?.endCursor ?? a.reviewsAfter;
  return Boolean((a.runs && contexts?.pageInfo?.hasNextPage) || (a.reviews && data.reviews?.pageInfo?.hasNextPage));
}

function settle({ seen, data: p, runs, reviews }: Asked): void {
  seen.lost = !p;
  if (!p) return void (seen.due = Date.now() + NOT_SEEN);
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  const state: PullRequest["state"] = p.mergedAt ? "merged" : p.state === "CLOSED" ? "closed" : p.isDraft ? "draft" : "open";
  seen.pr = {
    ...seen.pr, title: brief(p.title, 200), state, checks: checks(runs), review: review(reviews),
    branch: text(p.headRefName), createdAt: text(p.createdAt), updatedAt: text(p.updatedAt), mergedAt: text(p.mergedAt),
  };
  // A merged one never changes again, and a closed one can open again.
  const known = seen.pr.checks !== "unknown" && seen.pr.review !== "unknown";
  seen.due = Date.now() + (state === "merged" && known ? 3650 * DAY : ["merged", "closed"].includes(state) ? DAY : MINUTE);
}

const FAILED = ["failure", "error", "timed_out", "cancelled", "action_required", "startup_failure"];

// A check run has a status and a conclusion. A commit status has only a state.
function checks(runs: any[] | null): PullRequest["checks"] {
  if (!runs) return "unknown";
  const all = runs.map((r) => String(r.state ?? (r.status === "COMPLETED" ? r.conclusion : "pending")).toLowerCase());
  if (all.some((c) => FAILED.includes(c))) return "failing";
  if (all.some((c) => c === "pending" || c === "expected")) return "pending";
  return all.length ? "passing" : "none";
}

function review(reviews: any[] | null): PullRequest["review"] {
  if (!reviews) return "unknown";
  const states = [...new Map(reviews.map((r) => [String(r.author?.login), r.state])).values()];
  if (states.includes("CHANGES_REQUESTED")) return "changes";
  return states.includes("APPROVED") ? "approved" : "waiting";
}
