// Turns the text of an agent into plain sentences for a person who does not read code.
import { clip } from "./mask.ts";

const MAX_SOURCE = 1500;
const KNOWN = /^(?:index|main|app|utils?|helpers?|types?|lib|mod|init|page|route|layout|styles?|src|server|config|package|test|tests|css|html|js|ts|json|new|old|tmp|temp|copy|draft)$/i;
const FILE = /(?<![\w.@+*{},/-])~?(?:[\w.@+*{},-]*\/)+[\w.@+*{},-]*|(?<![\w.-])[\w-]+(?:\.[\w-]+)*\.(?:tsx?|jsx?|mjs|cjs|py|rb|go|rs|sh|md|json|ya?ml|toml|css|html|tf|nix|sql|lock|png|webp|jpe?g|txt|log|jsonl)\b/g;
const GOAL = /^(?:please\s+)?(?:build|design|fix|work out|write|add|make|find|review|research|check|create|update|implement|investigate|test|move|remove|replace|measure|change|migrate|set up|clean up|rename|upgrade|document|explain|plan|prove|compare|debug|improve|port|draft|finish|deploy|roll out|extend|refactor|split|merge|show|turn)\b(?!\s+first\b)/i;

// Stands for a command, path or name from code. A sentence that needs one says nothing to this reader and is dropped.
const GAP = "\u0001";
// Names from code, flags, commit numbers and signs that ran through the cleaning.
const CODE = /[{}<>=|\\~]|\w\(\)|\b[a-z]+[A-Z]\w*|\b[A-Z][a-z]+[A-Z][a-z]\w*|\w_\w|(?:^|\s)--?\w|\b(?=[a-f]*\d)(?=\d*[a-f])[0-9a-f]{7,}\b/;
const PROPER = /\b(?:GitHub|JavaScript|TypeScript|YouTube|LinkedIn|DevTools|OpenAI|PostgreSQL|iPhone|iPad|macOS|iOS|NixOS|eBay)\b/g;
// Opens with a word that points back to a sentence that is not there.
const BACK = /^(?:it|that|this|they|these|those|both|same|neither|either|so|but|then|also|and|none|all (?:of them|(?:two|three|four|five) (?:are|were|have|work|pass)))\b/i;
const POINTS = /\b(?:(?:below|above)(?! (?:the|an?|its|their|\d))|the (?:former|latter)|as follows)\b/i;

// Left over from code, or half of a quotation.
const UNCLEAR = /\ba command\b|\b(?:file|folder)s?\b.*\b(?:file|folder)s?\b|^[^"]*"[^"]*$/;

// The words in a file or variable name: "timeline-view.tsx" and "timelineView" give "timeline view".
export function nameWords(name: string): string {
  const base = name.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  return base.replace(/^\.+|^\d\d-(?=\D)/, "").replace(/\.\w+$/, "").replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[^\p{L}\p{N}]+/gu, " ").trim().toLowerCase();
}

export const isGeneric = (words: string) => !words || KNOWN.test(words);

function place(path: string): string {
  const base = path.replace(/[.,]+$/, "").split("/").filter(Boolean).at(-1) ?? "";
  const words = nameWords(base);
  if (/^\/\w[\w-]*$/.test(path)) return path.slice(1).replaceAll("-", " ");
  if (/[*{}]/.test(base) || !words || words.length > 40) return "some files";
  return /\.\w+$/.test(base) ? `the ${words} file` : `the ${words} folder`;
}

function inCode(code: string): string {
  const text = code.trim();
  if (/^[\p{L}\p{N}]+$/u.test(text)) return nameWords(text);
  if (/^[\w.@~/-]*[/.][\w.@~/-]*$/.test(text) && !/\s/.test(text)) return place(text);
  if (/^[\w-]+$/.test(text) && !text.startsWith("-")) return nameWords(text);
  return "";
}

// One plain word in code marks is a word. With `whole`, a command stays as it is, because the text must not lose a sentence.
const spoken = (code: string, whole: boolean) => (whole ? inCode(code) || code.trim() : /^[A-Za-z]{3,}$/.test(code) && !CODE.test(code) ? code : GAP);
const eitherOr = (m: string) => /^[A-Za-z]{2,}\/[A-Za-z]{2,}$/.test(m);

function plain(text: string, whole: boolean): string {
  return text
    .replace(/<[a-z][\w-]*(?:\s[^>]*)?>|<\/[\w-]+>/gi, " ")
    .replace(/```[\s\S]*?(?:```|$)/g, "\n")
    .replace(/^\s*(?:\||>).*$/gm, "")
    .replace(/^\s*#{1,6}\s+(.*)$/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, "")
    .replace(/\*\*|__|(?<!\w)\*(?=\S)|(?<=\S)\*(?!\w)/g, "")
    .replace(/`([^`\n]+)`/g, (_, code) => spoken(code, whole))
    .replace(/https?:\/\/[^\s)]+/g, whole ? "a web page" : GAP)
    .replace(FILE, (m) => (eitherOr(m) ? m.replace("/", " or ") : whole ? place(m) : GAP))
    .replace(/\s*\([^()]*\u0001[^()]*\)/g, "")
    .replace(/\b(the|a|this|its|your|my|our) (?:the|a|an) /gi, "$1 ")
    .replace(/\b(file|folder) \1\b/g, "$1");
}

// The sentences of a text. Without `whole`, a command, path or name from code leaves a gap in its sentence.
export function sentences(text: string, whole = false): string[] {
  const { text: safe, cut } = clip(text, MAX_SOURCE);
  const list = plain(safe, whole)
    .split(/\n+|(?<=[.!?]["')]?)(?<!\b(?:e\.g|i\.e|vs|etc)\.)\s+(?=["'(\p{Lu}\d])/u)
    .map((s) => s.replace(/\s+/g, " ").replace(/\s+([.,;:!?])/g, "$1").replace(/[:;,]$/, "").trim())
    .filter((s) => /\p{L}{2}/u.test(s));
  if (cut && list.length > 1) list.pop(); // it can end in the middle
  return list.map(tidy);
}

// True when a sentence has no traces of code and points at nothing that is not shown.
const isPlain = (s: string) => !/^\d+: /.test(s) && !s.includes(GAP) && !UNCLEAR.test(s) && !POINTS.test(s) && !CODE.test(s.replace(PROPER, ""));

// True when it also says something on its own to a person who does not read code.
function standsAlone(s: string): boolean {
  const words = s.match(/\p{L}{2,}/gu) ?? [];
  return isPlain(s) && words.length >= 4 && s.length >= 15 && !(BACK.test(s) && words.length < 12);
}

// Tells what comes next, not what came out of the work.
const PLANS = /^(?:(?:good|ok|okay|great|right)[,:;]?\s+)?(?:I['’]ll|I will|I['’]m (?:going|about)|let me|let['’]s|next|now|first|then|time to|\w+ first,|copy|put|waiting|[A-Z][a-z]+ing\b(?! \w+ (?:is|was|are|were|works?|passes)\b))\b/i;
export const isIntent = (s: string) => PLANS.test(s) || GOAL.test(s);

function tidy(s: string): string {
  const out = s.charAt(0).toUpperCase() + s.slice(1);
  return /[.!?…"')\]]$/.test(out) ? out : `${out}.`;
}

export function cutAt(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max / 2)).replace(/[\s,;:.(-]+$/, "")}…`;
}

// Talks to the person or about the agent itself, and not about what a picture or the work shows.
export const isChat = (s: string) => /^(?:agreed|yes|yeah|no|ok|okay|sure|right|thanks|got it|that['’]s|you['’]re)\b|\bI(?:['’]m|['’]ll| am| will)\b/i.test(s);

const bag = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

// True when a text says about the same as one of the others.
export function isRepeat(text: string, others: string[]): boolean {
  const a = bag(text);
  return others.some((o) => {
    const b = bag(o);
    const both = [...a].filter((w) => b.has(w)).length;
    return both / Math.max(1, a.size + b.size - both) >= 0.75;
  });
}

// The first sentence that stands alone, with up to `count - 1` that follow it, or "" when there is none.
export function say(text: string, max = 220, count = 1): string {
  const list = sentences(text);
  const from = list.findIndex(standsAlone);
  if (from < 0) return "";
  const end = list.findIndex((s, i) => i > from && !isPlain(s));
  return fit(list.slice(from, end < 0 ? undefined : end), max, count);
}

// The same for a text that must not lose a sentence, such as a question.
export const sayWhole = (text: string, max = 220, count = 1) => fit(sentences(text, true), max, count);

function fit(list: string[], max: number, count: number): string {
  let out = "";
  for (const s of list.slice(0, count)) {
    if (out && out.length + s.length + 1 > max) break;
    out = out ? `${out} ${s}` : cutAt(s, max);
  }
  return out;
}

// Points at something that an earlier sentence names.
const POINTS_BACK = /\b(?:it|this|that|these|those|one)\b/i;
const MAX_ASKED = 200;

// The question at the end of a message, or "" when it ends with no question. "Which one? Red or blue?" is one question.
// A question that says little alone, such as "Merge it now?", keeps the sentence before it, cut when both are too long.
export function askedIn(text: string): string {
  const list = sentences(text.slice(-1200), true);
  const isAsked = (s = "") => /\?["'”’)\]*_`]*$/.test(s);
  if (!isAsked(list.at(-1))) return "";
  const from = list.length - (isAsked(list.at(-2)) ? 2 : 1);
  const asked = cutAt(list.slice(from).join(" "), 400);
  const before = asked.split(" ").length < 6 || POINTS_BACK.test(asked) ? list[from - 1] : "";
  const room = MAX_ASKED - asked.length - 1;
  return before && room >= 20 ? `${cutAt(before, room)} ${asked}` : asked;
}

// An order about something that only the rest of the prompt names.
const LOOSE = /^(?:please\s+)?\w+(?: up| on| out)? (?:them|these|those|that|this|it)\b|\bthat last\b/i;

// The sentence of a prompt that says what to deliver, or "" when no sentence does.
export function goalIn(prompt: string): string {
  const found = sentences(prompt).slice(0, 4).find((s) => GOAL.test(s) && s.length >= 20 && isPlain(s) && !LOOSE.test(s));
  return found ? cutAt(found, 220) : "";
}

const SIZES: [RegExp, string][] = [
  [/^(?:3[2-9]\d|4[0-3]\d)$/, "phone width"], [/^(?:7[2-9]\d|8\d\d)$/, "tablet width"], [/^(?:1[0-9]\d\d|2\d\d\d)$/, "desktop width"],
  [/^(?:phone|mobile)$/, "phone width"], [/^tablet$/, "tablet width"], [/^(?:desktop|wide)$/, "desktop width"], [/^dark$/, "dark"], [/^light$/, "light"],
];
const STATES = /^(?:error|empty|loading|offline|success|failed)$/;
const PARTS = /(?:panel|sheet|row|map|menu|dialog|form|list|table|graph|chart|header|footer|card|button|overview|page)$/;
const NO_MEANING = /^(?:shots?|screenshots?|images?|img|pictures?|tmp|temp|out|output|png|full|final|new|old|v?\d+|(?!by|on|in|of|to|at|up|no|is|or|an|my|go|as)[a-z]{2}|[a-z]{1,2}\d+|(?!a)[a-z]|\d+[a-z]|[0-9a-f]{6,}|[^aeiouy\d]{3,}|copy|page)$/;

// True when a sentence tells what somebody has in the end. A list of parts or a rule for the builder does not.
export const isOutcome = (s: string) =>
  !/\b(?:only|left out|refuses?|masked|README|server|script|tests? (?:pass|passes|run|runs)|must)\b/i.test(s) &&
  /\b(?:is|are|has|have|can|comes?|gets?|sees?|shows?|finds?|match(?:es)?|works?|uses?|opens?|runs?|stays?|reach(?:es)?|pays?|picks?|prints?|knows?|reads?|says?|makes?|keeps?|starts?|lives?|arrives?|offers?|downloads?|fits?|signs?|agree|sends?|reminds?|switch(?:es)?|looks?|loads?|takes?|becomes?|orders?|asks?|types?|closes?|scans?|searches)\b/i.test(s.replace(/ (?:that|which|to) \w+/g, ""));

// Words that a file name can use beside the words of the plan itself. ALONE names a page with no other word.
const ALONE = /^(?:home|login|settings|search|profile|account|cart|checkout|dashboard|overview|timeline)$/;
const COMMON = /^(?:menu|dialog|list|table|form|chart|map|header|footer|message|results?)$/;
const LINKS = /^(?:a|an|and|of|the|for|on|in|to|at|no|by|with|without|before|after)$/;
// Fits every picture of a plan, so it names none.
const WEAK = /^(?:app|site|page|view|side|window|board|plan|tasks?|tickets?|workstreams?|all|real|live|open|show|move|make|use|fix|build|draw|read|write)$/;

// The sizes and colours that a file name gives: "home-1440-light.png" gives "desktop width" and "light".
export const pictureLook = (file: string): string[] =>
  [...new Set(nameWords(file).split(" ").flatMap((w) => SIZES.find(([re]) => re.test(w))?.[1] ?? []))];

// "home-1440-light.png" gives "Home page, desktop width, light". "" when a word is neither common nor in `known`, the words of the plan.
export function pictureName(file: string, known: Set<string>): string {
  const said: string[] = [];
  const words = nameWords(file).replace(/([a-z]{3,})(\d)/g, "$1 $2").split(" ").filter((w) => {
    const size = SIZES.find(([re]) => re.test(w))?.[1];
    if (size && !said.includes(size)) said.push(size);
    return w && !size && !NO_MEANING.test(w);
  });
  // The page at the address "/" is often saved as "slash" or "root".
  if (words.length === 1) words[0] = words[0]!.replace(/^(?:slash|root|index)$/, "home");
  if (words[0] === "a") words.shift(); // "a-list.png" is version A
  const [only = ""] = words;
  const clear = words.every((w) => [ALONE, COMMON, STATES, LINKS].some((re) => re.test(w)) || known.has(w)) && words.some((w) => !LINKS.test(w) && !WEAK.test(w));
  if (!clear || (words.length === 1 && !ALONE.test(only) && !STATES.test(only))) return "";
  const kind = words.length > 1 || PARTS.test(only) ? "" : STATES.test(only) ? " state" : " page";
  const name = words.join(" ") + kind;
  return [name.charAt(0).toUpperCase() + name.slice(1), ...said].join(", ");
}
