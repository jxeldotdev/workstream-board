// The invented output of tool calls in the demo.
type Random = () => number;
const NAMES = ["cart", "address", "payment", "summary", "search", "index", "badge", "image", "date", "queue"];

function code(random: Random): string {
  const n = Math.floor(random() * NAMES.length);
  const name = NAMES[n];
  return [
    `import { read, save } from "./store";`, "", `export type ${name[0].toUpperCase()}${name.slice(1)} = { id: string; at: number; ready: boolean };`, "",
    `// Keeps the ${name} while the person types.`, `export async function keep(id: string, value: unknown) {`,
    `  const old = await read(id);`, `  if (old === value) return false;`, `  await save(id, value);`, `  return true;`, `}`,
  ].map((line, i) => `${String(i + 1).padStart(6)}\t${line}`).join("\n");
}

const tests = (random: Random) =>
  `${NAMES.slice(0, 5).map((n) => ` ✓ tests/${n}.test.ts (${2 + Math.floor(random() * 9)} tests) ${10 + Math.floor(random() * 90)}ms`).join("\n")}\n\n Test Files  5 passed (5)\n      Tests  31 passed (31)\n   Duration  1.84s`;

const FAILED: Record<string, string> = {
  "npm test": "Exit code 1\n ✗ tests/address.test.ts > keeps the text after a failed request\n   AssertionError: expected '' to be '12 Harbour Street'\n     at tests/address.test.ts:41:23\n\n Test Files  1 failed | 4 passed (5)\n      Tests  1 failed | 30 passed (31)",
  "npm run build": "Exit code 2\nsrc/page.tsx:88:14 - error TS2322: Type 'string | null' is not assignable to type 'string'.\n\nFound 1 error in src/page.tsx:88",
  "npx playwright test": "Exit code 1\n  1) phone.spec.ts:12:1 > the pay button is on the screen at 390 px\n\n    Error: Timed out 5000ms waiting for expect(locator).toBeInViewport()",
};

// What a tool answers. About one command in five fails.
export function outputOf(name: string, input: Record<string, string>, random: Random): { text: string; failed: boolean } {
  const bad = FAILED[input.command];
  if (bad && random() < 0.2) return { text: bad, failed: true };
  if (name === "Read") return { text: code(random), failed: false };
  if (name === "Grep") return { text: NAMES.slice(0, 4).map((n, i) => `src/hooks/${n}.ts:${7 + i * 5}:export function useDraft${n}()`).join("\n"), failed: false };
  if (name === "Edit" || name === "Write") return { text: `The file ${input.file_path} has been updated.`, failed: false };
  if (name === "WebFetch") return { text: "The page explains how a container query reads the width of its parent, with three examples.", failed: false };
  if (input.command === "npm run build") return { text: "vite building for production\n✓ 214 modules transformed\ndist/index.html   0.9 kB\ndist/app.js     182.4 kB │ gzip: 58.1 kB\n✓ built in 1.32s", failed: false };
  return { text: tests(random), failed: false };
}

// Longer than the board shows at once.
export const longLog = () =>
  Array.from({ length: 900 }, (_, i) => `[${String(i + 1).padStart(3, "0")}] ${NAMES[i % 10]}: checked ${40 + ((i * 7) % 60)} records, ${i % 13 ? "no problem" : "1 record repaired"}`).join("\n");

// Invented values that show how the board hides a secret.
export const ENV = ["SHOP_URL=http://localhost:4000", "SHOP_API_KEY=made-up-key-for-the-demo", "DATABASE_URL=postgres://demo:made-up-password@localhost:5432/shop", "FEATURE_ONE_PAGE=true"].join("\n");
