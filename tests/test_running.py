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


def plan(rows):
    """One row for each state, with a branch of its own."""
    return HEAD + "".join(f"| {nn} | Thing {nn} | 1 | none | `feat/shop-{nn}` | {state} | | |\n" for nn, state in rows.items())


class RunningCase(BoardCase):
    def shop(self, rows, age=2 * DAY, root=None):
        path = (root or self.dir) / "plans/shop/STATE.md"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(plan(rows))
        os.utime(path, (time.time() - age,) * 2)
        return path

    def on(self, nn, name, start=-60, end=-30, ended=False, root=None):
        """A session on the branch of a task. It is at work until its turn ends."""
        branch = {"gitBranch": f"feat/shop-{nn}", "cwd": "/work/shop"}
        last = self.assistant({"type": "text", "text": "The page shows each thing now."}, at=end, reason="end_turn") if ended else self.tool_use("a", "make", at=end)
        return self.session(name, {**self.user("Go", start), **branch}, {**last, **branch}, folder="-work-shop", root=root)

    def runner(self, name="runner", end=-20, ended=False):
        """A session that runs the whole plan."""
        write = self.tool_use("w", name="Edit", file_path=str(self.dir / "plans/shop/STATE.md"), at=end - 5)
        last = self.assistant({"type": "text", "text": "All tasks have an owner now."}, at=end, reason="end_turn") if ended else self.tool_use("b", "make", at=end)
        return self.session(name, self.user(f"Run the plan {self.dir}/plans/shop", end - 30), write, self.tool_result("w", "ok", at=end - 4), last, folder="-work-shop")

    def work(self, snapshot=None):
        return {t["nn"]: t["work"] and (t["work"]["is"], t["work"]["by"]) for t in self.workstreams(snapshot)["shop"]["tasks"]}

    def task(self, nn, snapshot=None):
        return next(t for t in self.workstreams(snapshot)["shop"]["tasks"] if t["nn"] == nn)

    def process(self, session):
        made = subprocess.Popen(["sleep", "60"])
        self.addCleanup(made.wait)
        self.addCleanup(made.kill)
        (self.dir / f"claude/sessions/{made.pid}.json").write_text(json.dumps({"pid": made.pid, "sessionId": session, "status": "busy", "statusUpdatedAt": int(time.time() * 1000)}))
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

    def test_a_plan_that_changed_a_moment_ago_counts_when_nobody_is_seen(self):
        # Codex leaves no transcript here, so only the file tells that it works.
        self.shop({"01": "building", "02": "building", "03": "half of it is merged"}, age=300)
        self.on("01", "over", -50_000, -40_000, ended=True)
        self.start()
        self.assertEqual(self.work(), {"01": ("unknown", "others"), "02": ("running", "plan"), "03": ("stopped", "plan")})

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
        }
        self.shop(odd, age=60)
        self.start()
        tasks = {t["nn"]: (t["state"], t["work"] and f"{t['work']['is']} {t['work']['by']}") for t in self.workstreams()["shop"]["tasks"]}
        self.assertEqual(tasks, {
            **{nn: ("done", None) for nn in ("01", "02", "03", "04")}, **{nn: ("building", "stopped plan") for nn in ("05", "06", "07", "12")},
            "08": ("review", None), "09": ("building", "unknown words"), "10": ("blocked", None), "11": ("building", "running plan"), "13": ("review", None), "14": ("ready", None),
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
