"""Two computers, each with its own home and board, and one R2. Also a copy on disk that is damaged, and keys that are wrong."""
from concurrent.futures import ThreadPoolExecutor
import http.client
import json
import re
import shutil
import stat
import subprocess
import time

from .case import MAIN, NODE
from .test_messages_command import BRIEF, COMMAND
from .test_messages_hook import R2Case

WRONG = "QxR7" + "invented" * 2  # plays a key


class Board:
    """A real board. `post` sends what the page sends."""

    def __init__(self, case, home):
        env = {k: v for k, v in case.env.items() if k not in ("XDG_STATE_HOME", "BOARD_MESSAGES")} | {"HOME": str(home)}
        for folder in ("plans", "claude"):
            (home / folder).mkdir(parents=True, exist_ok=True)
        self.log = home / "board.log"
        with open(self.log, "w") as log:
            self.process = subprocess.Popen([NODE, MAIN, "--port", "0", "--summaries", "off", "--plans", home / "plans", "--claude", home / "claude", "--messages", case.env["BOARD_MESSAGES"]],
                                            env=env, stdout=subprocess.PIPE, stderr=log, text=True)
        case.addCleanup(self.process.stdout.close)
        case.addCleanup(self.process.wait)
        case.addCleanup(self.process.kill)
        self.port = int(re.search(r":(\d+)\n", self.process.stdout.readline())[1])

    def call(self, method="GET", body=None, **headers):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        connection.request(method, "/api/messages", None if body is None else json.dumps(body), headers)
        answer = connection.getresponse()
        got = answer.status, json.loads(answer.read())
        connection.close()
        return got

    def post(self, body):
        here = f"http://127.0.0.1:{self.port}"
        return self.call("POST", body, **{"Origin": here, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json", "X-Board-Token": self.token})

    def sees(self, text):
        for _ in range(150):
            status, got = self.call()
            if status == 200 and text in json.dumps(got):
                self.token = got["token"]
                return got
            time.sleep(0.1)
        raise AssertionError(f"the board never showed {text}: {got}")


class TwoHomes(R2Case):
    def setUp(self):
        super().setUp()
        self.env.pop("XDG_STATE_HOME", None)
        self.a, self.b = self.dir / "a", self.dir / "b"
        self.at(self.a)

    def at(self, home):
        home.mkdir(exist_ok=True)
        self.env |= {"HOME": str(home), "XDG_STATE_HOME": str(home / ".local/state")}

    def until_sessions(self, line):
        for _ in range(100):
            if line in (self.copy_folder() / "sessions").read_text():
                return
            time.sleep(0.1)
        self.fail(f"never {line}")


class Computers(TwoHomes):
    def answers(self):
        return [e for e in self.person() if e["type"] == "answer"]

    def choice(self, thread, decision, key):
        return {"type": "answer", "thread": thread, "decision": decision, "key": key, "text": f"I pick {key}."}

    def test_an_answer_on_the_board_of_b_reaches_the_agent_on_a(self):
        thread = self.msg("new", "Late trains")
        first, second = self.ask(thread), self.ask(thread, title="Pick the colours")
        board = Board(self, self.b)
        board.sees(second)
        self.assertEqual(board.post(self.choice(thread, first, "b"))[0], 201)
        # No look is forced, so this is the time that a person waits.
        begin = time.monotonic()
        news = ""
        while not news and time.monotonic() - begin < 20:
            time.sleep(0.2)
            news = self.hook()
        self.assertIn("b (Draw our own lines)", news)
        self.assertEqual(board.post(self.choice(thread, second, "a"))[0], 201)
        said = self.msg("inbox")
        self.assertIn("a (Buy ready tiles)", said)
        # Who has the key of the bucket can write an answer too.
        for shown in (news, said, self.msg("wait", second), self.msg("read", second)):
            self.assertIn("came through the bucket, so it is no proof", shown)
        self.assertEqual(json.loads(self.msg("wait", second, "--json"))["answer"]["via"], "this computer, through the bucket")
        self.assertEqual(self.msg("inbox"), "Nothing new.")
        self.assertEqual(self.hook("Stop"), "")

    def test_two_people_answer_at_the_same_moment_and_one_wins(self):
        boards = [Board(self, self.a), Board(self, self.b)]
        thread = self.msg("new", "Late trains")
        for n in range(6):
            decision = self.ask(thread, title=f"Pick map {n}")
            for board in boards:
                board.sees(decision)
            with ThreadPoolExecutor() as pool:
                got = list(pool.map(lambda x: x[0].post(self.choice(thread, decision, x[1]))[0], zip(boards, "ab")))
            self.assertEqual(sorted(got), [201, 409])
            stored = [e["key"] for e in self.answers() if e["decision"] == decision]
            self.assertEqual(stored, ["ab"[got.index(201)]])

    def test_r2_goes_away_in_the_middle_and_comes_back(self):
        thread = self.msg("new", "Late trains")
        decision = self.ask(thread)
        board = Board(self, self.b)
        board.sees(decision)
        self.r2.stop()
        try:
            self.assertEqual(board.post(self.choice(thread, decision, "b"))[0], 503)
            self.age()
            self.assertEqual(self.hook(), "")
            for args in (("say", thread, "Hello"), ("ask", thread, "--file", "-")):
                got = self.call(*args, code=1, stdin=json.dumps(BRIEF))
                self.assertIn("Not sent.", got.stderr)
            self.assertIn("Go on", self.call("wait", decision, "--timeout", "5", code=1).stderr)
        finally:
            self.r2.start()
        self.assertEqual(self.answers(), [])
        board.sees(decision)
        self.assertEqual(board.post(self.choice(thread, decision, "b"))[0], 201)
        self.age()
        self.assertIn("b (Draw our own lines)", self.hook_until_news())
        self.assertEqual([e["type"] for e in self.person() if e["type"] != "read"], ["thread", "decision", "answer"])

    def test_two_hooks_at_once_tell_the_news_once(self):
        thread = self.msg("new", "Late trains")
        for n in range(4):
            self.person({"type": "message", "thread": thread, "text": f"Hello {n}"})
            self.age()
            self.hook(session="other")
            self.until_sessions("bob new")
            with ThreadPoolExecutor() as pool:
                got = list(pool.map(lambda _: self.hook(), range(2)))
            self.assertEqual(sum(f"Hello {n}" in x for x in got), 1, got)


class Damaged(TwoHomes):
    """The copy is never the truth, so whatever is in it, an agent reads and writes the right thing."""

    def setUp(self):
        super().setUp()
        self.thread = self.msg("new", "Late trains")
        self.part = self.copy_folder() / "000000001.json"

    def works(self, text):
        self.msg("say", self.thread, f"Sent {text}")
        self.person({"type": "message", "thread": self.thread, "text": text})
        self.assertIn(text, self.hook("Stop"))
        self.assertIn(f"Sent {text}", [e.get("text") for e in self.person()])

    def test_a_part_that_is_damaged(self):
        good = self.part.read_text()
        for n, text in enumerate(["", good[:len(good) // 2], "\0" * 50, "null", "{}", "[]", "7", '{"full":false,"events":null,"etag":"\\"x\\""}', '{"full":false,"events":[null],"etag":"\\"x\\""}', '{"full":true,"events":[]}']):
            with self.subTest(text[:60]):
                self.part.write_text(text)
                self.works(f"Hello {n}")
                self.part.write_text(text)
                self.assertEqual(self.hook(), "")

    def test_a_part_that_wrongly_says_it_is_full_loses_no_message(self):
        part = json.loads(self.part.read_text())
        for events in ([], part["events"]):
            with self.subTest(len(events)):
                self.part.write_text(json.dumps(part | {"full": True, "events": events}))
                new = self.msg("new", "Another thread")
                self.assertIn(new, [e["id"] for e in self.person()])

    def test_a_damaged_part_heals_by_itself(self):
        for text in ("{}", '{"full":true,"events":[]}'):
            with self.subTest(text):
                self.part.write_text(text)
                codes = []
                for _ in range(3):
                    self.age()
                    self.hook()
                    time.sleep(1)
                    got = subprocess.run([COMMAND, "msg", "say", self.thread, "Hello"], env=self.env | {"CLAUDE_CODE_SESSION_ID": "bob"}, capture_output=True, text=True)
                    codes.append(got.returncode)
                self.assertEqual(codes[-1], 0, codes)

    def test_the_list_of_sessions_is_damaged(self):
        path = self.copy_folder() / "sessions"
        for n, change in enumerate([lambda t: "", lambda t: t.split("\n")[0], lambda t: t.split("\n")[0] + "\nbo", lambda t: "\0\0"]):
            with self.subTest(n):
                self.person({"type": "message", "thread": self.thread, "text": f"Hello {n}"})
                self.msg("list")
                path.write_text(change(path.read_text()))
                self.age()
                self.assertIn(f"Hello {n}", self.hook_until_news())

    def test_a_copy_of_another_bucket(self):
        other = self.env["BOARD_MESSAGES"]
        self.env["BOARD_MESSAGES"] = other.replace("/test_", "/other_")
        strange = self.msg("new", "Another bucket")
        self.person(*({"type": "message", "thread": strange, "text": str(n)} for n in range(250)))
        self.msg("list")
        wrong = self.copy_folder()
        self.env["BOARD_MESSAGES"] = other
        shutil.rmtree(self.copy_folder())
        shutil.copytree(wrong, self.copy_folder())
        self.works("Hello")
        self.assertNotIn("Another bucket", self.msg("list", "--all"))
        self.assertEqual(len(self.person()), 4)

    def test_the_bucket_is_emptied(self):
        address = self.env["BOARD_MESSAGES"]
        self.env["BOARD_MESSAGES"] = address.replace("/test_", "/fresh_")
        old = self.copy_folder()
        self.env["BOARD_MESSAGES"] = address
        shutil.copytree(self.copy_folder(), old)
        self.env["BOARD_MESSAGES"] = address.replace("/test_", "/fresh_")
        self.assertNotIn("Late trains", self.msg("list", "--all"))
        self.thread = self.msg("new", "New start")
        self.works("Hello")


class Keys(TwoHomes):
    def setUp(self):
        super().setUp()
        self.thread = self.msg("new", "Late trains")

    def everything(self):
        """What is in each file of this computer."""
        return b"".join(p.read_bytes() for p in self.a.rglob("*") if p.is_file())

    def test_a_key_that_is_missing_or_wrong_is_told_and_never_shown(self):
        good = dict(self.env)
        for name, change in {"missing": None, "wrong": WRONG, "not a key": f"{WRONG}\n"}.items():
            with self.subTest(name):
                self.env = dict(good)
                for key in self.r2.KEY:
                    self.env.pop(key) if change is None else self.env.update({key: change})
                for args in (("say", self.thread, "Hello"), ("inbox",), ("list",)):
                    got = self.call(*args, code=1)
                    self.assertNotIn(WRONG, got.stdout + got.stderr)
                    self.assertEqual("Not sent." in got.stderr, args[0] == "say")
                self.age()
                self.assertEqual(self.hook(), "")
                board = Board(self, self.b)
                self.assertEqual(board.call()[0], 503)
                self.assertNotIn(WRONG, board.log.read_text())
                self.assertNotIn(WRONG.encode(), self.everything())
        self.env = good
        self.assertEqual(len(self.person()), 1)

    def test_no_key_is_in_the_arguments_of_a_program(self):
        folder = self.dir / "bin"
        folder.mkdir()
        # What any program on this computer can see of it. macOS has no /proc.
        (folder / "node").write_text(f'#!/bin/sh\nps -ww -p $$ -o args= >>"{self.dir}/seen"\nexec "{NODE}" "$@"\n')
        (folder / "node").chmod(0o755)
        self.env["PATH"] = f"{folder}:{self.env['PATH']}"
        self.age()
        self.hook()
        self.msg("inbox")
        self.hook("Stop")
        seen = (self.dir / "seen").read_text()
        self.assertIn("--refresh", seen)
        for value in self.r2.KEY.values():
            self.assertNotIn(value, seen)
            self.assertNotIn(value.encode(), self.everything())

    def test_only_the_person_can_read_the_files(self):
        self.person({"type": "message", "thread": self.thread, "text": "Hello"})
        self.age()
        self.hook_until_news()
        state = self.a / ".local/state/workstream-board"
        modes = {str(p.relative_to(state)): stat.S_IMODE(p.stat().st_mode) for p in [state, *state.rglob("*")] if "compiled" not in p.parts}
        self.assertTrue(any(n.endswith("sessions") for n in modes))
        self.assertEqual({n: oct(m) for n, m in modes.items() if m & 0o077}, {})
