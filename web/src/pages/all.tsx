import { memo } from "react";
import type { LaneList } from "../data/lane-pages.ts";
import type { Lane, View } from "../data/model.ts";
import { safeUrl } from "../data/links.ts";
import { openPrs } from "../data/prs.ts";
import { atWork, doneOf, nowOf, statusOf } from "../data/status.ts";
import { Fold, GoneText, HideButton, UndoButton } from "../parts/hidden.tsx";
import { Go } from "../parts/link.tsx";
import { go, prsUrl, workstreamUrl } from "../route.ts";
import { LaneHead } from "../shell/split.tsx";
import { Meter } from "../shell/top.tsx";
import { Message } from "../ui/message.tsx";
import { Pager } from "../ui/pager.tsx";
import { Square } from "../ui/shapes.tsx";

const Row = memo(({ lane: l, hidden = false, quiet }: { lane: Lane; hidden?: boolean; quiet: View["quiet"] }) => {
  const { look, word } = statusOf(l), open = openPrs(l), pr = open[0] ?? l.prs[0], url = safeUrl(pr?.url), done = doneOf(l), to = workstreamUrl(l.id);
  return (
    <tr onClick={(e) => !(e.target as Element).closest("a, button") && !getSelection()?.toString() && go(to)}>
      <td><Go to={to} className="t-name">{l.title}</Go>{l.plans.length > 0 && <span className="mono t-plans">{l.plans.length} plans</span>}<p>{nowOf(l)}</p></td>
      <td className="t-status"><span className={`tag t-${look}`}><Square look={look} size={16} />{word}</span></td>
      <td className="t-tasks">{l.tasks.length > 0 && <><Meter done={done} of={l.tasks.length} /><span className="mono">{done} of {l.tasks.length}</span></>}</td>
      <td className="t-agents mono"><span className="only-small">{atWork(l.agents).length === 1 ? "1 agent" : `${atWork(l.agents).length} agents`}</span><span className="not-small">{atWork(l.agents).length}</span></td>
      <td className="t-pr mono">{open.length > 1 ? <Go to={prsUrl(l.id)}>{open.length} open</Go> : pr && (url ? <a href={url} target="_blank" rel="noreferrer">#{pr.number}</a> : `#${pr.number}`)}</td>
      <td className="t-hide"><HideButton lane={l} hidden={hidden} quiet={quiet} /></td>
    </tr>
  );
});

// Fixed, so the columns stand still when a row leaves or its words change. The name gets the rest.
const COLUMNS = [undefined, 114, 92, 66, 64, "var(--eye)"];
export function AllLane({ list: { here, paging, hidden, held, quiet, onFold } }: { list: LaneList }) {
  const row = (l: Lane, away: boolean) => (held.has(l.id) ? <tr key={l.id} className="gone"><td colSpan={6}><p><GoneText lane={l} away={away} /><UndoButton lane={l} /></p></td></tr> : <Row key={l.id} lane={l} hidden={away} quiet={quiet} />);
  return <>
    <LaneHead title={here?.away ? "Hidden workstreams" : "Workstreams"} />
    <div className="scroll"><div className="paged">
      {here ? <table className="all">
        <colgroup>{COLUMNS.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
        <thead><tr><th className="cap">Workstream</th><th className="cap">Status</th><th className="cap">Tasks</th><th className="cap" title="Agents at work now">Agents</th><th className="cap" title="Pull request">PR</th><th><span className="sr">Hide</span></th></tr></thead>
        <tbody>{here.lanes.map((l) => row(l, here.away))}</tbody>
      </table> : <Message title="Every workstream is hidden"><p>They stay on the board. Open the list below to see them.</p></Message>}
      <Pager {...paging} label="Workstreams" name={here?.away ? "Hidden" : undefined} />
      {(hidden.length > 0 || here?.away) && <Fold lanes={hidden} open={!!here?.away} why onPress={onFold} />}
    </div></div>
  </>;
}
