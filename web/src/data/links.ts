// A plan or a ticket is text that somebody else may have written. Only these addresses become links.
export function safeUrl(url: string | null | undefined): string | null {
  const s = (url ?? "").trim();
  if (/^#[^\s]/.test(s)) return s;
  try {
    const u = new URL(s);
    return ["http:", "https:", "mailto:"].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}

// The same as TICKET_ID in state.ts, which needs Node, so the page cannot load it. A test compares the two.
export const TICKET_ID = "[A-Za-z]{0,9}\\d{1,6}[A-Za-z]{0,9}";
const TICKET_FILE = new RegExp(`^(tickets/)?(${TICKET_ID})(?:-[^/]*)?\\.md$`);

// `doc` beside a task is the file to open when the plan has no such task, because "v2-design.md" looks like one.
export type PlanTarget = { task: string; doc?: string } | { doc: string };

// "tickets/03-build.md" opens task 03; "research/facts.md" opens that file's tab.
export function planLink(url: string): PlanTarget | null {
  if (/^[a-z][\w+.-]*:|^[/#]/i.test(url)) return null;
  const path = url.split("#")[0]!.replace(/^(?:\.\.?\/)+/, "");
  const [, folder, task] = path.match(TICKET_FILE) ?? [];
  if (task) return folder ? { task } : { task, doc: path };
  return path.endsWith(".md") ? { doc: path } : null;
}

// The command that moves tmux to a session. The name is in quotes, so the shell runs nothing in it.
export const tmuxCommand = (target: string) => `tmux switch-client -t '${target.replaceAll("'", "'\\''")}'`;

// The window already shows the title and the dependencies, so the text starts after them.
export const withoutHead = (md: string) => md.replace(/^\s*# .*\n+/, "").replace(/^\s*Depends on:.*(?:\n|$)/, "").trimStart();

export const shotUrl = (id: string) => `/api/shots/${encodeURIComponent(id)}`;
