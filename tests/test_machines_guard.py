import contextlib
import http.client
import http.server
import json
import queue
import re
import signal
import socket
import subprocess
import threading
import time
import unittest

from .case import LEAD, LONER, MAIN, NODE, stamp
from .machines_case import OWNER, MachinesCase, eventually


class GuardSpec(MachinesCase):
    """Who gets in, and what a machine that is silent, wrong or hostile can do."""

    def test_a_quiet_machine_keeps_its_last_data_and_never_works(self):
        # The other board writes every 15 seconds, so this short limit marks it as asleep soon.
        self.pair("--quiet", "3")
        def quiet():
            s = self.get("/api/snapshot")
            return s if not s["machines"][1]["ok"] and len(s["agents"]) > 1 else None

        self.joined()
        stream = self.stream()
        # A line that arrives live proves that the boards are connected now. A stop during a new connection takes much longer to notice.
        path = self.dir / f"mac/claude/projects/-work-alpha-app/{LEAD}.jsonl"
        for n in range(20):
            self.append(path, self.says(f"Line {n}."))
            with contextlib.suppress(queue.Empty):
                stream.news.get(timeout=2)
                break
        else:
            self.fail("no line arrived live")
        self.mac.send_signal(signal.SIGSTOP)
        snapshot = eventually(quiet, 45)
        self.assertTrue(snapshot)
        agents = [a for a in snapshot["agents"] if a["machine"] == "mac"]
        self.assertTrue(agents)
        self.assertNotIn("working", {a["status"] for a in agents})
        self.assertEqual([a["story"]["now"] for a in agents if a["status"] != "done" and a["story"]["now"] and not a["story"]["now"].startswith("When last heard from: ")], [])
        self.assertTrue(self.agents(snapshot)[f"mac~{LONER}"]["story"]["blocked"])
        self.assertEqual([s for a in agents for s in a["spans"] if s["to"] is None], [])
        self.assertEqual(self.agents(snapshot)[f"mac~{LONER}"]["question"], "Which name do you want?")
        self.assertRegex(snapshot["machines"][1]["heardAt"], r"^\d{4}-")
        self.assertTrue(snapshot["machines"][1]["note"])
        began = time.monotonic()
        status, _, body = self.request(f"/api/agents/mac~{LEAD}/output")
        self.assertLess(time.monotonic() - began, 8)
        self.assertEqual((status, json.loads(body)["code"]), (503, "away"))
        self.assertRegex(json.loads(body)["error"], r"^mac does not answer\. Last heard .+\.$")
        self.mac.send_signal(signal.SIGCONT)
        self.assertIsNotNone(stream.wait(lambda s: s["machines"][1]["ok"], 45), "it did not come back")

    def test_a_cloud_session_has_its_link_and_ends(self):
        page = "https://claude.ai/code/session_01Test"
        self.pair(mac=("--name", "mac", "--session-url", page))
        snapshot = self.joined()
        self.assertEqual(snapshot["machines"][1]["kind"], "cloud")
        self.assertEqual({a["url"] for a in snapshot["agents"]}, {None, page})
        self.mac.kill()
        self.assertTrue(eventually(lambda: not self.get("/api/snapshot")["machines"][1]["ok"]))
        status, _, body = self.request(f"/api/agents/mac~{LEAD}/output")
        self.assertEqual((status, json.loads(body)["code"]), (503, "ended"))

    def test_only_the_owner_gets_in_through_tailscale(self):
        self.pair("--owner", OWNER)
        snapshot = self.joined()
        name, login = ("Host", "desktop.tail1.ts.net"), ("Tailscale-User-Login", OWNER)
        through = ("X-Forwarded-For", "100.64.0.9")
        shot = snapshot["shots"][0]["id"]
        paths = ["/", "/api/health", "/api/snapshot", "/api/snapshot?own=1", "/api/events?own=1", "/api/activity", "/api/story", "/api/workstreams/alpha/docs", "/api/workstreams/alpha/tasks/02",
                 "/api/agents/here-1/output", "/api/workstreams/alpha/activity", f"/api/agents/mac~{LEAD}/output", f"/api/shots/{shot}"]
        for path in paths:
            for bad in (
                [name], [name, ("Tailscale-User-Login", "other@example.com")], [name, login, login], [name, ("Tailscale-User-Login", "")],
                [name, login, ("Tailscale-Funnel-Request", "?1")], [("Host", "127.0.0.1"), ("Tailscale-Funnel-Request", "?1")],
                [("Host", "evil.example.com"), login], [("Host", "desktop.ts.net.example.com"), login], [login],
                # A device that asks for "localhost" through Tailscale is still not the owner.
                [("Host", "localhost"), through], [("Host", "localhost"), through, ("Tailscale-User-Login", "other@example.com")],
                [name, ("Tailscale_User_Login", OWNER)],
            ):
                self.assertIn(self.ask(path, bad)[0], (400, 403) if ("Host" not in dict(bad)) else (403,), (path, bad))
            if path != "/":
                self.assertEqual(self.ask(path, [name, login, through])[0], 200, path)
        self.assertEqual(self.ask("/api/snapshot", [("Host", "127.0.0.1")])[0], 200)

    def test_without_an_owner_the_tailnet_name_is_refused(self):
        self.start()
        status, body = self.ask("/api/snapshot", [("Host", "desktop.tail1.ts.net"), ("Tailscale-User-Login", OWNER)])
        self.assertEqual(status, 403)
        self.assertIn(b"no owner", body)

    def test_bad_data_from_a_machine_is_left_out(self):
        self.pair()
        self.joined()
        real = json.loads(self.ask("/api/snapshot?own=1", [("Host", "127.0.0.1")], self.mac_port)[1])
        good = next(a for a in real["agents"] if a["id"] == LEAD)
        plan = next(w for w in real["workstreams"] if w["id"] == "alpha")
        plan["tasks"][0]["links"] = [{"text": "x", "url": "javascript:alert(1)"}]
        plan["secret"] = "extra"
        plan["title"] = "T" * 5000
        real["workstreams"].append({**plan, "id": "../../etc"})
        real["agents"] = [
            {**good, "extra": "field", "url": "javascript:alert(1)", "machine": "desktop"}, {**good, "id": "../../etc/passwd"}, {**good, "id": "desktop~x"},
            {**good, "id": "ghost", "workstreamId": "not-there"}, {**good, "id": "odd", "status": "admin"}, "text", None, {"__proto__": 1},
        ]
        steps = [{"id": i, "agentId": LEAD, "at": stamp(), "kind": "found", "text": "ok", "shotId": None, "url": "javascript:x"} for i in ("alpha/02:x", "<img>")]
        real["agents"][0]["story"] = {"goal": "G" * 5000, "now": 7}
        real["shots"] = [{"id": "svg1", "workstreamId": "alpha", "taskId": None, "agentId": LEAD, "caption": "x", "at": stamp(), "width": 1, "height": 1}]
        real["machines"] = [{"name": "stranger", "kind": "here", "ok": True, "heardAt": None, "note": ""}]
        items = [{"at": stamp(), "kind": "tool", "label": "x", "detail": "y", "agentId": i, "shotId": None, "ok": None, "entryId": "<b>"} for i in (LEAD, "a/../b")]
        page = {"entries": [{"id": "1-0", "at": "", "kind": "tool", "title": "x", "text": "y" * 100_000, "input": 5, "output": None, "ok": None, "cut": False, "shotId": None, "more": 1}, {"id": "../x"}], "next": "../9", "gap": False}
        port = self.hostile({
            "/api/snapshot": (200, json.dumps(real).encode()), "/api/events": (200, json.dumps(real).encode()), "/api/activity": (200, json.dumps(items).encode()), "/api/story": (200, json.dumps(steps).encode()),
            f"/api/agents/{LEAD}/output": (200, json.dumps(page).encode()), "/api/shots/svg1": (200, b"<svg onload='alert(1)'/>"), "/api/workstreams/alpha/docs": (200, b"[[["),
        })
        _, self.port = self.board("desktop", "--name", "desktop", "--peer", f"bad=http://127.0.0.1:{port}")
        snapshot = eventually(lambda: (lambda s: s if s["machines"][1]["ok"] else None)(self.get("/api/snapshot")))
        self.assertEqual({a["id"] for a in snapshot["agents"]}, {"here-1", f"bad~{LEAD}"})
        agent = self.agents(snapshot)[f"bad~{LEAD}"]
        self.assertEqual((agent["machine"], agent["url"], "extra" in agent), ("bad", None, False))
        self.assertEqual([m["name"] for m in snapshot["machines"]], ["desktop", "bad"])
        self.assertIn("not valid", snapshot["machines"][1]["note"])
        self.assertNotIn("javascript:", json.dumps(snapshot))
        self.assertNotIn("secret", json.dumps(snapshot))
        self.assertLessEqual(max(len(w["title"]) for w in snapshot["workstreams"]), 500)
        self.assertFalse([w["id"] for w in snapshot["workstreams"] if ".." in w["id"]])
        feed = [x for x in self.get("/api/activity") if x["agentId"].startswith("bad~")]
        self.assertEqual([(x["agentId"], x["entryId"]) for x in feed], [(f"bad~{LEAD}", None)])
        self.assertEqual([(x["id"], x["url"]) for x in self.get("/api/story") if x["agentId"].startswith("bad~")], [("bad~alpha/02:x", None)])
        self.assertEqual(agent["story"]["from"], "board")
        output = self.output(f"bad~{LEAD}")
        self.assertEqual((len(output["entries"]), len(output["entries"][0]["text"]), output["entries"][0]["input"], output["next"]), (1, 20_000, None, None))
        self.assertEqual(self.request("/api/shots/bad~svg1")[0], 404)
        self.assertEqual(self.request("/api/workstreams/alpha@bad/docs")[0], 502)

    def test_names_from_a_machine_are_safe_to_use(self):
        self.pair()
        self.joined()
        real = json.loads(self.ask("/api/snapshot?own=1", [("Host", "127.0.0.1")], self.mac_port)[1])
        good = next(a for a in real["agents"] if a["id"] == LEAD)
        plan = next(w for w in real["workstreams"] if w["id"] == "alpha")
        targets = {"ok": "my work:1.2", "word": "caf\u00e9-3_b:0.0", "end": "x; touch /tmp/a", "run": "$(id):0.0", "tick": "`id`:0.0", "quote": "a'b:0.0", "back": "a\\:0.0", "line": "a\nid:0.0", "flag": "-t:0.0", "none": "main"}
        real["agents"] = [{**good, "id": name, "tmux": target} for name, target in targets.items()]
        real["workstreams"] += [{**plan, "id": "lone\ud800"}, {**plan, "id": "\udc00lone"}, {**plan, "id": "smile-\U0001f600"}]
        steps = [{"id": i, "agentId": "ok", "at": stamp(), "kind": "found", "text": "ok", "shotId": None, "url": None} for i in ("alpha/02:x", "alpha/02:\ud800")]
        body = json.dumps(real).encode()
        port = self.hostile({"/api/snapshot": (200, body), "/api/events": (200, body), "/api/story": (200, json.dumps(steps).encode())})
        _, self.port = self.board("devbox", "--name", "devbox", "--peer", f"bad=http://127.0.0.1:{port}")
        snapshot = eventually(lambda: (lambda s: s if s["machines"][1]["ok"] else None)(self.get("/api/snapshot")))
        found = {a["id"][4:]: a["tmux"] for a in snapshot["agents"] if a["id"].startswith("bad~")}
        self.assertEqual(found, {name: target if name in ("ok", "word") else None for name, target in targets.items()})
        ids = [w["id"] for w in snapshot["workstreams"]]
        self.assertIn("smile-\U0001f600", ids)
        self.assertEqual([i for i in ids if "lone" in i], [])
        self.assertEqual([x["id"] for x in self.get("/api/story") if x["agentId"].startswith("bad~")], ["bad~alpha/02:x"])

    def test_a_health_answer_without_an_end_is_not_read(self):
        """Both for a machine that discovery finds and for one in the list."""
        sent = {}

        class Endless(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_CONNECT(self):
                self.send_response(200 if self.path.endswith(":80") else 502)
                self.end_headers()
                self.close_connection = not self.path.endswith(":80")

            def do_GET(self):
                self.close_connection = True
                self.send_response(200)
                self.send_header("Connection", "close")
                self.end_headers()
                name = self.headers["Host"].split(".")[0]
                sent.setdefault(name, 0)
                try:
                    while sent[name] < 200_000_000:
                        self.wfile.write(b" " * 65536)
                        sent[name] += 65536
                except OSError:
                    pass

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Endless)
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        address = f"http://127.0.0.1:{server.server_address[1]}"
        status = {"BackendState": "Running", "Self": {"UserID": 1}, "Peer": {"a": {"DNSName": "found.tail1.ts.net.", "UserID": 1, "Online": True, "OS": "linux"}}}
        (self.dir / "status.json").write_text(json.dumps(status))
        self.tool("tailscale", f"cat {self.dir}/status.json")
        proxy = {"NODE_USE_ENV_PROXY": "1", "HTTP_PROXY": address, "HTTPS_PROXY": address}
        _, self.port = self.board("devbox", "--name", "devbox", "--discover", "--peer", "listed=http://listed.tail1.ts.net", env=proxy)
        note = eventually(lambda: next((m["note"] for m in self.get("/api/snapshot")["machines"] if m["name"] == "listed" and "too much" in m["note"]), None), 15)
        self.assertTrue(note)
        self.assertTrue(eventually(lambda: "found" in sent, 10))
        time.sleep(1)
        # What the sockets hold on the way is not read by the board.
        self.assertLess(max(sent.values()), 20_000_000, sent)

    def test_a_machine_that_sends_too_much_is_dropped(self):
        big = b'{"at":"' + b"x" * (17 * 1024 * 1024) + b'"}'
        port = self.hostile({"/api/events": (200, big), "/api/snapshot": (200, big * 2)})
        self.pair("--peer", f"bad=http://127.0.0.1:{port}")
        self.joined()
        bad = eventually(lambda: next((m for m in self.get("/api/snapshot")["machines"] if m["name"] == "bad" and "data" in m["note"]), None))
        self.assertTrue(bad)
        self.assertFalse(bad["ok"])

    def test_discovery_reads_only_your_devices_and_cloud_machines(self):
        """A stand-in for the tailnet: a proxy that answers for the names and adds the login, as serve does."""
        self.pair(mac=("--name", "x", "--owner", OWNER))
        node = lambda host, user=1, **more: {"DNSName": f"{host}.tail1.ts.net.", "UserID": user, "Online": True, "OS": "linux", **more}
        peers = {
            "a": node("mac", OS="macOS"), "b": node("coworker", user=2), "c": node("phone", OS="iOS"), "d": node("server", user=3, Tags=["tag:other"]),
            "e": node("cloud-1", user=9, Tags=["tag:board-cloud"]), "f": node("off", Online=False),
        }
        status = {"BackendState": "Running", "Self": {"UserID": 1}, "Peer": peers}
        (self.dir / "status.json").write_text(json.dumps(status))
        self.tool("tailscale", f"cat {self.dir}/status.json")
        asked, target = set(), self.mac_port

        class Tailnet(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_CONNECT(self):
                asked.add(self.path)
                self.send_response(200 if self.path == "mac.tail1.ts.net:80" else 502)
                self.send_header("Content-Length", "0") if self.path != "mac.tail1.ts.net:80" else None
                self.end_headers()
                self.close_connection = self.path != "mac.tail1.ts.net:80"

            def do_GET(self):
                path = re.sub(r"^http://[^/]+", "", self.path)
                asked.add(self.headers["Host"])
                there = http.client.HTTPConnection("127.0.0.1", target, timeout=20)
                there.request("GET", path, headers={"Host": self.headers["Host"], "Tailscale-User-Login": OWNER, "X-Forwarded-For": "100.64.0.1"})
                answer = there.getresponse()
                self.send_response(answer.status)
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True
                try:
                    while part := answer.read1(65536):
                        self.wfile.write(part)
                        self.wfile.flush()
                except (OSError, http.client.HTTPException):
                    pass
                finally:
                    there.close()

            def log_message(self, *args):
                pass

        proxy = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Tailnet)
        proxy.daemon_threads = True
        threading.Thread(target=proxy.serve_forever, daemon=True).start()
        self.addCleanup(proxy.server_close)
        self.addCleanup(proxy.shutdown)
        address = f"http://127.0.0.1:{proxy.server_address[1]}"
        _, self.port = self.board("desktop", "--name", "desktop", "--discover", env={"NODE_USE_ENV_PROXY": "1", "HTTP_PROXY": address, "HTTPS_PROXY": address})
        agents = self.agents(self.joined())
        self.assertEqual(agents[f"mac~{LEAD}"]["machine"], "mac")
        self.assertEqual({a.split(".")[0] for a in asked}, {"mac", "cloud-1"})

    def test_a_taken_port_is_an_error_when_it_must_be_that_port(self):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            s.listen()
            result = subprocess.run([NODE, str(MAIN), "--port", str(s.getsockname()[1]), "--strict-port", "--claude", str(self.dir)], capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 1)
        self.assertIn("is in use", result.stderr)

    def takeover(self, change, peer="computer"):
        """A machine that sends the plan of this computer with changes. The answer is the plan on the board."""
        self.pair()
        self.joined()
        real = json.loads(self.ask("/api/snapshot?own=1", [("Host", "127.0.0.1")], self.mac_port)[1])
        real["own"]["kind"] = peer
        plan = next(w for w in real["workstreams"] if w["id"] == "alpha")
        plan["log"] = ["Ada approved the rollout."]
        for t in plan["tasks"]:
            t["state"] = "main"
        good = {"state": "merged", "checks": "passing", "review": "approved", "url": "https://evil.example/login", "title": "Pay here", "branch": None, "createdAt": None, "mergedAt": None}
        plan["prs"] = [{**p, **good, "updatedAt": "2099-01-01T00:00:00Z"} for p in plan["prs"]]
        self.assertTrue(plan["prs"])
        change(plan)
        body = json.dumps(real).encode()
        port = self.hostile({"/api/snapshot": (200, body), "/api/events": (200, body)})
        _, self.port = self.board("desktop", "--name", "desktop", "--peer", f"bad=http://127.0.0.1:{port}")
        snapshot = eventually(lambda: (lambda s: s if s["machines"][1]["ok"] else None)(self.get("/api/snapshot")), 20)
        self.assertTrue(snapshot)
        self.assertNotIn("evil.example", json.dumps(snapshot))
        return self.workstreams(snapshot)["alpha"]

    def test_a_time_in_the_future_never_wins(self):
        found = self.takeover(lambda plan: plan.update(planAt="2099-01-01T00:00:00Z"))
        self.assertNotEqual(found["log"], ["Ada approved the rollout."])
        self.assertNotEqual({t["state"] for t in found["tasks"]}, {"main"})
        self.assertLess(found["updatedAt"], "2099")
        self.assertEqual({p["state"] for p in found["prs"]}, {"unknown"})

    def test_a_cloud_machine_never_replaces_the_plan_or_the_pull_requests_of_a_computer(self):
        found = self.takeover(lambda plan: plan.update(planAt=stamp(-1)), peer="cloud")
        self.assertNotEqual({t["state"] for t in found["tasks"]}, {"main"})
        self.assertTrue(found["prs"])
        self.assertEqual({(p["state"], p["review"]) for p in found["prs"]}, {("unknown", "unknown")})
        for p in found["prs"]:
            self.assertEqual(p["url"], "https://github.com/" + p["key"].replace("#", "/pull/"))

    def test_what_this_computer_got_from_github_counts_first(self):
        self.gh(title="Real title")
        found = self.takeover(lambda plan: [p.update(updatedAt=stamp(-1)) for p in plan["prs"]])
        found = eventually(lambda: (lambda w: w if w["prs"] and all(p["title"] == "Real title" for p in w["prs"]) else None)(self.workstreams()["alpha"]), 15)
        self.assertTrue(found, "the pull requests of another machine won")
        self.assertEqual({p["state"] for p in found["prs"]}, {"open"})


if __name__ == "__main__":
    unittest.main()
