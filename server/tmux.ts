import { brief } from "./mask.ts";
import { run } from "./run.ts";

const FIELDS = ["#{session_name}:#{window_index}.#{pane_index}", "#{@claude_session_id}", "#{@claude_status}", "#{@claude_task}"];

export type Pane = { where: string; status: string; task: string };

export class Tmux {
  panes = new Map<string, Pane>(); // by Claude session id
  ok = true;
  note = "";

  async scan(): Promise<void> {
    // Without -u, tmux turns tabs into underscores when the locale is not UTF-8.
    const { error, out } = await run("tmux", ["-u", "list-panes", "-a", "-F", FIELDS.join("\t")]);
    const rows = out.split("\n").filter(Boolean).map((l) => l.split("\t"));
    this.panes = new Map(
      rows.filter((r) => r[1]).map(([where, id, status, task]) => [id, { where, status, task: brief(task, 80) }]),
    );
    this.ok = !error;
    if (error === "ENOENT") this.note = "tmux is not installed";
    else if (error) this.note = "tmux is not running";
    else this.note = `${rows.length} ${rows.length === 1 ? "pane" : "panes"}, ${this.panes.size} with Claude Code`;
  }
}
