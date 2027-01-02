"""The sync is killed at every step."""
from concurrent.futures import ThreadPoolExecutor
import shutil
import unittest

from .sync_case import Computer, SyncCase, can_exchange
from .test_sync_rules import STATE, log, state


class AtEachStep:
    """Ann's computer is killed at every step of a sync that has every kind of change in it."""
    WORKERS = 4
    has_no_gap = False  # whether each file is there after each step

    def world(self, n):
        folder = self.dir / str(n)
        driver = self.new_driver()
        address = self.r2.address(f"{self.id()}-{n}")
        ann, bob = (Computer(driver, folder / who, address) for who in ("ann", "bob"))
        for name, text in {"STATE": STATE, "plan": "Plan.\n", "goal": "Goal.\n", "gone": "Gone.\n", "tickets/01": "One.\n", "tickets/02": "Two.\n"}.items():
            ann.write(f"trains/{name}.md", text)
        ann.sync(), bob.sync()
        bob.write("trains/STATE.md", log(state(STATE, "02", "done"), "- Bob did b.", "- Tests pass."))
        bob.write("trains/plan.md", "Plan by bob.\n")
        bob.write("trains/tickets/01.md", "One by bob.\n")
        bob.write("trains/new-bob.md", "New by bob.\n")
        (bob.plans / "trains/gone.md").unlink()
        bob.sync()
        ann.write("trains/STATE.md", log(state(STATE, "01", "done"), "- Ann did a.", "- Tests pass."))
        ann.write("trains/tickets/01.md", "One by ann.\n")
        ann.write("trains/tickets/02.md", "Two by ann.\n")
        ann.write("trains/new-ann.md", "New by ann.\n")
        (ann.plans / "trains/goal.md").unlink()
        shutil.copytree(folder, self.dir / f"{n}-before")
        return folder, address, driver

    EXPECTED = {
        "trains/STATE.md": log(state(state(STATE, "01", "done"), "02", "done"), "- Bob did b.", "- Tests pass.", "- Ann did a.", "- Tests pass."),
        "trains/plan.md": "Plan by bob.\n", "trains/tickets/01.md": "One by bob.\n", "trains/tickets/02.md": "Two by ann.\n",
        "trains/new-bob.md": "New by bob.\n", "trains/new-ann.md": "New by ann.\n",
    }

    # Each text that Ann's sync replaced or removed, here or in the bucket.
    REPLACED = {
        ("trains/STATE.md", log(state(STATE, "01", "done"), "- Ann did a.", "- Tests pass.")), ("trains/STATE.md", log(state(STATE, "02", "done"), "- Bob did b.", "- Tests pass.")),
        ("trains/plan.md", "Plan.\n"), ("trains/tickets/01.md", "One by ann.\n"), ("trains/tickets/02.md", "Two.\n"), ("trains/gone.md", "Gone.\n"), ("trains/goal.md", "Goal.\n"),
    }

    def kill_at(self, step, folder, address, driver, n):
        shutil.rmtree(folder)
        shutil.copytree(self.dir / f"{n}-before", folder)
        copy = f"{self.id()}-{n}-{step}"
        driver.ask("copy", **{"from": address, "to": self.r2.address(copy)})
        ann, bob = (Computer(driver, folder / who, self.r2.address(copy)) for who in ("ann", "bob"))
        was_killed = self.is_killed_at(step, ann.place)
        if self.has_no_gap:
            self.assertEqual([name for name in ("STATE", "plan", "tickets/01") if not (ann.plans / f"trains/{name}.md").exists()], [], f"step {step}")
        ann.sync(), bob.sync(), ann.sync()
        # The old files in the own folder of the sync go later, and hold no lost text.
        status = ann.sync(later=61_000)
        self.assertEqual((ann.docs(), bob.docs()), (self.EXPECTED, self.EXPECTED), f"step {step}")
        self.assertEqual((sorted(ann.conflicts().values()), bob.conflicts(), status["held"], status["state"]), (["One by ann.\n"], {}, [], "synced"), f"step {step}")
        self.assertLessEqual(self.REPLACED, ann.trash(), f"step {step}")
        self.assertIn(("trains/goal.md", "Goal.\n"), bob.trash(), f"step {step}")
        self.assertEqual([p.name for p in ann.plans.iterdir()], ["trains"])
        return was_killed

    def steps(self, first):
        def work(n):
            world, step = self.world(n), first + 2 * n
            while self.kill_at(step, *world, n):
                step += 2 * self.WORKERS
            return step
        with ThreadPoolExecutor(self.WORKERS) as pool:
            last = [*pool.map(work, range(self.WORKERS))]
        self.assertGreater(min(last), 60)

    def test_a_kill_at_every_odd_step(self):
        self.steps(1)

    def test_a_kill_at_every_even_step(self):
        self.steps(2)


class KillTest(AtEachStep, SyncCase):
    has_no_gap = can_exchange()


if __name__ == "__main__":
    unittest.main()
