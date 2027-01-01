"""Shared by these tests: the real server on a temporary copy of the fixtures."""
from base64 import b64encode
from datetime import datetime, timedelta, timezone
import http.client
import json
import os
from pathlib import Path
import queue
import re
import shutil
import socket
import struct
import subprocess
import tempfile
import threading
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT
MAIN = APP / "server/main.ts"
DEMO = APP / "demo/demo.ts"
FIXTURE = ROOT / "tests/fixtures"
# The folders of the basic tools. Some systems have only sh in /bin.
BASIC = ":".join(["/bin", *(os.path.dirname(os.path.realpath(shutil.which(t))) for t in ("cat", "sed", "grep"))])
NODE = shutil.which("node")
PACKAGES = APP / "node_modules"
# No test reads the real keys of the person who runs it.
CONFIG = tempfile.TemporaryDirectory()
os.environ["XDG_CONFIG_HOME"] = CONFIG.name
if NODE and not (PACKAGES / "ws").exists():
    raise unittest.SkipTest("the server has no packages, so run npm ci first")

LEAD = "11111111-aaaa-4aaa-8aaa-111111111111"
BRANCHED = "22222222-bbbb-4bbb-8bbb-222222222222"
LONER = "33333333-cccc-4ccc-8ccc-333333333333"
SILENT = "44444444-dddd-4ddd-8ddd-444444444444"
PNG = b"\x89PNG\r\n\x1a\n"
BRIEF = "You are the builder. Build a page that shows every train that is late.\nRead `src/a.ts` first."


def stamp(seconds=0):
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def frame(text, mask=b""):
    """One WebSocket text message. A client must give a mask."""
    data, bit = text.encode(), 128 if mask else 0
    size = bytes([bit | len(data)]) if len(data) < 126 else bytes([bit | 126]) + struct.pack(">H", len(data)) if len(data) < 65536 else bytes([bit | 127]) + struct.pack(">Q", len(data))
    return b"\x81" + size + mask + (bytes(b ^ mask[i % 4] for i, b in enumerate(data)) if mask else data)


def remove(folder):
    """Removes a temporary folder. A program that was just stopped can still write its last file there."""
    for _ in range(50):
        try:
            return folder.cleanup()
        except OSError:
            time.sleep(0.1)
    folder.cleanup()


class LiveSocket:
    """A small WebSocket client. `status` is 101 when the server opens the connection."""

    def __init__(self, port, headers=(), path="/api/live"):
        self.sock = socket.create_connection(("127.0.0.1", port), timeout=30)
        headers = headers or [("Host", f"127.0.0.1:{port}")]
        lines = [f"GET {path} HTTP/1.1", "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: " + b64encode(b"the sample nonce").decode(), *(f"{k}: {v}" for k, v in headers)]
        self.sock.sendall("\r\n".join([*lines, "", ""]).encode())
        self.file = self.sock.makefile("rb")
        self.status = int(self.file.readline().split()[1])
        while self.file.readline().strip():
            pass

    def say(self, text):
        self.sock.sendall(frame(text, b"abcd"))

    def read(self):
        """The next message, or the number that the server gave when it closed the connection."""
        while True:
            head = self.file.read(2)
            if len(head) < 2:
                raise OSError("the connection ended")
            size = head[1]
            if size > 125:
                size = int.from_bytes(self.file.read(2 if size == 126 else 8), "big")
            data = self.file.read(size)
            if head[0] == 0x81:
                return json.loads(data)
            if head[0] == 0x88:
                return int.from_bytes(data[:2], "big")

    def close(self):
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.file.close()
        self.sock.close()


def patched(old, patch):
    """Applies a diff as `server/diff.ts` describes it. Written again here, so that one mistake cannot hide in both."""
    if "set" in patch:
        return patch["set"]
    if "fields" in patch:
        new = {**old, **{k: patched(old.get(k), p) for k, p in patch["fields"].items()}}
        return {k: v for k, v in new.items() if k not in patch["gone"]}
    if "from" in patch:
        return old[:patch["from"]] + patch["put"] + old[patch["from"] + patch["cut"]:]
    items = {x.get("id", x.get("key")): x for x in old}
    for i in patch["gone"]:
        del items[i]
    for i, p in patch["items"]:
        items[i] = patched(items[i], p)
    ids = list(items)
    if "order" in patch:
        at, order = patch["order"]
        ids[at:at + len(order)] = order
    new = [items[i] for i in ids]
    for at, item in patch["put"]:
        new.insert(at, item)
    return new


class Stream:
    """Reads what an open page gets, in the background. Each diff gives the next whole snapshot."""

    def __init__(self, port, path="/api/live"):
        self.socket = LiveSocket(port, path=path)
        self.snapshots = queue.Queue()
        self.news = queue.Queue()
        self.steps = queue.Queue()
        self.stale = queue.Queue()
        self.events = []
        self.now = None
        self.begun = threading.Event()
        threading.Thread(target=self.read, daemon=True).start()
        self.begun.wait(30)  # what changes after this comes as news

    def read(self):
        n = 0
        others = {"activity": self.news, "story": self.steps, "stale": self.stale}
        try:
            while isinstance(message := self.socket.read(), dict):
                event = message["event"]
                self.events.append(event)
                if event in others:
                    others[event].put(message["data"])
                elif event not in ("alive", "messages"):
                    assert event == "snapshot" or message["n"] == n + 1, "a diff is missing"
                    self.now, n = message["data"] if event == "snapshot" else patched(self.now, message["data"]), message["n"]
                    self.snapshots.put(self.now)
                    self.begun.set()
        except (OSError, ValueError, AttributeError):
            pass

    def wait(self, test, seconds):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            try:
                snapshot = self.snapshots.get(timeout=max(0.01, deadline - time.monotonic()))
            except queue.Empty:
                break
            if test(snapshot):
                return snapshot
        return None

    def close(self):
        self.socket.close()


GH = r"""echo "$@" >> "DIR/gh-calls"
[ "$2" = graphql ] || exit 0
case "$4" in *'after: "next"'*) answer=second ;; *) answer=first ;; esac
comma=
printf '{"data":{'
for p in $(echo "$4" | grep -o 'p[0-9][0-9]*:'); do
  printf '%s"%s":{"pullRequest":' "$comma" "${p%:}"
  cat "DIR/gh-$answer.json"
  printf '}'
  comma=,
done
printf '}}'"""


@unittest.skipIf(NODE is None, "node is not installed")
class BoardCase(unittest.TestCase):
    """The real server, started on a temporary copy of the fixture plans and transcripts."""

    more_env = {}
    summaries = "off"

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(remove, self.tmp)
        self.dir = Path(self.tmp.name).resolve()
        self.plans = self.dir / "plans"
        self.projects = self.dir / "claude/projects"
        self.bin = self.dir / "bin"
        self.bin.mkdir()
        shutil.copytree(FIXTURE / "plans", self.plans)
        shutil.copytree(FIXTURE / "claude", self.dir / "claude")
        # "@-60@" in a fixture means 60 seconds before now.
        for path in self.projects.rglob("*.jsonl"):
            path.write_text(re.sub(r"@(-?\d+)@", lambda m: stamp(int(m[1])), path.read_text()))
        # A version in the fixture would have to change with each edit of it, so its approval names none.
        state = self.plans / "alpha/STATE.md"
        state.write_text(state.read_text().replace("approved, version abc", "approved"))
        self.shot = self.plans / "alpha/shots/02-second-thing.png"
        self.shot.parent.mkdir()
        self.shot.write_bytes(PNG + b"plan image")
        self.lead = self.projects / f"-work-alpha-app/{LEAD}.jsonl"
        # A closing question counts only while its process runs, so this session has the test's own process.
        status = self.dir / f"claude/sessions/{os.getpid()}.json"
        status.parent.mkdir()
        status.write_text(json.dumps({"sessionId": LONER, "status": "idle", "statusUpdatedAt": 0}))
        self.port = None

    def tool(self, name, script):
        path = self.bin / name
        path.write_text(f"#!/bin/sh\n{script}\n")
        path.chmod(0o755)

    def gh(self, review=None, checks=None, **pull):
        """A stand-in for `gh` that gives every pull request the same state. It notes its calls in `gh-calls`."""
        pull = {"title": "Build it", "state": "open", "draft": False, "merged_at": None, "created_at": None, "updated_at": "2026-01-01T00:00:00Z", "head": {"ref": "x"}, **pull}
        self.gh_answers(self.gh_pull(review, checks, pull))

    def gh_pull(self, review, checks, pull, more=False, after="next"):
        page = {"hasNextPage": more, "endCursor": after}
        contexts = {"pageInfo": page, "nodes": [{"status": "COMPLETED", "conclusion": checks.upper()}] if checks else []}
        return {
            "title": pull["title"], "state": "MERGED" if pull["merged_at"] else pull["state"].upper(), "isDraft": pull["draft"], "headRefName": pull["head"]["ref"],
            "createdAt": pull["created_at"], "updatedAt": pull["updated_at"], "mergedAt": pull["merged_at"],
            "commits": {"nodes": [{"commit": {"statusCheckRollup": {"contexts": contexts}}}]},
            "reviews": {"pageInfo": page, "nodes": [{"state": review, "author": {"login": "a"}}] if review else []},
        }

    def gh_answers(self, first, second=None):
        """One call asks for many pull requests, as p0, p1 and so on. A call with the cursor "next" gets the second answer."""
        for name, answer in (("first", first), ("second", second)):
            (self.dir / f"gh-{name}.json").write_text(json.dumps(answer))
        self.tool("gh", GH.replace("DIR", str(self.dir)))

    def gh_calls(self):
        """The questions about pull requests that the stand-in got."""
        path = self.dir / "gh-calls"
        return [c for c in path.read_text().splitlines() if "graphql" in c or "repos/" in c] if path.exists() else []

    def start(self, *extra, node=()):
        command = [NODE, *node, str(MAIN), "--port", "0", "--plans", str(self.plans), "--claude", str(self.dir / "claude"), "--summaries", self.summaries, *extra]
        env = {"PATH": f"{self.bin}:{BASIC}" if any(self.bin.iterdir()) else str(self.bin), "HOME": str(self.dir), **self.more_env}
        server = subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.addCleanup(server.stderr.close)
        self.addCleanup(server.stdout.close)
        self.addCleanup(server.wait)
        self.addCleanup(server.kill)
        line = server.stdout.readline()
        match = re.fullmatch(r"Workstream board: http://127\.0\.0\.1:(\d+)\n", line)
        self.assertIsNotNone(match, line or server.poll())
        self.port = int(match[1])
        return server

    def request(self, path, method="GET", host=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        self.addCleanup(connection.close)
        connection.putrequest(method, path, skip_host=True)
        connection.putheader("Host", host or f"127.0.0.1:{self.port}")
        connection.endheaders()
        response = connection.getresponse()
        return response.status, response.headers, response.read()

    def ask(self, path, headers, port=None):
        connection = http.client.HTTPConnection("127.0.0.1", port or self.port, timeout=10)
        self.addCleanup(connection.close)
        connection.putrequest("GET", path, skip_host=True)
        for name, value in headers:
            connection.putheader(name, value)
        connection.endheaders()
        response = connection.getresponse()
        return response.status, b"" if path.startswith("/api/events") else response.read()

    def get(self, path):
        status, _, body = self.request(path)
        self.assertEqual(status, 200, body)
        return json.loads(body)

    def stream(self):
        stream = Stream(self.port)
        self.addCleanup(stream.close)
        return stream

    def agents(self, snapshot=None):
        return {a["id"]: a for a in (snapshot or self.get("/api/snapshot"))["agents"]}

    def workstreams(self, snapshot=None):
        return {w["id"]: w for w in (snapshot or self.get("/api/snapshot"))["workstreams"]}

    def append(self, path, record, end="\n"):
        with path.open("a") as f:
            f.write((record if isinstance(record, str) else json.dumps(record)) + end)

    def says(self, text, **more):
        message = {"role": "assistant", "model": "claude-opus-5-6", "content": [{"type": "text", "text": text}], "stop_reason": "tool_use"}
        return {"type": "assistant", "timestamp": stamp(), "sessionId": LEAD, "cwd": "/work/alpha-app", "message": message, **more}

    def write_login(self, path, email, **more):
        path.parent.mkdir(parents=True, exist_ok=True)
        login = {"accountUuid": "DECOY-UUID", "emailAddress": email, "organizationName": "DECOY-ORG", **more}
        path.write_text(json.dumps({"userID": "DECOY-USER", "primaryApiKey": "DECOY-KEY", "oauthAccount": login, "projects": {"/DECOY-PROJECT": {}}}))

    def session(self, name, *records, folder="-work-loner", root=None):
        path = (root or self.dir / "claude") / f"projects/{folder}/{name}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        for r in records:
            self.append(path, r)
        return path

    def user(self, content, at=0, **more):
        return {"type": "user", "timestamp": stamp(at), "cwd": "/work/loner", "message": {"role": "user", "content": content}, **more}

    def assistant(self, *content, at=0, reason="tool_use"):
        return {"type": "assistant", "timestamp": stamp(at), "cwd": "/work/loner", "message": {"role": "assistant", "content": list(content), "stop_reason": reason}}

    def tool_use(self, call, command="ls", at=0, name="Bash", **more):
        return self.assistant({"type": "tool_use", "id": call, "name": name, "input": {"command": command, **more}}, at=at)

    def tool_result(self, call, content, at=0, **more):
        return self.user([{"type": "tool_result", "tool_use_id": call, "content": content, **more}], at)

    def output(self, agent, query=""):
        page = self.get(f"/api/agents/{agent}/output{query}")
        contract = (MAIN.parent / "types.ts").read_text()
        body = re.search(r"export type OutputEntry = \{(.*?)\};", contract, re.S)[1]
        for e in page["entries"]:
            self.assertEqual(set(e), set(re.findall(r"\n\s*(\w+):", body)))
        self.assertEqual(set(page), {"entries", "next", "gap"})
        return page

    def node(self, script):
        made = subprocess.run([NODE, "--input-type=module-typescript", "-e", script], capture_output=True, text=True, timeout=30)
        self.assertEqual(made.returncode, 0, made.stderr)
        return json.loads(made.stdout)

    def start_with_scan(self, change):
        """The real server, with a change to what Plans.scan does. `scan` is the original."""
        early = self.dir / "early.ts"
        early.write_text(f"""import {{ existsSync }} from "node:fs";
import {{ Plans }} from "{MAIN.parent / 'plans.ts'}";
const scan = Plans.prototype.scan;
Plans.prototype.scan = async function () {{ {change} }};""")
        return self.start(node=("--import", str(early)))

    def start_demo(self, world):
        self.plans = world / "plans"
        self.start("--state", str(world / "state"), "--messages", f"sqlite:{world}/state/messages.db", *[x for d in sorted(world.glob(".claude*")) if d.is_dir() for x in ("--claude", str(d))])


FAKE = """
cat > "{dir}/asked.$$"
printf '%s\\n' "$*" > "{dir}/args.$$"
pwd >> "{dir}/where"
printf '%s\\n' "${{CLAUDE_CONFIG_DIR:-none}} ${{CLAUDECODE:-clean}}" >> "{dir}/env"
env | grep -oE '^(ANTHROPIC|CLAUDE_CODE)_[A-Z_]*' > "{dir}/names"
echo call >> "{dir}/calls"
{body}
"""


class SummaryCase(BoardCase):
    """A board with summaries on. The small model is played by a stand-in `claude`."""

    summaries = "on"
    more_env = {"WORKSTREAM_BOARD_SUMMARY_SECONDS": "2", "CLAUDECODE": "1"}
    ANSWER = {"goal": "Show every late train on one page.", "now": "Checking the page on a phone.", "blocked": None,
              "steps": [{"n": 1, "kind": "found", "text": "The list was sorted the wrong way."}, {"n": 1, "kind": "evil", "text": "No."}]}

    def fake(self, answer=None, body=None, **reply):
        out = {"is_error": False, "total_cost_usd": 0.001, "structured_output": answer, **reply}
        (self.dir / "reply.json").write_text(json.dumps(out))
        self.tool("claude", FAKE.format(dir=self.dir, body=body or f'cat "{self.dir}/reply.json"'))

    def calls(self):
        path = self.dir / "calls"
        return len(path.read_text().splitlines()) if path.exists() else 0

    def asked(self):
        return "\n".join(p.read_text() for p in self.dir.glob("asked.*"))

    def alone(self, *records):
        shutil.rmtree(self.projects)
        return self.session("solo", *records)

    def run_board(self, *extra, viewer=True):
        self.start("--state", str(self.dir / "state"), *extra)
        return self.stream() if viewer else None

    def told(self, stream, agent="solo"):
        return stream.wait(lambda s: any(a["id"] == agent and a["story"]["from"] == "summary" for a in s["agents"]), 6)

    def two_changes(self, path, stream):
        """Two more messages, each seen on the page. Any update that they start has been counted by then."""
        for text in ("One more thing is done.", "Another small part works."):
            self.append(path, self.assistant({"type": "text", "text": text}, at=1))
            while text not in json.dumps(stream.steps.get(timeout=8)):
                pass
        return self.get("/api/health")["summaries"]["today"]
