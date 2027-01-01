// The invented workstreams of the demo. Every name here is made up.
export type DemoTask = { nn: string; title: string; stage: number; deps: string; state: string; pr?: number; proof?: string; notes?: string };
export type DemoPlan = {
  slug: string;
  partOf?: string; // the slug of the plan that it belongs to
  repo: string;
  title: string;
  outcome: string;
  answer: string;
  stages: { name: string; state: string; pr?: number }[];
  tasks: DemoTask[];
  gates: { name: string; state: string }[];
  log: string[];
};
export type DemoPr = { repo: string; number: number; title: string; state: "open" | "draft" | "merged" | "closed"; checks: "success" | "failure" | "pending"; review: "APPROVED" | "CHANGES_REQUESTED" | "" };

const t = (nn: string, title: string, stage: number, deps: string, state: string, more: Partial<DemoTask> = {}): DemoTask => ({ nn, title, stage, deps, state, ...more });

export const PLANS: DemoPlan[] = [
  {
    slug: "checkout-rewrite", repo: "harbor-shop", title: "One-page checkout",
    outcome: "A guest pays on one page in under 40 seconds, and the old four-step checkout is gone.",
    answer: "Guests leave at the address step. One page with saved state removes three page loads.",
    stages: [{ name: "Foundations", state: "merged to main", pr: 212 }, { name: "The page", state: "building", pr: 219 }, { name: "Switch over", state: "not started" }],
    tasks: [
      t("01", "Cart totals from one endpoint", 1, "none", "merged to main", { pr: 212, proof: "24 tests pass" }),
      t("02", "Address form with lookup", 1, "none", "merged to main", { pr: 214, proof: "Playwright run green" }),
      t("03", "Payment element on the page", 2, "01", "building", { pr: 219, notes: "Uses the test key only" }),
      t("04", "Save the draft order as you type", 2, "01, 02", "in review", { pr: 220, proof: "Draft survives a reload" }),
      t("05", "Discount codes", 2, "03", "not started"),
      t("06", "Order summary that stays in view", 2, "03, 04", "not started"),
      t("07", "Remove the four-step checkout", 3, "05, 06", "not started"),
    ],
    gates: [{ name: "Plan approval", state: "approved, version 4c1f09aa27be" }, { name: "Turn on for 10% of guests", state: "not reached" }],
    log: ["04: ready for review, draft order survives a reload.", "Ruling: discount codes wait for the payment element.", "02: merged to main.", "01: merged to main."],
  },
  {
    slug: "forgiving-search", repo: "handbook", title: "Search that forgives typos",
    outcome: "A reader who types a word wrong still gets the right page in the first three results.",
    answer: "One search in five has a typo and returns nothing. A trigram index fixes most of them.",
    stages: [{ name: "Index", state: "building", pr: 88 }, { name: "Results", state: "not started" }],
    tasks: [
      t("01", "Collect 200 real queries as a test set", 1, "none", "merged to main", { pr: 85, proof: "200 rows, checked by hand" }),
      t("02", "Build the trigram index", 1, "01", "building", { pr: 88 }),
      t("03", "Rank by page type", 1, "01", "building"),
      t("04", "Highlight the matched words", 2, "02", "not started"),
      t("05", "Suggest a corrected word", 2, "02, 03", "not started"),
      t("06", "Keyboard use from the first key", 2, "none", "blocked: which shortcut opens search?", { notes: "Slash or Ctrl K. Ctrl K is taken by the editor." }),
      t("07", "Measure the first-three rate weekly", 2, "05", "not started"),
    ],
    gates: [{ name: "Plan approval", state: "approved, version 9b20d1c4e6f3" }],
    log: ["06: parked, the shortcut needs a decision.", "02 and 03 run side by side.", "01: merged to main."],
  },
  {
    slug: "cluster-upgrade", repo: "platform-charts", title: "Move the clusters to 1.34",
    outcome: "All three clusters run 1.34 with no request lost during the change.",
    answer: "Support for the current version ends in March. Two add-ons must move first.",
    stages: [{ name: "Add-ons", state: "in review", pr: 341 }, { name: "Test cluster", state: "building" }, { name: "Production", state: "not started" }],
    tasks: [
      t("01", "List every removed API in use", 1, "none", "merged to stage", { pr: 338, proof: "0 left in the scan" }),
      t("02", "Upgrade the ingress add-on", 1, "01", "in review", { pr: 341 }),
      t("03", "Upgrade the metrics add-on", 1, "01", "blocked by 02", { notes: "Both change the same node pool." }),
      t("04", "Upgrade the test cluster", 2, "02, 03", "not started"),
      t("05", "Replay a day of traffic", 2, "04", "not started"),
      t("06", "Write the step-back guide", 2, "none", "done", { proof: "Dry run in 11 minutes" }),
      t("07", "Upgrade production", 3, "05, 06", "not started"),
    ],
    gates: [{ name: "Plan approval", state: "approved, version 77ac03e1d95b" }, { name: "Merge the API changes to main", state: "waiting on you, stage has been healthy for 24 hours" }, { name: "Upgrade production", state: "not reached" }],
    log: ["Gate: the API changes are healthy on stage, ready for your merge.", "06: done, dry run took 11 minutes.", "02: in review.", "01: merged to stage."],
  },
  {
    slug: "image-costs", repo: "lens-pipeline", title: "Halve the image bill",
    outcome: "Image storage and transfer cost half of today's bill, with no visible loss.",
    answer: "Most of the bill is originals sent to phones. Resize at the edge and expire old copies.",
    stages: [{ name: "Resize at the edge", state: "in review", pr: 57 }, { name: "Clean up", state: "in review", pr: 60 }],
    tasks: [
      t("01", "Measure what each size costs", 1, "none", "merged to main", { pr: 52, proof: "Table in research/costs.md" }),
      t("02", "Resize at the edge", 1, "01", "in review", { pr: 57 }),
      t("03", "Serve AVIF where it is supported", 1, "02 (partial)", "in review", { pr: 58 }),
      t("04", "Expire copies after 90 days", 2, "01", "in review", { pr: 60 }),
      t("05", "Alert when the bill rises", 2, "01", "done", { proof: "Test alert arrived" }),
      t("06", "Remove the old resize job", 2, "none", "in review", { pr: 61 }),
    ],
    gates: [{ name: "Plan approval", state: "approved, version 12de88f0b7a4" }],
    log: ["03: 41% smaller than JPEG on the sample set.", "02: open for review.", "05: done, test alert arrived."],
  },
  {
    slug: "welcome-emails", repo: "post-office", title: "Welcome emails people read",
    outcome: "New members get three short emails, and half of them open the second one.",
    answer: "One long email becomes three short ones, each with a single action.",
    stages: [{ name: "Emails", state: "live", pr: 19 }],
    tasks: [
      t("01", "Write the three emails", 1, "none", "merged to main", { pr: 14 }),
      t("02", "Send by member time zone", 1, "none", "merged to main", { pr: 16 }),
      t("03", "Stop when the member has acted", 1, "02", "merged to main", { pr: 17 }),
      t("04", "Dark mode for the templates", 1, "01", "merged to main", { pr: 18 }),
      t("05", "Open rate on the dashboard", 1, "01, 03", "merged to main", { pr: 19, proof: "Live since Monday" }),
      t("06", "Remove the long email", 1, "05", "merged to main", { pr: 21 }),
    ],
    gates: [{ name: "Plan approval", state: "approved, version 5ea90b3c1d72" }, { name: "Send to new members", state: "done, live since Monday" }],
    log: ["Live for all new members.", "06: merged to main.", "05: merged to main."],
  },
  {
    slug: "badge-printing", repo: "front-desk", title: "Print a badge in five seconds",
    outcome: "A guest scans a code and holds a printed badge five seconds later.",
    answer: "The browser print dialog costs 12 seconds. A small local print service removes it.",
    stages: [{ name: "Print service", state: "not started" }, { name: "Desk page", state: "not started" }],
    tasks: [
      t("01", "Talk to the printer over the network", 1, "none", "not started"),
      t("02", "Draw the badge as an image", 1, "none", "not started"),
      t("03", "Queue when a printer is busy", 1, "01", "not started"),
      t("04", "Desk page with scan box", 2, "none", "not started"),
      t("05", "Reprint with a reason", 2, "03, 04", "not started"),
      t("06", "Show paper and ribbon levels", 2, "01", "not started"),
      t("07", "Test with 300 badges in a row", 2, "02, 05", "not started"),
    ],
    gates: [{ name: "Plan approval", state: "waiting on you, version e3b0c44298fc" }],
    log: ["Plan ready for approval.", "Graph draft 2: the desk page no longer waits for the queue."],
  },
  {
    slug: "quick-refunds", partOf: "checkout-rewrite", repo: "till-room", title: "Refunds in one day",
    outcome: "A guest who returns something has the money back the next day.",
    answer: "Refunds are typed by hand once a week. The bank's new service sends them at once.",
    stages: [{ name: "Send refunds", state: "building" }, { name: "Keep watch", state: "not started" }],
    tasks: [
      t("01", "List refunds that are late", 1, "none", "done", { proof: "38 late refunds found" }),
      t("02", "Send refunds through the bank", 1, "01", "blocked: the bank has not opened the test account", { notes: "The bank promised it for Thursday." }),
      t("03", "Tell the guest when the money is on its way", 2, "02", "not started"),
      t("04", "Weekly list of late refunds", 2, "02", "not started"),
    ],
    gates: [{ name: "Plan approval", state: "approved, version 3fd8a1b2c960" }],
    log: ["02: blocked, the bank has not opened the test account.", "01: done, 38 late refunds found."],
  },
];

export const PRS: DemoPr[] = [
  { repo: "harbor-shop", number: 212, title: "Cart totals from one endpoint", state: "merged", checks: "success", review: "APPROVED" },
  { repo: "harbor-shop", number: 214, title: "Address form with lookup", state: "merged", checks: "success", review: "APPROVED" },
  { repo: "harbor-shop", number: 219, title: "Payment element on the checkout page", state: "draft", checks: "pending", review: "" },
  { repo: "harbor-shop", number: 220, title: "Save the draft order as you type", state: "open", checks: "pending", review: "" },
  { repo: "handbook", number: 85, title: "Add 200 real queries as a test set", state: "merged", checks: "success", review: "APPROVED" },
  { repo: "handbook", number: 88, title: "Build the trigram index", state: "draft", checks: "failure", review: "" },
  { repo: "platform-charts", number: 338, title: "Replace removed APIs", state: "merged", checks: "success", review: "APPROVED" },
  { repo: "platform-charts", number: 341, title: "Upgrade the ingress add-on", state: "open", checks: "success", review: "APPROVED" },
  { repo: "lens-pipeline", number: 52, title: "Measure what each image size costs", state: "merged", checks: "success", review: "APPROVED" },
  { repo: "lens-pipeline", number: 57, title: "Resize images at the edge", state: "open", checks: "success", review: "CHANGES_REQUESTED" },
  { repo: "lens-pipeline", number: 58, title: "Serve AVIF where it is supported", state: "open", checks: "pending", review: "" },
  { repo: "lens-pipeline", number: 60, title: "Expire copies after 90 days", state: "open", checks: "pending", review: "APPROVED" },
  { repo: "lens-pipeline", number: 61, title: "Remove the old resize job", state: "open", checks: "pending", review: "" },
  ...[14, 16, 17, 18, 19, 21].map((number, i): DemoPr => ({ repo: "post-office", number, title: PLANS[4].tasks[i].title, state: "merged", checks: "success", review: "APPROVED" })),
];

// The invented logins, each with the repositories that run on it.
export const ACCOUNTS = [
  { name: "default", email: "demo@example.com", repos: ["handbook", "front-desk", "city-library"] },
  { name: "work", email: "demo@work.example", repos: ["harbor-shop", "platform-charts", "till-room"] },
  { name: "personal", email: "demo@personal.example", repos: ["lens-pipeline", "notes-site"] },
];

export type DemoAgent = {
  id: string;
  parent?: string;
  name: string;
  type?: string;
  repo: string;
  plan?: string;
  nn?: string;
  prompt: string;
  end?: "done" | "asks" | "idle" | "stuck" | "silent" | "limit";
  tmux?: string;
  shots?: number;
  broken?: boolean; // its transcript cannot be read
};

export const AGENTS: DemoAgent[] = [
  { id: "lead-checkout", name: "Run the checkout plan", repo: "harbor-shop", plan: "checkout-rewrite", prompt: "Run the plan in", tmux: "harbor:0.0" },
  { id: "pay01", parent: "lead-checkout", name: "Payment element", repo: "harbor-shop", plan: "checkout-rewrite", nn: "03", prompt: "Build", shots: 2 },
  { id: "draft02", parent: "lead-checkout", name: "Review the draft order", type: "code-reviewer", repo: "harbor-shop", plan: "checkout-rewrite", nn: "04", prompt: "Review", shots: 1 },
  { id: "totals01", parent: "lead-checkout", name: "Cart totals endpoint", repo: "harbor-shop", plan: "checkout-rewrite", nn: "01", prompt: "Build", end: "done" },
  { id: "address01", parent: "lead-checkout", name: "Address form", repo: "harbor-shop", plan: "checkout-rewrite", nn: "02", prompt: "Build", end: "done", shots: 1 },
  { id: "lead-search", name: "Run the search plan", repo: "handbook", plan: "forgiving-search", prompt: "Run the plan in", tmux: "handbook:0.0" },
  { id: "index01", parent: "lead-search", name: "Trigram index", repo: "handbook", plan: "forgiving-search", nn: "02", prompt: "Build" },
  { id: "rank01", parent: "lead-search", name: "Rank by page type", repo: "handbook", plan: "forgiving-search", nn: "03", prompt: "Build", shots: 1 },
  { id: "collect01", parent: "lead-search", name: "Collect real queries", type: "Explore", repo: "handbook", plan: "forgiving-search", nn: "01", prompt: "Build", end: "done" },
  { id: "broken01", parent: "lead-search", name: "Compare two search libraries", type: "Explore", repo: "handbook", plan: "forgiving-search", prompt: "Compare", broken: true },
  { id: "cluster-lead", name: "Upgrade the clusters", repo: "platform-charts", plan: "cluster-upgrade", prompt: "Run the plan in", end: "asks", tmux: "platform:1.0" },
  { id: "avif-session", name: "Fix the review notes on resize", repo: "lens-pipeline", plan: "image-costs", nn: "02", prompt: "Fix the review notes for", shots: 2, tmux: "lens:0.1" },
  { id: "expire-session", name: "Expire old copies", repo: "lens-pipeline", plan: "image-costs", nn: "04", prompt: "Finish", end: "silent" },
  { id: "alert-session", name: "Check the bill alert", repo: "lens-pipeline", plan: "image-costs", nn: "05", prompt: "Finish", end: "limit" },
  { id: "badge-plan", name: "Plan badge printing", repo: "front-desk", plan: "badge-printing", prompt: "Write the plan in", end: "idle", tmux: "desk:0.0" },
  { id: "refund-session", name: "Build the bank refunds", repo: "till-room", plan: "quick-refunds", nn: "02", prompt: "Build", end: "stuck", tmux: "till:0.0" },
  { id: "notes-session", name: "Tidy the reading list page", repo: "notes-site", prompt: "Tidy the reading list page and fix the dates", end: "asks", tmux: "notes:0.0", shots: 1 },
];
