"""The client of an S3 bucket, against a small server in this file that checks every signature."""
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import tempfile
import threading
import time
import unittest
from urllib.parse import parse_qsl, quote, unquote, urlsplit
from xml.sax.saxutils import escape

from .case import APP, PACKAGES, remove
from .r2 import LocalR2, needs_r2
from .test_messages_store import MessageCase, free_port

KEYS = {"AWS_ACCESS_KEY_ID": "invented-id", "AWS_SECRET_ACCESS_KEY": "hunter2-secret", "AWS_SESSION_TOKEN": "hunter2-token"}


class QuietServer(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, *_):
        pass  # a client that gave up or ended


class FakeS3(BaseHTTPRequestHandler):
    """Keeps objects in memory. `server.faults` holds what goes wrong with the next requests, in order."""
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def reply(self, status, body=b"", **headers):
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name.replace("_", "-"), value)
        if status != 304:
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def refuse(self, status, code):
        # A real server repeats the key in some of its errors.
        self.reply(status, f"<Error><Code>{code}</Code><Message>{KEYS}</Message></Error>".encode())

    def signature(self, path, query, body):
        """What the signature must be, worked out from the description of Amazon and not from the client."""
        scheme, rest = self.headers["Authorization"].split(" ", 1)
        given = dict(part.split("=", 1) for part in rest.split(", "))
        scope = given["Credential"].split("/", 1)[1]
        day, region, service, _ = scope.split("/")
        names = given["SignedHeaders"].split(";")
        sha = self.headers["X-Amz-Content-Sha256"]
        if body and sha != hashlib.sha256(body).hexdigest():
            return None
        canonical = "\n".join([
            self.command, quote(path, safe="/-_.~"), "&".join(sorted(f"{quote(k, safe='-_.~')}={quote(v, safe='-_.~')}" for k, v in query)),
            *(f"{n}:{' '.join(self.headers[n].split())}" for n in names), "", ";".join(names), sha,
        ])
        key = ("AWS4" + KEYS["AWS_SECRET_ACCESS_KEY"]).encode()
        for part in (day, region, service, "aws4_request"):
            key = hmac.digest(key, part.encode(), "sha256")
        text = "\n".join([scheme, self.headers["X-Amz-Date"], scope, hashlib.sha256(canonical.encode()).hexdigest()])
        self.server.regions.add(region)
        return given["Signature"] if hmac.new(key, text.encode(), "sha256").hexdigest() == given["Signature"] else None

    def handle_request(self):
        url = urlsplit(self.path)
        path, query = unquote(url.path), parse_qsl(url.query, keep_blank_values=True)
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        fault = self.server.faults.pop(0) if self.server.faults else None
        self.server.seen.append(self.command)
        if self.command == "PUT" and self.server.strict:
            last, self.server.written[path] = self.server.written.get(path, 0), time.monotonic()
            if time.monotonic() - last < 1:
                self.server.refused.append(path)
                return self.refuse(429, "SlowDown")
        if self.signature(path, query, body) is None:
            return self.refuse(403, "SignatureDoesNotMatch")
        if fault == "stored, then 500":
            self.store(path, body)
            return self.refuse(500, "InternalError")
        if fault == "stored, then silence":
            self.store(path, body)
            fault = "silence"
        if fault == "silence":
            self.server.stop.wait(20)
            self.close_connection = True
        elif fault == "hang up":
            self.close_connection = True
        elif fault == "cut off":
            self.send_response(200)
            self.send_header("Content-Length", "1000")
            self.end_headers()
            self.wfile.write(b"<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>")
            self.close_connection = True
        elif isinstance(fault, int):
            self.refuse(fault, "Invented")
        elif isinstance(fault, str):
            self.reply(200, fault.encode())
        elif self.command == "GET" and path == "/trains/":
            self.list(dict(query))
        elif self.command == "GET":
            self.get(path)
        else:
            self.put(path, body)

    do_GET = do_PUT = handle_request

    def store(self, path, body):
        etag = f'"{hashlib.md5(body + str(len(self.server.seen)).encode()).hexdigest()}"'
        self.server.objects[path] = (body, etag, {k.replace("-", "_"): v for k, v in self.headers.items() if k.lower().startswith("x-amz-meta-") or k.lower() == "content-type"})
        return etag

    def get(self, path):
        if path not in self.server.objects:
            return self.refuse(404, "NoSuchKey")
        body, etag, headers = self.server.objects[path]
        if self.headers["If-None-Match"] == etag:
            return self.reply(304)
        self.reply(200, body, ETag=self.server.weak + etag, **headers)

    def put(self, path, body):
        old = self.server.objects.get(path)
        want = self.headers["If-Match"]
        if want and not old:
            return self.refuse(404, "NoSuchKey")
        with self.server.lock:
            if (self.headers["If-None-Match"] == "*" and old) or (want and want != old[1]):
                return self.refuse(412, "PreconditionFailed")
            self.reply(200, ETag=self.store(path, body))

    def list(self, query):
        start = "/trains/"
        keys = sorted(p[len(start):] for p in self.server.objects if p[len(start):].startswith(query["prefix"]))
        begin = int(query.get("continuation-token", "0 +/=").split()[0])
        more = begin + 1000 < len(keys)
        items = "".join(f"<Contents><Key>{escape(k)}</Key><ETag>{escape(self.server.objects[start + k][1], {chr(34): '&quot;'})}</ETag><Size>{len(self.server.objects[start + k][0])}</Size></Contents>" for k in keys[begin:begin + 1000])
        # The token has characters that must be encoded.
        token = f"<NextContinuationToken>{begin + 1000} +/=</NextContinuationToken>" if more else ""
        self.reply(200, f'<?xml version="1.0"?><ListBucketResult><IsTruncated>{str(more).lower()}</IsTruncated>{items}{token}</ListBucketResult>'.encode())


@unittest.skipUnless((PACKAGES / "aws4fetch").exists(), "the bucket is not tested: the package aws4fetch is missing, so run npm ci")
class BucketSpec(MessageCase):
    def setUp(self):
        super().setUp()
        self.server = QuietServer(("127.0.0.1", 0), FakeS3)
        self.server.objects, self.server.faults, self.server.seen, self.server.regions = {}, [], [], set()
        self.server.strict, self.server.written, self.server.refused = False, {}, []
        self.server.weak, self.server.lock, self.server.stop = "", threading.Lock(), threading.Event()
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.addCleanup(self.server.stop.set)

    def address(self, folder="late ones+", port=None):
        return f"s3://trains/{folder}?region=auto&endpoint=http://127.0.0.1:{port or self.server.server_port}"

    def bucket(self, script, address=None, patience=10_000, env=None):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("AWS_")}
        return self.node(f"""
            const {{ BucketError, openBucket }} = await import("{APP / 'server/bucket.ts'}");
            const open = () => openBucket(process.argv[1], "the plans", {patience});
            const show = (e) => e && [e instanceof BucketError ? e.unsure : e.name, e.message, JSON.stringify(e, Object.getOwnPropertyNames(e)).includes("hunter2")];
        """ + ("const bucket = await open();\n" if env is None else "") + script, address or self.address(), env={**clean, **KEYS, **(env or {})})

    def test_an_object_is_written_read_and_changed(self):
        got = self.bucket("""
            const key = "plans/a & b/é (1)+'50%'!*~.md";
            const none = await bucket.get(key);
            const first = await bucket.put(key, "Zürich", null, { type: "text/markdown", metadata: { Machine: "the  laptop", deleted: "" } });
            const found = await bucket.get(key);
            const same = await bucket.get(key, found.etag);
            const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
            const second = await bucket.put(key, bytes, found.etag);
            const changed = await bucket.get(key, found.etag);
            print({
              none, first: first.state, sameTag: first.etag === found.etag, text: found.body.toString(), metadata: found.metadata, same,
              second: second.state, bytes: Buffer.compare(changed.body, bytes), cleared: changed.metadata, list: await bucket.list("plans/a & b/"), other: await bucket.list("plans/x"), tag: changed.etag,
            });
        """)
        key = "plans/a & b/é (1)+'50%'!*~.md"
        tag = got.pop("tag")
        self.assertEqual(got, {
            "none": None, "first": "stored", "sameTag": True, "text": "Zürich", "metadata": {"machine": "the  laptop", "deleted": ""}, "same": "same",
            "second": "stored", "bytes": 0, "cleared": {}, "list": [{"key": key, "etag": tag, "size": 256}], "other": [],
        })
        self.assertEqual(list(self.server.objects), [f"/trains/late ones+/{key}"])
        self.assertEqual(self.server.regions, {"auto"})

    def test_a_lost_race_is_not_an_unsure_answer(self):
        """Each case: what goes wrong, then what the writer hears when its condition holds and when it does not."""
        for faults, good, bad in (
            ([], "stored", "lost"), ([409], "lost", "lost"), ([412], "lost", "lost"),
            ([503], "stored", "unsure"), ([429], "stored", "unsure"), ([500] * 4, "unsure", "unsure"), ([524] * 4, "unsure", "unsure"),
            (["hang up"] * 4, "unsure", "unsure"), (["silence"], "unsure", "unsure"),
            # The first try was stored, so the second one meets itself.
            (["stored, then 500"], "unsure", "unsure"), (["stored, then silence"], "unsure", "unsure"),
        ):
            for old, want in ((None, good), ('"old"', bad)):
                with self.subTest(faults=faults, old=old):
                    self.server.objects = {"/trains/late ones+/a": (b"", '"new"', {})} if old else {}
                    self.server.faults = list(faults)
                    got = self.bucket(f"print((await bucket.put('a', 'x', {json.dumps(old)})).state);", patience=700)
                    self.assertEqual(got, want)

    def test_a_write_that_may_be_stored_is_unsure_also_when_the_next_try_is_refused(self):
        for status in (400, 403, 501):
            with self.subTest(status=status):
                self.server.objects, self.server.faults = {}, ["stored, then 500", status]
                got = self.bucket("print(await bucket.put('a', 'x', null).then((p) => p.state, (e) => `refused, unsure: ${e.unsure}`));")
                self.assertEqual(list(self.server.objects), ["/trains/late ones+/a"])
                self.assertEqual(got, "unsure")

    def test_an_answer_that_is_cut_off_is_an_error(self):
        for call in ("bucket.list()", "bucket.get('a')"):
            with self.subTest(call=call):
                self.server.faults = ["cut off"] * 4
                unsure, message, _ = self.bucket(f"print(show(await failure({call})));")
                self.assertTrue(unsure)
                self.assertIn("did not answer", message)

    def test_a_change_of_an_object_that_is_gone_is_lost(self):
        self.assertEqual(self.bucket("""print(await bucket.put("a", "x", '"old"'));"""), {"state": "lost"})
        self.assertEqual(self.server.objects, {})

    def test_only_one_of_many_writers_is_first(self):
        got = self.bucket("print((await Promise.all(Array.from({ length: 20 }, (_, i) => bucket.put('a', String(i), null)))).map((p) => p.state).sort());")
        self.assertEqual(got, ["lost"] * 19 + ["stored"])

    def test_a_list_reads_all_pages(self):
        self.server.objects = {f"/trains/late ones+/plans/{i:04}.md": (b"x" * (i % 7), f'"{i}"', {}) for i in range(2500)}
        self.server.objects["/trains/late ones+ and more/plans/x.md"] = (b"", '"x"', {})
        self.server.faults = [None, 503]
        got = self.bucket("print(await bucket.list());")
        self.assertEqual(got, [{"key": f"plans/{i:04}.md", "etag": f'"{i}"', "size": i % 7} for i in range(2500)])
        self.assertEqual(len(self.server.seen), 4)

    def test_a_list_that_is_not_complete_is_an_error(self):
        whole = "<ListBucketResult><IsTruncated>true</IsTruncated>{}</ListBucketResult>"
        again = whole.format("<NextContinuationToken>a</NextContinuationToken>")
        for faults in (["<html>Sign in</html>"], [""], ["<ListBucketResult><Contents><Key>late ones+/a</Key></Contents>"], [whole.format("")], [whole.format("<NextContinuationToken></NextContinuationToken>")], ["<ListBucketResult></ListBucketResult>"], [again, again], [500] * 4, [again, *[500] * 4]):
            with self.subTest(faults=faults):
                self.server.faults = list(faults)
                unsure, message, _ = self.bucket("print(show(await failure(bucket.list())));")
                self.assertTrue(unsure)
                self.assertIn("the S3 server of the plans", message)

    def test_a_read_says_if_it_can_work_later(self):
        for faults, unsure, words in (([500] * 4, True, "500 Invented"), (["silence"], True, "timeout"), (["hang up"] * 4, True, "did not answer"), ([403], False, "403 Invented. The key needs"), ([501], False, "501 Invented")):
            with self.subTest(faults=faults):
                self.server.faults = list(faults)
                got = self.bucket("print(show(await failure(bucket.get('a'))));", patience=700)
                self.assertEqual((got[0], got[2]), (unsure, False))
                self.assertIn(words, got[1])
        got = self.bucket("print(show(await failure(bucket.get('a'))));", self.address(port=free_port()))
        self.assertEqual(got, [True, "the S3 server of the plans did not answer (ECONNREFUSED)", False])

    def test_a_write_that_is_refused_is_an_error(self):
        for status in (400, 403, 501):
            self.server.faults = [status]
            got = self.bucket("print(show(await failure(bucket.put('a', 'x', null))));")
            self.assertEqual((got[0], got[2]), (False, False))
            self.assertIn(f"{status} Invented", got[1])
        self.assertEqual(self.server.objects, {})

    def test_a_weak_etag_still_works_as_a_condition(self):
        self.server.weak = "W/"
        got = self.bucket("""
            await bucket.put("a", "1", null);
            const { etag } = await bucket.get("a");
            print([await bucket.get("a", etag), (await bucket.put("a", "2", etag)).state]);
        """)
        self.assertEqual(got, ["same", "stored"])

    def test_a_key_stays_in_the_folder(self):
        got = self.bucket("""
            const wrong = ["../x", "a/../../x", "./a", "a//b", "", "/a", "a/"];
            print(await Promise.all(wrong.flatMap((key) => [failure(bucket.get(key)), failure(bucket.put(key, "x", null))]).map(async (e) => (await e)?.name)));
        """)
        self.assertEqual(got, ["RangeError"] * 14)
        self.assertEqual(self.server.seen, [])

    def test_a_write_without_a_usable_condition_or_metadata_is_not_sent(self):
        got = self.bucket("""print([(await failure(bucket.put("a", "x", ""))).message, (await failure(bucket.put("a", "x", null, { metadata: { by: "Zoë" } }))).name]);""")
        self.assertEqual(got, ["the S3 server of the plans gave no ETag, so a change could overwrite another", "RangeError"])
        self.assertEqual(self.server.seen, [])

    def test_only_the_address_names_the_server(self):
        here = f"http://127.0.0.1:{self.server.server_port}"
        got = self.bucket("""
            const { hostOf } = await import(process.argv[2]);
            print([hostOf("s3://trains/a?region=eu-west-1", "x"), hostOf("s3://tra.ins/a?region=eu-west-1", "x"), hostOf("s3://trains/a?endpoint=https://r2.example.com", "x")]);
        """.replace("process.argv[2]", json.dumps(str(APP / "server/bucket.ts"))), env={"AWS_ENDPOINT_URL": here, "AWS_ENDPOINT_URL_S3": here})
        self.assertEqual(got, ["trains.s3.eu-west-1.amazonaws.com", "s3.eu-west-1.amazonaws.com", "r2.example.com"])
        for address, env in (("s3://trains/a?region=x.example.com/", {}), ("s3://trains/a", {"AWS_REGION": "x.example.com/"})):
            self.assertIn("must be like", self.bucket("print(show(await failure(open())));", address, env=env)[1])

    def test_http_goes_only_to_this_computer(self):
        for host, is_good in (("127.0.0.1:1", True), ("localhost", True), ("[::1]:9", True), ("r2.example.com", False), ("127.0.0.1.example.com", False), ("10.0.0.1", False)):
            with self.subTest(host=host):
                got = self.bucket("print(await open().then(() => null, (e) => e.message));", f"s3://trains/a?endpoint=http://{host}", env={})
                self.assertIsNone(got) if is_good else self.assertIn("must start with https://", got)

    def test_no_error_shows_a_key(self):
        for env, address, words in (
            ({"AWS_SECRET_ACCESS_KEY": ""}, None, "the plans in S3 need AWS_ACCESS_KEY_ID"),
            ({"AWS_ACCESS_KEY_ID": "hunter2\nx"}, None, "a line break"), ({"AWS_SESSION_TOKEN": "hunter2\u20ac"}, None, "another character"),
            ({}, "s3://ann:hunter2@trains/a", "the address of the plans"), ({}, "s3://trains/a?secret=hunter2", "the address of the plans"),
            ({"AWS_SECRET_ACCESS_KEY": "hunter2-wrong"}, None, "403 SignatureDoesNotMatch"),
        ):
            with self.subTest(words=words, env=env):
                _, message, shown = self.bucket("print(show(await failure(open().then((b) => b.get('a')))));", address, env=env)
                self.assertIn(words, message)
                self.assertNotIn("hunter2", message)
                self.assertFalse(shown)

    def test_a_server_that_ignores_the_conditions_is_found(self):
        self.assertEqual(self.bucket("print(await bucket.checkConditions());"), True)
        for faults, want in ((["", ""], "ignores If-None-Match or If-Match"), ([None, 412, ""], "ignores"), (["silence"], False)):
            self.server.faults = list(faults)
            self.server.objects = {}
            got = self.bucket("print(await bucket.checkConditions().catch((e) => e.message));", patience=700)
            self.assertIn(want, got) if want else self.assertIs(got, False)

    def test_the_check_of_the_conditions_writes_no_key_twice_in_a_second(self):
        """R2 takes about one write in a second for one key, and answers 429 to the others."""
        self.server.strict = True
        for name in ("a new bucket", "a known bucket"):
            with self.subTest(name):
                self.server.written = {}
                self.assertIs(self.bucket("print(await bucket.checkConditions());"), True)
                self.assertEqual(self.server.refused, [])

    def test_an_error_of_r2_says_so_and_names_the_keys(self):
        home = self.dir / "home"
        file = home / ".config/workstream-board/r2.env"
        file.parent.mkdir(parents=True)
        address = "s3://trains/board?endpoint=https://0123abcd.r2.cloudflarestorage.com"
        script = """
            let status = 401;
            globalThis.fetch = async () => new Response("<Error><Code>Unauthorized</Code></Error>", { status });
            const told = [];
            for (status of [401, 403, 500]) told.push((await failure(bucket.get("a"))).message);
            globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
            told.push((await failure(bucket.get("a"))).message);
            print(told);
        """
        env = {"HOME": str(home), "XDG_CONFIG_HOME": ""}
        for where in ("AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY in the environment", "~/.config/workstream-board/r2.env"):
            with self.subTest(where):
                if where.startswith("~"):
                    file.write_text("AWS_ACCESS_KEY_ID=hunter2\nAWS_SECRET_ACCESS_KEY=hunter2\n")
                    file.chmod(0o600)
                told = self.bucket("const bucket = await open();\n" + script, address, env=env)
                for message in told[:2]:
                    self.assertTrue(message.startswith(f"Cloudflare refused the key. Check {where}."), message)
                self.assertEqual([m.split(" (")[0] for m in told[2:]], ["Cloudflare R2 answered 500 Unauthorized", "Cloudflare R2 did not answer"])
                self.assertNotIn("S3", "".join(told))
                self.assertNotIn("hunter2", "".join(told))

    def test_the_package_for_signatures_is_loaded_only_when_a_bucket_opens(self):
        got = self.bucket("""
            const { registerHooks } = await import("node:module");
            let loaded = 0;
            registerHooks({ load(url, context, next) { if (url.includes("aws4fetch")) loaded++; return next(url, context); } });
            const before = loaded;
            await open();
            print([before, loaded]);
        """, env={})
        self.assertEqual(got, [0, 1])


@needs_r2
class LocalR2Spec(MessageCase):
    """The same client against Cloudflare's own local R2."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(remove, folder)
        cls.r2 = LocalR2(folder.name)
        cls.addClassCleanup(cls.r2.stop)
        cls.r2.start()

    def bucket(self, script, *args, env=None):
        clean = {k: v for k, v in os.environ.items() if not k.startswith("AWS_")}
        return self.node(f"""
            const {{ openBucket }} = await import("{APP / 'server/bucket.ts'}");
            const bucket = await openBucket(process.argv[1], "the plans");
        """ + script, self.r2.address(f"late ones+/{self._testMethodName}"), *args, env={**clean, **self.r2.KEY, **(env or {})})

    def test_an_object_is_written_read_and_changed(self):
        got = self.bucket("""
            const key = "plans/trains/STATE.md";
            const none = await bucket.get(key);
            const first = await bucket.put(key, "Zürich", null, { type: "text/markdown", metadata: { Machine: "laptop" } });
            const again = await bucket.put(key, "x", null);
            const found = await bucket.get(key);
            const same = await bucket.get(key, first.etag);
            const second = await bucket.put(key, "two", first.etag);
            const late = await bucket.put(key, "three", first.etag);
            const gone = await bucket.put("plans/trains/none.md", "x", first.etag);
            const last = await bucket.get(key, first.etag);
            print([none, first.state, again.state, found.body.toString(), found.metadata, found.etag === first.etag, same, second.state, late.state, gone.state,
              last.body.toString(), last.metadata, (await bucket.list()).map((o) => [o.key, o.size, o.etag === last.etag]), await bucket.checkConditions()]);
        """)
        self.assertEqual(got, [None, "stored", "lost", "Zürich", {"machine": "laptop"}, True, "same", "stored", "lost", "lost",
                               "two", {}, [["plans/trains/STATE.md", 3, True]], True])

    def test_a_deletion_mark_is_written_and_taken_back(self):
        got = self.bucket("""
            const { etag } = await bucket.put("a.md", "text", null);
            const mark = await bucket.put("a.md", "", etag, { metadata: { deleted: "2026-12-31T10:00:00Z", machine: "laptop" } });
            const late = await bucket.put("a.md", "a change that did not see it", etag);
            const marked = await bucket.get("a.md", etag);
            const back = await bucket.put("a.md", "text", mark.etag);
            const last = await bucket.get("a.md");
            print([mark.state, late.state, marked.body.length, marked.metadata, back.state, last.body.toString(), last.metadata]);
        """)
        self.assertEqual(got, ["stored", "lost", 0, {"deleted": "2026-12-31T10:00:00Z", "machine": "laptop"}, "stored", "text", {}])

    def test_a_deletion_mark_with_the_same_text_has_the_same_etag(self):
        """So such a mark is not seen by a reader that asks only for changes. An empty file with an empty mark is one case."""
        got = self.bucket("""
            const { etag } = await bucket.put("a.md", "", null);
            const mark = await bucket.put("a.md", "", etag, { metadata: { deleted: "yes" } });
            print([mark.state, mark.etag === etag, await bucket.get("a.md", etag), (await bucket.get("a.md")).metadata]);
        """)
        self.assertEqual(got, ["stored", True, "same", {"deleted": "yes"}])

    def test_only_one_of_many_writers_is_first(self):
        got = self.bucket("""
            // Each text is new, because the same text has the same ETag.
            const race = async (old, round) => (await Promise.all(Array.from({ length: 10 }, (_, i) => bucket.put("a", `${round} ${i}`, old)))).map((p) => p.state).sort();
            const rounds = [await race(null, 0)];
            for (let i = 1; i < 10; i++) rounds.push(await race((await bucket.get("a")).etag, i));
            print(rounds);
        """)
        self.assertEqual(got, [["lost"] * 9 + ["stored"]] * 10)

    def test_a_list_reads_all_pages(self):
        got = self.bucket("""
            const keys = Array.from({ length: 1005 }, (_, i) => `plans/${String(i).padStart(4, "0")} é&.md`);
            const states = new Set();
            for (let i = 0; i < keys.length; i += 50) for (const p of await Promise.all(keys.slice(i, i + 50).map((key) => bucket.put(key, "x", null)))) states.add(p.state);
            let pages = 0;
            const real = fetch;
            globalThis.fetch = (...a) => (pages++, real(...a));
            const list = await bucket.list("plans/");
            print([[...states], list.length, pages, JSON.stringify(list.map((o) => o.key)) === JSON.stringify(keys)]);
        """)
        self.assertEqual(got, [["stored"], 1005, 2, True])

    def names(self, names):
        return self.bucket("""
            const wrong = {};
            for (const name of JSON.parse(process.argv[2])) {
              const key = `plans/a/${name}`;
              try {
                await bucket.put(key, name, null);
                const text = (await bucket.get(key))?.body.toString();
                const listed = (await bucket.list(key)).map((o) => o.key);
                if (text !== name || listed.length !== 1 || listed[0] !== key) wrong[name] = [text, listed];
              } catch (error) {
                wrong[name] = error.message;
              }
            }
            print(wrong);
        """, json.dumps(names))

    def test_names_with_spaces_accents_emoji_and_most_signs_work(self):
        self.assertEqual(self.names(["my notes.md", "Zoë.md", "Zoe\u0308.md", "日本.md", "🚂.md", "50%.md", "%20.md", *(f"x{c}y.md" for c in '"#$%&+,-.:;<=>?@[\\]^_`{|}~')]), {})

    def test_names_with_brackets_quotes_stars_and_exclamation_marks_work(self):
        self.assertEqual(self.names(["notes (old).md", *(f"x{c}y.md" for c in "!'()*")]), {})

    def test_a_folder_with_brackets_quotes_stars_and_exclamation_marks_works(self):
        got = self.node(f"""
            const {{ openBucket }} = await import("{APP / 'server/bucket.ts'}");
            const bucket = await openBucket(process.argv[1], "the plans");
            const put = await bucket.put("a.md", "text", null);
            print([put.state, (await bucket.get("a.md"))?.body.toString(), (await bucket.list()).map((o) => o.key)]);
        """, self.r2.address("it's (old)!*"), env={**{k: v for k, v in os.environ.items() if not k.startswith("AWS_")}, **self.r2.KEY})
        self.assertEqual(got, ["stored", "text", ["a.md"]])

    def test_a_wrong_key_is_refused_and_not_shown(self):
        script = "const error = await failure(%s); print([error.unsure, error.message, JSON.stringify(error, Object.getOwnPropertyNames(error))]);"
        for call in ("bucket.get('a')", "bucket.put('a', 'x', null)", "bucket.list()"):
            with self.subTest(call=call):
                unsure, message, all_of_it = self.bucket(script % call, env={"AWS_SECRET_ACCESS_KEY": "hunter2"})
                self.assertIs(unsure, False)
                self.assertIn("403 SignatureDoesNotMatch", message)
                self.assertNotIn("hunter2", all_of_it)
                self.assertNotIn(self.r2.KEY["AWS_ACCESS_KEY_ID"], all_of_it)


if __name__ == "__main__":
    unittest.main()
