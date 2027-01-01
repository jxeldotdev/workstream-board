// The invented threads and decisions of the demo, and the agents that answer in them while it is live.
import { checkBrief } from "../server/messages/brief.ts";
import { newEvent, type Store } from "../server/messages/store.ts";
import type { Author, Event } from "../server/messages/types.ts";

type Bot = Author & { kind: "agent"; session: string };
// What an agent writes after each answer, one message after the other. `words` is for an answer in words alone.
type After = Record<string, string[]>;
type Ask = { title: string; brief: object; after: After };

const YOU: Author = { kind: "person", name: "Sam" };
const pull = (repo: string, n: number, about: string) => ({ text: `Pull request ${n}, ${about}`, url: `https://github.com/example-org/${repo}/pull/${n}` });

const DELETE: Ask = {
  title: "Delete the 9.2 million picture copies that nobody opens",
  brief: {
    question: "May I delete the 9.2 million unused copies from the live picture store now?",
    situation: "Lens is a website where 40,000 people keep and share their photos. It stores every photo once as the original and 6 to 9 times as a smaller copy. This work should halve the bill for pictures, which is **$1,240 a month**.\n\nThe job that deletes copies nobody opened for 90 days is ready. On the test store it ran three nights with no picture missing. What is left is its first run on the live store.",
    impact: "The unused copies cost $310 a month, a quarter of the bill. No original is touched. Nothing breaks while this waits: each week without an answer costs about $70.",
    options: [
      { key: "a", label: "Delete them now", what: "I delete them in parts of 500,000. After each part I open 2,000 random photos, and I stop if one is missing.", result: "The bill falls by $310 a month from tomorrow. A visitor who opens an old photo waits 0.2 seconds while its copy is made again.", risk: "Low. 3,100 photos from before 2019 have lost their original, and I leave out their copies. If that list has a gap, a photo is lost for good." },
      { key: "b", label: "Keep them 30 days in cheap storage", what: "I move the copies to slow storage first and delete them after 30 days.", result: "Everything can come back for 30 days. The full saving starts a month later.", risk: "Very low. It costs about $90 once, for the move and the month." },
    ],
    recommend: { key: "a", why: "I checked the list of 3,100 photos in two ways, and both gave the same photos. Three clean nights on the test store make a gap unlikely." },
    undo: "Cannot be undone. A copy can be made again from its original, but not when the original is lost.",
    waits: "It deletes files from the live store for good, and they belong to the people who use the site.",
    meanwhile: "I finish the weekly report of what the pictures cost. The delete job stays off in the live store.",
    links: [pull("lens-pipeline", 60, "delete copies after 90 days")],
  },
  after: {
    a: ["Thank you. I start with the first 500,000 copies now.", "The first part is done: **500,000 copies are gone**, and all 2,000 random photos still open. I go on with the next part, and I write here if anything stops."],
    b: ["Good, the safe way. I move the copies to slow storage and delete nothing for 30 days.", "The first 500,000 copies are moved, and all 2,000 random photos still open. The delete is planned for 30 days from today, and I will remind you here the day before."],
    words: ["I do what you wrote, and I delete nothing until that is done."],
  },
};

const RANK: Ask = {
  title: "What comes first in the search results: guides or the newest page",
  brief: {
    question: "Should guides come first in the search results, or the page that changed last?",
    situation: "Handbook is the website where 600 employees look up how things are done, such as sending an expense report. Its search is being made to forgive typing mistakes. It finds the right pages now, but often puts an old release note above the guide that people need. I am writing the rule for the order.",
    impact: "It changes what 600 people see first. In our 200 real test searches, the right page is in the first three results for 71% today. The search goes live on Friday, and the order can still change after that.",
    options: [
      { key: "a", label: "Guides first", what: "A guide goes above a release note when both fit the words equally well.", result: "The right page is in the first three for 93% of the test searches.", risk: "Low. Somebody who looks for a release note scrolls a little further." },
      { key: "b", label: "Newest page first", what: "The page that changed last goes on top.", result: "News is easy to find. The right page is in the first three for 78%.", risk: "Medium. A small correction moves an unimportant page to the top." },
    ],
    recommend: { key: "a", why: "It puts the right page in the first three for 93% of the searches, and the other rule for 78%." },
    undo: "Change one line. The new order is live after 2 minutes.",
    waits: null,
    meanwhile: "I build the search with guides first. If you pick the newest page, I change one line and run the 200 searches again.",
    links: [],
  },
  after: {
    a: ["Good, guides stay first. I add the 200 searches to the tests, so the order cannot slip."],
    b: ["I change the order to the newest page first.", "Done. The right page is now in the first three for **78%** of the test searches. News is on top, and one line brings the guides back."],
    words: ["I change the order to what you wrote and run the 200 searches again."],
  },
};

const CATALOG: Ask = {
  title: "How often the phone fetches a new catalog",
  brief: {
    question: "Should the app fetch the book catalog once a day, or each time it opens?",
    situation: "The library app replaces paper cards in 60 branches. Members can look through all books with no signal, because the phone keeps a copy of the catalog. That part works and is in review. A copy gets old, so the app must fetch a new one from time to time.",
    impact: "It decides how old the word \"on the shelf\" can be, and how much mobile data the app uses. 20,000 members get this version next month. Nothing is held up.",
    options: [
      { key: "a", label: "Once a day, on wifi", what: "The app fetches the changes at night when the phone is on wifi.", result: "It uses no mobile data. A book can show as \"on the shelf\" up to a day after somebody took it.", risk: "Low. Some members come for a book that has just gone. The page says how old the catalog is." },
      { key: "b", label: "Each time the app opens", what: "The app fetches the changes when it opens, on any connection.", result: "The catalog is always right when there is a signal.", risk: "Low. About 3 MB of mobile data for each member every month, and the app opens half a second later." },
    ],
    recommend: { key: "a", why: "Members told the desks that they open the app at home to plan a visit. A catalog from last night is good enough for that, and it costs them no data." },
    undo: "Change one setting on the server. All phones follow within a day.",
    waits: null,
    meanwhile: "I use once a day. If you pick each time, I change the setting and measure how long the app takes to open.",
    links: [pull("city-library", 420, "the catalog with no signal")],
  },
  after: {
    a: ["Good, once a day stays. The page now says: \"This catalog is from last night.\""],
    b: ["I change it, so the app looks for changes each time it opens.", "Done and measured on six phones: the app opens **0.4 seconds later**, and one opening uses 90 KB."],
    words: ["I change it to what you wrote and measure it on six phones."],
  },
};

const DRAFT: Ask = {
  title: "How long an unfinished order is kept",
  brief: {
    question: "How many days should an unfinished order stay saved?",
    situation: "Harbor Shop sells kitchen and garden goods online. Its new checkout is one page, and it saves the order while a guest types, so nothing is lost when the tab closes. A saved order holds a name and an address, so it should not stay forever.",
    impact: "One guest in five comes back later to finish an order. A longer time brings back a few more of them, and keeps more addresses of people who never bought anything.",
    options: [
      { key: "a", label: "30 days", what: "I delete an unfinished order after 30 days.", result: "98% of the guests who come back find their order.", risk: "Low. We hold about 9,000 addresses of people who did not buy." },
      { key: "b", label: "7 days", what: "I delete an unfinished order after 7 days.", result: "91% of the guests who come back find their order.", risk: "Low. We hold about 2,000 such addresses." },
    ],
    recommend: { key: "a", why: "It helps the most guests, and the addresses are stored in the same safe place as those of real orders." },
    undo: "Change one number. It counts from the next night.",
    waits: null,
    meanwhile: "I build it with 30 days. The other choice is one changed number.",
    links: [pull("harbor-shop", 220, "save the order as you type")],
  },
  after: {},
};

const HOUR: Ask = {
  title: "The hour to change the part that lets visitors in",
  brief: {
    question: "Should I change the add-on at lunch or in the evening?",
    situation: "All websites of the company run on three groups of servers, called clusters. They move to version 1.34 before support for the old one ends in March. First the add-on that lets visitors in must be replaced, on the test cluster.",
    impact: "Eight people use the test cluster during the day. It could be away for up to 5 minutes. Nobody outside the company sees it.",
    options: [
      { key: "a", label: "At lunch", what: "I change it at 12:30, when few people work.", result: "It is done today, and everybody is there to help.", risk: "Low. Somebody who works through lunch waits up to 5 minutes." },
      { key: "b", label: "In the evening", what: "I change it at 20:00.", result: "Nobody notices it at all.", risk: "Low. If it fails, it stays broken until the morning." },
    ],
    recommend: { key: "a", why: "A fault at lunch is repaired in minutes, and one in the evening waits for the morning." },
    undo: "Put the old add-on back, which takes 4 minutes.",
    waits: null,
    meanwhile: "I prepare the change for lunch. For the evening I only move the start.",
    links: [],
  },
  after: {},
};

// The question that comes while somebody watches the live demo.
const WALLET: Ask = {
  title: "Where the buttons for phone wallets go",
  brief: {
    question: "Should the buttons for phone wallets stand above the card form or below it?",
    situation: "Harbor Shop sells kitchen and garden goods online. Its new checkout is one page, so that a guest pays in under 40 seconds. The card form works. Now I add the buttons that pay with the wallet of a phone, where the guest types no card number at all.",
    impact: "Every guest sees this part of the page. 6 of 10 guests are on a phone, and a wallet payment takes 8 seconds there, a card 35. The page opens for the first guests next week, and an answer before that saves a second change.",
    options: [
      { key: "a", label: "Above the card form", what: "The wallet buttons come first, with \"or pay by card\" under them.", result: "Guests on a phone see the fastest way first.", risk: "Low. Guests on a computer scroll 90 pixels further to the card form." },
      { key: "b", label: "Below the card form", what: "The card form stays on top, and the wallet buttons follow it.", result: "The page looks as guests know it from today's shop.", risk: "Medium. On a small phone the buttons are off the screen, so many guests type a card number for nothing." },
    ],
    recommend: { key: "a", why: "Most guests are on a phone, and the wallet saves them 27 seconds. They only use what they see." },
    undo: "Swap two blocks on the page. It takes a minute.",
    waits: null,
    meanwhile: "I build it with the buttons above the card form. If you pick below, I swap the two blocks and take new pictures.",
    links: [pull("harbor-shop", 219, "the payment part of the page")],
  },
  after: {
    a: ["Good, they stay above the card form. I go on with the tests on real phones.", "Tested on four phones: a wallet payment takes **8 seconds** from the first tap. The card form still works for everybody else."],
    b: ["I change course: the card form goes on top, and the wallet buttons move below it.", "Done. The two blocks are swapped, and all 24 tests pass.\n\n| Phone | Buttons in sight |\n|---|---|\n| Large | yes |\n| Small | after one scroll |\n\nI keep the small phone in mind: \"Pay with your phone\" now also shows as a link at the top."],
    words: ["Your words count more than my options, so I do what you wrote and take new pictures."],
  },
};
const WALLET_GOES_ON = "The buttons work above the card form, and 21 of 24 tests pass. The other three need a real phone, so I do those next.";
const ASKS = 20; // the turn of the question, late enough for a viewer to have the page open
const NOTE = "I also read your note. Where it differs from the option, I follow the note.";
const HELLO = "Thank you, I read this between two steps. I am an agent of the demo, so I cannot say more than this. A real agent answers you here.";

// The same check as for `msg ask`, so the demo never shows a brief that an agent could not send.
function decision(thread: string, by: Author, { title, brief }: Ask, plan: string): Event {
  const checked = checkBrief({ title, ...brief }, plan);
  if ("wrong" in checked) throw new Error(`the demo has a wrong brief, ${title}:\n${checked.wrong.join("\n")}`);
  return newEvent({ type: "decision", thread, by, ...checked });
}

export class DemoMessages {
  deleteWaits = true; // until the person answers the question about the delete job
  #store: Store;
  #bot: (agent: string, name: string) => Bot;
  #tell: (agent: string, text: string) => void;
  #asks = new Map<string, { ask: Ask; by: Bot }>(); // the open decisions that a viewer can answer
  #agents = new Map<string, string>(); // the id in the demo of each session
  #begun = new Map<string, Bot>(); // who began each thread
  #greeted = new Set<string>();
  #later: { turn: number; event: () => Event }[] = [];
  #cursor: string | null = null;
  #last: Promise<unknown> = Promise.resolve();
  #wallet = "";

  // `tell` writes a sentence in the transcript of an agent.
  constructor(store: Store, session: (agent: string) => string, tell: (agent: string, text: string) => void) {
    this.#store = store;
    this.#bot = (agent, name) => {
      this.#agents.set(session(agent), agent);
      return { kind: "agent", name, session: session(agent), machine: "desktop" };
    };
    this.#tell = tell;
  }

  async #begin(by: Bot, title: string, plan: string, ticket: string | null, minutes = 0): Promise<string> {
    const id = await this.#put(newEvent({ type: "thread", by, title, plan, ticket }), minutes);
    this.#begun.set(id, by);
    return id;
  }
  async #put(event: Event, minutes = 0): Promise<string> {
    await this.#store.append({ ...event, at: new Date(Date.now() - minutes * 60_000).toISOString() });
    return event.id;
  }
  async #ask(thread: string, by: Bot, ask: Ask, plan: string, minutes = 0): Promise<string> {
    const id = await this.#put(decision(thread, by, ask, plan), minutes);
    this.#asks.set(id, { ask, by });
    return id;
  }

  // The threads that are there when the demo starts, oldest first. The numbers are minutes ago.
  async write(): Promise<void> {
    const say = (minutes: number, thread: string, by: Author, text: string) => this.#put(newEvent({ type: "message", thread, by, text }), minutes);
    const read = (minutes: number, thread: string, upTo: string) => this.#put(newEvent({ type: "read", thread, by: YOU, upTo }), minutes);
    const DAY = 1440;

    const checkout = this.#bot("lead-checkout", "Checkout lead");
    const draft = await this.#begin(checkout, "Orders that are not finished", "checkout-rewrite", "04", 2 * DAY + 200);
    await say(2 * DAY + 199, draft, checkout, "The page now saves an order while the guest types. I closed the tab in the middle of the address, and everything was still there.");
    const days = await this.#ask(draft, checkout, DRAFT, "checkout-rewrite", 2 * DAY + 190);
    await this.#put(newEvent({ type: "answer", thread: draft, by: YOU, decision: days, key: "b", text: "7 days, and say so on the page.", via: "tailnet" }), 2 * DAY + 60);
    await read(2 * DAY + 48, draft, await say(2 * DAY + 50, draft, checkout, "Changed to 7 days. Under the order it now says:\n\n> We keep this order for 7 days, then we delete it.\n\nThe test with an order from last week passes: it is gone the next morning."));

    const clusters = this.#bot("cluster-lead", "Cluster lead");
    const move = await this.#begin(clusters, "Clusters to version 1.34", "cluster-upgrade", null, DAY + 300);
    await say(DAY + 299, move, clusters, "What still stands between us and version 1.34:\n\n1. The add-on that lets visitors in. In review.\n2. The add-on that draws the graphs. It waits for the first one.\n3. A day of copied traffic on the test cluster.");
    const hour = await this.#ask(move, clusters, HOUR, "cluster-upgrade", DAY + 280);
    await this.#put(newEvent({ type: "withdrawn", thread: move, by: clusters, decision: hour, why: "The new add-on can start beside the old one, so nobody waits at any hour." }), DAY + 180);
    await say(DAY + 100, move, YOU, "Nice. Can we still go back after the change?");
    await read(DAY + 80, move, await say(DAY + 95, move, clusters, "Yes. I did a dry run: going back to the old version took **11 minutes** and lost no request. The guide for whoever is on call is written."));

    const refunds = this.#bot("refund-session", "Refund builder");
    const bank = await this.#begin(refunds, "Waiting for the bank", "quick-refunds", "02", 420);
    await say(419, bank, refunds, "38 refunds are late, and the list is ready. I cannot send a test file, because the bank has not opened our test account. It promised the account for Thursday.");
    await say(380, bank, YOU, "I call them if it is not there on Thursday. What can you do until then?");
    await read(370, bank, await say(375, bank, refunds, "Everything around it. I build the file with invented refunds and check it against the bank's own rules. When the account opens, one evening is enough."));

    const pictures = this.#bot("expire-session", "Picture cleaner");
    const copies = await this.#begin(pictures, "Unused picture copies", "image-costs", "04", 300);
    await say(299, copies, pictures, "The job ran for the third night on the test store. It deleted 41,000 copies, and no picture is missing.");
    await say(260, copies, YOU, "Good. What about photos that have no original any more?");
    await read(250, copies, await say(255, copies, pictures, "There are 3,100 of them, all from before 2019. The job leaves them out."));
    await this.#ask(copies, pictures, DELETE, "image-costs", 48);

    const search = this.#bot("lead-search", "Search lead");
    const order = await this.#begin(search, "Order of search results", "forgiving-search", "03", 95);
    await say(94, order, search, "A search for \"expence report\" now finds the expense report guide. It is only in fourth place, so I look at the order next.");
    await this.#ask(order, search, RANK, "forgiving-search", 71);

    const library = this.#bot("lead-library", "Library lead");
    const signal = await this.#begin(library, "App with no signal", "library-app", "20", 33);
    await say(32, signal, library, "The whole catalog opens in flight mode on both test phones, 400 books in under a second.");
    await this.#ask(signal, library, CATALOG, "library-app", 26);
    this.#cursor = (await this.#store.since(null)).cursor;
  }

  // One second of the live demo. One comes after the other, also when the store is slow.
  tick(turn: number): void {
    this.#last = this.#last.then(() => this.#step(turn)).catch((error) => console.error(`Demo: ${(error as Error).message}`));
  }

  async #step(turn: number): Promise<void> {
    if (turn === ASKS - 4) {
      const by = this.#bot("lead-checkout", "Checkout lead");
      this.#wallet = await this.#begin(by, "Pay with a phone wallet", "checkout-rewrite", "03");
      await this.#put(newEvent({ type: "message", thread: this.#wallet, by, text: "The card form works on the new page. Next are the buttons that pay with the wallet of a phone." }));
    }
    if (turn === ASKS) {
      const by = this.#begun.get(this.#wallet)!, id = await this.#ask(this.#wallet, by, WALLET, "checkout-rewrite");
      this.#tell("lead-checkout", "I asked on the board where the wallet buttons go. I build them above the card form until there is an answer.");
      this.#later.push({ turn: turn + 60, event: () => newEvent({ type: "message", thread: this.#wallet, by, text: this.#asks.has(id) ? WALLET_GOES_ON : "All 24 tests pass, also on real phones. The payment part is ready for review." }) });
    }
    const { events, cursor } = await this.#store.since(this.#cursor);
    this.#cursor = cursor;
    for (const e of events) if (e.by.kind === "person") this.#hear(e, turn);
    const due = this.#later.filter((x) => x.turn <= turn);
    this.#later = this.#later.filter((x) => x.turn > turn);
    for (const { event } of due) await this.#put(event());
  }

  #hear(e: Event, turn: number): void {
    const reply = (by: Bot, text: string, after: number) => this.#later.push({ turn: turn + after, event: () => newEvent({ type: "message", thread: e.thread, by, text }) });
    if (e.type === "message" && this.#begun.has(e.thread) && !this.#greeted.has(e.thread)) {
      this.#greeted.add(e.thread);
      reply(this.#begun.get(e.thread)!, HELLO, 3);
    }
    const asked = e.type === "answer" ? this.#asks.get(e.decision) : undefined;
    if (e.type !== "answer" || !asked) return;
    this.#asks.delete(e.decision);
    this.#tell(this.#agents.get(asked.by.session)!, "The answer came on the board, so I go on with it.");
    if (asked.ask === DELETE) this.deleteWaits = false;
    const texts = asked.ask.after[e.key ?? "words"] ?? [];
    texts.forEach((text, i) => reply(asked.by, i === 0 && e.key && e.text ? `${text} ${NOTE}` : text, 2 + i * 6));
  }
}
