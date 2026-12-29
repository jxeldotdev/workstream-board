// A short name for an agent, such as "Designer" or "Server fixer", from the words that its lead or its person gave it.
import type { Agent } from "./types.ts";

const ROLES: [RegExp, string][] = [
  [/^(?:run|lead|deliver|coordinate|manage|orchestrate)$/, "Lead"],
  [/^(?:design|draw|sketch|mock)$/, "Designer"],
  [/^(?:review|audit|inspect|judge)$/, "Reviewer"],
  [/^(?:check|verify|confirm)$/, "Checker"],
  [/^(?:fix|repair|debug|solve|resolve)$/, "Fixer"],
  [/^(?:test|try)$/, "Tester"],
  [/^(?:write|document|draft|describe)$/, "Writer"],
  [/^(?:research|investigate|find|explore|collect|compare|look|read|study|analy[sz]e|search|measure)$/, "Researcher"],
  [/^(?:plan|work|outline)$/, "Planner"],
  [/^(?:move|migrate|port|rename)$/, "Mover"],
  [/^(?:clean|tidy|remove|delete|expire|simplify|refactor)$/, "Cleaner"],
  [/^(?:upgrade|update|bump)$/, "Updater"],
  [/^(?:deploy|release|ship|merge|publish)$/, "Releaser"],
  [/^(?:build|implement|create|add|make|set|develop|finish|continue)$/, "Builder"],
];
const JOBS: [RegExp, string][] = [[/\breview/i, "Reviewer"], [/\bdesign/i, "Designer"], [/\bresearch|\bexplore/i, "Researcher"], [/\btests?\b/i, "Tester"]];

// Starts another part of the description, which says less about what the agent works on.
const BREAK = /[,;:()]|\b(?:and|or|for|of|on|in|into|out|from|to|with|without|by|at|as|beside|between|per|via|when|what|which|that|who|how|why|where|while|you|we|i|it|them)\b/i;
const LITTLE = /^(?:the|an?|my|your|our|its|their|this|these|all|every|each|some|up|ahead|using|away|again|new|old|real|live|final|first|second|third|last|early|late|big|small|simple|full|whole|main|independent|multi|expandable|review|finding|note|view|element|endpoint|feature|system|work|task|ticket|part|thing|change|fix|issue|problem|point|way|section|component)$/;
const WEAK = /^(?:app|page|code|plan|file|design|project|repo|repository)$/; // only when nothing says more
const LONGEST = 14;

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// "tests" gives "test". Capitals such as "DNS" stay.
function single(word: string): string {
  if (/^[A-Z]{2,}$/.test(word)) return word;
  const w = word.toLowerCase();
  return w.length < 4 || /(?:ss|us|is|as|news)$/.test(w) ? w : w.replace(/ies$/, "y").replace(/(?<=ss|x|ch|sh)es$|s$/, "");
}

// What the agent works on: the last word of each part that means something, the best first.
function topics(text: string): string[] {
  const parts = text.split(new RegExp(BREAK, "gi")).map((p) => (p.match(/\p{L}+/gu) ?? []).map(single).filter((w) => w.length > 2 && w.length <= LONGEST && !LITTLE.test(w.toLowerCase())));
  const strong = parts.flatMap((words) => words.filter((w) => !WEAK.test(w)).at(-1) ?? []);
  return [...strong, ...parts.flatMap((words) => words.filter((w) => WEAK.test(w)).at(-1) ?? [])];
}

// The names that fit an agent, the best first.
export function roleNames(a: Pick<Agent, "kind" | "name" | "type">, leads: boolean): string[] {
  if (leads) return ["Lead"];
  const [, first, rest] = a.name.trim().match(/^(?:please\s+)?(\p{L}+)(.*)$/isu) ?? ["", "", a.name];
  const known = ROLES.find(([re]) => re.test(first.toLowerCase()))?.[1];
  if (known === "Lead") return [known];
  if (!known && a.kind === "session") return ["Session"];
  const role = known ?? JOBS.find(([re]) => re.test(`${a.name} ${a.type}`))?.[1] ?? "Builder";
  const about = [...new Set(topics(known ? rest : a.name))].map((t) => upper(`${t} ${role.toLowerCase()}`));
  return about.length ? about : [role];
}

// The first name that nobody has, else the best one with a number.
export function firstFree(names: string[], taken: Set<string>): string {
  const free = names.find((n) => !taken.has(n.toLowerCase()));
  if (free) return free;
  for (let n = 2; ; n++) if (!taken.has(`${names[0]} ${n}`.toLowerCase())) return `${names[0]} ${n}`;
}

// One or two plain words from the small model, or "" when it gave something else.
export function readRole(value: unknown): string {
  const text = typeof value === "string" ? value.trim().replace(/\.$/, "") : "";
  return text.length <= 24 && /^\p{L}[\p{L}-]*(?: \p{L}[\p{L}-]*)?$/u.test(text) && !/^(?:the )?(?:ai |coding )?(?:agent|assistant|helper|unknown|none)$/i.test(text) ? upper(text) : "";
}
