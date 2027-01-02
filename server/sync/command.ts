// `workstream-board sync`: syncs the plans folder without a board, and asks the sync of this computer for what a person wants.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { bucketAddress } from "../address.ts";
import { hostOf, openBucket } from "../bucket.ts";
import { mask } from "../mask.ts";
import { messagesIn, stateFolder, storeAddress } from "../messages/store.ts";
import { planBytes, Plans } from "../plans.ts";
import { isDeletion, openControls, type Controls } from "./base.ts";
import { openPicturesFor, openSyncFor, syncFolder } from "./board.ts";
import { DiskError } from "./disk.ts";
import { lookAtMemory } from "./picture-memory.ts";
import { picturesLeft, previewPictures, type PictureSource } from "./pictures.ts";
import { identityOf, previewSync } from "./preview.ts";
import { openSecretCheck } from "./secrets.ts";
import type { Held, SyncStatus } from "./types.ts";

const LOOK = 200; // milliseconds between two looks at the mode, shorter than the sync waits after a change
const LONGEST_STOP = 3000; // milliseconds for the files that are synced right now
const LONGEST_TURN = 120_000; // milliseconds that --once waits for another process that syncs
const LEFT = 3; // the exit code of --once when something stayed behind
const SHORT = 12; // characters of a version that a person types
const EXAMPLE = "s3://my-bucket/board?endpoint=https://<account id>.r2.cloudflarestorage.com";
const me = `${process.env.BOARD_COMMAND || "workstream-board"} sync`;
const board = process.env.BOARD_COMMAND || "workstream-board";

const HELP = `Sync the plans in ~/.agents/plans with a bucket, such as one of Cloudflare R2, in both directions.
In remote mode the board does this by itself. This command is for a computer without a board, and to steer the sync.

  ${me} --dry-run
        Say what would be sent and what is held. It sends and changes nothing.
  ${me} [--yes]
        Sync until you press Ctrl C, or until the board goes to local mode. The first time it shows what goes where, and asks. --yes is the answer of a script.
  ${me} --once
        Sync until nothing is left to do, and end. Exit code 0: all documents and pictures of the plans are in the bucket, or only the documents with --pictures off.
        Exit code ${LEFT}: something stayed behind, and it lists what. Do not throw a computer away until this gives 0.
  ${me} status [--json]
        Show the state, what is held and why, and what changed on both sides.
  ${me} pause | resume
        Stop the sync for now, also the one of the board, or go on.
  ${me} release [--version <version>] <plan>/<file>
        Let one version of a held file leave this computer. First it shows what you agree to.
  ${me} confirm-deletions [--version <version>] [<plan>]
        When many files vanish at once, here or in the bucket, the other side keeps them until you confirm. First it shows which files.
  ${me} keep-deletions [--version <version>] [<plan>]
        The other answer to the same list: files that are gone here come back, and files that another computer deleted stay and go to the bucket again.
  ${me} trash [--json] [<plan> or <plan>/<file>]
        List the texts that the sync replaced or removed in the last 30 days.
  ${me} put-back <number>
        Write one of them to its place again.
A name that starts with "-" goes after "--", such as: ${me} trash -- -late/plan.md

--pictures off leaves out the pictures of the plans. Nobody can check the text in a picture for secrets. It deletes none that are in the bucket.
A picture that the board does not show any more leaves the bucket after 30 days. For that, a key of Amazon also needs s3:DeleteObject.
--bucket <address> is the bucket, such as "${EXAMPLE}". Without it, it is the one of the board.
Who has the key of the bucket can read everything in it, change and remove plans on each computer that syncs, and write messages and answers in your name. So give it only to computers that you trust as much as this one.
CLAUDE.md, CLAUDE.local.md, AGENTS.md and GEMINI.md never sync, because agents take them as instructions.
The keys come from ~/.config/workstream-board/r2.env, or from AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY in the environment.
To let the board sync: ${board} --mode remote --bucket <address>. To stop it: ${board} --mode local. Neither deletes anything.
Only the person decides about release, confirm-deletions and keep-deletions. An agent asks first: ${board} msg ask --help
Exit codes: 0 good, 1 failed or not synced, 2 refused, and the error says what to write, ${LEFT} for --once when something stayed behind.`;

// A call that cannot work as it is written. The text says what to write.
class Refused extends Error {}

type Flags = { yes?: boolean; messages?: string; bucket?: string; pictures?: string; once?: boolean; "dry-run"?: boolean; version?: string; json?: boolean; help?: boolean };

const plans = join(homedir(), ".agents/plans"), state = stateFolder(), folder = syncFolder(state);
const told = join(folder, "told"); // the last bucket for which the person saw what goes there, and agreed
const say = (...lines: string[]) => console.log(lines.join("\n"));
// A name on disk can hold signs that change what a terminal shows.
const shown = (text: string) => text.replace(/\p{Cc}/gu, "?");
const nameOf = ({ plan, path }: { plan: string; path: string }) => shown(path ? `${plan}/${path}` : plan);
// The last word of a command. After "--", a name that starts with "-" is no option.
const asWord = (name: string) => `${name.startsWith("-") ? "-- " : ""}'${name.replaceAll("'", `'\\''`)}'`;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const when = (at: string) => `${at.slice(0, 16).replace("T", " ")} UTC`;
const withoutQuery = (address: string) => address.replace(/\?.*$/, "");
const placeOf = (bucket: string) => `${withoutQuery(bucket)} on ${hostOf(bucket, "the plans")}`;

async function withControls<T>(work: (controls: Controls) => T | Promise<T>): Promise<T> {
  const controls = await openControls(folder);
  try {
    return await work(controls);
  } finally {
    controls.close();
  }
}

// `ofBoard` is the bucket of the board in remote mode, or empty.
function chooseBucket(ofBoard: string, { bucket }: Flags): string {
  if (bucket === undefined) {
    if (ofBoard) return ofBoard;
    throw new Refused(`The mode of this computer is local, so nothing is sent. Give the bucket: ${me} --bucket "${EXAMPLE}"\nOr let the board sync: ${board} --mode remote --bucket "..."`);
  }
  try {
    bucketAddress(bucket);
  } catch (error) {
    throw new Refused((error as Error).message);
  }
  if (ofBoard && bucket !== ofBoard) throw new Refused(`The board of this computer syncs with another bucket, ${placeOf(ofBoard)}. To change it: ${board} --mode remote --bucket "..."`);
  return bucket;
}

// ---- What a person reads

function heldLines(held: Held[]): string[] {
  const deletions = held.filter(isDeletion);
  return [
    ...held.filter((h) => !isDeletion(h)).map((h) => `  ${nameOf(h)}${h.line === null ? "" : `, line ${h.line}`}: ${shown(h.why)}`),
    ...(deletions.length ? [`  ${count(deletions.length, "deletion")} in ${[...new Set(deletions.map((h) => shown(h.plan)))].join(", ")}: waiting until you confirm. See: ${me} confirm-deletions. To keep the files: ${me} keep-deletions`] : []),
  ];
}

const IN_WORDS: Record<SyncStatus["state"], string> = {
  starting: "The sync begins",
  syncing: "Syncing",
  synced: "Synced",
  paused: `Paused. To go on: ${me} resume`,
  failing: "Not synced",
};

function summary({ state: now, lastError, held, conflicts }: SyncStatus): string {
  const more = [...(held.length ? [`${held.length} held`] : []), ...(conflicts.length ? [`${count(conflicts.length, "file")} changed on both sides`] : [])];
  // Never "synced" while something is not.
  if (now === "synced" && more.length) return `Not all of it is synced: ${more.join(", ")}. See: ${me} status`;
  return `${IN_WORDS[now]}${now === "failing" && lastError ? `: ${shown(mask(lastError))}` : ""}${more.length ? `. ${more.join(", ")}. See: ${me} status` : ""}`;
}

// Plans as the board shows them, for a computer where no board reads them.
function pictureSource(): PictureSource {
  const shown = new Plans(plans);
  return {
    plans: async () => {
      shown.recheck();
      await shown.scan();
      return shown.ok ? shown.plans : null;
    },
    read: planBytes,
  };
}

const isHere = (path: string) => {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return true; // it cannot be read, so it may be there
  }
};

// Says how it went, and gives the exit code. Who throws the computer away after a 0 must lose nothing.
async function result(status: SyncStatus, source: PictureSource | null, didPicturesFail = false): Promise<number> {
  if (status.state !== "synced") return say(summary(status)), 1;
  const waiting = source && !didPicturesFail ? await picturesLeft({ state: folder, source }) : 0;
  const memory = source ? await lookAtMemory(folder) : null, unfit = memory?.status().unfit ?? [];
  memory?.close();
  // What nobody needs to solve counts only when this computer has it.
  const held = status.held.filter((h) => h.needsYou || isHere(join(plans, h.plan, h.path)));
  const left = [
    ...heldLines(held),
    ...status.conflicts.map((c) => `  ${nameOf(c)}: it changed on both sides, and the other text is only in ${shown(`${c.plan}/${c.copy}`)}`),
    ...unfit.map((p) => `  ${shown(`${p.plan}/${p.name}`)}: this picture cannot go. ${shown(p.why)}`),
  ];
  if (!left.length && didPicturesFail) return say("The documents are synced, and the pictures are not."), 1;
  if (!left.length && !waiting) return say(source ? "Synced" : "Synced, without the pictures, as you chose"), 0;
  say(
    "Not all of it is synced. Do not throw this computer away yet.",
    ...(left.length ? ["This is not in the bucket, or waits for you:", ...left] : []),
    ...(didPicturesFail ? ["The pictures are not synced. Run this again."] : []),
    ...(waiting ? [`${count(waiting, "picture")} did not go to the bucket yet. Run this again.`] : []),
    `When it is solved, run this again until it says "Synced". To see more: ${me} status`,
  );
  return left.length ? LEFT : 1;
}

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${Math.round(bytes / 1024 / 1024)} MB`);

async function pictureLines(bucket: string, hasPictures: boolean): Promise<string[]> {
  if (!hasPictures) return ["  No pictures, as you chose. To send them too: --pictures on"];
  const p = await previewPictures({ state: folder, bucket: await openBucket(bucket, "the pictures"), source: pictureSource() });
  if (!p.count) return ["  0 pictures to send"];
  return [
    `  ${count(p.count, "picture")} of ${count(p.plans, "plan")} to send, ${p.isCompressed ? `about ${size(p.estimate)} after compression (${size(p.bytes)} on disk)` : `about ${size(p.estimate)}, not compressed, because the package sharp is missing`}`,
    "    Nobody can check the text in a picture for secrets. To leave pictures out: --pictures off",
  ];
}

async function showPreview(bucket: string, hasPictures: boolean): Promise<void> {
  const p = await previewSync({ plans, state: folder, bucket: await openBucket(bucket, "the plans"), secretIn: await openSecretCheck() });
  const pictures = await pictureLines(bucket, hasPictures);
  const inPlans = new Set(p.send.map((name) => name.split("/")[0])).size;
  say(
    `What a sync does now with the bucket ${placeOf(bucket)}:`,
    `  ${count(p.send.length, "document")}${p.send.length ? ` of ${count(inPlans, "plan")}` : ""} to send, ${Math.ceil(p.bytes / 1024)} KB`,
    ...pictures,
    ...(p.fetch.length ? [`  ${count(p.fetch.length, "document")} to bring here from the bucket`] : []),
    ...(p.merge.length ? [`  ${count(p.merge.length, "document")} to merge, because both sides have another text. Each of them can leave a copy in the folder conflicts of its plan, for you to check`] : []),
    ...(p.deleteHere.length ? [`  ${p.deleteHere.length} to move to the trash here, because they were deleted on another computer. More than 20 wait until you confirm`] : []),
    ...(p.deleteThere.length ? [`  ${p.deleteThere.length} to delete in the bucket, because they are gone here. A whole plan, or more than 20, waits until you confirm`] : []),
    `  ${p.held.length} held${p.held.length ? ", so both sides stay as they are:" : ""}`,
    ...heldLines(p.held).map((line) => `  ${line}`),
    ...(p.held.some((h) => h.reason === "secret") ? [`  If one of them holds no secret, see after the first sync: ${me} release <plan>/<file>`] : []),
  );
}

// Agents write their messages with `msg`, which asks no sync. So say when they stay on this computer.
function tellMessages(bucket: string): void {
  const wanted = messagesIn(bucket), now = storeAddress();
  if (/^(?:sqlite|files):/.test(now)) say(`What agents write here with "msg" stays on this computer. To keep it in the bucket, set this for the agents: BOARD_MESSAGES="${wanted}"`);
}

// ---- The sync itself

// Shows what goes where, and asks. Only then something may leave this computer.
async function agree(bucket: string, hasPictures: boolean, { yes }: Flags, tellMore: () => void): Promise<void> {
  await showPreview(bucket, hasPictures);
  tellMore();
  say("Who has the key of this bucket can read all of it, change your plans, and answer your agents in your name.");
  if (yes) return;
  const again = "To agree without a question, such as in a script, add --yes.";
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Refused(`Nothing was sent, because nobody can answer here. ${again}`);
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((done) => {
    ask.once("close", () => done("")); // Ctrl C or Ctrl D
    void ask.question("Begin to sync? Write yes: ").then(done, () => done(""));
  });
  ask.close();
  if (!/^y(?:es)?$/i.test(answer.trim())) throw new Refused("Nothing was sent.");
}

// The bucket of the board in remote mode, or null in local mode. bin/workstream-board writes this file.
function bucketOfBoard(): string | null {
  const lines = (readOr(join(state, "options")) ?? "").split("\n");
  return lines.includes("mode remote") ? (lines.find((l) => l.startsWith("bucket "))?.slice("bucket ".length) ?? null) : null;
}

// Calls `stop` when the person puts the board in local mode, or gives it another bucket.
function watchMode(bucket: string, ofBoard: string, stop: (why: string) => void): () => void {
  let wasRemote = ofBoard !== "", wrong = 0;
  const timer = setInterval(() => {
    const now = bucketOfBoard();
    wasRemote ||= now === bucket;
    // Two looks, because the file can be half written.
    wrong = now === bucket || (now === null && !wasRemote) ? 0 : wrong + 1;
    if (wrong < 2) return;
    clearInterval(timer);
    stop(now === null ? "The mode of this computer is local now, so the sync ends." : "The board of this computer syncs with another bucket now, so this sync ends.");
  }, LOOK);
  return () => clearInterval(timer);
}

// Another process does the sync, so this one waits for a whole turn of it. Null when that process ended.
async function waitForOther(bucket: string, source: PictureSource | null): Promise<number | null> {
  say("Another process of this computer does the sync, such as the board. This waits until it looked at everything.");
  const end = performance.now() + LONGEST_TURN, isLate = () => performance.now() > end;
  const late = () => (say(`It did not finish in ${LONGEST_TURN / 60_000} minutes, so it is not known whether all is synced. See: ${me} status`), 1);
  return withControls(async (controls) => {
    const waitTurn = async (): Promise<"done" | "ended" | "late"> => {
      const turn = controls.askTurn();
      while (controls.turnsDone() < turn) {
        if (!controls.isRunning()) return "ended";
        if (isLate()) return "late";
        await sleep(LOOK);
      }
      return "done";
    };
    let turn = await waitTurn();
    if (turn === "done" && controls.status().state === "synced") {
      const id = await identityOf(await openBucket(bucket, "the plans"));
      if (!id || !controls.isOf(id, plans)) throw new Refused("The other process syncs with another bucket, so nothing went to this one. Stop it first.");
      while (source && (await picturesLeft({ state: folder, source })) && !isLate() && controls.isRunning()) await sleep(1000);
      if (source) turn = await waitTurn(); // a document can change while the pictures go
    }
    return turn === "ended" ? null : turn === "late" ? late() : result(controls.status(), source);
  });
}

async function sync(bucket: string, ofBoard: string, hasPictures: boolean, { once, yes }: Flags): Promise<number> {
  const what = hasPictures ? `${bucket}\nwith pictures` : bucket;
  if (!ofBoard && readOr(told) !== what) {
    await agree(bucket, hasPictures, { yes }, () => tellMessages(bucket));
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(told, what, { mode: 0o600 });
  }
  const source = hasPictures ? pictureSource() : null;
  const isElsewhere = await withControls((c) => c.isRunning());
  if (once && isElsewhere) {
    const code = await waitForOther(bucket, source);
    if (code !== null) return code;
  }
  let last = "";
  const tell = (status: SyncStatus) => {
    const line = summary(status);
    if (line !== last && !once) say(`${new Date().toTimeString().slice(0, 8)} ${line}`);
    last = line;
  };
  const running = await openSyncFor({ plans, state, bucket }, tell);
  const pictures = source ? await openPicturesFor({ state, bucket }, running, source, { onError: (error) => say(`The pictures are not synced: ${shown(mask(error))}`) }) : null;
  let isStopped = false;
  let unwatch = () => {};
  const end = new Promise<void>((done) => {
    unwatch = watchMode(bucket, ofBoard, (why) => {
      say(why);
      isStopped = true;
      setTimeout(() => process.exit(once ? 1 : 0), LONGEST_STOP).unref();
      done();
    });
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, () => {
        if (isStopped) process.exit(1);
        isStopped = true;
        setTimeout(() => process.exit(1), LONGEST_STOP).unref();
        done();
      });
    }
  });
  if (once) {
    const stop = async () => {
      await pictures?.stop();
      await running.stop();
    };
    void end.then(stop);
    let status = await running.once(), didPicturesFail = false;
    const isMine = running.isMine();
    if (pictures && status.state === "synced" && isMine && !isStopped) {
      await pictures.once().catch(() => (didPicturesFail = true)); // onError said why
      if (!isStopped) status = await running.once(); // a document can change while the pictures go
    }
    unwatch();
    if (isStopped) return say("Stopped before the end, so it is not known whether all is synced."), 1;
    await stop();
    if (!isMine) return (await waitForOther(bucket, source)) ?? (say("Not synced, because another process began to sync and ended. Run this again."), 1);
    return result(status, source, didPicturesFail);
  }
  if (isElsewhere) say("Another process of this computer does the sync, such as the board. This one takes over when that one ends.");
  running.start();
  pictures?.start();
  await end;
  unwatch();
  await pictures?.stop();
  await running.stop();
  return 0;
}

function readOr(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

// ---- What a person asks of it. Each gives the exit code.

async function showStatus(ofBoard: string, { json, bucket: given }: Flags): Promise<number> {
  const memory = await lookAtMemory(folder), pictures = memory?.status() ?? null;
  memory?.close();
  const bucket = ofBoard || given || readOr(told)?.split("\n")[0] || null;
  return withControls((controls) => {
    const status = controls.status(), isRunning = controls.isRunning();
    if (json) return say(JSON.stringify({ mode: ofBoard ? "remote" : "local", running: isRunning, bucket: bucket && withoutQuery(bucket), host: bucket && hostOf(bucket, "the plans"), ...status, pictures })), 0;
    const secrets = status.held.filter((h) => h.reason === "secret"), yours = status.held.filter((h) => h.needsYou), others = status.held.filter((h) => !h.needsYou);
    const isPart = status.state === "synced" && status.held.length + status.conflicts.length > 0;
    say(
      isRunning ? (isPart ? "Synced, but not what is named below" : summary({ ...status, held: [], conflicts: [] })) : `No process does the sync now.${status.state === "paused" ? ` It is paused. To go on: ${me} resume` : ""}${ofBoard ? "" : " The mode of the board is local."}`,
      ...(bucket ? [`The bucket: ${placeOf(bucket)}`] : []),
      `Last synced: ${status.lastSync ? when(status.lastSync) : "never"}`,
      ...(!isRunning && status.lastError ? [`The last error: ${shown(mask(status.lastError))}`] : []),
      ...(pictures ? [`Pictures of this computer in the bucket: ${pictures.sent}`] : []),
      ...(pictures?.error ? [`The pictures are not synced: ${shown(mask(pictures.error))}`] : []),
      ...(pictures?.unfit.length ? ["These pictures do not go to the bucket:", ...pictures.unfit.map((p) => `  ${shown(`${p.plan}/${p.name}`)}: ${shown(p.why)}`)] : []),
      ...(yours.length ? ["Held, so both sides stay as they are:", ...heldLines(yours)] : []),
      ...(others.length ? ["These never sync, and you need to do nothing:", ...heldLines(others)] : []),
      ...(secrets.length ? [`To let one of them leave: ${me} release <plan>/<file>`] : []),
      ...(status.conflicts.length ? ["Changed on both sides. The text of the bucket is in the file, and yours is in the copy:", ...status.conflicts.map((c) => `  ${nameOf(c)}: ${shown(`${c.plan}/${c.copy}`)}`)] : []),
    );
    return 0;
  });
}

// Short enough to type, and long enough that no other text has it by chance.
const isVersion = (given: string, version: string) => given.length >= SHORT && version.startsWith(given.toLowerCase());

const release = (name: string, { version }: Flags) => withControls((controls) => {
  const held = controls.status().held.find((h) => h.reason === "secret" && nameOf(h) === name);
  if (!held?.version) throw new Refused(`${shown(name)} is not held for a secret. See: ${me} status`);
  const about = [
    `${name}, line ${held.line}: ${shown(held.why)}`,
    `Look at the whole file first: ${shown(join(plans, held.plan, held.path))}`,
    "If you agree, all of this version goes to the bucket, where every computer with the key can read it. Only the first find is named here, and there can be more. A later version is checked again.",
    `To agree: ${me} release --version ${held.version.slice(0, SHORT)} ${asWord(name)}`,
  ];
  if (version === undefined) return say(...about), 0;
  if (!isVersion(version, held.version)) throw new Refused(["This is not the version that is held now, so nothing was released.", ...about].join("\n"));
  if (!controls.release(held.plan, held.path, held.version)) throw new Refused("The file changed a moment ago, so nothing was released. Look again.");
  return say(`Released. ${next(controls)}`), 0;
});

const next = (controls: Controls) => (controls.isRunning() ? "The sync takes it in a few seconds." : `No process does the sync now, so it goes with the next one: ${me} --once`);

// Both answers to the deletions that wait, each for the same list.
const answerDeletions = (verb: "confirm-deletions" | "keep-deletions", plan: string | undefined, { version }: Flags) => withControls((controls) => {
  const held = controls.status().held.filter((h) => isDeletion(h) && (plan === undefined || h.plan === plan));
  if (!held.length) return say("No deletion waits for you."), 0;
  // One version for the list, so that a file that is added to it later is not answered unseen.
  const now = createHash("sha256").update(JSON.stringify(held.map((h) => [h.plan, h.path, h.version]).sort())).digest("hex");
  const gone = held.filter((h) => h.reason === "deletion"), there = held.filter((h) => h.reason === "deletion there");
  const isKeep = verb === "keep-deletions", of = plan === undefined ? "" : ` ${asWord(shown(plan))}`;
  const about = [
    ...(gone.length ? [`${count(gone.length, "document is", "documents are")} gone from this computer, and still in the bucket:`, ...gone.map((h) => `  ${nameOf(h)}`), isKeep ? "If you agree, they come back to this computer." : "If you agree, they are deleted in the bucket, and every other computer moves its own to its trash."] : []),
    ...(there.length ? [`${count(there.length, "document was", "documents were")} deleted in the bucket, and ${there.length === 1 ? "is" : "are"} still on this computer:`, ...there.map((h) => `  ${nameOf(h)}`), isKeep ? "If you agree, they stay here and go to the bucket again, and so to every other computer." : "If you agree, they move to the trash here for 30 days."] : []),
    `To agree: ${me} ${verb} --version ${now.slice(0, SHORT)}${of}`,
    isKeep ? `To delete them instead: ${me} confirm-deletions${of}` : `To keep them instead: ${me} keep-deletions${of}`,
  ];
  if (version === undefined) return say(...about), 0;
  if (!isVersion(version, now)) throw new Refused(["This is not the list that waits now, so nothing was changed.", ...about].join("\n"));
  if (isKeep) return say(`${count(controls.keepDeletions(held), "document")} to keep. ${next(controls)}`), 0;
  return say(`Confirmed ${count(controls.confirmDeletions(held), "deletion")}. ${next(controls)}`), 0;
});

const showTrash = (of: string | undefined, { json }: Flags) => withControls((controls) => {
  const slash = of?.indexOf("/") ?? -1;
  const copies = of === undefined ? controls.listTrash() : slash < 0 ? controls.listTrash(of) : controls.listTrash(of.slice(0, slash), of.slice(slash + 1));
  if (json) return say(JSON.stringify(copies)), 0;
  if (!copies.length) return say("The trash has nothing of this. It keeps what the sync replaced or removed in the last 30 days."), 0;
  say(...copies.map((c) => `${c.id}  ${when(c.at)}  ${nameOf(c)}, ${count(c.size, "byte")}. ${shown(c.why)}${c.fault ? `\n    It could not be put back: ${shown(c.fault)}` : ""}`), `To write one to its place again: ${me} put-back <number>`);
  return 0;
});

const putBack = (given: string) => withControls(async (controls) => {
  const id = Number(given), copy = controls.listTrash().find((c) => c.id === id);
  if (!/^\d+$/.test(given) || !copy) throw new Refused(`The trash has no number ${shown(given)}. See: ${me} trash`);
  const done = await controls.putBack(id);
  if (done === "gone") throw new Refused(`The trash has no number ${id} any more. See: ${me} trash`);
  if (done === "done") say(`${nameOf(copy)} is back. What was there before is in the trash.`);
  else say(`${nameOf(copy)} comes back with the next turn of the sync, in a few seconds if it runs. If not, this says why: ${me} trash ${asWord(nameOf(copy))}`);
  return 0;
});

const setPause = (isPaused: boolean) => withControls((controls) => {
  if (isPaused) controls.pause();
  else controls.resume();
  return say(isPaused ? `Paused, also after a restart. Nothing is sent or brought here. To go on: ${me} resume` : `The sync goes on.${controls.isRunning() ? "" : " No process does it now."}`), 0;
});

// ---- The call

async function main([ofBoard = "", ...argv]: string[]): Promise<number> {
  let flags: Flags, words: string[];
  try {
    const no = { type: "boolean" } as const, text = { type: "string" } as const;
    ({ values: flags, positionals: words } = parseArgs({ args: argv, allowPositionals: true, options: { bucket: text, pictures: text, once: no, yes: no, messages: text, "dry-run": no, version: text, json: no, help: { ...no, short: "h" } } }));
  } catch (error) {
    throw new Refused(`${(error as Error).message.split(". ")[0]}\nSee: ${me} --help`);
  }
  if (flags.pictures !== undefined && !/^(?:on|off)$/.test(flags.pictures)) throw new Refused(`--pictures is on or off. See: ${me} --help`);
  const hasPictures = flags.pictures !== "off";
  if (flags.help || words[0] === "help") return say(HELP), 0;
  const [verb, ...more] = words;
  const takes = (least: number, most: number) => {
    if (more.length < least || more.length > most) throw new Refused(`${verb} takes ${most === 0 ? "nothing more" : least === most ? "one name or number" : "at most one name"}. See: ${me} --help`);
  };
  if (verb !== undefined && (flags.once || flags["dry-run"])) throw new Refused(`--once and --dry-run go without another word. See: ${me} --help`);
  if (flags.version !== undefined && !["release", "confirm-deletions", "keep-deletions"].includes(verb ?? "")) throw new Refused(`--version is only for release, confirm-deletions and keep-deletions. See: ${me} --help`);
  switch (verb) {
    case undefined: {
      const bucket = chooseBucket(ofBoard, flags);
      if (!flags["dry-run"]) return sync(bucket, ofBoard, hasPictures, flags);
      await showPreview(bucket, hasPictures);
      return 0;
    }
    // For bin/workstream-board, before the board begins with a bucket. --messages is where the messages are then.
    case "agree": {
      const bucket = chooseBucket(ofBoard, flags);
      await agree(bucket, hasPictures, flags, () => say(flags.messages === messagesIn(bucket) ? "The messages and answers on the board go to this bucket too." : "The messages on the board do not go to this bucket, as you chose."));
      return 0;
    }
    case "status": return takes(0, 0), showStatus(ofBoard, flags);
    case "pause": case "resume": return takes(0, 0), setPause(verb === "pause");
    case "release": return takes(1, 1), release(more[0]!, flags);
    case "confirm-deletions": case "keep-deletions": return takes(0, 1), answerDeletions(verb, more[0], flags);
    case "trash": return takes(0, 1), showTrash(more[0], flags);
    case "put-back": return takes(1, 1), putBack(more[0]!);
    default: throw new Refused(`There is no "${shown(verb).slice(0, 40)}". See: ${me} --help`);
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(error instanceof Refused ? message : error instanceof DiskError ? `It was not put back: ${message}` : `The plans are not synced: ${shown(mask(message))}`);
  process.exitCode = error instanceof Refused ? 2 : 1;
}
