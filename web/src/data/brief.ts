// The first sentences of the plan's aim that fit in two lines.
export function goalOfLane(summary: string, most = 210): string {
  const all = summary.split(/(?<=[.!?])\s+/), out: string[] = [];
  for (const s of all) if (!out.length || out.join(" ").length + s.length < most) out.push(s); else break;
  return out.join(" ");
}

