import { useMemo } from "react";
import { plansOf } from "../data/linked-plans.ts";
import type { ViewProps } from "../data/model.ts";
import { FilterBar } from "../parts/filter-bar.tsx";
import { Timeline } from "../timeline/timeline.tsx";

// Here each plan has its own rows, because two plans can have the same task numbers.
export function TimelinePage({ view: all, lane, q }: ViewProps) {
  const view = useMemo(() => ({ ...all, lanes: plansOf(all) }), [all]);
  return <><FilterBar view={view} q={q} /><div className="tl-page"><Timeline view={view} lane={lane} q={q} /></div></>;
}
