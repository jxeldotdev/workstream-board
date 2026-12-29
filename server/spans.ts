import type { AgentStatus, Span } from "./types.ts";

const GAP = 5 * 60_000;
const MAX = 200;

type Run = { from: number; to: number };

// When an agent worked and when it waited for an answer, from the times of its records.
export class Spans {
  runs: Run[] = [];
  waits: Run[] = [];
  #asked: number | null = null;

  mark(at: number, asking: boolean): void {
    if (this.#asked === null) {
      this.work(at);
      if (asking) this.#asked = at;
    } else if (!asking) {
      if (at > this.#asked) this.waits.push({ from: this.#asked, to: at });
      this.#asked = null;
      this.runs.push({ from: at, to: at });
    }
  }

  work(at: number): void {
    const last = this.runs.at(-1);
    if (last && at >= last.from && at - last.to <= GAP) last.to = Math.max(last.to, at);
    else this.runs.push({ from: at, to: at });
  }

  // The next records are not read, so an open question has no known end.
  skip(): void {
    this.#asked = null;
  }

  list(status: AgentStatus, lastAt: number, now: number): Span[] {
    const waits = [...this.waits];
    if (status === "waiting") waits.push({ from: this.#asked ?? lastAt, to: Infinity });
    const runs: Run[] = [];
    for (const r of [...this.runs].sort((a, b) => a.from - b.from)) {
      const last = runs.at(-1);
      const joined = last && r.from - last.to <= GAP && !waits.some((w) => w.from >= last.to && w.to <= r.from);
      if (joined) last.to = Math.max(last.to, r.to);
      else runs.push({ ...r });
    }
    const newest = runs.at(-1);
    if (newest && status === "working" && now - newest.to <= GAP) newest.to = Infinity;
    return [...runs.map((r) => span(r, "working")), ...waits.map((r) => span(r, "waiting"))]
      .sort((a, b) => a.from.localeCompare(b.from) || (a.kind === "working" ? -1 : 1))
      .slice(-MAX);
  }
}

const iso = (ms: number) => new Date(ms).toISOString();
const span = (r: Run, kind: Span["kind"]): Span => ({ from: iso(r.from), to: r.to === Infinity ? null : iso(r.to), kind });
