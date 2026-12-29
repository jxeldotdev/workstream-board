import http.client
import os
import shutil
import signal
import subprocess
import threading
import unittest

from .case import NODE
from .command_case import CommandCase
from .machines_case import eventually


class PageSpec(CommandCase):
    """The page is built by the first start, and again when its sources change."""

    def test_the_first_start_builds_and_says_what_it_does(self):
        first = self.run_script("--no-open")
        self.assertEqual(first.returncode, 0, first.stderr)
        for text in ("Getting the packages of the server", "can take a minute", "1 of 2: getting the packages", "2 of 2: building", "Built the page in"):
            self.assertIn(text, first.stderr)
        self.assertEqual(self.copy.npm_calls(), ["server ci", "ci", "run"])
        again = self.run_script("--no-open")
        self.assertEqual((again.stdout, again.stderr), (first.stdout, ""))
        self.assertEqual(self.copy.npm_calls(), [])

    def test_changed_sources_build_again_and_a_changed_lock_file_gets_the_packages(self):
        address, _ = self.start()
        self.copy.npm_calls()
        self.copy.page.write_text("<title>Newer</title>")
        self.start()
        self.assertEqual(self.copy.npm_calls(), ["run"])
        self.assertIn(b"Newer", self.ask(address))
        (self.copy.page.parent / "added.ts").write_text("")
        self.start()
        self.assertEqual(self.copy.npm_calls(), ["run"])
        self.copy.lock_file.write_text('{"changed": true}')
        self.start()
        self.assertEqual(self.copy.npm_calls(), ["ci", "run"])
        self.copy.age_locks()
        # The page holds a file of the server.
        with (self.copy.app / "server/diff.ts").open("a") as f:
            f.write("// More.\n")
        self.start()
        self.assertEqual(self.copy.npm_calls(), ["run"])
        # A test or a file that npm writes is no part of the page.
        (self.copy.page.parent / "test").mkdir()
        (self.copy.page.parent / "test/a.test.ts").write_text("")
        self.start()
        self.assertEqual(self.copy.npm_calls(), [])

    def test_a_failed_build_keeps_the_page_that_works(self):
        address, _ = self.start()
        (self.copy.notes / "broken").touch()
        self.copy.page.write_text("<title>Newer</title>")
        result = self.run_script("--no-open")
        self.assertEqual((result.returncode, result.stdout), (0, f"Workstream board: {address}\n"))
        self.assertIn("broken on purpose", result.stderr)
        self.assertIn("goes on with the page that it had before", result.stderr)
        self.assertIn(b"Stand-in", self.ask(address))
        self.assertEqual(self.run_script("build").returncode, 1)
        (self.copy.notes / "broken").unlink()
        self.start()
        self.assertIn(b"Newer", self.ask(address))

    def test_no_network_is_named_and_the_next_start_works(self):
        (self.copy.notes / "offline").touch()
        result = self.run_script("--no-open")
        self.assertEqual((result.returncode, result.stdout), (1, ""))
        self.assertIn("The package registry of npm, http://127.0.0.1:1/, cannot be reached. Check the network", result.stderr)
        self.assertFalse(self.record.exists())
        (self.copy.notes / "offline").unlink()
        self.start()

    def test_the_server_gets_new_packages_and_goes_on_with_the_old_ones(self):
        self.start()
        self.copy.npm_calls()
        lock = self.copy.app / "package-lock.json"
        lock.write_text(lock.read_text() + "\n")
        (self.copy.notes / "offline").touch()
        result = self.run_script("--no-open")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("goes on with the packages that it had before", result.stderr)
        (self.copy.notes / "offline").unlink()
        self.assertEqual(self.run_script("packages").returncode, 0)
        self.assertEqual(self.copy.npm_calls(), ["server ci"])

    def test_no_npm_is_named(self):
        path = self.tools(NODE, "find", "sort", "xargs", "cksum", "cat")
        result = self.run_script("--no-open", path=path)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("npm is not on PATH", result.stderr)
        self.start()
        self.copy.page.write_text("<title>Newer</title>")
        result = self.run_script("--no-open", path=path)
        self.assertEqual(result.returncode, 0, result.stderr)

    def at_once(self, count=4):
        found = []
        threads = [threading.Thread(target=lambda: found.append(self.run_script("--no-open"))) for _ in range(count)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual([r.stdout for r in found], [f"Workstream board: http://127.0.0.1:{self.port}\n"] * count, [r.stderr for r in found])
        return found

    def test_starts_at_once_build_one_time(self):
        found = self.at_once()
        self.assertEqual(self.copy.npm_calls(), ["server ci", "ci", "run"])
        self.assertEqual(sum("Built the page" in r.stderr for r in found), 1)
        self.assertFalse(os.path.lexists(self.copy.app / "dist.lock"))

    def test_a_waiting_start_never_breaks_in_on_a_slow_one(self):
        # A short stand-in for `sleep` lets the waiting start try hundreds of times in these seconds.
        self.copy.tool("sleep", f"#!/bin/sh\nexec {shutil.which('sleep')} 0.005\n")
        (self.copy.notes / "slow").write_text("3")
        found = self.at_once(2)
        self.assertEqual(self.copy.npm_calls(), ["server ci", "ci", "run"])
        self.assertTrue(any("Another workstream-board command is working" in r.stderr for r in found))

    def test_locks_that_a_crash_left_are_removed(self):
        gone = subprocess.Popen(["true"])
        gone.wait()
        other = subprocess.Popen(["sleep", "60"])
        self.addCleanup(other.wait)
        self.addCleanup(other.kill)
        self.record.parent.mkdir(parents=True)
        # One process is gone, and another program got the number of the other.
        (self.copy.app / "dist.lock").symlink_to(str(gone.pid))
        (self.record.parent / "lock").symlink_to(str(other.pid))
        self.at_once()
        self.assertEqual(self.copy.npm_calls(), ["server ci", "ci", "run"])

    def test_starts_that_clean_up_one_old_lock_all_work(self):
        # The mkdir of some systems also succeeds when another process made the folder a moment ago.
        self.copy.tool("mkdir", f"#!/bin/sh\nsleep 0.05\nexec {shutil.which('mkdir')} -p \"$@\"\n")
        gone = subprocess.Popen(["true"])
        gone.wait()
        self.record.parent.mkdir(parents=True)
        for lock in (self.copy.app / "dist.lock", self.record.parent / "lock"):
            lock.symlink_to(str(gone.pid))
        self.at_once()

    def test_a_build_that_is_stopped_leaves_no_lock(self):
        # A shell that runs the tests in the background makes them ignore SIGINT, and the command inherits that.
        self.addCleanup(signal.signal, signal.SIGINT, signal.signal(signal.SIGINT, signal.default_int_handler))
        start = subprocess.Popen([str(self.copy.command), "build"], env=self.environment(), start_new_session=True, stderr=subprocess.DEVNULL)
        self.assertTrue(eventually(lambda: os.path.lexists(self.copy.app / "dist.lock")))
        os.killpg(start.pid, signal.SIGINT)
        self.assertNotEqual(start.wait(timeout=10), 0)
        self.assertFalse(os.path.lexists(self.copy.app / "dist.lock"))
        self.start()

    def test_a_server_without_a_page_says_how_to_build_it(self):
        self.assertEqual(self.run_script("packages").returncode, 0)
        server = subprocess.Popen(["node", str(self.copy.app / "server/main.ts"), "--port", "0"], env=self.environment(), stdout=subprocess.PIPE, text=True)
        for clean in (server.stdout.close, server.wait, server.kill):
            self.addCleanup(clean)
        connection = http.client.HTTPConnection("127.0.0.1", int(server.stdout.readline().rsplit(":", 1)[1]), timeout=5)
        self.addCleanup(connection.close)
        connection.request("GET", "/")
        answer = connection.getresponse()
        self.assertEqual(answer.status, 503)
        self.assertIn(b"workstream-board build", answer.read())

    def foreground(self, *args):
        """A command that stays in the terminal. Gives its process and its address."""
        process = subprocess.Popen([str(self.copy.command), *args], env=self.environment(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        self.addCleanup(process.stdout.close)
        self.addCleanup(process.wait)
        self.addCleanup(process.terminate)
        address = next(line.split()[-1] for line in process.stdout if line.startswith("Workstream board: "))
        self.assertIn(b"Stand-in", self.ask(address))
        return process, address

    def test_run_builds_and_then_becomes_the_server(self):
        process, _ = self.foreground("run", "--port", "0")
        self.assertIn("server/main.ts", subprocess.run(["ps", "-ww", "-p", str(process.pid), "-o", "command="], capture_output=True, text=True).stdout)

    def test_the_demo_shows_its_own_world_until_it_is_stopped(self):
        process, address = self.foreground("demo", "--live")
        self.assertIn(b"checkout-rewrite", self.ask(f"{address}/api/snapshot"))
        process.terminate()
        self.assertEqual(process.wait(timeout=10), 0)
        with self.assertRaises(OSError):
            self.ask(address)

    def test_help_and_wrong_options(self):
        self.assertIn("Usage: workstream-board", self.run_script("--help").stdout)
        wrong = self.run_script("--colour")
        self.assertEqual((wrong.returncode, wrong.stdout), (2, ""))
        self.assertIn("Usage: workstream-board", wrong.stderr)


if __name__ == "__main__":
    unittest.main()
