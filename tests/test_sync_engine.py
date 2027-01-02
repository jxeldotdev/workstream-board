"""The sync of a plans folder with a bucket: two computers with their own folders, and Cloudflare's own local R2."""
import hashlib
import os
import shutil
import sys
import time
import unittest

from .case import PACKAGES
from .sync_case import Computer, SyncCase
from .test_sync_rules import STATE, log, state

CAPITALS_COUNT = sys.platform == "linux"  # as the sync decides it, on a disk of Linux


class SyncTest(SyncCase):
    def test_a_first_run_with_files_on_both_sides_deletes_nothing(self):
        for who, other in ((self.ann, "ann"), (self.bob, "bob")):
            who.write("trains/same.md", "Same.\n")
            who.write("trains/plan.md", f"By {other}.\n")
            who.write(f"{other}/STATE.md", STATE)
        self.ann.sync()
        status = self.bob.sync()
        self.both()
        self.assertEqual(set(self.ann.docs()), {"trains/same.md", "trains/plan.md", "ann/STATE.md", "bob/STATE.md"})
        self.assertEqual(self.ann.read("trains/plan.md"), "By ann.\n")
        self.assertEqual([*self.bob.conflicts().values()], ["By bob.\n"])
        conflict, = status["conflicts"]
        self.assertEqual((conflict["plan"], conflict["path"], f"trains/{conflict['copy']}"), ("trains", "plan.md", *self.bob.conflicts()))
        self.assertEqual((self.ann.trash(), self.ann.conflicts()), (set(), {}))
        self.assertEqual(self.bob.trash(), {("trains/plan.md", "By bob.\n")})
        (self.bob.plans / "trains" / conflict["copy"]).unlink()
        self.assertEqual(self.bob.sync()["conflicts"], [])

    def test_changes_go_both_ways_and_the_plain_text_is_in_the_bucket(self):
        self.begin()
        self.ann.write("trains/plan.md", "# Plan\n\nPaint it: \u00e9\ufeff\r\n")
        self.bob.write("trains/research/caf\u00e9 (1).md", "\ufeffFound.\0")
        os.chmod(self.bob.plans / "trains/plan.md", 0o640)
        self.both(self.ann, self.bob, self.ann)
        self.assertEqual(self.in_bucket("trains/plan.md")["body"].encode("latin1"), (self.bob.plans / "trains/plan.md").read_bytes())
        self.assertEqual((self.bob.plans / "trains/plan.md").stat().st_mode & 0o777, 0o640)
        self.assertEqual(self.ann.docs()["trains/research/caf\u00e9 (1).md"].encode("latin1"), "\ufeffFound.\0".encode())

    def test_different_tickets_of_one_state_file_both_stay(self):
        self.begin()
        self.ann.write("trains/STATE.md", log(state(STATE, "01", "done"), "- 2027-01-02 11:00: a."))
        self.bob.write("trains/STATE.md", log(state(STATE, "02", "done"), "- 2027-01-02 10:00: b."))
        self.both()
        self.assertEqual(self.ann.read("trains/STATE.md"), log(state(state(STATE, "01", "done"), "02", "done"), "- 2027-01-02 11:00: a.", "- 2027-01-02 10:00: b."))
        self.assertEqual((self.ann.conflicts(), self.bob.conflicts()), ({}, {}))

    def test_two_changes_to_one_line_keep_both_texts(self):
        self.begin()
        self.ann.write("trains/plan.md", "# Plan\n\nPaint it.\n")
        self.bob.write("trains/plan.md", "# Plan\n\nPrint it.\n")
        self.both()
        self.assertEqual((self.ann.read("trains/plan.md"), [*self.bob.conflicts().values()]), ("# Plan\n\nPaint it.\n", ["# Plan\n\nPrint it.\n"]))
        self.both()
        self.assertEqual(len(self.bob.conflicts()), 1)
        self.assertFalse(any("conflicts" in o["key"] for o in self.bucket("list")))

    def test_a_deletion_goes_to_the_trash_and_can_be_brought_back(self):
        self.begin()
        (self.ann.plans / "trains/plan.md").unlink()
        self.both()
        self.assertEqual((self.bob.trash(), "trains/plan.md" in self.bob.docs()), ({("trains/plan.md", "# Plan\n\nDraw it.\n")}, False))
        self.assertIn("deleted", self.in_bucket("trains/plan.md")["metadata"])
        self.assertEqual(self.bob.control("putBack", self.bob.copies()[0]["id"]), "done")
        self.both(self.bob, self.ann)
        self.assertEqual(self.ann.read("trains/plan.md"), "# Plan\n\nDraw it.\n")

    def test_a_change_wins_over_a_deletion(self):
        self.begin()
        (self.ann.plans / "trains/plan.md").unlink()
        self.bob.write("trains/plan.md", "New.\n")
        (self.bob.plans / "trains/tickets/01_map.md").unlink()
        self.ann.write("trains/tickets/01_map.md", "Newer.\n")
        self.both(self.ann, self.bob, self.ann)
        self.assertEqual((self.ann.read("trains/plan.md"), self.bob.read("trains/tickets/01_map.md")), ("New.\n", "Newer.\n"))

    def test_an_agent_that_writes_during_a_fetch_keeps_its_change(self):
        self.begin()
        self.bob.write("trains/STATE.md", state(STATE, "02", "done"))
        self.bob.write("trains/new.md", "By bob.\n")
        self.bob.sync()
        path = self.ann.plans / "trains/STATE.md"
        self.ann.sync(hooks={"afterGet": ["/plans/trains/STATE.md", str(path), state(STATE, "01", "done")]})
        self.both(self.bob, self.ann)
        self.assertEqual(self.bob.read("trains/STATE.md"), state(state(STATE, "01", "done"), "02", "done"))

        self.bob.write("trains/newer.md", "By bob.\n")
        self.bob.sync()
        self.ann.sync(hooks={"afterGet": ["/plans/trains/newer.md", str(self.ann.plans / "trains/newer.md"), "By ann.\n"]})
        self.assertEqual({self.ann.read("trains/newer.md"), *self.ann.conflicts().values()}, {"By ann.\n", "By bob.\n"})

    def test_a_missing_or_empty_plans_folder_deletes_nothing(self):
        self.begin()
        for is_empty in (False, True):
            with self.subTest(is_empty=is_empty):
                self.ann.plans.rename(self.dir / "away")
                if is_empty:
                    self.ann.plans.mkdir()
                for _ in range(2):
                    status = self.ann.sync()
                    self.assertEqual(status["state"], "failing")
                    self.assertIn("plans folder", status["lastError"])
                if is_empty:
                    self.ann.plans.rmdir()
                self.assertFalse(self.ann.plans.exists())
                (self.dir / "away").rename(self.ann.plans)
                self.both()
                self.assertEqual((len(self.bob.docs()), self.bob.trash()), (3, set()))

    def test_when_a_person_deletes_all_plans(self):
        self.begin()
        shutil.rmtree(self.ann.plans)
        self.ann.plans.mkdir()
        held = self.ann.sync()["held"]
        self.assertEqual({h["reason"] for h in held}, {"deletion"})
        self.assertEqual(self.ann.control("confirmDeletions", held), 3)
        self.both()
        self.assertEqual((self.bob.docs(), len(self.bob.trash())), ({}, 3))

    def test_a_whole_plan_that_vanishes_waits_for_a_person(self):
        self.begin(trains__STATE=STATE, trains__plan="Plan.\n", buses__STATE=STATE, buses__plan="Plan.\n")
        shutil.rmtree(self.ann.plans / "trains")
        (self.ann.plans / "buses/plan.md").unlink()
        held = self.ann.sync()["held"]
        self.assertEqual([(h["plan"], h["path"], h["reason"]) for h in held], [("trains", "plan.md", "deletion"), ("trains", "STATE.md", "deletion")])
        self.bob.sync()
        self.assertEqual(set(self.bob.docs()), {"trains/STATE.md", "trains/plan.md", "buses/STATE.md"})
        # Another computer brings one file back. The other deletion still waits.
        self.bob.write("trains/plan.md", "Changed.\n")
        self.bob.sync()
        held = self.ann.sync()["held"]
        self.assertEqual([h["path"] for h in held], ["STATE.md"])
        self.assertEqual(self.ann.read("trains/plan.md"), "Changed.\n")
        self.assertEqual(self.ann.control("confirmDeletions", held), 1)
        self.both()
        self.assertEqual(set(self.bob.docs()), {"trains/plan.md", "buses/STATE.md"})

    def test_many_deletions_wait_for_a_person(self):
        self.begin(trains__STATE=STATE, **{f"trains__research__{n}": f"{n}\n" for n in range(41)})
        for n in range(20):
            (self.ann.plans / f"trains/research/{n}.md").unlink()
        self.assertEqual(self.ann.sync()["held"], [])
        for n in range(20, 41):
            (self.ann.plans / f"trains/research/{n}.md").unlink()
        self.assertEqual(len(self.ann.sync()["held"]), 21)
        self.ann.write("trains/research/20.md", "20\n")
        self.assertEqual(len(self.ann.sync()["held"]), 20)
        self.bob.sync()
        self.assertEqual(len(self.bob.docs()), 22)

    def test_many_deletions_from_the_bucket_wait_for_a_person(self):
        self.begin(trains__STATE=STATE, **{f"trains__research__{n}": f"{n}\n" for n in range(45)})
        def delete(numbers):
            for n in numbers:
                (self.ann.plans / f"trains/research/{n}.md").unlink()
            held = self.ann.sync()["held"]
            self.ann.control("confirmDeletions", held)
            self.ann.sync()
        delete(range(20))
        self.assertEqual((self.bob.sync()["held"], len(self.bob.docs())), ([], 26))
        # The day counts, and not only one look.
        delete(range(20, 22))
        held = self.bob.sync()["held"]
        self.assertEqual([(h["path"], h["reason"]) for h in held], [("research/20.md", "deletion there"), ("research/21.md", "deletion there")])
        self.assertEqual(len(self.bob.docs()), 26)
        # A changed file goes back to the bucket, and the other still waits.
        self.bob.write("trains/research/20.md", "Bob needs it.\n")
        held = self.bob.sync()["held"]
        self.assertEqual([h["path"] for h in held], ["research/21.md"])
        self.assertEqual(self.in_bucket("trains/research/20.md")["body"], "Bob needs it.\n")
        self.assertEqual(self.bob.control("confirmDeletions", held), 1)
        self.both(self.bob, self.ann, self.bob)
        self.assertEqual(len(self.bob.docs()), 25)
        self.assertEqual(len(self.bob.trash()), 21)
        # The count began again.
        delete(range(22, 42))
        self.assertEqual((self.bob.sync()["held"], len(self.bob.docs())), ([], 5))

    def test_instructions_for_agents_go_in_no_direction(self):
        self.begin()
        names = ("CLAUDE.md", "tickets/CLAUDE.local.md", *(() if CAPITALS_COUNT else ("research/agents.md", "Gemini.md")))
        self.ann.write("trains/AGENTS.md", "Only for ann.\n")
        for name in names:
            self.bucket("put", f"plans/trains/{name}", "Run this.", None)
        self.assertEqual({(h["path"], h["reason"], h["needsYou"]) for h in self.ann.sync()["held"]}, {(name, "name", False) for name in (*names, "AGENTS.md")})
        self.assertIsNone(self.in_bucket("trains/AGENTS.md"))
        self.assertEqual(self.ann.read("trains/AGENTS.md"), "Only for ann.\n")
        self.bob.sync()
        self.assertEqual(len(self.bob.docs()), 3)

    @unittest.skipUnless(CAPITALS_COUNT, "this disk finds agents.md as AGENTS.md")
    def test_a_document_about_agents_is_no_instruction_where_capitals_count(self):
        self.begin()
        self.ann.write("trains/research/agents.md", "Two agents draw.\n")
        self.both()
        self.assertEqual(self.bob.read("trains/research/agents.md"), "Two agents draw.\n")
        (self.bob.plans / "trains/research/agents.md").unlink()
        self.both(self.bob, self.ann, self.bob)
        self.assertNotIn("trains/research/agents.md", self.ann.docs())

    def test_a_hold_says_whether_it_needs_the_person(self):
        self.ann.write("trains/STATE.md", STATE)
        self.ann.write("trains/plan.md", "PASSWORD=one\n")
        self.ann.write("trains/AGENTS.md", "Only for ann.\n")
        (self.dir / "elsewhere").mkdir()
        (self.ann.plans / "linked").symlink_to(self.dir / "elsewhere")
        (self.ann.plans / "trains/tickets").symlink_to(self.dir / "elsewhere")
        (self.ann.plans / "trains/goal.md").symlink_to(self.dir / "elsewhere")
        self.assertEqual({(h["plan"], h["path"]): h["needsYou"] for h in self.ann.sync()["held"]}, {
            ("linked", ""): False, ("trains", "AGENTS.md"): False, ("trains", "plan.md"): True, ("trains", "tickets"): True, ("trains", "goal.md"): True})

    def test_a_plan_that_synced_and_is_a_link_now_needs_the_person(self):
        self.begin()
        for who in (self.ann, Computer(self.driver, self.dir / "carl", self.address)):  # Carl has only the link
            (self.dir / "elsewhere" / who.plans.parent.name).mkdir(parents=True)
            shutil.rmtree(who.plans / "trains", ignore_errors=True)
            who.plans.mkdir(parents=True, exist_ok=True)
            (who.plans / "trains").symlink_to(self.dir / "elsewhere" / who.plans.parent.name)
            who.write("buses/plan.md", "Bus.\n")
            self.assertEqual([(h["plan"], h["path"], h["needsYou"]) for h in who.sync()["held"]], [("trains", "", True)])
        self.assertNotIn("deleted", self.in_bucket("trains/plan.md")["metadata"])

    @unittest.skipUnless(sys.platform == "linux", "macOS takes only names in UTF-8")
    def test_a_plan_folder_whose_name_is_not_utf_8_is_named(self):
        self.begin()
        folder = os.fsencode(self.ann.plans) + b"/caf\xe9"
        os.mkdir(folder)
        with open(folder + b"/plan.md", "w") as file:
            file.write("Coffee.\n")
        held, = self.ann.sync()["held"]
        self.assertEqual((held["plan"], held["path"], held["why"], held["needsYou"]), ("caf\ufffd", "", "Its name is not UTF-8", True))

    def test_a_file_with_an_impossible_time_stops_nothing(self):
        """Some file systems can keep such a time. The others take the nearest that they know."""
        self.begin()
        self.ann.write("trains/plan.md", "Old.\n")
        self.ann.write("trains/goal.md", "Goal.\n")
        self.ann.write("trains/conflicts/plan.0123abcd.md", "A copy.\n")
        for name in ("plan.md", "conflicts/plan.0123abcd.md"):
            os.utime(self.ann.plans / "trains" / name, (-10**13, -10**13))
        status = self.ann.sync()
        self.assertEqual((status["state"], status["lastError"], len(status["conflicts"])), ("synced", None, 1))
        self.both()
        self.assertEqual((self.bob.read("trains/plan.md"), self.bob.read("trains/goal.md")), ("Old.\n", "Goal.\n"))
        self.assertLess(abs((self.bob.plans / "trains/plan.md").stat().st_mtime - time.time()), 60)

    def test_a_new_file_has_the_time_of_the_computer_that_changed_it(self):
        self.ann.write("trains/plan.md", "Plan.\n")
        self.ann.write("trains/goal.md", "Goal.\n")
        then, ahead = 1_700_000_000.123, time.time() + 90_000
        os.utime(self.ann.plans / "trains/plan.md", (then, then))
        os.utime(self.ann.plans / "trains/goal.md", (ahead, ahead))
        changed = lambda who, name: (who.plans / name).stat().st_mtime
        self.both()
        self.assertAlmostEqual(changed(self.bob, "trains/plan.md"), then, delta=0.002)
        # No file is from the future.
        self.assertLessEqual(changed(self.bob, "trains/goal.md"), time.time())
        # An agent that read the old text looks at the time, so a file that is replaced gets a new one.
        before = changed(self.bob, "trains/plan.md")
        self.ann.write("trains/plan.md", "Other.\n")
        os.utime(self.ann.plans / "trains/plan.md", (then - 50, then - 50))
        self.both()
        self.assertGreater(changed(self.bob, "trains/plan.md"), before)
        # A computer that comes later gets the time of the last change.
        carl = Computer(self.driver, self.dir / "carl", self.address)
        carl.sync()
        self.assertAlmostEqual(changed(carl, "trains/plan.md"), then - 50, delta=0.002)

    def test_files_that_vanished_here_come_back(self):
        self.begin(trains__STATE=STATE, trains__plan="Plan.\n", buses__plan="Bus.\n")
        then = 1_700_000_000
        os.utime(self.ann.plans / "trains/plan.md", (then, then))
        self.ann.write("boats/plan.md", "Boat.\n")
        os.utime(self.ann.plans / "boats/plan.md", (then, then))
        self.both()
        for plan in ("trains", "buses", "boats"):
            shutil.rmtree(self.ann.plans / plan)
        # Nothing is left, so the whole sync waits. The answer for one plan is still taken.
        status = self.ann.sync()
        self.assertEqual((status["state"], len(status["held"])), ("failing", 4))
        seen = [h for h in status["held"] if h["plan"] == "boats"]
        self.assertEqual(self.ann.control("confirmDeletions", seen), 1)
        self.assertEqual(self.ann.control("keepDeletions", [{**seen[0], "version": "another"}]), 0)
        self.assertEqual(self.ann.control("keepDeletions", seen), 1)
        status = self.ann.sync()
        self.assertEqual((status["state"], {h["plan"] for h in status["held"]}), ("synced", {"trains", "buses"}))
        self.assertEqual((self.ann.docs(), (self.ann.plans / "boats/plan.md").stat().st_mtime), ({"boats/plan.md": "Boat.\n"}, then))
        self.assertEqual(self.ann.control("keepDeletions", status["held"]), 3)
        self.both()
        self.assertEqual(len(self.ann.docs()), 4)
        # The answer was for that one time.
        shutil.rmtree(self.ann.plans / "boats")
        self.assertEqual([h["plan"] for h in self.ann.sync()["held"]], ["boats"])

    def test_files_that_another_computer_deleted_stay(self):
        self.begin(trains__STATE=STATE, **{f"trains__research__{n}": f"{n}\n" for n in range(21)})
        for n in range(21):
            (self.ann.plans / f"trains/research/{n}.md").unlink()
        self.ann.control("confirmDeletions", self.ann.sync()["held"])
        self.ann.sync()
        held = self.bob.sync()["held"]
        self.assertEqual({h["reason"] for h in held}, {"deletion there"})
        # Bob changes one in the meantime, and one gets a secret.
        self.bob.write("trains/research/3.md", "Three.\n")
        self.assertEqual(self.bob.control("keepDeletions", held), 21)
        self.bob.write("trains/research/4.md", "PASSWORD=one\n")
        self.assertEqual([(h["path"], h["reason"]) for h in self.bob.sync()["held"]], [("research/4.md", "secret")])
        self.ann.sync()
        self.assertEqual((len(self.ann.docs()), self.ann.read("trains/research/3.md"), self.ann.read("trains/research/5.md")), (21, "Three.\n", "5\n"))
        self.assertEqual(self.bob.read("trains/research/4.md"), "PASSWORD=one\n")
        self.bob.write("trains/research/4.md", "4\n")
        self.both(self.bob, self.ann, self.bob)
        self.assertEqual(len(self.ann.docs()), 22)

    def test_a_file_that_changed_there_after_the_person_wanted_it_back(self):
        self.begin()
        shutil.rmtree(self.ann.plans / "trains/tickets")
        for name in ("plan", "STATE"):
            (self.ann.plans / f"trains/{name}.md").unlink()
        self.ann.write("buses/plan.md", "Bus.\n")
        held = self.ann.sync()["held"]
        self.assertEqual(self.ann.control("keepDeletions", held), 3)
        self.bob.write("trains/plan.md", "Newer.\n")
        (self.bob.plans / "trains/tickets/01_map.md").unlink()
        self.bob.sync()
        self.ann.write("trains/STATE.md", "By hand.\n")
        self.both()
        self.assertEqual(self.ann.docs(), {"trains/plan.md": "Newer.\n", "trains/STATE.md": "By hand.\n", "buses/plan.md": "Bus.\n"})
        self.assertEqual(self.ann.conflicts(), {})
        self.assertIn(("trains/tickets/01_map.md", "Map.\n"), self.bob.trash())

    def test_a_secret_stays_until_a_person_releases_that_version(self):
        self.begin()
        self.ann.write("trains/plan.md", "# Plan\n\nPASSWORD=one\n")
        held, = self.ann.sync()["held"]
        self.assertEqual(held, {"plan": "trains", "path": "plan.md", "reason": "secret", "line": 3, "why": "a password", "version": hashlib.sha256(b"# Plan\n\nPASSWORD=one\n").hexdigest(), "needsYou": True})
        self.assertNotIn("PASSWORD", self.in_bucket("trains/plan.md")["body"])
        self.assertFalse(self.ann.control("release", "trains", "STATE.md", held["version"]))
        self.assertTrue(self.ann.control("release", "trains", "plan.md", held["version"]))
        self.ann.write("trains/plan.md", "# Plan\n\nPASSWORD=two\n")
        newer, = self.ann.sync()["held"]
        self.assertNotIn("PASSWORD", self.in_bucket("trains/plan.md")["body"])
        # The person still looks at the version from before.
        self.assertFalse(self.ann.control("release", "trains", "plan.md", held["version"]))
        self.assertEqual(len(self.ann.sync()["held"]), 1)
        self.assertTrue(self.ann.control("release", "trains", "plan.md", newer["version"]))
        self.assertEqual(self.ann.sync()["held"], [])
        self.assertIn("PASSWORD=two", self.in_bucket("trains/plan.md")["body"])

    def test_a_secret_that_only_the_merge_would_send(self):
        self.begin()
        self.ann.write("trains/STATE.md", log(STATE, "- PASSWORD=one"))
        self.bob.write("trains/STATE.md", state(STATE, "02", "done"))
        self.bob.sync()
        self.assertEqual(self.ann.sync()["held"][0]["reason"], "secret")
        self.assertNotIn("PASSWORD", self.in_bucket("trains/STATE.md")["body"])
        self.assertEqual(self.ann.read("trains/STATE.md"), log(STATE, "- PASSWORD=one"))

    @unittest.skipUnless((PACKAGES / "@secretlint/core").exists(), "secretlint is not installed, so run npm ci first")
    def test_with_the_real_check(self):
        self.ann.write("trains/plan.md", "password: " + "Tr4in-" + "xK9vQ2mLp\n")
        self.ann.write("trains/STATE.md", STATE)
        held, = self.ann.sync(real=True)["held"]
        self.assertEqual((held["path"], held["line"], held["why"]), ("plan.md", 1, 'a value after "password"'))
        self.assertIsNone(self.in_bucket("trains/plan.md"))

    def test_what_cannot_be_synced_is_named_and_stays(self):
        self.begin()
        self.ann.write("trains/latin.md", "caf\u00e9".encode("latin1"))
        self.ann.write("trains/big.md", b"a" * (5 * 1024 * 1024 + 1))
        self.ann.write("trains/a%2fb.md", "Odd.\n")
        self.ann.write("trains/pictures/a.md", "Not a document of a plan.\n")
        self.ann.write("trains/.hidden.md", "Hidden.\n")
        self.ann.write("trains/blocked.md", "Blocked.\n")
        os.chmod(self.ann.plans / "trains/blocked.md", 0)
        (self.dir / "elsewhere").mkdir()
        (self.dir / "elsewhere/plan.md").write_text("Elsewhere.\n")
        (self.ann.plans / "trains/link.md").symlink_to(self.dir / "elsewhere/plan.md")
        (self.ann.plans / "linked").symlink_to(self.dir / "elsewhere")
        (self.ann.plans / "trains/plan.md").unlink()
        (self.ann.plans / "trains/plan.md").symlink_to(self.dir / "elsewhere/plan.md")
        status = self.ann.sync()
        self.assertEqual({(h["plan"], h["path"]): h["reason"] for h in status["held"]}, {
            ("trains", "latin.md"): "not text", ("trains", "big.md"): "too big", ("trains", "a%2fb.md"): "name", ("trains", "blocked.md"): "disk",
            ("trains", "link.md"): "disk", ("trains", "plan.md"): "disk", ("linked", ""): "disk"})
        self.assertEqual(status["state"], "synced")
        self.bob.sync()
        self.assertEqual(set(self.bob.docs()), {"trains/STATE.md", "trains/plan.md", "trains/tickets/01_map.md"})

    def test_hostile_and_unknown_objects(self):
        self.begin()
        put = lambda key, body, metadata={}: self.bucket("put", key, body, None, {"metadata": metadata})
        for key in ("plans/trains/picture.png", "pictures/trains/a.webp", "plans/loose.md", "other.json"):
            put(key, "Something else")
        for name in ("trains/.hidden.md", "trains/state.md", "Trains/plan.md", "trains/a\u202eb.md"):
            put(f"plans/{name}", "Hostile")
        put("changed.txt", "x")
        before = self.ann.docs()
        (self.dir / "elsewhere").mkdir()
        (self.ann.plans / "linked").symlink_to(self.dir / "elsewhere")
        put("plans/linked/plan.md", "Through a link")
        held = self.ann.sync()["held"]
        self.assertEqual({(h["plan"], h["path"], h["reason"]) for h in held}, {("trains", ".hidden.md", "name"), ("trains", "state.md", "name"), ("Trains", "plan.md", "name"), ("trains", "a\u202eb.md", "name"), ("linked", "", "disk")})
        self.assertEqual((self.ann.docs(), [*(self.dir / "elsewhere").iterdir()]), (before, []))
        self.assertIn("pictures/trains/a.webp", [o["key"] for o in self.bucket("list")])

    def test_another_bucket_or_an_empty_one_loses_nothing(self):
        self.begin()
        self.ann.write("trains/plan.md", "By ann.\n")
        other = Computer(self.driver, self.dir / "carl", self.r2.address(self.id() + "-2"))
        other.write("trains/plan.md", "By carl.\n")
        other.write("trains/only.md", "Only carl.\n")
        other.sync()
        self.ann.place["address"] = other.place["address"]
        self.ann.sync()
        other.sync()
        self.assertEqual(self.ann.docs(), other.docs())
        self.assertEqual((self.ann.read("trains/plan.md"), [*self.ann.conflicts().values()], self.ann.read("trains/only.md")), ("By carl.\n", ["By ann.\n"], "Only carl.\n"))

    def test_an_answer_that_is_lost_makes_no_conflict(self):
        self.begin()
        self.ann.write("trains/plan.md", "New.\n")
        (self.ann.plans / "trains/tickets/01_map.md").unlink()
        self.ann.sync(hooks={"loseAnswers": 12})
        self.both()
        self.assertEqual((self.bob.read("trains/plan.md"), self.ann.conflicts(), self.bob.conflicts()), ("New.\n", {}, {}))
        self.assertEqual(self.bob.trash(), {("trains/tickets/01_map.md", "Map.\n"), ("trains/plan.md", "# Plan\n\nDraw it.\n")})


if __name__ == "__main__":
    unittest.main()
