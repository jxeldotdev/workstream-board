import { readFile } from "node:fs/promises";
import { run } from "./run.ts";

// What a status file says about its process.
export type Process = { pid: number; procStart: string; startedAt: number };
const SLACK = 60_000;

// The processes that still run. After a restart, another program can have the same number.
export async function running(list: Process[]): Promise<Set<Process>> {
  if (process.platform !== "linux") return fromPs(list);
  const alive = list.filter((p) => answers(p.pid));
  const same = await Promise.all(alive.map(async (p) => {
    const stat = await readFile(`/proc/${p.pid}/stat`, "utf8").catch(() => "");
    // The start in clock ticks is field 22. The name in field 2 can hold spaces.
    const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    return !start || !/^\d+$/.test(p.procStart) || p.procStart === start;
  }));
  return new Set(alive.filter((_, i) => same[i]));
}

// Without /proc: a session cannot start before its process. An unknown time counts as the same process.
export async function fromPs(list: Process[]): Promise<Set<Process>> {
  const alive = list.filter((p) => answers(p.pid));
  if (!alive.length) return new Set();
  const { out } = await run("env", ["LC_ALL=C", "ps", "-o", "pid=,lstart=", "-p", [...new Set(alive.map((p) => p.pid))].join(",")]);
  const born = new Map([...out.matchAll(/^\s*(\d+)\s+(.+)$/gm)].map((m) => [Number(m[1]), Date.parse(m[2])]));
  return new Set(alive.filter((p) => !p.startedAt || !((born.get(p.pid) ?? 0) > p.startedAt + SLACK)));
}

function answers(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
