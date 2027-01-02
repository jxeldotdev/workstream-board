// Finds real keys and passwords in a document, so that the sync holds it. mask.ts hides more than that, on purpose.
import { createHash } from "node:crypto";
import { optional } from "../messages/store.ts";

// The reason names the kind, such as "a key of GitHub". It never has a part of the value.
export type Secret = { reason: string; line: number };
// `released` has the versions that a person allowed.
export type SecretCheck = (text: string, released?: ReadonlySet<string>) => Promise<Secret | null>;
type Found = { reason: string; at: number };

// The hash of a text. To release one version of a file, a person allows its hash.
export const versionOf = (text: string) => createHash("sha256").update(text).digest("hex");

// With this rule, a comment in a document could turn the check off.
const SWITCH = "@secretlint/secretlint-rule-filter-comments";
const HARMLESS = new Set(["AWSAccountID"]);
// Also the ID of an AWS key, and a key of GitHub with a typing error.
const STRICTER: Record<string, object> = {
  "@secretlint/secretlint-rule-aws": { enableIDScanRule: true },
  "@secretlint/secretlint-rule-github": { checkChecksum: false },
};

// Loads the scanner, which npm may have left out. Rejects without it, so that nothing is sent unchecked.
export async function openSecretCheck(): Promise<SecretCheck> {
  const [{ lintSource }, { builtinRules }] = await Promise.all([optional("@secretlint/core"), optional("@secretlint/core/builtin")]);
  const rules = (builtinRules as { meta: { id: string } }[]).filter((rule) => rule.meta.id !== SWITCH).map((rule) => ({ id: rule.meta.id, rule, options: STRICTER[rule.meta.id] ?? {} }));
  const options = { config: { rules }, noPhysicFilePath: true };
  return async (text, released) => {
    if (released?.has(versionOf(text))) return null;
    const source = { filePath: "document.md", ext: ".md", contentType: "text", content: text };
    const { messages } = (await lintSource({ source, options })) as { messages: { ruleId: string; messageId: string; range: [number, number] }[] };
    const known = messages.filter((m) => !HARMLESS.has(m.messageId)).map((m) => ({ reason: reasonOf(m.ruleId), at: m.range[0] }));
    const all = [...known, ...missedBySecretlint(text)].map(({ reason, at }) => ({ reason, line: text.slice(0, at).split("\n").length }));
    // On one line, the more exact kind of secretlint stays first.
    return all.sort((a, b) => a.line - b.line)[0] ?? null;
  };
}

const PASSWORD_IN_ADDRESS = "a password in an address";
const PRIVATE_KEY = "a private key";
const REASONS: Record<string, string> = { basicauth: PASSWORD_IN_ADDRESS, "database-connection-string": PASSWORD_IN_ADDRESS, privatekey: PRIVATE_KEY, age: PRIVATE_KEY };
const NAMES: Record<string, string> = { aws: "AWS", github: "GitHub", gitlab: "GitLab", openai: "OpenAI", npm: "npm", pypi: "PyPI", digitalocean: "DigitalOcean", huggingface: "Hugging Face" };

function reasonOf(ruleId: string): string {
  const name = ruleId.replace(/^.*-rule-/, "");
  return REASONS[name] ?? `a key of ${NAMES[name] ?? name.replace(/(?:^|-)(\w)/g, (_, c: string) => ` ${c.toUpperCase()}`).trim()}`;
}

// Kinds that secretlint does not know, or knows only in their exact length.
const KINDS: [RegExp, string][] = [
  [/(?<![\w-])(?:AIza[\w-]{35}|GOCSPX-[\w-]{20,60}|ya29\.[\w.-]{30,})/g, "a key of Google"],
  [/(?<![\w-])sk-ant-(?=[\w-]{0,40}\d)[\w-]{32,}/g, "a key of Anthropic"],
  [/(?<![\w-])sk-(?:proj|svcacct|admin)-(?=[\w-]{0,40}\d)[\w-]{32,}/g, "a key of OpenAI"],
  [/(?<![\w-])eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{16,}/g, "a signed token (JWT)"],
  [/\bbearer[ \t]+(?=[\w.~+/-]{0,40}\d)(?=[\w.~+/-]{0,40}[a-z])[\w.~+/-]{20,}/gi, "a token after \"Bearer\""],
  [/(?<![\w-])ntn_(?=[a-z]{0,40}\d)[a-z0-9]{30,}/gi, "a key of Notion"],
  // Also when the key is encrypted or its end is missing.
  [/-----BEGIN (?:[A-Z]{2,10} ){0,2}PRIVATE KEY(?: BLOCK)?-----(?:[^-]|-(?!----)){0,400}?[A-Za-z0-9+/]{40}/g, PRIVATE_KEY],
];

const ADDRESS = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{1,30}:\/\/[^\s:/@"'`<>]{0,100}:([^\s/"'`<>]{1,200})@(\[[0-9a-f:]+\]|[^\s/:?,"'`<>)\]]{1,200})/gi;
const NO_REAL_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|host\.docker\.internal|(?:(?:your|my|db)[-_]?)?host(?:name)?)$|(?:^|\.)example\.(?:com|net|org)$|\.(?:example|test|invalid|localhost)$|[${}]|\.\.\.|^\[[^0-9a-f:]/i;

const NAME_OF_SECRET = String.raw`(password|passwd|passphrase|pwd|secret|token|(?:api|access|secret|private|signing|encryption|service|auth|admin)[-_ ]?key)(?:_(?:prod|production|staging|live|dev|test|\d{1,2}))?`;
const VALUE = String.raw`(?:"([^"\n]{6,200})"|'([^'\n]{6,200})'|["'\`*]{0,3}([^\s"'\`,;&|<>]{6,200}))`;
const SETTINGS = [
  // With = or :, such as in an env file, YAML, JSON, the query of an address, or a list with bold names.
  String.raw`(?<![\w-])[\w-]{0,60}?${NAME_OF_SECRET}["'\`*]{0,3}[ \t]{0,3}(?:=(?!=)|:)\*{0,3}[ \t]{0,3}${VALUE}`,
  // The option of a command, such as --password.
  String.raw`(?<![\w-])--[\w-]{0,40}?${NAME_OF_SECRET}[ \t]{1,3}${VALUE}`,
  // Two cells of a table. Each holds only the name or only the value.
  String.raw`\|[ \t]{0,40}["'\`*]{0,3}(?:[\w-]{1,30} ){0,2}[\w-]{0,40}?${NAME_OF_SECRET}["'\`*]{0,3}[ \t]{0,40}\|[ \t]{0,40}${VALUE}["'\`*]{0,3}[ \t]{0,40}\|`,
  // Cloudflare shows the key below its name.
  String.raw`\b(secret access key)\b[*:]{0,3}[ \t]{0,3}(?:\r?\n){1,2}[ \t]{0,3}()()["'\`]?([\da-f]{64})\b`,
].map((rule) => new RegExp(rule, "gi"));

const BASIC = /\bbasic[ \t]{1,3}([a-z0-9+/]{8,400}={0,2})/gi;
// With the rest of the command, where its address is.
const CURL = /\bcurl\b(?:[^\n\\]|\\\r?\n|\\.){0,300}?[ \t](?:-u|--user)[ \t=]{0,3}["']?[^\s:"'`]{0,100}:([^\s"'`]{6,200})/gi;
const HOST = /https?:\/\/(?:[^\s/@"'`]{1,200}@)?(\[[0-9a-f:]+\]|[^\s/:?"'`<>)]{1,200})/i;

const VARIABLE = /^(?:\$[\w{(]|%\w+%?$|[{<[(])|\$\{|\{\{/;
const PLACEHOLDER = /\.\.\.|…|\*{3}|x{3}|redacted|hidden|change[-_]?me|placeholder|example|dummy|your[-_]|^(?:(?:my|the|a|db|user|root|admin|test|postgres|password|passwd|passphrase|pass|pw|pwd|secret|token|key|value)[-_ ]?)+\d{0,3}$/i;
const PATH_OR_CODE = /^[~.]{0,2}\/|:\/\/|^[\w.]+\(|^[a-z_]\w*(?:\.[a-z_]\w*)+$/i;
// Words with a short number, such as "journey-accounts-2" or "e2e_store_names".
const NAME = /^(?:[a-z]{2,}|[a-z]\d[a-z]|v?\d{1,3})(?:[-_](?:[a-z]{2,}|[a-z]\d[a-z]|v?\d{1,3}))+$/i;

function* missedBySecretlint(text: string): Generator<Found> {
  for (const [kind, reason] of KINDS) for (const m of text.matchAll(kind)) yield { reason, at: m.index };
  for (const m of text.matchAll(ADDRESS)) {
    const [, password, host] = m as unknown as [string, string, string];
    if (!NO_REAL_HOST.test(host) && !VARIABLE.test(password) && !PLACEHOLDER.test(password)) yield { reason: PASSWORD_IN_ADDRESS, at: m.index };
  }
  for (const m of text.matchAll(BASIC)) {
    const [, password] = Buffer.from(m[1]!, "base64").toString("latin1").match(/^[\x20-\x7e]*?:([\x20-\x7e]+)$/) ?? [];
    if (password && !PLACEHOLDER.test(password)) yield { reason: 'a password after "Basic"', at: m.index };
  }
  for (const m of text.matchAll(CURL)) {
    const host = `${m[0]} ${text.slice(m.index + m[0].length, m.index + m[0].length + 300).split(/(?<!\\)\r?\n/)[0]}`.match(HOST)?.[1];
    if (!VARIABLE.test(m[1]!) && !PLACEHOLDER.test(m[1]!) && !(host && NO_REAL_HOST.test(host))) yield { reason: "a password in a curl command", at: m.index };
  }
  for (const rule of SETTINGS) for (const m of text.matchAll(rule)) {
    const name = m[1]!.toLowerCase().replace(/^secret (?=access key$)/, "");
    if (isRealValue(m[2] || m[3] || m[4]!, /^pass|^pwd/.test(name))) yield { reason: `a value after "${name}"`, at: m.index };
  }
}

// A person can choose a password of words and a number, or of numbers only. A key is random.
function isRealValue(value: string, isPassword: boolean): boolean {
  if (VARIABLE.test(value) || PLACEHOLDER.test(value) || PATH_OR_CODE.test(value)) return false;
  if (isPassword) return /[\d!@#%^&*$+=?~]/.test(value) || hasMixedCase(value);
  return !/\s/.test(value) && !NAME.test(value) && /[a-z]/i.test(value) && (/\d/.test(value) || hasMixedCase(value));
}

// Random letters change case much more often than the words of a camelCase name.
const hasMixedCase = (value: string) => value.length >= 12 && (value.match(/[a-z][A-Z]|[A-Z][a-z]/g)?.length ?? 0) > value.length / 3;
