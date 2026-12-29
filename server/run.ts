import { execFile } from "node:child_process";

type Ran = { error: string | null; out: string; err: string };

// Runs a program and never throws. `error` is its exit code, or the reason that it did not run.
export function run(command: string, args: string[], timeout = 3000): Promise<Ran> {
  return new Promise((done) => {
    execFile(command, args, { timeout, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" }, (error, out, err) =>
      done({ error: error ? String(error.code ?? error.signal ?? "failed") : null, out, err }),
    );
  });
}
