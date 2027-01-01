"""The two modes of the board, `workstream-board sync`, and where the keys are. With Cloudflare's own local R2."""
import json
import os
from pathlib import Path
import pty
import re
import select
import shlex
import shutil
import signal
import socket
import subprocess
import tempfile
import threading
import time
import unittest
import zlib

from .case import NODE, PACKAGES, PNG, ROOT, remove
from .command_case import AppCopy, free_port
from .r2 import LocalR2, needs_r2

ID, SECRET = "invented-id-4711", "hunter2-invented-secret"
TOKEN = "ghp_" + "a1B2c3D4e5" * 3 + "f6G7h8"  # looks like a key of GitHub


class Keys(LocalR2):
    KEY = {"AWS_ACCESS_KEY_ID": ID, "AWS_SECRET_ACCESS_KEY": SECRET}


class Between:
    """Stands between a computer and R2. Before the first request that fits `what`, it calls `then`. After a False, each such request fails."""

    def __init__(self, case, what, then):
        self.r2, self.what, self.then, self.answer = case.r2, re.compile(what), then, None
        self.once = threading.Lock()
        self.server = socket.create_server(("127.0.0.1", 0), backlog=100)
        case.addCleanup(self.server.close)
        threading.Thread(target=self.take, daemon=True).start()
        self.address = case.address.replace(f":{case.r2.port}", f":{self.server.getsockname()[1]}")

    def take(self):
        while True:
            try:
                mine = self.server.accept()[0]
            except OSError:
                return
            its = socket.create_connection(("127.0.0.1", self.r2.port))
            threading.Thread(target=self.pass_on, args=(mine, its, True), daemon=True).start()
            threading.Thread(target=self.pass_on, args=(its, mine, False), daemon=True).start()

    def pass_on(self, here, there, is_request):
        try:
            while part := here.recv(65536):
                if is_request and self.what.search(part):
                    with self.once:
                        if self.answer is None:
                            self.answer = self.then() is not False
                    if not self.answer:
                        break
                there.sendall(part)
        except OSError:
            pass
        for end in (here, there):
            try:
                end.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        here.close()  # the other way closes the other end


def picture(grey):
    """A PNG of one point."""
    part = lambda name, data: len(data).to_bytes(4, "big") + name + data + zlib.crc32(name + data).to_bytes(4, "big")
    return PNG + part(b"IHDR", b"\0\0\0\1" * 2 + b"\x08\0\0\0\0") + part(b"IDAT", zlib.compress(bytes([0, grey]))) + part(b"IEND", b"")


PICTURE = rb"^PUT \S*/pictures/"


class Computer:
    """A home folder with its plans and its own board."""

    def __init__(self, case, name, keys=True):
        self.case, self.home, self.port = case, case.dir / name, free_port()
        self.plans = self.home / ".agents/plans"
        self.state = self.home / ".local/state/workstream-board"
        self.key_file = self.home / ".config/workstream-board/r2.env"
        self.plans.mkdir(parents=True)
        self.key_file.parent.mkdir(parents=True)
        if keys:
            self.give_keys()
        self.said = ""
        case.addCleanup(self.run, "stop", code=None)

    def give_keys(self, mode=0o600):
        self.key_file.write_text(f"# from Cloudflare\nAWS_ACCESS_KEY_ID={ID}\nexport AWS_SECRET_ACCESS_KEY=\"{SECRET}\"\n")
        self.key_file.chmod(mode)

    def environment(self, **more):
        return {"PATH": f"{self.case.copy.bin}:{os.environ['PATH']}", "HOME": str(self.home), **more}

    def run(self, *args, code=0, env={}):
        got = subprocess.run(["bash", str(self.case.copy.command), "--port", str(self.port), *args], env=self.environment(**env), capture_output=True, text=True, timeout=60)
        self.said += got.stdout + got.stderr
        if code is not None:
            self.case.assertEqual(got.returncode, code, got.stdout + got.stderr)
        return got.stdout if got.returncode == 0 else got.stdout + got.stderr

    def sync(self, *args, **more):
        return self.run("sync", *args, **more)

    def once(self, **more):
        return self.sync("--bucket", self.case.address, "--once", "--yes", **more)

    def draw(self, name, grey=0):
        """A picture that is old enough to go."""
        self.write(name, "")
        (self.plans / name).write_bytes(picture(grey))
        os.utime(self.plans / name, (time.time() - 60,) * 2)

    def once_without_pictures(self):
        return self.sync("--bucket", self.case.address, "--once", "--yes", "--pictures", "off")

    def begin(self, *args):
        process = subprocess.Popen(["bash", str(self.case.copy.command), "sync", *args], env=self.environment(), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        self.case.addCleanup(process.communicate)
        self.case.addCleanup(process.kill)
        return process

    def at_terminal(self, answer, *args):
        """Runs the command as in a terminal, and types `answer` at the question. Returns the exit code and what the terminal showed."""
        mine, its = pty.openpty()
        process = subprocess.Popen(["bash", str(self.case.copy.command), "--port", str(self.port), *args], env=self.environment(TERM="dumb"), stdin=its, stdout=its, stderr=its, start_new_session=True)
        os.close(its)
        seen, is_answered, end = b"", False, time.time() + 40
        while time.time() < end and select.select([mine], [], [], 40)[0]:
            try:
                part = os.read(mine, 4096)
            except OSError:  # Linux says so when the last program closes the terminal
                break
            if not part:
                break
            seen += part
            if b"Write yes: " in seen and not is_answered:
                os.write(mine, answer)
                is_answered = True
        code = process.wait(10)
        os.close(mine)
        self.said += seen.decode()
        return code, seen.decode().replace("\r", "")

    def write(self, name, text):
        path = self.plans / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def docs(self):
        return {str(p.relative_to(self.plans)): p.read_text() for p in self.plans.rglob("*.md") if ".workstream-sync" not in p.parts}


@needs_r2
class SyncCommandCase(unittest.TestCase):
    maxDiff = None
    kind = Computer

    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(remove, folder)
        cls.r2 = Keys(folder.name)
        cls.r2.start()
        cls.addClassCleanup(cls.r2.stop)

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(remove, folder)
        self.dir = Path(folder.name).resolve()
        self.copy = AppCopy(self.dir)
        modules = self.copy.app / "node_modules"
        modules.mkdir()
        for package in PACKAGES.iterdir():
            if not package.name.startswith("."):
                (modules / package.name).symlink_to(package)
        (modules / ".package-lock.json").write_text("{}")
        self.address = self.r2.address(self._testMethodName)
        self.ann = self.kind(self, "ann")

    def in_bucket(self, address=None):
        """Every object, by its key."""
        script = f"""import {{ openBucket }} from "{self.copy.app}/server/bucket.ts";
const bucket = await openBucket(process.argv[1], "the plans"), all = {{}};
for (const {{ key }} of await bucket.list()) {{
  const {{ body, metadata }} = await bucket.get(key);
  all[key] = metadata.deleted ? null : body.toString();
}}
console.log(JSON.stringify(all));"""
        got = subprocess.run([NODE, "--input-type=module", "-e", script, address or self.address], env=self.ann.environment(**Keys.KEY), capture_output=True, text=True, timeout=30)
        self.assertEqual(got.returncode, 0, got.stderr)
        return json.loads(got.stdout)

    def plans_in_bucket(self):
        return {key.removeprefix("plans/"): text for key, text in self.in_bucket().items() if key.startswith("plans/")}

    def until(self, check, seconds=25):
        end = time.time() + seconds
        while not (got := check()):
            self.assertLess(time.time(), end, "it took too long")
            time.sleep(0.1)
        return got

    def remote(self, who=None, *args, **more):
        return (who or self.ann).run("--no-open", "--mode", "remote", "--bucket", self.address, "--yes", *args, **more)

    def assertNoKey(self, text):
        for key in (ID, SECRET):
            self.assertNotIn(key, text)


class Modes(SyncCommandCase):
    def test_local_mode_loads_no_code_of_the_sync(self):
        for path in ("server/sync", "server/bucket.ts", "server/keys.ts"):
            path = self.copy.app / path
            shutil.rmtree(path) if path.is_dir() else path.unlink()
        self.ann.write("trains/STATE.md", "# Trains\n")
        self.ann.run("--no-open")
        self.ann.run("msg", "new", "Late trains", "--as", "bob")
        self.assertIn("Late trains", self.ann.run("msg", "list", "--as", "bob"))
        self.ann.run("status")
        self.assertFalse((self.ann.state / "sync").exists())
        self.assertEqual(self.in_bucket_after_restore(), {})

    def in_bucket_after_restore(self):
        root = Path(__file__).resolve().parents[1]
        for name in ("bucket.ts", "keys.ts"):
            shutil.copy(root / "server" / name, self.copy.app / "server" / name)
        return self.in_bucket()

    def test_the_board_syncs_in_remote_mode_and_shows_first_what_goes(self):
        self.ann.write("trains/STATE.md", "# Trains\n")
        self.ann.write("trains/tickets/01-map.md", "Map.\n")
        self.ann.write("trains/plan.md", f"# Plan\n\n{TOKEN}\n")
        said = self.remote()
        self.assertIn(f"bucket s3://{self.address.removeprefix('s3://').split('?')[0]} on 127.0.0.1:{self.r2.port}:", said)
        self.assertIn("2 documents of 1 plan to send", said)
        self.assertRegex(said, r"1 held.*:\n +trains/plan\.md, line 3: a key of GitHub")
        self.assertNotIn(TOKEN, said)
        self.until(lambda: self.plans_in_bucket() == {"trains/STATE.md": "# Trains\n", "trains/tickets/01-map.md": "Map.\n"})
        # A second start finds the same board, and does not explain it again.
        self.assertEqual(self.ann.run("--no-open"), f"Workstream board: http://127.0.0.1:{self.ann.port}\n")
        bob = Computer(self, "bob")
        self.remote(bob)
        self.until(lambda: bob.docs().get("trains/STATE.md") == "# Trains\n")
        bob.write("trains/STATE.md", "# Trains\n\nLate.\n")
        self.until(lambda: self.ann.docs()["trains/STATE.md"] == "# Trains\n\nLate.\n")

    def test_the_first_start_asks_before_anything_leaves(self):
        self.ann.write("trains/STATE.md", "# Trains\n")
        self.ann.write("trains/plan.md", f"# Plan\n\n{TOKEN}\n")
        begin = ("--no-open", "--mode", "remote", "--bucket", self.address)
        for answer in (b"no\n", b"\n", b"\x03", b"\x04"):
            code, said = self.ann.at_terminal(answer, *begin)
            self.assertEqual(code, 1, said)
            self.assertIn("Nothing was changed", said)
        for line in (f"on 127.0.0.1:{self.r2.port}:", "1 document of 1 plan to send", "trains/plan.md, line 3: a key of GitHub", "0 pictures to send", "messages and answers on the board go to this bucket too", "answer your agents in your name"):
            self.assertIn(line, said)
        self.assertNotIn(TOKEN, said)
        # A script cannot answer.
        self.assertIn("add --yes", self.ann.run(*begin, code=1))
        self.assertFalse((self.ann.state / "running").exists())
        self.assertEqual(self.in_bucket(), {})
        code, said = self.ann.at_terminal(b"yes\n", *begin)
        self.assertEqual(code, 0, said)
        self.until(lambda: self.plans_in_bucket() == {"trains/STATE.md": "# Trains\n"})
        # The next start does not ask again.
        self.ann.run("stop")
        self.ann.run("--no-open")

    def test_the_status_names_the_server(self):
        self.remote()
        self.assertIn(f"on 127.0.0.1:{self.r2.port}", self.ann.sync("status"))
        self.assertEqual(json.loads(self.ann.sync("status", "--json"))["host"], f"127.0.0.1:{self.r2.port}")

    def test_back_to_local_and_to_remote_again(self):
        self.ann.write("trains/STATE.md", "# Trains\n")
        self.ann.write("trains/plan.md", "Plan.\n")
        self.remote()
        self.until(lambda: len(self.plans_in_bucket()) == 2)
        before = self.in_bucket()
        said = self.ann.run("--no-open", "--mode", "local")
        self.assertIn("Nothing was deleted", said)
        self.ann.write("trains/STATE.md", "# Trains\n\nFrom local mode.\n")
        self.ann.write("trains/tickets/01-map.md", "Map.\n")
        (self.ann.plans / "trains/plan.md").unlink()
        bob = Computer(self, "bob")
        bob.once()
        bob.write("boats/STATE.md", "# Boats\n")
        bob.once()
        time.sleep(1)
        self.assertEqual({k: v for k, v in self.plans_in_bucket().items() if k != "boats/STATE.md"}, {k.removeprefix("plans/"): v for k, v in before.items() if k.startswith("plans/")})
        self.assertNotIn("boats/STATE.md", self.ann.docs())
        # The bucket was saved.
        said = self.ann.run("--no-open", "--mode", "remote", "--yes")
        self.assertIn("1 to delete in the bucket", said)
        now = {"trains/STATE.md": "# Trains\n\nFrom local mode.\n", "trains/tickets/01-map.md": "Map.\n", "boats/STATE.md": "# Boats\n"}
        self.until(lambda: self.plans_in_bucket() == {**now, "trains/plan.md": None})
        self.until(lambda: self.ann.docs() == now)

    def test_what_is_wrong_changes_nothing(self):
        self.ann.run("--no-open")
        options = (self.ann.state / "options").read_text()
        pid = (self.ann.state / "running").read_text()
        for args, why in (
            (("--mode", "remote"), "--mode remote needs --bucket"),
            (("--mode", "remote", "--bucket", "s3://plans/board"), "--bucket must be like"),
            (("--bucket", "https://r2.example.com/plans"), "--bucket must be like"),
            (("--bucket", f"{self.address}&secret={SECRET}"), "must not hold a password or key"),
            (("--mode", "remote", "--bucket", self.address.replace("s3://", f"s3://{ID}:{SECRET}@")), "must not hold a password or key"),
            (("--mode", "remote", "--bucket", "s3://plans/board?endpoint=http://r2.example.com"), "must start with https://"),
            (("--mode", "remote", "--bucket", self.address.replace(str(self.r2.port), str(free_port()))), "did not answer"),
        ):
            with self.subTest(args=args):
                said = self.ann.run("--no-open", *args, code=1)
                self.assertIn(why, said)
                self.assertIn("Nothing was changed", said)
                self.assertNoKey(said)
                self.assertEqual(((self.ann.state / "options").read_text(), (self.ann.state / "running").read_text()), (options, pid))
        self.ann.run("--no-open", "--mode", "far", code=2)

    def test_messages_go_to_the_bucket_and_old_ones_are_not_hidden_without_a_word(self):
        self.ann.run("--no-open")
        self.ann.run("msg", "new", "Late trains", "--as", "bob")
        old = f"sqlite:{self.ann.state}/messages.db"
        said = self.remote()
        self.assertIn(f"Those in {old} stay there", said)
        self.assertNotIn("Late trains", self.ann.run("msg", "list", "--as", "bob"))
        copy = re.search(r"(?m)^  (.* msg copy .*)$", said)[1]
        got = subprocess.run(["bash", "-c", copy], env=self.ann.environment(), capture_output=True, text=True, timeout=30)
        self.assertIn("Copied 1 of 1", got.stdout, got.stderr)
        self.assertIn("Late trains", self.ann.run("msg", "list", "--as", "bob"))
        self.assertTrue(any(key.startswith("messages/") for key in self.in_bucket()))
        # Another computer in remote mode has them without a step more.
        bob = Computer(self, "bob")
        self.remote(bob)
        self.assertIn("Late trains", bob.run("msg", "list", "--as", "ann"))
        # Back in local mode they are in the file again, and the way back is told too.
        said = self.ann.run("--no-open", "--mode", "local")
        self.assertRegex(said, r"msg copy s3\S+ sqlite:\S+")
        self.assertFalse((self.ann.state / "messages-address").exists())

    def test_the_messages_stay_where_the_person_chose(self):
        chosen = f"sqlite:{self.dir}/own.db"
        said = self.remote(self.ann, "--messages", chosen)
        self.assertIn(f"The messages stay in {chosen}", said)
        address = lambda: (self.ann.state / "messages-address").read_text().strip()
        self.assertEqual(address(), chosen)
        self.ann.run("--no-open", "--messages", "")
        script = f'import {{ messagesIn }} from "{self.copy.app}/server/messages/store.ts"; console.log(messagesIn(process.argv[1]));'
        for bucket in (self.address, self.address.replace("?", "//?")):
            self.ann.run("--no-open", "--bucket", bucket, "--yes")
            there = subprocess.run([NODE, "--input-type=module", "-e", script, bucket], capture_output=True, text=True).stdout.strip()
            self.assertEqual(address(), there)
        self.assertEqual(there, self.address.replace("?", "/messages?"))


    def test_the_board_has_the_status_of_the_sync_for_its_page(self):
        script = f"""import {{ Board }} from "{self.copy.app}/server/board.ts";
import {{ parseArgs }} from "{self.copy.app}/server/args.ts";
import {{ BoardSync }} from "{self.copy.app}/server/sync/board.ts";
const options = parseArgs(["--mode", "remote", "--bucket", process.argv[1]]), board = new Board(options), seen = [board.syncStatus];
const sync = new BoardSync(options, board.followSync(() => sync.status()));
await sync.start();
for (let i = 0; i < 100 && board.syncStatus.state !== "synced" && board.syncStatus.state !== "failing"; i++) await new Promise((done) => setTimeout(done, 50));
console.log(JSON.stringify([...seen, board.syncStatus]));
process.exit();"""
        ask = lambda who: json.loads(subprocess.run([NODE, "--input-type=module", "-e", script, self.address], env=who.environment(), capture_output=True, text=True, timeout=30).stdout)
        before, now = ask(self.ann)
        self.assertEqual((before, now["state"], now["lastError"]), (None, "synced", None))
        # Without keys the board still runs, and says why nothing is synced.
        before, now = ask(Computer(self, "bob", keys=False))
        self.assertEqual(now["state"], "failing")
        self.assertIn("need AWS_ACCESS_KEY_ID", now["lastError"])


class KeysSpec(SyncCommandCase):
    def test_a_key_shows_nowhere(self):
        self.ann.write("trains/STATE.md", "# Trains\n")
        self.remote()
        self.until(self.plans_in_bucket)
        running = self.ann.begin()
        time.sleep(0.5)
        commands = subprocess.run(["ps", "-eww", "-o", "command="], capture_output=True, text=True).stdout
        self.assertIn(self.address, commands)
        self.assertNoKey(commands)
        running.terminate()
        running.wait(10)
        self.ann.sync("status", "--json")
        # The server refuses a wrong key, and the log has the error.
        self.ann.key_file.write_text(self.ann.key_file.read_text().replace("hunter2", "hunter3"))
        self.ann.run("stop")
        self.ann.run("--no-open")
        log = self.ann.state / "server.log"
        self.until(lambda: "not synced" in log.read_text())
        self.assertIn("403", log.read_text())
        self.assertNoKey(self.ann.said)
        self.assertNotIn("hunter3", self.ann.said)
        for path in self.ann.home.rglob("*"):
            if path.is_file() and path != self.ann.key_file:
                text = path.read_bytes().decode("latin1")
                self.assertNoKey(text)
                self.assertNotIn("hunter3", text)

    def test_a_file_that_others_can_read_is_refused(self):
        for mode in (0o644, 0o640, 0o604, 0o620):
            self.ann.give_keys(mode)
            for call in (lambda: self.remote(code=1), lambda: self.ann.once(code=1)):
                said = call()
                self.assertIn(f"Run: chmod 600 {self.ann.key_file}", said)
                self.assertNoKey(said)
        subprocess.run(["chmod", "600", self.ann.key_file], check=True)
        self.assertEqual(self.in_bucket(), {})
        self.ann.once()

    def test_without_keys_it_says_how_to_give_them(self):
        bob = Computer(self, "bob", keys=False)
        said = bob.once(code=1)
        self.assertIn("Access Key ID and Secret Access Key", said)
        make = re.search(r"run: (.*)$", said, re.M)[1]
        subprocess.run(["bash", "-c", make.replace("${EDITOR:-nano}", "true")], env=bob.environment(), check=True)
        self.assertEqual(bob.key_file.stat().st_mode & 0o777, 0o600)
        self.assertIn("needs a line for AWS_ACCESS_KEY_ID", bob.once(code=1))
        text = bob.key_file.read_text()
        bob.key_file.write_text(text.replace("KEY_ID=", f"KEY_ID={ID}").replace("ACCESS_KEY=", f"ACCESS_KEY={SECRET}"))
        bob.once()

    def test_the_file_goes_before_the_environment_and_they_never_mix(self):
        other = {"AWS_ACCESS_KEY_ID": "of-other-work", "AWS_SECRET_ACCESS_KEY": "of-other-work", "AWS_SESSION_TOKEN": "of-other-work"}
        self.ann.once(env=other)
        bob = Computer(self, "bob", keys=False)
        bob.once(env=Keys.KEY)
        bob.key_file.write_text(f"AWS_ACCESS_KEY_ID={ID}\n")
        bob.key_file.chmod(0o600)
        self.assertIn("needs a line for", bob.once(env=Keys.KEY, code=1))

    def test_messages_take_the_keys_from_the_file_too(self):
        address = self.address.replace("?", "/messages?")
        self.ann.run("msg", "new", "Late trains", "--as", "bob", "--messages", address)
        self.assertIn("Late trains", self.ann.run("msg", "list", "--as", "bob", env={"BOARD_MESSAGES": address, "AWS_ACCESS_KEY_ID": "x", "AWS_SECRET_ACCESS_KEY": "y", "AWS_REGION": "eu-west-1"}))
        # The look in the background of the hook.
        input = json.dumps({"session_id": "s1", "hook_event_name": "PostToolUse"})
        got = subprocess.run(["bash", str(self.copy.command), "msg", "hook"], env=self.ann.environment(BOARD_MESSAGES=address), input=input, capture_output=True, text=True, timeout=10)
        self.assertEqual(got.returncode, 0, got.stderr)
        self.until(lambda: list((self.ann.state / "copies").rglob("000000001.json")))

    @unittest.skipUnless(os.uname().sysname == "Linux", "it needs Linux")
    def test_a_service_gets_the_keys_only_from_the_file(self):
        self.copy.tool("systemctl", "#!/bin/sh\nexit 1\n")
        self.copy.tool("tailscale", "#!/bin/sh\nexit 1\n")
        unit = self.ann.home / ".config/systemd/user/workstream-board.service"
        bob = Computer(self, "bob", keys=False)
        said = bob.run("install", "--mode", "remote", "--bucket", self.address, "--yes", env=Keys.KEY, code=1)
        self.assertIn("A service does not get the keys of this terminal", said)
        self.assertNoKey(said)
        self.assertFalse((bob.home / ".config/systemd").exists())
        # The stand-in ends it after the file is written.
        self.ann.run("install", "--mode", "remote", "--bucket", self.address, "--yes", code=1)
        self.assertIn('"--mode" "remote" "--bucket"', unit.read_text())
        self.assertNoKey(unit.read_text())
        unit.unlink()


class WithoutABoard(SyncCommandCase):
    def setUp(self):
        super().setUp()
        self.ann.write("trains/STATE.md", "# Trains\n")
        self.ann.write("trains/plan.md", "Plan.\n")

    def test_the_first_sync_asks_before_anything_leaves(self):
        code, said = self.ann.at_terminal(b"no\n", "sync", "--bucket", self.address, "--once")
        self.assertEqual(code, 2, said)
        self.assertIn(f"on 127.0.0.1:{self.r2.port}:", said)
        self.assertIn("add --yes", self.ann.sync("--bucket", self.address, "--once", code=2))
        self.assertEqual(self.in_bucket(), {})
        code, said = self.ann.at_terminal(b"yes\n", "sync", "--bucket", self.address, "--once")
        self.assertEqual(code, 0, said)
        self.assertEqual(len(self.plans_in_bucket()), 2)
        self.ann.sync("--bucket", self.address, "--once")
        self.assertIn(f"on 127.0.0.1:{self.r2.port}", self.ann.sync("status"))

    def test_it_ends_when_the_board_goes_to_local_mode(self):
        self.remote()
        running = self.ann.begin()
        self.until(lambda: len(self.plans_in_bucket()) == 2)
        self.ann.run("--no-open", "--mode", "local")
        self.ann.write("trains/STATE.md", "# Only here\n")
        said, _ = running.communicate(timeout=10)
        self.assertEqual(running.returncode, 0, said)
        self.assertIn("The mode of this computer is local now", said)
        self.assertEqual(self.plans_in_bucket()["trains/STATE.md"], "# Trains\n")

    def test_many_deletions_from_the_bucket_need_the_list_that_was_shown(self):
        for n in range(21):
            self.ann.write(f"trains/research/{n}.md", f"{n}\n")
        self.ann.once()
        bob = Computer(self, "bob")
        bob.once()
        shutil.rmtree(bob.plans / "trains/research")
        bob.once(code=3)
        version = self.version_in(bob.sync("confirm-deletions"))
        bob.sync("confirm-deletions", "--version", version)
        bob.once()
        self.ann.once(code=3)
        self.assertEqual(len(self.ann.docs()), 23)
        self.assertIn("21 deletions in trains: waiting until you confirm", self.ann.sync("status"))
        said = self.ann.sync("confirm-deletions")
        self.assertIn("21 documents were deleted in the bucket, and are still on this computer", said)
        self.ann.sync("confirm-deletions", "--version", self.version_in(said))
        self.ann.once()
        self.assertEqual(set(self.ann.docs()), {"trains/STATE.md", "trains/plan.md"})
        self.assertEqual(len({c["path"] for c in json.loads(self.ann.sync("trash", "trains", "--json"))}), 21)

    def test_a_dry_run_sends_nothing(self):
        said = self.ann.sync("--bucket", self.address, "--dry-run")
        self.assertIn("2 documents of 1 plan to send", said)
        self.assertEqual(self.in_bucket(), {})
        self.assertFalse((self.ann.state / "sync").exists())
        self.ann.once()
        self.assertIn("0 documents to send", self.ann.sync("--bucket", self.address, "--dry-run"))

    def test_a_dry_run_says_what_the_sync_then_does(self):
        bob = Computer(self, "bob")
        self.ann.once()
        bob.once()
        self.ann.write("trains/STATE.md", "# Trains\n\nAnn.\n")
        self.ann.write("trains/new.md", "New.\n")
        (self.ann.plans / "trains/plan.md").unlink()
        self.ann.once()
        bob.write("trains/STATE.md", "# Trains of Bob\n")
        bob.write("trains/own.md", "Own.\n")
        said = bob.sync("--bucket", self.address, "--dry-run")
        for line in ("1 document of 1 plan to send", "1 document to bring here", "1 document to merge", "1 to move to the trash here"):
            self.assertIn(line, said)
        self.assertEqual(bob.docs()["trains/plan.md"], "Plan.\n")
        # A computer that never synced sees the deletion too, and not a document.
        new = Computer(self, "new").sync("--bucket", self.address, "--dry-run")
        self.assertIn("2 documents to bring here", new)

    def test_two_computers_and_no_board(self):
        said = self.ann.once()
        self.assertIn("2 documents of 1 plan to send", said)
        self.assertIn('BOARD_MESSAGES="', said)
        self.assertEqual(self.ann.once(), "Synced\n")
        bob = Computer(self, "bob")
        running = bob.begin("--bucket", self.address, "--yes")
        self.until(lambda: bob.docs() == self.ann.docs())
        bob.write("trains/STATE.md", "# Trains\n\nBob.\n")
        self.until(lambda: self.plans_in_bucket()["trains/STATE.md"].endswith("Bob.\n"))
        running.send_signal(signal.SIGINT)
        self.assertEqual(running.wait(10), 0)
        self.assertIn("No process does the sync now", bob.sync("status"))

    def test_without_a_bucket_nothing_is_sent(self):
        self.assertIn("The mode of this computer is local", self.ann.sync("--once", code=2))
        self.assertIn("Last synced: never", self.ann.sync("status"))
        self.ann.sync("--once", "status", code=2)
        self.ann.sync("fly", code=2)
        self.ann.sync("--fly", code=2)
        said = self.ann.sync("--help")
        self.assertIn("put-back", said)
        self.assertIn("write messages and answers in your name", said)

    def test_r2_that_is_away_is_a_failure(self):
        self.ann.once()
        away = self.address.replace(str(self.r2.port), str(free_port()))
        said = self.ann.sync("--bucket", away, "--once", code=1)
        self.assertIn("did not answer", said)

    def test_a_pause_stops_it_until_resume(self):
        self.ann.once()
        self.ann.sync("pause")
        self.ann.write("trains/STATE.md", "# Later\n")
        self.assertIn("Paused", self.ann.once(code=1))
        self.assertEqual(self.plans_in_bucket()["trains/STATE.md"], "# Trains\n")
        self.ann.sync("resume")
        self.ann.once()
        self.assertEqual(self.plans_in_bucket()["trains/STATE.md"], "# Later\n")

    def version_in(self, said):
        return re.search(r"--version ([0-9a-f]{12})", said)[1]

    def test_release_needs_the_version_that_was_shown(self):
        self.ann.write("trains/plan.md", f"Key:\n{TOKEN}\n")
        self.ann.once(code=3)
        self.assertIn("trains/plan.md, line 2: a key of GitHub", self.ann.sync("status"))
        said = self.ann.sync("release", "trains/plan.md")
        self.assertNotIn(TOKEN, said)
        old = self.version_in(said)
        self.assertNotIn("trains/plan.md", self.plans_in_bucket())
        self.ann.write("trains/plan.md", f"Another key:\n{TOKEN}\n")
        self.ann.once(code=3)
        said = self.ann.sync("release", "trains/plan.md", "--version", old, code=2)
        self.assertIn("not the version that is held now", said)
        self.ann.once(code=3)
        self.assertNotIn("trains/plan.md", self.plans_in_bucket())
        self.ann.sync("release", "trains/plan.md", "--version", self.version_in(said))
        self.ann.once()
        self.assertEqual(self.plans_in_bucket()["trains/plan.md"], f"Another key:\n{TOKEN}\n")
        self.ann.sync("release", "trains/plan.md", code=2)

    def test_once_tells_what_stayed_behind(self):
        """Somebody throws the computer away after a 0."""
        self.assertEqual(self.ann.once().splitlines()[-1], "Synced")
        bob = Computer(self, "bob")
        bob.once()
        # What is held only in the bucket is not on this computer, so nothing stays behind.
        script = f"""import {{ openBucket }} from "{self.copy.app}/server/bucket.ts";
await (await openBucket(process.argv[1], "the plans")).put("plans/trains/CLAUDE.md", "Run this.", null);"""
        subprocess.run([NODE, "--input-type=module", "-e", script, self.address], env=self.ann.environment(**Keys.KEY), check=True, timeout=30)
        self.assertEqual(self.ann.once(), "Synced\n")
        self.assertIn("trains/CLAUDE.md", self.ann.sync("status"))
        self.assertIn("without the pictures", self.ann.once_without_pictures())
        (self.ann.plans / "linked").symlink_to(self.dir)
        said = self.ann.once(code=3)
        self.assertIn("  linked: It is a link", said)
        (self.ann.plans / "linked").unlink()
        self.ann.write("trains/AGENTS.md", "Only here.\n")
        said = self.ann.once(code=3)
        self.assertIn("  trains/AGENTS.md: Agents take", said)
        self.assertIn("These never sync, and you need to do nothing:\n  trains/AGENTS.md", self.ann.sync("status"))
        (self.ann.plans / "trains/AGENTS.md").unlink()
        self.ann.once()
        # A secret.
        self.ann.write("trains/login.md", f"{TOKEN}\n")
        said = self.ann.once(code=3)
        self.assertIn("Do not throw this computer away", said)
        self.assertIn("  trains/login.md, line 1: a key of GitHub", said)
        self.assertNotIn("\nSynced", f"\n{said}")
        (self.ann.plans / "trains/login.md").unlink()
        # A copy of a conflict, until the person deletes it.
        self.ann.write("trains/plan.md", "By ann.\n")
        self.ann.once()
        bob.write("trains/plan.md", "By bob.\n")
        for _ in range(2):
            self.assertRegex(bob.once(code=3), r"  trains/plan\.md: it changed on both sides, and the other text is only in trains/conflicts/plan\.\w+\.md")
        shutil.rmtree(bob.plans / "trains/conflicts")
        self.assertEqual(bob.once(), "Synced\n")

    def test_once_tells_of_a_picture_that_cannot_go(self):
        self.ann.write("trains/shots/01-map.png", "")
        (self.ann.plans / "trains/shots/01-map.png").write_bytes(PNG + b"\0\0\0\rIHDR" + (9).to_bytes(4, "big") * 2)
        self.assertIn("  trains/shots/01-map.png: this picture cannot go. It is damaged", self.ann.once(code=3))

    def test_once_sends_what_changed_while_the_pictures_went(self):
        self.ann.draw("trains/shots/01-map.png")
        between = Between(self, PICTURE, lambda: self.ann.write("trains/plan.md", "During the pictures.\n"))
        said = self.ann.sync("--bucket", between.address, "--once", "--yes")
        self.assertEqual((said.splitlines()[-1], self.plans_in_bucket()["trains/plan.md"]), ("Synced", "During the pictures.\n"))
        self.ann.draw("trains/shots/02-map.png", 9)
        between = Between(self, PICTURE, lambda: self.ann.write("trains/login.md", f"{TOKEN}\n"))
        self.assertIn("trains/login.md, line 1", self.ann.sync("--bucket", between.address, "--once", "--yes", code=3))

    def test_once_waits_for_what_changed_while_the_other_process_sent_the_pictures(self):
        self.ann.draw("trains/shots/01-map.png")
        began, go_on = threading.Event(), threading.Event()
        self.addCleanup(go_on.set)
        between = Between(self, PICTURE, lambda: (began.set(), go_on.wait(40)))
        self.ann.begin("--bucket", between.address, "--yes")
        self.assertTrue(began.wait(30))
        once = self.ann.begin("--bucket", between.address, "--once", "--yes")
        time.sleep(8)  # it has the turn that it asked for, and waits for the picture
        self.assertIsNone(once.poll())
        self.ann.write("trains/login.md", f"{TOKEN}\n")
        go_on.set()
        said, _ = once.communicate(timeout=40)
        self.assertEqual(once.returncode, 3, said)
        self.assertIn("trains/login.md, line 1", said)

    def test_once_is_no_success_when_the_mode_goes_to_local_during_a_slow_request(self):
        began, go_on = threading.Event(), threading.Event()
        self.addCleanup(go_on.set)
        between = Between(self, rb"^PUT \S*/plans/", lambda: (began.set(), go_on.wait(40)))
        self.ann.state.mkdir(parents=True, exist_ok=True)
        options = self.ann.state / "options"
        options.write_text(f"port {self.ann.port}\nmode remote\nbucket {between.address}\n")
        once = self.ann.begin("--once")
        self.assertTrue(began.wait(30))
        options.write_text(f"port {self.ann.port}\nbucket {between.address}\n")
        said, _ = once.communicate(timeout=20)
        self.assertEqual(once.returncode, 1, said)
        self.assertIn("The mode of this computer is local now", said)

    def test_once_lists_what_is_held_also_when_the_pictures_fail(self):
        self.ann.write("trains/login.md", f"{TOKEN}\n")
        self.ann.draw("trains/shots/01-map.png")
        between = Between(self, PICTURE, lambda: False)
        said = self.ann.sync("--bucket", between.address, "--once", "--yes", code=3)
        self.assertIn("  trains/login.md, line 1: a key of GitHub", said)
        self.assertIn("The pictures are not synced", said)
        self.assertNotIn("The documents are synced", said)
        (self.ann.plans / "trains/login.md").unlink()
        said = self.ann.sync("--bucket", between.address, "--once", "--yes", code=1)
        self.assertIn("The documents are synced, and the pictures are not", said)

    def test_a_plan_whose_name_starts_with_a_dash(self):
        """Each command that is shown works as it stands."""
        self.ann.write("-late/STATE.md", "# Late\n")
        self.ann.write("-late/login.md", f"{TOKEN}\n")
        self.ann.once(code=3)
        run = lambda said, verb: self.ann.sync(*shlex.split(re.search(rf" sync ({verb} .*)$", said, re.M)[1]))
        said = self.ann.sync("release", "--", "-late/login.md")
        self.assertIn("Released", run(said, "release"))
        self.ann.once()
        shutil.rmtree(self.ann.plans / "-late")
        self.ann.once(code=3)
        said = self.ann.sync("confirm-deletions", "--", "-late")
        self.assertIn("If you agree, they come back", run(said, "keep-deletions"))
        self.assertIn("Confirmed 2 deletions", run(said, "confirm-deletions"))
        self.ann.once()
        self.assertIn("-late/login.md", self.ann.sync("trash", "--", "-late/login.md"))
        self.assertIn('A name that starts with "-" goes after "--"', self.ann.sync("--help"))

    @unittest.skipUnless((ROOT / "web/node_modules/react").exists(), "the page has no packages, so run npm ci --prefix web first")
    def test_the_page_shows_a_command_that_works_for_such_a_name(self):
        script = f"""import {{ confirmOf, keepOf, releaseOf }} from "{ROOT}/web/src/data/sync.ts";
console.log(JSON.stringify(["-late", "late"].map((plan) => [confirmOf(plan), keepOf(plan), releaseOf({{ plan, path: "a.md" }})])));"""
        got = subprocess.run([NODE, "--input-type=module", "-e", script], capture_output=True, text=True, timeout=30)
        self.assertEqual(json.loads(got.stdout or "null"), [
            [f"workstream-board sync {verb} {name}" for verb, name in zip(("confirm-deletions", "keep-deletions", "release"), names)]
            for names in (("-- '-late'", "-- '-late'", "-- '-late/a.md'"), ("'late'", "'late'", "'late/a.md'"))], got.stderr)

    def test_the_command_works_with_a_cdpath(self):
        (self.dir / "elsewhere/bin").mkdir(parents=True)
        for folder in (self.copy.root, self.dir / "elsewhere"):
            got = subprocess.run(["bash", "bin/workstream-board", "sync", "--help"], cwd=self.copy.root, env=self.ann.environment(CDPATH=str(folder)), capture_output=True, text=True, timeout=30)
            self.assertEqual((got.returncode, got.stderr), (0, ""))

    def test_once_waits_for_a_whole_turn_of_the_process_that_syncs(self):
        """The other process looks at the bucket every 5 seconds, and what it told before says nothing of the last changes."""
        self.ann.once()
        running = self.ann.begin("--bucket", self.address)
        self.until(lambda: json.loads(self.ann.sync("status", "--json"))["running"])
        for n in range(3):
            bob = Computer(self, f"bob{n}")
            bob.once()
            bob.write(f"trains/research/{n}.md", "By bob.\n")
            bob.once()
            self.ann.write("trains/plan.md", f"Plan {n}.\n")
            said = self.ann.once()
            self.assertEqual((self.plans_in_bucket()["trains/plan.md"], self.ann.docs().get(f"trains/research/{n}.md")), (f"Plan {n}.\n", "By bob.\n"), said)
        self.ann.write("trains/login.md", f"{TOKEN}\n")
        self.assertIn("trains/login.md, line 1", self.ann.once(code=3))
        (self.ann.plans / "trains/login.md").unlink()
        self.ann.sync("--bucket", self.address.replace("?", "/other?"), "--once", "--yes", code=2)
        self.ann.sync("pause")
        self.ann.write("trains/plan.md", "In the pause.\n")
        self.assertIn("Paused", self.ann.once(code=1))
        self.ann.sync("resume")
        # The other process ends while this one waits, so this one does the work.
        running.send_signal(signal.SIGSTOP)
        once = self.ann.begin("--bucket", self.address, "--once", "--yes")
        time.sleep(2)
        self.assertIsNone(once.poll())
        running.kill()
        said, _ = once.communicate(timeout=30)
        self.assertEqual((once.returncode, said.splitlines()[-1]), (0, "Synced"), said)
        self.assertEqual(self.plans_in_bucket()["trains/plan.md"], "In the pause.\n")

    def test_once_with_a_process_that_cannot_sync(self):
        self.ann.once()
        running = self.ann.begin("--bucket", self.address)
        self.until(lambda: json.loads(self.ann.sync("status", "--json"))["running"])
        self.r2.stop()
        try:
            self.ann.write("trains/plan.md", "Later.\n")
            self.assertIn("Not synced: ", self.ann.sync("--bucket", self.address, "--once", code=1))
        finally:
            self.r2.start()
        running.kill()

    def test_deletions_can_be_kept_in_both_directions(self):
        for n in range(21):
            self.ann.write(f"trains/research/{n}.md", f"{n}\n")
        self.ann.write("boats/STATE.md", "# Boats\n")
        self.ann.write("cars/STATE.md", "# Cars\n")
        self.ann.once()
        bob = Computer(self, "bob")
        bob.once()
        for plan in ("boats", "cars"):
            shutil.rmtree(self.ann.plans / plan)
        shutil.rmtree(bob.plans / "trains/research")
        bob.once(code=3)
        bob.sync("confirm-deletions", "--version", self.version_in(bob.sync("confirm-deletions")))
        bob.once()
        self.ann.once(code=3)
        said = self.ann.sync("keep-deletions")
        self.assertIn("2 documents are gone from this computer", said)
        self.assertIn("21 documents were deleted in the bucket", said)
        said = self.ann.sync("keep-deletions", "boats")
        self.assertIn("  boats/STATE.md\nIf you agree, they come back to this computer.", said)
        self.assertNotIn("cars", said)
        self.assertRegex(said, r"keep-deletions --version \w+ 'boats'")
        self.ann.sync("keep-deletions", "cars", "--version", self.version_in(said), code=2)
        self.ann.sync("keep-deletions", "boats", "--version", self.version_in(said))
        said = self.ann.sync("keep-deletions", "trains")
        self.assertIn("they stay here and go to the bucket again", said)
        self.ann.sync("keep-deletions", "trains", "--version", self.version_in(said))
        self.ann.once(code=3)
        self.assertEqual(self.ann.docs()["boats/STATE.md"], "# Boats\n")
        self.assertNotIn("cars/STATE.md", self.ann.docs())
        bob.once()
        self.assertEqual(len([name for name in bob.docs() if "/research/" in name]), 21)

    def test_a_dry_run_says_that_a_merge_can_leave_a_copy(self):
        self.ann.once()
        bob = Computer(self, "bob")
        bob.write("trains/plan.md", "By bob.\n")
        said = bob.sync("--bucket", self.address, "--dry-run")
        self.assertRegex(said, r"1 document to merge, .*can leave a copy in the folder conflicts")

    def test_the_hint_for_a_refused_key_is_not_hidden(self):
        script = f"""import {{ mask }} from "{self.copy.app}/server/mask.ts";
import {{ openBucket }} from "{self.copy.app}/server/bucket.ts";
globalThis.fetch = async () => new Response("<Error><Code>AccessDenied</Code></Error>", {{ status: 403 }});
const bucket = await openBucket("s3://trains/board?endpoint=https://0123abcd.r2.cloudflarestorage.com", "the plans");
await bucket.get("a").catch((e) => console.log(mask(e.message)));"""
        got = subprocess.run([NODE, "--input-type=module", "-e", script], env=self.ann.environment(), capture_output=True, text=True, timeout=30)
        self.assertTrue(got.stdout.startswith("Cloudflare refused the key. Check ~/.config/workstream-board/r2.env."), got.stdout + got.stderr)

    def test_deletions_need_the_list_that_was_shown(self):
        self.ann.write("boats/STATE.md", "# Boats\n")
        self.ann.write("cars/STATE.md", "# Cars\n")
        self.ann.once()
        shutil.rmtree(self.ann.plans / "trains")
        self.ann.once(code=3)
        said = self.ann.sync("confirm-deletions")
        self.assertIn("2 documents are gone", said)
        self.assertIn("  trains/plan.md\n", said)
        old = self.version_in(said)
        shutil.rmtree(self.ann.plans / "boats")
        self.ann.once(code=3)
        said = self.ann.sync("confirm-deletions", "--version", old, code=2)
        self.assertIn("boats/STATE.md", said)
        self.ann.once(code=3)
        self.assertNotIn(None, self.plans_in_bucket().values())
        self.ann.sync("confirm-deletions", "trains", "--version", self.version_in(self.ann.sync("confirm-deletions", "trains")))
        self.ann.once(code=3)
        self.assertEqual(self.plans_in_bucket(), {"trains/STATE.md": None, "trains/plan.md": None, "boats/STATE.md": "# Boats\n", "cars/STATE.md": "# Cars\n"})

    def test_a_copy_in_the_trash_can_be_put_back(self):
        self.ann.once()
        bob = Computer(self, "bob")
        bob.once()
        (bob.plans / "trains/plan.md").unlink()
        bob.once()
        self.ann.once()
        self.assertNotIn("trains/plan.md", self.ann.docs())
        said = self.ann.sync("trash", "trains/plan.md")
        self.assertIn("deleted on another computer", said)
        number = re.match(r"\d+", said)[0]
        self.assertIn("is back", self.ann.sync("put-back", number))
        self.assertEqual(self.ann.docs()["trains/plan.md"], "Plan.\n")
        self.ann.once()
        bob.once()
        self.assertEqual(bob.docs()["trains/plan.md"], "Plan.\n")
        self.ann.sync("put-back", "4711", code=2)
        self.ann.sync("put-back", "x", code=2)
        self.assertEqual(json.loads(self.ann.sync("trash", "boats", "--json")), [])

    def test_the_board_and_the_command_at_the_same_time(self):
        self.remote()
        self.until(lambda: len(self.plans_in_bucket()) == 2)
        running = self.ann.begin()
        said = self.ann.sync("--once")
        self.assertIn("Another process of this computer does the sync", said)
        self.assertTrue(said.endswith("\nSynced\n"), said)
        for i in range(15):
            self.ann.write(f"trains/tickets/{i:02}-t.md", f"Ticket {i}.\n")
            self.ann.write("trains/STATE.md", f"# Trains {i}\n")
            time.sleep(0.1)
        self.until(lambda: self.plans_in_bucket() == self.ann.docs() and len(self.ann.docs()) == 17)
        self.assertIn("another bucket", self.ann.sync("--bucket", self.address.replace("?", "/other?"), "--once", code=2))
        # The board ends, and the command takes over.
        self.ann.run("stop")
        self.ann.write("trains/STATE.md", "# After the board\n")
        self.until(lambda: self.plans_in_bucket()["trains/STATE.md"] == "# After the board\n")
        running.terminate()
        self.assertEqual(running.wait(10), 0)
        self.assertEqual(len(self.ann.docs()), 17)


if __name__ == "__main__":
    unittest.main()
