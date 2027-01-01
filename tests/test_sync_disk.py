"""How the sync replaces a file while agents write, with each set of programs that a system can have."""
from contextlib import closing, contextmanager
import fcntl
import hashlib
import os
import shutil
import sqlite3
import stat
import time
import unittest
import uuid

from .sync_case import Driver, SyncCase, needs_exchange, needs_no_capitals
from .test_sync_rules import STATE, log, state

OLD = "# Plan\n\nDraw it.\n"
LINE = "- One line.\n"


@contextmanager
def locked(folder):
    """The lock that state.py takes."""
    handle = os.open(folder, os.O_RDONLY)
    try:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield
    finally:
        os.close(handle)


class EachWay:
    def use_tool(self, name, script):
        """Ann's sync finds this program first. In it, REAL is the real one."""
        tools = self.dir / "own-tools"
        tools.mkdir(exist_ok=True)
        (tools / name).write_text("#!/bin/sh\n" + script.replace("REAL", shutil.which(name)) + "\n")
        (tools / name).chmod(0o755)
        self.ann.driver = Driver(tools)
        self.addCleanup(self.ann.driver.close)

    def test_state_py_and_the_sync_wait_for_each_other(self):
        self.begin()
        self.bob.write("trains/STATE.md", state(STATE, "02", "done"))
        self.bob.sync()
        path = self.ann.plans / "trains/STATE.md"
        with locked(path.parent):
            before = path.read_bytes()
            self.ann.start()
            self.until(lambda: any(r.endswith("/trains/STATE.md") for r in self.driver.ask("requests")))
            time.sleep(0.3)
            # As in state.py: compare, and then replace.
            self.assertEqual(path.read_bytes(), before)
            (path.parent / ".STATE.new").write_text(log(state(STATE, "01", "done"), "- Ann did a."))
            (path.parent / ".STATE.new").rename(path)
        self.until(lambda: self.ann.status()["state"] == "synced" and "Ann did a" in self.in_bucket("trains/STATE.md")["body"])
        self.assertEqual(self.ann.read("trains/STATE.md"), log(state(state(STATE, "01", "done"), "02", "done"), "- Ann did a."))
        self.assertEqual(self.ann.conflicts(), {})

    def test_an_agent_that_writes_in_the_very_last_moment_keeps_its_text(self):
        self.begin()
        self.bob.write("trains/plan.md", "# Plan\n\nPaint it.\n")
        self.bob.write("trains/goal.md", "Goal.\n")
        (self.bob.plans / "trains/tickets/01_map.md").unlink()
        self.bob.sync()
        path = self.ann.plans / "trains/plan.md"
        self.ann.sync(hooks={"beforeMove": [str(path), "\nMore by ann.\n"]})
        self.assertEqual((self.ann.read("trains/plan.md"), self.ann.conflicts()), ("# Plan\n\nPaint it.\n\nMore by ann.\n", {}))

        (self.ann.plans / "trains/goal.md").unlink()
        self.both()
        self.ann.write("trains/plan.md", "# Plan\n")
        self.ann.sync()
        (self.ann.plans / "trains/plan.md").unlink()
        self.ann.sync()
        self.bob.sync(hooks={"beforeMove": [str(self.bob.plans / "trains/plan.md"), "More by bob.\n"]})
        self.assertIn("More by bob.", self.bob.read("trains/plan.md"))

    def test_a_program_that_still_writes_to_a_replaced_file(self):
        self.begin()
        self.bob.write("trains/plan.md", "By bob.\n")
        self.bob.sync()
        with open(self.ann.plans / "trains/plan.md", "a") as file:
            self.ann.sync()
            file.write("More by ann.\n")
        self.assertEqual((self.ann.read("trains/plan.md"), self.ann.conflicts()), ("By bob.\n", {}))
        self.assertEqual(self.ann.sync(later=61_000)["conflicts"][0]["path"], "plan.md")
        self.assertEqual([*self.ann.conflicts().values()], ["# Plan\n\nDraw it.\nMore by ann.\n"])
        self.assertFalse((self.ann.plans / ".workstream-sync").exists())

    def test_a_private_file_stays_private(self):
        self.begin()
        path = self.ann.plans / "trains/plan.md"
        path.chmod(0o600)
        self.ann.write("trains/plan.md", "# Plan\n\nPaint it.\n")
        self.bob.write("trains/plan.md", "# Plan\n\nPrint it.\n")
        self.bob.sync()
        self.ann.sync()
        copy, = self.ann.conflicts()
        modes = lambda *paths: {stat.S_IMODE(p.stat().st_mode) for p in paths}
        self.assertEqual(modes(path, self.ann.plans / copy), {0o600})
        path.unlink()
        mine = next(c for c in self.ann.copies() if "Paint" in c["text"])
        self.ann.control("putBack", mine["id"])
        self.assertEqual((path.read_text(), modes(path)), ("# Plan\n\nPaint it.\n", {0o600}))

    def test_a_text_in_conflicts_that_a_person_changed(self):
        """The same text comes there again. The changed copy stays, and the text gets another name."""
        self.begin()
        for text in ("By bob.\n", "By bob again.\n"):
            self.bob.write("trains/plan.md", text)
            self.bob.sync()
            self.ann.write("trains/plan.md", "By ann.\n")
            self.ann.sync()
            for copy in self.ann.conflicts():
                if text == "By bob.\n":
                    self.ann.write(copy, "Solved.\n")
        self.assertEqual(sorted(self.ann.conflicts().values()), ["By ann.\n", "Solved.\n"])


    def test_a_conflicts_folder_that_is_a_link_holds_only_that_file(self):
        self.begin()
        (self.dir / "elsewhere").mkdir()
        link = self.ann.plans / "trains/conflicts"
        link.symlink_to(self.dir / "elsewhere")
        self.bob.write("trains/plan.md", "By bob.\n")
        self.bob.sync()
        with open(self.ann.plans / "trains/plan.md", "a") as file:
            self.ann.sync()
            file.write("More by ann.\n")
        # A crash left this exchange half done, and the text in it is of an editor.
        self.ann.write(f".workstream-sync/{int(time.time() * 1000)}-{uuid.uuid4()}-{'a' * 64}-{'b' * 64}-swap/trains/STATE.md", "By an editor.\n")
        for text in ("One.\n", "Two.\n"):
            self.ann.write("trains/goal.md", text)
            self.ann.write("buses/plan.md", text)
            status = self.ann.sync(later=61_000)
            self.assertEqual((status["state"], [(h["plan"], h["path"], h["reason"]) for h in status["held"]]), ("synced", [("trains", "plan.md", "disk"), ("trains", "STATE.md", "disk")]))
            self.assertIn("conflicts", status["held"][0]["why"])
            self.assertEqual((self.in_bucket("trains/goal.md")["body"], self.in_bucket("buses/plan.md")["body"]), (text, text))
        link.unlink()
        self.assertEqual(self.ann.sync(later=61_000)["held"], [])
        self.assertEqual(sorted(self.ann.conflicts().values()), ["# Plan\n\nDraw it.\nMore by ann.\n", "By an editor.\n"])
        self.assertEqual([*(self.dir / "elsewhere").iterdir()], [])

    def test_a_file_that_cannot_go_back_to_its_place_is_not_deleted_in_the_bucket(self):
        """A crash left the file away, and its folder is a link now."""
        self.begin()
        folder, old = self.ann.plans / "trains/tickets", "Map.\n"
        self.ann.write(f".workstream-sync/{int(time.time() * 1000)}-{uuid.uuid4()}-{hashlib.sha256(old.encode()).hexdigest()}-{'b' * 64}-replace/trains/tickets/01_map.md", old)
        shutil.rmtree(folder)
        (self.dir / "elsewhere").mkdir()
        folder.symlink_to(self.dir / "elsewhere")
        self.assertEqual(self.ann.sync()["state"], "synced")
        self.assertNotIn("deleted", self.in_bucket("trains/tickets/01_map.md")["metadata"])
        folder.unlink()
        self.assertEqual(self.ann.sync()["held"], [])
        self.assertEqual(self.ann.read("trains/tickets/01_map.md"), old)


class OldLinuxTest(EachWay, SyncCase):
    """With flock, and a mv that cannot exchange, or on a file system that cannot."""
    without = ("mv",)


class MacTest(EachWay, SyncCase):
    """Without flock and without mv --exchange. python3 takes the lock."""
    without = ("mv", "flock")

    def test_a_program_that_writes_while_the_file_is_away(self):
        self.begin()
        self.ann.write("trains/STATE.md", state(STATE, "01", "done"))
        self.bob.write("trains/STATE.md", state(STATE, "02", "done"))
        self.bob.sync()
        status = self.ann.sync(hooks={"afterMove": [str(self.ann.plans / "trains/STATE.md"), LINE]})
        self.assertEqual((self.ann.read("trains/STATE.md"), [*self.ann.conflicts().values()]), (state(state(STATE, "01", "done"), "02", "done"), [LINE]))
        self.assertEqual(status["conflicts"][0]["path"], "STATE.md")


    @needs_no_capitals
    def test_a_file_with_other_capitals_that_comes_while_the_file_is_away(self):
        self.begin()
        self.ann.write("trains/plan.md", "# Plan\n\nDraw it.\n\nBy ann.\n")
        self.bob.write("trains/plan.md", "# Plan, by bob\n\nDraw it.\n")
        self.bob.sync()
        path = self.ann.plans / "trains/plan.md"
        self.ann.sync(hooks={"afterMove": [str(path), "By an editor.\n", str(path.with_name("PLAN.md"))]})
        for _ in range(2):
            self.ann.sync()
            self.assertEqual(self.ann.docs()["trains/PLAN.md"], "By an editor.\n")
        self.assertTrue(any("By ann." in text for text in self.ann.conflicts().values()))
        self.assertEqual(self.in_bucket("trains/plan.md")["body"], "# Plan, by bob\n\nDraw it.\n")


@needs_no_capitals
class NoCapitalsTest(SyncCase):
    def test_a_file_that_gets_other_capitals_just_before_it_is_deleted(self):
        self.begin()
        (self.bob.plans / "trains/plan.md").unlink()
        self.bob.sync()
        path = self.ann.plans / "trains/plan.md"
        self.ann.sync(hooks={"beforeDelete": [str(path), str(path.with_name("PLAN.md"))]})
        self.both()
        self.assertEqual(self.bob.docs()["trains/PLAN.md"], OLD)


class NoLockTest(SyncCase):
    """Without flock and python3, nothing can take the lock of state.py."""
    without = ("flock", "python3")

    def test_it_syncs_and_says_once_that_there_is_no_lock(self):
        self.begin()
        with open(self.dir / "said", "w+") as said:
            self.ann.driver = Driver(self.dir / "tools", stderr=said)
            self.addCleanup(self.ann.driver.close)
            for text in ("One.\n", "Two.\n"):
                self.bob.write("trains/plan.md", text)
                self.bob.write("trains/STATE.md", text)
                self.bob.sync()
                self.assertEqual(self.ann.sync()["state"], "synced")
                self.assertEqual((self.ann.read("trains/plan.md"), self.ann.read("trains/STATE.md")), (text, text))
            said.seek(0)
            self.assertEqual(said.read().count("neither flock nor python3"), 1)


@needs_exchange
class NewLinuxTest(EachWay, SyncCase):
    """With flock and mv --exchange."""

    def test_many_changes_by_state_py_on_both_computers(self):
        self.begin()
        self.ann.start()
        self.bob.start()
        said = []
        for turn in range(80):
            for who, name in ((self.ann, "ann"), (self.bob, "bob")):
                path, line = who.plans / "trains/STATE.md", f"- 2027-01-02 {10 + turn // 60}:{turn % 60:02}: {name} {turn}."
                with locked(path.parent):
                    path.with_name(".STATE.new").write_text(log(path.read_text(), line))
                    path.with_name(".STATE.new").rename(path)
                said.append(line)
            time.sleep(0.03)
        self.until(lambda: self.ann.docs() == self.bob.docs() and self.ann.status()["state"] == self.bob.status()["state"] == "synced", 40)
        lines = self.ann.read("trains/STATE.md").split("\n")
        self.assertEqual([line for line in said if lines.count(line) != 1], [])
        self.assertEqual((self.ann.conflicts(), self.bob.conflicts()), ({}, {}))

    def test_a_lock_that_stays_is_named_and_stops_no_other_file(self):
        self.begin(trains__plan=OLD, buses__plan=OLD)
        for plan in ("trains", "buses"):
            self.bob.write(f"{plan}/plan.md", "By bob.\n")
        self.bob.sync()
        with locked(self.ann.plans / "trains"):
            held, = self.ann.sync()["held"]
            self.assertEqual((held["plan"], held["reason"], "locked" in held["why"]), ("trains", "disk", True))
            self.assertEqual((self.ann.read("trains/plan.md"), self.ann.read("buses/plan.md")), (OLD, "By bob.\n"))
        self.assertEqual(self.ann.sync()["held"], [])
        self.assertEqual(self.ann.read("trains/plan.md"), "By bob.\n")

    def test_a_locked_plan_makes_the_others_wait_only_once(self):
        self.begin(buses__plan=OLD, **{f"trains__research__{n}": f"{n}\n" for n in range(40)})
        for name in self.bob.docs():
            self.bob.write(name, "By bob.\n")
        self.bob.sync()
        with locked(self.ann.plans / "trains"):
            start = time.time()
            held = self.ann.sync()["held"]
            self.assertLess(time.time() - start, 20)
            self.assertEqual(({h["plan"] for h in held}, len(held)), ({"trains"}, 40))
            self.assertEqual(self.ann.read("buses/plan.md"), "By bob.\n")
        self.both()

    def test_a_locked_plan_and_many_copies_to_put_back(self):
        self.begin(buses__plan=OLD, **{f"trains__research__{n}": f"{n}\n" for n in range(5)})
        for name in self.ann.docs():
            self.ann.write(name, "New.\n")
        self.ann.sync()
        self.ann.control("pause")
        with closing(sqlite3.connect(self.ann.state / "sync.db")) as db, db:
            db.execute("UPDATE trash SET wish = ''")
        with locked(self.ann.plans / "trains"):
            start = time.time()
            self.ann.sync()
            self.assertLess(time.time() - start, 18)
            self.assertEqual((self.ann.read("buses/plan.md"), self.ann.read("trains/research/0.md")), (OLD, "New.\n"))
        self.ann.sync()
        self.assertEqual([self.ann.read(f"trains/research/{n}.md") for n in range(5)], [f"{n}\n" for n in range(5)])

    def test_a_mv_that_fails_or_hangs_after_it_exchanged(self):
        """An editor that knows no lock saves just before, so the exchange takes its text away."""
        for n, end in enumerate(("exit 1", "kill -9 $$", "exec sleep 60")):
            with self.subTest(end=end):
                self.begin(trains__plan=OLD)
                self.bob.write("trains/plan.md", "By bob.\n")
                self.bob.sync()
                path, once = self.ann.plans / "trains/plan.md", self.dir / f"once-{n}"
                self.use_tool("mv", f'mkdir {once} && echo "By an editor." > {path}\nREAL "$@"\n{end}')
                start = time.time()
                self.ann.sync()
                self.ann.sync(later=61_000)
                self.assertLess(time.time() - start, 50)
                self.assertIn("By an editor.\n", [self.ann.read("trains/plan.md"), *self.ann.conflicts().values()])
                self.assertIn(("trains/plan.md", OLD), self.ann.trash())
                self.ann.driver = self.driver
                shutil.rmtree(self.ann.plans / "trains/conflicts", ignore_errors=True)
                self.both()

    def test_a_mv_that_hangs_before_it_exchanged(self):
        self.begin()
        self.bob.write("trains/plan.md", "By bob.\n")
        self.bob.sync()
        self.use_tool("mv", "exec sleep 60")
        start = time.time()
        self.assertEqual(self.ann.sync()["state"], "synced")
        self.assertLess(time.time() - start, 25)
        self.assertEqual((self.ann.read("trains/plan.md"), self.ann.conflicts()), ("By bob.\n", {}))

    def test_a_flock_that_hangs(self):
        self.begin()
        self.bob.write("trains/plan.md", "By bob.\n")
        self.bob.sync()
        self.ann.write("buses/plan.md", "Bus.\n")
        self.use_tool("flock", "exec sleep 60")
        start = time.time()
        held, = self.ann.sync()["held"]
        self.assertLess(time.time() - start, 25)
        self.assertEqual((held["path"], held["reason"], self.in_bucket("buses/plan.md")["body"]), ("plan.md", "disk", "Bus.\n"))
        self.ann.driver = self.driver
        self.both()

    def test_an_agent_that_changes_the_new_text_at_once(self):
        self.begin()
        self.bob.write("trains/plan.md", "By bob.\n")
        self.bob.sync()
        self.use_tool("mv", f'REAL "$@" && mkdir {self.dir}/once && echo "And by ann." > {self.ann.plans}/trains/plan.md; true')
        self.both()
        self.assertEqual((self.bob.read("trains/plan.md"), self.ann.conflicts()), ("And by ann.\n", {}))

    def test_an_editor_that_writes_during_each_exchange(self):
        """It knows no lock, and it writes again while its first text is put back."""
        self.begin()
        self.bob.write("trains/plan.md", "By bob.\n")
        self.bob.sync()
        path, count, stop = self.ann.plans / "trains/plan.md", self.dir / "count", self.dir / "stop"
        self.use_tool("mv", f"""[ -e {stop} ] || {{ echo x >> {count}; echo "Edit $(wc -l < {count})." > {path}; }}
[ $(wc -l < {count}) -lt 2 ] || touch {stop}
exec REAL "$@" """)
        self.ann.sync()
        self.ann.sync(later=61_000)
        everywhere = "".join([self.ann.read("trains/plan.md"), *self.ann.conflicts().values(), *(text for _, text in self.ann.trash())])
        for text in ("Edit 1.", "Edit 2.", "By bob."):
            self.assertIn(text, everywhere)


if __name__ == "__main__":
    unittest.main()
