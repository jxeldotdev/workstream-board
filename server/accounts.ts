import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Account } from "./types.ts";

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;

// "~/.claude" is "default" and "~/.claude-work" is "work".
function accountName(dir: string): string {
  const name = basename(dir);
  return name === ".claude" ? "default" : name.replace(/^\.?(?:claude-)?/, "") || name;
}

// Claude Code keeps the login of ~/.claude beside that folder, and any other login inside its own folder.
const loginFile = (dir: string) => join(basename(dir) === ".claude" ? dirname(dir) : dir, ".claude.json");

const cache = new Map<string, { stamp: string; email: string | null }>();

// The login file holds more than the address, so only the address is kept.
export async function accountOf(dir: string): Promise<Account> {
  const name = accountName(dir);
  const path = loginFile(dir);
  const s = await stat(path).catch(() => null);
  if (!s) return { name, email: null };
  const stamp = `${s.mtimeMs}:${s.size}`;
  let known = cache.get(path);
  if (known?.stamp !== stamp) {
    known = { stamp, email: known?.email ?? null };
    try {
      const email = JSON.parse(await readFile(path, "utf8"))?.oauthAccount?.emailAddress;
      known.email = typeof email === "string" && EMAIL.test(email) ? email : null;
    } catch {}
    cache.set(path, known);
  }
  return { name, email: known.email };
}
