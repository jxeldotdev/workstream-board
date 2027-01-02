"""The sync is killed at every step, on a system without mv --exchange and flock, such as macOS."""
import unittest

from . import test_sync_kill
from .sync_case import SyncCase


class OldSystemKillTest(test_sync_kill.AtEachStep, SyncCase):
    without = ("mv", "flock")


if __name__ == "__main__":
    unittest.main()
