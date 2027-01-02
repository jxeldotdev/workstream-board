import { useState } from "react";
import { CopyIcon } from "./shapes.tsx";

// What was said stands over the words, which keep their place. So nothing beside them moves.
export const Said = ({ said, children }: { said: string; children: string }) => <span className="copy-t"><span className={said ? "away" : ""}>{children}</span><span aria-live="polite">{said}</span></span>;

// The one button that copies. `what` says what is copied, such as "the command".
export function Copy({ text, label = "Copy", what }: { text: () => string; label?: string; what: string }) {
  const [said, say] = useState("");
  const copy = async () => {
    // Without a safe address there is no clipboard, and the button must say so.
    say(await Promise.resolve().then(() => navigator.clipboard.writeText(text())).then(() => "Copied", () => "Not copied"));
    setTimeout(() => say(""), 1500);
  };
  return <button className={`copy${said ? " said" : ""}`} onClick={copy} title={`Copy ${what}`}><Said said={said}>{label}</Said><span className="sr"> {what}</span> <CopyIcon /></button>;
}
