import type { ViewProps } from "../data/model.ts";
import { FilterBar } from "../parts/filter-bar.tsx";
import { Timeline } from "../timeline/timeline.tsx";

export const TimelinePage = (props: ViewProps) => <><FilterBar view={props.view} q={props.q} /><div className="tl-page"><Timeline {...props} /></div></>;
