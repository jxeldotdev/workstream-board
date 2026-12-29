import base64
import hashlib
import json
import socket
import threading
import time
import unittest

from .case import LEAD, BoardCase, LiveSocket, Stream, frame, stamp
from .machines_case import OWNER, WORKER, Hostile, MachinesCase, eventually

NAME = ("Host", "desktop.tail1.ts.net:8443")
LOGIN = ("Tailscale-User-Login", OWNER)


class SocketSpec(BoardCase):
    """The live connection of a page: what goes over it, and who may open it."""

    def test_a_page_gets_everything_once_and_then_only_what_changed(self):
        self.start()
        page = LiveSocket(self.port)
        self.addCleanup(page.close)
        first = page.read()
        self.assertEqual((page.status, first["event"]), (101, "snapshot"))
        whole = len(json.dumps(first))
        self.append(self.lead, self.says("The doors open."))
        while (message := page.read())["event"] != "diff" or "The doors open." not in json.dumps(message):
            pass
        self.assertLess(len(json.dumps(message)), whole / 5)

    def test_the_diffs_give_what_the_address_of_the_snapshot_gives(self):
        state = self.plans / "alpha/STATE.md"
        self.start()
        stream = self.stream()
        self.assertIsNotNone(stream.wait(lambda s: True, 5))
        for n in range(6):
            self.append(self.lead, self.says(f"Line {n}."))
            state.write_text(state.read_text().replace("# ", f"# {n} ", 1))
            self.session(f"new-{n}", self.user("Start here"))
            self.assertIsNotNone(stream.wait(lambda s: f"new-{n}" in self.agents(s) and self.agents(s)[LEAD]["now"]["detail"] == f"Line {n}.", 5))
        def same():
            whole = self.get("/api/snapshot")
            for w in whole["workstreams"]:
                w["log"] = w["log"][:5]
            return {**stream.now, "at": ""} == {**whole, "at": ""}
        self.assertTrue(eventually(same, 10))
        self.assertEqual(stream.events.count("snapshot"), 1)

    def test_only_the_first_lines_of_a_long_log_are_sent(self):
        state = self.plans / "alpha/STATE.md"
        lines = "".join(f"- Entry {n}.\n" for n in range(30))
        state.write_text(state.read_text().replace("Second entry.", f"Second entry.\n{lines}", 1))
        self.start()
        log = self.workstreams()["alpha"]["log"]
        self.assertGreater(len(log), 5)
        sent = self.stream().wait(lambda s: True, 5)
        self.assertEqual(self.workstreams(sent)["alpha"]["log"], log[:5])

    def test_a_page_that_comes_back_starts_with_everything(self):
        self.start()
        first = self.stream()
        self.assertIsNotNone(first.wait(lambda s: True, 5))
        first.close()
        self.append(self.lead, self.says("While nobody looked."))
        again = self.stream()
        self.assertIsNotNone(again.wait(lambda s: self.agents(s)[LEAD]["now"]["detail"] == "While nobody looked.", 5))
        self.assertEqual(again.events[0], "snapshot")

    def opens(self, *headers, path="/api/live"):
        page = LiveSocket(self.port, headers, path)
        page.close()
        return page.status

    def test_another_website_cannot_open_it(self):
        self.start("--owner", OWNER)
        local = ("Host", f"127.0.0.1:{self.port}")
        for origin in ("https://evil.example", "http://127.0.0.1:1", f"http://localhost:{self.port}", "http://127.0.0.1", "null", "", "file://", f"http://127.0.0.1:{self.port}.evil.example", f"ftp://127.0.0.1:{self.port}"):
            for path in ("/api/live", "/api/live?own=1"):
                self.assertEqual(self.opens(local, ("Origin", origin), path=path), 403, origin)
        for site in ("cross-site", "same-site"):
            self.assertEqual(self.opens(local, ("Sec-Fetch-Site", site)), 403)
        self.assertEqual(self.opens(NAME, LOGIN, ("Origin", "https://other.tail1.ts.net:8443")), 403)
        self.assertEqual(self.opens(NAME, LOGIN, ("Origin", "https://desktop.tail1.ts.net")), 403)
        for good in ((local,), (local, ("Origin", f"http://127.0.0.1:{self.port}"), ("Sec-Fetch-Site", "same-origin")), (NAME, LOGIN, ("Origin", "https://desktop.tail1.ts.net:8443")),
                     (("Host", "desktop.tail1.ts.net"), LOGIN, ("Origin", "https://desktop.tail1.ts.net"))):
            self.assertEqual(self.opens(*good), 101, good)

    def test_only_the_owner_can_open_it_through_tailscale(self):
        self.start("--owner", OWNER)
        through = ("X-Forwarded-For", "100.64.0.9")
        for bad in ([NAME], [NAME, ("Tailscale-User-Login", "other@example.com")], [NAME, ("Tailscale-User-Login", "")], [NAME, LOGIN, LOGIN], [NAME, LOGIN, ("Tailscale-Funnel-Request", "?1")],
                    [("Host", "evil.example.com"), LOGIN], [("Host", "localhost"), through], [("Host", "localhost"), through, ("Tailscale-User-Login", "other@example.com")]):
            for path in ("/api/live", "/api/live?own=1"):
                self.assertEqual(self.opens(*bad, path=path), 403, bad)
        self.assertEqual(self.opens(NAME, LOGIN, through), 101)

    def test_without_an_owner_no_tailnet_name_can_open_it(self):
        self.start()
        self.assertEqual(self.opens(NAME, LOGIN), 403)

    def test_other_addresses_and_plain_requests_get_an_error(self):
        self.start()
        self.assertEqual(self.opens(path="/api/snapshot"), 404)
        self.assertEqual(self.request("/api/live")[0], 426)
        self.assertEqual(self.request("/api/events")[0], 404)

    def test_a_reader_that_talks_is_ended_and_the_others_go_on(self):
        self.start()
        stream = self.stream()
        self.assertIsNotNone(stream.wait(lambda s: True, 5))
        for text, code in (("hello", 1008), ("x" * 5000, 1009)):
            page = LiveSocket(self.port)
            self.addCleanup(page.close)
            page.say(text)
            while isinstance(got := page.read(), dict):
                pass
            self.assertEqual(got, code)
        self.append(self.lead, self.says("Still here."))
        self.assertIsNotNone(stream.wait(lambda s: self.agents(s)[LEAD]["now"]["detail"] == "Still here.", 3))

    def test_the_policy_of_the_page_names_the_address_of_the_socket(self):
        self.start("--owner", OWNER)
        policy = lambda host, *more: self.policy([("Host", host), *more])
        self.assertIn(f"connect-src 'self' ws://localhost:{self.port} wss://localhost:{self.port};", policy(f"localhost:{self.port}"))
        self.assertIn("connect-src 'self' ws://desktop.tail1.ts.net:8443 wss://desktop.tail1.ts.net:8443;", policy(NAME[1], LOGIN))
        self.assertIn("connect-src 'self';", policy("evil.example"))
        self.assertIn("connect-src 'self';", policy("localhost:1 https://evil.example"))

    def policy(self, headers):
        with socket.create_connection(("127.0.0.1", self.port), timeout=10) as s:
            s.sendall("\r\n".join(["GET /api/health HTTP/1.1", "Connection: close", *(f"{k}: {v}" for k, v in headers), "", ""]).encode())
            head = s.makefile("rb").read().split(b"\r\n\r\n")[0].decode()
        return next(line for line in head.splitlines() if line.lower().startswith("content-security-policy:"))


class SocketMachine:
    """A machine that opens the live connection and then sends whatever the test wants."""

    def __init__(self, answers, messages):
        self.answers, self.messages, self.asked = answers, messages, []
        self.listener = socket.create_server(("127.0.0.1", 0))
        self.port = self.listener.getsockname()[1]
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        while True:
            try:
                sock, _ = self.listener.accept()
            except OSError:
                return
            threading.Thread(target=self.answer, args=(sock,), daemon=True).start()

    def answer(self, sock):
        try:
            with sock, sock.makefile("rb") as file:
                path = file.readline().split()[1].decode()
                headers = dict(line.decode().strip().lower().split(": ", 1) if b"key" not in line.lower() else ("key", line.split(b": ")[1].strip()) for line in iter(file.readline, b"\r\n"))
                self.asked.append(path)
                if not path.startswith("/api/live"):
                    body = self.answers.get(path.split("?")[0], b"[]")
                    return sock.sendall(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: %d\r\n\r\n" % len(body) + body)
                accept = base64.b64encode(hashlib.sha1(headers["key"] + b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest())
                sock.sendall(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + b"\r\n\r\n")
                for m in self.messages:
                    sock.sendall(frame(m if isinstance(m, str) else json.dumps(m)))
                file.read(1)
        except (OSError, IndexError):
            pass


class SocketMachinesSpec(MachinesCase):
    """The live connection between two boards."""

    def test_two_boards_use_the_socket_and_send_only_changes(self):
        self.pair()
        self.joined()
        stream = self.stream()
        self.assertIsNotNone(stream.wait(lambda s: WORKER in self.agents(s), 5))
        # What the other board sends to this one.
        own = Stream(self.mac_port, "/api/live?own=1")
        self.addCleanup(own.close)
        first = own.wait(lambda s: True, 5)
        self.assertEqual(({a["machine"] for a in first["agents"]}, first["own"]["kind"]), ({"mac"}, "computer"))
        path = self.dir / f"mac/claude/projects/-work-alpha-app/{LEAD}.jsonl"
        for n in range(3):
            self.append(path, self.says(f"Door {n} opens."))
            for s, agent in ((own, LEAD), (stream, WORKER)):
                self.assertIsNotNone(s.wait(lambda x: (self.agents(x)[agent]["now"] or {}).get("detail") == f"Door {n} opens.", 5))
        self.assertEqual((own.events.count("snapshot"), stream.events.count("snapshot")), (1, 1))

    def test_a_board_from_before_the_socket_can_still_read_this_one(self):
        self.start()
        connection = socket.create_connection(("127.0.0.1", self.port), timeout=10)
        self.addCleanup(connection.close)
        connection.sendall(f"GET /api/events?own=1 HTTP/1.1\r\nHost: 127.0.0.1:{self.port}\r\n\r\n".encode())
        file = connection.makefile("rb")
        self.addCleanup(file.close)
        def snapshot():
            while not file.readline().startswith(b"event: snapshot"):
                pass
            return json.loads(file.readline()[6:])
        self.assertIn("own", snapshot())
        self.append(self.lead, self.says("An old board hears this."))
        while self.agents(snapshot())[LEAD]["now"]["detail"] != "An old board hears this.":
            pass

    def real(self):
        self.pair()
        self.joined()
        return json.loads(self.ask("/api/snapshot?own=1", [("Host", "127.0.0.1")], self.mac_port)[1])

    def read_from(self, port):
        _, self.port = self.board("desktop", "--name", "desktop", "--peer", f"far=http://127.0.0.1:{port}")
        return lambda: self.get("/api/snapshot")["machines"][1]

    def test_this_board_can_still_read_one_from_before_the_socket(self):
        body = json.dumps(self.real()).encode()
        port = self.hostile({"/api/events": (200, body)})
        Hostile.asked.clear()
        far = self.read_from(port)
        self.assertTrue(eventually(lambda: far()["ok"]))
        self.assertIn(f"far~{LEAD}", self.agents())
        live = [p for p in Hostile.asked if p.startswith(("/api/live", "/api/events"))]
        self.assertEqual(live[:2], ["/api/live?own=1", "/api/events?own=1"])

    def machine(self, whole, *messages):
        health = json.dumps({"app": "workstream-board", "pid": 1, "version": "x", "boot": "far-one"}).encode()
        far = SocketMachine({"/api/health": health, "/api/snapshot": json.dumps(whole).encode()}, messages)
        self.addCleanup(far.listener.close)
        return far

    def test_what_a_diff_of_another_machine_brings_is_checked_like_the_rest(self):
        whole = self.real()
        at = next(i for i, a in enumerate(whole["agents"]) if a["id"] == LEAD)
        put = [[0, {**whole["agents"][at], "id": "../../etc"}], [1, {**whole["agents"][at], "id": "added", "url": "javascript:alert(1)", "extra": 1}]]
        patch = {"fields": {"agents": {"items": [[LEAD, {"fields": {"name": {"set": "N" * 5000}, "extra": {"set": 1}}, "gone": []}]], "gone": [], "put": put}, "__proto__": {"set": {"at": 1}}}, "gone": []}
        far = self.machine(whole, {"event": "snapshot", "n": 3, "data": whole}, {"event": "diff", "n": 4, "data": patch})
        self.read_from(far.port)
        found = eventually(lambda: (lambda a: a if "far~added" in a else None)(self.agents()))
        self.assertTrue(found)
        self.assertEqual((found["far~added"]["url"], "extra" in found["far~added"], len(found[f"far~{LEAD}"]["name"])), (None, False, 500))
        self.assertFalse([i for i in found if ".." in i])

    def test_a_gap_or_a_wrong_diff_starts_again_with_a_pause(self):
        whole = self.real()
        start, empty = {"event": "snapshot", "n": 1, "data": whole}, {"fields": {}, "gone": []}
        twice = {"fields": {"agents": {"items": [], "gone": [], "put": [], "order": [0, [LEAD] * 500]}}, "gone": []}
        for bad in ({"event": "diff", "n": 3, "data": empty}, {"event": "diff", "n": 2, "data": twice}, {"event": "diff", "n": 2, "data": None}, "{", "null"):
            far = self.machine(whole, start, bad)
            look = self.read_from(far.port)
            self.assertTrue(eventually(lambda: "not valid" in look()["note"]), bad)
            time.sleep(1.5)
            self.assertLess(sum(p.startswith("/api/live") for p in far.asked), 6, bad)

    def test_many_small_diffs_of_a_large_board_do_not_stop_this_one(self):
        whole = self.real()
        agent = next(a for a in whole["agents"] if a["id"] == LEAD)
        whole["agents"] = [{**agent, "id": f"agent-{n}", "question": "x" * 2000} for n in range(1500)]
        diffs = [json.dumps({"event": "diff", "n": n + 2, "data": {"fields": {"at": {"set": stamp()}}, "gone": []}}) for n in range(3000)]
        far = self.machine(whole, {"event": "snapshot", "n": 1, "data": whole}, *diffs)
        look = self.read_from(far.port)
        look()  # somebody looks, so the board opens the live connection
        slowest = 0
        for _ in range(40):
            begin = time.monotonic()
            self.request("/api/health")
            slowest = max(slowest, time.monotonic() - begin)
            time.sleep(0.1)
        self.assertTrue(look()["ok"])
        self.assertIn("/api/live?own=1", far.asked)
        self.assertLess(slowest, 3)

    def test_a_message_that_is_too_large_is_dropped(self):
        far = self.machine(self.real(), '{"event":"snapshot","n":1,"data":"' + "x" * (17 * 1024 * 1024) + '"}')
        look = self.read_from(far.port)
        self.assertTrue(eventually(lambda: "too much data" in look()["note"], 10))


if __name__ == "__main__":
    unittest.main()
