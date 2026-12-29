import { readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export type Repo = { name: string; full: string | null; root: string };

const RETRY = 60_000; // a folder can get its repository or its remote later
const known = new Map<string, { repo: Repo; at: number }>();

// The repository of a folder, read from its .git files. A worktree gives its main repository.
export function repoOf(cwd: string, now = Date.now()): Repo {
  const old = known.get(cwd);
  if (old && (old.repo.full || now - old.at < RETRY)) return old.repo;
  const repo = find(cwd);
  known.set(cwd, { repo, at: now });
  return repo;
}

function find(cwd: string): Repo {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const git = commonDir(join(dir, ".git"));
    if (git) {
      const root = basename(git) === ".git" ? dirname(git) : git;
      const full = origin(join(git, "config"));
      return { name: full?.split("/")[1] ?? basename(root).replace(/\.git$/, ""), full, root };
    }
    if (dir === dirname(dir)) break;
  }
  // A deleted worktree still names its repository in its path.
  const tree = cwd.match(/\/(?!\.)([^/]+)\/\.(?:claude\/)?worktrees\//) ?? cwd.match(/\/worktrees\/([^/]+)\/[^/]+/);
  return { name: tree?.[1] ?? (basename(cwd) || "root"), full: null, root: cwd };
}

function commonDir(path: string): string | null {
  try {
    if (statSync(path).isDirectory()) return path;
    const target = readFileSync(path, "utf8").match(/^gitdir: (.+)$/m)?.[1].trim();
    if (!target) return null;
    const dir = isAbsolute(target) ? target : resolve(dirname(path), target);
    return dir.replace(/\/worktrees\/[^/]+$/, "");
  } catch {
    return null;
  }
}

function origin(config: string): string | null {
  try {
    const url = readFileSync(config, "utf8").match(/\[remote "origin"\][^[]*?\n\s*url\s*=\s*(\S+)/)?.[1];
    const m = url?.match(/[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
    return m ? `${m[1]}/${m[2]}` : null;
  } catch {
    return null;
  }
}
