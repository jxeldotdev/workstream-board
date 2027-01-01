"""The store of messages, and what the board works out from its events."""
import glob
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
import unittest

from .case import APP, NODE, PACKAGES, remove
from .r2 import LocalR2, needs_r2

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

FINAL = ["Cannot be undone", "It can't be undone.", "It can\u2019t be undone", "This cannot be reversed", "Irreversible", "You cannot undo this step later on.", "The change is irreversible.", "Put it back by hand. The deleted rows cannot be restored.",
         "This is not reversible.", "There is no way back.", "There is no way to undo it.", "It is impossible to undo.", "You will not be able to go back.", "Once it is sent it can never be taken back.", "There is no backup so this cannot be undone.",
         "With no backup you cannot undo it.", "Nothing is lost, but it cannot be undone.", "Anything that was deleted cannot be undone.", "The step cannot be\nundone.", "This is not small and cannot be undone.",
         "Sent emails cannot be recalled.", "the data is deleted forever", "The rows are permanently deleted.", "The old key is gone for good.", "If we cannot revert cleanly, the data is lost forever.",
         "If you delete it, it cannot be undone.", "If it runs it cannot be undone."]
UNDOABLE = ["Can be undone", "It can be undone in a minute.", "There is nothing that cannot be undone.", "Nothing here cannot be undone.", "Nothing is irreversible.", "It is not irreversible.", "It isn't irreversible.", "No step is irreversible.", "It does not do anything that cannot be undone.",
            "There is nothing you cannot undo.", "Change one setting back. It takes a minute.", "Undo it with one click.", "Change one line back. It cannot be undone after a year.", "You cannot break anything, and undo takes a minute.", "No undo is needed, because nothing changes.",
            "If we cannot revert cleanly, restore the backup.", "If it can't be undone in the app, run the old version.", "Nothing is deleted forever."]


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


class FilesStoreSpec(StoreSpec, MessageCase):
    def address(self):
        return f"files:{self.dir / 'new folder/messages'}"

    def test_each_event_is_one_file_that_only_the_user_can_read(self):
        sent = self.node(self.OPEN + "const t = thread(), sent = [t, say(t, bob, 'Hi')]; for (const e of sent) await store.append(e); print(sent);", self.address())
        folder = self.dir / "new folder/messages"
        self.assertEqual(folder.stat().st_mode & 0o777, 0o700)
        files = sorted(folder.iterdir())
        self.assertEqual([p.name for p in files], ["000000001.json", "000000002.json"])
        self.assertEqual([json.loads(p.read_text()) for p in files], sent)
        self.assertEqual({p.stat().st_mode & 0o777 for p in files}, {0o600})


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class ServerCase(MessageCase):
    """Starts a server of its own for one class of tests, with its data in a temporary folder."""

    @classmethod
    def serve(cls, command, ready, env=None):
        log = open(Path(cls.folder.name) / "log", "w+")
        cls.addClassCleanup(log.close)
        server = subprocess.Popen(command, env=env, stdout=log, stderr=log)
        cls.addClassCleanup(server.wait)
        cls.addClassCleanup(server.terminate)
        for _ in range(300):
            if ready():
                return
            if server.poll() is not None:
                break
            time.sleep(0.1)
        log.seek(0)
        raise RuntimeError(f"{command[0]} does not start: {log.read()[-2000:]}")

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(remove, cls.folder)
        cls.port = free_port()
        cls.start(Path(cls.folder.name) / "data")


# Debian and Ubuntu keep the programs of Postgres outside PATH.
POSTGRES = shutil.which("initdb") or next(iter(glob.glob("/usr/lib/postgresql/*/bin/initdb")), None)


@unittest.skipIf(POSTGRES is None, "Postgres is not tested: initdb is not installed")
@unittest.skipUnless((PACKAGES / "pg").exists(), "Postgres is not tested: the package pg is missing, so run npm ci")
class PostgresStoreSpec(StoreSpec, ServerCase):
    @classmethod
    def start(cls, data):
        programs = Path(POSTGRES).parent
        subprocess.run([POSTGRES, "-D", data, "-U", "ann", "--auth=trust", "--no-sync", "-E", "UTF8", "--locale=C"], check=True, capture_output=True)
        cls.psql = [programs / "psql", "-h", "127.0.0.1", "-p", str(cls.port), "-U", "ann", "-d", "postgres", "-qc"]
        cls.serve([programs / "postgres", "-D", data, "-h", "127.0.0.1", "-p", str(cls.port), "-k", "", "-F"],
                  lambda: subprocess.run([*cls.psql, "SELECT 1"], capture_output=True).returncode == 0)

    def setUp(self):
        super().setUp()
        self.database = self._testMethodName[:60]
        subprocess.run([*self.psql, f"CREATE DATABASE {self.database}"], check=True)

    def address(self):
        return f"postgres://ann@127.0.0.1:{self.port}/{self.database}"

    def test_it_goes_on_after_the_server_drops_its_connections(self):
        got = self.node(self.OPEN + """
            const t = thread();
            await store.append(t);
            const { execFileSync } = await import("node:child_process");
            const [program, ...args] = JSON.parse(process.argv[2]);
            execFileSync(program, [...args, "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND backend_type = 'client backend'"]);
            await new Promise((r) => setTimeout(r, 200));
            await store.append(say(t, bob, "back"));
            print((await store.since(null)).events.length);
            await store.close();
        """, self.address(), json.dumps(list(map(str, self.psql))))
        self.assertEqual(got, 2)


class S3Case(MessageCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(remove, folder)
        cls.r2 = LocalR2(folder.name)
        cls.addClassCleanup(cls.r2.stop)
        cls.r2.start()

    def begin(self, script, *args, env=None):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("AWS_")}
        return super().begin(script, *args, env=env or {**clean, **self.r2.KEY})

    def address(self):
        return self.r2.address(f"late ones+/{self._testMethodName}")


# Every request goes through `around`, and `sent` keeps what it was.
WATCH = """
    const real = globalThis.fetch, sent = [];
    let around = (request, go) => go();
    globalThis.fetch = (request) => { sent.push(`${request.method} ${request.url.split("/").at(-1)}`); return around(request, () => real(request)); };
    const count = async (work) => { sent.length = 0; await work; return [...sent]; };
"""


@needs_r2
class S3StoreSpec(StoreSpec, S3Case):
    WATCH = WATCH

    def test_it_goes_on_after_the_bucket_was_away(self):
        script = self.OPEN + """
            await store.append(thread());
            print((await store.since(null)).events.length);
        """
        self.assertEqual(self.node(script, self.address()), 1)
        address = self.address()
        self.r2.stop()
        try:
            away = self.node("print(String(await failure(openStore(process.argv[1]).then((s) => s.since(null)))));", address)
        finally:
            self.r2.start()
        self.assertIn("did not answer (ECONNREFUSED)", away)
        self.assertEqual(self.address(), address)
        self.assertEqual(self.node(script, address), 2)

    def test_how_many_requests_it_needs(self):
        got = self.node(self.WATCH + self.OPEN + """
            const t = thread(), open = () => openStore(process.argv[1]);
            const first = await count(store.append(t));
            const next = await count(store.append(say(t, bob, "1")));
            for (let i = 2; i < 200; i++) await store.append(say(t, bob, String(i)));
            const { cursor } = await store.since(null);
            await store.append(say(t, bob, "in the second part"));
            const page = await store.since(cursor);
            print({
              first, next, news: page.events.map((e) => e.text), quiet: await count(store.since(page.cursor)),
              cold: await count((await open()).since(null)), coldQuiet: await count((await open()).since(page.cursor)), coldAppend: await count((await open()).append(say(t, bob, "x"))),
            });
        """, self.address())
        one, two = "000000001.json", "000000002.json"
        self.assertEqual(got, {
            "first": [f"GET {one}", "GET check-match.json", *["PUT check.json", "PUT check-match.json"] * 2, f"PUT {one}"], "next": [f"GET {one}", f"PUT {one}"],
            "news": ["in the second part"], "quiet": [f"GET {two}"], "cold": [f"GET {one}", f"GET {two}"], "coldQuiet": [f"GET {two}"], "coldAppend": [f"GET {one}", f"GET {two}", f"PUT {two}"],
        })

    def test_an_event_is_stored_once_when_the_reply_is_lost(self):
        got = self.node(self.WATCH + self.OPEN + """
            const t = thread(), d = ask(t);
            for (const event of [t, d]) await store.append(event);
            const noReply = () => { throw new TypeError("fetch failed"); }, error = () => new Response("", { status: 500 });
            for (const [event, lose] of [[answer(d), noReply], [say(t, bob, "again"), error]]) {
              let once = true;
              around = async (request, go) => {
                const reply = await go();
                if (request.method !== "PUT" || !once) return reply;
                once = false;
                return lose();
              };
              await store.append(event);
            }
            print((await store.since(null)).events.map((e) => e.type));
        """, self.address())
        self.assertEqual(got, ["thread", "decision", "answer", "message"])

    def test_a_writer_that_gets_no_answer_gives_up_and_says_if_it_may_be_stored(self):
        got = self.node(self.WATCH + self.OPEN + """
            const t = thread();
            await store.append(t);
            const names = [], down = () => { throw new TypeError("fetch failed"); };
            around = down;
            names.push((await failure(store.append(say(t, bob, "never left")))).name);
            around = async (request, go) => { if (request.method === "GET") return go(); await go(); around = down; return down(); };
            names.push((await failure(store.append(say(t, bob, "arrived")))).name);
            around = (request, go) => (request.method === "GET" ? go() : down());
            const begin = Date.now();
            names.push((await failure(store.append(say(t, bob, "only writes fail")))).name);
            const seconds = (Date.now() - begin) / 1000;
            around = (request, go) => go();
            print({ names, quick: seconds < 9, texts: (await store.since(null)).events.slice(1).map((e) => e.text) });
        """, self.address())
        self.assertEqual(got, {"names": ["BucketError", "MaybeStored", "MaybeStored"], "quick": True, "texts": ["arrived"]})

    def test_a_server_that_ignores_the_conditions_is_refused(self):
        for header in ("if-none-match", "if-match"):
            error = self.node(self.WATCH + self.OPEN + """
                around = (request, go) => (request.method === "PUT" && request.headers.has(process.argv[2]) ? new Response("", { status: 200 }) : go());
                print(String(await failure(store.append(thread()))));
            """, self.address().replace("?", f"/{header}?"), header)
            self.assertIn("ignores If-None-Match or If-Match", error)

    def test_what_is_wrong_is_said_without_the_key(self):
        script = "print(String(await failure(openStore(process.argv[1]).then((s) => s.append(thread())))));"
        bad = {**os.environ, **self.r2.KEY, "AWS_SECRET_ACCESS_KEY": "hunter2"}
        for address, env, words in (
            (self.address(), bad, "403 SignatureDoesNotMatch"),
            (self.address().replace("//trains", "//planes"), None, "404 NoSuchBucket"),
            ("s3://trains/a", {**os.environ, "AWS_ACCESS_KEY_ID": "", "AWS_SECRET_ACCESS_KEY": "hunter2"}, "need AWS_ACCESS_KEY_ID"),
            ("s3://ann:hunter2@trains/a", None, "the address of the messages"),
            ("s3://trains/a?secret=hunter2", None, "the address of the messages"),
        ):
            error = self.node(script, address, env=env)
            self.assertIn(words, error)
            self.assertNotIn("hunter2", error)


@needs_r2
class CopiedS3StoreSpec(StoreSpec, S3Case):
    """The same store with its copy on this computer, which all processes of a test share."""
    OPEN = "const store = await openStore(process.argv[1], process.env.STATE);\n"

    def begin(self, script, *args, env=None):
        return super().begin(script, *args, env={**os.environ, **self.r2.KEY, "STATE": str(self.dir)})

    def parts(self):
        return sorted((self.dir / "copies").glob("*/*.json"))

    def test_only_the_user_can_read_the_copy(self):
        self.node(self.OPEN + "await store.append(thread()); print(1);", self.address())
        (folder,) = (self.dir / "copies").iterdir()
        self.assertEqual(folder.stat().st_mode & 0o777, 0o700)
        self.assertEqual({p.name: p.stat().st_mode & 0o777 for p in folder.iterdir()}, dict.fromkeys(("000000001.json", "asked", "sessions"), 0o600))

    def test_a_full_part_is_read_from_the_copy(self):
        got = self.node(WATCH + self.OPEN + """
            const t = thread();
            await store.appendMany([t, ...Array.from({ length: 250 }, (_, i) => say(t, bob, String(i)))]);
            const again = await openStore(process.argv[1], process.env.STATE);
            const requests = await count(again.since(null));
            print({ requests, events: (await again.since(null)).events.length });
        """, self.address())
        self.assertEqual(got, {"requests": ["GET 000000002.json"], "events": 251})

    def test_a_store_that_was_replaced_is_read_from_its_start(self):
        """The second bucket stands for the first one after somebody deleted it. An answer in the old one counts no more."""
        fill = self.OPEN + """
            const t = thread();
            await store.appendMany([t, ...Array.from({ length: Number(process.argv[2]) - 1 }, (_, i) => say(t, bob, String(i)))]);
            print((await store.since(null)).cursor);
        """
        look = self.OPEN + """
            const from = await failure(store.since(process.argv[2]));
            const t = thread();
            await store.append(t);
            const { events } = await store.since(null);
            print({ refused: from instanceof UnknownCursor, count: events.length, last: events.at(-1).id === t.id });
        """
        for old, new in ((3, 0), (3, 2), (200, 0), (200, 2), (230, 0), (230, 3), (400, 410)):
            with self.subTest(old=old, new=new):
                one, two = (self.address().replace("?", f"/{old}-{new}-{name}?") for name in "ab")
                self.begin_empty()
                cursor = self.node(fill, one, old)
                (folder,) = (self.dir / "copies").iterdir()
                kept = self.dir / "kept"
                folder.rename(kept)
                if new:
                    self.node(fill, two, new)
                    (other,) = (self.dir / "copies").iterdir()
                    shutil.rmtree(other)
                kept.rename(folder.with_name(folder.name.replace(f"{old}-{new}-a", f"{old}-{new}-b")))
                self.assertEqual(self.node(look, two, cursor), {"refused": True, "count": new + 1, "last": True})
                # Another computer, without a copy, sees the same.
                self.begin_empty()
                self.assertEqual(self.node(self.OPEN + "print((await store.since(null)).events.length);", two), new + 1)

    def begin_empty(self):
        shutil.rmtree(self.dir / "copies", ignore_errors=True)

    def test_a_damaged_copy_is_read_again(self):
        script = self.OPEN + "print((await store.since(null)).events.length);"
        self.node(self.OPEN + "await store.append(thread()); print(1);", self.address())
        self.parts()[0].write_text('{"full":tr')
        self.assertEqual(self.node(script, self.address()), 1)
        self.assertEqual(len(json.loads(self.parts()[0].read_text())["events"]), 1)


class AddressSpec(MessageCase):
    def test_sqlite_loads_no_code_of_the_other_stores(self):
        script = """
            const { registerHooks } = await import("node:module");
            const loaded = [];
            registerHooks({ load(url, context, next) { loaded.push(url); return next(url, context); } });
            const store = await openStore(process.argv[1]);
            await store.append(thread());
            await store.since(null);
            await store.close();
            print(loaded.filter((url) => url.startsWith("file:")).map((url) => url.split("/messages/").at(-1)));
        """
        self.assertEqual(self.node(script, f"sqlite:{self.dir / 'm.db'}"), ["store/sqlite.ts"])

    def test_the_address_comes_from_the_flag_then_the_environment_then_the_default(self):
        script = """print([storeAddress("files:/a"), storeAddress()]);"""
        home = {"HOME": "/home/ann"}
        self.assertEqual(self.node(script, env=home), ["files:/a", "sqlite:/home/ann/.local/state/workstream-board/messages.db"])
        self.assertEqual(self.node(script, env={**home, "BOARD_MESSAGES": "sqlite:/b"})[1], "sqlite:/b")

    def test_a_short_home_path_works(self):
        self.node("""await (await openStore("sqlite:~/short.db")).close(); print(1);""", env={"HOME": str(self.dir)})
        self.assertTrue((self.dir / "short.db").exists())

    def test_an_unknown_address_is_refused_and_not_shown(self):
        for address in ("nothing://ann:hunter2@example.com", "constructor:hunter2", "hunter2", "", "sqlite:", "files:", "postgres://ann:hunter2@:x"):
            error = self.node("print(String(await failure(openStore(process.argv[1]))));", address)
            self.assertIn("the address of the messages", error)
            self.assertNotIn("hunter2", error)


class StateSpec(MessageCase):
    def test_what_cannot_be_undone_is_known_by_its_words(self):
        got = self.node(f"""
            const {{ isFinal }} = await import("{MESSAGES / 'final.ts'}");
            print(JSON.parse(process.argv[1]).map((undo) => isFinal(undo)));""", json.dumps(FINAL + UNDOABLE))
        self.assertEqual({w: g for w, g in zip(FINAL + UNDOABLE, got)}, dict.fromkeys(FINAL, True) | dict.fromkeys(UNDOABLE, False))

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
