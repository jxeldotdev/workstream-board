"""Two computers with a board each, and Cloudflare's own local R2. Everything goes through the commands, the boards and the files, as for a person."""
import http.client
import json
import re
import shutil
import socket
import subprocess
import threading
import time
import unittest

from .sync_case import Driver
from .test_messages_command import BRIEF
from .test_sync_command import Computer, Keys, SyncCommandCase, TOKEN
from .test_sync_pictures import needs_sharp
from .test_sync_rules import STATE, state

ARRIVES = 20  # seconds. About 7 are usual, and a busy computer is slower


class Home(Computer):
    """A computer whose board a person looks at."""

    def ask(self, path, body=None, **headers):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        try:
            connection.request("GET" if body is None else "POST", path, None if body is None else json.dumps(body), headers)
            answer = connection.getresponse()
            return answer.status, answer.headers["Content-Type"], answer.read()
        finally:
            connection.close()

    def board(self):
        return json.loads(self.ask("/api/snapshot")[2])

    def sync_on_board(self):
        return self.board()["sync"]

    def reads(self, name):
        """The text of a document on the board, or None."""
        plan, path = name.split("/", 1)
        status, _, body = self.ask(f"/api/workstreams/{plan}/docs")
        if status != 200:
            return None
        return next((d["markdown"] for d in json.loads(body)["docs"] if d["name"] == path), None)

    def messages(self):
        return json.loads(self.ask("/api/messages")[2])

    def answers(self, thread, decision, key):
        here = f"http://127.0.0.1:{self.port}"
        body = {"type": "answer", "thread": thread, "decision": decision, "key": key, "text": ""}
        return self.ask("/api/messages", body, **{"Origin": here, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json", "X-Board-Token": self.messages()["token"]})[0]

    def msg(self, *args, stdin=""):
        got = subprocess.run(["bash", str(self.case.copy.command), "msg", *args], env=self.environment(), input=stdin, capture_output=True, text=True, timeout=30)
        self.case.assertEqual(got.returncode, 0, got.stderr)
        return got.stdout.strip()

    def text(self, name):
        path = self.plans / name
        return path.read_text() if path.exists() else None

    def documents(self):
        """Every document but the copies in conflicts/."""
        return {name: text for name, text in self.docs().items() if "/conflicts/" not in name}

    def copies(self):
        """What the sync put in conflicts/, by the path in the plans folder."""
        return {str(p.relative_to(self.plans)): p.read_text() for p in self.plans.glob("*/conflicts/**/*.md")}


class RoundTrip(SyncCommandCase):
    kind = Home

    def setUp(self):
        super().setUp()
        self.bob = Home(self, "bob")
        self.ann.write("trains/STATE.md", STATE)
        self.ann.write("trains/plan.md", "# Plan\n\nDraw it.\n")
        self.ann.write("trains/tickets/01-map.md", "Draw the map.\n")

    def begin(self):
        """Ann turns it on, and then Bob, who has no plans yet."""
        self.remote(self.ann)
        self.until(lambda: len(self.plans_in_bucket()) == 3)
        self.remote(self.bob)
        self.until(self.is_same, ARRIVES)

    def is_same(self):
        return self.ann.documents() == self.bob.documents() != {}

    @needs_sharp
    def test_what_one_computer_makes_reaches_the_other(self):
        """Plans, a question with its answer, the work of an agent in the cloud, and a picture, which takes the longest."""
        self.begin()
        shot, before = self.draw()
        self.changes_go_both_ways()
        self.question_is_answered_there()
        self.agent_without_a_board_joins()
        (shown,) = self.until(lambda: self.bob.board()["shots"], 90)
        status, kind, body = self.bob.ask(f"/api/shots/{shown['id']}")
        self.assertEqual((status, kind, shown["width"], shown["height"]), (200, "image/webp", 500, 300))
        self.assertLess(len(body), len(before))
        # The original stays, and the copy is not in the plan.
        self.assertEqual(shot.read_bytes(), before)
        self.assertFalse((self.bob.plans / "trains/shots").exists())

    def draw(self):
        shot = self.ann.plans / "trains/shots/01-map.png"
        driver = Driver()
        self.addCleanup(driver.close)
        driver.ask("draw", path=str(shot), width=500, height=300, noise=True)
        return shot, shot.read_bytes()

    def changes_go_both_ways(self):
        self.ann.write("trains/plan.md", "# Plan\n\nDraw it in blue.\n")
        self.ann.write("boats/STATE.md", STATE.replace("Late trains", "Late boats"))
        self.until(lambda: "blue" in (self.bob.reads("trains/plan.md") or ""), ARRIVES)
        self.until(lambda: "Late boats" in [w["title"] for w in self.bob.board()["workstreams"]], ARRIVES)
        self.bob.write("trains/tickets/01-map.md", "Draw the map with stations.\n")
        self.until(lambda: self.ann.text("trains/tickets/01-map.md") == "Draw the map with stations.\n", ARRIVES)
        self.until(self.is_same, ARRIVES)
        self.assertEqual((self.ann.copies(), self.bob.copies()), ({}, {}))

    def question_is_answered_there(self):
        thread = self.ann.msg("new", "Late trains", "--as", "drawer")
        decision = json.loads(self.ann.msg("ask", thread, "--file", "-", "--json", "--as", "drawer", stdin=json.dumps(BRIEF)))["decision"]
        self.until(lambda: decision in json.dumps(self.bob.messages()), ARRIVES)
        self.assertEqual(self.bob.answers(thread, decision, "b"), 201)
        self.assertIn("b (Draw our own lines)", self.ann.msg("inbox", "--as", "drawer"))

    def agent_without_a_board_joins(self):
        """It has the keys only in its environment, and ends after each command."""
        cloud = Home(self, "cloud", keys=False)
        cloud.once(env=Keys.KEY)
        self.assertEqual(cloud.documents(), self.ann.documents())
        cloud.write("trains/STATE.md", state(STATE, "03", "building"))
        cloud.sync("--bucket", self.address, "--once", env=Keys.KEY)
        self.until(lambda: self.ann.text("trains/STATE.md") == state(STATE, "03", "building") == self.bob.text("trains/STATE.md"), ARRIVES)

    def test_two_changes_at_once(self):
        self.begin()
        self.changes_to_two_tickets_both_survive()
        self.changes_to_one_line_keep_both_texts()

    def changes_to_two_tickets_both_survive(self):
        # Both are written before either can have arrived.
        self.ann.write("trains/STATE.md", state(STATE, "01", "done"))
        self.bob.write("trains/STATE.md", state(STATE, "02", "blocked"))
        both = state(state(STATE, "01", "done"), "02", "blocked")
        self.until(lambda: self.ann.text("trains/STATE.md") == both == self.bob.text("trains/STATE.md"), ARRIVES)
        self.until(lambda: self.plans_in_bucket()["trains/STATE.md"] == both, ARRIVES)
        self.assertEqual((self.ann.copies(), self.bob.copies()), ({}, {}))

    def changes_to_one_line_keep_both_texts(self):
        texts = {"# Plan\n\nDraw it in red.\n", "# Plan\n\nDraw it in green.\n"}
        for who, text in zip((self.ann, self.bob), sorted(texts)):
            who.write("trains/plan.md", text)
        self.until(lambda: self.ann.copies() or self.bob.copies(), ARRIVES)
        self.until(self.is_same, ARRIVES)
        # Who came second has his own text in a copy. The file is the same on both sides.
        (loser,) = [who for who in (self.ann, self.bob) if who.copies()]
        ((copy, kept),) = loser.copies().items()
        self.assertEqual({self.ann.text("trains/plan.md"), kept}, texts)
        self.assertNotIn(copy, self.plans_in_bucket())
        (shown,) = self.until(lambda: loser.sync_on_board()["conflicts"])
        self.assertEqual((shown["path"], f"trains/{shown['copy']}"), ("plan.md", copy))
        self.assertIn(copy, loser.sync("status"))

    def test_deletions(self):
        """One file goes and can come back. A whole plan waits until the person confirms."""
        self.ann.write("boats/STATE.md", STATE.replace("Late trains", "Late boats"))
        self.ann.write("boats/plan.md", "Row.\n")
        self.remote(self.ann)
        self.remote(self.bob)
        self.until(lambda: self.is_same() and len(self.bob.documents()) == 5, ARRIVES)
        (self.bob.plans / "boats/plan.md").unlink()
        shutil.rmtree(self.ann.plans / "trains")
        self.until(lambda: self.ann.text("boats/plan.md") is None and self.ann.reads("boats/plan.md") is None, ARRIVES)
        said = self.ann.sync("trash", "boats/plan.md")
        self.assertIn("deleted on another computer", said)
        self.ann.sync("put-back", re.match(r"\d+", said)[0])
        self.until(lambda: self.bob.text("boats/plan.md") == "Row.\n" == self.ann.text("boats/plan.md"), ARRIVES)
        # Bob heard of a later change, and still has the plan that vanished.
        self.assertEqual(len([h for h in self.ann.sync_on_board()["held"] if h["reason"] == "deletion"]), 3)
        self.assertEqual(len(self.bob.documents()), 5)
        said = self.ann.sync("confirm-deletions")
        self.ann.sync("confirm-deletions", "--version", re.search(r"--version (\w+)", said)[1])
        self.until(lambda: set(self.bob.documents()) == {"boats/STATE.md", "boats/plan.md"}, ARRIVES)
        self.assertEqual(len(json.loads(self.bob.sync("trash", "trains", "--json"))), 3)

    def test_a_secret_stays_here_and_the_board_says_why(self):
        self.begin()
        self.ann.write("trains/research/login.md", f"The map.\n\n{TOKEN}\n")
        (held,) = self.until(lambda: self.ann.sync_on_board()["held"], ARRIVES)
        self.assertEqual((held["plan"], held["path"], held["reason"], held["line"], held["why"]), ("trains", "research/login.md", "secret", 3, "a key of GitHub"))
        self.assertNotIn(TOKEN, json.dumps(self.in_bucket()))
        # Without the secret it goes by itself.
        self.ann.write("trains/research/login.md", "The map.\n")
        self.until(lambda: self.bob.text("trains/research/login.md") == "The map.\n", ARRIVES)
        self.until(lambda: not self.ann.sync_on_board()["held"])

    def test_a_bucket_that_goes_away_and_comes_back_loses_nothing(self):
        self.begin()
        self.r2.stop()
        try:
            self.ann.write("trains/STATE.md", state(STATE, "01", "done"))
            self.bob.write("trains/STATE.md", state(STATE, "02", "blocked"))
            self.bob.write("trains/research/tracks.md", "Two tracks.\n")
            (self.ann.plans / "trains/plan.md").unlink()
            for who in (self.ann, self.bob):
                self.until(lambda: who.sync_on_board()["state"] == "failing", 40)
                self.assertIn("did not answer", who.sync_on_board()["lastError"])
        finally:
            self.r2.start()
        want = {"trains/STATE.md": state(state(STATE, "01", "done"), "02", "blocked"), "trains/research/tracks.md": "Two tracks.\n", "trains/tickets/01-map.md": "Draw the map.\n"}
        self.until(lambda: self.ann.documents() == want == self.bob.documents(), 80)
        self.until(lambda: {who.sync_on_board()["state"] for who in (self.ann, self.bob)} == {"synced"}, ARRIVES)
        self.assertEqual((self.ann.copies(), self.bob.copies()), ({}, {}))

    def test_local_mode_calls_nobody(self):
        """The bucket is saved, and its server counts who connects."""
        calls, server = [], socket.create_server(("127.0.0.1", 0))
        self.addCleanup(server.close)

        def count():
            while True:
                try:
                    calls.append(server.accept()[0].close())
                except OSError:
                    return

        threading.Thread(target=count, daemon=True).start()
        bucket = f"s3://trains/board?region=auto&endpoint=http://127.0.0.1:{server.getsockname()[1]}"
        said = self.ann.run("--no-open", "--mode", "local", "--bucket", bucket)
        self.assertIn("the mode is local, so nothing is sent", said)
        self.ann.write("trains/plan.md", "# Plan\n\nOnly here.\n")
        self.until(lambda: "Only here" in (self.ann.reads("trains/plan.md") or ""))
        self.ann.msg("new", "Late trains", "--as", "drawer")
        time.sleep(7)  # longer than the sync waits between two looks
        self.assertEqual(calls, [])
        self.assertNotIn("sync", self.ann.board())
        # The same server hears the sync, so it would have heard it before.
        self.assertIn("The plans are not synced", self.ann.sync("--bucket", bucket, "--dry-run", code=1))
        self.assertTrue(calls)


if __name__ == "__main__":
    unittest.main()
