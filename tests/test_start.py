import http.server
import json
import os
import socket
import subprocess
import threading
import time
import unittest

from .case import MAIN
from .command_case import CommandCase, alive, free_port
from .machines_case import eventually


class StartSpec(CommandCase):
    """Starting, finding, replacing and stopping the server."""

    def test_start_prints_a_working_address(self):
        address, pid = self.start()
        self.assertEqual(address, f"http://127.0.0.1:{self.port}")
        self.assertIn(b"Stand-in", self.ask(address))
        # The server leads its own session, so it does not end with the one that started it.
        self.assertEqual(os.getsid(pid), pid)
        status = self.run_script("status")
        self.assertEqual((status.returncode, status.stdout), (0, f"Running: {address} (pid {pid})\n"))

    def test_second_start_reuses_the_running_copy(self):
        self.assertEqual(self.start(), self.start())

    def test_summaries_are_off_until_you_choose_them_and_the_choice_stays(self):
        on = lambda address: json.loads(self.ask(f"{address}/api/health"))["summaries"]["on"]
        address, first = self.start()
        self.assertFalse(on(address))
        self.assertEqual(self.run_script("--no-open", "--summaries", "on").returncode, 0)
        address, second = self.start()
        self.assertTrue(on(address))
        self.assertNotEqual(first, second)
        self.assertEqual(self.run_script("--no-open", "--summaries=maybe").returncode, 2)

    def test_two_starts_at_once_give_one_server(self):
        found = []
        threads = [threading.Thread(target=lambda: found.append(self.run_script("--no-open").stdout)) for _ in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(found, [f"Workstream board: http://127.0.0.1:{self.port}\n"] * 3)

    def test_a_changed_version_replaces_the_running_copy(self):
        address, old = self.start()
        self.copy.page.write_text("<title>Newer</title>")
        again, new = self.start()
        self.assertEqual(again, address)
        self.assertNotEqual(new, old)
        self.assertFalse(alive(old))

    def test_stop_ends_the_server(self):
        _, pid = self.start()
        self.assertEqual(self.run_script("stop").stdout, f"Stopped the workstream board (pid {pid}).\n")
        self.assertFalse(alive(pid))
        self.assertFalse(self.record.exists())
        status = self.run_script("status")
        self.assertEqual((status.returncode, status.stdout), (1, "Not running.\n"))
        self.assertEqual(self.run_script("stop").stdout, "The workstream board is not running.\n")

    def test_a_stale_pid_never_stops_another_program(self):
        other = subprocess.Popen(["sleep", "60"])
        self.addCleanup(other.wait)
        self.addCleanup(other.kill)
        self.record.parent.mkdir(parents=True)
        self.record.write_text(f"{other.pid} http://127.0.0.1:{self.port}\n")
        self.assertEqual(self.run_script("stop").stdout, "The workstream board is not running.\n")
        self.assertIsNone(other.poll())
        self.record.write_text(f"{other.pid} http://127.0.0.1:{self.port}\n")
        _, pid = self.start()
        self.assertNotEqual(pid, other.pid)
        self.assertIsNone(other.poll())

    def test_an_address_of_another_copy_does_not_count(self):
        _, pid = self.start()
        command = ["node", str(self.copy.app / "server/main.ts"), "--port", "0"]
        other = subprocess.Popen(command, env={**os.environ, "HOME": str(self.home)}, stdout=subprocess.PIPE, text=True)
        self.addCleanup(other.stdout.close)
        self.addCleanup(other.wait)
        self.addCleanup(other.terminate)
        address = other.stdout.readline().split()[-1]
        self.record.write_text(f"{pid} {address}\n")
        self.assertIn("Not answering", self.run_script("status").stdout)

    def test_a_program_that_only_names_the_file_is_not_the_board(self):
        main = str(self.copy.app / "server/main.ts")
        other = subprocess.Popen(["sh", "-c", "sleep 60; :", "edit", main])
        self.addCleanup(other.wait)
        self.addCleanup(other.kill)
        self.record.parent.mkdir(parents=True)
        self.record.write_text(f"{other.pid} http://127.0.0.1:{self.port}\n")
        self.assertEqual(self.run_script("stop").stdout, "The workstream board is not running.\n")
        self.assertIsNone(other.poll())

    def test_a_server_that_died_is_started_again(self):
        _, old = self.start()
        subprocess.run(["kill", "-9", str(old)], check=True)
        deadline = time.monotonic() + 5
        while alive(old) and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertEqual(self.run_script("status").returncode, 1)
        self.assertNotEqual(self.start()[1], old)

    def test_a_port_taken_by_another_program_is_left_alone(self):
        class Other(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"app":"another"}')

            def log_message(self, *args):
                pass

        other = http.server.ThreadingHTTPServer(("127.0.0.1", self.port), Other)
        threading.Thread(target=other.serve_forever, daemon=True).start()
        self.addCleanup(other.server_close)
        self.addCleanup(other.shutdown)
        address, _ = self.start()
        self.assertNotEqual(address, f"http://127.0.0.1:{self.port}")
        self.run_script("stop")
        self.assertIn(b"another", self.ask(f"http://127.0.0.1:{self.port}"))

    def test_ten_ports_in_use_end_in_one_clear_line(self):
        first = self.ten_taken_ports()
        result = subprocess.run(["node", str(MAIN), "--port", str(first)], env=self.environment(), capture_output=True, text=True, timeout=30)
        self.assertEqual((result.returncode, result.stdout, result.stderr), (1, "", f"Ports {first} to {first + 9} are in use\n"))

    def ten_taken_ports(self):
        """The first of ten ports in a row that this test holds."""
        for _ in range(50):
            first, held = free_port(), []
            try:
                for port in range(first, first + 10):
                    held.append(socket.create_server(("127.0.0.1", port)))
            except (OSError, OverflowError):
                for s in held:
                    s.close()
                continue
            for s in held:
                self.addCleanup(s.close)
            return first
        self.fail("no ten free ports in a row")

    def test_missing_or_old_node_gives_a_clear_message(self):
        result = self.run_script("--no-open", path=self.tools(None))
        self.assertEqual(result.returncode, 1)
        self.assertIn("Node is not on PATH", result.stderr)
        result = self.run_script("--no-open", path=self.tools("22.17.1"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("needs Node 22.18 or newer, and not 23.0 to 23.5. This is Node 22.17.1", result.stderr)
        self.assertIn("This is Node 23.5.0", self.run_script("--no-open", path=self.tools("23.5.0")).stderr)
        self.assertFalse(self.record.exists())

    def test_a_start_that_is_ended_early_leaves_a_server_that_stop_finds(self):
        self.copy.tool("curl", "#!/bin/sh\nexit 1\n")  # so the start never sees the server answer
        start = self.begin()
        self.assertTrue(eventually(lambda: self.record.exists() and self.record.read_text().strip()))
        pid = int(self.record.read_text().split()[0])
        start.terminate()
        start.wait()
        self.assertTrue(alive(pid))
        self.assertIn(f"pid {pid}", self.run_script("stop").stdout)
        self.assertFalse(alive(pid))

    def test_stop_waits_for_a_start_and_then_ends_its_server(self):
        start = self.begin()
        self.assertTrue(eventually(lambda: os.path.lexists(self.record.parent / "lock")))
        self.assertIn("Stopped", self.run_script("stop").stdout)
        self.assertEqual(start.wait(), 0)
        self.assertEqual(self.run_script("status").stdout, "Not running.\n")

    def test_a_wrong_option_leaves_the_board_that_runs(self):
        _, pid = self.start()
        for option in (("--peer", "Mac=http://x"), ("--port", "70000")):
            result = self.run_script("--no-open", *option)
            self.assertEqual((result.returncode, result.stdout), (1, ""))
            self.assertRegex(result.stderr, r"^--(peer|port) must be .*Nothing was changed\.\n$")
        self.assertEqual(self.start()[1], pid)

    def test_saved_options_can_be_taken_back(self):
        self.start()
        options = lambda: [line for line in (self.record.parent / "options").read_text().splitlines() if not line.startswith("port")]
        set_all = ("--discover", "--owner", "ada@example.com", "--peer", "a=http://127.0.0.1:1", "--peer", "b=http://127.0.0.1:1")
        self.assertEqual(self.run_script("--no-open", *set_all).returncode, 0)
        self.assertEqual(options(), ["owner ada@example.com", "discover yes", "peer a=http://127.0.0.1:1", "peer b=http://127.0.0.1:1"])
        self.assertEqual(self.run_script("--no-open", "--discover", "off", "--peer", "c=http://127.0.0.1:1").returncode, 0)
        self.assertEqual(options(), ["owner ada@example.com", "peer c=http://127.0.0.1:1"])
        self.assertEqual(self.run_script("--no-open", "--owner", "", "--peer", "").returncode, 0)
        # The empty owner stays in the file, so that install does not look for a login again.
        self.assertEqual(options(), ["owner "])

    def test_only_this_user_can_read_what_the_command_writes(self):
        self.start()
        for name in ("options", "server.log", "build.log", "running"):
            self.assertEqual((self.record.parent / name).stat().st_mode & 0o077, 0, name)

    def test_a_server_that_cannot_start_shows_its_log(self):
        (self.copy.app / "server/main.ts").write_text('console.error("broken on purpose");\nprocess.exit(1);\n')
        result = self.run_script("--no-open")
        self.assertEqual(result.returncode, 1)
        self.assertIn("broken on purpose", result.stderr)
        self.assertFalse(self.record.exists())


if __name__ == "__main__":
    unittest.main()
