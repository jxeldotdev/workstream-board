"""No text that somebody wrote may be gone from every place: the trash of the sync, and the limits of a deletion."""
from contextlib import closing
from datetime import datetime, timezone
import random
import shutil
import sqlite3
import unittest

from .sync_case import Computer, SyncCase
from .test_sync_rules import STATE, log

DAY = 24 * 60 * 60 * 1000
PLAN = "trains/plan.md"
WORDS = "train late map draw paint board ticket builder proof merge review page line".split()


class TrashTest(SyncCase):
    def texts(self, who):
        return [c["text"] for c in who.copies()]

    def test_each_replaced_and_deleted_text_of_one_computer(self):
        self.ann.write(PLAN, "One.\n")
        self.ann.write("trains/STATE.md", STATE)
        self.ann.sync()
        self.assertEqual(self.ann.copies(), [])
        self.ann.write(PLAN, "Two \u00e9.\ufeff\r\n\0")
        self.ann.sync()
        (self.ann.plans / PLAN).unlink()
        self.ann.sync()
        newest, oldest = self.ann.copies()
        self.assertEqual((newest["plan"], newest["path"], newest["text"].encode("latin1")), ("trains", "plan.md", "Two \u00e9.\ufeff\r\n\0".encode()))
        self.assertEqual((newest["size"], newest["fault"]), (len("Two \u00e9.\ufeff\r\n\0".encode()), None))
        self.assertLess(abs((datetime.now(timezone.utc) - datetime.fromisoformat(newest["at"])).total_seconds()), 60)
        self.assertEqual((newest["why"], oldest["why"], oldest["text"]), ("The file was deleted on this computer", "This computer sent a newer text to the bucket", "One.\n"))
        self.assertEqual(self.ann.control("putBack", newest["id"]), "done")
        self.assertEqual((self.ann.plans / PLAN).read_bytes(), "Two \u00e9.\ufeff\r\n\0".encode())
        self.ann.sync()
        self.assertEqual(self.in_bucket(PLAN)["body"].encode("latin1"), "Two \u00e9.\ufeff\r\n\0".encode())
        self.assertEqual(self.ann.control("putBack", 999), "gone")

    def test_a_plans_folder_from_a_backup(self):
        self.begin()
        shutil.copytree(self.ann.plans, self.dir / "backup")
        self.ann.write(PLAN, "Today.\n")
        self.both()
        shutil.rmtree(self.ann.plans)
        (self.dir / "backup").rename(self.ann.plans)
        self.both()
        for who in (self.ann, self.bob):
            self.assertIn((PLAN, "Today.\n"), who.trash())

    def test_a_text_that_a_fetch_or_a_merge_replaced(self):
        self.begin()
        self.bob.write(PLAN, "By bob.\n")
        self.both()
        self.assertEqual(self.ann.trash(), {(PLAN, "# Plan\n\nDraw it.\n")})
        self.bob.write("trains/STATE.md", log(STATE, "- Bob."))
        self.bob.sync()
        self.ann.write("trains/STATE.md", log(STATE, "- Ann."))
        self.ann.sync()
        self.assertLessEqual({("trains/STATE.md", log(STATE, "- Ann.")), ("trains/STATE.md", log(STATE, "- Bob."))}, self.ann.trash())

    def test_a_copy_that_replaces_a_newer_text(self):
        self.ann.write(PLAN, "One.\n")
        self.ann.sync()
        self.ann.write(PLAN, "Two.\n")
        self.ann.sync()
        self.ann.write(PLAN, "Three, which was never sent.\n")
        self.ann.control("putBack", self.ann.copies()[0]["id"])
        self.assertEqual((self.ann.read(PLAN), self.texts(self.ann)[0]), ("One.\n", "Three, which was never sent.\n"))

    def test_while_the_sync_runs_it_puts_the_copy_back(self):
        self.ann.write(PLAN, "One.\n")
        self.ann.write("trains/goal.md", "Goal.\n")
        self.ann.sync()
        (self.ann.plans / PLAN).unlink()
        self.ann.sync()
        (copy,), other = self.ann.copies(), self.new_driver()
        self.ann.start()
        self.until(lambda: self.ann.status()["state"] == "synced")
        twin = Computer(other, self.dir / "ann", self.address)
        twin.control("pause")
        self.assertEqual(twin.control("putBack", copy["id"]), "soon")
        self.until(lambda: (self.ann.plans / PLAN).exists())
        twin.control("resume")
        self.until(lambda: self.in_bucket(PLAN)["body"] == "One.\n")
        # A place where it cannot go is told, and the sync goes on.
        shutil.rmtree(self.ann.plans / "trains")
        (self.ann.plans / "trains").write_text("A file.\n")
        twin.control("putBack", copy["id"])
        self.until(lambda: self.ann.copies()[-1]["fault"])
        self.ann.write("buses/plan.md", "Bus.\n")
        self.until(lambda: self.in_bucket("buses/plan.md"))

    def test_when_the_file_is_gone_here_and_in_the_bucket(self):
        self.ann.write(PLAN, "One.\n")
        self.ann.write("trains/goal.md", "Goal.\n")
        self.ann.sync()
        (self.ann.plans / PLAN).unlink()
        self.driver.ask("empty", address=self.address)
        self.ann.sync()
        self.assertIn((PLAN, "One.\n"), self.ann.trash())
        self.assertIsNotNone(self.in_bucket("trains/goal.md"))

    def test_it_keeps_thirty_days(self):
        for text in ("One.\n", "Two.\n"):
            self.ann.write(PLAN, text)
            self.ann.sync()
        for day in range(1, 30):
            self.ann.sync(later=day * DAY)
        self.assertEqual(self.texts(self.ann), ["One.\n"])
        self.ann.write(PLAN, "Three.\n")
        self.ann.sync(later=20 * DAY)
        for day in range(21, 32):
            self.ann.sync(later=day * DAY)
        self.assertEqual(self.texts(self.ann), ["Two.\n"])

    def test_a_clock_that_is_wrong_once_empties_nothing(self):
        for text in ("One.\n", "Two.\n", "Three.\n"):
            self.ann.write(PLAN, text)
            self.ann.sync()
        for later in (40 * DAY, 0, 400 * DAY, 0):
            self.ann.sync(later=later)
            self.assertEqual(self.texts(self.ann), ["Two.\n", "One.\n"])

    def test_a_clock_that_was_wrong_from_the_start(self):
        """The trash is from before the sync knew any limit."""
        self.ann.write(PLAN, "One.\n")
        self.ann.sync()
        self.ann.write(PLAN, "Two.\n")
        self.ann.sync()
        self.change("DELETE FROM facts WHERE name = 'trash'")
        for _ in range(3):
            self.ann.sync(later=40 * DAY)
        self.assertEqual(self.texts(self.ann), ["One.\n"])

    def change(self, sql):
        with closing(sqlite3.connect(self.ann.state / "sync.db")) as db, db:
            db.execute(sql)

    def faults(self):
        return [c["fault"] for c in self.ann.control("listTrash")]

    def test_a_damaged_copy_stops_nothing(self):
        """The older copy cannot be unpacked, or it unpacks to another text."""
        for damage in ("zeroblob(9)", "x'73cccb2fc9482d522849ad28d1e30200'"):
            with self.subTest(damage=damage):
                name = f"{len(damage)}/plan.md"
                self.ann.write(name, STATE)
                self.ann.sync()
                self.ann.write(name, log(STATE, "- A."))
                self.ann.sync()
                self.change(f"UPDATE trash SET data = {damage} WHERE name = '{name}'")
                self.ann.write(name, log(STATE, "- A.", "- B."))
                status = self.ann.sync()
                self.assertEqual((status["state"], status["lastError"]), ("synced", None))
                newest, older = self.ann.control("listTrash", name.split("/")[0])
                self.assertEqual((newest["fault"], "damaged" in older["fault"]), (None, True))
                self.assertEqual(self.ann.control("putBack", newest["id"]), "done")
                self.assertEqual(self.ann.read(name), log(STATE, "- A."))

    def test_the_same_text_again_when_its_copy_is_damaged(self):
        self.ann.write(PLAN, "One.\n")
        self.ann.sync()
        for _ in range(2):
            self.ann.write(PLAN, "Two.\n")
            self.ann.sync()
            self.change("UPDATE trash SET data = zeroblob(9) WHERE id = 1")
            self.ann.write(PLAN, "One.\n")
            self.ann.sync()
            self.change("DELETE FROM trash WHERE hash != (SELECT hash FROM trash WHERE id = 1)")
        newest, older = self.ann.control("listTrash")
        self.assertEqual((newest["fault"], "damaged" in older["fault"]), (None, True))
        self.assertEqual(self.ann.control("putBack", newest["id"]), "done")

    def test_a_person_wants_a_damaged_copy_back(self):
        self.ann.write(PLAN, "One.\n")
        self.ann.sync()
        self.ann.write(PLAN, "Two.\n")
        self.ann.sync()
        self.change("UPDATE trash SET data = zeroblob(9), wish = ''")
        self.ann.write("trains/goal.md", "Goal.\n")
        self.assertEqual(self.ann.sync()["state"], "synced")
        self.assertIn("damaged", self.faults()[0])
        self.assertEqual((self.ann.read(PLAN), self.in_bucket("trains/goal.md")["body"]), ("Two.\n", "Goal.\n"))

    def test_the_size_of_a_busy_day(self):
        """STATE.md has 100 KB and changes 300 times: a row, and a new line at the top of the log."""
        dice = random.Random(5)
        words = lambda n: " ".join(dice.choice(WORDS) + str(dice.randrange(999)) for _ in range(n))
        rows = [f"| {n:02} | {words(12)} | building | |" for n in range(100)]
        lines = [f"- 2027-01-01 10:{n % 60:02}: {words(14)}." for n in range(620)]
        texts = []
        for n in range(300):
            rows[dice.randrange(100)] = f"| {n:02} | {words(12)} | done | |"
            lines = [f"- 2027-01-02 11:{n % 60:02}: {words(14)}.", *lines[:-1]]
            texts.append("\n".join(["# Trains", "", *rows, "", "## Log", "", *lines, ""]))
        size = self.driver.ask("keep", place=self.ann.place, name="trains/STATE.md", texts=texts)
        self.assertEqual(self.texts(self.ann), texts[::-1])
        print(f"\n300 changes of a STATE.md of {len(texts[0]) // 1000} KB take {size // 1000} KB in the trash")
        self.assertLess(size, 2_000_000)


class DeletionTest(SyncCase):
    def remove(self, *numbers):
        for n in numbers:
            (self.ann.plans / f"trains/research/{n}.md").unlink()

    def test_deletions_in_batches_count_together_for_a_day(self):
        self.begin(trains__STATE=STATE, **{f"trains__research__{n}": f"{n}\n" for n in range(60)})
        self.remove(*range(20))
        self.assertEqual(self.ann.sync()["held"], [])
        self.remove(*range(20, 40))
        held = self.ann.sync()["held"]
        self.assertEqual((len(held), "40 documents" in held[0]["why"]), (20, True))
        self.bob.sync()
        self.assertEqual(len(self.bob.docs()), 41)
        # A person looked, so the count starts again.
        self.assertEqual(self.ann.control("confirmDeletions", held), 20)
        self.assertEqual(self.ann.sync()["held"], [])
        self.remove(*range(40, 50))
        self.assertEqual(self.ann.sync()["held"], [])

    def test_the_count_ends_after_a_day(self):
        self.begin(trains__STATE=STATE, **{f"trains__research__{n}": f"{n}\n" for n in range(40)})
        self.remove(*range(20))
        self.ann.sync()
        self.remove(*range(20, 40))
        self.assertEqual(self.ann.sync(later=DAY + 60_000)["held"], [])

    def test_a_person_confirms_only_what_they_saw(self):
        self.begin(trains__STATE=STATE, trains__plan="Plan.\n", buses__plan="Bus.\n")
        (self.ann.plans / PLAN).unlink()
        (self.ann.plans / "trains/STATE.md").unlink()
        seen = self.ann.sync()["held"]
        self.assertEqual(len(seen), 2)
        # Bob changes one of them, and it is deleted here again. So it is another text.
        self.bob.write(PLAN, "Newer.\n")
        self.bob.sync()
        self.ann.sync()
        (self.ann.plans / PLAN).unlink()
        self.ann.sync()
        self.assertEqual(self.ann.control("confirmDeletions", seen), 1)
        self.ann.sync()
        self.bob.sync()
        self.assertEqual(set(self.bob.docs()), {PLAN, "buses/plan.md"})

    def test_a_computer_without_its_state_folder_brings_no_deleted_plan_back(self):
        self.begin()
        (self.bob.plans / PLAN).unlink()
        (self.bob.plans / "trains/tickets/01_map.md").unlink()
        self.bob.sync()
        shutil.rmtree(self.ann.state)
        self.ann.write("trains/tickets/01_map.md", "Changed by ann.\n")
        self.both()
        self.assertEqual(set(self.ann.docs()), {"trains/STATE.md", "trains/tickets/01_map.md"})
        self.assertIn((PLAN, "# Plan\n\nDraw it.\n"), self.ann.trash())
        self.assertEqual(self.bob.read("trains/tickets/01_map.md"), "Changed by ann.\n")

    def test_the_same_text_with_another_etag(self):
        self.begin()
        self.driver.ask("rewrite", address=self.address, key=f"plans/{PLAN}", text="# Plan\n\nDraw it.\n")
        (self.ann.plans / PLAN).unlink()
        self.driver.ask("requests")
        self.both()
        self.assertNotIn(PLAN, self.bob.docs())
        self.assertLess(len(self.driver.ask("requests")), 40)

    def rename(self, old, new):
        """In two steps, because a Linux disk that ignores capitals takes the two names for one file and does nothing."""
        old.rename(old.with_name("between"))
        old.with_name("between").rename(new)

    def test_a_name_that_changes_only_its_capitals(self):
        self.begin()
        self.rename(self.ann.plans / PLAN, self.ann.plans / "trains/Plan.md")
        for who in (self.ann, self.bob, self.ann):
            self.assertEqual(who.sync()["held"], [])
        carl = Computer(self.driver, self.dir / "carl", self.address)
        self.assertEqual(carl.sync()["held"], [])
        for who in (self.ann, self.bob, carl):
            self.assertEqual({n for n in who.docs() if "lan" in n}, {"trains/Plan.md"})
        # And back, so the mark has the name that comes first in the list.
        self.rename(self.ann.plans / "trains/Plan.md", self.ann.plans / PLAN)
        dora = Computer(self.driver, self.dir / "dora", self.address)
        for who in (self.ann, self.bob, dora):
            self.assertEqual(who.sync()["held"], [])
            self.assertEqual({n for n in who.docs() if "lan" in n}, {PLAN})

    def test_a_deletion_elsewhere_does_not_take_a_file_that_got_other_capitals(self):
        self.begin()
        self.rename(self.ann.plans / PLAN, self.ann.plans / "trains/Plan.md")
        (self.bob.plans / PLAN).unlink()
        for who in (self.bob, self.ann, self.bob):
            self.assertEqual(who.sync()["held"], [])
        for who in (self.ann, self.bob):
            self.assertEqual({n: t for n, t in who.docs().items() if "lan" in n}, {"trains/Plan.md": "# Plan\n\nDraw it.\n"})

    def test_a_change_elsewhere_stays_when_the_file_got_other_capitals(self):
        self.begin()
        self.rename(self.ann.plans / PLAN, self.ann.plans / "trains/Plan.md")
        self.bob.write(PLAN, "By bob.\n")
        self.bob.sync()
        for who in (self.ann, self.bob, self.ann):
            self.assertEqual([h["reason"] for h in who.sync()["held"]], ["name"])
        self.assertEqual((self.ann.docs()["trains/Plan.md"], self.bob.docs()[PLAN]), ("# Plan\n\nDraw it.\n", "By bob.\n"))
        self.assertEqual(self.in_bucket(PLAN)["body"], "By bob.\n")
        self.assertEqual(self.in_bucket("trains/Plan.md")["body"], "# Plan\n\nDraw it.\n")
        # The person gives the one file a name of its own, and then both texts are on both computers.
        (self.ann.plans / "trains/Plan.md").rename(self.ann.plans / "trains/plan-of-ann.md")
        for who in (self.ann, self.bob, self.ann, self.bob):
            who.sync()
        self.both()
        self.assertEqual({n: t for n, t in self.ann.docs().items() if "plan" in n}, {PLAN: "By bob.\n", "trains/plan-of-ann.md": "# Plan\n\nDraw it.\n"})

    def test_a_renamed_plan_folder_while_another_computer_adds_a_ticket(self):
        """Its disk or the rule for names can hold only one of the two folders, so the old one must stay whole."""
        self.begin()
        before = self.bob.docs()
        self.rename(self.ann.plans / "trains", self.ann.plans / "Trains")
        self.ann.control("confirmDeletions", self.ann.sync()["held"])
        self.ann.sync()
        self.bob.write("trains/tickets/02_new.md", "By bob.\n")
        for _ in range(3):
            status = self.bob.sync()
            self.assertEqual(self.bob.docs(), {**before, "trains/tickets/02_new.md": "By bob.\n"})
            held = {f"{h['plan']}/{h['path']}": h for h in status["held"]}
            self.assertEqual((status["state"], set(held), {h["reason"] for h in held.values()}), ("synced", {n for old in before for n in (old, old.replace("trains", "Trains"))}, {"name"}))
            self.assertIn('"Trains/plan.md"', held[PLAN]["why"])

    def test_a_renamed_plan_folder_comes_when_nothing_is_in_its_way_any_more(self):
        self.begin()
        before = self.bob.docs()
        self.rename(self.ann.plans / "trains", self.ann.plans / "Trains")
        self.ann.control("confirmDeletions", self.ann.sync()["held"])
        self.ann.sync()
        new = self.bob.plans / "trains/tickets/02_new.md"
        new.write_text("By bob.\n")
        self.bob.sync()
        self.bob.write("buses/plan.md", "By bob.\n")
        new.unlink()
        # It was the last document that the bucket has of the old folder.
        self.assertEqual({(h["path"], h["reason"]) for h in self.bob.sync()["held"]}, {("tickets/02_new.md", "deletion")})
        self.assertEqual(self.bob.docs(), {"buses/plan.md": "By bob.\n", **{n.replace("trains", "Trains"): t for n, t in before.items()}})

    def test_a_renamed_plan_folder_gets_its_new_name_by_hand(self):
        self.begin()
        before = self.bob.docs()
        self.rename(self.ann.plans / "trains", self.ann.plans / "Trains")
        self.ann.control("confirmDeletions", self.ann.sync()["held"])
        self.ann.sync()
        self.bob.write("trains/tickets/02_new.md", "By bob.\n")
        self.bob.sync()
        self.rename(self.bob.plans / "trains", self.bob.plans / "Trains")
        held = self.bob.sync()["held"]
        self.assertEqual({(h["plan"], h["reason"]) for h in held}, {("trains", "deletion")})
        self.bob.control("confirmDeletions", held)
        self.both(self.bob, self.ann, self.bob)
        self.assertEqual(self.ann.docs(), {**{n.replace("trains", "Trains"): t for n, t in before.items()}, "Trains/tickets/02_new.md": "By bob.\n"})

    def test_a_deletion_that_is_kept_and_then_gets_other_capitals(self):
        """The name of the plans folder has no letters, so the sync takes the disk for one that ignores capitals."""
        self.bob.plans = self.dir / "bob/1"
        self.bob.place["plans"] = str(self.bob.plans)
        self.begin(**{"2027__STATE": STATE}, **{f"2027__research__a{n}": f"{n}\n" for n in range(21)})
        for n in range(21):
            (self.ann.plans / f"2027/research/a{n}.md").unlink()
        self.ann.control("confirmDeletions", self.ann.sync()["held"])
        self.ann.sync()
        self.assertEqual(self.bob.control("keepDeletions", self.bob.sync()["held"]), 21)
        self.rename(self.bob.plans / "2027/research/a3.md", self.bob.plans / "2027/research/A3.md")
        for _ in range(2):
            self.assertEqual(self.bob.sync()["held"], [])
        self.both(self.ann, self.bob)
        self.assertEqual((self.ann.read("2027/research/A3.md"), len(self.ann.docs())), ("3\n", 22))

    def test_a_plan_folder_that_changes_only_its_capitals(self):
        for keeps in (False, True):
            with self.subTest(keeps=keeps):
                folder = self.dir / str(keeps)
                self.address = self.r2.address(f"{self.id()}-{keeps}")
                self.ann, self.bob = (Computer(self.driver, folder / who, self.address) for who in ("ann", "bob"))
                self.begin()
                texts = set(self.ann.docs().values())
                self.rename(self.ann.plans / "trains", self.ann.plans / "Trains")
                held = self.ann.sync()["held"]
                self.assertEqual({h["reason"] for h in held}, {"deletion"})
                self.ann.control("keepDeletions" if keeps else "confirmDeletions", held)
                for who in (self.ann, self.bob, self.ann, self.bob):
                    self.assertEqual(who.sync()["state"], "synced")
                for who in (self.ann, self.bob):
                    self.assertEqual(set(who.docs().values()), texts)
                    self.assertTrue(keeps or {n.split("/")[0] for n in who.docs()} == {"Trains"}, who.docs())


if __name__ == "__main__":
    unittest.main()
