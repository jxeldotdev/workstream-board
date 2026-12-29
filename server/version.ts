import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIST } from "./static.ts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const PACKAGES = join(HERE, "../package-lock.json");

// Changes when the server or the built web app changes, so a start script can replace an old copy.
export function appVersion(): string {
  const files = readdirSync(HERE).filter((f) => f.endsWith(".ts")).sort().map((f) => join(HERE, f));
  const hash = createHash("sha256");
  for (const f of [...files, PACKAGES, join(DIST, "index.html")]) if (existsSync(f)) hash.update(readFileSync(f));
  return hash.digest("hex").slice(0, 12);
}
