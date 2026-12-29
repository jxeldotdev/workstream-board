"""Shared by these tests about several machines: two real servers, and one that sends anything."""
import http.client
import http.server
import json
import os
import shutil
import signal
import subprocess
import threading
import time

from .case import BASIC, LEAD, MAIN, NODE, BoardCase, stamp

OWNER = "ada@example.com"
WORKER = f"mac~{LEAD}"


def eventually(test, seconds=6):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        found = test()
        if found:
            return found
        time.sleep(0.05)
    return test()


class Hostile(http.server.BaseHTTPRequestHandler):
    """A machine that answers with whatever the test wants."""

    protocol_version = "HTTP/1.1"
    asked = []

    def do_GET(self):
        self.asked.append(self.path)
        path = self.path.split("?")[0]
        kind, body = self.server.answers.get(path, (404, b"{}"))
        self.send_response(kind)
        if path == "/api/events":
            self.end_headers()
            self.wfile.write(b"event: snapshot\ndata: " + body + b"\n\n")
            self.wfile.flush()
            self.server.done.wait(20)
            self.close_connection = True
            return
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class MachinesCase(BoardCase):
    """Two real servers. "mac" has the shared plan alpha; this computer has its own copy of it."""

    def board(self, folder, *extra, env=None):
        root = self.dir / folder
        command = [NODE, str(MAIN), "--port", "0", "--plans", str(root / "plans"), "--claude", str(root / "claude"), "--state", str(root / "state"), *extra]
        env = {"PATH": f"{self.bin}:{BASIC}", "HOME": str(root), **(env or {})}
        server = subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        for clean in (server.stdout.close, server.wait, server.kill, lambda: server.send_signal(signal.SIGCONT)):
            self.addCleanup(clean)
        line = server.stdout.readline()
        self.assertIn("Workstream board: http", line)
        return server, int(line.rsplit(":", 1)[1])

    def pair(self, *extra, mac=("--name", "mac"), change=None):
        here = self.dir / "desktop"
        shutil.copytree(self.plans, here / "plans")
        (here / "claude/projects").mkdir(parents=True)
        self.append_session(here, "here-1", "Tidy the hall")
        far = self.dir / "mac"
        shutil.copytree(self.plans, far / "plans")
        shutil.copytree(self.dir / "claude", far / "claude")
        self.set_time(here, 100)
        self.set_time(far, 200)
        if change:
            change(here, far)
        self.mac, self.mac_port = self.board("mac", *mac)
        _, self.port = self.board("desktop", "--name", "desktop", "--peer", f"mac=http://127.0.0.1:{self.mac_port}", *extra)

    def append_session(self, root, name, prompt):
        path = root / f"claude/projects/-work-hall/{name}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        self.append(path, {"type": "user", "timestamp": stamp(-5), "cwd": "/work/hall", "message": {"role": "user", "content": prompt}})
        return path

    def set_time(self, root, seconds, slug="alpha"):
        os.utime(root / f"plans/{slug}/STATE.md", (1_700_000_000 + seconds,) * 2)

    def joined(self):
        found = eventually(lambda: (lambda s: s if any(a["machine"] == "mac" for a in s["agents"]) else None)(self.get("/api/snapshot")))
        self.assertTrue(found, "the agents of the other machine never came")
        return found

    def hostile(self, answers):
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Hostile)
        server.daemon_threads = True
        server.done = threading.Event()
        health = {"app": "workstream-board", "pid": 1, "version": "x", "boot": "bad-one"}
        server.answers = {"/api/health": (200, json.dumps(health).encode()), "/api/activity": (200, b"[]"), "/api/story": (200, b"[]"), **answers}
        threading.Thread(target=server.serve_forever, daemon=True).start()
        for clean in (server.server_close, server.shutdown, server.done.set):
            self.addCleanup(clean)
        return server.server_address[1]
