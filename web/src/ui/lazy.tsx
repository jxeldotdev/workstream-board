import { lazy, Suspense, type ReactNode } from "react";
import type { Agent } from "../../../server/types.ts";
import type { TaskView } from "../data/model.ts";
import { Crash } from "./crash.tsx";

// Parts that load when they are first needed, so the first page stays small.
const outputs = () => import("../story/output.tsx");
const LazyAgentOutput = lazy(() => outputs().then((m) => ({ default: m.AgentOutput })));
const LazyTaskBrief = lazy(() => outputs().then((m) => ({ default: m.TaskBrief })));
const LazyTaskOutput = lazy(() => outputs().then((m) => ({ default: m.TaskOutput })));

// A file is gone when the board was updated while the page was open. Only that part shows the message.
export const Later = ({ children, wait = <p className="soft pad" role="status">Loading.</p> }: { children: ReactNode; wait?: ReactNode }) => <Crash title="This part did not load"><Suspense fallback={wait}>{children}</Suspense></Crash>;
export const AgentOutput = ({ agent }: { agent: Agent }) => <Later><LazyAgentOutput agent={agent} /></Later>;
export const TaskBrief = ({ task }: { task: TaskView }) => <Later wait={null}><LazyTaskBrief task={task} /></Later>;
export const TaskOutput = ({ task }: { task: TaskView }) => <Later><LazyTaskOutput task={task} /></Later>;
