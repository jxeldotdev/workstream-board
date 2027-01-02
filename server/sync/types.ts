// The words that the sync, the command and the page share.

// R2 holds a mark that the file was deleted. That is not the same as holding nothing.
export const DELETED = Symbol("deleted");

// One file in three places. Null is: not there. The base is the text on which this computer and R2 last agreed.
export type Sides = { disk: string | null; base: string | null; r2: string | null | typeof DELETED };

export type Decision =
  | { do: "nothing" } // disk and R2 agree, so what they hold is the new base
  | { do: "send" } // write the text on disk to R2
  | { do: "fetch" } // write the text in R2 to disk
  | { do: "merge" } // both changed, so call mergeTexts
  | { do: "delete here" } // move the file on disk to the trash
  | { do: "delete there" } // put the deleted mark in R2
  | { do: "hold"; reason: "secret"; line: number; why: string }; // leave both sides as they are, and tell the person

// With a conflict, `text` has the version of R2 where both changed, and the whole text on disk must go to conflicts/.
export type Merged = { conflict: boolean; text: string };

// secret: looks like it holds one. deletion: too much vanished at once, so a person must confirm. deletion there: the same, but in the bucket, and the files are still here. name: see refusedNames.
// not text: not UTF-8. too big: see MOST in engine.ts. disk: a link, or a file that cannot be read or written.
export type HoldReason = "secret" | "deletion" | "deletion there" | "name" | "not text" | "too big" | "disk";
// For a folder that is a link, the path is "", "tickets" or "research".
// needsYou: false when both sides can stay as they are for ever, such as for a file with instructions for agents.
// version: the text that is held. A person releases or confirms only this one. Null for the other reasons.
export type Held = { plan: string; path: string; reason: HoldReason; line: number | null; why: string; version: string | null; needsYou: boolean };
export type Conflict = { plan: string; path: string; copy: string; at: string }; // copy: the path of the other text in the plan folder

// A text that the sync replaced or removed, here or in the bucket. size: bytes. fault: why it could not be put back.
export type TrashCopy = { id: number; plan: string; path: string; at: string; why: string; size: number; fault: string | null };

export type SyncStatus = {
  state: "starting" | "synced" | "syncing" | "paused" | "failing"; // failing: the last try did not work, and it tries again
  lastSync: string | null; // when disk and R2 last agreed on every file that is not held
  held: Held[];
  conflicts: Conflict[];
  lastError: string | null;
};
