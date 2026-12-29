// Asks a small model through the local `claude`, with the login of an agent. It never gets a tool.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const MAX_REPLY = 1024 * 1024;
const ARGS = [
  "-p", "--model", "haiku", "--no-session-persistence", "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands",
  "--max-budget-usd", "0.05", "--output-format", "json",
];
// Set by a Claude session that started the server. They would tie the call to that session.
const FROM_SESSION = ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_PID", "CLAUDE_EFFORT"];

// Would send the call to another account or through a proxy, instead of the agent's own login.
const OTHER_LOGIN = /^(?:ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_)/;

export class Missing extends Error {}
export class LoggedOut extends Error {}

export type Prompt = { text: string; schema: string; rules: string };
export type Reply = { value: unknown; dollars: number };

export class SmallModel {
  folder: string; // where `claude` runs; it stays empty
  #seconds: number;
  #children = new Set<ReturnType<typeof spawn>>();

  constructor(folder: string, seconds: number) {
    this.folder = folder;
    this.#seconds = seconds;
    process.on("exit", () => this.#children.forEach((c) => c.kill("SIGKILL")));
  }

  ask({ text, schema, rules }: Prompt, login: string): Promise<Reply> {
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    const cloud = process.env.CLAUDE_CODE_REMOTE === "true"; // there the login itself comes from these
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !FROM_SESSION.includes(k) && (cloud || !OTHER_LOGIN.test(k))));
    if (resolve(login) === join(homedir(), ".claude")) delete env.CLAUDE_CONFIG_DIR;
    else env.CLAUDE_CONFIG_DIR = login;
    return new Promise((done, fail) => {
      const child = spawn("claude", [...ARGS, "--json-schema", schema, "--system-prompt", rules], { cwd: this.folder, env, stdio: ["pipe", "pipe", "ignore"] });
      this.#children.add(child);
      const stop = () => {
        child.kill("SIGKILL");
        child.stdout.destroy(); // a program that it started can still hold the pipe open
      };
      const timer = setTimeout(stop, this.#seconds * 1000);
      let out = "";
      child.stdout.setEncoding("utf8").on("data", (part) => {
        out += part;
        if (out.length > MAX_REPLY) stop();
      });
      child.on("error", (error: NodeJS.ErrnoException) => fail(error.code === "ENOENT" ? new Missing() : error));
      child.on("close", () => {
        clearTimeout(timer);
        this.#children.delete(child);
        try {
          const reply = JSON.parse(out);
          if (reply.is_error) return fail(/log ?in|api key|authenticat|oauth/i.test(String(reply.result)) ? new LoggedOut() : new Error("failed"));
          done({ value: reply.structured_output, dollars: Number(reply.total_cost_usd) || 0 });
        } catch (error) {
          fail(error);
        }
      });
      child.stdin.on("error", () => {});
      child.stdin.end(text);
    });
  }
}
