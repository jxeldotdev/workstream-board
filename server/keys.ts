// The keys of the S3 or R2 bucket, for the sync and for the messages. No error shows a part of them.
import { closeSync, existsSync, fstatSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type Keys = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };

const NAMES = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"];

export const keyFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "workstream-board", "r2.env");

// Where the keys of this computer are, for an error about them.
export function whereKeys(): string {
  const path = keyFile(), home = `${homedir()}/`;
  if (!existsSync(path)) return "AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY in the environment";
  return path.startsWith(home) ? `~/${path.slice(home.length)}` : path;
}

// From the file, or from the environment when there is no file. The two never mix, because the environment of an agent
// can hold keys of other work. `what` is what the bucket keeps, such as "the messages".
export function readKeys(what: string, service = "S3"): Keys {
  const path = keyFile(), inFile = readKeyFile(path);
  const { AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey, AWS_SESSION_TOKEN: sessionToken } = inFile ?? process.env;
  if (!accessKeyId || !secretAccessKey) {
    if (inFile) throw new Error(`${path} needs a line for AWS_ACCESS_KEY_ID and one for AWS_SECRET_ACCESS_KEY, each with = and the key after it`);
    throw new Error(`${what} in ${service} need AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, in ${path} or in the environment. Cloudflare calls them Access Key ID and Secret Access Key. To make the file, run: ${toMake(path)}`);
  }
  // The error of a header with such a character would show the key.
  if (![accessKeyId, secretAccessKey, sessionToken || "-"].every((key) => /^[\x21-\x7e]+$/.test(key))) {
    throw new Error(`AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY or AWS_SESSION_TOKEN${inFile ? ` in ${path}` : ""} has a space, a line break or another character that no key has`);
  }
  return { accessKeyId, secretAccessKey, sessionToken: sessionToken || undefined };
}

const quoted = (path: string) => (/^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`);
const toMake = (path: string) => `mkdir -p ${quoted(dirname(path))} && (umask 077; printf '%s=\\n' AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY >${quoted(path)}) && \${EDITOR:-nano} ${quoted(path)}`;

// Null when there is no file.
function readKeyFile(path: string): Record<string, string | undefined> | null {
  let text: string;
  try {
    const file = openSync(path, "r");
    try {
      // Of the open file, so that it cannot change between the look and the reading.
      const { mode } = fstatSync(file);
      if (mode & 0o077) throw new Error(`Other users of this computer can read or change the keys in ${path}, so they are not used. Run: chmod 600 ${quoted(path)}`);
      text = readFileSync(file, "utf8");
    } finally {
      closeSync(file);
    }
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw code ? new Error(`The keys in ${path} cannot be read (${code})`) : error;
  }
  const found: Record<string, string | undefined> = {};
  for (const line of text.split(/\r?\n/)) {
    const [, name, value = ""] = line.match(/^\s*(?:export\s+)?(\w+)\s*=\s*(.*?)\s*$/) ?? [];
    if (name && NAMES.includes(name)) found[name] = value.replace(/^(["'])(.*)\1$/, "$2");
  }
  return found;
}
