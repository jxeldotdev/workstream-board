// What agents and the person write to each other. The server, the page and the command all import this file.

export type Author =
  | { kind: "person"; name: string }
  | { kind: "agent"; name: string; session: string | null; machine: string };

// id: a ULID. Clocks differ between machines, so only the store tells which event came first.
// at: ISO, UTC, from the clock of the writer. thread: the id of the event that began the thread, also in that event itself.
type Base = { id: string; at: string; thread: string; by: Author };

export type Option = { key: string; label: string; what: string; result: string; risk: string }; // key: "a", "b"

export type Brief = {
  situation: string; // what the work is, why it is done and where it stands, for a reader with no memory of it
  question: string; // the one thing to decide
  impact: string; // who and what it changes, the cost, and what is held up now
  options: Option[]; // two or more. An approval is "a: approve" and "b: do not"
  recommend: { key: string; why: string };
  undo: string; // how to go back, or "Cannot be undone"
  waits: string | null; // null, the usual: the agent goes on with the recommended option. A text: why it cannot go on without the answer
  meanwhile: string; // what the agent does until an answer comes, and what it changes if the answer is another option
  links: { text: string; url: string }[];
};

export type Event =
  | (Base & { type: "thread"; title: string; plan: string | null; ticket: string | null })
  | (Base & { type: "message"; text: string }) // Markdown
  | (Base & { type: "decision"; title: string; brief: Brief })
  | (Base & { type: "answer"; decision: string; key: string | null; text: string; via: string }) // key is null for a written answer. via: "tailnet" or "this computer"
  | (Base & { type: "withdrawn"; decision: string; why: string })
  | (Base & { type: "read"; upTo: string }); // the reader saw this thread up to this event

export type Closing = Extract<Event, { type: "answer" | "withdrawn" }>;
export type Item = Exclude<Event, { type: "thread" | "read" }>;

export type Decision = Extract<Event, { type: "decision" }> & {
  state: "open" | "answered" | "withdrawn";
  closing: Closing | null; // what closed it
  holds: boolean; // it is open, and work waits for the answer
};

export type Thread = {
  id: string;
  title: string;
  plan: string | null;
  ticket: string | null;
  by: Author;
  at: string;
  lastAt: string; // when the newest item was written
  items: Item[]; // what the chat shows, oldest first
  decisions: Decision[]; // oldest first
  seen: Record<string, number>; // how many items each reader saw, for a session and for each name in it. `unread` uses it
};

export type MessageState = {
  threads: Thread[]; // the one with the newest item first
  waiting: Decision[]; // open, and work waits for the answer. Oldest first
  ahead: Decision[]; // open, but the agent went on with the option it recommends. Oldest first
};
