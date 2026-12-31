// Hides values that look like tokens, keys or passwords, and shortens text.
const HIDDEN = "[hidden]";

// A value in quotes, with its spaces. The quotes can be escaped, and the end can be cut off. It can be hidden already.
const QUOTED = String.raw`\[hidden\]|"(?:[^"\\\n]|\\.)*(?:"|$|(?=\n))|\\+"(?:[^"\\\n]|\\[^"\n])*(?:\\+"|$|(?=\n))|'[^'\n]*(?:'|$|(?=\n))`;
const VALUE = `(?:${QUOTED}|[^\\s"']+)`;
// The rest of one command, also over lines that end in a backslash.
const REST = String.raw`(?:[^\n]|\\\n){0,400}?`;
const COMPOUND = "(?:client|app|api|shared|webhook|consumer|access|private|signing|master|session|auth|refresh|bearer|bot)[-_]?(?:secret|key|token)";
const mixed = (s: string) => /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s);

// An AWS secret key is 40 characters and can hold slashes. Git hashes and most paths have no capitals, so they stay.
const AWS_SECRET = /(?:(?<![A-Za-z0-9/+])|(?<=\\[nrt]))[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+])/g;
const hideAwsSecrets = (lines: string) => lines.replace(AWS_SECRET, (word) => (/[a-z]/.test(word) && /[A-Z]/.test(word) ? HIDDEN : word));

type Rule = [RegExp, string | ((...m: string[]) => string)];

const RULES: Rule[] = [
  // Each line with an AWS key ID, and the line after it. It must run before the rule that hides the ID.
  [/^[^\n]*(?:AKIA|ASIA)[A-Z0-9]{16}[^\n]*(?:\n[^\n]*(?:AKIA|ASIA)[A-Z0-9]{16}[^\n]*)*(?:\n[^\n]*)?/gm, hideAwsSecrets],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN],
  // A header with its value in quotes, such as JSON, or a list of such values.
  [new RegExp(`\\b((?:(?:proxy-)?authorization\\\\*["']?\\s*[:=]|(?:set-)?cookie\\\\*["']?\\s*:)\\s*)(?:\\[\\s*(?:(?:${QUOTED})[\\s,]*)+|${QUOTED})`, "gi"), `$1${HIDDEN}`],
  [/\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|token|digest|api-?key)\s+)?[^\s"',;]+/gi, `$1${HIDDEN}`],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, `$1 ${HIDDEN}`],
  [/\b((?:set-)?cookie\s*:\s*)(?:[^\n"']|(?<==)"[^"\n]*"?)+/gi, `$1${HIDDEN}`],
  // Headers such as X-Api-Key. Their value is a secret also when it is a plain word.
  [new RegExp(`\\b(x-(?:[a-z0-9]{1,30}-){0,4}(?:api-?key|key|token|secret|signature|password)\\\\*["']?\\s*[:=]\\s*)${VALUE}`, "gi"), `$1${HIDDEN}`],
  [/(:\/\/)(?:[^\s/@:]*:[^\s/]+|[^\s/@:]{20,})@/g, `$1${HIDDEN}@`],
  [/\bAGE-SECRET-KEY-[A-Z0-9-]{8,}/gi, HIDDEN],
  // user:password after -u, as in curl.
  [/((?:^|\s)(?:-[a-z]{0,8}u|--user|--proxy-user)[ \t=]*(\\*["'])[^\s:"'\\]+:)(?:(?!\2)[^\n])+/gi, `$1${HIDDEN}`],
  [/((?:^|\s)(?:-[a-z]{0,8}u|--user|--proxy-user)[ \t=]*[^\s:"'\\]+:)(?!\/\/)[^\s"']+/gi, `$1${HIDDEN}`],
  [new RegExp(`(\\bsshpass(?:\\s+-(?:[ev]|P\\s*\\S+))*\\s+-p[ \\t]*)${VALUE}`, "g"), `$1${HIDDEN}`],
  [new RegExp(`(\\b(?:mysql|mariadb)\\w*(?:-\\w+)?\\s${REST}(?<=\\s)-p)(?!assword)${VALUE}`, "g"), `$1${HIDDEN}`],
  [new RegExp(`(\\bredis-cli\\s${REST}(?<=\\s)(?:-a|--pass)\\s+)${VALUE}`, "g"), `$1${HIDDEN}`],
  // .netrc, then .pgpass (host:port:database:user:password).
  [new RegExp(`(\\b(?:machine|login|account)\\s+\\S+\\s+password\\s+)${VALUE}`, "gi"), `$1${HIDDEN}`],
  [/((?:^|[\s"'`])[^\s:"'`]+:(?:\d{4,5}|\*):[^\s:"']+:[^\s:"']+:)[^\s"']+/g, `$1${HIDDEN}`],
  [/(hooks\.slack\.com\/(?:services|workflows|triggers)\/|discord(?:app)?\.com\/api\/webhooks\/)[^\s"'<>)]+/gi, `$1${HIDDEN}`],
  [/((?:[?&;]|\\u0026)(?:[\w-]{0,40}-)?(?:sig|signature)=)[^\s&"'<>\\]+/gi, `$1${HIDDEN}`],
  // A plain hex key looks like a commit hash, so only the words before it tell them apart.
  [
    /((?:key|token|secret|password|passwd|credential)s?\b(?:(?!commit|sha|rev|hash)[^\n]){0,20}?(?:[:=][ \t]*\r?\n\s*)?)\b(?:[0-9a-f]{40}|[0-9a-f]{32})\b(?:[,\s]+(?:[0-9a-f]{40}|[0-9a-f]{32})\b)*/gi,
    `$1${HIDDEN}`,
  ],
  [/(\bauth["']?\s*[:=]\s*["']?)(?:[0-9a-f]{40}|[0-9a-f]{32})\b/gi, `$1${HIDDEN}`],
  [/\bwhsec_[A-Za-z0-9+/=_-]{8,}/g, HIDDEN],
  [/\bvercel_blob_rw_[A-Za-z0-9_-]{8,}/g, HIDDEN],
  // A line such as API_KEY=... in an env file, also after a line number or "export".
  [/((?:^|[^A-Za-z0-9_])[A-Z0-9_]{0,60}?(?:KEY|TOKEN|SECRET|PASS|PASSWORD|PASSWD|PASSPHRASE|PWD|AUTH|CREDENTIAL|PAT|DSN|COOKIE|SALT|SIGNATURE)S?\d*(?:_[A-Z0-9_]{0,60})?\s*=(?!=)\s*)("[^"\n]*"?|'[^'\n]*'?|[^\s"']+)/g, `$1${HIDDEN}`],
  [/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/g, HIDDEN],
  [/\bgh[pousr]_[A-Za-z0-9]{16,}/g, HIDDEN],
  [/\b(?:github_pat|glpat|xox[abeoprs]|npm|dop_v1|hf|lin_api|ntn|secret)[-_][A-Za-z0-9_-]{16,}/g, HIDDEN],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, HIDDEN],
  [/\bAIza[A-Za-z0-9_-]{30,}/g, HIDDEN],
  [/\bya29\.[A-Za-z0-9._-]{16,}/g, HIDDEN],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g, HIDDEN],
  [new RegExp(`((?:password|passwd|passphrase|pwd)\\\\*["']?\\s*[:=]\\s*)(?:${QUOTED}|[^\\s"']+)`, "gi"), `$1${HIDDEN}`],
  // "pass: x", but not a count such as "all tests pass: 1200" or "pass: 12, fail: 0".
  [
    new RegExp(`((?<!\\b(?:tests?|checks?|suites?|specs?|cases?|all|they|both|must|should|to|will|not|\\d+)\\s{1,3})(?:(?<![A-Za-z])(?:pass|Pass)|(?<=[a-z0-9])Pass)\\\\*["']?\\s*[:=](?!=)\\s*)(?!\\d{1,3}(?![^\\s,;)|]))${VALUE}`, "g"),
    `$1${HIDDEN}`,
  ],
  [new RegExp(`(--(?:password|passwd|token|secret|api-key|auth)[ =])${VALUE}`, "gi"), `$1${HIDDEN}`],
  [
    new RegExp(`((?:token|secret|api[-_]?key|access[-_]?key|private[-_]?key|secret[-_]?key|signature|credentials?)\\\\*["']?\\s*[:=]\\s*)(${QUOTED}|[^\\s"',;&]{8,})`, "gi"),
    (all, name, value) => (/:["']?\s+["']?$/.test(name) && /^[a-z-]+[.)]?$/.test(value) ? all : `${name}${HIDDEN}`),
  ],
  // The same names with a value of less than 8 characters.
  [
    new RegExp(`((?:${COMPOUND}\\\\*["']?\\s*[:=]|\\bsecret=|[?&]token=)\\s*)([^\\s"',;&[({]{1,7})(?![^\\s"',;&)}])`, "gi"),
    (all, name, value) => (/:["']?\s+["']?$/.test(name) && /^[a-z-]+[.)]?$/.test(value) ? all : `${name}${HIDDEN}`),
  ],
];

// Any long word that looks random. An address or a branch name can hold such a word, so these do not run on them.
const RANDOM: Rule[] = [
  [/^[ \t]*(?:\d+[\t→:-][ \t]*)?[A-Za-z0-9+/]{40,}={0,2}[ \t]*$/gm, (all) => (mixed(all) ? HIDDEN : all)],
  [/\b[0-9a-f]{41,}\b/gi, HIDDEN],
  [/[A-Za-z0-9_+=-]{32,}/g, (all) => (mixed(all) ? HIDDEN : all)],
];

const apply = (rules: Rule[], text: string) => rules.reduce((out, [re, to]) => out.replace(re, to as string), text);
export const mask = (text: string) => apply(RANDOM, apply(RULES, text));

// Masks and shortens a longer text and keeps its lines. `clean` runs before the mask.
export function clip(text: string, max: number, clean = (part: string, _cut: boolean) => part): { text: string; cut: boolean } {
  const cut = text.length > max;
  let out = mask(clean(text.slice(0, max), cut));
  if (cut) {
    // The last word can be the first half of a secret that no longer looks like one.
    const space = out.search(/\s\S{0,1000}$/);
    out = out.slice(0, space === -1 ? -1000 : space);
  }
  return { text: out, cut };
}

export function brief(text: unknown, max = 160): string {
  if (typeof text !== "string") return "";
  // Mask before the cut, because half a token no longer looks like one.
  const line = mask(text.slice(0, max + 400)).replace(/[\s\p{Cc}]+/gu, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

const RAW = new Set(["id", "entryId", "nn", "key", "at", "workstreamId", "taskId", "agentId", "parentId", "shotId", "agentIds", "shotIds", "prKeys", "blockedBy"]);
// Addresses and names, which must stay whole to work. Secrets of a known shape are still hidden in them.
const EXACT = new Set(["url", "branch", "slug", "file", "made", "runs", "delegates", "prs"]);
const seen = { all: new Map<string, string>(), exact: new Map<string, string>() };

function memo(text: string, exact: boolean): string {
  if (text.length < 8) return text;
  const known = exact ? seen.exact : seen.all;
  let out = known.get(text);
  if (out === undefined) {
    if (known.size > 20_000) known.clear();
    known.set(text, (out = exact ? apply(RULES, text) : mask(text)));
  }
  return out;
}

// Masks every string in a value, except the fields that hold ids.
export function maskDeep<T>(value: T, exact = false): T {
  if (typeof value === "string") return memo(value, exact) as T;
  if (Array.isArray(value)) return value.map((v) => maskDeep(v, exact)) as T;
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, RAW.has(k) ? v : maskDeep(v, EXACT.has(k))])) as T;
}
