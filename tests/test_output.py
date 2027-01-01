import http.client
import json
import os
from pathlib import Path
import re
import shutil
import time
import unittest

from .case import BoardCase, LEAD, LONER, MAIN, PNG, ROOT, stamp


class OutputSpec(BoardCase):
    """What leaves the server: output, masking, limits and refusals."""

    def test_images_are_served_by_id_only(self):
        self.start()
        snapshot = self.get("/api/snapshot")
        shots = {s["agentId"]: s for s in snapshot["shots"]}
        plan, agent = shots[None], shots["worker1"]
        self.assertEqual((plan["workstreamId"], plan["taskId"], plan["agentId"]), ("alpha", "alpha/02", None))
        self.assertEqual((agent["workstreamId"], agent["taskId"], agent["agentId"]), ("alpha", "alpha/02", "worker1"))
        status, headers, body = self.request(f"/api/shots/{plan['id']}")
        self.assertEqual((status, headers["Content-Type"], body), (200, "image/png", PNG + b"plan image"))
        status, headers, body = self.request(f"/api/shots/{agent['id']}")
        self.assertEqual((status, headers["Content-Type"], headers["X-Content-Type-Options"]), (200, "image/png", "nosniff"))
        self.assertTrue(body.startswith(PNG))
        self.assertEqual(self.request("/api/shots/0000000000")[0], 404)

    def test_no_other_file_can_be_reached(self):
        secret = self.dir / "secret.md"
        secret.write_text("PRIVATE-CONTENT")
        (self.plans / "alpha/tickets/05-fifth-thing.md").symlink_to(secret)
        (self.plans / "alpha/linked.md").symlink_to(secret)
        (self.plans / "alpha/shots/linked.png").symlink_to(secret)
        (self.plans / "alpha/shots/fake.png").write_text("PRIVATE-CONTENT")
        self.start()
        attempts = [
            "/api/shots/..%2f..%2fsecret.md", "/api/shots/shots%2f02-second-thing.png", "/../../secret.md", "/%2e%2e/%2e%2e/secret.md",
            "/api/workstreams/alpha/tasks/..%2f..%2f..%2fsecret", "/api/workstreams/..%2f..%2fsecret.md/docs", "/api/workstreams/../docs",
            "/api/workstreams/alpha/tasks/05", "/api/workstreams/alpha/docs", "/server/main.ts", "/assets/..%2f..%2fserver%2fmain.ts",
        ]
        shots = self.get("/api/snapshot")["shots"]
        self.assertEqual(len(shots), 2)
        for path in attempts:
            status, _, body = self.request(path)
            self.assertNotIn(b"PRIVATE-CONTENT", body, path)
            self.assertNotIn(b"parseArgs", body, path)
            if path not in ("/api/workstreams/alpha/tasks/05", "/api/workstreams/alpha/docs"):
                self.assertIn(status, (400, 404), path)

    def test_a_plan_file_that_is_a_link_is_never_read(self):
        outside = self.dir / "outside"
        outside.mkdir()
        (outside / "goal.md").write_text("# Goal: PRIVATE-CONTENT\n\n- **End state:** PRIVATE-CONTENT\n")
        (outside / "STATE.md").write_text((self.plans / "alpha/STATE.md").read_text().replace("# Alpha plan", "# PRIVATE-CONTENT"))
        (outside / "01-a.md").write_text("PRIVATE-CONTENT")
        for name in ("goal.md", "brief.md", "plan.md"):
            (self.plans / "alpha" / name).unlink(missing_ok=True)
            (self.plans / "alpha" / name).symlink_to(outside / "goal.md")
        for name in ("STATE.md", "tickets"):
            folder = self.plans / f"linked-{name.split('.')[0].lower()}"
            shutil.copytree(self.plans / "beta", folder)
            shutil.rmtree(folder / name) if name == "tickets" else (folder / name).unlink()
            (folder / name).symlink_to(outside if name == "tickets" else outside / name)
        self.start()
        snapshot = self.get("/api/snapshot")
        self.assertNotIn("PRIVATE-CONTENT", json.dumps(snapshot))
        self.assertIn("STATE.md", self.workstreams(snapshot)["linked-state"]["problems"][0])
        for plan in ("alpha", "linked-state", "linked-tickets"):
            docs = self.get(f"/api/workstreams/{plan}/docs")
            self.assertNotIn("PRIVATE-CONTENT", json.dumps(docs))
            # A version that left the file out would hide that the file can change.
            self.assertEqual(docs["version"] == "", plan != "linked-state", plan)

    def test_a_picture_that_became_a_link_is_not_sent(self):
        outside = self.dir / "outside.png"
        outside.write_bytes(PNG + b"PRIVATE-CONTENT")
        self.start_with_scan(f'return existsSync("{self.dir}/still") ? false : scan.call(this);')
        shot = next(s["id"] for s in self.get("/api/snapshot")["shots"] if s["agentId"] is None)
        (self.dir / "still").touch()
        self.shot.unlink()
        self.shot.symlink_to(outside)
        self.assertEqual(self.request(f"/api/shots/{shot}")[0], 404)

    def test_a_pipe_in_a_plan_does_not_stop_the_board(self):
        os.mkfifo(self.plans / "alpha/tickets/01.md")
        (self.plans / "beta/goal.md").unlink(missing_ok=True)
        os.mkfifo(self.plans / "beta/goal.md")
        server = self.start()
        try:
            for plan in ("alpha", "beta"):
                self.assertEqual(self.get(f"/api/workstreams/{plan}/docs")["version"], "")
            self.assertEqual(self.request("/api/health")[0], 200)
        finally:
            server.kill()  # a server that waits for the pipe would hold up the next test

    def test_foreign_hosts_and_other_methods_are_refused(self):
        self.start()
        for host in ("evil.example", f"evil.example:{self.port}", "127.0.0.1.evil.example", "localhost.evil.example"):
            for path in ("/api/snapshot", "/api/events", "/"):
                self.assertEqual(self.request(path, host=host)[0], 403, (host, path))
        for host in (f"localhost:{self.port}", "127.0.0.1", f"[::1]:{self.port}"):
            self.assertEqual(self.request("/api/health", host=host)[0], 200, host)
        for method in ("POST", "PUT", "DELETE", "OPTIONS"):
            self.assertEqual(self.request("/api/snapshot", method=method)[0], 405, method)
        headers = self.request("/api/snapshot")[1]
        self.assertIsNone(headers["Access-Control-Allow-Origin"])
        policy = dict(rule.split(" ", 1) for rule in headers["Content-Security-Policy"].split("; "))
        self.assertEqual((policy["default-src"], policy["script-src"], policy["connect-src"]), ("'none'", "'self'", f"'self' ws://127.0.0.1:{self.port} wss://127.0.0.1:{self.port}"))
        self.assertEqual([k for k, v in policy.items() if "unsafe" in v], [])

    def test_secrets_are_masked_and_output_never_leaves(self):
        # Built from parts, so that no line here looks like a real credential.
        secrets = {
            "github": "gh" + "p_" + "Ab1" * 12, "anthropic": "sk-" + "ant-api03-" + "Zx9" * 10, "aws": "AK" + "IA" + "ABCDEFGH12345678",
            "jwt": "ey" + "JhbGciOiJI." + "eyJzdWIiOiIx." + "c2lnbmF0dXJl", "password": "hunter2hunter", "bearer": "abcDEF123456ghiJKL",
            "url": "s3cretpass", "random": "q7Rt" * 10,
        }
        ask = {"type": "tool_use", "id": "q1", "name": "AskUserQuestion", "input": {"questions": [{"question": f"Use {secrets['github']}?"}]}}
        loner = self.projects / f"-work-loner/{LONER}.jsonl"
        self.append(loner, {**self.says("", cwd="/work/loner"), "message": {"role": "assistant", "content": [ask], "stop_reason": "tool_use"}})
        text = (
            f"Use {secrets['github']} and {secrets['anthropic']} and {secrets['aws']} and {secrets['jwt']}, password={secrets['password']}, "
            f"Authorization: Bearer {secrets['bearer']}, https://me:{secrets['url']}@host.example/x"
        )
        self.append(self.lead, self.says(text))
        self.append(self.lead, self.says(f"The long one is {secrets['random']}."))
        call = {"type": "tool_use", "id": "t9", "name": "Bash", "input": {"command": f"deploy --token {secrets['github']}", "description": f"Deploy with {secrets['github']}"}}
        self.append(self.lead, {**self.says(""), "message": {"role": "assistant", "content": [call], "stop_reason": "tool_use"}})
        with (self.plans / "alpha/plan.md").open("a") as f:
            f.write(f"\nThe key is {secrets['anthropic']}\n")
        self.start()
        activity = self.get(f"/api/activity?own=1&agents={LEAD}")
        self.assertEqual(self.agents()[LONER]["question"], "Use [hidden]?")
        self.assertEqual(activity[0]["detail"], "Deploy with [hidden]")
        self.assertIn("[hidden]", activity[2]["detail"])
        sent = json.dumps([activity, self.get("/api/snapshot"), self.get("/api/workstreams/alpha/activity"), self.get("/api/workstreams/unplanned-loner/activity"), self.get("/api/activity"), self.get("/api/workstreams/alpha/docs")])
        for name, secret in secrets.items():
            self.assertNotIn(secret, sent, name)
        self.assertNotIn("SECRET-TOOL-OUTPUT", sent)
        self.assertIn("Build alpha.", sent)

    def test_each_agent_names_its_login(self):
        home = self.dir / "home"
        for name, email in ((".claude", "one@example.com"), (".claude-personal", "two@example.com"), (".claude-odd", "not an address DECOY")):
            self.session(f"in{name}", self.user("Build plans/alpha/tickets/02-second-thing.md"), root=home / name)
            self.write_login(home / ".claude.json" if name == ".claude" else home / name / ".claude.json", email)
        self.session("in-none", self.user("Hello"), root=home / ".claude-none")
        self.start(*[x for n in (".claude", ".claude-personal", ".claude-odd", ".claude-none") for x in ("--claude", str(home / n))])
        snapshot = self.get("/api/snapshot")
        agents = self.agents(snapshot)
        self.assertEqual({i: tuple(agents[i]["account"].values()) for i in ("in.claude", "in.claude-personal", "in.claude-odd", "in-none")}, {
            "in.claude": ("default", "one@example.com"), "in.claude-personal": ("personal", "two@example.com"),
            "in.claude-odd": ("odd", None), "in-none": ("none", None),
        })
        task = next(t for t in self.workstreams(snapshot)["alpha"]["tasks"] if t["nn"] == "02")
        self.assertLessEqual({"default", "personal", "odd"}, set(task["accounts"]))
        for path in ("/api/snapshot", "/api/activity", "/api/agents/in.claude/output", "/api/health"):
            self.assertNotIn(b"DECOY", self.request(path)[2], path)

    def test_output_opens_without_the_text_of_the_harness(self):
        image = json.loads((self.projects / f"-work-alpha-app/{LEAD}/subagents/agent-worker1.jsonl").read_text().splitlines()[2])["message"]["content"][0]["content"]
        self.session(
            "work", self.user("Fix the page <system-reminder>HARNESS</system-reminder>", -90),
            self.assistant({"type": "thinking", "thinking": "HARNESS"}, at=-80), self.assistant({"type": "text", "text": "I look first."}, at=-79),
            self.tool_use("a", "npm test", at=-70, description="Run the tests"),
            self.tool_result("a", "<tool_use_error>1 failed</tool_use_error>", at=-60, is_error=True),
            self.user("HARNESS", -59, isMeta=True), self.user("HARNESS", -58, isCompactSummary=True),
            self.user("<task-notification>HARNESS</task-notification>", -57), self.user("<local-command-stdout>HARNESS</local-command-stdout>", -56),
            self.assistant({"type": "tool_use", "id": "b", "name": "Read", "input": {"file_path": "/x/home.png", "limit": 5}}, at=-50), self.tool_result("b", image, at=-49),
            self.assistant({"type": "tool_use", "id": "c", "name": "Read", "input": {"file_path": "/x/a.ts"}}, at=-40),
            self.tool_result("c", [{"type": "text", "text": "line one\nline two\n<system-reminder>HARNESS</system-reminder>"}], at=-39),
            self.tool_use("d", "sleep 9", at=-10),
        )
        self.start()
        page = self.output("work")
        self.assertNotIn("HARNESS", json.dumps(page))
        shot = next(s["id"] for s in self.get("/api/snapshot")["shots"] if s["agentId"] == "work")
        brief = lambda e: tuple(e[k] for k in ("kind", "title", "text", "input", "output", "ok", "shotId"))
        self.assertEqual([brief(e) for e in page["entries"]], [
            ("tool", "Bash sleep", None, "sleep 9", None, None, None),
            ("tool", "Read a.ts", None, "file_path: /x/a.ts", "line one\nline two", True, None),
            ("tool", "Read home.png", None, "file_path: /x/home.png\nlimit: 5", None, True, shot),
            ("tool", "Run the tests", None, "npm test", "1 failed", False, None),
            ("text", "Says", "I look first.", None, None, None, None),
            ("prompt", "Prompt", "Fix the page", None, None, None, None),
        ])
        self.assertEqual((page["next"], page["gap"]), (None, False))

    def test_output_comes_in_pages(self):
        records = [self.user("Go", -1000)]
        for i in range(30):
            records += [self.tool_use(f"c{i}", f"echo {i}", at=i - 900), self.user("note", i - 900, isMeta=True), self.tool_result(f"c{i}", f"out {i}", at=i - 899)]
        path = self.session("pages", *records)
        self.start()
        got, query, pages = [], "?limit=7", 0
        while query:
            page = self.output("pages", query)
            self.assertLessEqual(len(page["entries"]), 7)
            self.assertTrue(page["entries"], "an empty page")
            got += page["entries"]
            pages += 1
            query = page["next"] and f"?limit=7&before={page['next']}"
        self.assertEqual((pages, len(got), len({e["id"] for e in got})), (5, 31, 31))
        self.assertEqual([e["output"] for e in got[:-1]], [f"out {i}" for i in range(29, -1, -1)])
        # A page can end between a call and its result, and new records do not move the older pages.
        lines = path.read_bytes().split(b"\n")
        between = sum(len(line) + 1 for line in lines[:-2])
        self.append(path, self.says("New."))
        page = self.output("pages", f"?limit=1&before={between}")
        self.assertEqual([(e["input"], e["output"], e["ok"]) for e in page["entries"]], [("echo 29", "out 29", True)])
        self.assertEqual(self.output("pages", "?limit=1")["entries"][0]["text"], "New.")

    def test_output_is_masked_and_cut(self):
        # Built from parts, so that no line here looks like a real credential.
        token = "gh" + "p_" + "Ab1" * 12
        lines = ["MIIEvQ" + "aB3/" * 14, "Zk9+x" + "Qw7/" * 14, "tail" + "Lm5/" * 9]
        key = "\n".join(["-----BEGIN " + "PRIVATE KEY-----", *lines, "-----END " + "PRIVATE KEY-----"])
        outputs = {
            "env": f"PATH=/usr/bin\nexport GITHUB_TOKEN={token}\nSHORT_KEY=abc12\n     3\tDB_PASSWORD=\"two words\"\nSTRIPE_SECRET='s p a c e'\nDEBUG=true",
            "pem": f"before\n{key}\nafter",
            "part": f"{lines[1]}\n{lines[0]}\nend of file",
            "json": '{"user": "me", "password": "correct horse, battery", "client_secret":"x y z", "api_key": "k\\"quoted", "port": 5432}',
            "escaped": json.dumps(json.dumps({"password": "staple gun", "port": 1})),
            "url": "postgres://admin:p@ss:word@db.example:5432/shop and https://" + "a1B2" * 8 + "@git.example/x",
            "cut": "x " * 7995 + token + " " + "y " * 9000,
            "spaces": "x " * 7980 + f'password: "{"correct horse " * 9}"',
        }
        hidden = [token, token[:9], "abc12", "two words", "s p a c e", *lines, "MIIEvQ", "Zk9+x", "correct", "battery", "x y z", "quoted", "staple", "gun", "p@ss", "word@", "a1B2"]
        records = [self.user(f"The password is: password={token}", -100)]
        for name, text in outputs.items():
            records += [self.tool_use(name, f"curl -H 'Authorization: Bearer {token}' --password hunter2 # {name}", at=-50), self.tool_result(name, text, at=-49)]
        records.append(self.assistant({"type": "tool_use", "id": "w", "name": "Write", "input": {"file_path": ".env", "content": outputs["env"]}}))
        self.session("secret", *records)
        self.start()
        page = self.output("secret")
        sent = json.dumps(page, ensure_ascii=False)
        for value in [*hidden, "hunter2"]:
            self.assertNotIn(value, sent)
        by = {e["input"].rpartition("# ")[2]: e for e in page["entries"] if (e["input"] or "").startswith("curl")}
        self.assertEqual(set(by), set(outputs))
        for text in ("PATH=/usr/bin", "DEBUG=true"):
            self.assertIn(text, by["env"]["output"])
        self.assertEqual(by["pem"]["output"], "before\n[hidden]\nafter")
        self.assertIn('"port": 5432', by["json"]["output"])
        self.assertIn("@db.example:5432/shop", by["url"]["output"])
        self.assertEqual({n for n, e in by.items() if e["cut"]}, {"cut", "spaces"})
        self.assertTrue(all(len(e["output"]) <= 16_000 for e in by.values()))
        whole = self.get(f"/api/agents/secret/output/{by['cut']['id']}")
        self.assertEqual((len(whole["output"]) > 33_000, whole["cut"], by["cut"]["cut"]), (True, False, True))
        self.assertTrue(whole["output"].startswith("x x x"))
        self.assertIn(" [hidden] y y", whole["output"])
        for e in page["entries"]:
            one = self.request(f"/api/agents/secret/output/{e['id']}")[2].decode()
            for value in [*hidden, "hunter2"]:
                self.assertNotIn(value, one)
        feeds = [self.get(p) for p in ("/api/activity", "/api/snapshot")]
        for text in ("end of file", "DEBUG=true", "db.example"):
            self.assertNotIn(text, json.dumps(feeds), "output is only in the output endpoint")

    def test_output_errors_are_plain(self):
        path = self.session("gone", self.user("Go"), self.says("One."), self.says("Two."))
        worker = self.projects / f"-work-alpha-app/{LEAD}/subagents/agent-worker1.jsonl"
        worker.write_text("not a transcript\n")
        self.start()
        snapshot = self.get("/api/snapshot")
        damaged = self.agents(snapshot)["worker1"]
        self.assertEqual((damaged["name"], damaged["status"], damaged["lastAt"], damaged["spans"]), ("Worker for two", "stale", None, []))
        self.assertIn("1 transcript could not be read", next(s["note"] for s in snapshot["sources"] if s["name"] == "claude"))
        path.unlink()
        said = {}
        for query, code in {
            "nobody/output": 404, "worker1/output": 422, "gone/output": (404, 410), f"{LEAD}/output?before=5": 400, f"{LEAD}/output?before=99999999": 400,
            f"{LEAD}/output?before=-1": 400, f"{LEAD}/output?before=..%2f..%2fx": 400,
            f"{LEAD}/output/7-0": 400, f"{LEAD}/output/99999999-0": 400, f"{LEAD}/output/0-9": 400, f"{LEAD}/output/..%2fx": 400, "nobody/output/0-0": 404,
        }.items():
            status, _, body = self.request(f"/api/agents/{query}")
            self.assertIn(status, code if isinstance(code, tuple) else (code,), (query, body))
            if body.startswith(b'{"error":"The address is not valid"'):
                continue  # refused before the route
            said[query] = json.loads(body)["error"]
            self.assertEqual(json.loads(body)["code"], "unreadable" if code == 422 else "deleted", query)
        for text in said.values():
            self.assertRegex(text, r"^[A-Z][^/{}]+\.$")

    @unittest.skipIf(os.geteuid() == 0, "root can open every file")
    def test_a_transcript_that_cannot_be_opened_is_an_error(self):
        self.session("locked", self.user("Go")).chmod(0)
        self.start()
        status, _, body = self.request("/api/agents/locked/output")
        self.assertEqual((status, json.loads(body)["code"]), (500, "unreadable"))

    def proc(self, server, name):
        path = Path(f"/proc/{server.pid}/{name}")
        if not path.exists():
            self.skipTest("this computer has no /proc")
        return path.read_text()

    def test_a_huge_transcript_is_paged_in_little_memory(self):
        path = self.session("huge", self.user("Go", -9000), self.tool_use("early", "echo early", at=-8999), self.tool_result("early", "early result", at=-8998))
        self.append(path, self.assistant({"type": "tool_use", "id": "ask", "name": "AskUserQuestion", "input": {}}, at=-8997))
        filler = [json.dumps(self.says("x" * 4000, timestamp=stamp(i - 8000))) + "\n" for i in range(7000)]
        with path.open("a") as f:
            for n in range(4):
                f.writelines(filler)
                if not n:
                    f.write(json.dumps(self.tool_result("ask", "Yes", at=-8000)) + "\n")
        self.append(path, self.tool_use("big", "cat big", at=-60))
        self.append(path, self.tool_result("big", "B" * 9_000_000, at=-59))
        self.append(path, self.says("The end.", timestamp=stamp(-5)))
        self.assertGreater(path.stat().st_size, 100_000_000)
        server = self.start()
        first = self.output("huge", "?limit=5")
        self.assertEqual((first["entries"][0]["text"], first["gap"]), ("The end.", True))
        self.assertEqual((first["entries"][1]["input"], first["entries"][1]["output"]), ("cat big", None))
        older = self.output("huge", f"?limit=5&before={first['next']}")
        self.assertEqual((len(older["entries"]), older["gap"]), (5, False))
        start = path.read_bytes().index(b"\n", 700) + 1
        begin = self.output("huge", f"?limit=5&before={start}")
        self.assertEqual(begin["entries"][-1]["text"], "Go")
        unread = self.agents()["huge"]["unread"]
        self.assertTrue(stamp(-8998) < unread["from"] < unread["to"] < stamp(-1000), unread)
        big = next(e["id"] for e in first["entries"] if e["input"] == "cat big")
        self.assertEqual(self.request(f"/api/agents/huge/output/{big}")[0], 200)
        # The answer is in the part that the snapshot skipped.
        self.assertEqual(self.agents()["huge"]["status"], "working")
        # The timeline has no false pause where the snapshot skipped a part.
        deadline = time.monotonic() + 10
        while len(spans := self.agents()["huge"]["spans"]) > 3 or spans[1]["to"] < stamp(-1100):
            self.assertLess(time.monotonic(), deadline, spans)
            time.sleep(0.1)
        with self.subTest("memory"):
            peak = int(re.search(r"VmHWM:\s+(\d+)", self.proc(server, "status"))[1])
            self.assertLess(peak, 260_000, "kilobytes of memory")

    def test_large_transcripts_are_read_in_part(self):
        filler = json.dumps(self.says("x" * 4000))
        with self.lead.open("a") as f:
            for _ in range(6000):
                f.write(filler + "\n")
        self.append(self.lead, self.says("The very end."))
        server = self.start()
        lead = self.agents()[LEAD]
        self.assertEqual((lead["name"], lead["now"]["detail"], lead["workstreamId"]), ("Lead of alpha", "The very end.", "alpha"))
        with self.subTest("bytes read"):
            read = int(re.search(r"rchar: (\d+)", self.proc(server, "io"))[1])
            self.assertLess(read, self.lead.stat().st_size, "the whole file was read")

    def test_more_kinds_of_secret_are_hidden(self):
        # Built from parts, so that no line here looks like a real credential.
        hex32, hex40, word = "0f3a" * 8, "9b2c4" * 8, "sw0rd" + "fish"
        secret = {
            "age": "AGE-SECRET-" + "KEY-1" + "QPZRY9X8" * 7,
            "curl": "curl " + f"-u admin:{word} https://x.example",
            "curl quoted": f"curl -sSu 'admin:{word} two' --max-time 5 https://x.example",
            "curl user": "curl " + f'--user "admin:{word}" https://x.example',
            "sshpass": f"sshpass -p {word} ssh box",
            "sshpass quoted": f"sshpass -p '{word} two' ssh box",
            "mysql": f"mysql -u root -p{word} shop",
            "mysqldump": f"mysqldump -h db \\\n  -p'{word}' shop",
            "redis": f"redis-cli -h cache -a {word} ping",
            "netrc": f"machine x.example\n  login ada\n  password {word}",
            "netrc line": f"login ada password {word}",
            "pass": f"user: ada\npass: {word}",
            "pass json": f'{{"user": "ada", "pass": "{word} two"}}',
            "pass query": f"smtp_pass={word}",
            "pgpass": f"db.example:5432:shop:ada:{word}",
            "pgpass any": f"     3\t*:*:*:ada:{word}",
            "slack": "https://hooks.slack.com/" + "services/T0AAA/B0BBB/" + word,
            "azure": f"https://a.blob.core.windows.net/c/f?sv=2024&sig={word}%3D&se=2027",
            "hex32": f"The API key is {hex32}",
            "hex40": f"api-token: {hex40}",
            "hex table": f"| datadog key | {hex32} |",
            "hex next line": f"Your secret:\n{hex40}",
            "stripe hook": "whsec" + "_" + word + "Ab12",
            "vercel": "vercel_blob" + "_rw_" + word + "_x1",
            "short": "client_secret=abc",
            "short json": '{"client_secret":"abc"}',
            "cookie json": f'{{"Cookie": "sid={word}; theme=two two", "Accept": "x"}}',
            "cookie json in text": f'{{"in": "{{\\"set-cookie\\":\\"sid={word}; Path=/\\"}}"}}',
            "cookie list": f'{{"set-cookie": ["sid={word}; Path=/", "b={word}"]}}',
            "cookie quoted value": f'Cookie: a="{word}"; b={word}',
            "header": "X-Api-Key: swordfish",
            "header curl": f"curl -H 'x-api-key: {word}' https://x.example",
            "header token": "x-auth-token: swordfish",
            "header json": '{"X-Api-Key": "swordfish"}',
            "header in text": '{"in": "{\\"x-api-key\\":\\"swordfish\\"}"}',
            "password flag": f'tool --password "{word} two" --host x.example',
            "password flag escaped": f'{{"command": "tool --password=\\"{word} two\\" -v"}}',
            "token flag": f"tool --token '{word} two'",
            "netrc quoted": f'machine x.example login ada password "{word} two"',
            "password quoted": f'password: "{word} two"',
            "authorization json": f'{{"Authorization": "ApiKey {word} two"}}',
            "authorization key": f"Authorization: ApiKey {word}",
            "bearer in words": f"Send bearer {word}12345",
            "basic in words": "Send Basic QWxhZGRpbjpvcGVuc2VzYW1l as the header",
        }
        plain = {
            "commit": f"commit {hex40}\nAuthor: Ada",
            "oneline": f"{hex40} fix(auth): rotate the token",
            "sha": f"the token fix is in commit {hex40}",
            "md5": f"{hex32}  notes.txt",
            "tests": "all tests pass: 12 of 12",
            "count": "pass: 12, fail: 0",
            "docker": "docker run -p 3306:3306 -u root mysql",
            "push": "git push -u origin main",
            "grep": "src/a.ts:120:  const pass = 1",
            "type": "clientSecret: string",
            "cookie words": "The cookie banner is gone, and cookies stay.",
            "key words": "The api key: missing",
            "basic words": "Use basic authentication for now, or Basic Authentication.",
            "bearer words": "The bearer authentication-header stays.",
        }
        shown = self.node(f"""const {{ mask }} = await import("{MAIN.parent / 'mask.ts'}");
const all = {json.dumps({**secret, **plain})};
console.log(JSON.stringify(Object.fromEntries(Object.entries(all).map(([k, v]) => [k, [mask(v), mask(mask(v))]]))));""")
        for name in secret:
            with self.subTest(name):
                self.assertIn("[hidden]", shown[name][0])
                for part in (word, "swordfish", hex32, hex40, "abc", " two", "QPZRY", "QWxhZ"):
                    self.assertNotIn(part, shown[name][0])
        self.assertEqual({n: shown[n][0] for n in plain}, plain)
        self.assertEqual([n for n, (once, twice) in shown.items() if once != twice], [])
        self.assertIn("https://x.example", shown["curl quoted"][0])
        self.assertIn("&se=2027", shown["azure"][0])
        self.assertIn("ssh box", shown["sshpass quoted"][0])
        self.assertIn('"Accept": "x"', shown["cookie json"][0])
        self.assertIn("https://x.example", shown["header curl"][0])
        self.assertIn("--host x.example", shown["password flag"][0])

    def test_every_form_of_a_credential_is_hidden(self):
        """Each name, in each form, with each kind of quotes and each kind of value."""
        headers = ["Authorization", "Proxy-Authorization", "Cookie", "Set-Cookie", "X-Api-Key", "x-auth-token", "X-Amz-Security-Token", "X-Auth-Key", "X-Session-Key", "Api-Key", "Private-Token"]
        words = ["password", "passwd", "passphrase", "db_password", "token", "secret", "api_key", "apiKey", "client_secret", "accessKey"]
        cases, kept = {}, {}
        for name in headers + words:
            # After a word such as "token: ", a plain small word is a sentence, so those values hold a digit.
            word, more = ("swordfish", "catfish") if name in headers else ("sw0rdfish", "c4tfish")
            flag = "--" + name.lower().replace("_", "-") if name in headers else "--" + name.replace("_", "-")
            values = {"plain": word, "space": f"{word} {more}", "apostrophe": f"it's-{word}", "both": f"it's {word}; b={more}"}
            for kind, value in values.items():
                one_word = " " not in value
                quoted = {"double": [f'"{value}"'], "single": ["'" + value.replace("'", how) + "'" for how in ("\\'", "'\\''", "'\"'\"'")]}
                if one_word:
                    quoted["bare"] = [value]
                for quotes, all_values in quoted.items():
                    for n, v in enumerate(dict.fromkeys(all_values)):
                        forms = {"line": f"{name}: {v}", "tight line": f"{name}:{v}"}
                        for form, gap in {"=": "=", "wide =": " = ", "one space": " ", "spaces": "   ", "tab": "\t", "next line": " \\\n  "}.items():
                            forms[f"flag {form}"] = f"tool {flag}{gap}{v} --out kept"
                        for form, start in {"assign": f"{name}=", "assign wide": f"{name} = ", "assign export": f"export {name}=", "assign lower": f"{name.lower()}="}.items():
                            forms[form] = f"{start}{v} kept"
                            if quotes != "single" or n == 0:
                                forms[f"{form} in text"] = json.dumps({"in": f"{start}{v}\n", "other": "kept"})
                        forms["dashes line"] = f"--{name}: {v}"
                        if quotes == "bare":
                            for form, start in {"query": "?", "query later": "?a=1&"}.items():
                                forms[form] = f"GET https://x.example/a{start}{name}={v}&b=kept"
                        if quotes != "single" or n == 0:
                            for form, body in {"json": f'{{"{name}": {v}, "other": "kept"}}', "json list": f'{{"{name}": [{v}, {v}], "other": "kept"}}', "json tight": f'{{"{name}":{v},"other":"kept"}}'}.items():
                                forms[form] = body
                                forms[f"{form} in text"] = json.dumps({"in": body})
                        if quotes == "double":
                            forms["arguments"] = f'["tool", "{flag}", {v}, "kept"]'
                            forms["arguments in text"] = json.dumps({"in": forms["arguments"]})
                        for form, text in forms.items():
                            key = f"{name}, {form}, {quotes} {n}, {kind}"
                            cases[key] = text
                            if "line" not in form or form == "flag next line":
                                kept[key] = "kept"
                if name in headers or (name.startswith("pass") and kind != "both"):
                    cases[f"{name}, line, bare, {kind}"] = f"Accept: x\n{name}: {value}\nHost: kept"
                    kept[f"{name}, line, bare, {kind}"] = "\nHost: kept"
                if name in headers:
                    shell = {"single": "'" + f"{name}: {value}".replace("'", "'\\''") + "'", "double": f'"{name}: {value}"', "raw single": f"'{name}: {value}'"}
                    for quotes, v in shell.items():
                        if quotes != "raw single" or kind != "both":
                            for form, text in {"curl": f"curl -H {v} https://kept.example", "curl in text": json.dumps({"in": f"curl -H {v} https://kept.example"})}.items():
                                cases[f"{name}, {form}, {quotes}, {kind}"] = text
                                kept[f"{name}, {form}, {quotes}, {kind}"] = "https://kept.example"
                    cases[f"{name}, backticks, {kind}"] = f"Send `{name}: {value}` and read what is kept"
                    kept[f"{name}, backticks, {kind}"] = "` and read what is kept"
                    cases[f"{name}, message in text, {kind}"] = json.dumps({"in": f"GET /\n{name}: {value}\r\nHost: kept"})
                    kept[f"{name}, message in text, {kind}"] = "Host: kept"
        cases["env list"] = 'API_TOKENS = ["sw0rdfish", "c4tfish"] # kept'
        kept["env list"] = "kept"
        hex40 = "9b2c4" * 8
        plain = [
            f"commit {hex40}\nAuthor: Ada", f"{hex40} fix(auth): rotate the token", "/home/ada/src/late-trains/web/src/app.tsx", "src/token/list.ts:12: const x = 1",
            "all tests pass: 12 of 12", "clientSecret: string", "The api key: missing", "token: expired", "The cookie banner is gone, and it's fine.", "cache-key: main", "primary-key: id",
            "a --no-cookie-banner b", "git log --author ada -p", "tokens: [1, 2]", "the password field, then the token field", "It's the author's key, isn't it?",
        ]
        self.assertGreater(len(cases), 3000)
        shown = self.node(f"""const {{ mask }} = await import("{MAIN.parent / 'mask.ts'}");
const {{ readFileSync }} = await import("node:fs");
const all = JSON.parse(readFileSync({json.dumps(str(self.write_json(list(cases.values()) + plain)))}, "utf8"));
console.log(JSON.stringify(all.map((v) => [mask(v), mask(mask(v))])));""")
        bad = {}
        for (key, text), (once, twice) in zip(cases.items(), shown):
            if any(part in once for part in ("swordfish", "sw0rdfish", "catfish", "c4tfish")) or once != twice or kept.get(key, "") not in once:
                bad[key] = (text, once, twice)
        self.assertEqual(len(bad), 0, "\n".join(f"{k}: {v}" for k, v in list(bad.items())[:12]))
        self.assertEqual([once for once, _ in shown[len(cases):]], plain)

    def write_json(self, value):
        path = self.dir / "cases.json"
        path.write_text(json.dumps(value))
        return path

    def test_the_mask_is_fast_on_long_text(self):
        """A form that is almost a credential must not make a rule try every way to read it."""
        spent = self.node(f"""const {{ mask }} = await import("{MAIN.parent / 'mask.ts'}");
const parts = ['"cookie": [', "'\\\\''", '\\\\"', "x-a-", "--a-", "password: ", '"token": ["a", ', "cookie=\\"", " ", "it's ", "a:"];
console.log(JSON.stringify(parts.map((p) => {{ const at = performance.now(); mask("cookie: " + p.repeat(20000 / p.length)); mask(p.repeat(20000 / p.length)); return [p, Math.round(performance.now() - at)]; }})));""")
        self.assertEqual([x for x in spent if x[1] > 1500], [])

    def test_the_page_knows_a_ticket_number_as_the_plans_do(self):
        page, plans = MAIN.parents[1] / "web/src/data/links.ts", ROOT / "server/state.ts"
        same = self.node(f"""const [a, b] = await Promise.all([import("{page}"), import("{plans}")]);
console.log(JSON.stringify([a.TICKET_ID, b.TICKET_ID]));""")
        self.assertEqual(same[0], same[1])

    def test_a_secret_near_an_aws_key_id_is_hidden_without_a_label(self):
        # Built from parts, so that no line here looks like a real credential.
        key, other = "AKIA" + "IOSFODNN7EXAMPLE", "ASIA" + "IOSFODNN7EXAMPLE"
        word, plus = "wJalrXUtnFEMI/K7MDENG/" + "bPxRfiCYEXAMPLEKEY", "aB/cD+eF/gH+" * 3 + "iJ/k"
        hex40, path, tail = "9b2c4" * 8, "/home/ada/src/late-trains/web/src/app.tsx", "/srv/trains/late/web/src/pages/list/item"
        self.assertEqual([len(x) for x in (word, plus, hex40, tail)], [40] * 4)
        secret = {
            "csv": f"User,{key},{word}",
            "csv with a header": f"User name,Access key ID,Secret access key\r\nada,{key},{word}\r\n",
            "before": f"{word} {key}",
            "temporary": f"{other}\t{plus}",
            "next line": f"{key}\n{word}\n",
            "next line, Windows": f"{key}\r\n  {word}",
            "two ids": f"{key}\n{other}\n{word}",
            "json": f'["{key}", "{word}"]',
            "json in text": f'{{"out": "{key}\\n{word}\\n"}}',
            "env": f"AWS_ACCESS_KEY_ID={key}\n{word}",
        }
        near = f"{key} is used in {path} and {tail} since commit {hex40}\n{hex40} {tail}"
        plain = {
            "path": f"cat {path} {tail}",
            "commit": f"commit {hex40}\nAuthor: Ada",
            "far": f"no key here\n{tail}\n{hex40}  notes.txt",
            "no id": "/Users/Ada/Trains/Late/web/src/App/Views",
        }
        self.assertEqual(len(plain["no id"]), 40)
        shown = self.node(f"""const {{ mask }} = await import("{MAIN.parent / 'mask.ts'}");
console.log(JSON.stringify(Object.fromEntries(Object.entries({json.dumps({**secret, **plain, "near": near})}).map(([k, v]) => [k, mask(v)]))));""")
        for name in secret:
            with self.subTest(name):
                self.assertIn("[hidden]", shown[name])
                for part in (key, other, word, plus, "K7MDENG"):
                    self.assertNotIn(part, shown[name])
        self.assertEqual({n: shown[n] for n in plain}, plain)
        self.assertEqual(shown["near"], near.replace(key, "[hidden]"))

    def test_other_websites_cannot_call_the_board(self):
        self.start()

        def status(path, site):
            connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
            self.addCleanup(connection.close)
            connection.request("GET", path, headers={"Sec-Fetch-Site": site} if site else {})
            return connection.getresponse().status

        for path in ("/api/events?own=1", "/api/snapshot", "/%61pi/events?own=1", "/api/health"):
            self.assertEqual([status(path, s) for s in ("cross-site", "same-site", "same-origin", "none", None)], [403, 403, 200, 200, 200], path)
        # A link from another website still opens the page.
        self.assertEqual(status("/", "cross-site"), status("/", None))

    def test_links_and_branches_are_not_masked(self):
        link = "https://www.notion.example/acme/Cost-savings-report-1f2e3d4c5b6a79881f2e3d4c5b6a7988"
        branch = "ada/ABC-1234-move-the-billing-page-to-new-app"
        state = self.plans / "alpha/STATE.md"
        state.write_text(state.read_text().replace("`feat/alpha-two`", f"`{branch}`").replace("| Go live | waiting on the owner | |", f"| Go live | waiting on the owner | [doc]({link}) |"))
        self.session("mover", {**self.user("Go", -30), "gitBranch": branch})
        self.start()
        snapshot = self.get("/api/snapshot")
        self.assertEqual((self.agents(snapshot)["mover"]["branch"], self.agents(snapshot)["mover"]["taskId"]), (branch, "alpha/02"))
        gate = next(g for g in self.workstreams(snapshot)["alpha"]["gates"] if g["name"] == "Go live")
        self.assertEqual([x["url"] for x in gate["links"]], [link])

    def test_one_entry_reads_only_its_own_line(self):
        path = self.session("big", self.user("Hello there", -9), {"type": "x", "pad": "y" * 7_900_000})
        got = self.node(f"""import {{ open }} from "node:fs/promises";
const {{ outputEntry }} = await import("{MAIN.parent / 'output.ts'}");
const file = await open("{path}"), kind = Object.getPrototypeOf(file), read = kind.read;
let bytes = 0;
kind.read = async function (...a) {{ const r = await read.apply(this, a); bytes += r.bytesRead; return r; }};
await file.close();
const e = await outputEntry({{ path: "{path}", agentId: "big", sub: false, hasShot: () => false }}, 0, 0);
console.log(JSON.stringify([e.text, bytes < 2_000_000]));""")
        self.assertEqual(got, ["Hello there", True])


if __name__ == "__main__":
    unittest.main()
