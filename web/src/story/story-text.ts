import type { Shot, StoryStep } from "../../../server/types.ts";

const LEADS: Partial<Record<StoryStep["kind"], string>> = { blocked: "Blocked.", asked: "Asked.", finished: "Finished.", found: "Found." };
// A word for the kinds that matter most, unless the sentence starts with it already.
export function leadOf(s: StoryStep): string {
  const lead = LEADS[s.kind] ?? "";
  return lead && s.text.toLowerCase().startsWith(lead.slice(0, -1).toLowerCase()) ? "" : lead;
}
export const linkOf = (url: string) => url.replace(/^.*github\.com\/[^/]+\/[^/]+\/pull\/(\d+).*$/, "#$1").replace(/^https?:.*$/, "Open");

// "shots/03-Cart-before.png" and "cart after v2" name the same page.
const pageOf = (s: Shot) => s.caption.replace(/^.*\//, "").replace(/\.\w{3,4}$/, "").toLowerCase().replaceAll(/[-_\s]+/g, " ").replace(/^\d+ /, "")
  .replaceAll(/\b(before|after|old|new|again|fixed|v\d+)\b/g, "").replaceAll(/ +/g, " ").trim();
// The latest earlier screenshot of the same page at the same width.
export function pairOf(top: Shot, all: Shot[]): Shot | undefined {
  const page = pageOf(top);
  return page && page !== "screenshot" ? all.find((s) => s !== top && s.at < top.at && s.width === top.width && pageOf(s) === page) : undefined;
}

// The newest "finished" step is the result. Screenshots have their own place, so they are not steps here.
export function tellFrom(steps: StoryStep[], done: boolean): { result: StoryStep | undefined; steps: StoryStep[] } {
  const result = done ? steps.find((s) => s.kind === "finished") : undefined;
  return { result, steps: steps.filter((s) => s !== result && s.kind !== "shot") };
}

// The same id is the same step, and the later copy wins. Newest first.
export function mergeSteps(old: StoryStep[], fresh: StoryStep[]): StoryStep[] {
  const all = new Map([...old, ...fresh].map((s) => [s.id, s]));
  return [...all.values()].sort((a, b) => b.at.localeCompare(a.at));
}

const LONG = 150, SENTENCES = 2;
// The first sentence, and the second when both are short.
export function startOf(text: string): string {
  const parts = text.match(/.+?(?:[.!?]["”’)]?(?=\s)|$)/gs) ?? [text];
  let start = parts[0]!;
  for (const p of parts.slice(1, SENTENCES)) if (start.length + p.length <= LONG) start += p;
  const rest = text.slice(start.length).trim();
  if (rest && start.length > 2 * LONG) return `${start.slice(0, start.lastIndexOf(" ", 2 * LONG))}…`;
  return rest ? start : text;
}
// "Loop page" is only the name of a file.
export const tellsMore = (caption: string) => caption.trim().split(/\s+/).length > 3 && !/^\S+\.\w{3,4}$/.test(caption);
