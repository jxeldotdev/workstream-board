import json
from pathlib import Path
import subprocess
import time
import unittest

from .case import BoardCase, MAIN


class StatusSpec(BoardCase):
    """Whether a session or subagent works, waits, rests or has stopped."""

    def status_file(self, session, pid, status="busy", **more):
        path = self.dir / f"claude/sessions/{pid}.json"
        path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps({"pid": pid, "sessionId": session, "status": status, "statusUpdatedAt": int(time.time() * 1000), **more}))
        return path

    def process(self):
        made = subprocess.Popen(["sleep", "60"])
        self.addCleanup(made.wait)
        self.addCleanup(made.kill)
        return made

    def test_a_session_whose_process_died_does_not_work(self):
        gone = self.process()
        gone.kill()
        gone.wait()
        for name, at in (("crashed", -60), ("crashed-long-ago", -3000), ("alive", -60), ("resumed", -60)):
            self.session(name, self.user("Go", at - 5), self.tool_use("a", "make", at=at))
        self.session("asked", self.user("Go", -70), self.assistant({"type": "tool_use", "id": "q", "name": "AskUserQuestion", "input": {}}, at=-60))
        child = self.projects / "-work-loner/crashed/subagents/agent-orphan.jsonl"
        child.parent.mkdir(parents=True)
        for r in (self.user("Help", -50), self.tool_use("b", "make", at=-40)):
            self.append(child, r)
        # One dead process number for each file, because the file name is the number.
        for n, name in enumerate(("crashed", "crashed-long-ago", "asked", "resumed")):
            self.status_file(name, gone.pid if not n else 4_190_000 + n, "waiting" if name == "asked" else "busy")
        self.status_file("alive", self.process().pid)
        self.status_file("resumed", self.process().pid)
        # A process number from another container says nothing here.
        self.session("elsewhere", self.user("Go", -65), self.tool_use("a", "make", at=-60))
        self.status_file("elsewhere", 4_190_009, pidDomain="linux:x:pid:[1]")
        self.start()
        agents = self.agents()
        self.assertEqual({i: agents[i]["status"] for i in ("crashed", "crashed-long-ago", "asked", "orphan", "alive", "resumed", "elsewhere")}, {
            "crashed": "idle", "crashed-long-ago": "stale", "asked": "idle", "orphan": "stale", "alive": "working", "resumed": "working", "elsewhere": "working",
        })

    def test_a_silent_command_works_while_its_process_runs(self):
        """Each wrote nothing for half an hour, and a tool call is open."""
        call = lambda: (self.user("Go", -1900), self.tool_use("a", "make", at=-1800))
        busy, now = -1801, time.time()
        for name, status, more in (("busy", "busy", {}), ("idle", "idle", {}), ("asks", "waiting", {}), ("old", "busy", {"startedAt": int((now - 60) * 1000)})):
            self.session(name, *call())
            self.status_file(name, self.process().pid, status, **{"statusUpdatedAt": int((now + busy) * 1000), **more})
        self.session("dead", *call())
        self.status_file("dead", 4_190_001)
        self.session("elsewhere", *call())
        self.status_file("elsewhere", 4_190_002, pidDomain="linux:x:pid:[1]")
        self.session("nobody", *call())
        self.session("thinks", self.user("Go", -1900), self.tool_use("a", "make", at=-1801), self.tool_result("a", "ok", at=-1800))
        self.status_file("thinks", self.process().pid)
        # A helper has no process of its own, and its session can rest.
        for name in ("idle", "asks", "dead", "old"):
            path = self.projects / f"-work-loner/{name}/subagents/agent-of-{name}.jsonl"
            path.parent.mkdir(parents=True)
            for r in call():
                self.append(path, r)
        self.start()
        agents = self.agents()
        self.assertEqual({i: agents[i]["status"] for i in ("busy", "asks", "old", "dead", "elsewhere", "nobody", "thinks", "of-idle", "of-asks", "of-dead", "of-old")}, {
            "busy": "working", "asks": "waiting", "old": "stale", "dead": "stale", "elsewhere": "stale", "nobody": "stale", "thinks": "stale",
            "of-idle": "working", "of-asks": "stale", "of-dead": "stale", "of-old": "stale",
        })

    def test_a_helper_that_its_lead_stopped_does_not_work(self):
        """Nothing in its own transcript tells it, and the process of the session goes on."""
        launch = {**self.tool_result("l-stopped", "ok", at=-1949), "toolUseResult": {"agentId": "stopped", "status": "async_launched"}}
        self.session("boss", self.user("Go", -1960), self.tool_use("l-stopped", name="Agent", at=-1950), launch, self.tool_use("l-cut", name="Agent", at=-1940), self.tool_use("l-runs", name="Agent", at=-1940),
                     self.tool_result("l-cut", "The user doesn't want to proceed", at=-1700, is_error=True), self.tool_use("s", name="TaskStop", task_id="stopped", at=-1700), self.tool_result("s", "ok", at=-1699))
        self.status_file("boss", self.process().pid)
        for name in ("stopped", "cut", "runs"):
            path = self.projects / f"-work-loner/boss/subagents/agent-{name}.jsonl"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.with_suffix(".meta.json").write_text(json.dumps({"description": name, "agentType": "x", "toolUseId": f"l-{name}"}))
            for r in (self.user("Help", -1900), self.tool_use("b", "make", at=-1800)):
                self.append(path, r)
        self.start()
        agents = self.agents()
        self.assertEqual({i: agents[i]["status"] for i in ("stopped", "cut", "runs", "boss")}, {"stopped": "stale", "cut": "stale", "runs": "working", "boss": "working"})

    def test_a_session_that_ends_while_the_board_runs_stops_working(self):
        self.session("ending", self.user("Go", -65), self.tool_use("a", "make", at=-60))
        process = self.process()
        path = self.status_file("ending", process.pid)
        self.start()
        self.assertEqual(self.agents()["ending"]["status"], "working")
        process.kill()
        process.wait()
        path.unlink()
        time.sleep(2.1)
        self.assertEqual(self.agents()["ending"]["status"], "idle")

    def test_a_closing_question_waits_only_while_its_process_lives(self):
        texts = {
            "real": "Done. Do you want the year on every row?", "closer": "Done. All tests pass. Anything else?",
            "help": "Fixed.\n\nIs there anything else you would like me to do?", "next": "All merged. What would you like to work on next?",
            "both": "Red or blue? Anything else?", "old": "Done. Do you want the year on every row?", "dead": "Red or blue?",
        }
        for name, text in texts.items():
            self.session(name, self.user("Go", -65), self.assistant({"type": "text", "text": text}, at=-60, reason="end_turn"))
            if name not in ("old", "dead"):
                self.status_file(name, self.process().pid, "idle")
        self.status_file("dead", 4_190_001, "idle")
        self.start()
        agents = self.agents()
        self.assertEqual({i: (agents[i]["status"], agents[i]["question"]) for i in texts}, {
            "real": ("waiting", "Do you want the year on every row?"), "both": ("waiting", "Red or blue?"),
            **{i: ("idle", None) for i in ("closer", "help", "next", "old", "dead")},
        })

    def test_a_subagent_that_an_error_stopped_is_not_done(self):
        notice = lambda child, status, at: self.user(f"<task-notification>\n<task-id>{child}</task-id>\n<status>{status}</status>\n</task-notification>", at)
        launch = lambda child, at: {**self.tool_result(f"l-{child}", "ok", at=at), "toolUseResult": {"agentId": child, "status": "async_launched"}}
        kinds = {"limited": "failed", "killed": "killed", "crashed": "failed", "fine": "completed", "again": "failed"}
        records = [self.user("Go", -300)]
        for child in kinds:
            records += [self.tool_use(f"l-{child}", name="Agent", description=child, at=-290), launch(child, -289)]
        self.session("boss", *records, *[notice(child, status, -60) for child, status in kinds.items()])
        own = {child: [self.user("Help", -280), self.tool_use("b", "make", at=-100)] for child in kinds}
        own["limited"].append({**self.assistant({"type": "text", "text": "API Error: 529 Overloaded"}, at=-61, reason="stop_sequence"), "isApiErrorMessage": True})
        own["again"].append(self.user("The coordinator sent a message while you were working:\nGo on", -20, isMeta=True))
        for child, lines in own.items():
            path = self.projects / f"-work-loner/boss/subagents/agent-{child}.jsonl"
            path.parent.mkdir(parents=True, exist_ok=True)
            for r in lines:
                self.append(path, r)
        self.start()
        agents = self.agents()
        self.assertEqual({c: agents[c]["status"] for c in kinds}, {"limited": "stale", "killed": "stale", "crashed": "stale", "fine": "done", "again": "working"})

    @unittest.skipUnless(Path("/proc/self/stat").exists(), "this computer has no /proc")
    def test_a_reused_process_number_is_not_the_old_session(self):
        for name in ("same", "reused"):
            self.session(name, self.user("Go", -80_000), self.assistant({"type": "text", "text": "Red or blue?"}, at=-79_000, reason="end_turn"))
        same, other = self.process(), self.process()
        ticks = Path(f"/proc/{same.pid}/stat").read_text().rpartition(")")[2].split()[19]
        self.status_file("same", same.pid, "idle", procStart=ticks)
        self.status_file("reused", other.pid, "idle", procStart="95")
        self.start()
        agents = self.agents()
        self.assertEqual((agents["same"]["status"], agents["reused"]["status"]), ("waiting", "idle"))

    def test_the_start_time_from_ps_tells_a_reused_process_number(self):
        # This decides without /proc, as on a Mac. A session cannot start before its process.
        same = self.process()
        got = self.node(f"""const {{ fromPs }} = await import("{MAIN.parent / 'alive.ts'}");
const now = Date.now(), made = [now, now - 86_400_000, 0].map((startedAt) => ({{ pid: {same.pid}, procStart: "", startedAt }}));
const alive = await fromPs([...made, {{ pid: 4190001, procStart: "", startedAt: now }}]);
console.log(JSON.stringify([...made, null].map((p) => alive.has(p))));""")
        self.assertEqual(got, [True, False, True, False])

    def test_a_question_ends_when_the_person_types_something_else(self):
        ask = {"type": "tool_use", "id": "q", "name": "AskUserQuestion", "input": {"questions": [{"question": "Red or blue?"}]}}
        # The session was killed at the question and resumed, so the question has no result.
        self.session("resumed", self.user("Go", -300), self.assistant(ask, at=-290), self.user("Forget that. Build the page.", -60), self.tool_use("b", "make", at=-20))
        self.status_file("resumed", self.process().pid)
        self.start()
        agent = self.agents()["resumed"]
        self.assertEqual((agent["status"], agent["question"], agent["story"]["needsYou"]), ("working", None, False))

    def test_a_permission_names_the_call_that_is_open(self):
        self.session("asks", self.user("Go", -60), self.tool_use("a", "rm x", at=-50, description="Delete the old backups"),
                     self.tool_use("b", name="Read", file_path="/a/readme.md", at=-49), self.tool_result("b", "text", at=-40))
        self.tool("tmux", "printf 'desk:0.1\\tasks\\twaiting\\tGo\\n'")
        self.start()
        self.assertEqual(self.agents()["asks"]["question"], "Permission to use Bash: Delete the old backups")


if __name__ == "__main__":
    unittest.main()
