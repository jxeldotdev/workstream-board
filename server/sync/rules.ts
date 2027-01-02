// Decides what happens to a file of a plan, and which names from R2 are safe. It reads and writes nothing.
import { isDoc } from "../doc.ts";
import type { SecretCheck } from "./secrets.ts";
import { DELETED, type Decision, type Held, type HoldReason, type Sides } from "./types.ts";

// What to do with one file. Ask again after a merge or a lost race, because a merged text can hold a secret too.
export async function decide({ disk, base, r2 }: Sides, secretIn: SecretCheck): Promise<Decision> {
  if (disk === null) {
    if (r2 === null || r2 === DELETED) return { do: "nothing" };
    return { do: base === r2 ? "delete there" : "fetch" };
  }
  if (disk === r2) return { do: "nothing" };
  if (disk === base && r2 === DELETED) return { do: "delete here" };
  if (disk === base && r2 !== null) return { do: "fetch" };
  const secret = await secretIn(disk);
  if (secret) return { do: "hold", reason: "secret", line: secret.line, why: secret.reason };
  return { do: r2 === null || r2 === DELETED || r2 === base ? "send" : "merge" };
}

const LONGEST = 255; // bytes in one name on the usual file systems
export const sameOnMac = (name: string) => name.normalize("NFC").toLowerCase().toUpperCase();

// The names, as <plan>/<path>, that must not be written to disk, each with the reason. `here` are the names on disk.
// Give all new names of a list at once, so that two of them that differ only in capitals are found. isBlind: see `unsafe`.
export function refusedNames(names: Iterable<string>, here: Iterable<string>, isBlind = true): Map<string, string> {
  const taken = new Map<string, string>();
  const parts = (name: string) => [name.slice(0, name.indexOf("/")), name];
  for (const name of here) for (const part of parts(name)) taken.set(sameOnMac(part), part);
  const known = new Set(here);
  const refused = new Map<string, string>();
  for (const name of names) {
    const twin = parts(name).map((part) => [part, taken.get(sameOnMac(part))]).find(([part, other]) => other !== undefined && other !== part)?.[1];
    const why = unsafe(name, isBlind) ?? (twin !== undefined && !known.has(name) ? `It differs from "${twin}" only in capitals or accents` : null);
    if (why) refused.set(name, why);
    else for (const part of parts(name)) if (!taken.has(sameOnMac(part))) taken.set(sameOnMac(part), part);
  }
  return refused;
}

// Also each space that is not the usual one, and the empty braille sign.
const UNSEEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\u2800]|(?! )\p{Zs}/u;

// Agents load a file with one of these names as orders, from any folder that they work in.
const ORDERS = new Set(["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "GEMINI.md"]);
const ORDERS_ON_MAC = new Set([...ORDERS].map(sameOnMac));
export const IS_ORDERS = "Agents take a file with this name as instructions, so it stays on its own computer";
export const LINK = "It is a link, or behind one, and only real files are synced";

// What the person hears of a file that stays as it is. A name that ends with "/" is a folder.
export function heldAs(name: string, reason: HoldReason, why: string): Held {
  const slash = name.indexOf("/"), path = name.slice(slash + 1).replace(/\/$/, "");
  // Somebody chose the name of the one, and made the link of the other, so nobody has to solve it.
  const needsYou = why !== IS_ORDERS && !(why === LINK && path === "");
  return { plan: name.slice(0, slash), path, reason, line: null, why, version: null, needsYou };
}

// Why this name must never be used, or null.
// isBlind: on this disk agents.md is found as AGENTS.md too, as on macOS. Else agents load only the exact name.
export function unsafe(name: string, isBlind = true): string | null {
  const slash = name.indexOf("/");
  if (/[\p{Cc}\p{Cs}\\]|%[0-9a-f]{2}/iu.test(name)) return "It has a sign that is not safe in a file name";
  if (UNSEEN.test(name)) return "It has a sign that nobody can see, or that turns the text around";
  if (slash < 1 || name.startsWith("../") || name.startsWith("./")) return "It is not inside the folder of a plan";
  if (/(?:^|\/)\./.test(name)) return "It is hidden, because a part of it starts with a dot";
  if (!isDoc(name.slice(slash + 1))) return "It is not a document of a plan";
  const file = name.slice(name.lastIndexOf("/") + 1);
  if (isBlind ? ORDERS_ON_MAC.has(sameOnMac(file)) : ORDERS.has(file)) return IS_ORDERS;
  if (name.split("/").some((part) => Buffer.byteLength(part) > LONGEST)) return "It is too long";
  return null;
}
