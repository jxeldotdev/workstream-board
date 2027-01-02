"""Messages in R2: the hook stays fast, answers cross computers, and no agent is held up when R2 is away."""
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile
import time

from .case import NODE, remove
from .r2 import LocalR2, needs_r2
from .test_messages_command import BRIEF, COMMAND, CommandCase


@needs_r2
class R2Case(CommandCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(remove, folder)
        cls.r2 = LocalR2(folder.name)
        cls.addClassCleanup(cls.r2.stop)
        cls.r2.start()

    def setUp(self):
        super().setUp()
        self.env = {k: v for k, v in self.env.items() if not k.startswith("AWS_")} | self.r2.KEY
        self.env["BOARD_MESSAGES"] = self.r2.address(self._testMethodName)
        # A test ends before the folder goes, and not in the middle of a look in the background.
        self.addCleanup(time.sleep, 0.5)

    def computer(self, name):
        """The next calls come from this computer."""
        self.env["XDG_STATE_HOME"] = str(self.dir / name)

    def copy_folder(self):
        name = re.sub(r"[^A-Za-z0-9.-]", "_", self.env["BOARD_MESSAGES"])
        return Path(self.env["XDG_STATE_HOME"]) / "workstream-board/copies" / name

    def age(self):
        """As if the last look at R2 was a minute ago."""
        (self.copy_folder() / "asked").write_text(str(int(time.time()) - 60))

    def hook_until_news(self, **more):
        """Goes on with tool calls, as an agent does."""
        for _ in range(100):
            if news := self.hook(**more):
                return news
            time.sleep(0.1)
        self.fail("the news never came")

    def unreachable(self):
        """R2 behind a network that takes the connection and never answers. Gives the address."""
        silent = socket.create_server(("127.0.0.1", 0), backlog=100)
        self.addCleanup(silent.close)
        return self.env["BOARD_MESSAGES"].replace(str(self.r2.port), str(silent.getsockname()[1]))

    def unplug(self):
        """Takes the network away, and keeps the copy of this computer. Gives the good address."""
        good, old = self.env["BOARD_MESSAGES"], self.copy_folder()
        self.env["BOARD_MESSAGES"] = self.unreachable()
        shutil.copytree(old, self.copy_folder())
        return good

    def took(self, run):
        begin = time.monotonic()
        said = run()
        return time.monotonic() - begin, said

    def assert_quick(self, *args, times=1, aged=False, **more):
        """The fastest hook without news counts, because other programs share the computer.
        One of GitHub is slow, so there the limit is less than what a start of Node takes in the same seconds."""
        fastest, node = 99, 99 if os.environ.get("CI") else 0
        for _ in range(times):
            if aged:
                self.age()
            seconds, news = self.took(lambda: self.hook(*args, **more))
            self.assertEqual(news, "")
            fastest = min(fastest, seconds)
            if node:
                node = min(node, self.took(lambda: self.msg("--help"))[0])
        self.assertLess(fastest, max(0.05, 0.8 * node))


class Quick(R2Case):
    def test_a_hook_without_news_takes_at_most_50_ms(self):
        thread = self.msg("new", "Late trains")
        self.person({"type": "message", "thread": thread, "text": "Hello"})
        self.msg("inbox")
        big = "x" * 1_000_000
        for name, more in {"takes part": {}, "never wrote": {"session": "other"}, "much output": {"tool_response": big}}.items():
            with self.subTest(name):
                self.assert_quick(times=40, **more)
        self.assert_quick("Stop", session="other", times=40)

    def test_it_is_as_fast_when_it_looks_in_the_background_and_when_r2_is_away(self):
        self.msg("new", "Late trains")
        self.assert_quick(times=15, aged=True)
        self.unplug()
        self.assert_quick(times=15, aged=True)

    def test_it_looks_once_for_many_hooks(self):
        self.msg("new", "Late trains")
        bin_folder = self.dir / "bin"
        bin_folder.mkdir()
        (bin_folder / "node").write_text(f'#!/bin/sh\necho "$*" >>"{self.dir}/calls"\nexec "{NODE}" "$@"\n')
        (bin_folder / "node").chmod(0o755)
        self.env["PATH"] = f"{bin_folder}:{self.env['PATH']}"
        self.age()
        for _ in range(10):
            self.hook()
        time.sleep(1)
        calls = (self.dir / "calls").read_text().splitlines()
        self.assertEqual([c.split("/")[-1] for c in calls], ["command.ts hook --refresh"])


    def test_the_look_in_the_background_keeps_what_it_compiled(self):
        self.msg("new", "Late trains")
        bin_folder = self.dir / "bin"
        bin_folder.mkdir()
        (bin_folder / "node").write_text(f'#!/bin/sh\necho "$NODE_COMPILE_CACHE" >>"{self.dir}/caches"\nexec "{NODE}" "$@"\n')
        (bin_folder / "node").chmod(0o755)
        self.env["PATH"] = f"{bin_folder}:{self.env['PATH']}"
        self.env.pop("NODE_COMPILE_CACHE", None)
        self.age()
        self.hook()
        time.sleep(1)
        self.assertEqual((self.dir / "caches").read_text().splitlines(), [f"{self.env['XDG_STATE_HOME']}/workstream-board/compiled"])


class News(R2Case):
    def test_an_answer_on_one_computer_reaches_an_agent_on_another(self):
        self.computer("laptop")
        thread = self.msg("new", "Late trains")
        decision = self.ask(thread)
        self.assertEqual(self.hook(), "")
        self.computer("desktop")
        self.assertIn("Pick the map", self.msg("list", "--open"))
        self.answer(thread, decision, "b", "Tiles cost too much.")
        self.computer("laptop")
        self.assertEqual(self.hook(), "")
        self.age()
        news = self.hook_until_news()
        self.assertIn("b (Draw our own lines)", news)
        self.assertIn("Tiles cost too much.", news)
        self.assertEqual(self.hook(), "")
        self.assertEqual(self.msg("inbox"), "Nothing new.")

    def test_one_answer_closes_a_decision_for_every_computer(self):
        self.computer("laptop")
        thread = self.msg("new", "Late trains")
        decision = self.ask(thread)
        self.computer("desktop")
        self.msg("list")
        self.computer("laptop")
        self.msg("withdraw", decision, "The tiles are free now.")
        # The copy of the desktop still says that it is open.
        self.computer("desktop")
        self.assertIn("Too late", self.refused("withdraw", decision, "I do not need it."))

    def test_the_last_look_asks_r2_itself(self):
        thread = self.msg("new", "Late trains")
        self.person({"type": "message", "thread": thread, "text": "One more thing"})
        self.assertEqual(self.hook(), "")
        self.assertIn("One more thing", self.hook("Stop"))

    def test_a_computer_without_a_copy_gets_one(self):
        self.computer("laptop")
        thread = self.msg("new", "Late trains")
        self.person({"type": "message", "thread": thread, "text": "Hello"})
        self.computer("desktop")
        self.assertIn("Hello", self.hook_until_news())


class OddCopy(R2Case):
    """The copy is damaged, and the next looks at R2 put it right."""

    def setUp(self):
        super().setUp()
        self.thread = self.msg("new", "Late trains")

    def say(self, text, times=1):
        self.person(*({"type": "message", "thread": self.thread, "text": text} for _ in range(times)))

    def refresh(self):
        self.call("hook", "--refresh")

    def test_the_last_look_asks_r2_when_the_list_of_sessions_is_cut(self):
        sessions = self.copy_folder() / "sessions"
        for n, size in enumerate([0, 3, -2, -5, -8]):
            with self.subTest(size):
                self.say(f"Hello {n}")
                sessions.write_text(sessions.read_text()[:size])
                self.assertIn(f"Hello {n}", self.hook("Stop"))
                self.refresh()

    def test_a_damaged_time_of_the_last_look(self):
        for n, text in enumerate(["08", "9" * 30, "-5", "x", "\0"]):
            with self.subTest(text):
                self.say(f"Hello {n}")
                (self.copy_folder() / "asked").write_text(text)
                self.assertIn(f"Hello {n}", self.hook_until_news())

    def test_a_part_that_r2_does_not_have(self):
        (self.copy_folder() / "000000009.json").write_text("{}")
        self.say("Hello")
        self.refresh()
        self.refresh()
        self.assertIn("Hello", self.hook())

    def test_a_damaged_second_part_brings_no_old_news(self):
        self.say("Old", times=210)
        while "Old" in self.msg("inbox"):
            pass
        self.say("Fresh")
        self.refresh()
        (self.copy_folder() / "000000002.json").write_text("{}")
        self.assertEqual(self.hook(), "")
        self.refresh()
        news = self.hook()
        self.assertIn("Fresh", news)
        self.assertNotIn("Old", news)


class Away(R2Case):
    def setUp(self):
        super().setUp()
        self.thread = self.msg("new", "Late trains")

    def lost(self, *args, **more):
        begin = time.monotonic()
        got = self.call(*args, code=1, **more)
        self.assertLess(time.monotonic() - begin, 9)
        self.assertEqual(got.stdout, "")
        self.assertIn("Not sent. The person does not see this.", got.stderr)
        return got.stderr

    def test_an_agent_learns_that_its_message_was_not_sent_and_goes_on(self):
        good = self.unplug()
        self.assertIn("Send it again later", self.lost("say", self.thread, "The list works."))
        self.assertIn("Go on with the option that you recommend", self.lost("ask", self.thread, "--file", "-", stdin=json.dumps(BRIEF)))
        self.env["BOARD_MESSAGES"] = good
        self.msg("say", self.thread, "The list works.")
        self.ask(self.thread)
        self.assertEqual([e["type"] for e in self.person()], ["thread", "message", "decision"])

    def test_news_that_is_here_already_is_told_once(self):
        self.person({"type": "message", "thread": self.thread, "text": "Hello"})
        self.age()
        self.hook(session="other")
        for _ in range(100):
            if "bob new" in (self.copy_folder() / "sessions").read_text():
                break
            time.sleep(0.1)
        self.unplug()
        self.assertIn("Hello", self.hook())
        for _ in range(3):
            self.assertEqual(self.hook(), "")
        # The note that R2 is away gets old. The next hooks try to tell R2 what was read, and say nothing twice.
        for f in (self.dir / "state/workstream-board/looked").glob("*.away"):
            os.utime(f, (time.time() - 61,) * 2)
        self.assertEqual(self.hook(), "")


class Copy(R2Case):
    def setUp(self):
        super().setUp()
        self.there = self.env["BOARD_MESSAGES"]
        self.here = self.env["BOARD_MESSAGES"] = f"sqlite:{self.dir}/messages.db"

    def copied(self, *stores):
        return json.loads(self.msg("copy", *stores, "--json"))

    def events(self, address):
        self.env["BOARD_MESSAGES"] = address
        return self.person()

    def test_it_can_run_twice_and_doubles_nothing(self):
        thread = self.msg("new", "Late trains")
        decision = self.ask(thread)
        self.answer(thread, decision)
        self.person(*({"type": "message", "thread": thread, "text": f"{n} \U0001f686"} for n in range(450)))
        self.msg("inbox")
        sent = self.person()
        self.assertEqual(self.copied(self.here, self.there), {"copied": len(sent), "there": 0, "otherAnswer": 0})
        self.assertEqual(self.copied(self.here, self.there), {"copied": 0, "there": len(sent), "otherAnswer": 0})
        self.assertEqual(self.events(self.there), sent)
        # What comes later on either side stays, and the way back works too.
        self.msg("say", thread, "Written in R2")
        self.env["BOARD_MESSAGES"] = self.here
        self.msg("say", thread, "Written here")
        self.assertEqual(self.copied(self.here, self.there)["copied"], 1)
        self.assertEqual(self.copied(self.there, self.here)["copied"], 1)
        here, there = self.events(self.here), self.events(self.there)
        self.assertEqual(len(here), len(sent) + 2)
        self.assertEqual({e["id"] for e in here}, {e["id"] for e in there})

    def test_two_copies_at_once_double_nothing(self):
        thread = self.msg("new", "Late trains")
        self.person(*({"type": "message", "thread": thread, "text": str(n)} for n in range(250)))
        running = [subprocess.Popen([COMMAND, "msg", "copy", self.here, self.there], env=self.env, stdout=subprocess.DEVNULL) for _ in range(3)]
        self.assertEqual([p.wait(60) for p in running], [0] * 3)
        self.assertEqual(self.events(self.there), self.events(self.here))

    def test_the_answer_in_the_second_store_stays(self):
        thread = self.msg("new", "Late trains")
        decision = self.ask(thread)
        self.copied(self.here, self.there)
        self.answer(thread, decision, "a")
        self.env["BOARD_MESSAGES"] = self.there
        self.answer(thread, decision, "b")
        for _ in range(2):
            self.assertEqual(self.copied(self.here, self.there), {"copied": 0, "there": 2, "otherAnswer": 1})
        self.assertEqual([e["key"] for e in self.events(self.there) if e["type"] == "answer"], ["b"])

    def test_an_empty_store_is_told(self):
        self.assertIn("no messages in the first store", self.refused("copy", f"sqlite:{self.dir}/wrong.db", self.there))
        self.assertIn("Write:", self.refused("copy", self.here))


class SavedAddress(R2Case):
    def test_the_hook_finds_the_address_that_the_board_saved(self):
        folder, address = self.copy_folder(), self.env.pop("BOARD_MESSAGES")
        state = self.dir / "state/workstream-board"
        state.mkdir(parents=True)
        (state / "messages-address").write_text(address + "\n")
        self.msg("new", "Late trains")
        self.assert_quick(times=30)
        self.assertTrue(folder.is_dir())
