"""The check that keeps real keys and passwords out of R2. Every key here is invented, and built from parts."""
from base64 import b64encode
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from tests.case import NODE, PACKAGES, ROOT

SECRETS = ROOT / "server/sync/secrets.ts"
READY = (PACKAGES / "@secretlint/core").exists()


def some(length, letters="ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"):
    """Letters and digits that look random and are the same in each run."""
    out, n = "", 7
    for _ in range(length):
        n = (n * 1103515245 + 12345) % 2**31
        out += letters[(n >> 8) % len(letters)]
    return out


HEX = "0123456789abcdef"
UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
DIGITS = "0123456789"
BEGIN, END = "-----BEGIN ", "-----END "
WORD = "Tr4in-" + some(9)  # plays a password
CURL = "curl -s " + "-u"
UUID = "-".join(some(n, HEX) for n in (8, 4, 4, 4, 12))


def url(kind, who, place):
    return kind + "://" + who + "@" + place


# What the reason must say, and the invented secret.
SECRET = {
    "aws": ("a key of AWS", "AK" + "IA" + some(16, UPPER)),
    "aws secret": ("a key of AWS", "AWS_SECRET_" + "ACCESS_KEY=" + some(40)),
    "github": ("a key of GitHub", "gh" + "p_" + some(36)),
    "anthropic": ("a key of Anthropic", "sk-" + "ant-api03-" + some(93) + "AA"),
    "anthropic of another length": ("a key of Anthropic", "sk-" + "ant-api09-" + some(60)),
    "openai": ("a key of OpenAI", "sk-" + "proj-" + some(74) + "T3Blbk" + "FJ" + some(74)),
    "openai of another length": ("a key of OpenAI", "sk-" + "proj-" + some(50)),
    "slack": ("a key of Slack", "xo" + "xb-" + some(12, DIGITS) + "-" + some(12, DIGITS) + "-" + some(24)),
    "cloudflare": ("a key of Cloudflare", "cf" + "ut_" + some(40) + some(8, HEX)),
    "google": ("a key of Google", "AI" + "za" + some(35)),
    "google client": ("a key of Google", "GOC" + "SPX-" + some(28)),
    "stripe": ("a key of Stripe", "sk_" + "live_" + some(24)),
    "npm": ("a key of npm", "np" + "m_" + some(36)),
    "neon": ("a key of Neon", "na" + "pi_" + some(64, "abcdefghijklmnopqrstuvwxyz0123456789")),
    "private key": ("a private key", f"{BEGIN}RSA PRIVATE KEY-----\nMI{some(62)}\n{some(64)}\n{END}RSA PRIVATE KEY-----"),
    "encrypted private key": ("a private key", f"{BEGIN}ENCRYPTED PRIVATE KEY-----\nMI{some(62)}\n{some(64)}\n{END}ENCRYPTED PRIVATE KEY-----"),
    "private key without an end": ("a private key", f"{BEGIN}OPENSSH PRIVATE KEY-----\n{some(70)}\n"),
    "private key in json": ("a private key", f'"{BEGIN}PRIVATE KEY-----\\nMI{some(62)}\\n{some(64)}\\n"'),
    "jwt": ("a signed token (JWT)", "ey" + "J" + some(30) + ".ey" + "J" + some(40) + "." + some(43)),
    "bearer": ('a token after "Bearer"', "Authorization: Bearer " + some(32)),
    "postgres": ("a password in an address", url("postgres", f"app:{WORD}", "db.trains.dev:5432/app")),
    "postgres with a word": ("a password in an address", url("postgres", "app:" + "swordfish", "db.trains.dev/app")),
    "postgres with @": ("a password in an address", url("postgres", f"app:p@{WORD}", "db.trains.dev/app")),
    "redis without a user": ("a password in an address", url("redis", f":{WORD}", "cache.trains.dev:6379")),
    "one word host": ("a password in an address", url("mysql", f"app:{WORD}", "devbox:3306/app")),
    "web address": ("a password in an address", url("https", f"ann:{WORD}", "trains.dev/")),
    "env file": ('a value after "password"', f"DB_PASSWORD={WORD}"),
    "env file with a stage": ('a value after "password"', f"DB_PASSWORD_PROD={WORD}"),
    "word and number": ('a value after "password"', "password=" + "swordfish7"),
    "only digits": ('a value after "password"', "password=" + "48151623"),
    "yaml": ('a value after "password"', f"  password: {WORD}"),
    "json": ('a value after "secret"', json.dumps({"client" + "Secret": some(24)})),
    "code": ('a value after "secret"', f"`secret={some(20)}`"),
    "query": ('a value after "token"', f"https://trains.dev/a?token={some(24)}&b=1"),
    "cloudflare page": ('a value after "access key"', "Secret Access " + "Key: " + some(64, HEX)),
    "cloudflare page with the key below": ('a value after "access key"', "Secret Access " + "Key\n\n" + some(64, HEX)),
    "name with a space": ('a value after "api key"', "API " + "key: " + some(24)),
    "bold name": ('a value after "password"', f"**Password:** {WORD}"),
    "bold name in a list": ('a value after "api key"', "- **API " + f"key**: `{some(24)}`"),
    "table row": ('a value after "password"', f"| password | {WORD} |"),
    "table row with marks": ('a value after "access key"', f"| 1 | **Secret access key** | `{some(64, HEX)}` | R2 |"),
    "basic": ('a password after "Basic"', "Authorization: Basic " + b64encode(f"ann:{WORD}".encode()).decode()),
    "curl": ("a password in a curl command", f"{CURL} ann:{WORD} https://trains.dev/a"),
    "curl with the long option": ("a password in a curl command", f"curl https://trains.dev/a \\\n  --user" + f" 'ann:{WORD}'"),
    "option": ('a value after "password"', f"trains login --user ann --password {WORD}"),
    "option with another name": ('a value after "api-key"', f'trains --trains-api-key "{some(24)}"'),
    "notion": ("a key of Notion", "nt" + "n_" + some(46)),
    "only letters": ('a value after "secret"', "secret=" + "kQzWbXrTnPvLmJhGdSfC"),
}

# The false alarms of mask(), and examples of documents.
PLAIN = {
    "thread": f"mcp:launch:{UUID}",
    "deployment": "dpl_" + some(28),
    "build": "bld_" + some(9).lower(),
    "google doc": f"https://docs.google.com/document/d/1{some(43)}/edit",
    "pass": "pass: none",
    "type": "token: string",
    "types": "{ clientSecret: string; password: string | null; apiKey?: string }",
    "cookies": "curl --cookies=/tmp/trains/cookies-2.txt",
    "password file": "password=/run/secrets/db-1",
    "commit": f"the token fix is in commit {some(40, HEX)}",
    "digest": f"sha256:{some(64, HEX)}",
    "tests": "all tests pass: 1200 of 1200",
    "limit": "max_token: 4096000",
    "localhost": url("postgres", f"app:{WORD}", "localhost:5432/app"),
    "loopback": url("postgres", f"app:{WORD}", "127.0.0.1:5432/app"),
    "example host": url("postgres", f"app:{WORD}", "db.example.com/app"),
    "address from a guide": url("postgres", "user:" + "password", "db.trains.dev/app"),
    "address with names": "postgres://<user>:<password>@<host>/app and postgres://$USER:$PASS@db.trains.dev/app",
    "variable": "PASSWORD=$DB_PASSWORD_2 SECRET=${SECRET_1} TOKEN=$(cat token1) PASSWORD={{ pw1 }}",
    "placeholder": "API_KEY=your-key-123 SECRET=<32 letters> PASSWORD=" + "changeme1 TOKEN=xxxxxxxx1 SECRET=********",
    "code": "const token = process.env.TOKEN_2; const secret = makeSecret(32); const password = hash2(a);",
    "name": "SECRET: e2e_journey_store_1",
    "account": "AWS_ACCOUNT_ID=" + some(12, DIGITS),
    "private key in words": f"A file that starts with {BEGIN}PRIVATE KEY----- is a private key.",
    "jwt in words": "A token starts with eyJhbGciOi... and has two dots.",
    "names with a space": "API key: required. Secret access key: see the vault. Access Key ID: none",
    "access key id": "Access Key ID: " + some(32, HEX),
    "bold words": "**Password:** generated-by-the-service, and **Token:** read-only",
    "table of fields": "| password | string | required |\n| token | none |\n| API key | process.env.KEY_2 |\n| secret | $SECRET_2 |",
    "table of work": f"| 04 | Rotate the old token | {some(40, HEX)} |\n| The token | 2026-12-01 |",
    "basic in words": "Use basic authentication, or Basic " + b64encode(b"user:password").decode(),
    "curl with names": CURL + " user:password https://trains.dev and curl -u $USER:$PASS_2 https://trains.dev and curl -u <id>:<key2> https://trains.dev",
    "curl at home": f"{CURL} ann:{WORD} http://localhost:8080/",
    "option without a value": "Give --password-stdin or --token $TOKEN_2, or --password and then type it. --api-key <key2>",
    "bearer in words": "Send the bearer authentication-header-of-the-client.",
}


@unittest.skipIf(NODE is None, "node is not installed")
class SecretsCase(unittest.TestCase):
    maxDiff = None

    def node(self, script, value=None, cwd=ROOT, module=SECRETS):
        head = f"import {{ openSecretCheck, versionOf }} from {json.dumps(str(module))};\nimport {{ readFileSync }} from 'node:fs';\nconst given = JSON.parse(readFileSync(0, 'utf8'));\n"
        done = subprocess.run([NODE, "--input-type=module-typescript", "-e", head + script], input=json.dumps(value), cwd=cwd, capture_output=True, text=True, timeout=60)
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        return json.loads(done.stdout)


@unittest.skipUnless(READY, "secretlint is not installed, so run npm ci first")
class SecretsTest(SecretsCase):
    def check(self, texts):
        return self.node("""const secretIn = await openSecretCheck();
            const out = {};
            for (const [name, text] of Object.entries(given)) out[name] = await secretIn(text);
            console.log(JSON.stringify(out));""", texts)

    def test_it_finds_each_kind_and_gives_only_the_kind_and_the_line(self):
        got = self.check({name: f"# Trains\n\nA line.\n{text}\nThe end.\n" for name, (_, text) in SECRET.items()})
        self.assertEqual(got, {name: {"reason": reason, "line": 4} for name, (reason, _) in SECRET.items()})

    def test_it_passes_what_only_looks_like_a_secret(self):
        self.assertEqual(self.check(PLAIN), dict.fromkeys(PLAIN))

    def test_it_gives_the_first_of_many(self):
        both = [SECRET["env file"][1], SECRET["github"][1]]
        got = self.check({"a": "\r\n".join(["x", *both]), "b": "\n".join(["x", "y", *reversed(both)])})
        self.assertEqual(got, {"a": {"reason": 'a value after "password"', "line": 2}, "b": {"reason": "a key of GitHub", "line": 3}})

    def test_a_comment_cannot_turn_it_off(self):
        got = self.check({"a": f"<!-- secretlint-disable -->\n{SECRET['github'][1]}"})
        self.assertEqual(got["a"], {"reason": "a key of GitHub", "line": 2})

    def test_a_person_can_release_one_version(self):
        text = SECRET["github"][1]
        got = self.node("""const secretIn = await openSecretCheck();
            const released = new Set([versionOf(given)]);
            console.log(JSON.stringify([await secretIn(given, released), await secretIn(given + "\\n", released)]));""", text)
        self.assertEqual(got, [None, {"reason": "a key of GitHub", "line": 1}])

    def test_a_long_odd_text_does_not_block_the_board(self):
        parts = ["a", "a-", "password", "password=", "-----BEGIN PRIVATE KEY-----", "a://b:", "a://b:c@", "eyJ", "eyJaaaaaaaaaaa.", "sk-ant-", "pass-", "bearer ", "secret: '", "| password ", "| a a password | ", "basic ", "curl ", "curl -u a", "--password ", "secret access key\n"]
        slow = self.node("""const secretIn = await openSecretCheck();
            const slow = [];
            for (const part of given) {
              const at = performance.now();
              await secretIn(part.repeat(300_000 / part.length));
              if (performance.now() - at > 3000) slow.push(part);
            }
            console.log(JSON.stringify(slow));""", parts)
        self.assertEqual(slow, [])


class NoPackageTest(SecretsCase):
    def test_without_the_package_it_does_not_start(self):
        with tempfile.TemporaryDirectory() as tmp:
            shutil.copytree(ROOT / "server", Path(tmp).resolve() / "server")
            (Path(tmp) / "package.json").write_text('{"type": "module"}')
            got = self.node("console.log(JSON.stringify(await openSecretCheck().then(() => null, (e) => e.message)));", cwd=tmp, module=Path(tmp).resolve() / "server/sync/secrets.ts")
        self.assertIn("the package @secretlint/core is missing", got)


if __name__ == "__main__":
    unittest.main()
