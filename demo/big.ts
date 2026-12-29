// One large invented workstream, to show the board with up to 60 tasks.
import type { DemoAgent, DemoPlan, DemoPr, DemoTask } from "./data.ts";

const SLUG = "library-app";
const REPO = "city-library";
const STAGES: [string, string[]][] = [
  ["Foundations", [
    "Set up the app shell", "Choose the data model", "Sign in with a link", "Store the member card on the phone", "Shared buttons and fields",
    "Offline cache for the catalog", "Error messages people understand", "Load test data for 400 books", "Crash reports", "First build on real phones",
  ]],
  ["Catalog", [
    "Catalog endpoint", "Subject and age tabs", "Book page", "Save a book to my list", "Show books that are out",
    "Search books by title", "Reminders before a due date", "New arrivals banner", "Share my list as a link", "Catalog works with no signal",
  ]],
  ["Branches", [
    "List all branches", "Show opening hours", "Find the nearest branch", "Free seats per branch", "Which branch has the book",
    "Book a study room", "Events per branch", "Step-free entrances", "Branch pages stored on the phone", "Test in three branches",
  ]],
  ["Borrow", [
    "Borrow with the phone camera", "Renew a book", "Reserve ahead", "Pay a late fee", "Pause a reservation",
    "Waiting time per book", "Book ready message", "Return box receipt", "Shelf screen for reservations", "Daily loans report",
  ]],
  ["Staff tools", [
    "Staff sign in", "Shift list", "Swap a shift", "Report a damaged book with a photo", "Send a repair to the right team",
    "Lost and found list", "Message all staff", "Scan a shelf", "Supplier order list", "Staff training mode",
  ]],
  ["Launch", [
    "Texts in four languages", "Screen reader check", "Load test with 20,000 members", "Privacy page", "Store listing and pictures",
    "Beta with 200 members", "Fix the beta findings", "Support answers", "Release to the stores", "Watch the first week",
  ]],
];

const STARTS = [0, 8, 11, 14, 3, 18]; // the finished task that each stage starts from
// Dependencies inside a stage of ten: a fan-out, then two joins. Negative numbers point to the stage before.
const SHAPE: number[][] = [[], [1], [1], [1, -5], [2], [2, 3], [4], [5, 6], [7], [8, 9]];
const pad = (n: number) => String(n).padStart(2, "0");

export function bigWorkstream(size: number): { plan: DemoPlan; prs: DemoPr[]; agents: DemoAgent[] } {
  const titles = STAGES.flatMap(([, list], stage) => list.map((title) => ({ title, stage }))).slice(0, size);
  const needs = titles.map(({ stage }, i) =>
    (i % 10 ? SHAPE[i % 10].map((d) => stage * 10 + d + (d < 0 ? 1 : 0)) : [STARTS[stage]]).filter((n) => n > 0));
  const tasks: DemoTask[] = titles.map(({ title, stage }, i) => ({
    nn: pad(i + 1), title, stage: stage + 1, state: "not started",
    deps: needs[i].map((n) => (i % 10 === 9 && n % 10 === 9 ? `${pad(n)} (partial)` : pad(n))).join(", ") || "none",
  }));

  const prs: DemoPr[] = [];
  const landed = new Set<number>();
  const give = (i: number, state: DemoPr["state"], checks: DemoPr["checks"], review: DemoPr["review"]) => {
    tasks[i].pr = 400 + i;
    prs.push({ repo: REPO, number: 400 + i, title: titles[i].title, state, checks, review });
  };
  const goal = Math.round(size * 0.4);
  tasks.forEach((t, i) => {
    if (landed.size >= goal || i % 10 === 8 || (i >= 20 && [2, 5].includes(i % 10)) || !needs[i].every((n) => landed.has(n))) return;
    landed.add(i + 1);
    t.state = i < size * 0.3 ? "merged to main" : "merged to stage";
    t.proof = `${6 + (i % 9)} tests pass`;
    give(i, "merged", "success", "APPROVED");
  });
  const open = tasks.map((_, i) => i).filter((i) => !landed.has(i + 1) && needs[i].every((n) => landed.has(n)));
  const pattern = ["building", "in review", "building", "ask", "building", "in review", "building", "not started"];
  open.forEach((i, n) => {
    const state = pattern[n % pattern.length];
    if (state === "ask") Object.assign(tasks[i], { state: "blocked, waiting on you to choose a supplier", notes: "Two offers are in research/numbers.md." });
    else tasks[i].state = state;
    if (state === "in review") give(i, "open", n % 2 ? "success" : "pending", "");
  });
  const later = tasks.findIndex((t, i) => t.state === "not started" && needs[i].some((n) => tasks[n - 1].state === "building"));
  if (later !== -1) tasks[later].state = `blocked by ${pad(needs[later].find((n) => tasks[n - 1].state === "building") as number)}`;

  const lead: DemoAgent = { id: "lead-library", name: "Run the library app plan", repo: REPO, plan: SLUG, prompt: "Run the plan in", tmux: "library:0.0" };
  const on = (state: string) => tasks.filter((t) => t.state === state);
  const helpers = [...on("building").map((t) => ({ t, review: false })), ...on("in review").map((t) => ({ t, review: true })), ...on("merged to stage").map((t) => ({ t, review: false }))].slice(0, 7);
  const agents = helpers.map(({ t, review }, i): DemoAgent => ({
    id: `lib${pad(i + 1)}`, parent: lead.id, name: review ? `Review: ${t.title}` : t.title, type: review ? "code-reviewer" : undefined,
    repo: REPO, plan: SLUG, nn: t.nn, prompt: review ? "Review" : "Build", shots: i % 3, end: t.state === "merged to stage" ? "done" : undefined,
  }));
  const plan: DemoPlan = {
    slug: SLUG, repo: REPO, title: "Library app for 60 branches",
    outcome: "Every member finds, borrows and renews a book on the phone, and the staff work from the same app.",
    answer: "Paper cards and four separate tools become one app that works offline.",
    stages: STAGES.slice(0, Math.ceil(size / 10)).map(([name], s) => {
      const own = tasks.filter((t) => t.stage === s + 1);
      const state = own.every((t) => t.state === "merged to main") ? "merged to main" : own.some((t) => t.state !== "not started") ? "building" : "not started";
      return { name, state };
    }),
    tasks,
    gates: [{ name: "Plan approval", state: "approved, version 60ab12cd34ef" }, { name: "Release to the stores", state: "not reached" }],
    log: ["Two suppliers sent an offer, a choice is needed.", "The catalog works with no signal on both test phones.", "Foundations are on main."],
  };
  return { plan, prs, agents: [lead, ...agents] };
}
