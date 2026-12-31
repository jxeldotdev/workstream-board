import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { pull, useMessages } from "../data/messages.ts";
import type { View } from "../data/model.ts";
import { setQuery } from "../route.ts";
import { Message } from "../ui/message.tsx";
import { CopyIcon } from "../ui/shapes.tsx";
import { Chat } from "./chat.tsx";
import { Threads } from "./threads.tsx";
import "./messages.css";
import "./card.css";

const NARROW = "(max-width: 900px)";
const onWidth = (f: () => void) => { const m = matchMedia(NARROW); m.addEventListener("change", f); return () => m.removeEventListener("change", f); };
const useNarrow = () => useSyncExternalStore(onWidth, () => matchMedia(NARROW).matches);

const Bones = () => <div className="chat-page" aria-busy="true"><div className="chat-list chat-bones"><p className="sr" role="status">Reading the messages.</p>{["w60", "w80", "w40", "w70", "w50"].map((w, i) => <div key={i}><span className={`sk ${w}`} /><span className="sk w40" /></div>)}</div>
  <div className="chat"><div className="chat-h"><span className="sk w40" /></div><div className="chat-in">{["w80", "w60", "w70"].map((w) => <div key={w}><span className="sk w40" /><span className={`sk ${w}`} /><span className="sk w50" /></div>)}</div></div></div>;

const FIRST = 'workstream-board msg new "Hello"';
function Nothing() {
  const [copied, setCopied] = useState(false);
  return (
    <Message className="middle dots" title="No messages yet"><p>When an agent writes to you or needs a decision, it shows here, and you answer in the same place. An agent starts a thread with this command.</p>
      <button className="cmd" onClick={() => void navigator.clipboard?.writeText(FIRST).then(() => setCopied(true))}><span className="line">{FIRST}</span><CopyIcon /><span className="sr" aria-live="polite">{copied ? "Copied" : "Copy"}</span></button></Message>
  );
}

// The threads on the left and one of them on the right. On a phone, one of the two.
export function MessagesPage({ view, q }: { view: View | null; q: URLSearchParams }) {
  const { threads, waiting, ahead, status } = useMessages(), narrow = useNarrow(), asked = q.get("thread"), at = q.get("at"), thread = threads.find((t) => t.id === asked) ?? null;
  const box = useRef<HTMLDivElement>(null), first = waiting[0]?.thread ?? threads[0]?.id, last = useRef(asked);
  useEffect(() => { if (!narrow && !asked && first) setQuery({ thread: first }, "replace"); }, [narrow, asked, first]);
  // On a phone the page changes, so the focus goes to the name of the thread, and back to its row.
  useEffect(() => {
    const was = last.current;
    last.current = asked;
    if (!narrow || was === asked) return;
    const row = was && [...(box.current?.querySelectorAll<HTMLElement>(".th") ?? [])].find((a) => a.getAttribute("href")?.includes(encodeURIComponent(was)));
    (asked ? box.current?.querySelector<HTMLElement>(".chat-h h2") : row || document.querySelector<HTMLElement>("h1"))?.focus({ preventScroll: true });
  }, [asked, narrow]);

  if (!threads.length && status === "reading") return <Bones />;
  if (!threads.length && status === "failed") return <Message className="middle" title="The messages cannot be read"><p>Your agents are not affected, and nothing is lost. This page tries again by itself.</p><button className="btn" onClick={() => void pull()}>Try now</button></Message>;
  if (!threads.length) return <Nothing />;
  return (
    <div className={`chat-page${asked ? " in" : ""}`} ref={box}>
      <div className="chat-list" inert={narrow && !!asked}>
        {status === "failed" && <p className="lane-note" role="status">The messages cannot be read now, so these can be old. <button className="more" onClick={() => void pull()}>Try now</button></p>}
        <Threads threads={threads} waiting={waiting} ahead={ahead} open={thread?.id ?? null} />
      </div>
      <section className="chat" aria-label="Thread">
        {thread ? <Chat key={thread.id} thread={thread} at={at} view={view} />
          : asked && <Message className="middle" title="This thread is not here"><p>It may be kept in another place now.</p><button className="btn" onClick={() => setQuery({ thread: null, at: null }, "replace")}>See all threads</button></Message>}
      </section>
    </div>
  );
}
