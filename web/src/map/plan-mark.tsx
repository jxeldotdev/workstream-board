import { isFinished, type Look } from "../data/model.ts";

// The state of a task as a square of 16 pixels. The shape carries the state, so colour is never the only sign.
export const PlanMark = ({ look, live = false }: { look: Look; live?: boolean }) => (
  <svg className={`pg-mark m-${isFinished({ state: look }) ? "done" : look}${live ? " live" : ""}`} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <rect className="box" x="1" y="1" width="14" height="14" />
    {isFinished({ state: look }) && <path className="tick" d="M4.5 8.2l2.3 2.3 4.7-5" />}
    {look === "building" && <rect className="beam" x="1" y="1" width="14" height="14" pathLength="100" />}
    {look === "you" && <path className="bang" d="M8 3.5V9M8 10.8v1.9" />}
    {look === "blocked" && <path className="hatch-in" d="M1 8L8 1M1 14L14 1M8 15l7-7" />}
    {look === "review" && <rect className="inner" x="4.5" y="4.5" width="7" height="7" />}
  </svg>
);
