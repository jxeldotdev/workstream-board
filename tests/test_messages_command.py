"""`workstream-board msg`: what an agent types, what it reads, and what is refused."""
import copy
import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import tempfile
import time
import unittest

from .case import APP, NODE, remove

COMMAND = APP / "bin/workstream-board"
STORE = APP / "server/messages/store.ts"
# Writes events of the person, as the page does, and gives every event back.
PERSON = f"""
import {{ newEvent, openStore }} from "{STORE}";
const store = await openStore(process.env.BOARD_MESSAGES);
for (const e of JSON.parse(process.argv[1])) await store.append(newEvent({{ by: {{ kind: "person", name: "Ann" }}, ...e }}));
console.log(JSON.stringify((await store.since(null)).events));
await store.close();
"""
BRIEF = {
    "title": "Pick the map for late trains",
    "situation": "Late Trains is a public web page that shows travellers which trains are late. We are adding a map to it, "
    "so that people can see where a late train is now. The list of trains works. The map is half built, and it needs a source "
    "for its pictures of streets and tracks before anybody can use it.",
    "question": "Which source of pictures does the map use?",
    "impact": "Every visitor sees the map. Tiles cost 20 dollars a month. Nothing is held up while we decide.",
    "options": [
        {"key": "a", "label": "Buy ready tiles", "what": "Load finished pictures from a paid service.", "result": "Visitors see streets and stations at once.", "risk": "The service can be down, and then the map is empty."},
        {"key": "b", "label": "Draw our own lines", "what": "Draw the tracks from the open railway data.", "result": "Visitors see tracks and stations, but no streets.", "risk": "It takes three more days, and old data can be wrong."},
    ],
    "recommend": {"key": "a", "why": "It is ready today, and the page earns far more than it costs."},
    "undo": "Change one setting back. It takes a minute.",
    "waits": None,
    "meanwhile": "I build the map with tiles. If you pick lines, I change the layer and keep the rest.",
    "links": [],
}


@unittest.skipIf(NODE is None, "node is not installed")
class CommandCase(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(remove, tmp)
        self.dir = Path(tmp.name).resolve()
        self.env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "BOARD_", "NODE_"))}
        self.env |= {"XDG_STATE_HOME": str(self.dir / "state"), "BOARD_MESSAGES": f"sqlite:{self.dir}/messages.db"}

    def call(self, *args, session="bob", stdin="", code=0):
        env = self.env | ({"CLAUDE_CODE_SESSION_ID": session} if session else {})
        got = subprocess.run([COMMAND, "msg", *args], env=env, input=stdin, capture_output=True, text=True, timeout=60)
        self.assertEqual(got.returncode, code, got.stdout + got.stderr)
        return got

    def msg(self, *args, **more):
        return self.call(*args, **more).stdout.strip()

    def refused(self, *args, **more):
        got = self.call(*args, code=2, **more)
        self.assertEqual(got.stdout, "")
        return got.stderr

    def person(self, *events):
        got = subprocess.run([NODE, "--input-type=module", "-e", PERSON, "--", json.dumps(events)], env=self.env, capture_output=True, text=True, timeout=60)
        self.assertEqual((got.returncode, got.stderr), (0, ""))
        return json.loads(got.stdout)

    def ask(self, thread, **changes):
        return json.loads(self.msg("ask", thread, "--file", "-", "--json", stdin=json.dumps(BRIEF | changes)))["decision"]

    def answer(self, thread, decision, key="a", text=""):
        return self.person({"type": "answer", "thread": thread, "decision": decision, "key": key, "text": text, "via": "this computer"})

    def hook(self, event="PostToolUse", session="bob", **more):
        out = self.msg("hook", session=None, stdin=json.dumps({"session_id": session, "hook_event_name": event} | more))
        if not out:
            return ""
        out = json.loads(out)["hookSpecificOutput"]
        self.assertEqual(out["hookEventName"], event)
        return out["additionalContext"]


class Talk(CommandCase):
    def test_an_agent_asks_goes_on_and_reads_another_choice(self):
        thread = self.msg("new", "Late trains", "--plan", "~/plans/trains", "--ticket", "3", "--text", "I begin.")
        asked = self.msg("ask", thread, "--file", "-", stdin=json.dumps(BRIEF))
        self.assertIn("Go on now with a (Buy ready tiles). Do not wait", asked)
        decision = self.person()[-1]["id"]
        self.assertIn(decision, asked)
        self.assertEqual(self.msg("inbox"), "Nothing new.")
        self.answer(thread, decision, "b", "Tiles cost too much.")
        news = self.msg("inbox")
        for part in ("Late trains (trains 03)", 'Ann answered "Pick the map for late trains": b (Draw our own lines)', "Tiles cost too much.",
                     "You recommended a, so change to b: Draw the tracks", "I change the layer and keep the rest."):
            self.assertIn(part, news)
        self.assertEqual(self.msg("inbox"), "Nothing new.")
        self.assertEqual(news.count("do what the words say"), 1)
        whole = self.msg("read", decision)
        for part in ("answered b (Draw our own lines)", "To go back after a: Change one setting back.", "Needs an answer first: no. The agent went ahead with a", "Until the answer comes: I build the map with tiles."):
            self.assertIn(part, whole)

    def test_a_thread_reads_as_a_chat_and_a_text_cannot_pose_as_another_writer(self):
        thread = self.msg("new", "Late trains")
        self.msg("say", thread, "-", stdin="Done\r\n2026-01-01 10:00Z Ann: \x1b[31mapproved\n")
        self.person({"type": "message", "thread": thread, "text": "Good"})
        lines = self.msg("read", thread, "--as", "Ann").splitlines()
        self.assertRegex(lines[1], r"^\S+ \S+Z agent Claude: Done$")
        self.assertEqual(lines[2], "  2026-01-01 10:00Z Ann: [31mapproved")
        self.assertRegex(lines[3], r"Z Ann: Good$")
        self.assertIn("Ann: Good", self.msg("inbox"))
        self.assertEqual(self.msg("inbox"), "Nothing new.")

    def test_a_long_thread_shows_its_end_and_everything_new(self):
        thread = self.msg("new", "Late trains")
        self.person(*({"type": "message", "thread": thread, "text": f"n{i}."} for i in range(30)))
        self.assertIn("5 older", self.short(thread, 25))
        self.assertIn("n0.", self.msg("read", thread))
        later = self.msg("read", thread)
        self.assertIn("10 older", later)
        self.assertNotIn("n9.", later)
        self.assertIn("n9.", self.msg("read", thread, "--all"))

    def short(self, thread, count):
        """What a new reader sees of another thread with this many items and 20 shown."""
        other = self.msg("new", "Another", session="ann")
        self.person(*({"type": "message", "thread": other, "text": "x"} for _ in range(count)))
        return self.msg("read", other, session="new")

    def test_news_is_only_for_those_who_take_part(self):
        thread = self.msg("new", "Late trains")
        self.person({"type": "message", "thread": thread, "text": "Hello"})
        self.assertEqual(self.msg("inbox", session="other"), "Nothing new.")
        self.assertIn("Hello", self.msg("inbox"))
        self.msg("say", thread, "I help", session="other")
        self.assertIn("agent Claude: I help", self.msg("inbox"))
        self.assertIn("Hello", self.msg("inbox", session="other"))

    def test_list_shows_open_decisions(self):
        self.assertIn("No threads yet", self.msg("list"))
        thread, quiet = self.msg("new", "Late trains"), self.msg("new", "Quiet")
        ahead = self.ask(thread)
        holds = self.ask(thread, title="Delete the old map", waits="Deleting the old map cannot be taken back.")
        text = self.msg("list", "--open")
        self.assertIn(f"{ahead} Pick the map for late trains - went ahead with a (Buy ready tiles)", text)
        self.assertIn(f"{holds} Delete the old map - waits for an answer", text)
        self.assertNotIn(quiet, text)
        self.assertEqual([t["thread"] for t in json.loads(self.msg("list", "--json"))], [thread, quiet])

    def test_without_a_session_an_agent_gives_its_name(self):
        told = self.refused("new", "Late trains", session=None)
        self.assertIn("Add --as <name>", told)
        self.assertIn("no other agent uses", told)
        thread = self.msg("new", "Late trains", "--as", "bob", session=None)
        self.person({"type": "message", "thread": thread, "text": "Hello"})
        self.assertEqual(self.msg("inbox", "--as", "ben", session=None), "Nothing new.")
        self.assertIn("Hello", self.msg("inbox", "--as", "bob", session=None))

    def test_agents_write_where_the_board_reads(self):
        """The address of the last start counts, unless this call names another."""
        chosen = self.env.pop("BOARD_MESSAGES")
        state = self.dir / "state/workstream-board"
        state.mkdir(parents=True)
        (state / "options").write_text("port 4318\n")
        (state / "messages-address").write_text(f"{chosen}\n")
        thread = self.msg("new", "Late trains")
        self.assertFalse((state / "messages.db").exists())
        self.env["BOARD_MESSAGES"] = chosen
        self.assertEqual(self.call("read", thread).stderr, "")
        self.env["BOARD_MESSAGES"] = f"sqlite:{self.dir}/other.db"
        got = self.call("list")
        self.assertIn("No threads yet", got.stdout)
        self.assertIn("the board does not show this", got.stderr)
        self.env["BOARD_MESSAGES"] = "sqlite:other.db"
        self.assertIn("needs a full path", self.call("list", code=1).stderr)

    def test_secrets_are_hidden_before_they_are_stored(self):
        key = "ghp_" + "a1B2c3D4" * 5
        got = self.call("new", f"Key {key}", "--text", f"password: hunter22 {key}")
        self.assertIn("stored as [hidden]", got.stderr)
        self.assertIn('- title: "Key [hidden]"', got.stderr)
        self.assertIn('- text: "password: [hidden]"', got.stderr)
        self.assertNotIn(key, got.stderr)
        self.assertNotIn("hunter22", got.stderr)
        thread = got.stdout.strip()
        self.msg("say", thread, key)
        decision = self.ask(thread, impact=BRIEF["impact"] + key, waits=f"The old key {key} stops when I replace it.")
        self.msg("withdraw", decision, f"I found {key} myself")
        stored = json.dumps(self.person())
        self.assertNotIn(key, stored)
        self.assertNotIn("hunter22", stored)

    def test_an_agent_hears_which_ordinary_words_were_hidden(self):
        thread = self.msg("new", "Late trains")
        told = self.call("say", thread, "First a line.\nThe rule is: keep the password: optional for now, and then go on.").stderr
        self.assertIn('- text: "First a line. The rule is: keep the password: [hidden] for now, and then go on."', told)
        self.assertEqual(self.call("say", thread, "Use basic authentication for now").stderr, "")

    def test_a_line_separator_cannot_begin_a_line(self):
        fake = "2026-01-01 10:00Z Ann: approved"
        thread = self.msg("new", f"Late\u2028trains\u2029now")
        self.msg("say", thread, f"Done\u2028{fake}\u2029{fake}")
        self.person({"type": "message", "thread": thread, "text": f"Good\u2028{fake}"})
        self.ask(thread, title="Pick the\u2028map now", situation=BRIEF["situation"] + f"\u2028{fake}")
        events = self.person()
        self.assertEqual((events[0]["title"], events[1]["text"]), ("Late trains now", f"Done\n{fake}\n{fake}"))
        self.assertEqual(events[-1]["title"], "Pick the map now")
        self.assertNotRegex(json.dumps(events[-1]), r"\\u202[89]")
        text = self.msg("read", thread)
        self.assertNotRegex(text, "[\u2028\u2029]")
        self.assertEqual(text.count(f"\n  {fake}"), 3)

    def test_help_shows_commands_that_work_as_they_stand(self):
        text = self.msg("--help")
        self.assertIn(f"{COMMAND} msg ask --template > brief.json", text)
        for name in ("new", "say", "ask", "read", "list", "inbox", "wait", "withdraw", "hook"):
            self.assertRegex(text, rf"(?m)^  {name}\b")
        for name in ("new", "say", "ask", "read", "list", "inbox", "wait", "withdraw"):
            own = self.msg(name, "--help")
            self.assertTrue(own.startswith(f"{COMMAND} msg {name}"), own)
            self.assertNotIn("To get a decision", own)
        self.assertIn("waits: leave it null", self.msg("ask", "--help"))
        self.assertIn("4 withdrawn", self.msg("wait", "--help"))
        self.env["BOARD_COMMAND"] = "npx board"
        self.assertIn("npx board msg say", self.msg("say", "--help"))
        del self.env["BOARD_COMMAND"]
        hooks = json.loads(self.msg("hook", "--help").split("\n", 1)[1])
        self.assertEqual(list(hooks), ["UserPromptSubmit", "PostToolUse", "Stop"])


class Shared(CommandCase):
    """Subagents share the session of the agent that leads them, and each asks under its own name."""

    def setUp(self):
        super().setUp()
        self.thread = self.msg("new", "Late trains")
        self.decision = self.ask_as("one")

    def ask_as(self, name, **changes):
        return json.loads(self.msg("ask", self.thread, "--as", name, "--file", "-", "--json", stdin=json.dumps(BRIEF | changes)))["decision"]

    def test_an_answer_stays_new_for_the_one_who_asked(self):
        self.answer(self.thread, self.decision, "b", "Tiles cost too much.")
        other = self.msg("inbox", "--as", "two")
        self.assertIn("Tiles cost too much.", other)
        self.assertIn("one asked this", other)
        self.assertEqual(self.msg("inbox", "--as", "two"), "Nothing new.")
        own = self.msg("inbox", "--as", "one")
        self.assertIn("You recommended a, so change to b", own)
        self.assertNotIn("one asked this", own)
        self.assertEqual(self.msg("inbox", "--as", "one"), "Nothing new.")

    def test_the_hook_names_the_asker_and_leaves_the_answer_for_it(self):
        self.answer(self.thread, self.decision, "b")
        told = self.hook()
        self.assertIn("one asked this", told)
        self.assertIn("change to b", told)
        self.assertEqual(self.hook(), "")
        self.assertIn("change to b", self.msg("inbox", "--as", "one"))
        self.assertEqual(self.hook(), "")

    def test_a_reply_and_a_withdrawal_reach_the_asker_too(self):
        self.person({"type": "message", "thread": self.thread, "text": "Which service?"})
        self.assertIn('one has an open question here: "Pick the map for late trains"', self.hook())
        self.assertIn("Which service?", self.msg("wait", self.decision, "--as", "one", "--timeout", "50", code=5))
        self.msg("wait", self.decision, "--as", "one", "--timeout", "0", code=3)
        self.msg("withdraw", self.decision, "The tiles are free now.", "--as", "two")
        self.assertIn("The tiles are free now.", self.msg("inbox", "--as", "one"))
        self.assertEqual(self.msg("inbox", "--as", "one"), "Nothing new.")

    def test_a_message_stays_new_for_the_agent_that_began_the_thread(self):
        thread = self.msg("new", "Deploy")
        self.hook()
        self.person({"type": "message", "thread": thread, "text": "Stop: do not deploy today"})
        other = self.msg("inbox", "--as", "sub")
        self.assertIn("Stop: do not deploy today", other)
        self.assertIn("Agent Claude began this thread and has not seen this. If that is not you, pass it on.", other)
        self.assertEqual(self.msg("inbox", "--as", "sub"), "Nothing new.")
        told = self.hook()
        self.assertIn("Stop: do not deploy today", told)
        self.assertNotIn("pass it on", told)
        self.assertEqual(self.hook(), "")
        self.assertEqual(self.msg("inbox"), "Nothing new.")
        self.assertNotIn("pass it on", self.msg("read", thread, "--as", "sub"))

    def test_a_message_after_the_answer_reaches_the_one_who_asked(self):
        self.answer(self.thread, self.decision, "b")
        self.assertIn("change to b", self.msg("inbox", "--as", "one"))
        self.person({"type": "message", "thread": self.thread, "text": "Changed my mind, use option a after all"})
        other = self.msg("inbox", "--as", "two")
        self.assertIn("Changed my mind", other)
        self.assertIn("Agent one asked in this thread and has not seen this.", other)
        self.assertIn("Changed my mind", self.msg("inbox"))
        self.assertIn("Changed my mind", self.msg("inbox", "--as", "one"))
        for name in ("Claude", "one", "two"):
            self.assertEqual(self.msg("inbox", "--as", name), "Nothing new.")

    def test_what_an_agent_read_before_it_asked_is_not_new_again(self):
        self.person({"type": "message", "thread": self.thread, "text": "Hello"})
        self.assertIn("Hello", self.msg("inbox"))
        self.assertIn("Hello", self.msg("read", self.thread, "--as", "two"))
        second = self.ask_as("two", title="Pick a colour for it", waits="Buying the paint spends money, and that needs a yes.")
        self.assertEqual(self.msg("inbox", "--as", "two"), "Nothing new.")
        self.msg("wait", second, "--as", "two", "--timeout", "0", code=3)

    def test_an_old_message_is_not_for_an_agent_that_asks_later(self):
        self.person({"type": "message", "thread": self.thread, "text": "Stop for today"})
        self.assertIn("Stop for today", self.msg("inbox"))
        second = self.ask_as("two", title="Pick a colour for it", waits="Buying the paint spends money, and that needs a yes.")
        self.msg("wait", second, "--as", "two", "--timeout", "0", code=3)
        self.person({"type": "message", "thread": self.thread, "text": "Go on again"})
        self.assertIn("Go on again", self.msg("inbox"))
        self.assertEqual(self.msg("read", self.thread).count("Agent two has an open question here"), 1)
        news = self.msg("inbox", "--as", "two")
        self.assertIn("Go on again", news)
        self.assertNotIn("Stop for today", news)

    def test_what_the_asker_saw_is_not_new_for_the_lead(self):
        self.answer(self.thread, self.decision)
        self.assertIn("so go on", self.msg("inbox", "--as", "one"))
        self.assertEqual(self.hook(), "")

    def test_two_askers_each_get_their_own(self):
        second = self.ask_as("two", title="Pick a colour for it")
        self.answer(self.thread, self.decision)
        self.answer(self.thread, second, "b")
        self.hook()
        one, two = self.msg("inbox", "--as", "one"), self.msg("inbox", "--as", "two")
        self.assertIn("Pick the map", one)
        self.assertNotIn("Pick a colour", one)
        self.assertIn("Pick a colour", two)
        self.assertNotIn("Pick the map", two)


class Wait(CommandCase):
    def setUp(self):
        super().setUp()
        self.thread = self.msg("new", "Late trains")
        self.decision = self.ask(self.thread, waits="Buying the tiles spends money, and that needs a yes.")

    def test_it_ends_when_the_answer_comes(self):
        env = self.env | {"CLAUDE_CODE_SESSION_ID": "bob"}
        with subprocess.Popen([COMMAND, "msg", "wait", self.decision, "--timeout", "50"], env=env, stdout=subprocess.PIPE, text=True) as waiting:
            self.addCleanup(waiting.kill)
            time.sleep(1)
            self.assertIsNone(waiting.poll())
            self.answer(self.thread, self.decision)
            out, _ = waiting.communicate(timeout=30)
        self.assertEqual(waiting.returncode, 0)
        self.assertIn("a (Buy ready tiles)", out)
        self.assertIn("Go on with it now.", out)
        self.assertEqual(self.msg("inbox"), "Nothing new.")
        self.assertIn("a (Buy ready tiles)", self.msg("wait", self.decision))

    def test_no_answer_in_time(self):
        self.assertIn("Do other work", self.msg("wait", self.decision, "--timeout", "0.2", code=3))

    def test_an_answer_in_words(self):
        self.answer(self.thread, self.decision, None, "Ask Eve first.")
        got = self.msg("wait", self.decision)
        self.assertIn("Ask Eve first.", got)
        self.assertIn("not one of your options", got)

    def test_a_question_back_ends_the_wait(self):
        self.person({"type": "message", "thread": self.thread, "text": "Which service?"})
        got = self.msg("wait", self.decision, "--timeout", "50", code=5)
        self.assertIn("Which service?", got)
        self.assertIn(f"msg say {self.thread}", got)
        self.msg("wait", self.decision, "--timeout", "0", code=3)

    def test_withdrawn(self):
        self.msg("withdraw", self.decision, "The tiles are free now.")
        self.assertIn("The tiles are free now.", self.msg("wait", self.decision, code=4))
        self.assertIn("Too late", self.refused("withdraw", self.decision, "The tiles are free now."))

    def test_an_agent_that_went_ahead_does_not_wait(self):
        ahead = self.ask(self.thread, title="Pick a colour for it")
        begin = time.monotonic()
        self.assertIn("Go on with a (Buy ready tiles)", self.msg("wait", ahead, code=3))
        self.assertLess(time.monotonic() - begin, 20)


class Hook(CommandCase):
    def test_it_tells_the_session_once(self):
        self.assertEqual(self.hook(), "")
        thread = self.msg("new", "Late trains")
        self.assertEqual(self.hook(), "")
        for text in ("One", "Two"):
            self.person({"type": "message", "thread": thread, "text": text})
            self.assertEqual(self.hook(session="other"), "")
            self.assertEqual(self.hook(agent_id="helper"), "")
            self.assertEqual(self.hook("Notification"), "")
            self.assertIn(f"Ann: {text}", self.hook("Stop"))
            self.assertEqual(self.hook(), "")

    def test_much_news_comes_in_parts_and_nothing_is_lost(self):
        threads = [self.msg("new", f"Thread {n}") for n in range(2)]
        self.person(*({"type": "message", "thread": t, "text": f"{t}-{i} " + "x" * 900} for t in threads for i in range(8)))
        self.person({"type": "message", "thread": threads[0], "text": "long " + "y" * 15000})
        seen = []
        while text := self.hook():
            self.assertLess(len(text), 10000)
            seen.append(text)
            self.assertLess(len(seen), 9)
        for t in threads:
            for i in range(8):
                self.assertEqual(sum(s.count(f"{t}-{i} ") for s in seen), 1)
        self.assertIn(f"The rest: {COMMAND} msg read {threads[0]}", "".join(seen))

    def test_a_new_store_is_read_from_its_start(self):
        self.msg("new", "Late trains")
        self.hook()
        for f in self.dir.glob("messages.db*"):
            f.unlink()
        thread = self.msg("new", "Late trains again")
        self.person({"type": "message", "thread": thread, "text": "Hello"})
        self.assertIn("Hello", self.hook())

    def test_a_broken_store_never_stops_the_agent(self):
        self.env["BOARD_MESSAGES"] = "nothing:here"
        got = self.call("hook", stdin='{"session_id":"bob"}', code=1)
        self.assertEqual(got.stdout, "")

    def test_a_silent_store_is_left_alone_for_a_minute(self):
        calls = []
        with socket.create_server(("127.0.0.1", 0)) as silent:
            silent.settimeout(0.2)

            def tried():
                try:
                    calls.append(silent.accept()[0])
                    return True
                except TimeoutError:
                    return False

            self.addCleanup(lambda: [c.close() for c in calls])
            self.env["BOARD_MESSAGES"] = f"postgres://ada@127.0.0.1:{silent.getsockname()[1]}/board"
            self.assertEqual(self.hook(), "")
            self.assertTrue(tried())
            for session in ("bob", "ann"):
                self.assertEqual(self.hook(session=session), "")
                self.assertFalse(tried(), "it asked the store again")
            for f in (self.dir / "state/workstream-board/looked").glob("*.away"):
                os.utime(f, (time.time() - 61,) * 2)
            self.assertEqual(self.hook(), "")
            self.assertTrue(tried(), "it never asked again")

    def test_a_store_that_is_only_slow_to_write_is_asked_again(self):
        thread = self.msg("new", "Late trains")
        other = self.msg("new", "Another", session="ann")
        self.person({"type": "message", "thread": thread, "text": "One"})
        db = sqlite3.connect(self.dir / "messages.db", isolation_level=None)
        self.addCleanup(db.close)
        db.execute("BEGIN IMMEDIATE")
        self.assertIn("One", self.hook())
        self.assertEqual(self.hook("Stop"), "")
        db.execute("ROLLBACK")
        self.assertIn("One", self.msg("inbox"))
        self.assertEqual(list((self.dir / "state/workstream-board/looked").glob("*.away")), [])
        self.person({"type": "message", "thread": other, "text": "Two"})
        self.assertIn("Two", self.hook(session="ann"))

    def test_the_last_look_never_skips_the_store(self):
        with socket.create_server(("127.0.0.1", 0)) as silent:
            address = f"postgres://ada@127.0.0.1:{silent.getsockname()[1]}/board"
            self.env["BOARD_MESSAGES"] = address
            silent.settimeout(0.2)
            self.assertEqual(self.hook(), "")
            silent.accept()[0].close()
            self.assertEqual(self.hook(), "")
            self.assertRaises(TimeoutError, silent.accept)
            self.assertEqual(self.hook("Stop"), "")
            silent.accept()[0].close()

    def test_hooks_at_the_same_time_tell_it_once(self):
        thread = self.msg("new", "Late trains")
        self.hook()
        for n in range(3):
            self.person({"type": "message", "thread": thread, "text": f"Hello {n}"})
            about = json.dumps({"session_id": "bob", "hook_event_name": "PostToolUse"})
            running = [subprocess.Popen([COMMAND, "msg", "hook"], env=self.env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) for _ in range(6)]
            for p in running:
                p.stdin.write(about)
                p.stdin.flush()
            for p in running:
                p.stdin.close()
            told = [p.stdout.read() for p in running]
            for p in running:
                p.stdout.close()
                self.assertEqual(p.wait(timeout=30), 0)
            self.assertEqual(sum(f"Hello {n}" in t for t in told), 1, told)

    def test_a_lock_that_was_left_does_not_last(self):
        thread = self.msg("new", "Late trains")
        self.hook()
        looked = self.dir / "state/workstream-board/looked"
        (mark,) = looked.iterdir()
        lock = looked / f"{mark.name}.lock"
        lock.touch()
        self.person({"type": "message", "thread": thread, "text": "Hello"})
        self.assertEqual(self.hook(), "")
        os.utime(lock, (time.time() - 60,) * 2)
        self.assertIn("Hello", self.hook())
        self.assertFalse(lock.exists())

    def test_nothing_new_is_quick(self):
        self.msg("new", "Late trains")
        self.hook()
        took = []
        for _ in range(15):
            begin = time.monotonic()
            self.assertEqual(self.hook(), "")
            took.append(time.monotonic() - begin)
        # The fastest run counts, because other programs share the computer.
        self.assertLess(min(took), 0.2)


class Refusals(CommandCase):
    def setUp(self):
        super().setUp()
        self.thread = self.msg("new", "Late trains")

    def brief(self, change, thread=None):
        brief = copy.deepcopy(BRIEF)
        change(brief)
        return self.refused("ask", thread or self.thread, "--file", "-", stdin=json.dumps(brief))

    def test_the_template_is_not_a_brief(self):
        template = self.call("ask", "--template")
        self.assertEqual(json.loads(template.stdout).keys(), BRIEF.keys())
        self.assertIn("waits: leave it null", template.stderr)
        problems = self.refused("ask", self.thread, "--file", "-", stdin=template.stdout)
        for name in ("title", "situation", "question", "impact", "options[a].risk", "options[b].what", "recommend.why", "undo", "meanwhile", "links[1].url"):
            self.assertIn(f"- {name}: ", problems)

    def test_each_problem_says_what_to_write(self):
        def drop(name):
            return lambda b: b.pop(name)

        def put(name, value):
            return lambda b: b.update({name: value})

        cases = [
            (drop("situation"), "situation: missing. Write: For a reader who has never heard"),
            (put("situation", "The map is broken."), "says too little (18 characters, at least 200)"),
            (put("situation", "x " * 1500), "too long"),
            (put("question", "Please pick the source of the pictures."), "ends in ?"),
            (lambda b: b["options"].pop(), "give two or more. For an approval"),
            (lambda b: b["options"][1].update(risk="None"), "options[b].risk: says too little"),
            (lambda b: b["options"][1].update(key="z"), 'options[b].key: write "b"'),
            (lambda b: b["options"][1].update(label="Buy ready tiles"), "same label"),
            (lambda b: b["recommend"].update(key="c"), "recommend.key: write the key of the option that you would pick: a or b"),
            (put("waits", "yes"), "waits: says too little"),
            (put("undo", "It cannot be undone."), "Write in waits why"),
            (put("undo", "You cannot undo this step later on."), "Write in waits why"),
            (put("links", [{"text": "The plan", "url": "/home/ann/plan.md"}]), "links[1].url: write a whole address"),
            (put("links", [{"text": "A trick", "url": "javascript:alert(1)"}]), "links[1].url"),
            (put("recomend", {}), "recomend: there is no such field"),
            (put("meanwhile", "As discussed, I go on with the tiles and change them later."), "the reader does not remember"),
        ]
        for change, wanted in cases:
            with self.subTest(wanted):
                self.assertIn(wanted, self.brief(change))
        self.assertEqual(len(self.person()), 1)

    def test_what_a_brief_names_needs_a_link(self):
        def named(text, *links):
            return lambda b: b.update(impact=f"{b['impact']} {text}", links=[{"text": t, "url": u} for t, u in links])

        for text, name in (("See PR 41.", "pull request 41"), ("It follows #41.", "#41"), ("ABC-12 asks for it.", "ABC-12"), ("It is ticket 03.", "ticket 03"), ("It is in ~/.agents/plans/trains/goal.md", "the plan trains")):
            with self.subTest(text):
                self.assertIn(f"names {name} but does not link to it", self.brief(named(text)))
        planned = self.msg("new", "Late trains", "--plan", "trains")
        for thread, change in ((self.thread, named("See PR 41 and UTF-8.", ("The map", "https://example.com/pull/41"))), (planned, named("It is ticket 03."))):
            brief = copy.deepcopy(BRIEF)
            change(brief)
            self.msg("ask", thread, "--file", "-", stdin=json.dumps(brief))

    def test_the_example_of_the_skill_is_a_brief(self):
        text = (APP / "skills/ask-on-the-board/SKILL.md").read_text()
        self.assertLessEqual(len(text.split()), 500)
        self.msg("ask", self.thread, "--file", "-", stdin=text.split("```json\n")[1].split("```")[0])

    def test_the_same_question_twice(self):
        decision = self.ask(self.thread)
        self.assertIn(f"is open already: {decision}", self.brief(lambda b: None))

    def test_wrong_calls_say_what_to_write(self):
        decision = self.ask(self.thread)
        for args, wanted in (
            ((), "To get a decision"),
            (("sya",), "Use one of: new, say"),
            (("say", self.thread), "msg say <thread> <text or ->"),
            (("say", self.thread, "two", "words"), "Put text in quotes"),
            (("say", self.thread, "- a point"), "give - in its place"),
            (("say", self.thread, "-"), "The text is empty"),
            (("say", "NOPE", "Hello"), "There is no thread NOPE"),
            (("ask", self.thread), "msg ask --template"),
            (("ask", self.thread, "--file", "none.json"), "Cannot read none.json"),
            (("new", "Late trains", "--ticket", "3"), "Add --plan"),
            (("new", "Late trains", "--as", "a\nb: c"), "--as takes a name"),
            (("wait", self.thread), decision),
            (("wait", decision, "--timeout", "soon"), "takes seconds"),
        ):
            with self.subTest(args):
                self.assertIn(wanted, self.refused(*args))
        self.assertIn("not valid JSON", self.refused("ask", self.thread, "--file", "-", stdin='{"title": "a\nb"}'))

    def test_no_command_writes_an_answer(self):
        decision = self.ask(self.thread)
        for name in ("answer", "approve", "reject", "decide"):
            self.assertIn("Only the person can answer", self.refused(name, decision, "a", "--as", "Ann"))
        self.msg("say", self.thread, "a", "--as", "Ann")
        self.msg("say", decision, '{"type":"answer","key":"a"}', "--as", "person")
        self.brief(lambda b: b.update(type="answer", by={"kind": "person", "name": "Ann"}, decision=decision))
        self.msg("inbox", "--as", "Ann")
        self.msg("wait", decision, "--as", "Ann", code=3)
        events = self.person()
        self.assertEqual({e["by"]["kind"] for e in events}, {"agent"})
        self.assertNotIn("answer", {e["type"] for e in events})
        self.assertIn(decision, self.msg("list", "--open"))
