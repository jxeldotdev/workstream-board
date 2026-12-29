// Says in plain words what a tool call amounts to. The command, path and output stay out.
import { isGeneric, nameWords } from "./words.ts";

export type Deed = { at: string; what: string; weight: number };
type Doing = Omit<Deed, "at">;

const WINDOW = 5 * 60_000;
// Folders for work that is thrown away. What an agent writes there is no change to the product.
const SCRATCH = /^\/(?:private\/)?(?:tmp|var\/folders)\/|\/(?:scratchpad|scratch|tmp)\//;
const TRYING: Doing = { what: "Trying something out", weight: 1 };
const IMAGE = /\.(?:png|jpe?g|webp|gif)$/i;

const COMMANDS: [RegExp, string, number][] = [
  [/\bgh\s+pr\s+create\b/, "Opening a pull request", 6],
  [/\bgh\s+pr\s+merge\b/, "Merging a pull request", 6],
  [/\bgit\s+(?:-C\s+\S+\s+)?push\b/, "Sending its changes to GitHub", 4],
  [/\bgit\s+(?:-C\s+\S+\s+)?commit\b/, "Saving its changes", 3],
  [/\b(?:terraform|tofu|terragrunt)\s+apply\b/, "Changing the infrastructure", 5],
  [/\b(?:terraform|tofu|terragrunt)\b/, "Checking an infrastructure change", 3],
  [/\b(?:pytest|unittest|vitest|jest|rspec|bats|cargo test|go test|playwright test|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test|node\s+--test)\b/, "Running the tests", 3],
  [/\b(?:playwright|puppeteer|chromium|screenshots?)\b/i, "Looking at the pages in a browser", 3],
  [/\bgh\s+(?:pr|run|api)\b/, "Checking the pull requests", 2],
  [/\b(?:kubectl|helm|argocd|gcloud|aws|docker|ssh)\s/, "Checking the running systems", 2],
  [/\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|ci|add)\b|\b(?:pip3?|uv|brew|apt(?:-get)?)\s+(?:\w+\s+)?install\b/, "Installing what it needs", 2],
  [/\b(?:tsc|eslint|ruff|mypy|shellcheck|make|cargo (?:build|check|clippy)|go (?:build|vet)|vite build|(?:npm|pnpm|yarn|bun)\s+run\s+(?:build|check|lint|typecheck))\b/, "Checking that the code builds", 2],
];
const WRITES = /(?:(?:^|[^>&\d])>{1,2}|\btee\s+(?:-a\s+)?)\s*["']?((?!\/dev\/)[\w./~$-]+\.\w+)|\bsed\s+-i[^\n;&|]*?\s([\w./~-]+\.\w+)\s*(?:$|[;&|\n])/;
const MOVES = /^\s*cd\s+["']?([^\s"';&|]+)/; // the folder that relative paths start in
const TRIES = /\bcurl\b.*\b(?:localhost|127\.0\.0\.1)/;
const LOOKS = /(?:^|[;&|(\n]\s*)(?:cat|sed -n|grep|rg|ls|head|tail|find|wc|awk|git\s+(?:-C\s+\S+\s+)?(?:log|diff|show|status|blame))\b/;

function changing(path: string): Doing {
  const name = path.split(/[\\/]/).at(-1) ?? "";
  const words = nameWords(name);
  const plain = isGeneric(words) || words.length > 32;
  if (IMAGE.test(name)) return { what: "Making pictures", weight: 2 };
  if (SCRATCH.test(path)) return TRYING;
  if (/(?:^|[._-])(?:test|tests|spec)(?:[._-]|$)|\/tests?\//i.test(path)) return { what: "Writing tests", weight: 3 };
  if (/\.(?:md|mdx|txt|rst)$/i.test(name)) return { what: "Writing notes", weight: 3 };
  if (/\.(?:css|scss|less)$/i.test(name)) return { what: "Changing how the pages look", weight: 3 };
  if (/\.(?:tsx|jsx|vue|svelte|astro|html)$/i.test(name)) return { what: plain ? "Changing the pages" : `Changing the ${words.replace(/ page$/, "")} page`, weight: 3 };
  if (/\.(?:tf|tfvars|hcl)$/i.test(name)) return { what: "Changing the infrastructure", weight: 3 };
  if (/\.(?:ya?ml|json|toml|nix|ini|env|conf)$/i.test(name)) return { what: "Changing the settings", weight: 3 };
  return { what: plain ? "Changing the code" : `Changing the ${words.replace(/ code$/, "")} code`, weight: 3 };
}

function command(text: string): Doing {
  const known = COMMANDS.find(([re]) => re.test(text));
  if (known) return { what: known[1], weight: known[2] };
  const wrote = text.match(WRITES);
  const target = wrote?.[1] ?? wrote?.[2];
  if (target) return !target.startsWith("/") && SCRATCH.test(text.match(MOVES)?.[1] ?? "") ? TRYING : changing(target);
  if (TRIES.test(text)) return { what: "Trying the running app", weight: 2 };
  if (LOOKS.test(text)) return { what: "Reading the code", weight: 1 };
  if (/^\s*sleep\b/.test(text)) return { what: "Waiting for something to finish", weight: 1 };
  return { what: "Running a quick check", weight: 1 };
}

export function doing(name: string, input: Record<string, any>): Doing | null {
  const path = String(input.file_path ?? input.notebook_path ?? input.path ?? "");
  if (name === "Bash") return command(String(input.command ?? "").slice(0, 3000));
  if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name)) return changing(path);
  if (["Read", "Grep", "Glob", "LS"].includes(name)) {
    if (IMAGE.test(path)) return { what: "Looking at screenshots", weight: 2 };
    return { what: /\.mdx?$/i.test(path) ? "Reading the notes" : "Reading the code", weight: 1 };
  }
  if (["WebFetch", "WebSearch"].includes(name)) return { what: "Reading about it on the web", weight: 2 };
  if (name === "Agent" || name === "Task") return { what: "Handing work to other agents", weight: 4 };
  const mcp = name.match(/^mcp__(.+?)__/)?.[1];
  if (!mcp) return null;
  if (/playwright|chrome|browser|puppeteer/i.test(mcp)) return { what: "Looking at the pages in a browser", weight: 3 };
  return { what: `Using ${mcp.replace(/^claude_ai_/, "").replaceAll("_", " ")}`, weight: 2 };
}

// What the last minutes of work amount to: the main thing, and a second one when it took about as much.
// It is vague when the agent only read and tried things, which says little about its work.
export function doingNow(deeds: Deed[]): { text: string; at: string; vague: boolean } | null {
  const last = deeds.at(-1);
  if (!last) return null;
  const from = Date.parse(last.at) - WINDOW;
  const sums = new Map<string, number>();
  const recent = deeds.filter((d) => Date.parse(d.at) >= from);
  for (const d of recent) sums.set(d.what, (sums.get(d.what) ?? 0) + d.weight);
  const [first, second] = [...sums].sort((a, b) => b[1] - a[1]);
  if (!first) return null;
  const more = second && second[1] >= first[1] / 2 && !(first[0].startsWith("Changing") && second[0].startsWith("Changing"));
  return { text: more ? `${first[0]} and ${second[0].charAt(0).toLowerCase()}${second[0].slice(1)}` : first[0], at: last.at, vague: recent.every((d) => d.weight === 1) };
}
