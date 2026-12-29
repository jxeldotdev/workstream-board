import type { View } from "../data/model.ts";
import { AgentList } from "../parts/agents.tsx";
import { LaneHead } from "../shell/split.tsx";

export const AgentsLane = ({ view }: { view: View }) => <>
  <LaneHead title="Agents" />
  <div className="scroll"><AgentList agents={Object.values(view.agents)} lanes={view.lanes} /></div>
</>;
