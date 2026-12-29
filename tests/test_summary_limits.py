"""When the small model is asked, how often, and what happens when it does not answer."""
import unittest

from .case import BRIEF, MAIN, SummaryCase


class SummaryLimitSpec(SummaryCase):
    """Limits, failures and the switch."""

    def falls_back(self, note, body=None):
        if body:
            self.fake(body=body)
        self.alone(self.user(BRIEF, -60), self.tool_use("t", at=-20))
        path = self.session("other", self.user(BRIEF, -50), self.tool_use("t", at=-10))
        stream = self.run_board()
        self.assertIsNotNone(stream.wait(lambda s: s["summaries"]["note"].startswith(note), 8), note)
        used = self.get("/api/health")["summaries"]["today"]
        self.assertEqual(self.two_changes(path, stream), used)
        self.assertLessEqual(used, 2)
        self.assertEqual({a["story"]["from"] for a in self.agents().values()} - {"board", "agent"}, set())
        self.assertIn("late", self.agents()["solo"]["story"]["goal"])
        self.assertTrue(self.get("/api/health")["summaries"]["note"].startswith(note))

    def test_a_crash_falls_back_and_waits(self):
        self.falls_back("The last summary failed", "exit 1")

    def test_a_broken_reply_falls_back_and_waits(self):
        self.falls_back("The last summary failed", "echo not json")

    def test_a_wrong_answer_falls_back_and_waits(self):
        self.falls_back("The last summary failed", """echo '{"is_error": false, "structured_output": {"now": 3}}'""")

    def test_a_reply_that_never_comes_falls_back_and_waits(self):
        self.falls_back("The last summary failed", "sleep 20")

    def test_a_missing_login_falls_back_and_waits(self):
        self.falls_back("Claude is not logged in", """echo '{"is_error": true, "result": "Not logged in. Please run /login"}'""")

    def test_a_missing_claude_falls_back_and_waits(self):
        self.falls_back("The claude command was not found")

    def test_the_limits_hold(self):
        # Each call writes how many run at that moment.
        count = f'mkdir "{self.dir}/run.$$"; ls -d "{self.dir}"/run.* | wc -l >> "{self.dir}/busy"; sleep 0.3; rmdir "{self.dir}/run.$$"'
        self.fake(self.ANSWER, body=f'{count}; cat "{self.dir}/reply.json"')
        path = self.alone(self.user(BRIEF, -60), self.tool_use("t", at=-20))
        for n in range(6):
            self.session(f"more{n}", self.user(BRIEF, -60), self.tool_use("t", at=-20 - n))
        stream = self.run_board("--summary-limit", "4")
        self.assertIsNotNone(stream.wait(lambda s: "limit of 4" in s["summaries"]["note"], 8))
        self.assertEqual(self.two_changes(path, stream), 4)
        self.assertEqual(self.calls(), 4)
        self.assertEqual(max(map(int, (self.dir / "busy").read_text().split())), 2)

    def test_an_agent_is_asked_about_once_in_two_minutes(self):
        self.fake(self.ANSWER)
        path = self.alone(self.user(BRIEF, -60), self.tool_use("t", at=-20))
        stream = self.run_board()
        self.told(stream)
        self.assertEqual((self.two_changes(path, stream), self.calls()), (1, 1))

    def test_the_next_update_waits_the_whole_two_minutes(self):
        state = self.dir / "state"
        state.mkdir()
        got = self.node(f"""
            import {{ Summaries }} from "{MAIN.parent / 'summary.ts'}";
            let asked = 0, ended;
            const start = Date.now(), agent = {{ id: "solo", lastAt: new Date(start).toISOString(), account: {{ name: "me" }} }};
            const built = {{ snapshot: {{ agents: [agent], workstreams: [] }}, transcripts: {{ get() {{ asked++; throw new Error("no transcript"); }} }} }};
            const board = new Summaries(true, "{state}", () => ended(), {{ daily: 9, seconds: 1 }});
            const counts = [];
            for (const seconds of [0, 119, 120]) {{
              const before = asked, end = new Promise((done) => (ended = done));
              board.look(built, new Map([["solo", {{}}]]), new Map([["me", "/login"]]), start + seconds * 1000);
              if (asked > before) await end;
              counts.push(asked);
            }}
            console.log(JSON.stringify(counts));
        """)
        self.assertEqual(got, [1, 1, 2])

    def test_nobody_watching_costs_nothing(self):
        self.fake(self.ANSWER)
        self.alone(self.user(BRIEF, -60), self.tool_use("t", at=-20))
        self.run_board(viewer=False)
        for _ in range(3):
            self.agents()
        self.assertEqual((self.get("/api/health")["summaries"]["today"], self.calls()), (0, 0))

    def test_the_switch_off_costs_nothing(self):
        self.fake(self.ANSWER)
        path = self.alone(self.user(BRIEF, -60), self.tool_use("t", at=-20))
        stream = self.run_board("--summaries", "off")
        self.assertEqual((self.two_changes(path, stream), self.calls()), (0, 0))
        self.assertEqual((self.get("/api/snapshot")["summaries"]["on"], self.get("/api/health")["summaries"]["on"]), (False, False))

    def test_two_boards_keep_the_summaries_of_both(self):
        self.fake(self.ANSWER)
        state = self.dir / "state"
        state.mkdir()
        for name in ("one", "two"):
            self.session(name, self.user(BRIEF, -60), self.tool_use("t", at=-20))
        got = self.node(f"""
            import {{ readFileSync }} from "node:fs";
            import {{ Summaries }} from "{MAIN.parent / 'summary.ts'}";
            import {{ Transcript }} from "{MAIN.parent / 'transcript.ts'}";
            process.env.PATH = "{self.bin}:" + process.env.PATH;
            const ended = {{}};
            const make = (name) => new Summaries(true, "{state}", () => ended[name](), {{ daily: 9, seconds: 10 }});
            const boards = {{ one: make("one"), two: make("two") }}; // both start before either saves
            for (const name of ["one", "two"]) {{
              const path = `{self.projects}/-work-loner/${{name}}.jsonl`, log = new Transcript(name, false, "plans");
              let at = 0;
              for (const line of readFileSync(path, "utf8").trim().split("\\n")) {{ log.line(Buffer.from(line), at); at += Buffer.byteLength(line) + 1; }}
              const file = {{ path, id: name, sessionId: name, sub: false, mtime: Date.now(), account: {{ name: "me", email: null }}, log, meta: null }};
              const agent = {{ id: name, lastAt: new Date().toISOString(), account: {{ name: "me" }}, name, status: "working", story: {{ goal: "", now: "", blocked: null }} }};
              const end = new Promise((done) => (ended[name] = done)), files = new Map([[name, file]]);
              boards[name].look({{ snapshot: {{ agents: [agent], workstreams: [] }}, transcripts: files, files, story: new Map(), shots: new Map() }}, files, new Map([["me", "/login"]]));
              await end;
            }}
            console.log(JSON.stringify(Object.keys(JSON.parse(readFileSync("{state}/summaries.json", "utf8")).agents).sort()));
        """)
        self.assertEqual(got, ["one", "two"])


if __name__ == "__main__":
    unittest.main()
