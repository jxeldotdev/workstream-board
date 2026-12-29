import { PERSON } from "./state.ts";
import { brief } from "./mask.ts";
import type { Agent, Ask, Gate, PullRequest, Stage, Task } from "./types.ts";

const WAITS_ON = /\bwait(?:s|ing)?\s+(?:on|for)\s+(.+)/i;
const FOR_PERSON = new RegExp(`\\b(?:wait(?:s|ing)?|blocked|parked|needs?)\\b(?:\\s+(?:on|for|by))?\\s+${PERSON}\\b(?:'s)?[\\s:,-]*(.*)`, "i");
const PERSON_ACT = new RegExp(`^(?:${PERSON}\\b|(?:your|(?:a |the )?(?:approval|review|decision|answer|merge))\\b)`, "i");
const VERBS = new Set(
  ("accept add allow answer apply approve archive book buy call cancel change check choose click close confirm connect copy create cut decide delete deploy " +
    "disable enable fill find fix get give go grant install invite launch log make merge move name open order pay pick plug post press promote provide publish " +
    "push read release remove rename renew replace restart review roll rotate run save scale schedule select send set share ship sign start stop switch sync " +
    "take tell test try turn update upgrade upload use verify write").split(" "),
);

const isAct = (s: string) => VERBS.has(s.trim().split(/[\s,:]/)[0].toLowerCase());
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// What each waiting agent said with its question, by its id. It can name the pull request or gate that the question is about.
export type Said = Map<string, string>;

// Lists what only the person can do, one entry for each real thing. What an agent waits for comes first.
export function asksOf(gates: Gate[], tasks: Task[], prs: PullRequest[], agents: Agent[], said: Said, stages: Stage[] = []): Ask[] {
  const asks: Ask[] = [];
  const base = { taskId: null, gate: null, agentId: null, url: null, since: null };
  for (const g of gates) {
    if (gateWaits(g)) asks.push({ ...base, text: gateText(g.name), gate: g.name, url: g.links[0]?.url ?? null });
  }
  const covered = new Set(gates.filter(gateWaits).flatMap((g) => g.links.map((l) => l.url.replace(/(\/pull\/\d+).*/, "$1"))));
  for (const t of tasks) {
    const text = taskText(t);
    if (!text) continue;
    const own = prs.filter((p) => t.prKeys.includes(p.key));
    for (const p of own) covered.add(p.url);
    asks.push({ ...base, text, taskId: t.id, url: own[0]?.url ?? t.links[0]?.url ?? null });
  }
  // The plan can know of a merge before GitHub has answered again.
  for (const s of stages) if (/^(?:merged|live|done)\b/i.test(s.state)) for (const l of s.links) covered.add(l.url);
  for (const p of prs) {
    const rows = tasks.filter((t) => t.prKeys.includes(p.key));
    if (rows.length && rows.every((t) => t.state === "main" || t.state === "stage")) continue;
    if (p.state !== "open" || covered.has(p.url) || ["failing", "pending"].includes(p.checks)) continue;
    const act = p.review === "waiting" ? "Review" : p.review === "approved" ? "Merge" : "";
    if (act) asks.push({ ...base, text: brief(`${act} #${p.number}: ${p.title}`, 160), taskId: rows[0]?.id ?? null, url: p.url, since: p.updatedAt });
  }
  for (const a of agents) {
    if (a.status !== "waiting") continue;
    const question = a.question ?? "";
    const same = asks.find((x) => !x.agentId && sameThing(x, a, `${said.get(a.id) ?? ""} ${question}`));
    if (same) Object.assign(same, { agentId: a.id, since: a.lastAt });
    else asks.push({ ...base, text: brief(`Answer ${brief(a.name, 48)}: ${question}`, 480), taskId: a.taskId, agentId: a.id, since: a.lastAt });
  }
  return [...asks.filter((a) => a.agentId), ...asks.filter((a) => !a.agentId)];
}

function gateWaits(g: Gate): boolean {
  if (!g.open || /^(?:changes requested|replanning)\b/i.test(g.state)) return false;
  const on = g.state.match(WAITS_ON)?.[1];
  return !on || PERSON_ACT.test(on);
}

function gateText(name: string): string {
  const what = name.match(/^(?:the )?(.+?) (?:approval|sign-?off)$/i)?.[1];
  if (what) return `Approve the ${what.charAt(0).toLowerCase()}${what.slice(1)}`;
  return isAct(name) ? upper(name) : `Clear the gate: ${name}`;
}

function taskText(t: Task): string | null {
  if (["main", "stage", "done"].includes(t.state)) return null;
  const said = [t.stateText, t.notes].find((s) => FOR_PERSON.test(s));
  if (said) {
    const rest = (said.match(FOR_PERSON)?.[1] ?? "").replace(/^to\s+/i, "").trim();
    return brief(rest && isAct(rest) ? upper(rest) : `Unblock task ${t.nn}, ${t.title}${rest ? `: ${rest}` : ""}`, 160);
  }
  if (t.state !== "blocked") return null;
  const why = t.stateText.replace(/^blocked:?\s*/i, "");
  if (/^parked\b/i.test(why)) return brief(`Decide what happens to task ${t.nn}, ${t.title}`, 160);
  return why.includes("?") ? brief(`Decide for task ${t.nn}: ${why}`, 160) : null;
}

// True when an agent asks about something the list already holds.
function sameThing(x: Ask, a: Agent, question: string): boolean {
  const number = x.url?.match(/\/pull\/(\d+)/)?.[1];
  if (number && new RegExp(`(?:#|/pull/)${number}\\b`).test(question)) return true;
  if (!x.gate) return Boolean(x.taskId) && x.taskId === a.taskId && !/^(Review|Merge) #/.test(x.text);
  if (/\bplan\b/i.test(x.gate) && /\bplan\b/i.test(question) && /\b(approve|approval|right)\b/i.test(question)) return true;
  const words = x.gate.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  return words.length > 1 && words.every((w) => question.toLowerCase().includes(w));
}
