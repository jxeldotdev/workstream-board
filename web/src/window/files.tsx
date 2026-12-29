import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Docs } from "../../../server/types.ts";
import { withoutHead } from "../data/links.ts";
import { useJson } from "../data/load.ts";
import type { Lane } from "../data/model.ts";
import { openTarget, setQuery } from "../route.ts";
import { Text, type PlanTarget } from "../ui/markdown.tsx";

const TALL = 620; // pixels: a longer file is cut at one screen

export const Files = memo(({ lane, wanted }: { lane: Lane; wanted: string | null }) => {
  const { data, failed } = useJson<Docs>(`/api/workstreams/${encodeURIComponent(lane.id)}/docs`, lane.filesStamp);
  const [whole, setWhole] = useState<string | null>(null), [long, setLong] = useState(false), box = useRef<HTMLDivElement>(null);
  const now = useRef(lane);
  now.current = lane;
  const [onOpen] = useState(() => (to: PlanTarget) => openTarget(now.current, to));
  const doc = data?.docs.find((d) => d.name === wanted) ?? data?.docs[0], cut = long && !!doc && doc.name !== whole;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const look = () => setLong(el.scrollHeight > TALL), size = new ResizeObserver(look);
    look();
    for (const c of el.children) size.observe(c);
    return () => size.disconnect();
  }, [doc?.name]);
  // A link from a task or the plan brings its document into view. A press on a tab is already there.
  const shown = useRef<string | null>(null), asked = !!wanted && !!doc;
  useEffect(() => { if (asked && shown.current !== wanted) document.getElementById("files")?.scrollIntoView(); }, [asked, wanted]);
  if (!doc) return <p className="soft files">{failed ? "The plan files could not be read." : data ? "This plan has no files yet." : "Reading the plan."}</p>;
  return (
    <div id="files" className="files">
      <div className="tabs" role="group" aria-label="Plan files">{data!.docs.map((d) => <button key={d.name} aria-pressed={d === doc} onClick={() => { shown.current = d.name; setQuery({ doc: d.name }, "replace", history.state); }}>{d.name}</button>)}</div>
      <div className={`plan-md${cut ? " short" : ""}`} ref={box} onFocus={(e) => cut && e.target.matches(":focus-visible") && setWhole(doc.name)}><Text onOpen={onOpen}>{withoutHead(doc.markdown)}</Text></div>
      {cut && <button className="link" onClick={() => setWhole(doc.name)}>Read all of {doc.name}</button>}
    </div>
  );
});
