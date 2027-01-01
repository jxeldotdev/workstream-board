// What a page of the board may know about the sync.
import { mask } from "./mask.ts";
import type { Held, SyncStatus } from "./sync/types.ts";

const LONGEST_ERROR = 600;

// False: nobody has to do anything about it. A status from before this field needs the person.
type Shown = Held & { needsYou?: boolean };

// Only known fields, so nothing else of a held file can reach a page. A version is a hash of the file, and it stays here too.
// While all is well the time changes every few seconds, and no page needs to hear of it.
export const syncShown = ({ state, lastSync, held, conflicts, lastError }: SyncStatus): SyncStatus => ({
  state, lastSync: state === "synced" ? null : lastSync, lastError: lastError && mask(lastError).slice(0, LONGEST_ERROR),
  held: held.map(({ plan, path, reason, line, why, needsYou = true }: Shown) => ({ plan, path, reason, line, why, version: null, needsYou })),
  conflicts: conflicts.map(({ plan, path, copy, at }) => ({ plan, path, copy, at })),
});
