import { useLayoutEffect, useRef, type KeyboardEvent, type TextareaHTMLAttributes } from "react";
import { addDraft, discard, setDraft, submit, useDraft, type Unsent } from "../data/outbox.ts";

// A text box that grows with its text, up to the height that the style allows.
export function Grow({ value, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    el.style.height = "0";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);
  return <textarea ref={box} rows={1} value={value} {...rest} />;
}

const boxOf = (thread: string) => `write-${thread}`;
// Takes a message that was not sent back into the box, after a draft that is there already.
export function edit(u: Unsent): void {
  if (u.draft.type !== "message") return;
  const el = document.getElementById(boxOf(u.draft.thread)) as HTMLTextAreaElement | null;
  addDraft(u.draft.thread, u.draft.text);
  el?.focus();
  discard(u.id);
  requestAnimationFrame(() => { el?.setSelectionRange(el.value.length, el.value.length); el?.scrollTo(0, el.scrollHeight); });
}

const byTouch = () => matchMedia("(pointer: coarse)").matches;

// Enter sends, and Shift with Enter starts a line. On a touch screen Enter always starts a line.
export function Composer({ thread, asked, onSent }: { thread: string; asked: boolean; onSent: () => void }) {
  const text = useDraft(thread), box = useRef<HTMLFormElement>(null);
  const send = () => {
    if (!text.trim()) return box.current?.querySelector("textarea")?.focus();
    submit({ type: "message", thread, text: text.trim() });
    setDraft(thread, "");
    onSent();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || byTouch()) return;
    e.preventDefault();
    send();
  };
  return (
    <form className="write" ref={box} onSubmit={(e) => { e.preventDefault(); send(); }}>
      <div className="write-in">
        <Grow id={boxOf(thread)} value={text} onChange={(e) => setDraft(thread, e.target.value)} onKeyDown={key} aria-label="Message" aria-describedby={asked ? "write-note" : undefined} placeholder="Write a message" enterKeyHint="enter" />
        {/* The box keeps the focus, so the keyboard of a phone stays open. */}
        <button className={`btn${text.trim() ? " ink" : ""}`} type="submit" onPointerDown={(e) => e.preventDefault()}>Send</button>
      </div>
      {asked && <p className="write-note" id="write-note">A message does not answer the open question.</p>}
    </form>
  );
}
