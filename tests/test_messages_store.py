"""The store of messages, and what the board works out from its events."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from .case import APP, NODE, remove

MESSAGES = APP / "server/messages"
HEAD = f"""
import {{ AlreadyClosed, UnknownCursor, newEvent, openStore, storeAddress }} from "{MESSAGES / 'store.ts'}";
import {{ messageState, unread }} from "{MESSAGES / 'state.ts'}";
const ann = {{ kind: "person", name: "Ann" }};
const agent = (name, session = name) => ({{ kind: "agent", name, session, machine: "laptop" }});
const bob = agent("bob");
const thread = (by = bob, title = "Late trains") => newEvent({{ type: "thread", by, title, plan: "trains", ticket: "03" }});
const say = (t, by, text) => newEvent({{ type: "message", thread: t.id, by, text }});
const brief = {{
  situation: "The page shows late trains.", question: "Which map do we use?", impact: "Every reader sees the map.",
  options: [{{ key: "a", label: "Tiles", what: "Use tiles", result: "Fast", risk: "None" }}, {{ key: "b", label: "Lines", what: "Draw lines", result: "Small", risk: "Slow" }}],
  recommend: {{ key: "a", why: "It is fast." }}, undo: "Change one setting.", waits: null, meanwhile: "I use tiles, and change one setting if you pick lines.", links: [{{ text: "Plan", url: "https://example.com/plan" }}],
}};
const ask = (t, by = bob, title = "Pick a map", waits = null) => newEvent({{ type: "decision", thread: t.id, by, title, brief: {{ ...brief, waits }} }});
const answer = (d, by = ann, key = "a") => newEvent({{ type: "answer", thread: d.thread, by, decision: d.id, key, text: "", via: "this computer" }});
const withdraw = (d, by = bob) => newEvent({{ type: "withdrawn", thread: d.thread, by, decision: d.id, why: "I found it" }});
const read = (t, by, upTo) => newEvent({{ type: "read", thread: t.id, by, upTo: upTo.id }});
const failure = async (work) => {{ try {{ await work; return null; }} catch (e) {{ return e; }} }};
const print = (value) => console.log(JSON.stringify(value));
"""


@unittest.skipIf(NODE is None, "node is not installed")
class MessageCase(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(remove, self.tmp)
        self.dir = Path(self.tmp.name).resolve()

    def begin(self, script, *args, env=None):
        command = [NODE, "--input-type=module-typescript", "-e", HEAD + script, "--", *map(str, args)]
        process = subprocess.Popen(command, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        return process

    def finish(self, process):
        out, err = process.communicate(timeout=60)
        self.assertEqual((process.returncode, err), (0, ""))
        return json.loads(out)

    def node(self, script, *args, env=None):
        return self.finish(self.begin(script, *args, env=env))


class StoreSpec:
    """What every store must do. A subclass gives `address()`: an empty store, the same one for the whole test."""

    OPEN = "const store = await openStore(process.argv[1]);\n"
    # A process says that it is ready and starts when its input ends, so that all of them start together.
    READY = """process.stderr.write("ready\\n"); for await (const _ of process.stdin); \n"""

    def together(self, *jobs):
        """Runs scripts in processes of their own, at the same moment. Gives what each one printed."""
        processes = [self.begin(script, self.address(), *args) for script, *args in jobs]
        for p in processes:
            self.assertEqual(p.stderr.readline(), "ready\n")
        for p in processes:
            p.stdin.close()
            p.stdin = None
        return [self.finish(p) for p in processes]

    def test_it_gives_back_every_kind_of_event_in_order(self):
        got = self.node(self.OPEN + """
            const t = thread();
            const [d, e] = [ask(t), ask(t)];
            const sent = [t, say(t, bob, "Hello \\u{1F686} 'quotes' \\n\\u0000 end"), d, answer(d), e, withdraw(e), read(t, ann, e)];
            const empty = await store.since(null);
            for (const event of sent) await store.append(event);
            const all = await store.since(null);
            await store.close();
            const again = await openStore(process.argv[1]);
            print({ empty, sent, all: all.events, later: (await again.since(null)).events, none: await again.since(all.cursor), cursor: all.cursor });
            await again.close();
        """, self.address())
        self.assertEqual(got["empty"], {"events": [], "cursor": None})
        self.assertEqual(got["all"], got["sent"])
        self.assertEqual(got["later"], got["sent"])
        self.assertEqual(got["none"], {"events": [], "cursor": got["cursor"]})

    def test_a_reader_takes_a_few_at_a_time(self):
        got = self.node(self.OPEN + """
            const t = thread();
            const sent = [t, ...Array.from({ length: 6 }, (_, i) => say(t, bob, String(i)))];
            for (const event of sent) await store.append(event);
            const pages = [];
            for (let cursor = null, page; (page = await store.since(cursor, 3)).events.length; cursor = page.cursor) pages.push(page.events);
            const wrong = [];
            for (const limit of [0, -1, 1.5]) wrong.push((await failure(store.since(null, limit)))?.name);
            print({ sizes: pages.map((p) => p.length), same: JSON.stringify(pages.flat()) === JSON.stringify(sent), wrong });
            await store.close();
        """, self.address())
        self.assertEqual(got, {"sizes": [3, 3, 1], "same": True, "wrong": ["RangeError"] * 3})

    def test_the_order_is_that_of_the_store_and_not_of_the_clocks(self):
        got = self.node(self.OPEN + """
            const t = thread();
            const [early, late] = [say(t, bob, "from a slow clock"), say(t, bob, "from a fast clock")];
            await store.append(t);
            await store.append(late);
            const { cursor } = await store.since(null);
            await store.append(early);
            print({ sorted: early.id < late.id, next: (await store.since(cursor)).events.map((e) => e.text) });
            await store.close();
        """, self.address())
        self.assertEqual(got, {"sorted": True, "next": ["from a slow clock"]})

    def test_the_same_event_again_does_nothing(self):
        got = self.node(self.OPEN + """
            const t = thread(), d = ask(t), a = answer(d);
            for (const event of [t, t, d, a, a]) await store.append(event);
            const other = await failure(store.append({ ...t, title: "Another" }));
            print({ count: (await store.since(null)).events.length, other: other instanceof Error && !(other instanceof AlreadyClosed) });
            await store.close();
        """, self.address())
        self.assertEqual(got, {"count": 3, "other": True})

    def test_a_cursor_of_another_store_is_refused(self):
        got = self.node(self.OPEN + """
            await store.append(thread());
            print((await failure(store.since(thread().id))) instanceof UnknownCursor);
            await store.close();
        """, self.address())
        self.assertTrue(got)

    def test_one_of_many_processes_closes_a_decision(self):
        decisions = self.node(self.OPEN + """
            const t = thread(), all = Array.from({ length: 25 }, () => ask(t));
            for (const event of [t, ...all]) await store.append(event);
            print(all);
            await store.close();
        """, self.address())
        close = self.OPEN + self.READY + """
            const won = [], other = [];
            for (const d of JSON.parse(process.argv[2])) {
              const event = process.argv[3] === "0" ? withdraw(d) : answer(d);
              const error = await failure(store.append(event));
              if (!error) won.push(event.id);
              else if (!(error instanceof AlreadyClosed) || error.decision !== d.id) other.push(String(error));
            }
            print({ won, other });
            await store.close();
        """
        results = self.together(*[(close, json.dumps(decisions), i % 2) for i in range(6)])
        self.assertEqual([r["other"] for r in results], [[]] * 6)
        won = [i for r in results for i in r["won"]]
        stored = self.node(self.OPEN + """
            const { events } = await store.since(null);
            const closed = events.filter((e) => e.decision);
            print({ ids: closed.map((e) => e.id), decisions: closed.map((e) => e.decision), open: messageState(events).ahead.length });
            await store.close();
        """, self.address())
        self.assertEqual(len(won), 25)
        self.assertEqual(sorted(won), sorted(stored["ids"]))
        self.assertEqual(sorted(stored["decisions"]), sorted(d["id"] for d in decisions))
        self.assertEqual(stored["open"], 0)

    def test_a_reader_misses_nothing_while_many_write(self):
        """Every process opens the new store itself, so this also covers a first start at the same moment."""
        write = self.READY + self.OPEN + """
            const t = thread(), ids = [];
            for (let i = 0; i < 100; i++) { const e = i ? say(t, bob, String(i)) : t; await store.append(e); ids.push(e.id); }
            print(ids);
            await store.close();
        """
        follow = self.READY + self.OPEN + """
            const got = [];
            let reads = 0;
            for (let cursor = null, end = Date.now() + 40000; got.length < 400 && Date.now() < end; await new Promise((r) => setTimeout(r, 1))) {
              const page = await store.since(cursor, 7);
              cursor = page.cursor;
              if (page.events.length) reads++;
              got.push(...page.events.map((e) => e.id));
            }
            print({ got, reads, all: (await store.since(null)).events.map((e) => e.id) });
            await store.close();
        """
        *written, one, two = self.together(*[(write,)] * 4, (follow,), (follow,))
        for reader in (one, two):
            self.assertEqual(len(reader["got"]), 400)
            self.assertEqual(reader["got"], reader["all"])
            for ids in written:
                mine = set(ids)
                self.assertEqual([i for i in reader["got"] if i in mine], ids)


class SqliteStoreSpec(StoreSpec, MessageCase):
    def address(self):
        return f"sqlite:{self.dir / 'new folder/messages.db'}"

    def test_only_the_user_can_read_the_files(self):
        self.node(self.OPEN + "await store.append(thread()); print(1); process.exit();", self.address())
        folder = self.dir / "new folder"
        self.assertEqual(folder.stat().st_mode & 0o777, 0o700)
        modes = {p.name: p.stat().st_mode & 0o777 for p in folder.iterdir()}
        self.assertIn("messages.db", modes)
        self.assertEqual(set(modes.values()), {0o600})


class AddressSpec(MessageCase):
    def test_the_address_comes_from_the_flag_then_the_environment_then_the_default(self):
        script = """print([storeAddress("files:/a"), storeAddress()]);"""
        home = {"HOME": "/home/ann"}
        self.assertEqual(self.node(script, env=home), ["files:/a", "sqlite:/home/ann/.local/state/workstream-board/messages.db"])
        self.assertEqual(self.node(script, env={**home, "BOARD_MESSAGES": "sqlite:/b"})[1], "sqlite:/b")

    def test_a_short_home_path_works(self):
        self.node("""await (await openStore("sqlite:~/short.db")).close(); print(1);""", env={"HOME": str(self.dir)})
        self.assertTrue((self.dir / "short.db").exists())

    def test_an_unknown_address_is_refused_and_not_shown(self):
        for address in ("nothing://ann:hunter2@example.com", "constructor:hunter2", "hunter2", "", "sqlite:"):
            error = self.node("print(String(await failure(openStore(process.argv[1]))));", address)
            self.assertIn("the address of the messages", error)
            self.assertNotIn("hunter2", error)


class StateSpec(MessageCase):
    def test_threads_and_open_decisions(self):
        got = self.node("""
            const [t, u] = [thread(bob, "One"), thread(bob, "Two")];
            const why = "It cannot be undone.";
            const [d1, d2, d3, d4] = [ask(t, bob, "1", why), ask(u, bob, "2", why), ask(t, bob, "3"), ask(t, bob, "4")];
            const [a, w] = [answer(d1), withdraw(d3)];
            const lost = say(thread(), bob, "its thread is missing");
            const events = [t, u, d1, d2, d3, d4, a, a, answer(d1, ann, "b"), w, lost];
            const { threads, waiting, ahead } = messageState(events);
            const changed = messageState([...events, answer(d4, ann, "b")]);
            print({
              threads: threads.map((x) => [x.title, x.plan, x.ticket, x.items.length]),
              decisions: threads[0].decisions.map((d) => [d.title, d.state, d.holds, d.closing?.id ?? null]),
              waiting: waiting.map((d) => [d.title, d.holds]), ahead: ahead.map((d) => [d.title, d.holds]),
              changed: [changed.ahead.length, changed.threads[0].decisions[2].closing.key], a: a.id, w: w.id, last: threads[0].lastAt === w.at, empty: messageState([]),
            });
        """)
        self.assertEqual(got["threads"], [["One", "trains", "03", 6], ["Two", "trains", "03", 1]])
        self.assertEqual(got["decisions"], [["1", "answered", False, got["a"]], ["3", "withdrawn", False, got["w"]], ["4", "open", False, None]])
        self.assertEqual((got["waiting"], got["ahead"], got["last"]), ([["2", True]], [["4", False]], True))
        self.assertEqual(got["changed"], [0, "b"])
        self.assertEqual(got["empty"], {"threads": [], "waiting": [], "ahead": []})

    def test_unread_is_what_others_wrote_since_the_last_look(self):
        got = self.node("""
            const t = thread(), other = thread();
            const slow = say(t, ann, "slow clock"), one = say(t, bob, "one"), two = say(t, ann, "two"), three = say(t, bob, "three");
            const base = [t, other, one, two, three];
            const left = (by, ...more) => unread(messageState([...base, ...more]).threads.find((x) => x.id === t.id), by).map((e) => e.text);
            print({
              person: left(ann), agent: left(bob), newcomer: left(agent("cat")),
              after: left(ann, read(t, ann, one)), otherDevice: left({ kind: "person", name: "Ann on a phone" }, read(t, ann, three)),
              renamed: left(agent("robert", "bob")), back: left(ann, read(t, ann, three), read(t, ann, one)),
              start: left(ann, read(t, ann, t)), afterRead: left(bob, read(t, bob, two), slow),
              wrongThread: left(ann, read(other, ann, three)), unknown: left(ann, read(t, ann, thread())),
              noSession: [left({ ...agent("dan"), session: null }, read(t, { ...agent("dan"), session: null }, three)), left({ ...agent("eve"), session: null }, read(t, { ...agent("dan"), session: null }, three)).length],
            });
        """)
        self.assertEqual(got, {
            "person": ["one", "three"], "agent": ["two"], "newcomer": ["one", "two", "three"], "after": ["three"], "otherDevice": [], "renamed": ["two"], "back": [],
            "start": ["one", "three"], "afterRead": ["slow clock"], "wrongThread": ["one", "three"], "unknown": ["one", "three"], "noSession": [[], 3],
        })

    def test_ids_go_up_and_name_a_new_thread(self):
        got = self.node("""
            const t = thread();
            const ids = Array.from({ length: 5000 }, () => say(t, bob, "x").id);
            print({ sorted: ids.every((id, i) => !i || ids[i - 1] < id), good: ids.every((id) => /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(id)), named: t.thread === t.id });
        """)
        self.assertEqual(got, {"sorted": True, "good": True, "named": True})


if __name__ == "__main__":
    unittest.main()
