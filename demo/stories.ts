// What the invented agents say, and what must be true when each invented task is done.
type Picture = { file: string; says: string };
type Tale = { says: string[]; pictures?: Picture[]; result?: string };

export const AIMS: Record<string, string> = {
  "Cart totals from one endpoint": "The page, the email and the invoice always show the same total.",
  "Address form with lookup": "A guest types a postcode and picks the address from a list.",
  "Payment element on the page": "A guest pays by card without leaving the page.",
  "Save the draft order as you type": "A guest who closes the tab finds the order again.",
  "Collect 200 real queries as a test set": "Every change to search is checked against 200 real questions.",
  "Build the trigram index": "A search with one wrong letter still finds the page.",
  "Rank by page type": "Guides come before old release notes.",
  "Highlight the matched words": "The reader sees at once why a page was found.",
  "Suggest a corrected word": "A misspelled word offers the right one above the results.",
  "Keyboard use from the first key": "A reader searches and opens a page without the mouse.",
  "Measure the first-three rate weekly": "A weekly number shows how often the right page is in the top three.",
  "List every removed API in use": "Nothing in the clusters asks for a part that the new version removed.",
  "Upgrade the ingress add-on": "Visitors reach every site while the add-on changes.",
  "Upgrade the metrics add-on": "The graphs show no gap during the change.",
  "Upgrade the test cluster": "The test cluster runs the new version for a full day.",
  "Replay a day of traffic": "A copied day of visits gives no new errors.",
  "Write the step-back guide": "Anyone on call can go back to the old version in 15 minutes.",
  "Upgrade production": "Production runs the new version and no visit is lost.",
  "Measure what each size costs": "One table shows what each picture size costs per month.",
  "Resize at the edge": "A phone downloads a phone-sized picture, never the original.",
  "Serve AVIF where it is supported": "New browsers get files that are a third smaller and look the same.",
  "Expire copies after 90 days": "Copies that nobody opened for 90 days are deleted.",
  "Alert when the bill rises": "A message arrives the day after the cost jumps.",
  "Remove the old resize job": "The nightly job is gone and no page misses it.",
  "Write the three emails": "Each email asks for one thing and reads in 20 seconds.",
  "Send by member time zone": "Every member gets the email at nine in the morning.",
  "Stop when the member has acted": "Nobody is asked to do what they have already done.",
  "Dark mode for the templates": "The emails read well in a dark mail app.",
  "Open rate on the dashboard": "The team sees each morning how many emails were opened.",
  "Remove the long email": "No new member gets the old long email.",
  "Talk to the printer over the network": "The desk computer prints without a print window.",
  "Draw the badge as an image": "Long names fit on the badge and stay readable.",
  "Queue when a printer is busy": "Two guests at the same time both get a badge.",
  "Desk page with scan box": "The desk scans a code and sees the guest in one second.",
  "Reprint with a reason": "A lost badge is printed again, and the reason is kept.",
  "Show paper and ribbon levels": "The desk knows an hour ahead that the paper runs out.",
  "Test with 300 badges in a row": "300 badges come out with no jam and no mix-up.",
  "List refunds that are late": "One list shows every guest who waits for money.",
  "Send refunds through the bank": "A refund reaches the bank within a minute, and never twice.",
  "Tell the guest when the money is on its way": "A guest gets one message with the day the money arrives.",
  "Weekly list of late refunds": "The team sees each Monday which refunds are late, and why.",
  "Set up the app shell": "The app opens in under two seconds on an old phone.",
  "Choose the data model": "Books, loans and branches live in one shape that works offline.",
  "Sign in with a link": "A member signs in with one tap from an email.",
  "Store the member card on the phone": "The card opens at the desk with no signal.",
  "Shared buttons and fields": "Every screen uses the same buttons and fields.",
  "Offline cache for the catalog": "Yesterday's catalog stays readable with no signal.",
  "Error messages people understand": "Every error says what happened and what to do next.",
  "Load test data for 400 books": "Every screen can be tried with a full shelf of books.",
  "Crash reports": "A crash reaches the team within a minute.",
  "First build on real phones": "The app runs on six real phones, old and new.",
  "Catalog endpoint": "The app gets a page of books in one short request.",
  "Subject and age tabs": "A member switches the subject or the age group with one thumb.",
  "Book page": "A book page shows the author, the branches and a way to save it.",
  "Save a book to my list": "A saved book is still there after a restart.",
  "Show books that are out": "A member sees at once that a book is out, and when it comes back.",
  "Search books by title": "A half-remembered title finds the book.",
  "Reminders before a due date": "The phone reminds the member two days before a book is due.",
  "New arrivals banner": "A new book is on every open phone within a minute.",
  "Share my list as a link": "A friend opens the link and sees the same list.",
  "Catalog works with no signal": "The whole catalog works in flight mode.",
  "List all branches": "Every branch is in one list with its address.",
  "Show opening hours": "A member sees whether a branch is open now.",
  "Find the nearest branch": "One tap shows the way to the nearest open branch.",
  "Free seats per branch": "A member sees which branches are full before going there.",
  "Which branch has the book": "The book page names each branch with a copy on the shelf.",
  "Book a study room": "Two people agree on a room with two taps.",
  "Events per branch": "A parent finds the next reading hour for children.",
  "Step-free entrances": "A wheelchair user gets an entrance without steps.",
  "Branch pages on the phone": "The address and the opening hours show with no signal.",
  "Test in three branches": "Three branches use the app for a week and list what is missing.",
  "Borrow with the phone camera": "A member borrows a book with one scan, also when the network is down.",
  "Renew a book": "A member keeps a book for two more weeks with one tap.",
  "Reserve ahead": "A member reserves from home and finds the book at the desk.",
  "Pay a late fee": "A member pays a late fee on the phone and gets a receipt.",
  "Pause a reservation": "A member on holiday keeps the place in the line.",
  "Waiting time per book": "A member sees how many weeks a popular book takes.",
  "Book ready message": "The phone says when a reserved book is at the desk.",
  "Return box receipt": "A member knows that the book in the box was counted.",
  "Shelf screen for reservations": "The staff see which books to take off the shelf this morning.",
  "Daily loans report": "Each branch sees the loans of yesterday at eight in the morning.",
  "Staff sign in": "The staff sign in with the code on their pass.",
  "Shift list": "Everyone on the staff sees who works where this week.",
  "Swap a shift": "Two people swap a shift, and the branch still has enough staff.",
  "Report a damaged book with a photo": "A damaged book is reported in 20 seconds, with a photo.",
  "Send a repair to the right team": "Each repair reaches the team that can do it.",
  "Lost and found list": "A lost umbrella is found from any branch.",
  "Message all staff": "One message reaches the whole staff within a minute.",
  "Scan a shelf": "One walk along a shelf shows which books are missing.",
  "Supplier order list": "New books are ordered from one list, and never twice.",
  "Staff training mode": "New staff practise with invented members and books.",
  "Texts in four languages": "Every screen reads well in four languages.",
  "Screen reader check": "A blind member finds and borrows a book without help.",
  "Load test with 20,000 members": "The app stays fast with 20,000 members at the same time.",
  "Privacy page": "A member sees what is stored, and can delete it.",
  "Store listing and pictures": "Both app stores accept the listing.",
  "Beta with 200 members": "200 members use the app for two weeks.",
  "Fix the beta findings": "No serious finding of the beta is open.",
  "Support answers": "The 20 most common questions have an answer in the app.",
  "Release to the stores": "Every member can get the app from the store.",
  "Watch the first week": "A problem in the first week is seen before a member reports it.",
};

export const aimOf = (title: string) => AIMS[title] ?? `A member can use "${title.toLowerCase()}" with no help from the staff.`;

const TALES: Record<string, Tale> = {
  "lead-checkout": { says: ["Two parts of the page can be built side by side, so I start both.", "The totals and the address form are on main.", "The review of the draft order found one real gap, so I send it back."] },
  pay01: {
    says: [
      "The card form loads only when the guest reaches it, which saves half a second.", "I found why the pay button jumped: the error text pushed it down.",
      "A declined card now keeps everything the guest typed.", "The bank's extra check opens in the page and no longer in a new tab.", "The last open point is Apple Pay on older phones.",
    ],
    pictures: [
      { file: "payment-form-with-order-summary.png", says: "The card form and the order summary now fit on one screen." },
      { file: "declined-card-message.png", says: "The message for a declined card says what to do next." },
    ],
  },
  draft02: {
    says: ["I read the change from the guest's side first: close the tab, come back, pay.", "I found a gap: a second tab overwrites the newer order.", "The rest of the saving works, also on a slow line.", "The builder needs one more check before this can merge."],
    pictures: [{ file: "order-restored-after-closing-the-tab.png", says: "The order is back after the tab was closed." }],
  },
  totals01: { says: ["Three places worked out the total, and each rounded in its own way."], result: "The page, the email and the invoice now show the same total. All 24 tests pass, and the old sums are gone." },
  address01: {
    says: ["The lookup answers in a fifth of a second, so no waiting sign is needed."], result: "A guest picks the address from a list after typing the postcode. Typing by hand still works when the lookup is down.",
    pictures: [{ file: "address-list-after-postcode.png", says: "Four addresses show up after the postcode." }],
  },
  "lead-search": { says: ["The index and the ranking do not touch each other, so they run side by side.", "The test set is ready: 200 real questions, checked by hand.", "The shortcut that opens search needs a decision before the keyboard work can start."] },
  index01: { says: ["The first index is ten times too large, so I drop words of two letters.", "Searches with one wrong letter now find the page in 171 of 200 cases.", "I found the cause of the slow start: the index was read twice.", "Next I check names with accents, such as café.", "One check still fails in the pull request, for words in capitals."] },
  rank01: {
    says: ["Old release notes filled the first page for most questions.", "Guides now come first, and the right page is in the top three for 82 percent.", "Questions about prices still give the wrong page first.", "I try a small bonus for pages that people open often."],
    pictures: [{ file: "search-results-with-guides-first.png", says: "A search with a typo now finds the right guide." }],
  },
  collect01: { says: ["Half of the logged searches were from our own tests, so I left them out."], result: "The test set holds 200 real questions with the page that answers each one. I checked every row by hand." },
  "cluster-lead": { says: ["The scan finds no removed parts in use any more.", "The way back to the old version took 11 minutes in a dry run.", "The changes ran on stage for 24 hours with no new error."] },
  "avif-session": {
    says: ["The reviewer is right: a very wide picture was still sent in full.", "Phones now get a picture of 60 kilobytes in place of 900.", "I found two pages that ask for a size we do not make, and fixed both.", "The last review note is about the text for a missing picture."],
    pictures: [{ file: "photo-page-before-resize.png", says: "The photo page before the change, with the full picture." }, { file: "photo-page-after-resize.png", says: "The same page after the change looks no different and loads eight times faster." }],
  },
  "expire-session": { says: ["The rule skips copies that somebody opened in the last 90 days.", "A trial run would delete 412,000 copies and keep 96,000."] },
  "alert-session": { says: ["The alert compares each day with the same day last week.", "A test cost jump sent the message after nine minutes."] },
  "badge-plan": { says: ["The print window alone takes 12 of the 17 seconds.", "A small service on the desk computer can print with no window.", "The plan has seven tasks, and three of them can start at once."] },
  "refund-session": {
    says: ["The 38 late refunds are in one list, oldest first.", "One refund goes out in two seconds with a stand-in for the bank.", "I found that a refund could go out twice after a lost reply, and closed that."],
    result: "The bank has not opened the test account, so real refunds cannot be tried yet. All other parts work.",
  },
  "notes-session": {
    says: ["The list repeats four books, so I merged them.", "Dates now read the same way on every row."],
    pictures: [{ file: "reading-list-sorted-by-year.png", says: "The reading list is sorted by year, with the newest on top." }],
  },
  "lead-library": { says: ["The data model and the sign in are on main, so the catalog and the branches can move on.", "Two suppliers sent an offer for the shelf scanners.", "The catalog works with no signal on both test phones."] },
};

// By the title of a task.
const TASK_TALES: Record<string, Tale> = {
  "Share my list as a link": {
    says: ["The link holds the whole list, so a friend needs no account.", "I found that long lists made a link too long for some chat apps, so it is now eight letters.", "A shared list opens with no signal once it was opened before.", "Old links keep working when the list changes."],
    pictures: [{ file: "shared-list-of-a-friend.png", says: "A friend sees the list with three saved books and a button to copy it." }],
  },
  "Find the nearest branch": {
    says: ["The phone finds the nearest branch in under a second.", "Two branches share one address, so I show the name of the building too.", "The app no longer drains the battery, because it asks for the place only while the page is open.", "Next is the message for members who do not share their place."],
    pictures: [{ file: "nearest-branch.png", says: "The nearest open branch is on top, with the walk to it." }],
  },
  "Reserve ahead": {
    says: ["A member can pick a book, a branch and a day.", "Branches asked for a limit per day, so I added one.", "I found a way to reserve twice with a slow line, and closed it.", "The reservation now stays on the screen until the member has the book."],
    pictures: [{ file: "book-ready-at-the-desk.png", says: "The screen shows the branch, the day and a code to pick up the book." }],
  },
  "Crash reports": {
    says: ["A test crash reached the team after 20 seconds.", "Reports hold the phone and the screen, and never the name of a member.", "I found that a crash with no signal was lost, so it now waits on the phone.", "Ten equal crashes now make one report."],
    pictures: [{ file: "crash-list-for-the-team.png", says: "The list shows which crash hits the most phones." }],
  },
  "Staff sign in": {
    says: ["Staff sign in with the code on their pass.", "A lost pass can be blocked in one tap.", "The sign in works without signal for a full day.", "I test it on a small phone, because the buttons were too close."],
    pictures: [{ file: "staff-sign-in-with-pass.png", says: "The staff page asks for one code and nothing else." }],
  },
  "Texts in four languages": {
    says: ["All 412 texts are in one list now.", "German texts are a third longer and broke two buttons, so the buttons grow.", "The four languages switch without a restart.", "A native speaker still has to read the French texts."],
    pictures: [{ file: "catalog-in-german.png", says: "The catalog in German fits, with the longer words." }],
  },
  "Catalog works with no signal": {
    says: ["I put both test phones in flight mode and opened every page of the catalog.", "Covers of books that nobody opened yet stay grey, which is fine.", "I found that an old catalog did not say how old it is, so I ask for a date.", "Search also works with no signal, but only for titles."],
    pictures: [{ file: "catalog-with-no-signal.png", says: "The catalog opens in flight mode and says when it was last updated." }],
  },
  "Branch pages on the phone": {
    says: ["All 60 branch pages fit in 300 kilobytes, so the phone keeps every one.", "The opening hours stay right for two weeks with no signal.", "I found that holidays were missing from the stored hours, and added them.", "Next I test what happens when a branch moves to a new address."],
    pictures: [{ file: "branch-page-with-no-signal.png", says: "The branch page shows its address and hours with no signal." }],
  },
};

// For a task that has no story of its own. Each line names the task, so two agents do not say the same.
const ANY = (title: string): string[] => {
  const t = title.charAt(0).toLowerCase() + title.slice(1);
  const lines = [
    `I start with a test that shows what is missing in "${t}".`, `The first version of "${t}" works from start to end.`, `I found that an old part already does half of "${t}", so I use it.`,
    `With a slow line, "${t}" now shows that it is busy.`, `Next for "${t}": what happens when the request fails.`, `The words on the screen for "${t}" are shorter now.`,
    `Two older parts used their own copy of "${t}". Now there is one.`,
  ];
  const from = title.length % lines.length;
  return [...lines.slice(from), ...lines.slice(0, from)];
};
const PICTURED = (title: string): Picture => ({ file: `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.png`, says: "The first version runs with real data." });

export function taleOf(id: string, name: string, title: string | undefined): Required<Tale> {
  const about = title ?? name;
  const own = TALES[id] ?? TASK_TALES[title ?? ""];
  return { says: own?.says ?? ANY(about), pictures: own ? (own.pictures ?? []) : [PICTURED(about)], result: own?.result ?? (title ? `${title} is done. ${aimOf(title)}` : `${about} is done, and its checks pass.`) };
}
