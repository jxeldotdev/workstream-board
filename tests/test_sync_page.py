import json
import subprocess
import unittest

from .case import APP, BoardCase, NODE

# The status comes from here in place of a sync, so the test needs no bucket.
SCRIPT = """
const [app, ...args] = process.argv.slice(1);
const { parseArgs } = await import(app + "/server/args.ts"), { Board } = await import(app + "/server/board.ts"), { Machines } = await import(app + "/server/machines.ts");
const options = parseArgs(args), board = new Board(options), machines = new Machines(board, options);
const look = async () => { const built = await board.refresh(); return { page: machines.all(built), other: machines.own(built) }; };
const local = await look();
let changes = 0;
board.on("change", () => changes++);
const held = [{ plan: "alpha", path: "plan.md", reason: "secret", line: 3, why: "a key of AWS", version: "abc", text: "the whole text" }];
let status = { state: "synced", lastSync: "2026-01-01T00:00:00.000Z", held, conflicts: [], lastError: null };
const tell = board.followSync(() => status);
tell();
const remote = await look(), first = changes;
status = { ...status, lastSync: "2026-01-01T00:00:05.000Z" };
tell();
await look();
console.log(JSON.stringify({ local, remote, first, later: changes - first }));
process.exit(0);
"""


class SyncPageSpec(BoardCase):
    """What a page hears of the sync."""

    def test_only_a_page_of_this_board_gets_the_status_and_nothing_of_a_held_file(self):
        args = ["--plans", self.plans, "--claude", self.dir / "claude", "--state", self.dir / "state", "--name", "here"]
        done = subprocess.run([NODE, "--input-type=module", "-e", SCRIPT, APP, *map(str, args)], capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        said = json.loads(done.stdout)
        self.assertNotIn("sync", said["local"]["page"])
        held = {"plan": "alpha", "path": "plan.md", "reason": "secret", "line": 3, "why": "a key of AWS", "version": None, "needsYou": True}
        self.assertEqual(said["remote"]["page"]["sync"], {"state": "synced", "lastSync": None, "lastError": None, "held": [held], "conflicts": []})
        self.assertNotIn("sync", said["remote"]["other"])
        self.assertEqual(said["first"], 1)
        self.assertEqual(said["later"], 0, "a new time alone is no news while all is well")


if __name__ == "__main__":
    unittest.main()
