import type { PullRequest } from "../../../server/types.ts";
import type { Lane, TaskView } from "./model.ts";

/* Many pull requests, sorted by what each one needs next */

export const PR_GROUPS = [
  ["you", "Needs you"], ["fix", "To fix"], ["merge", "Ready to merge"], ["review", "In review"], ["draft", "Drafts"], ["unknown", "State unknown"], ["merged", "Merged"], ["closed", "Closed"],
] as const;
export type PrGroup = (typeof PR_GROUPS)[number][0];
export type PrView = { pr: PullRequest; group: PrGroup; tasks: TaskView[] };

export const isOver = (p: PullRequest) => p.state === "merged" || p.state === "closed";
export const prAsked = (lane: Lane, p: PullRequest) => lane.asks.some((a) => a.url === p.url);
export const openPrs = (lane: Lane) => lane.prs.filter((p) => !isOver(p));

export function groupOf(p: PullRequest, asked: boolean): PrGroup {
  if (asked) return "you";
  if (p.state !== "open" && p.state !== "draft") return p.state;
  if (p.checks === "failing" || p.review === "changes") return "fix";
  if (p.state === "draft") return "draft";
  return p.review === "approved" && p.checks !== "pending" ? "merge" : "review";
}

const at = (p: PullRequest) => p.mergedAt ?? p.updatedAt ?? "";
export function prViews(lane: Lane): PrView[] {
  const tasks = Map.groupBy(lane.tasks.flatMap((task) => task.prs.map((p) => ({ key: p.key, task }))), (x) => x.key), order = PR_GROUPS.map(([g]) => g);
  return lane.prs.map((pr) => ({ pr, group: groupOf(pr, prAsked(lane, pr)), tasks: (tasks.get(pr.key) ?? []).map((x) => x.task) }))
    .sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || at(b.pr).localeCompare(at(a.pr)) || b.pr.number - a.pr.number);
}
// Every typed word is in the title, the number, the branch, the repository or the name of a task.
export function prFits({ pr, tasks }: PrView, typed: string): boolean {
  const all = [pr.title, `#${pr.number}`, pr.branch ?? "", pr.repo, ...tasks.map((t) => t.title)].join(" ").toLowerCase();
  return typed.toLowerCase().split(/\s+/).every((w) => all.includes(w));
}
