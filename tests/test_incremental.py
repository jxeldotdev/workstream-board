import json
import os
import shutil
import time
import unittest

from .case import BoardCase, LEAD, LONER, MAIN, PNG, stamp
from .machines_case import eventually

SERVER = MAIN.parent


class EventSpec(BoardCase):
    """The full check runs every 5 minutes, so what these tests see in time came from a file event."""

    def open(self):
        self.start()
        stream = self.stream()
        self.assertIsNotNone(stream.wait(lambda s: True, 5))
        return stream

    def test_a_changed_ticket_and_picture_show(self):
        stream = self.open()
        before = self.workstreams()["alpha"]["filesStamp"]
        self.append(self.plans / "alpha/tickets/02-second-thing.md", "One more line.")
        self.assertIsNotNone(stream.wait(lambda s: self.workstreams(s)["alpha"]["filesStamp"] != before, 3))
        size = lambda w: PNG + b"\0\0\0\rIHDR" + w.to_bytes(4, "big") + (10).to_bytes(4, "big")
        self.shot.write_bytes(size(321))
        widths = lambda s: {x["width"] for x in s["shots"]}
        self.assertIsNotNone(stream.wait(lambda s: 321 in widths(s), 3), "a picture that was written again")
        folder = self.plans / "alpha/evidence/02"
        folder.mkdir(parents=True)
        (folder / "new.png").write_bytes(size(322))
        self.assertIsNotNone(stream.wait(lambda s: 322 in widths(s), 3), "a picture in a new folder")
        shutil.rmtree(self.plans / "alpha/evidence")
        self.assertIsNotNone(stream.wait(lambda s: 322 not in widths(s), 3), "a picture that was deleted")

    def test_a_new_text_with_the_time_and_size_of_the_old_one_shows(self):
        """The sync gives a file the time that it has on another computer."""
        stream, path = self.open(), self.plans / "alpha/tickets/02-second-thing.md"
        before, old = self.workstreams()["alpha"]["filesStamp"], path.stat()
        (self.dir / "other.md").write_text(path.read_text()[::-1])
        os.utime(self.dir / "other.md", ns=(old.st_mtime_ns, old.st_mtime_ns))
        (self.dir / "other.md").replace(path)
        self.assertEqual((path.stat().st_mtime_ns, path.stat().st_size), (old.st_mtime_ns, old.st_size))
        self.assertIsNotNone(stream.wait(lambda s: self.workstreams(s)["alpha"]["filesStamp"] != before, 3))

    def test_a_plan_comes_and_goes(self):
        stream = self.open()
        folder = self.plans / "gamma"
        folder.mkdir()
        time.sleep(0.6)
        (folder / "STATE.md").write_text((self.plans / "beta/STATE.md").read_text())
        self.assertIsNotNone(stream.wait(lambda s: "gamma" in self.workstreams(s), 3))
        shutil.rmtree(folder)
        self.assertIsNotNone(stream.wait(lambda s: "gamma" not in self.workstreams(s), 3))

    def test_a_session_and_its_subagent_come_and_go(self):
        stream = self.open()
        path = self.session("fresh", self.user("Start here"))
        self.assertIsNotNone(stream.wait(lambda s: "fresh" in self.agents(s), 3))
        sub = self.session("agent-deep", self.user("Help"), folder="-work-loner/fresh/subagents/workflows/one")
        self.assertIsNotNone(stream.wait(lambda s: "deep" in self.agents(s), 3))
        self.append(sub, self.assistant({"type": "text", "text": "The deep work goes on."}))
        self.assertIsNotNone(stream.wait(lambda s: self.agents(s)["deep"]["now"]["detail"] == "The deep work goes on.", 3))
        shutil.rmtree(path.with_suffix(""))
        path.unlink()
        self.assertIsNotNone(stream.wait(lambda s: not {"fresh", "deep"} & set(self.agents(s)), 3))
        self.assertIn(LONER, self.agents())

    def test_copies_of_projects_are_left_out(self):
        app = self.plans / "alpha/app"
        (app / "shots").mkdir(parents=True)
        (app / "package.json").write_text("{}")
        for path in (app / "logo.png", app / "shots/one.png", self.plans / "alpha/dist/two.png", self.plans / "alpha/build/three.png"):
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(PNG + path.name.encode())
        stream = self.open()
        count = lambda s: len([x for x in s["shots"] if x["workstreamId"] == "alpha" and not x["agentId"]])
        self.assertEqual(count(self.get("/api/snapshot")), 2)  # 02-second-thing.png and build/three.png
        (app / "package.json").unlink()
        (self.plans / "alpha/app").rename(self.plans / "alpha/pictures")
        self.assertIsNotNone(stream.wait(lambda s: count(s) == 4, 3), "a folder that is no project any more")


class MissedSpec(BoardCase):
    more_env = {"WORKSTREAM_BOARD_CHECK_SECONDS": "1"}

    def test_a_missed_event_heals(self):
        deaf = self.dir / "deaf.ts"
        deaf.write_text(f'import {{ Watches }} from "{SERVER / "watch.ts"}";\nWatches.prototype.add = () => {{}};')
        self.start(node=("--import", str(deaf)))
        stream = self.stream()
        self.assertIsNotNone(stream.wait(lambda s: True, 5))
        (self.plans / "alpha/shots/late.png").write_bytes(PNG + b"\0\0\0\rIHDR" + (323).to_bytes(4, "big") + (10).to_bytes(4, "big"))
        self.append(self.lead, self.says("Nobody told the board."))
        self.session("quiet", self.user("Start here"))
        seen = lambda s: 323 in {x["width"] for x in s["shots"]} and self.agents(s)[LEAD]["now"]["detail"] == "Nobody told the board." and "quiet" in self.agents(s)
        self.assertIsNotNone(stream.wait(seen, 8))


class SameSpec(BoardCase):
    def test_what_did_not_change_stays_the_same_object(self):
        got = self.node(f"""import {{ appendFileSync, readFileSync, writeFileSync }} from "node:fs";
const {{ Board }} = await import("{SERVER / 'board.ts'}"), {{ parseArgs }} = await import("{SERVER / 'args.ts'}");
const board = new Board(parseArgs(["--plans", "{self.plans}", "--claude", "{self.dir / 'claude'}", "--state", "{self.dir / 'state'}", "--summaries", "off"]));
let changes = 0;
board.on("change", () => changes++);
const a = (await board.refresh()).snapshot, state = "{self.plans}/alpha/STATE.md";
board.built.snapshot = a;
const pause = () => new Promise((r) => setTimeout(r, 400));
const by = (list) => Object.fromEntries(list.map((x) => [x.id, x]));
appendFileSync("{self.lead}", {json.dumps(json.dumps(self.says("Something new.")))} + "\\n");
await pause();
const b = (await board.refresh()).snapshot;
writeFileSync(state, readFileSync(state, "utf8").replace("| building | | |", "| in review | | |"));
await pause();
const c = (await board.refresh()).snapshot, before = changes;
await pause();
await board.refresh();
const same = (x, y, kind) => x[kind].filter((v) => by(y[kind])[v.id] !== v).map((v) => v.id);
const tasks = (s) => by(s.workstreams).alpha.tasks;
console.log(JSON.stringify({{
  agents: same(a, b, "agents"), shots: a.shots === b.shots, beta: by(a.workstreams).beta === by(b.workstreams).beta, tasks: tasks(a) === tasks(b) || tasks(a).filter((t, i) => t !== tasks(b)[i]).map((t) => t.nn),
  later: {{ streams: same(b, c, "workstreams"), tasks: tasks(b).filter((t, i) => t !== tasks(c)[i]).map((t) => t.nn), shots: b.shots === c.shots }}, quiet: changes - before,
}}));
process.exit();""")
        self.assertEqual(got["agents"], [LEAD])
        self.assertEqual((got["shots"], got["beta"], got["quiet"]), (True, True, 0))
        self.assertIn(got["tasks"], (True, []))
        self.assertEqual((got["later"]["streams"], got["later"]["shots"]), (["alpha"], True))
        self.assertIn("02", got["later"]["tasks"])
        self.assertNotIn("01", got["later"]["tasks"])

    def test_a_published_snapshot_never_changes_and_a_recovery_is_told(self):
        got = self.node(f"""import {{ appendFileSync, readFileSync, writeFileSync }} from "node:fs";
const {{ Board }} = await import("{SERVER / 'board.ts'}"), {{ parseArgs }} = await import("{SERVER / 'args.ts'}");
const {{ merge }} = await import("{SERVER / 'merge.ts'}"), {{ wholeOf }} = await import("{SERVER / 'share.ts'}");
const o = parseArgs(["--plans", "{self.plans}", "--claude", "{self.dir / 'claude'}", "--state", "{self.dir / 'state'}", "--summaries", "off"]), board = new Board(o);
const events = [], kept = [];
const freeze = (v) => {{ if (v && typeof v === "object" && !Object.isFrozen(v)) {{ Object.freeze(v); Object.values(v).forEach(freeze); }} }};
board.on("stale", () => events.push("stale"));
board.on("change", () => {{
  const s = board.built.snapshot, whole = wholeOf(board.built, board.plans, o.here);
  events.push("change");
  kept.push([s, JSON.stringify(s)]);
  freeze(s);
  merge([{{ machine: s.machines[0], whole }}], s.machines);
}});
const pause = () => new Promise((r) => setTimeout(r, 400)), state = "{self.plans}/alpha/STATE.md";
await board.refresh();
appendFileSync("{self.lead}", {json.dumps(json.dumps(self.says("Something new.")))} + "\\n");
await pause();
await board.refresh();
writeFileSync(state, readFileSync(state, "utf8").replace("| building | | |", "| in review | | |"));
await pause();
await board.refresh();
await pause();
await board.refresh();
const many = events.length, scan = board.plans.scan, data = () => {{ const {{ at, ...rest }} = board.built.snapshot; return JSON.stringify(rest); }}, before = data();
events.length = 0;
board.plans.scan = () => Promise.reject(new Error("made to fail"));
for (let i = 0; i < 2; i++) await board.refresh().catch(() => {{}});
board.plans.scan = scan;
await board.refresh();
await board.refresh();
console.log(JSON.stringify([many, kept.every(([s, text]) => JSON.stringify(s) === text), events, data() === before]));
process.exit();""")
        self.assertEqual(got, [3, True, ["stale", "change"], True])

    def test_a_quiet_plan_is_not_read_again(self):
        got = self.node(f"""const {{ Plans }} = await import("{SERVER / 'plans.ts'}");
const p = new Plans("{self.plans}");
const first = await p.scan(), alpha = p.plans.get("alpha"), all = p.plans, again = await p.scan();
const image = "{self.shot}", log = "{self.plans}/alpha/run.log";
const known = [p.mark(image, false), p.mark(log, false), p.mark("{self.plans}/alpha/node_modules/x/y.md", true)];
const marked = await p.scan();
p.recheck();
console.log(JSON.stringify([first, again, known, marked, await p.scan(), p.plans === all && p.plans.get("alpha") === alpha]));""")
        self.assertEqual(got, [True, False, [True, False, False], False, False, True])


class KeptSpec(BoardCase):
    """What the board keeps for its next start."""

    def saved(self, name):
        return self.dir / ".local/state/workstream-board" / name

    def again(self, server):
        server.kill()
        server.wait()
        return self.start()

    def states(self, snapshot):
        return {p["state"] for w in snapshot["workstreams"] for p in w["prs"]}

    def test_a_merged_pull_request_is_not_asked_again(self):
        self.gh(merged_at="2026-01-02T00:00:00Z", checks="success", review="APPROVED")
        first = self.start()
        self.assertIsNotNone(self.stream().wait(lambda s: self.states(s) == {"merged"}, 5))
        self.assertTrue(eventually(lambda: self.saved("pull-requests.json").exists(), 3))
        asked = len(self.gh_calls())
        self.assertEqual(self.saved("pull-requests.json").stat().st_mode & 0o077, 0)
        self.again(first)
        stream = self.stream()
        self.assertIsNotNone(stream.wait(lambda s: self.states(s) == {"merged"}, 5))
        stream.wait(lambda s: False, 6)
        self.assertEqual(len(self.gh_calls()), asked)

    def test_an_open_pull_request_is_asked_again_and_a_closed_one_after_a_day(self):
        for state, more in (("open", 1), ("closed", 0)):
            with self.subTest(state):
                shutil.rmtree(self.dir / ".local", ignore_errors=True)
                self.gh(state=state)
                first = self.start()
                self.assertIsNotNone(self.stream().wait(lambda s: self.states(s) == {state}, 5))
                path = self.saved("pull-requests.json")
                self.assertTrue(eventually(path.exists, 3))
                kept = json.loads(path.read_text())
                for p in kept["prs"]:
                    p["due"] -= 120_000  # as if two minutes went by
                first.kill()
                first.wait()
                path.write_text(json.dumps(kept))
                asked = len(self.gh_calls())
                self.start()
                stream = self.stream()
                self.assertIsNotNone(stream.wait(lambda s: self.states(s) == {state}, 5))
                stream.wait(lambda s: False, 3)
                self.assertEqual(len(self.gh_calls()) - asked, more)

    def test_nothing_asks_github_without_a_page(self):
        self.gh()
        self.start()
        self.append(self.plans / "alpha/STATE.md", "")
        self.append(self.lead, self.says("Work goes on."))
        time.sleep(6)
        self.assertEqual(self.gh_calls(), [])
        self.assertIsNotNone(self.stream().wait(lambda s: self.states(s) == {"open"}, 6))

    def test_one_pull_request_that_is_gone_does_not_hide_the_others(self):
        got = self.node(f"""const {{ GitHub, pullRequest }} = await import("{SERVER / 'github.ts'}");
const {{ chmodSync, writeFileSync }} = await import("node:fs");
const page = {{ pageInfo: {{ hasNextPage: false, endCursor: null }}, nodes: [] }};
const pull = (contexts) => ({{ title: "T", state: "OPEN", isDraft: true, headRefName: "x", createdAt: null, updatedAt: null, mergedAt: null, reviews: page, commits: {{ nodes: [{{ commit: {{ statusCheckRollup: contexts && {{ contexts }} }} }}] }} }});
const checks = (...nodes) => pull({{ ...page, nodes }});
const answer = {{ data: {{ p0: {{ pullRequest: null }}, p1: {{ pullRequest: pull(null) }}, p2: {{ pullRequest: pull(null) }}, p3: {{ pullRequest: checks({{ state: "SUCCESS" }}, {{ status: "IN_PROGRESS", conclusion: null }}) }}, p4: {{ pullRequest: checks({{ state: "PENDING" }}, {{ status: "COMPLETED", conclusion: "TIMED_OUT" }}) }}, p5: {{ pullRequest: checks({{ state: "SUCCESS" }}, {{ status: "COMPLETED", conclusion: "SKIPPED" }}) }} }},
  errors: [{{ type: "NOT_FOUND", path: ["p0", "pullRequest"] }}, {{ type: "FORBIDDEN", path: ["p2", "pullRequest", "commits", "nodes", 0, "commit", "statusCheckRollup"] }}] }};
writeFileSync("{self.bin}/gh", "#!/bin/sh\\ncat <<'END'\\n" + JSON.stringify(answer) + "\\nEND\\nexit 1\\n");
chmodSync("{self.bin}/gh", 0o755);
process.env.PATH = "{self.bin}:" + process.env.PATH;
const g = new GitHub("{self.dir}/state", () => true, () => {{}}), list = [0, 1, 2, 3, 4, 5].map((n) => pullRequest("https://github.com/a/b/pull/" + (n + 1)));
g.want(list);
await new Promise((r) => setTimeout(r, 700));
console.log(JSON.stringify([list.map((p) => g.get(p)).map((p) => [p.state, p.checks]), g.ok, g.note]));""")
        self.assertEqual(got, [[["unknown", "unknown"], ["draft", "none"], ["draft", "unknown"], ["draft", "pending"], ["draft", "failing"], ["draft", "passing"]], False, "gh cannot see one of the pull requests"])

    def big(self, name, ticket):
        """A transcript whose order for a ticket is in the part that the first read leaves out."""
        fill = "".join(json.dumps(self.says("x" * 4000, cwd="/work/loner", timestamp=stamp(-900 + n // 100))) + "\n" for n in range(2300))
        order = self.user(f"Build {self.plans}/alpha/tickets/{ticket}.md with the password: hunter2hunter2", -950)
        path = self.session(name, self.user("Start", -1000))
        with path.open("a") as f:
            f.write(fill[: len(fill) // 8].rpartition("\n")[0] + "\n" + json.dumps(order) + "\n" + fill)
        return path

    def test_a_second_start_does_not_read_a_transcript_again(self):
        path = self.big("large", "03-third-thing")
        task = lambda: self.agents()["large"]["taskId"]
        first = self.start()
        self.assertTrue(eventually(lambda: task() == "alpha/03", 10))
        kept = self.saved("transcripts-plans.json")
        self.assertTrue(eventually(kept.exists, 3))
        self.assertNotIn("hunter2", kept.read_text())
        self.assertNotIn("Build", kept.read_text())
        spans = self.agents()["large"]["spans"]
        self.append(path, self.assistant({"type": "text", "text": "It grew."}, at=-1))
        first.kill()
        first.wait()
        # The first answer comes before a part that was left out is read, so the task can come only from the saved file.
        self.start()
        agent = self.agents()["large"]
        self.assertEqual((agent["taskId"], agent["now"]["detail"]), ("alpha/03", "It grew."))
        self.assertEqual([s["from"] for s in agent["spans"]][: len(spans)], [s["from"] for s in spans])

    def test_a_transcript_that_was_replaced_is_read_again(self):
        path = self.big("large", "03-third-thing")
        first = self.start()
        self.assertTrue(eventually(lambda: self.agents()["large"]["taskId"] == "alpha/03", 10))
        self.assertTrue(eventually(self.saved("transcripts-plans.json").exists, 3))
        first.kill()
        first.wait()
        path.rename(self.dir / "old.jsonl")
        self.big("large", "04-fourth-thing")
        self.start()
        self.assertIsNone(self.agents()["large"]["taskId"])
        self.assertTrue(eventually(lambda: self.agents()["large"]["taskId"] == "alpha/04", 10))

    def test_a_broken_saved_file_is_ignored(self):
        self.gh()
        folder = self.saved("x").parent
        folder.mkdir(parents=True)
        for text in ("{half", '{"version":99,"prs":[],"gaps":[]}', '{"version":1,"prs":[{"pr":7},null],"gaps":[null,{"path":3}]}'):
            with self.subTest(text):
                for name in ("pull-requests.json", "transcripts-plans.json"):
                    (folder / name).write_text(text)
                server = self.start()
                self.assertIsNotNone(self.stream().wait(lambda s: self.states(s) == {"open"}, 6))
                server.kill()
                server.wait()

    def test_fewer_times_give_the_same_spans(self):
        got = self.node(f"""const {{ thin }} = await import("{SERVER / 'gaps.ts'}"), {{ Spans }} = await import("{SERVER / 'spans.ts'}");
let seed = 7, at = 1_700_000_000_000, worst = 0, same = true;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let round = 0; round < 200; round++) {{
  const times = Array.from({{ length: 300 }}, (_, i) => ({{ at: (at += Math.ceil(random() ** 6 * 900_000)), offset: i }}));
  const spans = (list) => {{ const s = new Spans(); for (const t of list) s.work(t.at); return JSON.stringify(s.list("idle", at, at)); }};
  same &&= spans(times) === spans(thin(times));
  worst = Math.max(worst, thin(times).length);
}}
console.log(JSON.stringify([same, worst < 300]));""")
        self.assertEqual(got, [True, True])


if __name__ == "__main__":
    unittest.main()
