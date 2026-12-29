import type { Entry } from "./transcripts.ts";
import { repoOf, type Repo } from "./git.ts";
import { brief } from "./mask.ts";
import { stemIn, type Mention } from "./mentions.ts";
import { ticketFile, type Plan } from "./plans.ts";
import type { Order } from "./transcript.ts";
import { taskAt } from "./turns.ts";
import type { Turn } from "./types.ts";

export type Match = { workstreamId: string; taskId: string | null; turns: Turn[]; linkedBy: string; repo: Repo | null };
type Clue = { slug: string; nns: string[]; why: string; final: boolean };
type Spot = { slug: string; nn: string };
type Asked = Order & { history: { at: string; named: Mention[] }[] }; // the newest order, and all that changed the work

const SHARED = new Set(["main", "master", "stage", "staging", "develop", "dev", "HEAD"]);

// Matches agents to workstreams and tasks. docs/data.md states the rules.
export class Linker {
  plans: Map<string, Plan>;
  #branches = new Map<string, Spot[]>();
  #stems = new Map<string, Spot[]>();
  #texts: { slug: string; text: string }[];

  constructor(plans: Map<string, Plan>, isOpen: (plan: Plan) => boolean) {
    this.plans = plans;
    this.#texts = [...plans.values()].filter(isOpen).map((p) => ({ slug: p.id, text: planText(p) }));
    for (const p of plans.values()) {
      p.state.tickets.forEach((t, i) => {
        const cell = p.state.rows[i].branch ?? "";
        for (const name of cell.replace(/\]\([^)]*\)/g, " ").split(/[\s,;`[\]()]+/)) {
          if (name && !SHARED.has(name) && !/^(none|#?\d+|-+)$/i.test(name)) push(this.#branches, name, { slug: p.id, nn: t.nn });
        }
        const file = ticketFile(p, t.nn);
        if (file) push(this.#stems, file.slice(0, -3), { slug: p.id, nn: t.nn });
      });
    }
  }

  match(e: Entry, parent: { name: string; match: Match } | null): Match {
    const { log } = e;
    const asked = this.#asked(log.orders);
    const clues = [this.#branch(e), this.#prompted(asked.named)];
    let files = this.#files(e);
    if (log.unsure && !asked.sure) {
      clues[1] = open(clues[1]);
      files = open(files);
    }
    const own = clues.find((c) => c !== null);
    const repo = log.cwd ? repoOf(log.cwd) : null;
    if (!own && parent && this.plans.has(parent.match.workstreamId)) {
      const same = files && files.slug === parent.match.workstreamId ? this.#task([files]) : null;
      const given = taskAt(parent.match, log.startedAt ?? ""); // what its parent worked on when it started
      const taskId = given ?? same?.taskId ?? null;
      const why = !given && same?.taskId ? `; ${same.why}` : "";
      return { ...parent.match, taskId, turns: [], linkedBy: `started by "${brief(parent.name, 48)}", which works on this${why}`, repo };
    }
    const lead = own ?? files;
    if (lead) {
      const { taskId, why } = this.#task([...clues, files].filter((c) => c?.slug === lead.slug) as Clue[]);
      const turns = clues[0]?.nns.length === 1 || log.unsure ? [] : this.#turns(asked, lead.slug, taskId, log.startedAt);
      return { workstreamId: lead.slug, taskId, turns, linkedBy: why, repo };
    }
    if (parent) return { ...parent.match, taskId: taskAt(parent.match, log.startedAt ?? ""), turns: [], linkedBy: `started by "${brief(parent.name, 48)}"`, repo };
    return this.#place(log.cwd, repo);
  }

  // The newest prompt that names a plan or ticket of this board. Other words that look like one do not count.
  #asked(orders: Order[]): Asked {
    let asked: Mention[] = [];
    let sure = false;
    const history: Asked["history"] = [];
    for (const o of orders) {
      const known = o.named.flatMap((m) => {
        const slug = this.#planOf(m);
        return slug ? [{ ...m, slug }] : [];
      });
      const tasks = known.some((m) => m.nn);
      // A follow-up that names only the same plan folder does not take back the task.
      if (tasks || known.some((m) => !asked.some((old) => old.slug === m.slug))) {
        asked = known;
        history.push({ at: o.at, named: known });
      }
      sure ||= o.sure && tasks;
    }
    return { at: history.at(-1)?.at ?? "", named: asked, sure, history };
  }

  #prompted = (named: Mention[]) => this.#named(named.map((m) => ({ ...m, count: 1, last: 0 })), "its prompt names", true);

  // Which task it had from each order on. Work before its first order has no task.
  #turns({ history }: Asked, slug: string, taskId: string | null, startedAt: string | null): Turn[] {
    const all = history.map(({ at, named }, i): Turn => {
      const clue = this.#prompted(named);
      const nn = clue?.slug === slug && clue.nns.length === 1 ? clue.nns[0] : null;
      return { from: iso(at), taskId: i === history.length - 1 ? taskId : nn && `${slug}/${nn}` };
    });
    if (all.length && startedAt && iso(startedAt) < all[0].from) all.unshift({ from: iso(startedAt), taskId: null });
    const turns = all.filter((t, i) => !i || (t.from && t.taskId !== all[i - 1].taskId));
    return turns.length > 1 ? turns : [];
  }

  // The plan that a path names, or the only one that has a ticket file of this name.
  #planOf(m: Mention): string | null {
    if (m.slug) return this.plans.has(m.slug) ? m.slug : null;
    const spots = m.file ? (this.#stems.get(m.file) ?? []) : [];
    return spots.length === 1 ? spots[0].slug : null;
  }

  // The first clue that names one task decides. A prompt that names several tasks leaves the task open.
  #task(clues: Clue[]): { taskId: string | null; why: string } {
    for (const c of clues) {
      if (c.nns.length === 1) {
        const lead = c === clues[0] ? "" : `${clues[0].why}; `;
        return { taskId: `${c.slug}/${c.nns[0]}`, why: lead + c.why };
      }
      if (c.nns.length > 1 && c.final) break;
    }
    return { taskId: null, why: clues[0].why };
  }

  #branch(e: Entry): Clue | null {
    const names = e.sub ? [e.log.branch, ...e.log.made] : [e.log.branch];
    for (const name of names) {
      if (!name || SHARED.has(name)) continue;
      let spots = this.#branches.get(name) ?? [];
      let why = `its branch ${name} is in the Branch column`;
      if (!spots.length) {
        const stem = stemIn(name.replace(/-r\d+$/, ""), this.#stems.keys(), true);
        spots = stem ? (this.#stems.get(stem) as Spot[]) : [];
        why = `its branch ${name} carries the ticket's file name`;
      }
      if (new Set(spots.map((s) => s.slug)).size === 1) return { slug: spots[0].slug, nns: unique(spots), why, final: false };
    }
    return null;
  }

  #files(e: Entry): Clue | null {
    const clue = this.#named([...e.log.touched.values()], "it works with", true);
    if (!clue) return null;
    if (e.log.runs.has(clue.slug)) return { ...clue, nns: [], why: "it updates the plan's STATE.md, so it runs the whole plan" };
    if (e.log.delegates.has(clue.slug)) return { ...clue, nns: [], why: "it hands the plan's tickets to other agents" };
    return clue;
  }

  #named(list: (Mention & { count: number; last: number })[], verb: string, final: boolean): Clue | null {
    const score = new Map<string, { count: number; last: number; nns: Set<string> }>();
    for (const m of list) {
      const slug = this.#planOf(m);
      const plan = slug && this.plans.get(slug);
      if (!plan) continue;
      const s = score.get(slug) ?? { count: 0, last: 0, nns: new Set<string>() };
      if (m.nn === "*") for (const t of plan.state.tickets) s.nns.add(t.nn);
      else if (plan.state.tickets.some((t) => t.nn === m.nn)) s.nns.add(m.nn as string);
      score.set(slug, { count: s.count + m.count, last: Math.max(s.last, m.last), nns: s.nns });
    }
    const [best] = [...score].sort(([, a], [, b]) => b.count - a.count || b.last - a.last);
    if (!best) return null;
    const [slug, { nns }] = best;
    const what = nns.size === 1 ? `the file of task ${[...nns][0]}` : `the plan folder ${slug}`;
    const more = nns.size > 1 ? ` and ${nns.size} of its tasks, so no single task is chosen` : "";
    return { slug, nns: [...nns], why: `${verb} ${what}${more}`, final };
  }

  #place(cwd: string | null, repo: Repo | null): Match {
    if (!cwd || !repo) return { workstreamId: "unplanned-unknown", taskId: null, turns: [], linkedBy: "its folder is not known and it names no plan", repo };
    const found = (needle: string) => {
      const hits = this.#texts.filter((p) => holds(p.text, needle));
      return hits.length === 1 ? hits[0].slug : null;
    };
    const tree = cwd !== repo.root ? found(cwd) : null;
    if (tree) return { workstreamId: tree, taskId: null, turns: [], linkedBy: "it runs in a folder that this plan names", repo };
    const whole = repo.full ? found(repo.full) : null;
    if (whole) return { workstreamId: whole, taskId: null, turns: [], linkedBy: `it runs in ${repo.name}, and this is the only open plan that names that repository`, repo };
    const slug = repo.name.replace(/[^\w.-]/g, "-");
    return { workstreamId: `unplanned-${slug}`, taskId: null, turns: [], linkedBy: `it runs in ${repo.name} and names no plan`, repo };
  }
}

// The skipped part of a large transcript can name another task, so no task is chosen before it is read.
const open = (c: Clue | null) => c && { ...c, nns: [], why: `it works on the plan ${c.slug}, and a part of its transcript is not read yet` };
const iso = (at: string) => (Date.parse(at) ? new Date(at).toISOString() : "");
const unique = (spots: Spot[]) => [...new Set(spots.map((s) => s.nn))];

function push(map: Map<string, Spot[]>, key: string, spot: Spot): void {
  const list = map.get(key);
  if (list) list.push(spot);
  else map.set(key, [spot]);
}

function planText(p: Plan): string {
  const urls = [...p.state.stages, ...p.state.tickets, ...p.state.gates].flatMap((x) => x.links.map((l) => l.url));
  return `${p.text}\n${urls.join("\n")}`;
}

// True when the text names the path or repository itself, not a longer one that starts the same.
function holds(text: string, needle: string): boolean {
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + 1)) {
    if (!/[\w-]/.test(text[i - 1] ?? "") && !/[\w-]/.test(text[i + needle.length] ?? "")) return true;
  }
  return false;
}
