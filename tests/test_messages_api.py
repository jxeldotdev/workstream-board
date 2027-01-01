"""The messages over HTTP: what the page reads and writes, and who cannot."""
import http.client
import json
import random
import socket
import subprocess
import sys
import threading
import time
import unittest

from . import test_service
from .case import MAIN, NODE, BoardCase, LiveSocket
from .machines_case import OWNER, eventually
from .test_messages_store import HEAD

TAILNET = [("Host", "desktop.tail1.ts.net"), ("Tailscale-User-Login", OWNER), ("X-Forwarded-For", "100.64.0.9")]
SECRET = "ghp_" + "a1B2c3D4e5F6g7H8i9J0"
PASSWORDS = [  # addresses with a password in them, as a person would write it
    "postgres://ada:hunter22/x@db/board", "postgres://ada:x#hunter22@db/board", "postgres://ada:x?hunter22@db/board", "postgres://ada:x@hunter22@db/board", "postgres://:hunter22@db/board",
    "postgres://ada%3Ahunter22@db/board", "postgres://ada%40example.com:hunter22@db/board", "postgres://ada:hunter22%zz@db/board", "postgres://db/board?pass%77ord=hunter22",
    "s3://bucket/x?region=eu-west-1&endpoint=https://ada:hunter22@s3.example", "s3://bucket/x?endpoint=https%3A%2F%2Fada%3Ahunter22%40s3.example", "s3://bucket/x?endpoint=https%253A%252F%252Fada%253Ahunter22%2540s3.example",
]


def new_id():
    return "01" + "".join(random.choices("0123456789ABCDEFGHJKMNPQRSTVWXYZ", k=24))


class MessagesCase(BoardCase):
    def setUp(self):
        super().setUp()
        self.file = self.dir / ".local/state/workstream-board/messages.db"

    def other(self, script):
        """Another process that writes to the store, as `msg` does."""
        return self.node(HEAD + f"const store = await openStore({json.dumps(f'sqlite:{self.file}')});\n{script}\nawait store.close();")

    def begin(self, waits="null"):
        """A thread with a decision that another process wrote."""
        return self.other(f"const t = thread(), d = ask(t, bob, 'Pick a map', {waits}); await store.append(t); await store.append(d); print({{ t: t.id, d: d.id }});")

    def stored(self):
        return self.other("print((await store.since(null)).events);")

    def call(self, method="GET", path="/api/messages", headers=(), body=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        self.addCleanup(connection.close)
        connection.putrequest(method, path, skip_host=True)
        for name, value in headers:
            connection.putheader(name, value)
        if body is not None:
            connection.putheader("Content-Length", str(len(body)))
        connection.endheaders(body)
        response = connection.getresponse()
        return response.status, json.loads(response.read())

    def page(self, **changes):
        """The headers that the page of this board sends. None leaves one out."""
        here = f"127.0.0.1:{self.port}"
        headers = {"Host": here, "Origin": f"http://{here}", "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json", "X-Board-Token": self.token(), **{k.replace("_", "-"): v for k, v in changes.items()}}
        return [(k, v) for k, v in headers.items() if v is not None]

    def token(self):
        return self.get("/api/messages")["token"]

    def post(self, body, headers=None):
        """Sends it as the page does, which gives each message an id of its own."""
        if isinstance(body, dict) and body.get("type") == "message":
            body = {"id": new_id(), **body}
        return self.call("POST", headers=headers or self.page(), body=body if isinstance(body, bytes) else json.dumps(body).encode())


class MessagesSpec(MessagesCase):
    def test_an_answer_reaches_the_store_and_only_the_first_counts(self):
        self.start("--owner", OWNER)
        self.assertEqual({k: v for k, v in self.get("/api/messages").items() if k != "token"}, {"events": [], "cursor": None})
        ids = self.begin()
        first = self.get("/api/messages")
        self.assertEqual([e["type"] for e in first["events"]], ["thread", "decision"])
        answer = {"type": "answer", "thread": ids["t"], "decision": ids["d"], "key": "b", "text": " Lines are small.\r\n"}
        status, body = self.post(answer)
        self.assertEqual(status, 201, body)
        event = body["event"]
        self.assertEqual({k: event[k] for k in ("type", "thread", "by", "decision", "key", "text", "via")}, {
            "type": "answer", "thread": ids["t"], "by": {"kind": "person", "name": "ada"}, "decision": ids["d"], "key": "b", "text": "Lines are small.", "via": "this computer"})
        self.assertEqual(self.stored()[-1], event)
        self.assertEqual(self.get(f"/api/messages?since={first['cursor']}")["events"], [event])
        # The same answer again, as a replay would send it, and another one.
        for again in (answer, {**answer, "key": "a"}, {**answer, "key": None, "text": "Neither"}):
            self.assertEqual(self.post(again)[0], 409)
        self.assertEqual(len(self.stored()), 3)

    def test_two_devices_that_answer_at_once_give_one_answer(self):
        self.start()
        ids, headers, got = self.begin(), self.page(), []
        answer = lambda key: got.append(self.post({"type": "answer", "thread": ids["t"], "decision": ids["d"], "key": key, "text": ""}, headers)[0])
        threads = [threading.Thread(target=answer, args=(k,)) for k in "abababab"]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(sorted(got), [201] + [409] * 7)
        self.assertEqual([e["type"] for e in self.stored()], ["thread", "decision", "answer"])

    def test_a_withdrawn_decision_takes_no_answer(self):
        self.start()
        ids = self.begin()
        self.get("/api/messages")
        self.other(f"const events = (await store.since(null)).events; await store.append(withdraw(events[1])); print(1);")
        self.assertEqual(self.post({"type": "answer", "thread": ids["t"], "decision": ids["d"], "key": "a", "text": ""})[0], 409)

    def test_a_message_and_what_was_read_are_kept_as_text_without_secrets(self):
        self.start()
        ids = self.begin()
        html = "<img src=x onerror=alert(1)> <script>alert(1)</script>"
        status, body = self.post({"type": "message", "thread": ids["t"], "text": f"{html}\x1b[2J\0 \U0001F686\u2028Two"})
        self.assertEqual((status, body["event"]["text"]), (201, f"{html}[2J \U0001F686\nTwo"))
        self.assertEqual(self.post({"type": "read", "thread": ids["t"], "upTo": body["event"]["id"]})[0], 201)
        self.assertEqual([e["type"] for e in self.stored()], ["thread", "decision", "message", "read"])
        raw = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        self.addCleanup(raw.close)
        raw.request("GET", "/api/messages")
        headers = raw.getresponse().headers
        self.assertEqual((headers["Content-Type"], headers["X-Content-Type-Options"], headers["Cache-Control"]), ("application/json; charset=utf-8", "nosniff", "no-store"))
        self.assertIsNone(headers["Access-Control-Allow-Origin"])

    def test_words_that_look_like_a_secret_are_refused_and_never_changed(self):
        self.start()
        ids = self.begin()
        message = {"type": "message", "thread": ids["t"]}
        answer = {"type": "answer", "thread": ids["t"], "decision": ids["d"], "key": "a"}
        cases = {
            f"Use {SECRET} for it": SECRET[:12],
            "Authorization: only admins may delete": "Authorization: only admins may delete",
            "Please keep the password: optional": "password: optional",
            f"First [hidden] and then {SECRET}": SECRET[:12],
            "The rest is good.\ntoken: [abcdefgh1, abcdefgh2] and more": "token: [abcdefgh1",
        }
        for text, part in cases.items():
            for body in ({**message, "text": text}, {**answer, "text": text}, {**answer, "key": None, "text": text}):
                with self.subTest(body):
                    status, got = self.post(body)
                    self.assertEqual(status, 400, got)
                    self.assertIn(part, got["error"])
                    self.assertIn("looks like a secret", got["error"])
                    self.assertNotIn("The rest is good", got["error"])
        self.assertEqual(len(self.stored()), 2)
        # The question is still open, and ordinary words stay as they are.
        for text in ("Use basic authentication for now", "Use Basic Authentication.", "The bearer authentication-header stays", "It says [hidden] there"):
            self.assertEqual(self.post({**message, "text": text})[1]["event"]["text"], text)
        self.assertEqual(self.post({**answer, "text": "Use basic authentication for now"})[0], 201)

    def test_a_message_that_is_sent_again_is_kept_once(self):
        server = self.start()
        ids = self.begin()
        message = {"type": "message", "id": new_id(), "thread": ids["t"], "text": "Good."}
        headers, got = self.page(), []
        threads = [threading.Thread(target=lambda: got.append(self.post(message, headers))) for _ in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual({(status, json.dumps(body)) for status, body in got}, {(201, json.dumps(got[0][1]))}, got)
        self.assertEqual(self.post({**message, "text": "Bad."})[0], 400)
        # Also after the board started again.
        server.kill()
        server.wait()
        self.start()
        self.assertEqual(self.post(message), got[0])
        self.assertEqual([e["type"] for e in self.stored()], ["thread", "decision", "message"])
        # The same words in another message are another message.
        self.assertEqual(self.post({**message, "id": new_id()})[0], 201)
        self.assertEqual(len(self.stored()), 4)

    def test_who_cannot_write(self):
        self.start("--owner", OWNER)
        ids = self.begin()
        body = {"type": "answer", "thread": ids["t"], "decision": ids["d"], "key": "a", "text": ""}
        port, token = self.port, self.token()
        far = [("Origin", "https://desktop.tail1.ts.net"), ("Content-Type", "application/json"), ("X-Board-Token", token)]
        near = [("Origin", f"http://localhost:{port}"), ("Content-Type", "application/json"), ("X-Board-Token", token)]
        refused = {
            "another website": (403, self.page(Origin="https://evil.example")),
            "another website in an old browser": (403, self.page(Origin="https://evil.example", Sec_Fetch_Site=None)),
            "another program's page on this computer": (403, self.page(Origin="http://127.0.0.1:5173", Sec_Fetch_Site="same-site")),
            "the same without the browser's note": (403, self.page(Origin="http://127.0.0.1:5173", Sec_Fetch_Site=None)),
            "a page in a sandbox": (403, self.page(Origin="null")),
            "a name that starts like this one": (403, self.page(Origin=f"http://127.0.0.1:{port}.evil.example")),
            "no origin": (403, self.page(Origin=None)),
            "a browser that says cross-site": (403, self.page(Sec_Fetch_Site="cross-site")),
            "a click from outside": (403, self.page(Sec_Fetch_Site="none")),
            "a name that now points here": (403, self.page(Host=f"evil.example:{port}", Origin=f"http://evil.example:{port}")),
            "no token": (403, self.page(X_Board_Token=None)),
            "an empty token": (403, self.page(X_Board_Token="")),
            "a wrong token": (403, self.page(X_Board_Token="A" * len(token))),
            "a part of the token": (403, self.page(X_Board_Token=token[:-1])),
            "two tokens": (403, [*self.page(), ("X-Board-Token", "x")]),
            "a form": (415, self.page(Content_Type="text/plain")),
            "a form with JSON in its name": (415, self.page(Content_Type="text/plain; application/json")),
            "no content type": (415, self.page(Content_Type=None)),
            "another login": (403, [TAILNET[0], ("Tailscale-User-Login", "eve@example.com"), TAILNET[2], *far]),
            "a device without a login": (403, [TAILNET[0], TAILNET[2], *far]),
            "two logins": (403, [*TAILNET, ("Tailscale-User-Login", OWNER), *far]),
            "a device that asks for localhost": (403, [("Host", f"localhost:{port}"), TAILNET[2], *near]),
            "the open internet": (403, [*TAILNET, ("Tailscale-Funnel-Request", "?1"), *far]),
        }
        for name, (status, headers) in refused.items():
            self.assertEqual(self.post(body, headers)[0], status, name)
        # A page of another website cannot get the token either.
        for headers in ([("Host", f"127.0.0.1:{port}"), ("Origin", "https://evil.example")], [("Host", f"127.0.0.1:{port}"), ("Sec-Fetch-Site", "cross-site")], [("Host", "evil.example")], TAILNET[:1]):
            status, answer = self.call(headers=headers)
            self.assertEqual((status, "token" in answer), (403, False), headers)
        for method in ("PUT", "DELETE", "OPTIONS", "PATCH"):
            self.assertEqual(self.call(method, headers=self.page())[0], 405, method)
        self.assertEqual(self.call("POST", "/api/snapshot", self.page(), b"{}")[0], 405)
        self.assertEqual(len(self.stored()), 2)
        # The owner's phone can, and the answer says how it came in.
        status, answer = self.post(body, [*TAILNET, *far])
        self.assertEqual((status, answer.get("event", {}).get("via")), (201, "tailnet"), answer)

    def test_a_token_ends_with_its_board(self):
        server = self.start()
        ids = self.begin()
        old = self.token()
        server.kill()
        server.wait()
        self.start()
        self.assertEqual(self.post({"type": "message", "thread": ids["t"], "text": "Hi"}, self.page(X_Board_Token=old))[0], 403)

    def test_a_body_that_is_not_right(self):
        self.start()
        ids = self.begin()
        more = self.other("const t = thread(); await store.append(t); print({ t: t.id });")
        message = {"type": "message", "thread": ids["t"], "text": "Hello"}
        answer = {"type": "answer", "thread": ids["t"], "decision": ids["d"], "key": "a", "text": ""}
        bot = {"kind": "agent", "name": "bob", "session": None, "machine": "laptop"}
        wrong = {
            "an author": (400, {**message, "by": bot}), "a person": (400, {**message, "by": {"kind": "person", "name": "Eve"}}), "a way in": (400, {**answer, "via": "tailnet"}),
            "the id of another item": (400, {**message, "id": ids["t"]}), "an id that is none": (400, {**message, "id": "x"}), "a number as id": (400, {**message, "id": 5}),
            "a message without an id": (400, json.dumps(message).encode()), "an id for an answer": (400, {**answer, "id": new_id()}), "a time": (400, {**message, "at": "2020-01-01T00:00:00Z"}),
            "a prototype": (400, json.dumps(message)[:-1].encode() + b', "__proto__": {"by": 1}}'),
            "a prototype as its type": (400, {**message, "type": "constructor"}),
            "a thread": (400, {"type": "thread", "title": "x", "plan": None, "ticket": None}), "a withdrawal": (400, {"type": "withdrawn", "thread": ids["t"], "decision": ids["d"], "why": "x"}),
            "no text": (400, {"type": "message", "thread": ids["t"]}), "an empty text": (400, {**message, "text": " \n\0"}), "a number": (400, {**message, "text": 5}), "a list as text": (400, {**message, "text": ["x"]}),
            "an answer without words": (400, {**answer, "key": None}), "no such option": (400, {**answer, "key": "z"}), "a key from the prototype": (400, {**answer, "key": "length"}),
            "no such thread": (404, {**message, "thread": "x"}), "no such decision": (404, {**answer, "decision": "x"}), "a decision of another thread": (404, {**answer, "thread": more["t"]}),
            "a thread as decision": (404, {**answer, "decision": ids["t"]}), "read of another thread": (404, {"type": "read", "thread": more["t"], "upTo": ids["d"]}),
            "a list": (400, [message]), "nothing": (400, b""), "null": (400, b"null"), "half": (400, b'{"type":'), "bytes that are no text": (400, b'{"type":"message","thread":"x","text":"\xff"}'),
            "a long text": (413, {**message, "text": "x" * 20_001}), "a large body": (413, b" " * 200_000), "a body of many megabytes": (413, b" " * 900_000),
        }
        for name, (status, body) in wrong.items():
            got = self.post(body)
            self.assertEqual(got[0], status, (name, got))
            self.assertIn("error", got[1])
        self.assertEqual(len(self.stored()), 3)
        self.assertEqual(self.post({**message, "text": "\U0001F686" * 10_000})[0], 201)

    def test_a_body_without_an_end_is_cut_off(self):
        self.start()
        head = "".join(f"{k}: {v}\r\n" for k, v in self.page())
        with socket.create_connection(("127.0.0.1", self.port), timeout=20) as s:
            s.sendall(f"POST /api/messages HTTP/1.1\r\n{head}Transfer-Encoding: chunked\r\n\r\n".encode())
            sent = 0
            try:
                while sent < 64 * 1024 * 1024:
                    s.sendall(b"10000\r\n" + b" " * 65536 + b"\r\n")
                    sent += 65536
            except OSError:
                pass
        self.assertLess(sent, 32 * 1024 * 1024)
        self.assertEqual(self.request("/api/messages")[0], 200)

    def test_an_open_page_hears_of_news_from_another_process(self):
        self.start()
        page = LiveSocket(self.port)
        board = LiveSocket(self.port, path="/api/live?own=1")
        self.addCleanup(page.close)
        self.addCleanup(board.close)
        heard, others = [], []

        def listen(source, out):
            try:
                while isinstance(message := source.read(), dict):
                    out.append((message, time.monotonic()))
            except (OSError, ValueError):
                pass

        for args in ((page, heard), (board, others)):
            threading.Thread(target=listen, args=args, daemon=True).start()
        self.assertTrue(eventually(lambda: heard and others))
        news = lambda: [(m, at) for m, at in heard if m["event"] == "messages"]
        ids = self.other("const t = thread(); await store.append(t); print({ t: t.id, at: Date.now() });")
        began = time.monotonic()
        self.assertTrue(eventually(news))
        self.assertLess(news()[0][1] - began, 2)
        self.assertEqual(news()[0][0], {"event": "messages", "data": []})
        self.assertEqual([e["id"] for e in self.get("/api/messages")["events"]], [ids["t"]])
        count = len(news())
        self.assertEqual(self.post({"type": "message", "thread": ids["t"], "text": "Hello"})[0], 201)
        self.assertTrue(eventually(lambda: len(news()) > count))
        self.assertFalse([m for m, _ in others if m["event"] == "messages"], "another board gets no messages")

    def test_a_store_that_is_down_is_told_and_the_board_goes_on(self):
        self.file.mkdir(parents=True)
        server = self.start()
        for _ in range(2):
            status, _, body = self.request("/api/messages")
            self.assertEqual((status, json.loads(body)), (503, {"error": "The board cannot reach its messages. Its log says why."}))
        self.assertEqual(self.request("/api/snapshot")[0], 200)
        page = LiveSocket(self.port)
        self.addCleanup(page.close)
        self.assertEqual(page.read()["event"], "snapshot")
        self.file.rmdir()
        while page.read()["event"] != "messages":  # it came back
            pass
        ids = self.begin()
        self.assertEqual([e["id"] for e in self.get("/api/messages")["events"]], [ids["t"], ids["d"]])
        server.kill()
        log = server.stderr.read()
        self.assertEqual(log.count("the messages do not answer"), 1, log)
        self.assertNotIn(str(self.file), log)

    def test_a_cursor_that_the_store_does_not_know(self):
        self.start()
        self.begin()
        status, _, body = self.request("/api/messages?since=nothing")
        self.assertEqual((status, "error" in json.loads(body)), (410, True))
        self.assertEqual(len(self.get("/api/messages?since=")["events"]), 2)


class AddressSpec(MessagesCase):
    """Which store the board uses."""

    def check(self, *args, env=None):
        result = subprocess.run([NODE, str(MAIN), "--check", *args], env={"HOME": str(self.dir), **(env or {})}, capture_output=True, text=True, timeout=20)
        return result.returncode, result.stderr.split("\n")[0]

    def test_the_flag_comes_before_the_environment_and_the_state_folder(self):
        flag, state = self.dir / "flag.db", self.dir / "other"
        self.more_env = {"BOARD_MESSAGES": f"sqlite:{self.dir / 'env.db'}"}
        for args, file in ((("--messages", f"sqlite:{flag}"), flag), ((), self.dir / "env.db")):
            self.start(*args)
            self.get("/api/messages")
            self.assertTrue(file.exists(), file)
        self.more_env = {}
        self.start("--state", str(state))
        self.get("/api/messages")
        self.assertTrue((state / "messages.db").exists())
        # The address of the last start, which `msg` reads too.
        (state / "messages-address").write_text(f"sqlite:{self.dir / 'saved.db'}\n")
        self.start("--state", str(state))
        self.get("/api/messages")
        self.assertTrue((self.dir / "saved.db").exists())
        self.assertFalse(self.file.exists())

    def test_a_password_in_the_arguments_is_refused_and_not_shown(self):
        for address in ("postgres://ada:hunter22@db/board", "postgres://db/board?user=ada&password=hunter22", "s3://bucket/x?secret=hunter22", "nothing-hunter22", "sqlite:hunter22.db", *PASSWORDS):
            code, line = self.check("--messages", address)
            self.assertEqual(code, 2, address)
            self.assertNotIn("hunter22", line)
        for address in ("postgres://ada@db:5432/board", "s3://bucket/x?region=eu-west-1&endpoint=http://127.0.0.1:9000", "files:~/messages", "sqlite:/a b/messages.db", "sqlite:/a:b@c/messages.db",
                        "postgres://ada%40example.com@db:5432/board", "postgres://db:5432/board?user=ada", "s3://bucket/x?endpoint=https%3A%2F%2Fs3.example:9000"):
            self.assertEqual(self.check("--messages", address)[0], 0, address)
        self.assertEqual(self.check(env={"BOARD_MESSAGES": "postgres://ada:hunter22@db/board"})[0], 0)


@unittest.skipUnless(sys.platform == "linux", "it needs Linux")
class InstallSpec(test_service.ServiceSpec):
    vars().update({name: None for name in dir(test_service.ServiceSpec) if name.startswith("test_")})  # only its tools are used here

    def test_install_keeps_the_address_of_the_messages(self):
        unit = self.home / ".config/systemd/user/workstream-board.service"
        start = self.fake(f"""import shlex
def command():
    text = open({str(unit)!r}).read().replace("%%", "%").replace("$$", "$")
    line = lambda k: next(l for l in text.splitlines() if l.startswith(k))[len(k):]
    return shlex.split(line("ExecStart=")), dict([shlex.split(line("Environment="))[0].split("=", 1)])
""")
        self.tool("systemctl", f"""case "$*" in
  *show*) echo "MainPID=$(cat {self.pidfile} 2>/dev/null || echo 0)" ;;
  *restart*) {start} start ;;
  *stop*) {start} stop ;;
esac""")
        address = f"sqlite:{self.dir}/my messages.db"
        run = lambda *args, **env: self.run_script(*args, "--port", str(self.fixed), **env)
        first = run("install", BOARD_MESSAGES=address)
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertIn(f"--messages {address}", self.command())
        self.port = self.fixed
        self.get("/api/messages")
        self.assertTrue((self.dir / "my messages.db").exists())
        self.assertEqual(run("install").returncode, 0)
        self.assertIn(f"--messages {address}", self.command())
        before = unit.read_text()
        saved = self.home / ".local/state/workstream-board/messages-address"
        for password in ("postgres://ada:hunter22@db/board", PASSWORDS[0], PASSWORDS[1], PASSWORDS[9]):
            for args, env in ((("install",), {"BOARD_MESSAGES": password}), (("install", "--messages", password), {}), (("--no-open", "--messages", password), {})):
                bad = run(*args, **env)
                self.assertEqual((bad.returncode, unit.read_text(), saved.read_text()), (1, before, f"{address}\n"), (args, bad.stderr))
                self.assertNotIn("hunter22", bad.stdout + bad.stderr)
        # A plain start with another address, or an empty one, changes the service too.
        changed = run("--no-open", BOARD_MESSAGES=f"sqlite:{self.dir}/second.db")
        self.assertIn("The options changed", changed.stdout, changed.stderr)
        self.assertIn("second.db", self.command())
        self.assertNotIn("The options changed", run("--no-open").stdout)
        self.assertEqual(run("install", BOARD_MESSAGES="").returncode, 0)
        self.assertIn(f"--messages sqlite:{self.home}/.local/state/workstream-board/messages.db", self.command())
        # The option does the same.
        self.assertEqual(run("install", "--messages", address).returncode, 0)
        self.assertIn(f"--messages {address}", self.command())

    def test_a_plain_start_and_msg_use_the_same_store(self):
        self.tool("systemctl", "exit 1")
        self.addCleanup(self.run_script, "stop")
        self.port = self.fixed
        run = lambda *args, **env: self.run_script("--no-open", "--port", str(self.fixed), *args, **env)
        def told(name):
            """What an agent writes with no address of its own, and whether the board shows it."""
            made = self.run_script("msg", "new", name, "--as", "bob")
            self.assertEqual((made.returncode, made.stderr), (0, ""))
            return made.stdout.strip() in [e["id"] for e in self.get("/api/messages")["events"]]
        first, second = f"sqlite:{self.dir}/first store.db", f"files:{self.dir}/second"
        for args, env in ((("--messages", first), {}), ((), {}), ((), {"BOARD_MESSAGES": second}), ((), {}), (("--messages", first), {"BOARD_MESSAGES": second}), (("--messages", ""), {}), ((), {})):
            with self.subTest(args=args, env=env):
                started = run(*args, **env)
                self.assertEqual(started.returncode, 0, started.stderr)
                self.assertTrue(told("Late trains"))
        self.assertTrue((self.home / ".local/state/workstream-board/messages.db").exists())
        saved = self.home / ".local/state/workstream-board/messages-address"
        for password in (PASSWORDS[0], PASSWORDS[1], PASSWORDS[9]):
            bad = run("--messages", password)
            self.assertEqual((bad.returncode, saved.exists(), "hunter22" in bad.stdout + bad.stderr), (1, False, False), bad.stderr)
        bad = run("--messages", "sqlite:here.db")
        self.assertEqual((bad.returncode, "Nothing was changed" in bad.stderr), (1, True), bad.stderr)
        self.assertTrue(told("Late trains again"))


if __name__ == "__main__":
    unittest.main()
