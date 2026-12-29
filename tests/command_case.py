"""Shared by the tests of the command: a copy of the app, with stand-ins for npm and for the page."""
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.request

from .case import PACKAGES, ROOT, remove

# Plays npm. It gives the server its real package. It notes each call, with "server" for the one in that folder, and two calls at once. "broken" and "offline" in its folder make it fail.
NPM = """#!/bin/sh
if [ "$1" = config ]; then
  if [ -e "{notes}/offline" ]; then echo http://127.0.0.1:1/; else echo file:///dev/null; fi
  exit 0
fi
case "$PWD" in */web) whose="" ;; *) whose="server " ;; esac
echo "$whose$1 ${{BOARD_TAILSCALE_KEY:-}}" >>"{notes}/npm"
mkdir "{notes}/busy" || echo overlap >>"{notes}/npm"
trap 'rmdir "{notes}/busy"' EXIT
{sleep} "$(cat "{notes}/slow" 2>/dev/null || echo 0.2)"
if [ "$1" = ci ]; then
  rm -rf node_modules
  mkdir node_modules
  [ -z "$whose" ] || ln -s "{packages}/ws" node_modules/ws
  echo '{{}}' >node_modules/.package-lock.json
  exit 0
fi
[ -e node_modules/.package-lock.json ] || {{ echo "no packages"; exit 1; }}
[ ! -e "{notes}/broken" ] || {{ echo "src/app.tsx: broken on purpose"; exit 1; }}
while [ "$1" != --outDir ]; do shift; done
mkdir -p "$2"
cp index.html "$2/index.html"
"""


class AppCopy:
    """The command and the server in a folder of their own, with a stand-in for the page and for npm."""

    def __init__(self, folder):
        self.root = folder / "repo"
        self.app = self.root
        for part in ("server", "scripts", "demo"):
            shutil.copytree(ROOT / part, self.root / part)
        self.command = self.root / "bin/workstream-board"
        self.command.parent.mkdir()
        shutil.copy(ROOT / "bin/workstream-board", self.command)
        self.page = self.app / "web/index.html"
        self.page.parent.mkdir()
        self.page.write_text("<title>Stand-in</title>")
        self.lock_file = self.app / "web/package-lock.json"
        self.lock_file.write_text("{}")
        for name in ("package.json", "package-lock.json"):
            shutil.copy(ROOT / name, self.app / name)
        self.age_locks()
        self.built = self.app / "dist/index.html"
        self.notes = folder / "npm-notes"
        self.notes.mkdir()
        self.bin = folder / "npm-bin"
        self.bin.mkdir()
        self.tool("npm", NPM.format(notes=self.notes, packages=PACKAGES, sleep=shutil.which("sleep")))

    def age_locks(self):
        """Makes the lock files a minute older, because the bash of macOS compares whole seconds."""
        for path in (self.lock_file, self.app / "package-lock.json"):
            os.utime(path, (time.time() - 60,) * 2)

    def tool(self, name, text):
        (self.bin / name).write_text(text)
        (self.bin / name).chmod(0o755)

    def npm_calls(self):
        """The npm commands since the last look."""
        path = self.notes / "npm"
        calls = [line.strip() for line in path.read_text().splitlines()] if path.exists() else []
        path.unlink(missing_ok=True)
        return calls


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def alive(pid):
    state = subprocess.run(["ps", "-p", str(pid), "-o", "stat="], capture_output=True, text=True).stdout.strip()
    return bool(state) and not state.startswith("Z")


class CommandCase(unittest.TestCase):
    """Runs a copy of the command, with its own home folder and port."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(remove, self.tmp)
        self.dir = Path(self.tmp.name).resolve()
        self.copy = AppCopy(self.dir)
        self.home = self.dir / "home"
        self.home.mkdir()
        self.record = self.home / ".local/state/workstream-board/running"
        self.port = free_port()
        self.addCleanup(self.run_script, "stop")

    def environment(self, path=None):
        return {"PATH": path or f"{self.copy.bin}:{os.environ['PATH']}", "HOME": str(self.home)}

    def run_script(self, *args, path=None):
        command = [shutil.which("bash"), str(self.copy.command), "--port", str(self.port), *args]
        return subprocess.run(command, env=self.environment(path), capture_output=True, text=True, timeout=60, umask=0o022)

    def begin(self, *args):
        """The command, still running. Its output goes away."""
        command = [shutil.which("bash"), str(self.copy.command), "--no-open", "--port", str(self.port), *args]
        process = subprocess.Popen(command, env=self.environment(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        return process

    def ask(self, address):
        return urllib.request.build_opener(urllib.request.ProxyHandler({})).open(address, timeout=5).read()

    def tools(self, node, *more):
        """A PATH with only what the command needs. `node` is a version to tell, or a real program."""
        folder = Path(tempfile.mkdtemp(dir=self.dir))
        for name in ("bash", "curl", "dirname", "readlink", "uname", "mkdir", "rmdir", "ln", "sed", "ps", "sleep", "tail", *more):
            (folder / name).symlink_to(shutil.which(name))
        # Where `rm` is itself a script, it needs the whole PATH.
        (folder / "rm").write_text(f"#!/bin/sh\nPATH='{os.environ['PATH']}' exec rm \"$@\"\n")
        (folder / "rm").chmod(0o755)
        if node and os.path.isabs(node):
            (folder / "node").symlink_to(node)
        elif node:
            (folder / "node").write_text(f"#!/bin/sh\necho {node}\n")
            (folder / "node").chmod(0o755)
        return str(folder)

    def start(self):
        result = self.run_script("--no-open")
        self.assertEqual(result.returncode, 0, result.stderr)
        address = re.fullmatch(r"Workstream board: (http://127\.0\.0\.1:\d+)\n", result.stdout)
        self.assertIsNotNone(address, result.stdout)
        pid = int(self.record.read_text().split()[0])
        self.assertTrue(alive(pid))
        return address[1], pid
