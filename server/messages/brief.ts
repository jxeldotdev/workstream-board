// The form for a decision, and the check that it says enough to somebody who knows nothing about the work.
import type { Brief, Option } from "./types.ts";

type Rule = { min: number; max: number; ask: string }; // characters, and what the writer must put there

const TEXTS = {
  title: { min: 8, max: 100, ask: "What is decided, clear without the rest, in at most 100 characters" },
  situation: { min: 200, max: 2000, ask: "For a reader who has never heard of this work. What the project is and who uses it. What this work is for and where it stands now. What happened that needs a decision. Explain every name and short form" },
  question: { min: 15, max: 300, ask: "The one thing to decide, as one question that ends in ?" },
  impact: { min: 60, max: 1000, ask: "Who and what this changes, what it costs in money or time, and what is held up until it is decided" },
  undo: { min: 16, max: 600, ask: "How to go back after the recommended option, and what that costs. Or: Cannot be undone" },
  meanwhile: { min: 40, max: 800, ask: "What you do until the answer comes, and what you change if the answer is another option" },
} satisfies Record<string, Rule>;
const OPTION = {
  label: { min: 2, max: 60, ask: "The option in two to six words" },
  what: { min: 20, max: 600, ask: "What you do if this is picked, in plain steps" },
  result: { min: 20, max: 600, ask: "What is then true, and for whom" },
  risk: { min: 20, max: 600, ask: "What can go wrong, how likely and how bad. If nothing can, say why" },
} satisfies Record<string, Rule>;
const WHY: Rule = { min: 30, max: 800, ask: "Why this option is better than the others, with the fact that decides it" };
const WAITS: Rule = { min: 30, max: 600, ask: "Why nothing can go on without the answer, or null (without quotes) to go on with the recommended option" };

const FIELDS = ["title", "situation", "question", "impact", "options", "recommend", "undo", "waits", "meanwhile", "links"];
const hole = (ask: string) => `<${ask}>`;
const option = (key: string, what: string) => ({ key, label: hole(OPTION.label.ask), what: hole(what), result: hole(OPTION.result.ask), risk: hole(OPTION.risk.ask) });

export const TEMPLATE = {
  title: hole(TEXTS.title.ask),
  situation: hole(TEXTS.situation.ask),
  question: hole(TEXTS.question.ask),
  impact: hole(TEXTS.impact.ask),
  options: [option("a", OPTION.what.ask), option("b", `${OPTION.what.ask}. For an approval: that you do not do it, and what happens instead`)],
  recommend: { key: "a", why: hole(WHY.ask) },
  undo: hole(TEXTS.undo.ask),
  waits: null,
  meanwhile: hole(TEXTS.meanwhile.ask),
  links: [{ text: hole("What it is, such as: Pull request 12, the new map"), url: hole("https://...") }],
};

export const TEMPLATE_HELP = `Replace every <...>. The reader decides from this text alone, perhaps weeks later and on a phone.
waits: leave it null, and go on with the option you recommend. Give a reason only when the option you recommend cannot be undone, touches a live system, a secret, money or other people, or when a wrong guess throws away most of the work.
links: one for each ticket, plan and pull request that you name, or [].`;

// Text from an agent goes to terminals and pages, so it keeps no control characters.
export const plain = (text: string) => text.replace(/\r\n?/g, "\n").replace(/[\0-\x08\x0b-\x1f\x7f-\x9f]/g, "").trim();
export const oneLine = (text: string) => plain(text).replace(/\s+/g, " ");

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// The brief, or every line that says what to write. `plan` is the plan of the thread, which the page links itself.
export function checkBrief(input: unknown, plan: string | null): { title: string; brief: Brief } | { wrong: string[] } {
  if (!isObject(input)) return { wrong: ["The brief must be one JSON object, as in the template."] };
  const wrong: string[] = [];
  const extra = (value: Record<string, unknown>, known: string[], name: string) => {
    for (const k of Object.keys(value)) if (!known.includes(k)) wrong.push(`${name}${oneLine(k).slice(0, 40)}: there is no such field. The fields are ${known.join(", ")}.`);
  };
  const text = (value: unknown, name: string, rule: Rule): string => {
    const got = typeof value === "string" ? plain(value) : "";
    const say = (problem: string) => wrong.push(`${name}: ${problem}. Write: ${rule.ask}${rule.ask.endsWith("?") ? "" : "."}`);
    if (value !== undefined && value !== null && typeof value !== "string") say("must be a text");
    else if (!got) say("missing");
    else if (/^<[^]*>$/.test(got)) say("still the text of the template");
    else if (got.length < rule.min) say(`says too little (${got.length} characters, at least ${rule.min})`);
    else if (got.length > rule.max) wrong.push(`${name}: too long (${got.length} characters, at most ${rule.max}). Keep what the reader needs to decide, and link to the rest.`);
    return got;
  };

  extra(input, FIELDS, "");
  const title = oneLine(text(input.title, "title", TEXTS.title));
  const situation = text(input.situation, "situation", TEXTS.situation);
  const question = text(input.question, "question", TEXTS.question);
  if (question.length >= TEXTS.question.min && !/[?？؟]\W*$/.test(question)) wrong.push("question: ask one question that ends in ?");
  const impact = text(input.impact, "impact", TEXTS.impact);

  const given = Array.isArray(input.options) ? input.options : [];
  if (given.length < 2) wrong.push('options: give two or more. For an approval, write "a" for: do it, and "b" for: do not do it.');
  if (given.length > 6) wrong.push("options: too many. Give the best two to six.");
  const options = given.map((value: unknown, i): Option => {
    const o = isObject(value) ? value : {};
    const key = "abcdefghijklmnopqrstuvwxyz"[i] ?? "";
    const name = `options[${key}]`;
    extra(o, ["key", ...Object.keys(OPTION)], `${name}.`);
    if (o.key !== key) wrong.push(`${name}.key: write "${key}". The keys are a, b, c in order.`);
    return {
      key,
      label: oneLine(text(o.label, `${name}.label`, OPTION.label)),
      what: text(o.what, `${name}.what`, OPTION.what),
      result: text(o.result, `${name}.result`, OPTION.result),
      risk: text(o.risk, `${name}.risk`, OPTION.risk),
    };
  });
  const labels = options.map((o) => o.label.toLowerCase());
  if (labels.some((l, i) => l && !l.startsWith("<") && labels.indexOf(l) !== i)) wrong.push("options: two have the same label. Give each its own.");

  const choice = isObject(input.recommend) ? input.recommend : {};
  extra(choice, ["key", "why"], "recommend.");
  const key = typeof choice.key === "string" ? choice.key : "";
  if (options.length && !options.some((o) => o.key === key)) wrong.push(`recommend.key: write the key of the option that you would pick: ${options.map((o) => o.key).join(" or ")}.`);
  const why = text(choice.why, "recommend.why", WHY);

  const undo = text(input.undo, "undo", TEXTS.undo);
  const waits = input.waits === undefined || input.waits === null || input.waits === "" ? null : text(input.waits, "waits", WAITS);
  if (waits === null && /^\W*(?:(?:it|this|that) )?(?:(?:cannot|can not|can['’]t) be (?:undone|reversed)|(?:is )?irreversible)/i.test(undo))
    wrong.push("waits: undo says that this cannot be undone, so do not go ahead without an answer. Write in waits why that step needs one, or recommend an option that can be undone.");
  const meanwhile = text(input.meanwhile, "meanwhile", TEXTS.meanwhile);

  if (input.links !== undefined && !Array.isArray(input.links)) wrong.push('links: give a list, such as [{ "text": "Pull request 12, the new map", "url": "https://..." }], or [].');
  const links = (Array.isArray(input.links) ? input.links : []).map((value: unknown, i) => {
    const link = isObject(value) ? value : {};
    const name = `links[${i + 1}]`;
    extra(link, ["text", "url"], `${name}.`);
    const label = oneLine(text(link.text, `${name}.text`, { min: 3, max: 200, ask: "What the reader finds there" }));
    const url = typeof link.url === "string" ? link.url.trim() : "";
    if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) wrong.push(`${name}.url: write a whole address that starts with https://, or remove this link. The reader cannot open a file on your computer.`);
    return { text: label, url };
  });

  const body = [title, situation, question, impact, ...options.flatMap((o) => [o.label, o.what, o.result, o.risk]), why, undo, waits ?? "", meanwhile].join("\n");
  for (const thing of unlinked(body, links, plan)) wrong.push(`links: the brief names ${thing} but does not link to it. Add { "text": "...", "url": "https://..." }, or say what it is in words and leave the name out.`);
  const memory = body.match(/\b(?:as (?:we )?(?:discussed|mentioned|agreed)|as you (?:know|said|asked)|see above|mentioned (?:above|earlier)|(?:our|the) (?:earlier|previous|last) (?:chat|conversation|discussion|message))\b/i);
  if (memory) wrong.push(`"${memory[0]}": the reader does not remember that. Write here what it was.`);

  return wrong.length ? { wrong } : { title, brief: { situation, question, impact, options, recommend: { key, why }, undo, waits, meanwhile, links } };
}

// Names such as UTF-8 look like the key of a ticket.
const NOT_TICKETS = /^(?:UTF|SHA|MD|ISO|AES|RSA|RFC|PEP|CVE|GPT|HTTP|TLS|IPV|ES|WCAG|COVID|ARM|X|P|H|Q|V|T)-/;

// The tickets, plans and pull requests that a text names and no link leads to.
function unlinked(text: string, links: Brief["links"], plan: string | null): string[] {
  const words = text.replace(/https?:\/\/\S+/g, " ");
  const linked = links.map((l) => `${l.text}\n${l.url}`.toLowerCase());
  const has = (name: string) => linked.some((l) => new RegExp(`(?<![a-z0-9])${name.replace(/\W/g, "\\$&")}(?![a-z0-9])`).test(l));
  const missing = new Set<string>();
  const look = (re: RegExp, name: (id: string) => string) => {
    for (const m of words.matchAll(re)) if (!has(m[1]!.toLowerCase())) missing.add(name(m[1]!));
  };
  look(/(?:\bPRs?|\bpull requests?|\bmerge requests?)\s+#?(\d+)\b/gi, (n) => `pull request ${n}`);
  look(/(?<![\w&/])(?<!\b(?:PRs?|requests?|tickets?|tasks?)\s+)#(\d+)\b/gi, (n) => `#${n}`);
  for (const [, id] of words.matchAll(/\b([A-Z][A-Z0-9]{1,9}-\d+)\b/g)) if (!NOT_TICKETS.test(id!) && !has(id!.toLowerCase())) missing.add(id!);
  if (!plan) {
    look(/\btickets?\s+#?(\d+)\b/gi, (n) => `ticket ${n}`);
    look(/\.agents\/plans\/([\w.-]*\w)/g, (n) => `the plan ${n}`);
    look(/\bplan\s+["'`]([\w.-]+)["'`]/gi, (n) => `the plan ${n}`);
  }
  return [...missing];
}
