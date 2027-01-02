import base64
from datetime import datetime, timezone
import json
import os
import re
import shutil
import sys
import time
import unittest

from .case import BoardCase, BRANCHED, LEAD, LONER, MAIN, PNG, SILENT, stamp


class SnapshotSpec(BoardCase):
    """What a snapshot says about plans, tasks and agents."""

    def test_snapshot_has_the_agreed_shape(self):
        self.start()
        snapshot = self.get("/api/snapshot")
        contract = (MAIN.parent / "types.ts").read_text()

        def fields(name):
            body = re.search(rf"export type {name} = \{{(.*?)\}};", contract, re.S)[1]
            return {m for m in re.findall(r"(?:^|[;{]|\n)\s*(\w+)\??:", re.sub(r"//.*|\{[^}]*\}", "", body))}

        self.assertEqual(set(snapshot), fields("Snapshot") - {"sync"})  # only in remote mode
        for name, items in {
            "Workstream": snapshot["workstreams"],
            "Agent": snapshot["agents"],
            "Shot": snapshot["shots"],
            "Source": snapshot["sources"],
            "Task": [t for w in snapshot["workstreams"] for t in w["tasks"]],
            "PullRequest": [p for w in snapshot["workstreams"] for p in w["prs"]],
            "Gate": [g for w in snapshot["workstreams"] for g in w["gates"]],
            "Stage": [s for w in snapshot["workstreams"] for s in w["stages"]],
            "Ask": [a for w in snapshot["workstreams"] for a in w["needsYou"]],
        }.items():
            self.assertTrue(items, name)
            for item in items:
                self.assertEqual(set(item), fields(name), name)
        self.assertEqual(set(self.agents(snapshot)[LEAD]["now"]), fields("Activity"))

    def test_plan_page_data_comes_from_the_plan_folder(self):
        self.start()
        alpha = self.workstreams()["alpha"]
        self.assertEqual((alpha["title"], alpha["phase"], alpha["log"]), ("Alpha plan", 1, ["Second entry.", "First entry."]))
        self.assertEqual(alpha["summary"], "alpha works in example-org/alpha-app.")
        self.assertEqual([(g["name"], g["open"]) for g in alpha["gates"]], [("Plan approval", False), ("Go live", True)])
        self.assertEqual([p["key"] for p in alpha["prs"]], ["example-org/alpha-app#7"])
        self.assertTrue(any('06: "99"' in p for p in alpha["problems"]), alpha["problems"])
        docs = self.get("/api/workstreams/alpha/docs")
        self.assertEqual([d["name"] for d in docs["docs"]], ["plan.md", "goal.md", "STATE.md", "research/facts.md"])
        self.assertRegex(docs["version"], r"^[0-9a-f]{12}$")
        task = self.get("/api/workstreams/alpha/tasks/02")
        self.assertEqual(task, {"markdown": "# Second thing\n\nBody of 02.\n", "file": "tickets/02-second-thing.md"})
        self.assertEqual(self.get("/api/workstreams/alpha/tasks/05"), {"markdown": None, "file": None})

    def test_blocked_and_ready_tasks_name_their_blockers(self):
        self.start()
        alpha = self.workstreams()["alpha"]
        states = {t["nn"]: (t["state"], t["blockedBy"]) for t in alpha["tasks"]}
        self.assertEqual(states["01"], ("main", []))
        self.assertEqual(states["02"], ("building", []))
        self.assertEqual(states["03"], ("waiting", ["02"]))
        self.assertEqual(states["04"], ("ready", []))
        self.assertEqual(states["05"], ("blocked", ["02"]))
        self.assertEqual(states["06"], ("blocked", []))

    def test_agents_are_matched_with_a_reason(self):
        self.start()
        snapshot = self.get("/api/snapshot")
        agents = self.agents(snapshot)
        worker, lead, branched = agents["worker1"], agents[LEAD], agents[BRANCHED]
        self.assertEqual((worker["workstreamId"], worker["taskId"]), ("alpha", "alpha/02"))
        self.assertIn("task 02", worker["linkedBy"])
        self.assertEqual((branched["workstreamId"], branched["taskId"]), ("alpha", "alpha/02"))
        self.assertIn("feat/alpha-two", branched["linkedBy"])
        # The lead opened one ticket file and launched a worker for another, so no single task is chosen.
        self.assertEqual((lead["workstreamId"], lead["taskId"], lead["name"]), ("alpha", None, "Lead of alpha"))
        task = next(t for t in self.workstreams(snapshot)["alpha"]["tasks"] if t["nn"] == "02")
        self.assertEqual(set(task["agentIds"]), {"worker1", BRANCHED})

    def test_sessions_without_a_plan_are_grouped_by_repository(self):
        self.start()
        snapshot = self.get("/api/snapshot")
        group = self.workstreams(snapshot)["unplanned-loner"]
        self.assertEqual((group["kind"], group["title"], group["tasks"]), ("unplanned", "loner", []))
        self.assertEqual(set(group["agentIds"]), {LONER, SILENT})
        self.assertIsNone(self.agents(snapshot)[LONER]["taskId"])
        self.assertEqual(self.get("/api/workstreams/unplanned-loner/docs"), {"version": "", "docs": []})

    def test_subagents_sit_under_their_parent(self):
        self.start()
        agents = self.agents()
        worker, helper = agents["worker1"], agents["helper1"]
        self.assertEqual((worker["kind"], worker["parentId"], worker["type"], worker["name"]), ("subagent", LEAD, "builder", "Worker for two"))
        # The helper has no meta file and names no plan, so everything comes from its parent.
        self.assertEqual((helper["parentId"], helper["type"], helper["name"]), (LEAD, "Explore", "Helper"))
        self.assertEqual((helper["workstreamId"], helper["taskId"]), ("alpha", None))
        self.assertIn("Lead of alpha", helper["linkedBy"])

    def test_statuses_follow_the_transcript(self):
        self.start()
        snapshot = self.get("/api/snapshot")
        agents = self.agents(snapshot)
        self.assertEqual(
            {i: agents[i]["status"] for i in (LEAD, "worker1", "helper1", BRANCHED, LONER, SILENT)},
            {LEAD: "working", "worker1": "working", "helper1": "done", BRANCHED: "idle", LONER: "waiting", SILENT: "stale"},
        )
        self.assertEqual(agents[LONER]["question"], "Which name do you want?")
        self.assertEqual([a["id"] for a in agents.values() if a["question"]], [LONER])
        self.assertEqual(agents[LEAD]["now"], {"at": agents[LEAD]["lastAt"], "kind": "tool", "label": "Bash", "detail": "Run the tests"})

    def test_sessions_get_short_names(self):
        untitled = [line for line in self.lead.read_text().splitlines() if "custom-title" not in line]
        self.lead.write_text("\n".join(untitled) + "\n")
        prompts = {
            "long": "I want the settings page to remember which tab was open. Then:\n1. Do more",
            "copied": "Please rename every button on the page so that it is clear",
            "tasked": "Do it",
            "titled": "Do it again",
        }
        for name, prompt in prompts.items():
            self.append(self.projects / f"-work-loner/{name}.jsonl", {"type": "user", "timestamp": stamp(), "cwd": "/work/loner", "message": {"role": "user", "content": prompt}})
        self.append(self.projects / "-work-loner/titled.jsonl", {"type": "ai-title", "aiTitle": "Settings tabs", "sessionId": "titled"})
        rows = "a:0.0\\tcopied\\tworking\\tPlease rename every button on the…\\na:0.1\\ttasked\\tworking\\tFix the login page\\na:0.2\\ttitled\\tworking\\tOther\\n"
        self.tool("tmux", f"printf '{rows}'")
        self.start()
        agents = self.agents()
        self.assertEqual({i: agents[i]["name"] for i in [*prompts, LEAD]}, {
            "long": "I want the settings page to remember…", "copied": "Please rename every button on the page…",
            "tasked": "Fix the login page", "titled": "Settings tabs", LEAD: "Lead",
        })

    def test_tmux_status_wins(self):
        rows = f"desk:0.1\\t{LEAD}\\twaiting\\tLead\\nshell:0.0\\t\\t\\t\\n"
        self.tool("tmux", f"printf '{rows}'")
        self.start()
        snapshot = self.get("/api/snapshot")
        lead = self.agents(snapshot)[LEAD]
        self.assertEqual((lead["status"], lead["tmux"], lead["question"]), ("waiting", "desk:0.1", "Permission to use Bash: Run the tests"))
        self.assertIn({"name": "tmux", "ok": True, "note": "2 panes, 1 with Claude Code"}, snapshot["sources"])

    def test_needs_you_lists_each_real_thing_once(self):
        state = self.plans / "alpha/STATE.md"
        text = state.read_text()
        text = text.replace("| Go live | waiting on the owner | |", "| Go live | waiting on you | |\n| Vendor reply | waiting on the vendor | |\n| Merge alpha to main | waiting on you | [#7](https://github.com/example-org/alpha-app/pull/7) |\n| Later | not reached | |")
        text = text.replace("| 04 | [Fourth thing](tickets/04-fourth-thing.md) | 1 | 01, 02 (partial) | none | not started | | |", "| 04 | [Fourth thing](tickets/04-fourth-thing.md) | 1 | 01 | [#8](https://github.com/example-org/alpha-app/pull/8) | waiting on you to choose a name | | |")
        state.write_text(text)
        # Pull request 7 has a gate, 8 belongs to task 04, so only 9 is an entry of its own.
        self.append(self.lead, {"type": "pr-link", "timestamp": stamp(), "prNumber": 9, "prUrl": "https://github.com/example-org/alpha-app/pull/9"})
        # This session asks about task 04, which already is in the list.
        asking = {"type": "tool_use", "id": "q1", "name": "AskUserQuestion", "input": {"questions": [{"question": "Red or blue?"}]}}
        path = self.projects / "-work-alpha-app/66666666.jsonl"
        self.append(path, {"type": "user", "timestamp": stamp(), "cwd": "/work/alpha-app", "message": {"role": "user", "content": f"Build {self.plans}/alpha/tickets/04-fourth-thing.md"}})
        self.append(path, {**self.says(""), "message": {"role": "assistant", "content": [asking], "stop_reason": "tool_use"}})
        self.gh()
        self.start()
        asks = lambda s: self.workstreams(s)["alpha"]["needsYou"]
        snapshot = self.stream().wait(lambda s: any(a["text"].startswith("Review") for a in asks(s)), 5)
        self.assertIsNotNone(snapshot, "no pull request to review arrived")
        got = [(a["text"], a["taskId"], a["gate"], a["agentId"], (a["url"] or "").rpartition("/")[2]) for a in asks(snapshot)]
        self.assertEqual(got, [
            ("Choose a name", "alpha/04", None, "66666666", "8"),
            ("Go live", None, "Go live", None, ""),
            ("Merge alpha to main", None, "Merge alpha to main", None, "7"),
            ("Decide for task 06: which colour?", "alpha/06", None, None, ""),
            ("Review #9: Build it", None, None, None, "9"),
        ])
        loner = self.workstreams(snapshot)["unplanned-loner"]["needsYou"]
        self.assertEqual([(a["text"], a["agentId"]) for a in loner], [("Answer Rename the page: Which name do you want?", LONER)])
        self.assertEqual(loner[0]["since"], self.agents(snapshot)[LONER]["lastAt"])
        self.assertEqual(self.workstreams(snapshot)["beta"]["needsYou"], [])

    def test_a_merge_that_github_has_not_seen_yet_is_no_request(self):
        state = self.plans / "alpha/STATE.md"
        pr = lambda n: f"[#{n}](https://github.com/example-org/alpha-app/pull/{n})"
        text = state.read_text().replace("| none | merged to main | 3 tests", f"| {pr(41)} | merged to main | 3 tests").replace("| `feat/alpha-two` | building |", f"| {pr(42)} | in review |")
        state.write_text(text)
        self.gh(review="APPROVED")
        self.start()
        prs = lambda s: {p["number"]: p["review"] for p in self.workstreams(s)["alpha"]["prs"]}
        snapshot = self.stream().wait(lambda s: prs(s).get(41) == prs(s).get(42) == "approved", 5)
        self.assertIsNotNone(snapshot, self.workstreams()["alpha"]["prs"])
        self.assertEqual({t["nn"]: t["state"] for t in self.workstreams(snapshot)["alpha"]["tasks"]}["01"], "main")
        merges = [a["text"] for a in self.workstreams(snapshot)["alpha"]["needsYou"] if a["text"].startswith("Merge #")]
        self.assertIn("Merge #42: Build it", merges)
        self.assertNotIn("Merge #41: Build it", merges)

    def test_workstream_feed_merges_its_agents(self):
        self.start()
        feed = self.get("/api/workstreams/alpha/activity")
        self.assertEqual({f["agentId"] for f in feed}, {LEAD, "worker1", "helper1", BRANCHED})
        self.assertEqual([f["at"] for f in feed], sorted((f["at"] for f in feed), reverse=True))
        self.assertEqual([(f["agentId"], f["detail"]) for f in feed[:2]], [("worker1", "page.ts"), (LEAD, "Run the tests")])
        shot = next(s for s in self.get("/api/snapshot")["shots"] if s["agentId"])
        self.assertEqual([(f["shotId"], f["detail"]) for f in feed if f["shotId"]], [(shot["id"], "home-page.png")])
        self.assertEqual(self.get("/api/workstreams/alpha/activity?limit=2"), feed[:2])
        self.assertEqual(self.request("/api/workstreams/nope/activity")[0], 404)

    def test_image_sizes_come_from_the_header(self):
        size = lambda w, h: w.to_bytes(4, "big") + h.to_bytes(4, "big")
        folder = self.plans / "alpha/shots"
        for name, data in {
            "alpha.png": PNG + b"\0\0\0\rIHDR" + size(640, 360),
            "beta.gif": b"GIF89a" + (320).to_bytes(2, "little") + (200).to_bytes(2, "little"),
            "gamma.jpg": b"\xff\xd8\xff\xe0\0\x04ab\xff\xc0\0\x11\x08" + (480).to_bytes(2, "big") + (800).to_bytes(2, "big") + b"\x03" * 12,
            "delta.webp": b"RIFF\0\0\0\0WEBPVP8X" + b"\0" * 8 + (1023).to_bytes(3, "little") + (767).to_bytes(3, "little"),
        }.items():
            (folder / name).write_bytes(data)
        self.start()
        sizes = sorted((s["width"] or 0, s["height"] or 0) for s in self.get("/api/snapshot")["shots"])
        self.assertEqual(sizes, [(0, 0), (1, 1), (320, 200), (640, 360), (800, 480), (1024, 768)])

    def test_spans_show_work_waiting_and_pauses(self):
        ask = {"type": "tool_use", "id": "q", "name": "AskUserQuestion", "input": {"questions": [{"question": "Red?"}]}}
        self.session(
            "timed", self.user("Start", -7200), self.tool_use("a", at=-7100), self.tool_result("a", "ok", at=-7000),  # then a pause
            self.tool_use("b", at=-5000), self.assistant(ask, at=-4900), self.tool_result("q", "Yes", at=-4000),  # an answer after 15 minutes
            self.assistant({"type": "text", "text": "Is it fine?"}, at=-3900, reason="end_turn"), self.user("Yes", -3890), self.tool_use("c", at=-100),
        )
        self.session("ended", self.user("Start", -90), self.assistant({"type": "text", "text": "Done."}, at=-60, reason="end_turn"))
        self.start()
        snapshot = self.get("/api/snapshot")
        agent = self.agents(snapshot)["timed"]
        near = lambda text: round((datetime.fromisoformat(text) - datetime.now(timezone.utc)).total_seconds(), -1)
        self.assertEqual([(near(s["from"]), s["to"] and near(s["to"]), s["kind"]) for s in agent["spans"]], [
            (-7200, -7000, "working"), (-5000, -4900, "working"), (-4900, -4000, "waiting"), (-4000, -3900, "working"),
            (-3900, -3890, "waiting"), (-3890, -3890, "working"), (-100, None, "working"),
        ])
        agents = self.agents(snapshot)
        self.assertEqual((agents[LONER]["spans"][-1]["kind"], agents[LONER]["spans"][-1]["to"]), ("waiting", None))
        self.assertNotIn(None, [s["to"] for i in (BRANCHED, SILENT, "helper1", "ended") for s in agents[i]["spans"]])
        task = next(t for t in self.workstreams(snapshot)["alpha"]["tasks"] if t["nn"] == "02")
        self.assertEqual({s["agentId"] for s in task["spans"]}, {"worker1", BRANCHED})
        self.assertEqual([s["from"] for s in task["spans"]], sorted(s["from"] for s in task["spans"]))

    def test_old_transcripts_are_left_out(self):
        old = self.projects / f"-work-loner/{LONER}.jsonl"
        os.utime(old, (time.time() - 4 * 86400,) * 2)
        self.start()
        self.assertNotIn(LONER, self.agents())
        self.assertIn(SILENT, self.agents())

    def test_a_plan_names_the_plan_that_it_belongs_to(self):
        state = self.plans / "beta/STATE.md"
        for line, found in (("Part of: alpha", "alpha"), ("Part of: `../alpha/`", "alpha"), ("Part of: none", None), ("Part of:", None), ("", None)):
            with self.subTest(line=line):
                state.write_text(f"# Beta plan\n\nCaller: none\n{line}\n\n## Tickets\n\n| NN | Ticket | State |\n|---|---|---|\n| 01 | x | done |\n\n## Log\n\nPart of: wrong\n")
                if self.port is None:
                    self.start()
                    stream = self.stream()
                snapshot = stream.wait(lambda s: self.workstreams(s)["beta"]["partOf"] == found, 5)
                self.assertIsNotNone(snapshot, "the line was not read")
                works = self.workstreams(snapshot)
                self.assertIsNone(works["alpha"]["partOf"])
                self.assertEqual((len(works["alpha"]["tasks"]), len(works["beta"]["tasks"])), (6, 1))

    def test_unreadable_state_keeps_the_workstream(self):
        (self.plans / "beta/STATE.md").write_text("# Beta plan\n\n## Tickets\n\n| NN | Name |\n|---|---|\n| 01 | x |\n")
        self.start()
        beta = self.workstreams()["beta"]
        self.assertEqual(beta["tasks"], [])
        self.assertIn("STATE.md", beta["problems"][0])

    def test_a_marked_up_task_number_does_not_stop_the_board(self):
        state = self.plans / "alpha/STATE.md"
        state.write_text(state.read_text().replace("| 01 | [First", "| **01** | [First"))
        self.start()
        alpha = self.workstreams()["alpha"]
        self.assertEqual([t["nn"] for t in alpha["tasks"]][:2], ["**01**", "02"])
        self.assertEqual({t["nn"]: t["blockedBy"] for t in alpha["tasks"]}["05"], ["02"])

    def test_a_plan_that_cannot_be_shown_leaves_the_others_alone(self):
        # A task with no raw row makes the plan code throw.
        self.start_with_scan('await scan.call(this); this.plans.get("alpha").state.rows = [];')
        found = {i: (w["title"], len(w["tasks"]), w["problems"]) for i, w in self.workstreams().items()}
        self.assertEqual(found["alpha"][:2], ("Alpha plan", 0))
        self.assertIn("could not be shown", found["alpha"][2][0])
        self.assertEqual(found["beta"][2], [])

    def test_a_done_dependency_does_not_block(self):
        state = self.plans / "alpha/STATE.md"
        link = "[#7](https://github.com/example-org/alpha-app/pull/7)"
        text = state.read_text().replace("| `feat/alpha-two` | building |", "| none | done |")
        state.write_text(text)
        self.start()
        look = lambda: {t["nn"]: (t["state"], t["blockedBy"]) for t in self.workstreams()["alpha"]["tasks"]}
        self.assertEqual((look()["03"], look()["05"]), (("ready", []), ("blocked", [])))
        state.write_text(text.replace("| none | done |", f"| {link} | done |"))
        time.sleep(2.1)
        self.assertEqual((look()["03"], look()["05"]), (("waiting", ["02"]), ("blocked", ["02"])))

    def test_a_dropped_task_does_not_hold_the_plan_back(self):
        state = self.plans / "beta/STATE.md"
        rows = "| 01 | One | 1 | none | none | merged to main | | |\n| 02 | Two | 1 | 01 | none | dropped | | |\n"
        state.write_text("# Beta plan\n\n## Tickets\n\n| NN | Ticket | Stage | Depends on | Branch | State | Proof | Notes |\n|---|---|---|---|---|---|---|---|\n" + rows)
        self.start()
        beta = self.workstreams()["beta"]
        self.assertEqual((beta["phase"], [t["state"] for t in beta["tasks"]]), (3, ["main", "done"]))

    def test_a_prompt_in_the_skipped_part_decides_the_task(self):
        fill = lambda count: "".join(json.dumps(self.says("x" * 4000, cwd="/work/loner", timestamp=stamp(-900 + n // 100))) + "\n" for n in range(count))
        # More than the 256 KB at the start and the 8 MB at the end that a first read takes.
        start, filler = fill(100), fill(2200)
        ticket = lambda nn, name: f"Build {self.plans}/alpha/tickets/{nn}-{name}.md"
        read = self.tool_result("r", "see plans/alpha/tickets/05-fifth.md and \"type\": \"user\"", at=-850)
        queued = {"type": "attachment", "timestamp": stamp(-800), "attachment": {"type": "queued_command", "prompt": ticket("03", "third-thing") + " \u00e9"}}
        for name, middle in (("typed", self.user(ticket("03", "third-thing"), -800)), ("queued", queued)):
            path = self.session(name, self.user(ticket("02", "second-thing"), -1000))
            with path.open("a") as f:
                f.write(start + json.dumps(middle) + "\n" + json.dumps(read) + "\n" + filler)
            self.append(path, self.user(f"Read {self.plans}/alpha/goal.md again", -20))
        # A ticket in the part that was read last is newer than anything that was skipped.
        with self.session("late", self.user(ticket("02", "second-thing"), -1000)).open("a") as f:
            f.write(start + json.dumps(self.user(ticket("03", "third-thing"), -800)) + "\n" + filler + json.dumps(self.user(ticket("04", "fourth-thing"), -20)) + "\n")
        self.start()
        look = lambda: {i: (a["workstreamId"], a["taskId"]) for i, a in self.agents().items() if i in ("typed", "queued", "late")}
        self.assertEqual(look(), {"typed": ("alpha", None), "queued": ("alpha", None), "late": ("alpha", "alpha/04")})
        deadline = time.monotonic() + 8
        while (now := look())["typed"][1] is None or now["queued"][1] is None:
            self.assertLess(time.monotonic(), deadline, now)
            time.sleep(0.2)
        self.assertEqual(now, {"typed": ("alpha", "alpha/03"), "queued": ("alpha", "alpha/03"), "late": ("alpha", "alpha/04")})

    def test_a_message_that_names_no_plan_keeps_the_task(self):
        later = {"link": "See https://acme.example/agent/tickets/4512 for the complaint", "path": "Change src/plans/list.ts too"}
        for name, text in later.items():
            self.session(name, self.user(f"Build {self.plans}/alpha/tickets/02-second-thing.md", -60), self.user(text, -30))
        self.start()
        agents = self.agents()
        self.assertEqual({n: (agents[n]["workstreamId"], agents[n]["taskId"]) for n in later}, dict.fromkeys(later, ("alpha", "alpha/02")))

    def test_ticket_names_that_look_alike_stay_apart(self):
        plan = self.plans / "gamma"
        (plan / "tickets").mkdir(parents=True)
        for name in ("1-review", "11-review", "linked"):
            (plan / f"tickets/{name}.md").write_text("# A ticket\n")
        rows = "| 1 | Review | building |\n| 11 | Review again | building |\n| 2 | [Linked](tickets/linked.md) | building |\n"
        (plan / "STATE.md").write_text("# Gamma\n\n## Tickets\n\n| NN | Ticket | State |\n|---|---|---|\n" + rows)
        self.session("branch", {**self.user("Go", -30), "gitBranch": "feat/11-review"})
        self.start()
        snapshot = self.get("/api/snapshot")
        self.assertEqual(self.agents(snapshot)["branch"]["taskId"], "gamma/11")
        self.assertEqual({t["nn"]: t["hasDoc"] for t in self.workstreams(snapshot)["gamma"]["tasks"]}, {"1": True, "11": True, "2": True})

    def test_a_nested_subagent_names_its_parent(self):
        self.session("boss", self.user("Go", -60), self.tool_use("c1", name="Agent", description="Lead the build", at=-50))
        folder = "-work-loner/boss/subagents"
        # The files sort the child before its parent.
        for name, call, title, records in (("b1", "c1", "Lead the build", [self.user("Lead it", -49), self.tool_use("c2", name="Agent", description="Help", at=-40)]), ("a1", "c2", "Help", [self.user("Help", -39)])):
            path = self.session(f"agent-{name}", *records, folder=folder)
            path.with_suffix(".meta.json").write_text(json.dumps({"agentType": "builder", "description": title, "toolUseId": call}))
        self.start()
        agents = self.agents()
        self.assertEqual((agents["a1"]["parentId"], agents["b1"]["parentId"]), ("b1", "boss"))
        self.assertIn("Lead the build", agents["a1"]["linkedBy"])

    def test_a_gate_that_is_replanned_does_not_wait_for_you(self):
        state = self.plans / "alpha/STATE.md"
        state.write_text(state.read_text().replace("| Go live | waiting on the owner | |", "| Go live | replanning after the notes | |\n| Sign the contract | waiting on you | |"))
        self.start()
        self.assertEqual([a["gate"] for a in self.workstreams()["alpha"]["needsYou"] if a["gate"]], ["Sign the contract"])

    def test_work_belongs_to_the_task_of_its_time(self):
        order = lambda nn, name: f"Build {self.plans}/alpha/tickets/{nn}-{name}.md"
        said = lambda text, at: self.assistant({"type": "text", "text": text}, at=at)
        picture = lambda call, data, at: self.tool_result(call, [{"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": base64.b64encode(PNG + data).decode()}}], at=at)
        pr = lambda n, at: {"type": "pr-link", "timestamp": stamp(at), "prNumber": n, "prUrl": f"https://github.com/example-org/alpha-app/pull/{n}"}
        self.session(
            "mover", self.user(order("02", "second-thing"), -3000), self.tool_use("a", at=-2900), picture("a", b"one", -2890), pr(21, -2880), said("The list of trains works now.", -2870),
            self.user(order("03", "third-thing"), -600), self.tool_use("b", at=-500), picture("b", b"two", -490), pr(22, -480), said("The map of trains works now.", -470), self.tool_use("c", "make", at=-20),
        )
        # A helper keeps the task that its parent had when it started.
        self.session("agent-early", self.user("Help", -2950), self.tool_use("h", "make", at=-2940), folder="-work-loner/mover/subagents")
        self.start()
        snapshot = self.get("/api/snapshot")
        agent, tasks = self.agents(snapshot)["mover"], {t["nn"]: t for t in self.workstreams(snapshot)["alpha"]["tasks"]}
        self.assertEqual((agent["taskId"], [t["taskId"] for t in agent["turns"]]), ("alpha/03", ["alpha/02", "alpha/03"]))
        self.assertEqual(self.agents(snapshot)["early"]["taskId"], "alpha/02")
        self.assertEqual(("mover" in tasks["02"]["agentIds"], "mover" in tasks["03"]["agentIds"]), (False, True))
        self.assertEqual([s["taskId"] for s in snapshot["shots"] if s["agentId"] == "mover"], ["alpha/03", "alpha/02"])
        since = agent["turns"][1]["from"]
        spans = {nn: [s for s in tasks[nn]["spans"] if s["agentId"] == "mover"] for nn in ("02", "03")}
        self.assertTrue(spans["02"] and all(s["to"] and s["to"] <= since for s in spans["02"]), spans)
        self.assertTrue(spans["03"] and all(s["from"] >= since for s in spans["03"]), spans)
        self.assertEqual([[k.rpartition("#")[2] for k in tasks[nn]["prKeys"] if k[-2:] in ("21", "22")] for nn in ("02", "03")], [["21"], ["22"]])
        starts = [(s["at"] >= since, s["text"]) for s in self.get("/api/agents/mover/story") if s["kind"] == "start"]
        self.assertEqual(starts, [(True, "Started work on Third thing."), (False, "Started work on Second thing.")])

    def test_a_question_keeps_its_pull_request(self):
        ask = lambda at: {"type": "tool_use", "id": "q", "name": "AskUserQuestion", "input": {"questions": [{"question": "#9 is green on every check. Merge it now?"}]}}
        self.append(self.lead, {"type": "pr-link", "timestamp": stamp(), "prNumber": 9, "prUrl": "https://github.com/example-org/alpha-app/pull/9"})
        self.append(self.lead, {**self.says(""), "message": {"role": "assistant", "content": [ask(0)], "stop_reason": "tool_use"}})
        self.gh()
        self.start()
        about = lambda s: [(a["text"], a["agentId"]) for a in self.workstreams(s)["alpha"]["needsYou"] if (a["url"] or "").endswith("/9") or a["agentId"]]
        snapshot = self.stream().wait(lambda s: any(t.startswith("Review") for t, _ in about(s)), 5)
        self.assertIsNotNone(snapshot)
        self.assertEqual((about(snapshot), self.agents(snapshot)[LEAD]["question"]), ([("Review #9: Build it", LEAD)], "#9 is green on every check. Merge it now?"))

    def test_only_an_approval_of_this_version_closes_the_gate(self):
        text = (self.plans / "alpha/STATE.md").read_text()
        started = "| 02 | [Second thing](tickets/02-second-thing.md) | 1 | 01 | `feat/alpha-two` | building | | |"
        self.assertIn(started, text)
        states = {
            "approved": False, "Approved.": False, "**approved**": False, 'approved by request: "do it"': False, "not reached": False, "approved, version NOW": False, "approved by Ada, vNOW": False,
            "approved, version 0123456789ab": True, "approved (000000000000)": True, "approved, version 0123456": True, "approved, version NOW, was version 000000000000": True,
            "approved by Ada in chat": False, "approved in the interview, 2026-12-11": False, 'approved by request: "review 000000000000"': False, "approved by request, version 000000000000: go": True, "waiting on you": True, "done": True,
        }
        self.start()
        now = self.get("/api/workstreams/alpha/docs")["version"]
        self.assertRegex(now, "^[0-9a-f]{12}$")
        rows = [(f"p{n}", state.replace("NOW", now), is_open, text) for n, (state, is_open) in enumerate(states.items())]
        # Nobody has to approve a plan again when all its work is done.
        over = re.sub(r"(?m)^(\| 0\d \|.*\| )(?:merged to main|building|not started|blocked[^|]*?)( \|[^|]*\|[^|]*\|)$", r"\1merged to main\2", text)
        rows.append(("over", "approved, version 0123456789ab", False, over))
        fresh = re.sub(r"(?m)^(\| 0\d \|.*\| )(?:merged to main|building|blocked[^|]*?)( \|[^|]*\|[^|]*\|)$", r"\1not started\2", text)
        # The board counts this as merged to stage, but the ticket is not finished.
        rows.append(("stage", "approved, version 0123456789ab", True, over.replace("| merged to main |", "| waiting on stage PR |", 1)))
        rows += [("new", f"approved, version {now}", False, fresh), ("old", "approved, version 0123456789ab", True, fresh)]
        for name, state, _, body in rows:
            shutil.copytree(self.plans / "alpha", self.plans / name)
            (self.plans / name / "STATE.md").write_text(body.replace("| Plan approval | approved |", f"| Plan approval | {state} |"))
        self.start()
        found = self.workstreams()
        for name, state, is_open, _ in rows:
            with self.subTest(state, plan=name):
                gate = next(g for g in found[name]["gates"] if g["name"] == "Plan approval")
                self.assertEqual(gate["open"], is_open)
                self.assertEqual("Approve the plan" in [a["text"] for a in found[name]["needsYou"]], is_open)
        self.assertEqual((found["new"]["phase"], found["old"]["phase"]), (1, 0))
        ticket = self.plans / "new/tickets/01-first-thing.md"
        stream = self.stream()
        ticket.write_text(ticket.read_text() + "More.\n")
        self.assertIsNotNone(stream.wait(lambda s: self.workstreams(s)["new"]["gates"][0]["open"], 8), "a change after the approval was not seen")

    def test_an_entry_that_is_no_file_opens_the_gate_again(self):
        state = self.plans / "alpha/STATE.md"
        self.start()
        now = self.get("/api/workstreams/alpha/docs")["version"]
        state.write_text(state.read_text().replace("| Plan approval | approved |", f"| Plan approval | approved, version {now} |"))
        stream = self.stream()
        is_open = lambda want: lambda s: self.workstreams(s)["alpha"]["gates"][0]["open"] == want and now in self.workstreams(s)["alpha"]["gates"][0]["state"]
        self.assertTrue(is_open(False)(self.get("/api/snapshot")) or stream.wait(is_open(False), 8))
        goal, pipe = self.plans / "alpha/goal.md", self.plans / "alpha/tickets/09.md"
        outside = self.dir / "goal.md"

        def link():
            shutil.copy2(goal, outside)  # with the same time and size
            goal.unlink()
            goal.symlink_to(outside)

        def back():
            goal.unlink()
            shutil.copy2(outside, goal)

        changes = [(lambda: pipe.symlink_to("nowhere"), pipe.unlink), (pipe.mkdir, pipe.rmdir), (link, back)]
        if sys.platform != "darwin":  # macOS sends no event when a named pipe is made
            changes.append((lambda: os.mkfifo(pipe), pipe.unlink))
        for change, undo in changes:
            change()
            self.assertIsNotNone(stream.wait(is_open(True), 8), "the gate stayed closed")
            undo()
            self.assertIsNotNone(stream.wait(is_open(False), 8), "the gate stayed open")


if __name__ == "__main__":
    unittest.main()
