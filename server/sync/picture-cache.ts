// Keeps pictures of other computers in a folder, up to a limit. What nobody opened for the longest time goes first.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export class PictureCache {
  #folder: string;
  #most: number;
  #size: number | null = null; // bytes of all files, once they were counted

  // most: bytes
  constructor(folder: string, most: number) {
    this.#folder = folder;
    this.#most = most;
  }

  get(name: string): Buffer | null {
    const path = join(this.#folder, name);
    try {
      const bytes = readFileSync(path);
      utimesSync(path, new Date(), new Date());
      return bytes;
    } catch {
      return null;
    }
  }

  // A full disk only means that the picture is fetched again the next time.
  put(name: string, bytes: Buffer): void {
    const path = join(this.#folder, name), part = `${path}.${process.pid}`;
    try {
      mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
      writeFileSync(part, bytes, { mode: 0o600 });
      renameSync(part, path);
      this.#size = this.#size === null ? null : this.#size + bytes.length;
      if (this.#size === null || this.#size > this.#most) this.#tidy();
    } catch {
      rmSync(part, { force: true });
    }
  }

  // Leaves some room, so that it does not look at all files for each new one.
  #tidy(): void {
    const files = readdirSync(this.#folder).map((name) => ({ path: join(this.#folder, name), ...pick(join(this.#folder, name)) })).sort((a, b) => a.usedAt - b.usedAt);
    let size = files.reduce((n, f) => n + f.size, 0);
    const wanted = size > this.#most ? this.#most * 0.8 : this.#most;
    for (const f of files) {
      if (size <= wanted) break;
      rmSync(f.path, { force: true });
      size -= f.size;
    }
    this.#size = size;
  }
}

function pick(path: string): { size: number; usedAt: number } {
  const s = statSync(path, { throwIfNoEntry: false });
  return { size: s?.size ?? 0, usedAt: s?.mtimeMs ?? 0 };
}
