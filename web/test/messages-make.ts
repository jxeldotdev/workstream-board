import type { Author, Brief, Event } from "../../server/messages/types.ts";

/* An invented world of messages, for the tests and for looking at the page */

export const YOU: Author = { kind: "person", name: "Sam" };
export const bot = (name: string, session: string | null = null): Author => ({ kind: "agent", name, session, machine: "desktop" });
const REFUNDS = bot("Refund builder", "80f18bfa-0000-4000-8000-000000000000"), CLUSTERS = bot("Cluster updater", "307d37ea-0000-4000-8000-000000000000"), RESIZE = bot("Resize fixer", "7f75dbdc-0000-4000-8000-000000000000");
const LIBRARY = bot("Library lead", "a2be155d-0000-4000-8000-000000000000"), SEARCH = bot("Search lead", "cf28369e-0000-4000-8000-000000000000"), CHECKOUT = bot("Checkout lead", "652b819e-0000-4000-8000-000000000000");

export const brief = (more: Partial<Brief> = {}): Brief => ({
  situation: "Harbor Shop moves its checkout to one page.", question: "Blue or green?", impact: "Every guest sees the button.",
  options: [{ key: "a", label: "Blue", what: "The button turns blue.", result: "It fits the logo.", risk: "None." }, { key: "b", label: "Green", what: "The button turns green.", result: "It stands out.", risk: "It clashes." }],
  recommend: { key: "a", why: "It fits the logo." }, undo: "Change one line back.", waits: null, meanwhile: "I build it in blue.", links: [], ...more,
});

const refunds = brief({
  question: "May I send the 214 late refunds to the bank tonight?",
  situation: "Harbor Shop sells kitchen and garden goods online. A guest who returns something should have the money back the next day, but refunds have been typed in by hand and many are late.\n\nThis work sends them to the bank as one file each night. The file is ready and the bank accepted a test file with 3 refunds of 1 cent on Monday. **214 guests wait for $11,480 in total**, and the oldest one has waited 19 days.",
  impact: "214 guests get their money back. $11,480 leaves the shop account at once, and the account holds $86,200. Until you decide, the 214 refunds stay late, and about 12 more join them each day.",
  options: [
    { key: "a", label: "Send the 20 oldest first", what: "I send the 20 oldest refunds, $1,160, at 22:00. The other 194 follow tomorrow if all 20 arrive.", result: "The guests who waited longest are paid tomorrow. A fault costs at most $1,160.", risk: "Low. The other 194 guests wait one more day." },
    { key: "b", label: "Send all 214 tonight", what: "I send one file with all 214 refunds, $11,480, at 22:00.", result: "Every late refund is paid by tomorrow noon.", risk: "Medium. If amounts are wrong, we must ask 214 guests to send money back." },
    { key: "c", label: "Send nothing yet", what: "I stop here, and somebody checks the list by hand first.", result: "No money moves. The list can be checked in about 3 hours.", risk: "Low for money. Guests keep writing: 31 asked for their refund this week." },
  ],
  recommend: { key: "a", why: "The bank has only seen 1 cent refunds so far. Twenty real ones prove the amounts, and a mistake stays small." },
  undo: "Cannot be undone. The bank pays within a minute, and only the guest can send the money back.",
  waits: "It moves real money out of the shop account, and nobody can call it back.",
  meanwhile: "I write the message that tells guests about their refund, and I test it with invented orders. Nothing goes to the bank.",
  links: [{ text: "The list of 214 refunds", url: "https://example.org/refunds/late" }, { text: "Pull request 212, the nightly file for the bank", url: "https://example.org/pull/212" }],
});
const clusters = brief({
  question: "Which hour is best to move the live cluster to version 1.34?",
  situation: "All apps of the shop run on three groups of servers, called clusters: test, stage and live. They must move to version 1.34 before the old version loses support on 28 February.\n\nTest and stage moved last week without a problem. A day of real traffic was played again on stage, and no request was lost. Only the live cluster is left.",
  impact: "Guests can still buy during the move, but pages can be up to 0.3 seconds slower for about 40 minutes. The plan stands still until there is a time.",
  options: [
    { key: "a", label: "Tuesday at 05:00", what: "I move the servers one by one from 05:00, and stop by itself if more than 1 in 1,000 requests fails.", result: "Done before 06:00, when about 30 guests are in the shop.", risk: "Low. Nobody is at the desk before 07:00, so a stop would wait two hours." },
    { key: "b", label: "Tuesday at 14:00", what: "The same steps, with the whole team at work.", result: "Done before 15:00.", risk: "Medium. About 900 guests are in the shop at that hour." },
  ],
  recommend: { key: "a", why: "At 05:00 a fault reaches 30 guests, and at 14:00 it reaches 900. The move stops and goes back without a person." },
  undo: "The old servers stay for 7 days. Going back takes about 10 minutes and loses no data.",
  waits: "It changes the live servers that guests use, so a person must choose the time.",
  meanwhile: "I write the guide for going back, and I check that every alert still works on 1.34.",
});
const copies = brief({
  question: "How long should unused copies of a picture stay?",
  situation: "Every product picture is kept in 6 to 9 sizes. Copies that nobody opens still cost money each month, and this work halves that bill. The job that deletes old copies is written and runs on test. It needs a number of days.",
  impact: "The bill for pictures is $1,240 a month. The choice moves it by about $90 a month. Nothing is held up.",
  options: [
    { key: "a", label: "90 days", what: "A copy that nobody opened for 90 days is deleted. The original always stays.", result: "Saves $410 a month.", risk: "Very low. A deleted copy is made again in 0.2 seconds when somebody opens it." },
    { key: "b", label: "30 days", what: "The same job, after 30 days.", result: "Saves $500 a month.", risk: "Low. Season pictures would be made again each month, which makes 1 in 200 pages slower." },
  ],
  recommend: { key: "a", why: "It gives 82% of the saving, and season pictures survive until they are needed again." },
  undo: "Change one number and the job uses it the next night. The originals are never touched.",
  meanwhile: "I use 90 days and test the job with that. If you choose 30 days, I change the number and run the test again, which takes 10 minutes.",
  links: [{ text: "Pull request 187, delete old copies", url: "https://example.org/pull/187" }],
});
const shortcut = brief({
  question: "Which key should open the search on the help pages?",
  situation: "The help pages get a new search that forgives typing mistakes. People who use the keyboard should be able to open it without the mouse. Two keys are common for this, and the old help pages had none.",
  impact: "About 1 in 5 readers of the help pages uses the keyboard to move around. Nothing is held up.",
  options: [
    { key: "a", label: "The slash key", what: "Pressing / opens the search, except inside a text box.", result: "One key, the same as on many documentation sites.", risk: "Low. On some keyboards / needs Shift." },
    { key: "b", label: "Ctrl and K", what: "Pressing Ctrl and K opens the search everywhere.", result: "It also works inside a text box.", risk: "Low. Some browsers use it for their own address bar." },
  ],
  recommend: { key: "a", why: "It takes one key, and it never takes a shortcut away from the browser." },
  undo: "Change one line. Nobody has learned the key yet.",
  meanwhile: "I build it with the slash key. The other choice is one changed line.",
});
const phones = brief({
  question: "Should the app still work on phones from before 2019?",
  situation: "The library app replaces the plastic member card in 60 branches. Phones from before 2019 cannot keep the catalog without a connection, so they need extra code.",
  impact: "3% of members have such a phone, about 2,100 people. The extra code takes about 4 days.",
  options: [
    { key: "a", label: "Yes, without the offline catalog", what: "Old phones get everything but the catalog without a connection.", result: "All members can use the app.", risk: "Low. Some members will ask why the catalog is missing underground." },
    { key: "b", label: "No, newer phones only", what: "The app says that the phone is too old.", result: "4 days saved.", risk: "Medium. 2,100 members keep the plastic card, so desks need both ways." },
  ],
  recommend: { key: "a", why: "The card is the reason for the app, and it works on every phone." },
  undo: "Support can end later with one setting.", meanwhile: "I build the version for all phones.",
});

// Minutes before `now` for each event. An event is named after its place, such as "e07".
export function world(now: number): Event[] {
  let n = 0;
  const put = (minutes: number, thread: string | null, by: Author, rest: object): Event => {
    const id = `e${String(++n).padStart(2, "0")}`;
    return { id, thread: thread ?? id, at: new Date(now - minutes * 60_000).toISOString(), by, ...rest } as Event;
  };
  const DAY = 1440, out: Event[] = [], add = (...e: Parameters<typeof put>) => { const x = put(...e); out.push(x); return x.id; };
  const open = (minutes: number, by: Author, title: string, plan: string | null, ticket: string | null) => add(minutes, null, by, { type: "thread", title, plan, ticket });
  const say = (minutes: number, t: string, by: Author, text: string) => add(minutes, t, by, { type: "message", text });
  const ask = (minutes: number, t: string, by: Author, title: string, b: Brief) => add(minutes, t, by, { type: "decision", title, brief: b });
  const read = (minutes: number, t: string, upTo: string) => add(minutes, t, YOU, { type: "read", upTo });

  const pay = open(3 * DAY, CHECKOUT, "Card form on the one page", "checkout-rewrite", "03");
  say(3 * DAY - 1, pay, CHECKOUT, "The card form now stands on the same page as the address. A declined card says what to do next, in place of an error number.");
  read(2 * DAY, pay, say(2 * DAY, pay, YOU, "Nice. Please keep the address when the card is declined."));

  const lib = open(2 * DAY + 60, LIBRARY, "Library app: old phones and the first branches", "library-app", "06");
  say(2 * DAY + 59, lib, LIBRARY, "The app opens on every phone that I tried, from 2017 on. The offline catalog does not work on phones from before 2019.");
  const old = ask(2 * DAY + 50, lib, LIBRARY, "Old phones in the library app", phones);
  add(DAY + 300, lib, YOU, { type: "answer", decision: old, key: "a", text: "Yes, but tell people in the app why the catalog is missing.", via: "tailnet" });
  say(DAY + 290, lib, LIBRARY, "Thank you. The old phones now show this in place of the catalog:\n\n> Your phone cannot keep the catalog. Everything else works.\n\nWhat works on which phone:\n\n| Phone | Card | Borrow | Offline catalog |\n|---|---|---|---|\n| 2019 and newer | yes | yes | yes |\n| 2017 to 2018 | yes | yes | no |");
  const gone = ask(DAY + 200, lib, LIBRARY, "Name of the first branch", brief({ question: "Which branch should try the app first?" }));
  add(DAY + 100, lib, LIBRARY, { type: "withdrawn", decision: gone, why: "The branch in the harbor asked to be the first one, so there is nothing left to choose." });
  read(DAY, lib, gone);
  say(42, lib, LIBRARY, "The harbor branch used the app for one day. 118 people borrowed 203 books with it, and 4 went to the desk for help. All 4 had forgotten their password.");
  say(41, lib, LIBRARY, "Next I do two things:\n\n1. Sign in with a link in an email, so nobody needs a password.\n2. Open the app for the 5 branches in the north on Thursday.\n\nThe test that proves the link works is `npm test -- sign-in`.");

  const pics = open(300, RESIZE, "Delete picture copies that nobody opens", "image-costs", "04");
  say(299, pics, RESIZE, "The job that deletes old copies runs on test. It found 41,000 copies that nobody opened this year.");
  read(270, pics, ask(280, pics, RESIZE, "How long unused picture copies stay", copies));

  const find = open(200, SEARCH, "Keyboard use of the new search", "forgiving-search", "06");
  ask(199, find, SEARCH, "The key that opens the search", shortcut);

  const bank = open(420, REFUNDS, "Late refunds through the bank", "quick-refunds", "02");
  const first = say(419, bank, REFUNDS, "The bank accepted the test file. All 3 refunds of 1 cent arrived within a minute.");
  read(410, bank, first);
  say(409, bank, YOU, "Good. Is the list of late ones complete?");
  say(400, bank, REFUNDS, "Yes, 214 refunds. I compared it with the returns desk: every return since 1 December that has no payment is on it, and nothing else.");
  ask(396, bank, REFUNDS, "Send the late refunds to the bank", refunds);

  const move = open(170, CLUSTERS, "Move the live cluster to 1.34", "cluster-upgrade", "07");
  say(169, move, CLUSTERS, "Stage has run 1.34 for a day with real traffic. No request was lost, and every alert still works.");
  ask(168, move, CLUSTERS, "The hour to move the live cluster", clusters);
  return out;
}

const long = (words: string, size: number) => words.repeat(Math.ceil(size / words.length)).slice(0, size - 1).trimEnd() + ".";
// Every text of the brief at the longest that `msg ask` takes, with six options.
export const longest = (): Brief => brief({
  question: `${long("Should the nightly export for the warehouse in Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogoch use the new address ", 298).slice(0, -1)}?`,
  situation: long("The export sends every order of the day to three warehouses, and one of them, run by northwind-industries-holdings.example.com, changes its address. See https://warehouse.northwind-industries-holdings.example.com/api/v2/exports/nightly/orders?format=csv&since=2026-12-01T00:00:00Z for the format. ", 2000),
  impact: long("About 1,284 orders a night go through it, worth $2,310,450.75 a month. ", 1000),
  options: ["a", "b", "c", "d", "e", "f"].map((key, i) => ({ key, label: long(["Übergangsweise beide Adressen gleichzeitig verwenden ", "No ", "新しい住所だけを使用する "][i % 3]!, i % 3 === 1 ? 4 : 60), what: long("Both addresses get the same file for 14 days, and a check compares the counts each morning. ", i ? 200 : 600), result: long("Nobody loses an order. ", i ? 60 : 600), risk: long("The warehouse could pack an order twice. ", i ? 120 : 600) })),
  recommend: { key: "c", why: long("Two addresses for 14 days show each mistake before it costs an order. ", 800) },
  undo: long("Set `EXPORT_ADDRESS=https://old-warehouse.example.com/a/very/long/path/that/does/not/break/anywhere/at/all` again. ", 600), waits: long("The warehouse switches the old address off at midnight. ", 600), meanwhile: long("I send the file to both. ", 800),
  links: [{ text: long("The format of the export, as the warehouse describes it ", 200), url: "https://example.org/a" }, { text: "Not a link", url: "javascript:alert(1)" }],
});
