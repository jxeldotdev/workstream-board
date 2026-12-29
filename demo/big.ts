// The largest invented workstream, to show the board with up to 60 tasks.
import type { DemoAgent, DemoPlan, DemoPr, DemoTask } from "./data.ts";

const SLUG = "library-app";
const REPO = "city-library";
const MAIN = "merged to main", STAGE = "merged to stage", BUILDING = "building", REVIEW = "in review", LATER = "not started";

// Each task: its title, the tasks it waits for, and its state. A task waits only for earlier ones, so a smaller plan is still whole.
const STAGES: [string, [string, string, string][]][] = [
  ["Foundations", [
    ["Set up the app shell", "none", MAIN],
    ["Choose the data model", "none", MAIN],
    ["Sign in with a link", "01", MAIN],
    ["Store the member card on the phone", "01, 02", MAIN],
    ["Shared buttons and fields", "01", MAIN],
    ["Offline cache for the catalog", "02", MAIN],
    ["Error messages people understand", "05", MAIN],
    ["Load test data for 400 books", "02", MAIN],
    ["Crash reports", "07", BUILDING],
    ["First build on real phones", "09", "blocked by 09"],
  ]],
  ["Catalog", [
    ["Catalog endpoint", "08", MAIN],
    ["Subject and age tabs", "05, 11", MAIN],
    ["Book page", "11", MAIN],
    ["Save a book to my list", "05, 11", MAIN],
    ["Show books that are out", "13", STAGE],
    ["Search books by title", "11", MAIN],
    ["Reminders before a due date", "11", MAIN],
    ["New arrivals banner", "11", MAIN],
    ["Share my list as a link", "14", REVIEW],
    ["Catalog works with no signal", "06, 13", REVIEW],
  ]],
  ["Branches", [
    ["List all branches", "08", STAGE],
    ["Show opening hours", "21", STAGE],
    ["Find the nearest branch", "21", BUILDING],
    ["Free seats per branch", "21", STAGE],
    ["Which branch has the book", "13, 21", STAGE],
    ["Branch pages on the phone", "06, 25", BUILDING],
    ["Events per branch", "21", STAGE],
    ["Step-free entrances", "23", LATER],
    ["Book a study room", "03, 26", LATER],
    ["Test in three branches", "26, 28", LATER],
  ]],
  ["Borrow", [
    ["Borrow with the phone camera", "04, 13", STAGE],
    ["Renew a book", "31", STAGE],
    ["Reserve ahead", "25", BUILDING],
    ["Return box receipt", "32", LATER],
    ["Pause a reservation", "33", LATER],
    ["Waiting time per book", "35", LATER],
    ["Book ready message", "17, 33", LATER],
    ["Pay a late fee", "34", LATER],
    ["Shelf screen for reservations", "37", LATER],
    ["Daily loans report", "34", LATER],
  ]],
  ["Staff tools", [
    ["Staff sign in", "03", REVIEW],
    ["Shift list", "41", LATER],
    ["Swap a shift", "42", LATER],
    ["Report a damaged book with a photo", "41", LATER],
    ["Send a repair to the right team", "44", LATER],
    ["Lost and found list", "45", LATER],
    ["Message all staff", "43", LATER],
    ["Scan a shelf", "31", "blocked, waiting on you to choose a supplier for the shelf scanners"],
    ["Supplier order list", "45, 48", LATER],
    ["Staff training mode", "47, 48", LATER],
  ]],
  ["Launch", [
    ["Texts in four languages", "07", BUILDING],
    ["Screen reader check", "51", LATER],
    ["Load test with 20,000 members", "32", LATER],
    ["Privacy page", "10", LATER],
    ["Store listing and pictures", "52 (partial), 54", LATER],
    ["Beta with 200 members", "30, 37, 52, 53", LATER],
    ["Fix the beta findings", "56", LATER],
    ["Support answers", "56", LATER],
    ["Release to the stores", "55, 57", LATER],
    ["Watch the first week", "59", LATER],
  ]],
];
const NOTES: Record<string, string> = { "Scan a shelf": "Two offers are in research/numbers.md." };

const pad = (n: number) => String(n).padStart(2, "0");
const merged = (t: DemoTask) => t.state === MAIN || t.state === STAGE;

export function bigWorkstream(size: number): { plan: DemoPlan; prs: DemoPr[]; agents: DemoAgent[] } {
  const tasks = STAGES.flatMap(([, list], stage) => list.map((row) => ({ row, stage }))).slice(0, size)
    .map(({ row: [title, deps, state], stage }, i): DemoTask => {
      const task: DemoTask = { nn: pad(i + 1), title, stage: stage + 1, deps, state, notes: NOTES[title] };
      if ([MAIN, STAGE, BUILDING, REVIEW].includes(state)) task.pr = 401 + i;
      if (merged(task)) task.proof = `${6 + (i % 9)} tests pass`;
      return task;
    });
  const prs = tasks.filter((t) => t.pr).map((t): DemoPr => ({
    repo: REPO, number: t.pr!, title: t.title, state: merged(t) ? "merged" : t.state === REVIEW ? "open" : "draft",
    checks: merged(t) || t.state === REVIEW ? "success" : "pending", review: merged(t) ? "APPROVED" : "",
  }));

  const lead: DemoAgent = { id: "lead-library", name: "Run the library app plan", repo: REPO, plan: SLUG, prompt: "Run the plan in", tmux: "library:0.0" };
  const on = (state: string) => tasks.filter((t) => t.state === state);
  const agents = [...on(BUILDING), ...on(REVIEW), ...on(STAGE).slice(0, 2)].map((t, i): DemoAgent => ({
    id: `lib${pad(i + 1)}`, parent: lead.id, name: t.state === REVIEW ? `Review: ${t.title}` : t.title, type: t.state === REVIEW ? "code-reviewer" : undefined,
    repo: REPO, plan: SLUG, nn: t.nn, prompt: t.state === REVIEW ? "Review" : "Build", shots: merged(t) ? 0 : 1, end: merged(t) ? "done" : undefined,
  }));
  const plan: DemoPlan = {
    slug: SLUG, repo: REPO, title: "Library app for 60 branches",
    outcome: "Every member finds, borrows and renews a book on the phone, and the staff work from the same app.",
    answer: "Paper cards and four separate tools become one app that works offline.",
    stages: STAGES.slice(0, Math.ceil(size / 10)).map(([name], s) => {
      const own = tasks.filter((t) => t.stage === s + 1);
      return { name, state: own.every((t) => t.state === MAIN) ? MAIN : own.some((t) => t.state !== LATER) ? BUILDING : LATER };
    }),
    tasks,
    gates: [{ name: "Plan approval", state: "approved, version 60ab12cd34ef" }, { name: "Release to the stores", state: "not reached" }],
    log: ["48: two suppliers sent an offer, a choice is needed.", "20: the catalog works with no signal on both test phones.", "The data model and the sign in are on main."],
  };
  return { plan, prs, agents: [lead, ...agents] };
}
