import json
import os
import re
import shutil
import socket
import time
import unittest

from .case import BRANCHED, LEAD, PNG, stamp
from .machines_case import WORKER, MachinesCase, eventually


class MachinesSpec(MachinesCase):
    """What the board shows of two machines."""

    def test_agents_of_both_machines_show_with_their_machine(self):
        self.pair()
        snapshot = self.joined()
        agents = self.agents(snapshot)
        self.assertEqual({agents["here-1"]["machine"], agents[f"mac~{LEAD}"]["machine"]}, {"desktop", "mac"})
        self.assertEqual(agents["mac~worker1"]["parentId"], f"mac~{LEAD}")
        self.assertEqual(agents["mac~worker1"]["taskId"], "alpha/02")
        self.assertEqual([(m["name"], m["kind"], m["ok"]) for m in snapshot["machines"]], [("desktop", "here", True), ("mac", "computer", True)])
        task = next(t for t in self.workstreams(snapshot)["alpha"]["tasks"] if t["nn"] == "02")
        self.assertEqual(set(task["agentIds"]), {"mac~worker1", f"mac~{BRANCHED}"})
        self.assertNotIn("own", snapshot)

    def test_a_changed_document_still_counts_with_two_machines(self):
        def change(here, far):
            for root in (here, far):
                for path in (root / "plans/beta").rglob("*"):
                    os.utime(path, (1_700_000_000,) * 2)
                (root / "plans/beta/plan.md").write_text("# Beta\n")
                os.utime(root / "plans/beta/plan.md", (1_700_600_000,) * 2)

        self.pair(change=change)
        beta = self.workstreams(self.joined())["beta"]
        self.assertEqual((beta["planAt"][:10], beta["updatedAt"][:10]), ("2023-11-14", "2023-11-21"))

    def test_the_plan_whose_state_file_changed_last_wins(self):
        def change(here, far):
            state = far / "plans/alpha/STATE.md"
            state.write_text(state.read_text().replace("Second entry.", "Newest entry."))
            self.set_time(far, 200)
            (far / "plans/alpha/plan.md").write_text("# From the Mac\n")
            # The same folder name with another title is another plan.
            other = far / "plans/beta/STATE.md"
            other.parent.mkdir(exist_ok=True)
            other.write_text(re.sub(r"^# .*", "# Another plan", state.read_text(), count=1))
            mine = here / "plans/beta/STATE.md"
            mine.parent.mkdir(exist_ok=True)
            mine.write_text(re.sub(r"^# .*", "# My plan", state.read_text(), count=1))

        self.pair(change=change)
        found = self.workstreams(self.joined())
        self.assertEqual(found["alpha"]["log"][0], "Newest entry.")
        self.assertEqual((found["beta"]["title"], found["beta@mac"]["title"]), ("My plan", "Another plan"))
        self.assertEqual(found["beta@mac"]["tasks"][0]["id"], "beta@mac/01")
        docs = {d["name"]: d["markdown"] for d in self.get("/api/workstreams/alpha/docs")["docs"]}
        self.assertEqual(docs["plan.md"], "# From the Mac\n")
        self.assertIn("Body of 02", self.get("/api/workstreams/alpha/tasks/02")["markdown"])
        self.assertEqual(self.request("/api/workstreams/beta%40mac/docs")[0], 200)

    def test_a_part_finds_its_plan_on_its_own_machine(self):
        def change(here, far):
            # "beta" is another plan on each machine, and "part" of the Mac belongs to the one that is there.
            for root, title in ((here, "My plan"), (far, "Another plan")):
                (root / "plans/beta/STATE.md").write_text(f"# {title}\n\nPart of: alpha\n")
            (far / "plans/part").mkdir()
            (far / "plans/part/STATE.md").write_text("# A part\n\nPart of: beta\n")

        self.pair(change=change)
        found = self.workstreams(self.joined())
        self.assertEqual({i: found[i]["partOf"] for i in ("beta", "beta@mac", "part", "alpha")}, {"beta": "alpha", "beta@mac": "alpha", "part": "beta@mac", "alpha": None})

    def test_an_agent_is_matched_to_a_plan_that_only_another_machine_has(self):
        def change(here, far):
            shutil.rmtree(far / "plans/alpha")
            self.append_session(here, "here-2", "Build plans/gamma/tickets/01-first-thing.md")
            shutil.copytree(here / "plans/alpha", far / "plans/gamma")

        self.pair(change=change)
        agents = self.agents(self.joined())
        self.assertEqual((agents["mac~worker1"]["workstreamId"], agents["mac~worker1"]["taskId"]), ("alpha", "alpha/02"))
        self.assertIn("feat/alpha-two", agents[f"mac~{BRANCHED}"]["linkedBy"])
        self.assertEqual((agents["here-2"]["workstreamId"], agents["here-2"]["taskId"]), ("gamma", "gamma/01"))

    def test_sessions_without_a_plan_are_grouped_across_machines(self):
        self.pair(change=lambda here, far: self.append_session(far, "far-1", "Paint the hall"))
        group = self.workstreams(self.joined())["unplanned-hall"]
        self.assertEqual(set(group["agentIds"]), {"here-1", "mac~far-1"})

    def test_output_images_and_activity_come_from_the_machine_that_has_them(self):
        def change(here, far):
            (far / "plans/alpha/shots/02-second-thing.png").write_bytes(PNG + b"from the mac")

        self.pair(change=change)
        snapshot = self.joined()
        page = self.output(f"mac~{LEAD}")
        self.assertTrue(page["entries"])
        entry = self.get(f"/api/agents/mac~{LEAD}/output/{page['entries'][0]['id']}")
        self.assertEqual(entry["title"], page["entries"][0]["title"])
        shot = next(s for s in snapshot["shots"] if s["agentId"] is None)
        status, headers, body = self.request(f"/api/shots/{shot['id']}")
        self.assertEqual((shot["id"][:4], status, headers["Content-Type"], body), ("mac~", 200, "image/png", PNG + b"from the mac"))
        feed = self.get("/api/activity?limit=300")
        self.assertEqual(feed, sorted(feed, key=lambda x: x["at"], reverse=True))
        self.assertTrue({"here-1", f"mac~{LEAD}"} <= {x["agentId"] for x in feed})
        mine = self.get("/api/workstreams/alpha/activity")
        self.assertTrue(mine and all(x["agentId"].startswith("mac~") for x in mine))
        older = self.get(f"/api/workstreams/alpha/activity?before={mine[-1]['at']}")
        self.assertTrue(all(x["at"] < mine[-1]["at"] for x in older))
        self.assertEqual(self.request("/api/agents/mac~nobody/output")[0], 404)

    def test_changes_and_new_activity_arrive_live(self):
        self.pair()
        self.joined()
        stream = self.stream()
        self.assertIsNotNone(stream.wait(lambda s: WORKER in self.agents(s), 5))
        time.sleep(1)
        self.append(self.dir / f"mac/claude/projects/-work-alpha-app/{LEAD}.jsonl", self.says("The doors open."))
        after = stream.wait(lambda s: (self.agents(s)[WORKER]["now"] or {}).get("detail") == "The doors open.", 5)
        self.assertIsNotNone(after, "no change arrived")
        self.assertEqual([(x["agentId"], x["detail"]) for x in stream.news.get(timeout=3)], [(WORKER, "The doors open.")])

    def test_story_steps_come_from_every_machine(self):
        self.pair()
        self.assertTrue(self.agents(self.joined())["mac~worker1"]["story"]["now"])
        steps = eventually(lambda: (lambda all: all if {"mac", "here-1"} <= {x["agentId"].split("~")[0] for x in all} else None)(self.get("/api/story?limit=300")))
        self.assertTrue(steps)
        self.assertEqual(steps, sorted(steps, key=lambda x: x["at"], reverse=True))
        self.assertEqual(len({x["id"] for x in steps}), len(steps))
        self.assertTrue(all(x["id"].startswith("mac~") for x in steps if x["agentId"].startswith("mac~")))
        mine = self.get("/api/agents/mac~worker1/story")
        self.assertEqual({x["agentId"] for x in mine}, {"mac~worker1"})
        self.assertEqual({x["agentId"] for x in self.get("/api/agents/here-1/story")}, {"here-1"})
        self.assertTrue(all(x["agentId"].startswith("mac~") for x in self.get("/api/workstreams/alpha/story")))
        stream = self.stream()
        self.assertIsNotNone(stream.wait(lambda s: WORKER in self.agents(s), 5))
        time.sleep(1)
        path = self.dir / f"mac/claude/projects/-work-alpha-app/{LEAD}.jsonl"
        self.append(path, {"type": "pr-link", "timestamp": stamp(), "prNumber": 9, "prUrl": "https://github.com/example-org/alpha-app/pull/9"})
        got = stream.steps.get(timeout=5)
        self.assertEqual((got[0]["agentId"], got[0]["kind"]), (WORKER, "pr"))

    def test_boards_that_read_each_other_make_no_loop(self):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            back = s.getsockname()[1]
        self.pair("--port", str(back), mac=("--name", "mac", "--peer", f"desktop=http://127.0.0.1:{back}"))
        self.assertEqual(self.port, back)
        self.joined()
        there = lambda path: json.loads(self.ask(path, [("Host", "127.0.0.1")], self.mac_port)[1])
        self.assertTrue(eventually(lambda: any(a["id"] == "desktop~here-1" for a in there("/api/snapshot")["agents"])))
        time.sleep(1)
        own = there("/api/snapshot?own=1")
        self.assertEqual({a["machine"] for a in own["agents"]}, {"mac"})
        self.assertEqual([m["name"] for m in own["machines"]], ["mac"])
        self.assertFalse([x for x in there("/api/activity?own=1&limit=300") if "~" in x["agentId"]])
        self.assertEqual(self.ask("/api/agents/desktop~here-1/output?own=1", [("Host", "127.0.0.1")], self.mac_port)[0], 404)
        self.assertFalse([a["id"] for a in self.get("/api/snapshot")["agents"] if a["id"].count("~") > 1 or "desktop~" in a["id"]])

    def test_the_same_board_twice_is_shown_once(self):
        self.pair("--peer", "copy=http://127.0.0.1:1")
        self.joined()
        _, self.port = self.board("desktop", "--name", "desktop", "--peer", f"a=http://127.0.0.1:{self.mac_port}", "--peer", f"b=http://127.0.0.1:{self.mac_port}")
        self.assertTrue(eventually(lambda: any(m["ok"] for m in self.get("/api/snapshot")["machines"][1:])))
        time.sleep(0.5)
        self.assertEqual(len([m for m in self.get("/api/snapshot")["machines"][1:] if m["ok"]]), 1)

    def test_a_machine_with_a_new_name_shows_each_agent_once(self):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            later = s.getsockname()[1]
        self.pair("--peer", f"mac-new=http://127.0.0.1:{later}")
        self.joined()
        self.mac.kill()
        self.mac.wait()
        self.board("mac", "--name", "mac-new", "--port", str(later))
        snapshot = eventually(lambda: (lambda s: s if any(m["name"] == "mac-new" and m["ok"] for m in s["machines"]) else None)(self.get("/api/snapshot")), 20)
        self.assertTrue(snapshot)
        self.assertEqual([m["name"] for m in snapshot["machines"]], ["desktop", "mac-new"])
        ids = [a["id"].split("~")[-1] for a in snapshot["agents"]]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual({a["machine"] for a in snapshot["agents"]}, {"desktop", "mac-new"})
        self.assertEqual({x["agentId"].split("~")[0] for x in self.get("/api/activity?limit=300")}, {"here-1", "mac-new"})

    def test_a_session_copied_to_another_machine_shows_here_only(self):
        self.pair(change=lambda here, far: self.append_session(far, "here-1", "Tidy the hall"))
        agents = self.agents(self.joined())
        self.assertIn(f"mac~{LEAD}", agents)
        self.assertIn("here-1", agents)
        self.assertNotIn("mac~here-1", agents)

    def test_an_agent_here_keeps_its_task_when_a_machine_joins(self):
        branch = "ada/ABC-1234-move-the-billing-page-to-new-app"

        def change(here, far):
            state = here / "plans/alpha/STATE.md"
            state.write_text(state.read_text().replace("`feat/alpha-two`", f"`{branch}`"))
            self.set_time(here, 300)
            path = here / "claude/projects/-work-hall/reader.jsonl"
            self.append(path, {"type": "user", "timestamp": stamp(-60), "cwd": "/work/hall", "gitBranch": branch, "message": {"role": "user", "content": "Tidy the page please"}})
            read = {"type": "tool_use", "id": "r", "name": "Read", "input": {"file_path": f"{here}/plans/beta/plan.md"}}
            self.append(path, {"type": "assistant", "timestamp": stamp(-50), "message": {"role": "assistant", "content": [read], "stop_reason": "tool_use"}})

        self.pair(change=change)
        agent = self.agents(self.joined())["reader"]
        self.assertEqual((agent["workstreamId"], agent["taskId"]), ("alpha", "alpha/02"))

    def test_longer_ticket_numbers_come_over_from_a_machine(self):
        def change(here, far):
            state = far / "plans/alpha/STATE.md"
            state.write_text(state.read_text().replace("| 05 | Fifth", "| UI1 | Fifth"))
            self.set_time(far, 200)

        self.pair(change=change)
        alpha = self.workstreams(self.joined())["alpha"]
        self.assertEqual([t["nn"] for t in alpha["tasks"]], ["01", "02", "03", "04", "UI1", "06"])
        self.assertFalse([p for p in alpha["problems"] if "UI1" in p])

    def test_work_from_another_machine_belongs_to_the_task_of_its_time(self):
        def change(here, far):
            path = far / "claude/projects/-work-hall/mover.jsonl"
            path.parent.mkdir(parents=True, exist_ok=True)
            for at, name in ((-3000, "02-second-thing"), (-600, "03-third-thing")):
                self.append(path, {"type": "user", "timestamp": stamp(at), "cwd": "/work/hall", "message": {"role": "user", "content": f"Build plans/alpha/tickets/{name}.md"}})
                self.append(path, self.tool_use(f"t{at}", at=at + 60))

        self.pair(change=change)
        snapshot = self.joined()
        agent = self.agents(snapshot)["mac~mover"]
        self.assertEqual([t["taskId"] for t in agent["turns"]], ["alpha/02", "alpha/03"])
        spans = {t["nn"]: len([s for s in t["spans"] if s["agentId"] == "mac~mover"]) for t in self.workstreams(snapshot)["alpha"]["tasks"]}
        self.assertEqual((spans["02"], spans["03"]), (1, 1))

    def test_short_names_and_the_sentence_of_a_joined_workstream(self):
        def change(here, far):
            for root in (here, far):
                path = root / "claude/projects/-work-alpha-app/lead-of-here.jsonl" if root == here else root / "claude/projects/-work-alpha-app/lead-of-far.jsonl"
                path.parent.mkdir(parents=True, exist_ok=True)
                ticket = f"Fix the server, see {root}/plans/alpha/tickets/03-third-thing.md"
                self.append(path, {"type": "user", "timestamp": stamp(-60), "cwd": "/work/alpha-app", "message": {"role": "user", "content": ticket}})
                self.append(path, {"type": "custom-title", "customTitle": "Fix the server"})
                self.append(path, {**self.says(f"The server now answers twice as fast on the {root.name} side."), "timestamp": stamp(-30 if root == here else -5), "cwd": "/work/alpha-app"})
        self.pair(change=change)
        snapshot = self.joined()
        agents = self.agents(snapshot)
        self.assertEqual((agents["lead-of-here"]["short"], agents["mac~lead-of-far"]["short"]), ("Server fixer", "Server fixer 2"))
        own = [a["short"] for a in agents.values() if a["workstreamId"] == "alpha"]
        self.assertEqual((len(own), all(own)), (len(set(own)), True))
        self.assertIn(self.workstreams(snapshot)["alpha"]["now"], {a["story"]["now"] for a in agents.values() if a["machine"] == "mac"})

    def test_a_question_from_another_machine_joins_the_gate_it_is_about(self):
        def change(here, far):
            for root in (here, far):
                state = root / "plans/alpha/STATE.md"
                state.write_text(state.read_text().replace("| Go live |", "| Plan approval | waiting on you | |\n| Go live |"))
            self.set_time(here, 100)
            self.set_time(far, 200)
            ask = {"type": "tool_use", "id": "q", "name": "AskUserQuestion", "input": {"questions": [{"question": "The plan is ready. Do you approve?"}]}}
            path = far / f"claude/projects/-work-alpha-app/{LEAD}.jsonl"
            self.append(path, {**self.says(""), "message": {"role": "assistant", "content": [ask], "stop_reason": "tool_use"}})
        self.pair(change=change)
        snapshot = self.joined()
        asks = [(a["text"], a["agentId"]) for a in self.workstreams(snapshot)["alpha"]["needsYou"] if a["agentId"] or "plan" in a["text"]]
        self.assertEqual((asks, self.agents(snapshot)[WORKER]["question"]), ([("Approve the plan", WORKER)], "The plan is ready. Do you approve?"))


if __name__ == "__main__":
    unittest.main()
