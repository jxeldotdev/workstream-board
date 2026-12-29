import { useState } from "react";
import { useLive } from "../data/live.ts";
import { Go } from "../parts/link.tsx";
import { Message } from "../ui/message.tsx";
import { CopyIcon } from "../ui/shapes.tsx";

const WIDTHS = ["w60", "w80", "w40", "w70", "w50", "w60"];
// Before the first data. After a while without an answer it says what to do.
export function Waiting() {
  const lost = useLive().state === "lost";
  if (lost) return <Message title="The board does not answer"><p>Your agents are not affected. Start the board again on the computer it runs on. This page connects by itself.</p></Message>;
  return <div className="bones" aria-busy="true"><p className="sr" role="status">Reading your plans.</p>{WIDTHS.map((w, i) => <div key={i}><span className={`sk ${w}`} /><span className="sk w40" /></div>)}</div>;
}

const START = "Use the plan-files skill to plan this work.";
export function Empty() {
  const [copied, setCopied] = useState(false);
  return (
    <Message className="middle dots" title="No plans yet"><p>Install the plan-files skill, then say this to your agent. The plan shows up here by itself.</p>
      <button className="cmd" onClick={() => void navigator.clipboard?.writeText(START).then(() => setCopied(true))}><span className="line">{START}</span><CopyIcon /><span className="sr" aria-live="polite">{copied ? "Copied" : "Copy"}</span></button></Message>
  );
}
export const NotHere = () => <Message className="middle dots" title="Not on the board"><p>This workstream has no plan folder and no session from the last days.</p><Go to="/" className="btn">See all workstreams</Go></Message>;
