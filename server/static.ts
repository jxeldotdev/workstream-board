import type { ServerResponse } from "node:http";
import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
export const DIST = join(HERE, "../dist");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".webp": "image/webp", ".ico": "image/x-icon", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};
const MISSING = "The page is not built yet. To build it, run: workstream-board build\nThe API works: try /api/snapshot.\n";

// The files of the built web app, by the URL path that serves them.
function listing(dir: string, prefix = "/", out = new Map<string, string>()): Map<string, string> {
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) listing(join(dir, e.name), `${prefix}${e.name}/`, out);
      else if (e.isFile() && TYPES[extname(e.name)]) out.set(prefix + e.name, join(dir, e.name));
    }
  } catch {}
  return out;
}

let files = new Map<string, string>();
let listedAt = 0;

export async function serveApp(path: string, res: ServerResponse): Promise<void> {
  if (Date.now() - listedAt > 1000) {
    files = listing(DIST);
    listedAt = Date.now();
  }
  const page = path === "/" || /^\/w\/[^/]+(?:\/.*)?$/.test(path);
  const file = files.get(page ? "/index.html" : path);
  const body = file && (await readFile(file).catch(() => null));
  if (!body) {
    res.writeHead(page ? 503 : 404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end(page ? MISSING : "Not found\n");
    return;
  }
  const hashed = /^\/assets\/.+[-.][\w-]{8,}\.\w+$/.test(path);
  res.writeHead(200, {
    "Content-Type": TYPES[extname(file)],
    "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    "Content-Length": body.length,
  });
  res.end(body);
}
