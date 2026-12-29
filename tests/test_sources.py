import json
import os
import subprocess
import time
import unittest

from .case import BoardCase, LEAD, MAIN, NODE


class SourcesSpec(BoardCase):
    """Its sources and port, and that it stays quiet when nothing changed."""

    def test_stream_is_quiet_when_nothing_changed(self):
        self.start()
        stream = self.stream()
        self.assertIsNotNone(stream.wait(lambda s: True, 5))
        os.utime(self.lead)
        self.append(self.lead, {"type": "mode", "mode": "auto"})
        (self.plans / "alpha/notes.txt").write_text("not shown on the board")
        # The poll runs every 5 seconds, so this covers one full poll.
        changed = stream.wait(lambda s: s["agents"] is not None, 6.5)
        if changed:
            self.fail("a snapshot arrived although nothing on the board changed")

    def test_missing_tmux_and_gh_are_reported(self):
        self.start()
        deadline = time.monotonic() + 5
        while True:
            sources = {s["name"]: s for s in self.get("/api/snapshot")["sources"]}
            if not sources["github"]["ok"] or time.monotonic() > deadline:
                break
            time.sleep(0.1)
        self.assertEqual(sources["tmux"], {"name": "tmux", "ok": False, "note": "tmux is not installed"})
        self.assertEqual((sources["github"]["ok"], "not installed" in sources["github"]["note"]), (False, True))
        self.assertEqual((sources["plans"]["ok"], sources["claude"]["ok"]), (True, True))

    def test_pull_request_state_comes_from_gh(self):
        self.gh(review="APPROVED", checks="failure", merged_at="2026-01-02T00:00:00Z", created_at="2025-12-31T00:00:00Z", head={"ref": "feat/x", "sha": "abc"})
        self.start()
        stream = self.stream()
        pr = lambda s: self.workstreams(s)["alpha"]["prs"][0]
        snapshot = stream.wait(lambda s: pr(s)["state"] != "unknown", 5)
        self.assertIsNotNone(snapshot)
        self.assertEqual([pr(snapshot)[k] for k in ("title", "state", "checks", "review", "branch", "createdAt", "mergedAt")], ["Build it", "merged", "failing", "approved", "feat/x", "2025-12-31T00:00:00Z", "2026-01-02T00:00:00Z"])
        stream.wait(lambda s: False, 1)
        # One call asks for every pull request with its checks and reviews.
        self.assertEqual(len(self.gh_calls()), 1, self.gh_calls())

    def test_broken_lines_are_tolerated(self):
        self.append(self.lead, "{not json")
        self.append(self.lead, self.says("Still here."))
        whole = json.dumps(self.says("The line is whole now."))
        self.append(self.lead, whole[:80], end="")
        self.start()
        stream = self.stream()
        snapshot = stream.wait(lambda s: True, 5)
        self.assertEqual(self.agents(snapshot)[LEAD]["now"]["detail"], "Still here.")
        self.append(self.lead, whole[80:])
        self.assertIsNotNone(stream.wait(lambda s: self.agents(s)[LEAD]["now"]["detail"] == "The line is whole now.", 2))

    def test_health_and_taken_port(self):
        first = self.start()
        health = self.get("/api/health")
        self.assertEqual((health["app"], health["pid"]), ("workstream-board", first.pid))
        self.assertRegex(health["version"], r"^[0-9a-f]{12}$")
        taken = self.port
        second = self.start("--port", str(taken))
        self.assertNotEqual(self.port, taken)
        self.assertLess(self.port - taken, 10)
        self.assertEqual(self.get("/api/health")["pid"], second.pid)

    def test_one_odd_record_does_not_stop_the_transcript(self):
        path = self.session("odd", self.user("Fix the page", -60), self.tool_result("z", "x", at=-50, is_error=True),
                            self.assistant({"type": "text", "text": {"odd": 1}}, at=-40), self.assistant({"type": "text", "text": "The page is fixed."}, at=-30, reason="end_turn"))
        self.start()
        time.sleep(4.5)  # two more polls, each of which read the file again before
        self.append(path, self.assistant({"type": "text", "text": "It also works on a phone."}, at=-1, reason="end_turn"))
        time.sleep(2)
        agent = self.agents()["odd"]
        self.assertEqual((agent["now"]["detail"], agent["failed"]), ("It also works on a phone.", 1))
        self.assertEqual(len([f for f in self.get("/api/activity?limit=300") if f["agentId"] == "odd" and f["detail"] == "The page is fixed."]), 1)

    def test_every_page_of_reviews_and_checks_is_read_once(self):
        state = self.plans / "beta/STATE.md"
        state.write_text(state.read_text() + "\nSee [#7](https://github.com/example-org/alpha-app/pull/7).\n")
        pull = {"title": "Build it", "state": "open", "draft": False, "merged_at": None, "created_at": None, "updated_at": "2026-01-01T00:00:00Z", "head": {"ref": "x"}}
        first, second = self.gh_pull("DISMISSED", "success", pull, more=True), self.gh_pull("APPROVED", "failure", pull, after="end")
        self.gh_answers(first, second)
        self.start()
        of = lambda s: next(p for p in self.workstreams(s)["alpha"]["prs"] if p["number"] == 7)
        snapshot = self.stream().wait(lambda s: of(s)["review"] != "unknown", 8)
        self.assertIsNotNone(snapshot)
        self.assertEqual((of(snapshot)["review"], of(snapshot)["checks"]), ("approved", "failing"))
        self.assertEqual(len(self.gh_calls()), 2, self.gh_calls())

    def test_an_odd_address_is_refused_and_an_error_is_logged(self):
        server = self.start_with_scan('Plans.prototype.docs = async () => { throw new Error("the disk is full"); }; return scan.call(this);')
        self.assertEqual(self.request("//")[0], 400)
        self.assertEqual(self.request("/api/workstreams/alpha/docs")[0], 500)
        self.assertRegex(server.stderr.readline(), r"GET /api/workstreams failed: .*the disk is full")

    def test_a_file_that_is_no_socket_is_kept(self):
        note = self.dir / "notes.txt"
        note.write_text("mine")
        made = self.main("--socket", str(note), "--plans", str(self.plans), "--claude", str(self.dir / "claude"))
        self.assertEqual((made.returncode, note.read_text()), (1, "mine"))
        self.assertIn("is no socket", made.stderr)

    def test_the_options_can_be_checked_without_a_start(self):
        right, wrong = self.main("--check", "--days", "2"), self.main("--check", "--host", "0.0.0.0")
        self.assertEqual((right.returncode, right.stdout, wrong.returncode), (0, "", 2))
        self.assertIn("unknown option --host", wrong.stderr)

    def main(self, *args):
        return subprocess.run([NODE, str(MAIN), *args], capture_output=True, text=True, timeout=5, env={"HOME": str(self.dir)})

    def test_a_folder_that_gets_a_repository_later_is_seen(self):
        folder = self.dir / "new"
        (folder / ".git").mkdir(parents=True)
        got = self.node(f"""import {{ writeFileSync }} from "node:fs";
const {{ repoOf }} = await import("{MAIN.parent / 'git.ts'}");
const now = Date.now(), first = repoOf("{folder}", now).full;
writeFileSync("{folder}/.git/config", '[remote "origin"]\\n\\turl = https://github.com/acme/web.git\\n');
console.log(JSON.stringify([first, repoOf("{folder}", now + 1000).full, repoOf("{folder}", now + 61000).full]));""")
        self.assertEqual(got, [None, None, "acme/web"])


if __name__ == "__main__":
    unittest.main()
