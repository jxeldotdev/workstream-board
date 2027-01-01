"""Shared by the tests of the sync: two computers with their own folders, and Cloudflare's own local R2."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest

from .case import NODE, remove
from .r2 import LocalR2, needs_r2
from .test_sync_rules import STATE

DRIVER = Path(__file__).with_name("sync_driver.ts")
KEYS = {**os.environ, **LocalR2.KEY}


def can_exchange():
    """Whether this system can swap two files in one step, and has the lock of state.py."""
    told = subprocess.run(["mv", "--help"], capture_output=True, text=True).stdout
    return "--exchange" in told and shutil.which("flock") is not None


needs_exchange = unittest.skipUnless(can_exchange(), "this system has no mv --exchange or no flock")


def ignores_capitals():
    """Whether the folder for temporary files finds a file also under a name with other capitals, as on a Mac.
    On Linux: unshare -Urm sh -c 'mount -t tmpfs -o casefold tmpfs /mnt && mkdir /mnt/a && chattr +F /mnt/a && TMPDIR=/mnt/a python3 -m unittest tests.test_sync_trash'"""
    with tempfile.TemporaryDirectory(prefix="capitals-") as folder:
        (Path(folder) / "a").touch()
        return (Path(folder) / "A").exists()


needs_no_capitals = unittest.skipUnless(ignores_capitals(), "this disk knows capitals")


class Driver:
    """One process, which can do the sync of several computers. `tools` is a folder with programs that it finds first."""

    def __init__(self, tools=None, stderr=None):
        self.process = subprocess.Popen([NODE, DRIVER], env={**KEYS, "PATH": f"{tools or ''}:{os.environ['PATH']}".lstrip(":")}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=stderr, text=True)

    def send(self, do, **request):
        self.process.stdin.write(json.dumps({"do": do, **request}) + "\n")
        self.process.stdin.flush()

    def ask(self, do, **request):
        self.send(do, **request)
        return self.answer()

    def answer(self):
        line = self.process.stdout.readline()
        if not line:
            raise EOFError("the driver ended")
        answer = json.loads(line)
        if "error" in answer:
            raise AssertionError(answer["error"])
        return answer["value"]

    def close(self):
        self.process.kill()
        self.process.communicate()


class Computer:
    def __init__(self, driver, folder, address):
        self.driver, self.plans, self.state = driver, folder / "plans", folder / "state"
        self.place = {"plans": str(self.plans), "state": str(self.state), "address": address}

    def write(self, name, text):
        path = self.plans / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text if isinstance(text, bytes) else text.encode())

    def read(self, name):
        return (self.plans / name).read_text()

    def docs(self):
        """Every file but the conflicts and the own folder of the sync."""
        return {str(p.relative_to(self.plans)): p.read_bytes().decode("latin1") for p in self.plans.rglob("*")
                if p.is_file() and ".workstream-sync" not in p.parts and "conflicts" not in p.parts}

    def conflicts(self):
        return {str(p.relative_to(self.plans)): p.read_text() for p in self.plans.glob("*/conflicts/**/*.md")}

    def copies(self):
        """What is in the trash, the newest first, each with its text."""
        return self.driver.ask("copies", place=self.place)

    def trash(self):
        return {(c["name"], c["text"]) for c in self.copies()}

    def sync(self, **more):
        return self.driver.ask("once", place=self.place, **more)

    def control(self, call, *args):
        return self.driver.ask("control", place=self.place, call=call, args=args)

    def start(self, **times):
        self.driver.ask("start", place=self.place, times={"look": 100, "settle": 10, "gone": 200, "longest": 400, **times})

    def status(self):
        return self.driver.ask("status", place=self.place)


@needs_r2
class SyncCase(unittest.TestCase):
    maxDiff = None
    without = ()  # the programs that do not work, such as mv and flock on macOS

    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(remove, folder)
        cls.r2 = LocalR2(folder.name)
        cls.r2.start()
        cls.addClassCleanup(cls.r2.stop)

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(remove, folder)
        self.dir = Path(folder.name).resolve()
        self.driver = self.new_driver()
        self.address = self.r2.address(self.id())
        self.ann, self.bob = (Computer(self.driver, self.dir / who, self.address) for who in ("ann", "bob"))

    def new_driver(self):
        tools = None
        if self.without:
            tools = self.dir / "tools"
            tools.mkdir(exist_ok=True)
            for name in self.without if not any(tools.iterdir()) else ():
                (tools / name).write_text("#!/bin/sh\nexit 64\n")
                (tools / name).chmod(0o755)
        driver = Driver(tools)
        self.addCleanup(driver.close)
        return driver

    def bucket(self, call, *args):
        return self.driver.ask("bucket", address=self.address, call=call, args=args)

    def in_bucket(self, name):
        return self.bucket("get", f"plans/{name}")

    def both(self, *order):
        """Syncs the computers one after the other, and then both hold the same."""
        for who in order or (self.ann, self.bob, self.ann):
            got = who.sync()
            self.assertEqual((got["state"], got["lastError"]), ("synced", None))
        self.assertEqual(self.ann.docs(), self.bob.docs())

    def begin(self, **docs):
        """Both computers have these documents. In the names, __ stands for /."""
        for name, text in (docs or {"trains__STATE": STATE, "trains__plan": "# Plan\n\nDraw it.\n", "trains__tickets__01_map": "Map.\n"}).items():
            self.ann.write(f"{name.replace('__', '/')}.md", text)
        self.both()

    def is_killed_at(self, step, place):
        """Syncs in a process that is killed at this step. False when it ended before."""
        victim = self.new_driver()
        try:
            victim.ask("killAt", step=step)
            victim.send("once", place=place)
            victim.answer()
            return False
        except EOFError:
            return True
        finally:
            victim.close()

    def until(self, check, seconds=20):
        end = time.time() + seconds
        while not (got := check()):
            self.assertLess(time.time(), end, "it took too long")
            time.sleep(0.02)
        return got
