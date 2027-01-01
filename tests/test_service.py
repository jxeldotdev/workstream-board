import json
import os
import re
import shutil
import socket
import subprocess
import sys
import unittest

from .case import NODE, BoardCase
from .command_case import AppCopy, alive
from .machines_case import OWNER, eventually


class ServiceSpec(BoardCase):
    """install, uninstall and cloud.sh, with stand-ins for systemctl, launchctl, uname and tailscale."""

    def setUp(self):
        super().setUp()
        self.copy = AppCopy(self.dir)
        self.home = self.dir / "home & 100%"
        self.home.mkdir()
        self.pidfile = self.dir / "pid"
        self.calls = self.dir / "calls"
        self.calls.write_text("")
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.fixed = s.getsockname()[1]
        self.tool("claude", "echo 1.0")
        self.tool("tailscale", """echo "tailscale $*" >>%s
echo '{"Self":{"UserID":7},"User":{"7":{"LoginName":"%s"}}}'""" % (self.calls, OWNER))
        self.addCleanup(self.end)

    def end(self):
        if self.pidfile.exists() and self.pidfile.read_text().strip():
            subprocess.run(["kill", self.pidfile.read_text().strip()], stderr=subprocess.DEVNULL)

    def run_script(self, *args, script=None, **env):
        env = {"PATH": f"{self.bin}:{self.copy.bin}:{os.path.dirname(NODE)}:/usr/bin:/bin", "HOME": str(self.home), **env}
        return subprocess.run(["bash", str(script or self.copy.command), *args], env=env, capture_output=True, text=True, timeout=60)

    def fake(self, starter):
        """Starts the command that `starter` prints as JSON, as the service manager would."""
        run = self.dir / "run.py"
        run.write_text(f"""import json, os, subprocess, sys
sys.path.insert(0, {str(self.dir)!r})
{starter}
old = open({str(self.pidfile)!r}).read().strip() if os.path.exists({str(self.pidfile)!r}) else ""
if old:
    try: os.kill(int(old), 15)
    except ProcessLookupError: pass
if sys.argv[1] == "start":
    import time; time.sleep(0.3)
    args, env = command()
    p = subprocess.Popen(args, env={{**env, "HOME": os.environ["HOME"]}}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    open({str(self.pidfile)!r}, "w").write(str(p.pid))
else: open({str(self.pidfile)!r}, "w").write("")
""")
        self.starter = [sys.executable, str(run)]
        return " ".join(self.starter)

    def check_service(self, name, file):
        result = self.run_script("install", "--port", str(self.fixed), "--discover")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"Owner: {OWNER}", result.stdout)
        self.assertIn(f"tailscale serve --bg --https=443 http://127.0.0.1:{self.fixed}", result.stdout)
        self.assertIn("Written summaries are off", result.stdout)
        # It says the command and does not run it.
        self.assertNotIn("serve", self.calls.read_text())
        first, settings = self.pidfile.read_text(), file.read_text()
        for part in ("--strict-port", *(("Restart=always", "UMask=0077") if name == "systemd" else ("<key>KeepAlive</key><true/>", "<key>Umask</key><integer>63</integer>"))):
            self.assertIn(part, settings)
        wrong = self.run_script("install", "--peer", "Mac=http://x")
        self.assertEqual((wrong.returncode, file.read_text(), self.pidfile.read_text()), (1, settings, first), wrong.stderr)
        again = self.run_script("--no-open", "--port", str(self.fixed))
        self.assertEqual((again.stdout, again.returncode), (f"Workstream board: http://127.0.0.1:{self.fixed}\n", 0), again.stderr)
        self.assertEqual(self.pidfile.read_text(), first)
        self.assertEqual(self.copy.npm_calls(), ["server ci", "ci", "run"])
        # The service itself builds a page that is not there, such as after a restart of the computer.
        shutil.rmtree(self.copy.app / "dist")
        subprocess.run(self.starter + ["start"], check=True, env={"PATH": "/usr/bin:/bin", "HOME": str(self.home)})
        self.assertTrue(eventually(self.copy.built.exists))
        self.assertTrue(eventually(lambda: self.run_script("status").returncode == 0))
        self.assertEqual(self.copy.npm_calls(), ["run"])
        self.assertIn(f"Kept running by {name}", self.run_script("status").stdout)
        self.port = self.fixed
        self.assertEqual(self.ask("/api/health", [("Host", "a.b.ts.net"), ("Tailscale-User-Login", OWNER)])[0], 200)
        self.check_options()
        gone = self.run_script("uninstall")
        self.assertIn("no longer starts", gone.stdout, gone.stderr)
        self.assertIn(f"Still in {self.home}/.local/state/workstream-board", gone.stdout)
        self.assertRegex(gone.stdout, r"(?m)^  rm -r .*workstream-board$")
        self.assertEqual(self.pidfile.read_text(), "")
        self.assertIn("not installed", self.run_script("uninstall").stdout)

    def command(self):
        return subprocess.run(["ps", "-ww", "-p", self.pidfile.read_text(), "-o", "command="], capture_output=True, text=True).stdout

    def check_options(self):
        """A second install keeps the options, and a start with other options starts the service again."""
        self.assertEqual(self.run_script("install", "--owner", "other@example.com", "--peer", "a=http://127.0.0.1:1").returncode, 0)
        again = self.run_script("install")
        self.assertEqual(again.returncode, 0, again.stderr)
        for part in (f"--port {self.fixed} ", "--discover", "--peer a=http://127.0.0.1:1", "--owner other@example.com"):
            self.assertIn(part, self.command())
        first = self.pidfile.read_text()
        self.assertEqual(self.run_script("--no-open").returncode, 0)
        self.assertEqual(self.pidfile.read_text(), first)
        changed = self.run_script("--no-open", "--owner", "third@example.com")
        self.assertIn("The options changed", changed.stdout, changed.stderr)
        self.assertIn(f"Summaries use {self.bin}/claude", self.run_script("install", "--summaries", "on").stdout)
        self.assertIn("--owner third@example.com", self.command())
        self.assertIn("--discover", self.command())
        for args in (("install", "--owner", ""), ("install",), ("--no-open",), ("--no-open", "--port", str(self.fixed)), ("install", "--discover", "off")):
            result = self.run_script(*args)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertNotIn("--owner", self.command(), args)
            self.assertEqual(self.ask("/api/health", [("Host", "a.b.ts.net"), ("Tailscale-User-Login", OWNER)])[0], 403, args)
        self.assertIn("No owner is set", result.stdout)
        self.assertEqual(self.run_script("--no-open", "--owner", "third@example.com", "--discover").returncode, 0)
        self.assertEqual(self.run_script("--no-open", "--owner", "").returncode, 0)
        self.assertNotIn("--owner", self.command())

    def check_plain_board(self, unit):
        """A board that was started before there was a service gives way to it, and stops with it."""
        self.assertEqual(self.run_script("install").returncode, 0)
        settings = unit.read_text()
        record = self.home / ".local/state/workstream-board/running"
        for command in ("start", "stop"):
            self.run_script("uninstall")
            self.assertEqual(self.run_script("--no-open").returncode, 0)
            plain = record.read_text().split()[0]
            unit.write_text(settings)
            result = self.run_script(command, "--no-open")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse(alive(plain), command)
            self.assertFalse(record.exists())
        unit.unlink()

    def test_a_plain_start_takes_new_options_and_keeps_them(self):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            second = s.getsockname()[1]
        self.tool("systemctl", "exit 1")
        self.addCleanup(self.run_script, "stop")
        record = self.home / ".local/state/workstream-board/running"
        first = self.run_script("--no-open", "--port", str(self.fixed))
        self.assertEqual(first.stdout, f"Workstream board: http://127.0.0.1:{self.fixed}\n", first.stderr)
        self.assertEqual(self.run_script("--no-open", "--owner", OWNER).returncode, 0)
        self.port = self.fixed
        name = [("Host", "a.b.ts.net"), ("Tailscale-User-Login", OWNER)]
        self.assertEqual(self.ask("/api/health", name)[0], 200)
        moved = self.run_script("--no-open", "--port", str(second))
        self.assertEqual(moved.stdout, f"Workstream board: http://127.0.0.1:{second}\n", moved.stderr)
        self.port = second
        self.assertEqual(self.ask("/api/health", name)[0], 200)
        before = record.read_text()
        self.assertEqual(self.run_script("--no-open").stdout, moved.stdout)
        self.assertEqual(record.read_text(), before)
        # Options that do not work are not kept.
        self.assertEqual(self.run_script("--no-open", "--peer", "Mac=http://x").returncode, 1)
        self.assertEqual(self.run_script("--no-open").stdout, moved.stdout)

    @unittest.skipUnless(sys.platform == "linux", "it needs Linux")
    def test_install_writes_a_systemd_unit(self):
        unit = self.home / ".config/systemd/user/workstream-board.service"
        start = self.fake(f"""import shlex
def command():
    text = open({str(unit)!r}).read().replace("%%", "%").replace("$$", "$")
    line = lambda k: next(l for l in text.splitlines() if l.startswith(k))[len(k):]
    return shlex.split(line("ExecStart=")), dict([shlex.split(line("Environment="))[0].split("=", 1)])
""")
        self.tool("systemctl", f"""echo "$*" >>{self.calls}
case "$*" in
  *show*) echo "MainPID=$(cat {self.pidfile} 2>/dev/null || echo 0)" ;;
  *restart*) {start} start ;;
  *stop*) {start} stop ;;
esac""")
        self.check_service("systemd", unit)
        self.check_plain_board(unit)
        self.assertFalse(unit.exists())

    def test_install_writes_a_launchd_file(self):
        plist = self.home / "Library/LaunchAgents/workstream-board.plist"
        start = self.fake(f"""import plistlib
def command():
    p = plistlib.load(open({str(plist)!r}, "rb"))
    assert p["KeepAlive"] and p["RunAtLoad"] and p["Label"] == "workstream-board"
    return p["ProgramArguments"], p["EnvironmentVariables"]
""")
        self.tool("uname", "echo Darwin")
        self.tool("open", "exit 0")
        self.tool("launchctl", f"""echo "$*" >>{self.calls}
case "$1" in
  print) printf 'x = {{\\n\\tpid = %s\\n}}\\n' "$(cat {self.pidfile})" ;;
  kickstart) {start} start ;;
  bootout) {start} stop ;;
esac""")
        self.check_service("launchd", plist)
        self.assertFalse(plist.exists())

    @unittest.skipUnless(sys.platform == "linux", "it needs Linux")
    def test_the_cloud_script_does_nothing_without_its_guards(self):
        key = {"BOARD_TAILSCALE_KEY": "tskey-test", "BOARD_OWNER": OWNER}
        for env in ({}, key, {"CLAUDE_CODE_REMOTE": "true"}, {"CLAUDE_CODE_REMOTE": "false", **key}, {"CLAUDE_CODE_REMOTE": "true", "BOARD_OWNER": OWNER}):
            result = self.run_script(script=self.copy.app / "scripts/cloud.sh", **env)
            self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", ""), env)
            self.assertFalse((self.home / ".local").exists(), env)
        result = self.run_script(script=self.copy.app / "scripts/cloud.sh", CLAUDE_CODE_REMOTE="true", BOARD_TAILSCALE_KEY="tskey-test")
        self.assertEqual(result.returncode, 0)
        self.assertIn("BOARD_OWNER is not set", result.stderr)
        self.assertEqual(self.calls.read_text(), "")

    def share(self, tag):
        """The rest of cloud.sh with a stand-in for Tailscale. No tailnet is joined."""
        self.tool("tailscaled", f"echo \"tailscaled $*\" >>{self.calls}")
        self.tool("tailscale", f"""echo "$* key=${{BOARD_TAILSCALE_KEY:-none}}" >>{self.calls}
case "$*" in *status*) echo '{{"Self":{{"Tags":["{tag}"]}}}}' ;; *" up "*) for a in "$@"; do case "$a" in --auth-key=file:*) cat "${{a#--auth-key=file:}}" >{self.dir}/key ;; esac; done ;; esac""")
        env = {"CLAUDE_CODE_REMOTE": "true", "CLAUDE_CODE_REMOTE_SESSION_ID": "cse_01AbCdEfGhIj", "BOARD_TAILSCALE_KEY": "tskey-test", "BOARD_OWNER": OWNER}
        self.assertEqual(self.run_script(script=self.copy.app / "scripts/cloud.sh", **env).returncode, 0)
        folder = self.home / ".local/state/workstream-board/cloud"
        self.addCleanup(subprocess.run, ["pkill", "-f", str(folder / "board.sock")])
        log = folder / "log"
        self.assertTrue(eventually(lambda: log.exists() and re.search("Shared as|left the tailnet", log.read_text()), 20), log.exists() and log.read_text())
        return folder, log.read_text()

    @unittest.skipUnless(sys.platform == "linux", "it needs Linux")
    def test_the_cloud_script_shares_the_session_without_a_port(self):
        folder, log = self.share("tag:board-cloud")
        self.assertIn("Shared as cloud-cdefghij", log)
        calls = self.calls.read_text()
        self.assertIn(f"serve --bg --http=80 unix:{folder}/board.sock", calls)
        self.assertIn("--hostname=cloud-cdefghij", calls)
        self.assertNotIn("tskey-test", re.sub("key=tskey-test", "", calls))
        self.assertEqual((self.dir / "key").read_text(), "tskey-test")
        self.assertEqual([p.name for p in folder.iterdir() if p.name.startswith("key")], [])
        def ask(path, *more):
            command = ["curl", "-s", "--unix-socket", str(folder / "board.sock"), f"http://localhost{path}", *more]
            return json.loads(eventually(lambda: subprocess.run(command, capture_output=True, text=True).stdout))
        own = ask("/api/snapshot?own=1")
        self.assertEqual((own["own"]["kind"], own["own"]["url"]), ("cloud", "https://claude.ai/code/session_01AbCdEfGhIj"))
        self.assertIn("private", ask("/api/snapshot", "-H", "X-Forwarded-For: 100.64.0.1")["error"])
        self.assertEqual((folder / "board.sock").stat().st_mode & 0o077, 0)
        # The page comes after the board, and the programs that build it do not see the key.
        page = eventually(lambda: self.copy.built.exists() and subprocess.run(["curl", "-s", "--unix-socket", str(folder / "board.sock"), "http://localhost/"], capture_output=True, text=True).stdout)
        self.assertIn("Stand-in", page or "")
        self.assertEqual(self.copy.npm_calls(), ["server ci", "ci", "run"])

    @unittest.skipUnless(sys.platform == "linux", "it needs Linux")
    def test_the_cloud_script_refuses_a_key_without_the_tag(self):
        _, log = self.share("tag:other")
        self.assertIn("left the tailnet", log)
        self.assertIn(" logout", self.calls.read_text())
        self.assertNotIn("serve --bg", self.calls.read_text())
        # The page is still being built in the background, and the folder goes away after this test.
        self.assertTrue(eventually(lambda: self.copy.built.exists() and not os.path.lexists(self.copy.app / "dist.lock")))


if __name__ == "__main__":
    unittest.main()
