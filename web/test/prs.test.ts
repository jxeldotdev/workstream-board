import { expect, test } from "vitest";
import type { PullRequest } from "../../server/types.ts";
import { groupOf, prFits, prViews } from "../src/data/prs.ts";
import { lane, task } from "./make.ts";

const pr = (number: number, more: Partial<PullRequest> = {}): PullRequest => ({
  key: `o/r#${number}`, number, repo: "o/r", url: `https://github.com/o/r/pull/${number}`, title: `Change ${number}`, state: "open", checks: "passing", review: "waiting", branch: null, createdAt: null, updatedAt: null, mergedAt: null, ...more,
});

test("a pull request stands under what it needs next", () => {
  const is = (more: Partial<PullRequest>, asked = false) => groupOf(pr(1, more), asked);
  expect([is({}, true), is({ checks: "failing", review: "approved" }), is({ state: "draft", review: "changes" }), is({ review: "approved" }), is({ review: "approved", checks: "pending" }), is({}), is({ state: "draft" }), is({ state: "merged", checks: "failing" }), is({ state: "closed" }), is({ state: "unknown" })])
    .toEqual(["you", "fix", "fix", "merge", "review", "review", "draft", "merged", "closed", "unknown"]);
});
test("what needs the person comes first, then the newest, and each is there once", () => {
  const prs = [pr(1, { state: "merged", mergedAt: "2026-01-01" }), pr(2, { state: "merged", mergedAt: "2026-01-02" }), pr(3), pr(4)];
  const l = lane([task("01", "review", { prKeys: ["o/r#4"] }), task("02", "review", { prKeys: ["o/r#4"] })], { prs, needsYou: [{ text: "Review #4", taskId: "ws/01", gate: null, agentId: null, url: prs[3]!.url, since: null }] as never }), views = prViews(l);
  expect(views.map((v) => `${v.group} ${v.pr.number}`)).toEqual(["you 4", "review 3", "merged 2", "merged 1"]);
  expect(views[0]!.tasks.map((t) => t.nn)).toEqual(["01", "02"]);
});
test("find looks at the title, the number and the task", () => {
  const [v] = prViews(lane([task("01", "review", { title: "Map pins", prKeys: ["o/r#7"] })], { prs: [pr(7)] }));
  expect(["change", "#7", "pins change", "zzz"].map((t) => prFits(v!, t))).toEqual([true, true, true, false]);
});
