import type { Agent, Span } from "./types.ts";

export type Turned = Pick<Agent, "taskId" | "turns">;

// The task that an agent had at a time. "" stands for a time that is not known, and gives the task it has now.
export const taskAt = ({ taskId, turns }: Turned, at: string): string | null =>
  at && turns.length ? (turns.findLast((t) => t.from <= at) ?? turns[0]!).taskId : taskId;

export const hadTask = (a: Turned, taskId: string) => a.taskId === taskId || a.turns.some((t) => t.taskId === taskId);

// The parts of its spans in which it had this task.
export function spansOn(a: Turned & Pick<Agent, "spans">, taskId: string): Span[] {
  if (!a.turns.length) return a.taskId === taskId ? a.spans : [];
  return a.turns.flatMap((t, i) => {
    if (t.taskId !== taskId) return [];
    const start = i ? t.from : "";
    const end = a.turns[i + 1]?.from;
    return a.spans.filter((s) => (s.to === null || s.to > start || s.from >= start) && (!end || s.from < end)).map((s) => ({
      ...s, from: s.from > start ? s.from : start, to: end && (s.to === null || s.to > end) ? end : s.to,
    }));
  });
}
