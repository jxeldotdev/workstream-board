import { useState, type ReactNode } from "react";
import { isFinished, type Look } from "../data/model.ts";

const Icon = ({ d, size = 16 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d={d} /></svg>
);
export const ArrowIcon = () => <Icon d="M3 8h10M9 4l4 4-4 4" />;
export const BackIcon = () => <Icon d="M13 8H3M7 4 3 8l4 4" />;
export const CloseIcon = () => <Icon d="m4 4 8 8M12 4l-8 8" />;
export const DownIcon = () => <Icon d="m4 6 4 4 4-4" size={14} />;
export const RightIcon = () => <Icon d="m6 4 4 4-4 4" size={14} />;
export const SearchIcon = () => <Icon d="M11 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-1 3 3.5 3.5" size={14} />;
export const CopyIcon = () => <Icon d="M5.5 5.5h7v7h-7zM3.5 10.5v-7h7" size={14} />;
export const ExpandIcon = () => <Icon d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" />;
export const CollapseIcon = () => <Icon d="M13 7H9V3M9 7l4.5-4.5M3 9h4v4M7 9l-4.5 4.5" />;
export const ListIcon = () => <Icon d="M2.5 4h11M2.5 8h11M2.5 12h11" />;
export const MenuIcon = ListIcon;
export const RowsIcon = () => <Icon d="M2.5 4.5h6M5 8h7M8 11.5h5.5" />;
export const AskIcon = () => <Icon d="M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM8 5v3.5M8 10.2v1.3" />;
export const PersonIcon = () => <Icon d="M8 3a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5ZM3 13.5c.6-2.6 2.5-4 5-4s4.4 1.4 5 4" />;
export const ChatIcon = () => <Icon d="M2.5 3.5h11v7.5H7.5L4.5 13.5V11h-2zM5.5 7.2h5" />;
export const FileIcon = () => <Icon d="M4 2.5h5.5L12 5v8.5H4zM6 7.5h4M6 10.5h4" size={14} />;
export const GripIcon = () => <Icon d="M5 4h1.5M5 8h1.5M5 12h1.5M9.5 4H11M9.5 8H11M9.5 12H11" />;
export const LinesIcon = () => <Icon d="M3 4.5h10M5 8h6M6.5 11.5h3" size={14} />;
export const WarnIcon = () => <Icon d="M8 2.5 14 13H2zM8 6.5v3M8 11v.8" />;
const EYE = "M1.5 8S4 3.75 8 3.75 14.5 8 14.5 8 12 12.25 8 12.25 1.5 8 1.5 8ZM8 6.25a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5Z";
export const EyeIcon = () => <Icon d={EYE} />;
export const EyeOffIcon = () => <Icon d={`${EYE}M2.5 13.5l11-11`} />;
export const ThemeIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor" /></svg>
);

// A square is a task. Its shape carries the state, so colour is never the only sign.
export function Square({ look, size = 32, text }: { look: Look; size?: 14 | 16 | 20 | 28 | 32; text?: string }) {
  const s = size, box = (at: number) => ({ x: at, y: at, width: s - 2 * at, height: s - 2 * at });
  return (
    <svg className={`node n-${look}`} width={s} height={s} viewBox={`0 0 ${s} ${s}`} aria-hidden="true">
      <rect className="bx" {...box(0.75)} />
      {look === "review" && <rect className="in" {...box(4)} />}
      {look === "blocked" && <rect {...box(0.75)} fill="url(#hatch)" />}
      {look === "blocked" && text && <rect className="plate" x={s / 2 - 10} y={s / 2 - 9} width="20" height="18" />}
      {isFinished({ state: look }) && s < 24 && <path className="ck" d="M3.5 7.2 6 9.7l4.5-5" transform={`translate(${(s - 14) / 2} ${(s - 14) / 2})`} />}
      {(look === "stage" || look === "done") && s > 30 && <path className="ck" d={`M${s - 11} 7.5l2.3 2.3 4-4.6`} />}
      {look === "building" && <rect className="beam" {...box(0.75)} pathLength="100" />}
      {look === "you" && !text && <path className="ck" d="M7 3.5v4.2M7 9.3v1.4" transform={`translate(${(s - 14) / 2} ${(s - 14) / 2})`} />}
      {text && <text x={s / 2} y={s / 2 + 0.5}>{text}</text>}
    </svg>
  );
}

// A diamond is a gate, or something that waits on the person and has no task.
export function Diamond({ size = 32, look = "you" }: { size?: number; look?: "you" | "passed" | "later" }) {
  return (
    <svg className={`node ${look === "you" ? "n-you" : look === "passed" ? "n-main" : "n-ready"}`} width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect className="bx" x="6" y="6" width="20" height="20" transform="rotate(45 16 16)" strokeWidth={size < 24 ? 3 : undefined} />
      {look === "you" && <text className="bang" x="16" y="16.5">!</text>}
    </svg>
  );
}

export const Hatch = () => (
  <svg className="defs" width="0" height="0" aria-hidden="true">
    <pattern id="hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line className="hatch" x1="0" y1="0" x2="0" y2="5" /></pattern>
  </svg>
);

// A list that folds under its name and count.
export function Group({ name, n, start, children }: { name: string; n: number; start: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(start);
  return <details className="grp" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}><summary><span className="tw"><RightIcon /></span>{name} <span className="mono">{n}</span></summary>{children}</details>;
}
