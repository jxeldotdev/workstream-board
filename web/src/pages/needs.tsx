import { useNow } from "../data/live.ts";
import { safeUrl } from "../data/links.ts";
import { useHidden } from "../data/hidden.ts";
import { plansIn } from "../data/linked-plans.ts";
import { askKey, type View } from "../data/model.ts";
import { askOf } from "../data/status.ts";
import { askLink, duration } from "../data/words.ts";
import { askTarget } from "../parts/task.tsx";
import { goPage, openItem } from "../route.ts";
import { LaneHead } from "../shell/split.tsx";
import { Message } from "../ui/message.tsx";
import { Pager } from "../ui/pager.tsx";
import { cut, pagesIn, useHeldPage } from "../ui/pages.ts";
import { Square } from "../ui/shapes.tsx";

const SIZE = 10;
// Every question and approval that waits on the person, also in a hidden workstream, with a link where the answer goes.
export function NeedsLane({ view, q }: { view: View; q: URLSearchParams }) {
  const now = useNow(), { shown, hidden } = useHidden(view), all = [...shown, ...hidden].flatMap((lane) => lane.asks.map((ask, i) => ({ lane, ask, says: askOf(lane, i)!, away: hidden.includes(lane) })));
  const keys = all.length ? Array.from({ length: pagesIn(all.length, SIZE) }, (_, i) => cut(all, i + 1, SIZE).map(({ lane, ask }) => `${lane.id}|${askKey(ask)}`)) : [];
  const paging = useHeldPage(keys, Number(q.get("page")) || 1, (to) => goPage(to > 1 ? String(to) : ""));
  return <>
    <LaneHead title="Waiting on you" />
    <div className="scroll"><div className="paged">
      {!all.length && <Message title="Nothing needs you"><p>When an agent asks something, or a step needs your approval, it shows here.</p></Message>}
      <ul className="needs">{cut(all, paging.page, SIZE).map(({ lane, ask, says, away }) => {
        const to = askTarget(ask), plan = plansIn(lane).find((l) => l.id === ask.lane) ?? lane, url = safeUrl(ask.url), task = lane.tasks.find((t) => t.id === ask.taskId), wait = ask.since ? now - Date.parse(ask.since) : 0;
        return (
          <li key={`${lane.id}|${askKey(ask)}`}><Square look="you" size={16} />
            <div><button data-open={to} onClick={() => openItem(to)}>{ask.agentId && !ask.gate && <b>{says.who}</b>}<span>{says.text}</span></button>
              <p className="mono">{plan.title}{task && ` / ${task.title}`}{away && " (hidden)"}{url && <> <a className="lnk" href={url} target="_blank" rel="noreferrer">{askLink(ask)}</a></>}</p></div>
            {wait > 60_000 && <span className="mono">{duration(wait)}</span>}</li>
        );
      })}</ul>
      <Pager {...paging} label="Waiting on you" />
    </div></div>
  </>;
}
