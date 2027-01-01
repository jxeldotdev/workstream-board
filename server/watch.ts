import { statSync, watch, type FSWatcher } from "node:fs";
import { join, sep } from "node:path";

const NATIVE_RECURSIVE = process.platform === "darwin" || process.platform === "win32";
const MOST = 3000; // folders of one source, far below the limit of Linux

// renamed: the entry came, went or was replaced. Else its content changed.
type OnEvent = (path: string, renamed: boolean) => void;

// Tells what changes in a set of folders. macOS follows whole trees, and Linux each folder by itself.
export class Watches {
  missed = false; // a folder could not be watched, so only a full check sees its changes
  #on = new Map<string, { w: FSWatcher; of: string }>();
  #onEvent: OnEvent;

  constructor(onEvent: OnEvent) {
    this.#onEvent = onEvent;
  }

  // Call this before the folder is read, so no change falls between the two. A folder that was replaced gets a new watcher.
  // `link` marks a link to a folder elsewhere, which the watcher of its parent does not follow.
  add(dir: string, link = false): void {
    if (NATIVE_RECURSIVE && !link && [...this.#on.keys()].some((d) => dir.startsWith(d + sep))) return;
    const of = identity(dir);
    const old = this.#on.get(dir);
    if (old?.of === of) return;
    this.#close(dir);
    if (!of) return;
    try {
      if (this.#on.size >= MOST) throw new Error("too many");
      const w = watch(dir, { recursive: NATIVE_RECURSIVE, persistent: false }, (event, name) => this.#onEvent(name ? join(dir, name) : dir, event === "rename"));
      w.on("error", () => (this.#close(dir), (this.missed = true)));
      this.#on.set(dir, { w, of });
    } catch {
      this.missed = true;
    }
  }

  // Stops watching every other folder.
  keep(wanted: Set<string>): void {
    for (const dir of this.#on.keys()) if (!wanted.has(dir)) this.#close(dir);
  }

  #close(dir: string): void {
    this.#on.get(dir)?.w.close();
    this.#on.delete(dir);
  }
}

// The birth time too, because a new folder can get the inode of a deleted one.
function identity(dir: string): string {
  const s = statOf(dir);
  return s ? `${s.ino} ${s.birthtimeMs}` : "";
}

// A direct call costs a tenth of one that waits, and the kernel has these answers in memory.
export function statOf(path: string) {
  try {
    return statSync(path, { throwIfNoEntry: false }) ?? null;
  } catch {
    return null;
  }
}

// Some file systems can keep a time that no date can have. Then it is the present time.
export const timeOf = (ms: number): string => new Date(Number.isNaN(new Date(ms).getTime()) ? Date.now() : ms).toISOString();
