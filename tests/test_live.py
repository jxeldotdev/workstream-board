from datetime import datetime, timezone
import json
import os
import queue
import shutil
import subprocess
import time
import unittest

from .case import BoardCase, BRANCHED, LEAD, LONER, MAIN, NODE, SILENT, stamp
from .machines_case import eventually


class LiveSpec(BoardCase):
    """What the server sends while files change."""

    def test_a_message_from_the_lead_gives_a_finished_agent_new_work(self):
        worker = self.projects / f"-work-alpha-app/{LEAD}/subagents/agent-worker1.jsonl"
        turn = lambda content, reason: {**self.says(""), "message": {"role": "assistant", "content": content, "stop_reason": reason}}
        self.append(worker, turn([{"type": "tool_use", "id": "h1", "name": "SubagentHandback", "input": {"message": "Done"}}], "tool_use"))
        self.start()
        stream = self.stream()
        look = lambda s: (self.agents(s)["worker1"]["status"], self.agents(s)["worker1"]["taskId"])
        self.assertIsNotNone(stream.wait(lambda s: look(s) == ("done", "alpha/02"), 3))
        message = "The coordinator sent a message while you were working:\nNow build plans/alpha/tickets/03-third-thing.md"
        self.append(worker, {"type": "user", "timestamp": stamp(), "isMeta": True, "message": {"role": "user", "content": [{"type": "text", "text": message}]}})
        self.assertIsNotNone(stream.wait(lambda s: look(s) == ("working", "alpha/03"), 2))
        # A later message that names only the plan folder keeps the task.
        queued = {"type": "queued_command", "prompt": "Read plans/alpha/goal.md again.", "isMeta": True, "origin": {"kind": "coordinator"}}
        self.append(worker, {"type": "attachment", "timestamp": stamp(), "attachment": queued})
        after = stream.wait(lambda s: self.agents(s)["worker1"]["now"]["detail"].startswith("Read plans"), 2)
        self.assertIsNotNone(after)
        self.assertEqual(look(after), ("working", "alpha/03"))

    def test_a_lead_with_working_subagents_is_waiting_for_them(self):
        ended = {"role": "assistant", "content": [{"type": "text", "text": "Two agents run now."}], "stop_reason": "end_turn"}
        self.append(self.lead, {"type": "user", "timestamp": stamp(), "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t4", "content": "ok"}]}})
        self.append(self.lead, {**self.says(""), "message": ended})
        self.start()
        stream = self.stream()
        look = lambda s: (self.agents(s)[LEAD]["status"], self.agents(s)[LEAD]["now"]["label"])
        # The helper is done, so only the worker counts.
        self.assertIsNotNone(stream.wait(lambda s: look(s) == ("working", "Waiting for 1 agent"), 3))
        worker = self.projects / f"-work-alpha-app/{LEAD}/subagents/agent-worker1.jsonl"
        self.append(worker, {**self.says(""), "message": ended})
        self.assertIsNotNone(stream.wait(lambda s: look(s) == ("idle", "Says"), 2))

    def test_state_edit_reaches_the_stream_within_two_seconds(self):
        self.start()
        stream = self.stream()
        self.assertIsNotNone(stream.wait(lambda s: True, 5))
        state = self.plans / "alpha/STATE.md"
        state.write_text(state.read_text().replace("| building | | |", "| merged to stage | | |"))
        moved = lambda s: {t["nn"]: t["state"] for t in self.workstreams(s)["alpha"]["tasks"]}
        snapshot = stream.wait(lambda s: moved(s)["02"] == "stage", 2)
        self.assertIsNotNone(snapshot, "no change arrived")
        self.assertEqual(moved(snapshot)["03"], "ready")

    def test_transcript_append_reaches_the_stream_within_two_seconds(self):
        self.start()
        stream = self.stream()
        self.assertIsNotNone(stream.wait(lambda s: True, 5))
        self.append(self.lead, self.says("Now I check the header."))
        arrived = stream.wait(lambda s: self.agents(s)[LEAD]["now"]["detail"] == "Now I check the header.", 2)
        self.assertIsNotNone(arrived, "no change arrived")
        newest = self.get(f"/api/activity?own=1&agents={LEAD}&limit=2")
        self.assertEqual([a["detail"] for a in newest], ["Now I check the header.", "Run the tests"])

    def test_new_session_reaches_the_stream_within_two_seconds(self):
        self.start()
        stream = self.stream()
        self.assertIsNotNone(stream.wait(lambda s: True, 5))
        record = {"type": "user", "timestamp": stamp(), "cwd": "/work/new-repo", "message": {"role": "user", "content": "Start here"}}
        path = self.projects / "-work-new-repo/55555555.jsonl"
        path.parent.mkdir()
        self.append(path, record)
        self.assertIsNotNone(stream.wait(lambda s: "unplanned-new-repo" in self.workstreams(s), 2), "no change arrived")

    def test_task_changes_are_seen_kept_and_never_invented(self):
        state = self.plans / "alpha/STATE.md"
        move = lambda old, new: state.write_text(state.read_text().replace(old, new, 1))
        changes = lambda: {t["nn"]: t["changes"] for t in self.workstreams()["alpha"]["tasks"] if t["changes"]}
        first = self.start()
        self.assertEqual(changes(), {})
        before = stamp(-1)
        # Nobody has the page open.
        move("| building | | |", "| in review | | |")
        deadline = time.monotonic() + 8
        saved = lambda: list((self.dir / ".local/state/workstream-board").glob("changes-*.json"))
        while not saved():
            self.assertLess(time.monotonic(), deadline, "the change was not seen")
            time.sleep(0.1)
        seen = changes()
        self.assertEqual([(nn, [c["state"] for c in list_]) for nn, list_ in seen.items()], [("02", ["review"])])
        self.assertTrue(before <= seen["02"][0]["at"] <= stamp(1))
        self.assertEqual(saved()[0].stat().st_mode & 0o077, 0)
        first.kill()
        first.wait()
        move("| in review | | |", "| merged to stage | | |")
        self.start()
        self.assertEqual(changes(), seen)
        move("| merged to stage | | |", "| merged to main | | |")
        self.assertIsNotNone(self.stream().wait(lambda s: len(self.workstreams(s)["alpha"]["tasks"][1]["changes"]) == 2, 3))
        self.assertEqual([c["state"] for c in changes()["02"]], ["review", "main"])

    def test_a_change_after_a_pause_has_no_known_time(self):
        script = f"""import {{ Changes }} from "{MAIN.parent / 'changes.ts'}";
const c = new Changes("{self.dir}", "/plans"), look = (state, s) => c.look(new Map([["a/01", state]]), s * 1000);
look("ready", 1000); look("building", 1005); look("review", 1300); look("main", 1305); look("main", 1310);
console.log(JSON.stringify(c.get("a/01").map((x) => [x.state, Date.parse(x.at) / 1000])));"""
        made = subprocess.run([NODE, "--input-type=module-typescript", "-e", script], capture_output=True, text=True)
        self.assertEqual(json.loads(made.stdout or "null"), [["building", 1005], ["main", 1305]], made.stderr)

    def test_the_feed_covers_all_workstreams_and_streams_new_items(self):
        self.start()
        feed = self.get("/api/activity")
        self.assertEqual({f["agentId"] for f in feed}, {LEAD, "worker1", "helper1", BRANCHED, LONER, SILENT})
        self.assertEqual([f["at"] for f in feed], sorted((f["at"] for f in feed), reverse=True))
        self.assertEqual(self.get("/api/activity?limit=2"), feed[:2])
        # "Show earlier" walks back to the first item, also when several share one moment.
        self.append(self.lead, {"type": "assistant", "timestamp": feed[4]["at"], "message": {"role": "assistant", "content": [{"type": "text", "text": t} for t in ("One.", "Two.")]}})
        time.sleep(2.1)
        feed, got = self.get("/api/activity"), []
        while page := self.get("/api/activity?limit=2" + (f"&before={got[-1]['at']}" if got else "")):
            got += page
        self.assertEqual(sorted(got, key=json.dumps), sorted(feed, key=json.dumps))
        own = self.get("/api/workstreams/alpha/activity")
        self.assertEqual(self.get(f"/api/workstreams/alpha/activity?before={own[1]['at']}"), [f for f in own if f["at"] < own[1]["at"]])
        self.assertEqual(self.request("/api/activity?before=yesterday")[0], 400)
        stream = self.stream()
        self.assertIsNotNone(stream.wait(lambda s: True, 5))
        self.append(self.lead, self.says("A new thing."))
        self.append(self.lead, self.tool_use("n1", "cat x", description="Look at the page"))
        items = stream.news.get(timeout=2)
        self.assertEqual([(f["agentId"], f["label"], f["detail"]) for f in items], [(LEAD, "Bash", "Look at the page"), (LEAD, "Says", "A new thing.")])
        self.assertEqual(set(items[0]), set(feed[0]))
        # The picture comes with the result, so the same item is sent again with it.
        picture = {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "iVBORw0KGgo="}}
        self.append(self.lead, self.tool_result("n1", [picture]))
        again = stream.news.get(timeout=2)
        self.assertEqual([{**f, "shotId": None, "ok": None} for f in again], [items[0]])
        self.assertTrue(again[0]["ok"])
        self.assertEqual(self.request(f"/api/shots/{again[0]['shotId']}")[0], 200)
        self.append(self.lead, self.tool_use("n2", "false", description="Fail"))
        self.assertEqual([f["ok"] for f in stream.news.get(timeout=2)], [None])
        self.append(self.lead, self.tool_result("n2", "Exit code 1", is_error=True))
        failed = stream.news.get(timeout=2)
        self.assertEqual([(f["label"], f["detail"], f["ok"]) for f in failed], [("Bash", "Fail", False)])
        self.assertEqual(self.agents()[LEAD]["failed"], 1)
        # A feed item and its output have one id.
        entry = self.get(f"/api/agents/{LEAD}/output/{failed[0]['entryId']}")
        self.assertEqual((entry["id"], entry["title"], entry["output"], entry["ok"]), (failed[0]["entryId"], "Fail", "Exit code 1", False))
        ids = {e["id"] for e in self.output(LEAD, "?limit=100")["entries"]}
        self.assertLessEqual({f["entryId"] for f in self.get("/api/activity?limit=300") if f["agentId"] == LEAD}, ids)
        self.assertTrue(stream.news.empty())

    def test_the_page_hears_when_a_refresh_fails(self):
        flag = self.dir / "fail"
        self.start_with_scan(f'if (existsSync("{flag}")) throw new Error("made to fail"); return scan.call(this);')
        stream = self.stream()
        good = stream.wait(lambda s: True, 5)
        flag.touch()
        self.append(self.plans / "alpha/STATE.md", "")
        stale = stream.stale.get(timeout=7)
        self.assertEqual(set(stale), {"since"})
        self.assertTrue(good["at"] <= stale["since"] <= stamp(1), stale)
        # A page that opens now gets the old data and the same warning, and the data addresses still answer.
        late = self.stream()
        self.assertIsNotNone(late.wait(lambda s: s["at"] == stale["since"], 3))
        self.assertEqual(late.stale.get(timeout=2), stale)
        self.assertEqual(self.request("/api/workstreams/alpha/docs")[0], 200)
        with self.assertRaises(queue.Empty):
            stream.stale.get(timeout=0.5)
        # The same data comes again when the board can read, so the page knows that it is current.
        flag.unlink()
        self.assertIsNotNone(stream.wait(lambda s: s["at"] > stale["since"], 7))

    def test_a_replaced_plan_folder_is_still_watched(self):
        self.start()
        stream = self.stream()
        title = lambda s: self.workstreams(s)["beta"]["title"]
        self.assertIsNotNone(stream.wait(lambda s: True, 5))
        folder, state = self.plans / "beta", (self.plans / "beta/STATE.md").read_text()
        # Both ways: a new folder moved over the name, and one that is deleted and made again.
        for n in range(2):
            if n:
                shutil.rmtree(folder)
                folder.mkdir()
            else:
                folder.rename(self.dir / "old-beta")
                (self.dir / "new-beta").mkdir()
                (self.dir / "new-beta").rename(folder)
            (folder / "STATE.md").write_text(state.replace("# ", f"# New {n} ", 1))
            self.assertIsNotNone(stream.wait(lambda s: "beta" in self.workstreams(s) and f"New {n}" in title(s), 7))
            time.sleep(0.7)
            # Three edits in a row, because one of them can fall on the check that runs every 5 seconds.
            for edit in range(3):
                (folder / "STATE.md").write_text(state.replace("# ", f"# Edit {n}{edit} ", 1))
                self.assertIsNotNone(stream.wait(lambda s: f"Edit {n}{edit}" in title(s), 1.5), "the new folder is not watched")

    def test_only_a_changed_plan_file_gives_a_new_stamp(self):
        self.start()
        stream = self.stream()
        first = stream.wait(lambda s: True, 5)
        stamp_of = lambda s: self.workstreams(s)["alpha"]["filesStamp"]
        self.assertTrue(stamp_of(first))
        self.append(self.lead, self.says("One more thing works."))
        later = stream.wait(lambda s: self.agents(s)[LEAD]["now"]["detail"] == "One more thing works.", 3)
        self.assertEqual(stamp_of(later), stamp_of(first))
        (self.plans / "alpha/plan.md").write_text("# Another plan\n\nLonger than before.\n")
        self.assertIsNotNone(stream.wait(lambda s: stamp_of(s) != stamp_of(first), 3))

    def test_a_change_of_any_plan_file_is_the_last_change_of_the_plan(self):
        old = time.time() - 9 * 86400
        for path in self.plans.rglob("*"):
            os.utime(path, (old, old))
        self.start()
        day = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%d")
        beta = lambda: self.workstreams()["beta"]
        self.assertEqual((beta()["updatedAt"][:10], beta()["planAt"][:10]), (day(old), day(old)))
        for n, name in enumerate(["plan.md", "tickets/01-new.md", "research/new.md"], 1):
            path, at = self.plans / "beta" / name, old + n * 86400
            path.parent.mkdir(exist_ok=True)
            path.write_text(f"# New {n}\n")
            os.utime(path, (at, at))
            self.assertTrue(eventually(lambda: beta()["updatedAt"][:10] == day(at), 10), name)
            self.assertEqual(beta()["planAt"][:10], day(old))


if __name__ == "__main__":
    unittest.main()
