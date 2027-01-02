"""The sync while it runs all the time."""
import random
import signal
import time
import unittest

from .sync_case import Computer, SyncCase
from .test_sync_rules import STATE, state


class LiveSyncTest(SyncCase):
    def test_a_change_arrives_within_ten_seconds(self):
        self.begin()
        for who in (self.ann, self.bob):
            self.driver.ask("start", place=who.place, times={})
        time.sleep(1)
        start = time.time()
        self.ann.write("trains/plan.md", "New.\n")
        self.until(lambda: self.bob.read("trains/plan.md") == "New.\n", 10)
        self.bob.write("trains/plan.md", "Newer.\n")
        self.until(lambda: self.ann.read("trains/plan.md") == "Newer.\n", 10)
        self.assertLess(time.time() - start, 20)

    def test_the_bucket_goes_away_and_comes_back(self):
        self.begin()
        self.ann.start()
        self.bob.start()
        self.until(lambda: self.ann.status()["state"] == "synced" == self.bob.status()["state"])
        self.r2.stop()
        try:
            self.until(lambda: self.ann.status()["state"] == "failing" == self.bob.status()["state"], 40)
            self.ann.write("trains/STATE.md", state(STATE, "01", "done"))
            self.bob.write("trains/STATE.md", state(STATE, "02", "done"))
            self.bob.write("trains/new.md", "New.\n")
            (self.ann.plans / "trains/plan.md").unlink()
            self.assertIn("did not answer", self.ann.status()["lastError"])
        finally:
            self.r2.start()
        self.until(lambda: self.ann.docs() == self.bob.docs() and "trains/new.md" in self.ann.docs() and "trains/plan.md" not in self.bob.docs() and self.ann.status()["state"] == "synced", 40)
        self.assertEqual(self.ann.read("trains/STATE.md"), state(state(STATE, "01", "done"), "02", "done"))
        self.assertIsNone(self.ann.status()["lastError"])

    def test_the_plans_folder_goes_away_and_comes_back(self):
        self.begin()
        self.ann.start()
        self.bob.start()
        self.until(lambda: self.ann.status()["state"] == "synced" == self.bob.status()["state"])
        self.ann.plans.rename(self.dir / "away")
        self.until(lambda: self.ann.status()["state"] == "failing")
        self.bob.write("trains/plan.md", "New.\n")
        time.sleep(0.6)
        self.assertFalse(self.ann.plans.exists())
        (self.dir / "away").rename(self.ann.plans)
        self.until(lambda: self.ann.docs().get("trains/plan.md") == "New.\n" and self.ann.status()["state"] == "synced")
        self.assertEqual(self.ann.docs(), self.bob.docs())
        self.assertEqual(self.bob.trash(), {("trains/plan.md", "# Plan\n\nDraw it.\n")})

    def test_another_bucket_under_the_same_address(self):
        """Ann's sync runs. The bucket is emptied, and Bob is first with his old text."""
        self.begin()
        self.ann.write("trains/plan.md", "Newer by ann.\n")
        self.ann.start(look=3000)
        self.until(lambda: self.in_bucket("trains/plan.md")["body"] == "Newer by ann.\n" and self.ann.status()["state"] == "synced")
        self.driver.ask("requests")
        self.until(lambda: any("changed.json" in r for r in self.driver.ask("requests")))
        other = self.new_driver()
        other.ask("empty", address=self.address)
        bob = Computer(other, self.dir / "bob", self.address)
        bob.sync()
        self.assertEqual(self.ann.read("trains/plan.md"), "Newer by ann.\n")
        self.until(lambda: self.ann.read("trains/plan.md") == "# Plan\n\nDraw it.\n")
        self.until(lambda: self.ann.status()["conflicts"])
        self.assertEqual([*self.ann.conflicts().values()], ["Newer by ann.\n"])

    def test_a_clock_that_is_set_back(self):
        self.begin()
        self.ann.start()
        self.until(lambda: self.ann.status()["state"] == "synced")
        self.driver.ask("clock", later=-3_600_000)
        other = self.new_driver()
        bob = Computer(other, self.dir / "bob", self.address)
        bob.write("trains/plan.md", "New.\n")
        bob.sync()
        self.until(lambda: self.ann.read("trains/plan.md") == "New.\n", 5)

    def test_two_engines_for_one_computer(self):
        self.begin()
        other = self.new_driver()
        self.ann.start()
        self.until(lambda: self.ann.status()["state"] == "synced")
        twin = Computer(other, self.dir / "ann", self.address)
        twin.start()
        self.until(lambda: twin.status()["state"] == "synced")
        self.assertTrue(twin.control("isRunning"))
        other.ask("requests")
        self.ann.write("trains/plan.md", "New.\n")
        self.until(lambda: self.in_bucket("trains/plan.md")["body"] == "New.\n")
        self.assertEqual(other.ask("requests"), [])
        self.driver.process.send_signal(signal.SIGKILL)
        self.driver.process.wait()
        self.ann.write("trains/plan.md", "Newer.\n")
        self.until(lambda: other.ask("bucket", address=self.address, call="get", args=["plans/trains/plan.md"])["body"] == "Newer.\n")

    def test_a_pause_from_another_process(self):
        self.begin()
        self.ann.start()
        self.until(lambda: self.ann.status()["state"] == "synced")
        other = self.new_driver()
        twin = Computer(other, self.dir / "ann", self.address)
        twin.control("pause")
        self.assertEqual(twin.control("status")["state"], "paused")
        self.until(lambda: self.ann.status()["state"] == "paused")
        self.driver.ask("requests")
        self.ann.write("trains/plan.md", "New.\n")
        time.sleep(0.5)
        self.assertEqual(self.driver.ask("requests"), [])
        twin.control("resume")
        self.until(lambda: self.in_bucket("trains/plan.md")["body"] == "New.\n")

    def test_an_hour_without_changes(self):
        """A hundred times as fast: 50 milliseconds between two looks, and 6 seconds between two lists, for 36 seconds."""
        self.begin()
        self.ann.start(look=50, list=6000)
        self.until(lambda: self.ann.status()["state"] == "synced")
        self.driver.ask("requests")
        self.driver.ask("told")
        time.sleep(36)
        asked = self.driver.ask("requests")
        self.assertLessEqual(len(asked), 750)
        self.assertGreater(len(asked), 300)
        self.assertFalse([r for r in asked if not r.startswith("GET")])
        self.assertEqual(self.driver.ask("told"), [])
        print(f"\n{len(asked)} requests in an hour without changes, {sum(r.endswith('/trains/') for r in asked)} of them lists")

    def test_many_changes_on_both_computers_lose_no_line(self):
        dice = random.Random(3)
        self.begin()
        self.ann.start()
        self.bob.start()
        said = []
        for turn in range(60):
            for who, name in ((self.ann, "ann"), (self.bob, "bob")):
                line = f"- 2027-01-02 {10 + turn // 60}:{turn % 60:02}: {name} {turn}.\n"
                with open(who.plans / "trains/STATE.md", "a") as file:
                    file.write(line)
                said.append(line)
            time.sleep(dice.random() * 0.15)
        self.until(lambda: self.ann.docs() == self.bob.docs() and self.ann.status()["state"] == self.bob.status()["state"] == "synced", 40)
        for who in (self.ann, self.bob):
            self.driver.ask("stop", place=who.place)
            who.sync(later=61_000)
        self.both(self.bob, self.ann)
        text = self.ann.read("trains/STATE.md")
        kept = "".join([text, *self.ann.conflicts().values(), *self.bob.conflicts().values()])
        self.assertEqual([line for line in said if line not in kept or text.count(line) > 1], [])
        self.assertGreater(sum(line in text for line in said), 100)


if __name__ == "__main__":
    unittest.main()
