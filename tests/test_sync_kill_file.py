"""The sync is killed at every step while it replaces one file, and an agent goes on with that file."""
import shutil
import unittest

from .sync_case import Computer, SyncCase, needs_exchange

OLD = "# Plan\n\nDraw it.\n"
LINE = "- One line.\n"


class EachStep:
    has_gap = True  # whether a file is away for a moment while it is replaced

    def test_a_kill_while_a_file_is_replaced(self):
        """Where the file is away after the kill, an agent makes a new one with only its line."""
        gaps = 0
        for step in range(1, 300):
            self.address, folder = self.r2.address(f"{self.id()}-{step}"), self.dir / str(step)
            self.ann, self.bob = (Computer(self.driver, folder / who, self.address) for who in ("ann", "bob"))
            self.begin(trains__plan=OLD)
            self.bob.write("trains/plan.md", "By bob.\n")
            self.bob.sync()
            path = self.ann.plans / "trains/plan.md"
            was_killed, is_away = self.is_killed_at(step, self.ann.place), not path.exists()
            with self.subTest(step=step, is_away=is_away):
                if is_away:
                    gaps += 1
                    shutil.copytree(folder, self.dir / "copy")
                    self.ann.control("pause")
                    self.assertEqual(self.ann.sync()["state"], "paused")
                    self.assertEqual(path.read_text(), OLD)
                    shutil.rmtree(folder)
                    (self.dir / "copy").rename(folder)
                    path.write_text(LINE)
                self.ann.sync()
                self.ann.sync(later=61_000)
                self.assertEqual((path.read_text(), [*self.ann.conflicts().values()]), ("By bob.\n", [LINE] if is_away else []))
                self.assertIn(("trains/plan.md", OLD), self.ann.trash())
            if not was_killed:
                break
        self.assertGreater(step, 15)
        self.assertEqual(gaps > 0, self.has_gap)


class MacTest(EachStep, SyncCase):
    """Without flock and without mv --exchange."""
    without = ("mv", "flock")


@needs_exchange
class NewLinuxTest(EachStep, SyncCase):
    """With flock and mv --exchange."""
    has_gap = False


if __name__ == "__main__":
    unittest.main()
