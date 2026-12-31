import json
import os
import re
import subprocess
import unittest

from .case import DEMO, NODE, stamp
from .machines_case import eventually
from .test_messages_api import MessagesCase


class DemoSpec(MessagesCase):
    """The demo world: seven small plans and one with 60 tasks."""

    def test_demo_world_loads(self):
        world = self.dir / "demo"
        made = subprocess.run([NODE, str(DEMO), str(world)], capture_output=True, text=True)
        self.assertEqual(made.returncode, 0, made.stderr)
        self.start_demo(world)
        snapshot = self.get("/api/snapshot")
        planned = [w for w in snapshot["workstreams"] if w["kind"] == "plan"]
        self.assertEqual((len(planned), sum(len(w["tasks"]) for w in planned)), (8, 104))
        agents = [a for a in snapshot["agents"] if not a["cwd"] or a["cwd"].startswith("/home/demo/")]
        self.assertEqual(len(agents), 28)
        self.assertEqual({a["account"]["name"] for a in agents}, {"default", "work", "personal"})
        self.assertTrue(all(a["account"]["email"] for a in agents))
        spans = [s for a in agents for s in a["spans"]]
        self.assertLess(min(s["from"] for s in spans), stamp(-60 * 3600))
        self.assertEqual({(s["kind"], s["to"] is None) for s in spans}, {(k, o) for k in ("working", "waiting") for o in (True, False)})
        self.assertTrue(all(t["changes"][-1]["state"] == t["state"] for w in planned for t in w["tasks"] if t["changes"]))
        self.assertEqual(self.request("/api/agents/broken01/output")[0], 422)
        pages = [self.output(a["id"], "?limit=100") for a in agents if a["id"] != "broken01"]
        entries = [e for p in pages for e in p["entries"]]
        self.assertEqual(({e["ok"] for e in entries}, {e["cut"] for e in entries}, {p["gap"] for p in pages}), ({True, False, None}, {True, False}, {True, False}))
        self.assertNotIn("made-up", json.dumps(entries))
        self.assertEqual({a["status"] for a in agents}, {"working", "waiting", "idle", "done", "stale"})
        self.assertEqual([p for w in planned for p in w["problems"]], [])
        names = [(a["workstreamId"], a["short"]) for a in agents]
        self.assertEqual(len(set(names)), len(names))
        self.assertTrue(all(1 <= len(short.split()) <= 2 for _, short in names), names)
        by_id = self.workstreams(snapshot)
        self.assertEqual({i: w["partOf"] for i, w in by_id.items() if w["partOf"]}, {"quick-refunds": "checkout-rewrite"})
        self.assertTrue(all(by_id[i]["now"] for i in ("checkout-rewrite", "forgiving-search", "image-costs", "quick-refunds")))
        self.assertTrue(by_id["cluster-upgrade"]["needsYou"])
        stuck = by_id["quick-refunds"]
        self.assertEqual((stuck["needsYou"], [t["nn"] for t in stuck["tasks"] if t["state"] == "blocked"]), ([], ["02"]))
        self.assertTrue(all(a["question"] for a in agents if a["status"] == "waiting"))
        self.assertIn("Approve the plan", [a["text"] for w in planned for a in w["needsYou"]])
        self.assertEqual({(s["width"], s["height"]) for s in snapshot["shots"] if s["workstreamId"] in {w["id"] for w in planned}}, {(960, 600)})
        shot = next(s for s in snapshot["shots"] if s["agentId"])
        self.assertEqual(self.request(f"/api/shots/{shot['id']}")[0], 200)

    def test_the_demo_knows_the_state_of_its_pull_requests(self):
        world = self.dir / "demo"
        made = subprocess.run([NODE, str(DEMO), str(world)], capture_output=True, text=True)
        self.assertEqual(made.returncode, 0, made.stderr)
        self.bin = world / "bin"
        self.start_demo(world)
        found = lambda s: [p for w in s["workstreams"] for p in w["prs"]]
        known = lambda s: found(s) and all("unknown" not in (p["state"], p["checks"], p["review"]) for p in found(s))
        snapshot = self.stream().wait(known, 10)
        self.assertIsNotNone(snapshot, "a pull request has no known state")
        self.assertEqual({p["state"] for p in found(snapshot)}, {"draft", "open", "merged"})

    def test_sixty_tasks_still_update_within_two_seconds(self):
        world = self.dir / "demo"
        made = subprocess.run([NODE, str(DEMO), str(world)], capture_output=True, text=True)
        self.assertEqual(made.returncode, 0, made.stderr)
        self.start_demo(world)
        stream = self.stream()
        first = stream.wait(lambda s: True, 5)
        big = self.workstreams(first)["library-app"]
        numbers = [t["nn"] for t in big["tasks"]]
        self.assertEqual((len(numbers), len(big["stages"]), len(big["agentIds"]), big["problems"]), (60, 6, 11, []))
        self.assertEqual({t["state"] for t in big["tasks"]}, {"main", "stage", "building", "review", "ready", "waiting", "blocked"})
        self.assertEqual(len([w for w in first["workstreams"] if w["kind"] == "plan"]), 8)
        # Every dependency points to an earlier task, so the graph has no loop.
        self.assertTrue(all(d["nn"] < t["nn"] for t in big["tasks"] for d in t["deps"]))

        state = self.plans / "library-app/STATE.md"
        rows = state.read_text().split("\n")
        at = next(i for i, row in enumerate(rows) if row.startswith("| 60 |"))
        self.assertIn("| not started |", rows[at])
        rows[at] = rows[at].replace("| not started |", "| in review |")
        state.write_text("\n".join(rows))
        last = lambda s: self.workstreams(s)["library-app"]["tasks"][-1]["state"]
        self.assertIsNotNone(stream.wait(lambda s: last(s) == "review", 2), "no change arrived")
        # A snapshot of this size fills the stream, and new feed items still arrive.
        worker = next((world / ".claude/projects").rglob("agent-lib01.jsonl"))
        self.append(worker, self.says("The map works offline."))
        self.assertEqual([f["detail"] for f in stream.news.get(timeout=2)], ["The map works offline."])


class DemoOptionsSpec(MessagesCase):
    def test_a_smaller_plan_and_a_wrong_size(self):
        world = self.dir / "demo"
        made = subprocess.run([NODE, str(DEMO), str(world), "--tasks", "10"], capture_output=True, text=True)
        self.assertEqual(made.returncode, 0, made.stderr)
        self.assertEqual(len(list((world / "plans/library-app/tickets").iterdir())), 10)
        self.assertEqual(len(list((world / "plans").iterdir())), 8)
        self.assertEqual(subprocess.run([NODE, str(DEMO), str(world), "--port", "x"], capture_output=True).returncode, 2)
        for size in ("9", "61", "many"):
            wrong = subprocess.run([NODE, str(DEMO), str(world), "--tasks", size], capture_output=True, text=True)
            self.assertEqual(wrong.returncode, 2, size)


# Runs the live demo without its pauses, and prints the plan and its pull requests after each move of a task.
FAST = """import { readdirSync, readFileSync } from "node:fs";
const root = process.argv[2];
globalThis.setInterval = (tick) => {
  const show = () => {
    const rows = readFileSync(root + "/plans/library-app/STATE.md", "utf8").split("\\n").filter((l) => /^\\| \\d\\d \\|/.test(l)).map((l) => l.split("|").map((x) => x.trim()));
    const prs = readdirSync(root + "/gh").filter((f) => f.includes("city-library")).map((f) => {
      const { state, isDraft, commits } = JSON.parse(readFileSync(root + "/gh/" + f, "utf8"));
      return [f, state, isDraft, commits.nodes[0].commit.statusCheckRollup.contexts.nodes[0].status];
    });
    console.log(JSON.stringify({ tasks: rows.map((c) => ({ nn: c[1], deps: c[4].match(/\\d+/g) ?? [], state: c[6] })), prs }));
  };
  show();
  for (let n = 1; n <= 1600; n++) { tick(); if (n % 8 === 0) show(); }
  process.exit(0);
};"""


class LiveDemoSpec(MessagesCase):
    def test_a_task_waits_for_its_dependencies_and_a_finished_plan_starts_again(self):
        early = self.dir / "fast.mjs"
        early.write_text(FAST)
        for size in ("10", "20", "60"):
            with self.subTest(size=size):
                made = subprocess.run([NODE, "--import", str(early), str(DEMO), str(self.dir / size), "--live", "--tasks", size], capture_output=True, text=True)
                self.assertEqual(made.returncode, 0, made.stderr)
                seen = [json.loads(line) for line in made.stdout.splitlines() if line.startswith("{")]
                restarts = 0
                for before, after in zip(seen, seen[1:]):
                    was = {t["nn"]: t["state"] for t in before["tasks"]}
                    if all(s.startswith("merged") for s in was.values()):
                        restarts += 1
                        self.assertEqual(after, seen[0])
                        continue
                    for t in after["tasks"]:
                        if t["state"] == "building" != was[t["nn"]]:
                            self.assertEqual([d for d in t["deps"] if not was[d].startswith("merged")], [], t)
                        self.assertFalse(was[t["nn"]].startswith("merged") and not t["state"].startswith("merged"), f"{t} went back too early")
                self.assertGreater(restarts, 0)

    def test_an_agent_asks_and_goes_on_after_the_answer(self):
        """The demo as a visitor runs it, with the address of real messages in the environment."""
        real = self.dir / "real.db"
        demo = subprocess.Popen([NODE, str(DEMO), str(self.dir / "demo"), "--show", "--live", "--port", "0"], env={**os.environ, "BOARD_MESSAGES": f"sqlite:{real}"}, stdout=subprocess.PIPE, text=True)
        self.addCleanup(demo.stdout.close)
        self.addCleanup(demo.wait)
        self.addCleanup(demo.terminate)
        self.port = next(int(m[1]) for line in demo.stdout if (m := re.match(r"Workstream board: http://127\.0\.0\.1:(\d+)$", line)))
        events = lambda: self.get("/api/messages")["events"]
        closed = lambda: {e["decision"] for e in events() if e["type"] in ("answer", "withdrawn")}
        first = [e for e in events() if e["type"] == "decision" and e["id"] not in closed()]
        self.assertEqual([bool(d["brief"]["waits"]) for d in first], [True, False, False])
        asked = eventually(lambda: next((e for e in events() if e["type"] == "decision" and "wallets" in e["title"]), None), 20)
        self.assertIsNone(asked["brief"]["waits"])
        for decision, key, text in ((asked, "b", ""), (first[0], "a", "")):
            self.assertEqual(self.post({"type": "answer", "thread": decision["thread"], "decision": decision["id"], "key": key, "text": text})[0], 201)
        for decision, words in ((asked, "I change course"), (first[0], "500,000 copies are gone")):
            after = lambda: next((e for e in events() if e["type"] == "message" and e["thread"] == decision["thread"] and words in e["text"]), None)
            self.assertEqual(eventually(after, 20)["by"], decision["by"])
        self.assertEqual(self.post({"type": "message", "thread": asked["thread"], "text": "Good work."})[0], 201)
        self.assertTrue(eventually(lambda: "agent of the demo" in events()[-1].get("text", ""), 20))
        self.assertFalse(real.exists())


if __name__ == "__main__":
    unittest.main()
