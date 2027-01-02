"""Running means that somebody is at work on it now."""
import json
import os
import subprocess
import time
import unittest

from .case import MAIN, BoardCase, stamp
from .machines_case import MachinesCase, eventually

HEAD = "# Shop\n\n## Tickets\n\n| NN | Ticket | Stage | Depends on | Branch | State | Proof | Notes |\n|---|---|---|---|---|---|---|---|\n"
DAY = 86_400


def plan(rows, slug="shop", part_of=None):
    """One row for each state, with a branch of its own."""
    head = HEAD.replace("# Shop\n", f"# {slug.title()}\n" + (f"\nPart of: {part_of}\n" if part_of else ""))
    return head + "".join(f"| {nn} | Thing {nn} | 1 | none | `feat/{slug}-{nn}` | {state} | | |\n" for nn, state in rows.items())


class RunningCase(BoardCase):
    def shop(self, rows, age=2 * DAY, root=None, slug="shop", part_of=None):
        path = (root or self.dir) / f"plans/{slug}/STATE.md"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(plan(rows, slug, part_of))
        os.utime(path, (time.time() - age,) * 2)
        return path

    def on(self, nn, name, start=-60, end=-30, ended=False, root=None):
        """A session on the branch of a task. It is at work until its turn ends."""
        branch = {"gitBranch": f"feat/shop-{nn}", "cwd": "/work/shop"}
        last = self.assistant({"type": "text", "text": "The page shows each thing now."}, at=end, reason="end_turn") if ended else self.tool_use("a", "make", at=end)
        return self.session(name, {**self.user("Go", start), **branch}, {**last, **branch}, folder="-work-shop", root=root)

    def runner(self, name="runner", end=-20, ended=False, root=None):
        """A session that runs the whole plan."""
        write = self.tool_use("w", name="Edit", file_path=str(self.dir / "plans/shop/STATE.md"), at=end - 5)
        last = self.assistant({"type": "text", "text": "All tasks have an owner now."}, at=end, reason="end_turn") if ended else self.tool_use("b", "make", at=end)
        return self.session(name, self.user(f"Run the plan {self.dir}/plans/shop", end - 30), write, self.tool_result("w", "ok", at=end - 4), last, folder="-work-shop", root=root)

    def work(self, snapshot=None, slug="shop"):
        return {t["nn"]: t["work"] and (t["work"]["is"], t["work"]["by"]) for t in self.workstreams(snapshot)[slug]["tasks"]}

    def task(self, nn, snapshot=None):
        return next(t for t in self.workstreams(snapshot)["shop"]["tasks"] if t["nn"] == nn)

    def process(self, session, at=0):
        made = subprocess.Popen(["sleep", "60"])
        self.addCleanup(made.wait)
        self.addCleanup(made.kill)
        (self.dir / f"claude/sessions/{made.pid}.json").write_text(json.dumps({"pid": made.pid, "sessionId": session, "status": "busy", "statusUpdatedAt": int((time.time() + at) * 1000)}))
        return made


class RunningSpec(RunningCase):
    """What the board says about each task, from its plan and its agents."""

    def test_only_a_task_with_somebody_at_work_runs(self):
        self.shop({"01": "building", "02": "building", "03": "building", "04": "not started", "05": "in review", "06": "not started", "07": "merged to main"})
        self.on("01", "busy")
        self.on("02", "over", -50_000, -40_000, ended=True)
        self.on("04", "early")
        self.on("05", "fixes")
        self.start()
        self.assertEqual(self.work(), {"01": ("running", "agent"), "02": ("stopped", "agent"), "03": ("stopped", "plan"), "04": ("running", "agent"), "05": ("running", "agent"), "06": None, "07": None})
        # The plan keeps its own words.
        self.assertEqual([self.task(nn)["state"] for nn in ("02", "04", "05")], ["building", "ready", "review"])

    def test_a_stopped_task_says_since_when(self):
        state = self.shop({"01": "building", "02": "building"})
        self.on("01", "over", -50_000, -40_000, ended=True)
        self.start()
        self.assertEqual(self.task("01")["work"]["since"], self.agents()["over"]["lastAt"])
        self.assertEqual(self.task("02")["work"]["since"][:19], time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(state.stat().st_mtime)))

    def test_a_task_whose_agent_asks_waits_for_the_person(self):
        self.shop({"01": "building"})
        path = self.on("01", "asks")
        self.append(path, self.assistant({"type": "tool_use", "id": "q", "name": "AskUserQuestion", "input": {"questions": [{"question": "Red or blue?"}]}}, at=-5))
        self.start()
        self.assertEqual(self.work(), {"01": ("waiting", "agent")})

    def test_a_lead_that_waits_for_its_helper_keeps_its_task_running(self):
        self.shop({"01": "building"})
        path = self.on("01", "boss", ended=True)
        child = path.parent / "boss/subagents/agent-helper.jsonl"
        child.parent.mkdir(parents=True)
        for r in (self.user("Help", -25), self.tool_use("b", "make", at=-10)):
            self.append(child, r)
        self.start()
        self.assertEqual(self.work(), {"01": ("running", "agent")})

    def test_an_agent_on_the_plan_without_a_task_leaves_it_open_who_has_it(self):
        self.shop({"01": "building", "02": "building", "03": "partial"})
        self.on("01", "over", -50_000, -40_000, ended=True)
        self.runner()
        self.start()
        self.assertEqual(self.work(), {"01": ("unknown", "others"), "02": ("unknown", "others"), "03": ("stopped", "plan")})

    def test_a_silent_command_of_half_an_hour_keeps_its_task_running(self):
        self.shop({"01": "building", "02": "building"})
        self.on("01", "long", -1900, -1800)
        self.process("long", -1801)
        path = self.on("02", "boss", -2000, -1900, ended=True)
        self.process("boss", -1900)
        child = path.parent / "boss/subagents/agent-helper.jsonl"
        child.parent.mkdir(parents=True)
        for r in (self.user("Help", -1890), self.tool_use("b", "make", at=-1800)):
            self.append(child, r)
        self.start()
        self.assertEqual(self.work(), {"01": ("running", "agent"), "02": ("running", "agent")})
        self.assertEqual({i: self.agents()[i]["status"] for i in ("long", "boss", "helper")}, {"long": "working", "boss": "working", "helper": "working"})

    def test_a_change_of_the_plan_alone_does_not_make_its_tasks_run(self):
        # Somebody that the board cannot see, such as Codex, can be at work on any of them.
        self.shop({"01": "building", "02": "building", "03": "half of it is merged"}, age=300)
        self.on("01", "over", -50_000, -40_000, ended=True)
        self.start()
        self.assertEqual(self.work(), {"01": ("unknown", "others"), "02": ("unknown", "others"), "03": ("stopped", "plan")})

    def test_a_change_while_the_page_is_open_leaves_the_other_tasks_open(self):
        state = self.shop({"01": "building", "02": "building"})
        self.on("01", "busy")
        self.start()
        stream = self.stream()
        self.assertEqual(self.work(stream.now), {"01": ("running", "agent"), "02": ("stopped", "plan")})
        os.utime(state)
        self.assertTrue(stream.wait(lambda s: self.work(s) == {"01": ("running", "agent"), "02": ("unknown", "others")}, 9), self.work())

    def test_a_lead_on_a_plan_leaves_the_tasks_of_its_parts_open(self):
        self.shop({"01": "building"})
        self.shop({"01": "building", "02": "partial"}, slug="till", part_of="shop")
        self.shop({"01": "building"}, slug="coins", part_of="till")
        self.shop({"01": "building"}, slug="other")
        self.runner()
        self.start()
        self.assertEqual({slug: self.work(slug=slug) for slug in ("shop", "till", "coins", "other")}, {
            "shop": {"01": ("unknown", "others")}, "till": {"01": ("unknown", "others"), "02": ("stopped", "plan")},
            "coins": {"01": ("unknown", "others")}, "other": {"01": ("stopped", "plan")},
        })

    def test_plans_that_name_each_other_in_a_circle_do_not_count_for_each_other(self):
        # The page shows those apart too. A part of one of them still belongs to it.
        self.shop({"01": "building"}, part_of="till")
        self.shop({"01": "building"}, slug="till", part_of="shop")
        self.shop({"01": "building"}, slug="self", part_of="self")
        self.shop({"01": "building"}, slug="coins", part_of="shop")
        self.runner()
        self.start()
        self.assertEqual({slug: self.work(slug=slug)["01"] for slug in ("shop", "till", "self", "coins")}, {
            "shop": ("unknown", "others"), "till": ("stopped", "plan"), "self": ("stopped", "plan"), "coins": ("unknown", "others"),
        })

    def test_a_plan_that_changed_half_an_hour_ago_does_not_count(self):
        self.shop({"01": "building"}, age=1800)
        self.start()
        self.assertEqual(self.work(), {"01": ("stopped", "plan")})

    def test_the_last_change_by_an_agent_that_stopped_is_no_sign_of_work(self):
        self.shop({"01": "building"}, age=300)
        self.runner(end=-295, ended=True)
        self.start()
        self.assertEqual(self.work(), {"01": ("stopped", "plan")})

    def test_words_that_nobody_can_know_do_not_run(self):
        odd = {
            "01": "deferred (second round)", "02": "folded into C4", "03": "closed: the owner picks the colour", "04": "superseded by 09", "05": "partial",
            "06": "server half merged (1a2b3c4d5e); the page after 15", "07": "search part done", "08": "PR open into main", "09": "rounds 2 and 4 walked; the door is fixed",
            "10": "waits for all above", "11": "running (without #12)", "12": "Part A done; Part B waits", "13": "built, review pending", "14": "ready at 1a2b3c4d5e",
            "15": "folded in review feedback, PR open", "16": "closed the gaps, building the page", "17": "closed", "18": "closed (by 05)", "19": "closed - no need", "20": "folded in the fixes",
        }
        self.shop(odd, age=60)
        self.start()
        tasks = {t["nn"]: (t["state"], t["work"] and f"{t['work']['is']} {t['work']['by']}") for t in self.workstreams()["shop"]["tasks"]}
        self.assertEqual(tasks, {
            **{nn: ("done", None) for nn in ("01", "02", "03", "04", "17", "18", "19")}, **{nn: ("building", "stopped plan") for nn in ("05", "06", "07", "12")},
            "08": ("review", None), "09": ("building", "unknown words"), "10": ("blocked", None), "11": ("building", "unknown others"), "13": ("review", None), "14": ("ready", None),
            "15": ("review", None), "16": ("building", "unknown words"), "20": ("building", "unknown words"),
        })

    def test_work_that_is_left_out_does_not_hold_the_plan_back(self):
        self.shop({"01": "merged to main", "02": "deferred (second round)"})
        self.start()
        self.assertEqual(self.workstreams()["shop"]["phase"], 3)

    def test_an_agent_that_stops_changes_the_page_without_a_change_of_the_plan(self):
        self.shop({"01": "building"})
        self.on("01", "busy")
        process = self.process("busy")
        self.start()
        stream = self.stream()
        self.assertEqual(self.work(stream.now), {"01": ("running", "agent")})
        process.kill()
        process.wait()
        self.assertTrue(stream.wait(lambda s: self.work(s) == {"01": ("stopped", "agent")}, 9), "it still runs")
        self.on("01", "next", -3, -1)
        self.assertTrue(stream.wait(lambda s: self.work(s) == {"01": ("running", "agent")}, 9), "it is still stopped")

    def test_the_words_agree_with_the_plan_state_skill(self):
        # kind() of its state.py gives these. A word that it does not know is "unclear" there.
        same = {
            "blocked: no key": "blocked", "waiting on 02": "blocked", "waiting for you": "blocked", "waits on 03": "blocked", "building": "building", "in progress": "building",
            "in review": "review", "review": "review", "ready to merge": "review", "ready for review": "review", "not started": "waiting", "todo": "waiting", "to do": "waiting",
            "planned": "waiting", "ready": "waiting", "ready at 1a2b3c": "waiting", "": "waiting", "merged to main": "main", "merged (#4)": "main", "merged to stage": "stage", "done": "done", "dropped: no": "done", "cancelled": "done",
        }
        made = self.node(f"""const {{ readWords }} = await import("{MAIN.parent / 'work.ts'}");
console.log(JSON.stringify({json.dumps(list(same))}.map((w) => readWords(w))));""")
        self.assertEqual(dict(zip(same, made)), same)


class RunningOnMachinesSpec(MachinesCase, RunningCase):
    """The same rule, when another machine has the agents."""

    def far_work(self, want):
        return eventually(lambda: self.work() == want, 8) or self.assertEqual(self.work(), want)

    def test_an_agent_of_another_machine_counts_here(self):
        def change(here, far):
            for root in (here, far):
                self.shop({"01": "building", "02": "building"}, root=root)
            self.on("01", "busy", root=far / "claude")

        self.pair(change=change)
        self.joined()
        self.assertEqual(self.work(), {"01": ("running", "agent"), "02": ("stopped", "plan")})

    def test_a_machine_that_is_quiet_leaves_it_open(self):
        def change(here, far):
            for root in (here, far):
                self.shop({"01": "building"}, root=root)
            self.on("01", "busy", root=far / "claude")

        self.pair("--quiet", "1", change=change)
        self.joined()
        self.mac.kill()
        self.far_work({"01": ("unknown", "away")})

    def test_a_lead_on_a_machine_that_is_quiet_leaves_the_tasks_open(self):
        def change(here, far):
            for age, root in enumerate((here, far)):
                self.shop({"01": "building", "02": "building"}, age=DAY + age, root=root)
                self.shop({"01": "building"}, slug="till", part_of="shop", age=DAY + age, root=root)
            self.on("01", "over", -50_000, -40_000, ended=True, root=here / "claude")
            self.runner(root=far / "claude")

        self.pair("--quiet", "1", change=change)
        self.joined()
        self.assertEqual((self.work(), self.work(slug="till")), ({"01": ("unknown", "others"), "02": ("unknown", "others")}, {"01": ("unknown", "others")}))
        self.mac.kill()
        self.far_work({"01": ("unknown", "away"), "02": ("unknown", "away")})
        self.assertEqual(self.work(slug="till"), {"01": ("unknown", "away")})
        self.assertEqual({t["work"]["machine"] for slug in ("shop", "till") for t in self.workstreams()[slug]["tasks"]}, {"mac"})

    def test_an_older_board_that_sends_no_such_field_gets_the_same_rule(self):
        self.shop({"01": "building", "02": "building"})
        self.on("01", "busy")
        self.start()
        old = self.get("/api/snapshot?own=1")
        for w in old["workstreams"]:
            for t in w["tasks"]:
                del t["work"]
            if w["id"] == "shop":
                w["id"] = "far-shop"
                w["tasks"][1]["stateText"] = "deferred (second round)"
                for t in w["tasks"]:
                    t["id"] = f"far-{t['id']}"
        old["own"]["plans"] = [{**p, "id": "far-shop"} for p in old["own"]["plans"] if p["id"] == "shop"]
        for a in old["agents"]:
            if a["workstreamId"] == "shop":
                a["workstreamId"] = "far-shop"
                a["taskId"] = a["taskId"] and f"far-{a['taskId']}"
        port = self.hostile({"/api/events": (200, json.dumps(old).encode())})
        (self.dir / "desk/plans").mkdir(parents=True)
        (self.dir / "desk/claude/projects").mkdir(parents=True)
        _, self.port = self.board("desk", "--name", "desk", "--peer", f"mac=http://127.0.0.1:{port}")
        found = eventually(lambda: self.workstreams().get("far-shop"))
        self.assertTrue(found, "the plan of the older board never came")
        self.assertEqual([(t["state"], t["work"] and t["work"]["is"]) for t in found["tasks"]], [("building", "running"), ("done", None)])


del RunningCase

if __name__ == "__main__":
    unittest.main()
