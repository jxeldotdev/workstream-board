"""What the sync does with a file, how it merges two texts, and which names from R2 it takes."""
import itertools
import json
import random
import subprocess
import unittest

from .case import MAIN, NODE

SYNC = MAIN.parent / "sync"
SCRIPT = f"""
import {{ readFileSync }} from "node:fs";
import {{ decide, refusedNames }} from "{SYNC / 'rules.ts'}";
import {{ mergeTexts }} from "{SYNC / 'merge.ts'}";
import {{ DELETED }} from "{SYNC / 'types.ts'}";
import {{ parseState }} from "{MAIN.parent / 'state.ts'}";
const secretIn = async (text) => {{
  const line = text.split("\\n").findIndex((l) => l.includes("PASSWORD=")) + 1;
  return line ? {{ reason: "a password", line }} : null;
}};
const calls = {{
  decide: (disk, base, r2) => decide({{ disk, base, r2: r2 === false ? DELETED : r2 }}, secretIn),
  merge: (path, base, disk, r2) => mergeTexts(path, {{ disk, base, r2 }}),
  refused: (names, here, isBlind) => Object.fromEntries(refusedNames(names, here, isBlind)),
  parse: (text) => parseState(text),
}};
console.log(JSON.stringify(await Promise.all(JSON.parse(readFileSync(0, "utf8")).map(([name, ...args]) => calls[name](...args)))));
"""
DELETED = False

STATE = """# Late trains

## Stages

| Stage | PR | State |
|---|---|---|
| 1 Map | none | building |

## Tickets

| NN | Ticket | Stage | Depends on | Branch | State | Notes |
|---|---|---|---|---|---|---|
| 01 | [Draw the map](tickets/01-map.md) | 1 | none | map | building | |
| 02 | [Find the trains](tickets/02-trains.md) | 1 | none | trains | building | |
| 03 | [Show the late ones](tickets/03-late.md) | 1 | 01, 02 | none | not started | |

## Human gates

| Gate | State | Link |
|---|---|---|
| Plan approval | approved | |

## Log

- 2027-01-01 10:00: Ticket 02: building.
- 2027-01-01 09:00: Ticket 01: building.
"""
FIRST = "- 2027-01-01 10:00: Ticket 02: building.\n"


def change(text, *pairs):
    for old, new in pairs:
        assert text.count(old) == 1, old
        text = text.replace(old, new)
    return text


def log(text, *entries):
    return change(text, ("## Log\n\n", "## Log\n\n" + "".join(f"{e}\n" for e in entries)))


def state(text, nn, new):
    """The text with another State in the row of one ticket."""
    row = next(line for line in text.split("\n") if line.startswith(f"| {nn} |"))
    cells = row.split("|")
    cells[6] = f" {new} "
    return text.replace(row, "|".join(cells))


def ask(*calls):
    got = subprocess.run([NODE, "--input-type=module-typescript", "-e", SCRIPT], input=json.dumps(calls), capture_output=True, text=True, timeout=60)
    if got.returncode:
        raise AssertionError(got.stderr)
    return json.loads(got.stdout)


class DecideSpec(unittest.TestCase):
    """Disk, base and R2 of one file give one answer."""

    ANSWERS = {  # disk, base, R2. None: not there
        (None, None, None): "nothing", (None, None, DELETED): "nothing", (None, None, "a"): "fetch",
        (None, "a", None): "nothing", (None, "a", DELETED): "nothing", (None, "a", "a"): "delete there", (None, "a", "b"): "fetch",
        ("a", None, None): "send", ("a", None, DELETED): "send", ("a", None, "a"): "nothing", ("a", None, "b"): "merge",
        ("a", "a", None): "send", ("a", "a", DELETED): "delete here", ("a", "a", "a"): "nothing", ("a", "a", "b"): "fetch",
        ("b", "a", None): "send", ("b", "a", DELETED): "send", ("b", "a", "a"): "send", ("b", "a", "b"): "nothing", ("b", "a", "c"): "merge",
    }

    def test_every_combination_has_one_answer(self):
        got = ask(*(("decide", *sides) for sides in self.ANSWERS))
        self.assertEqual(dict(zip(self.ANSWERS, got)), {sides: {"do": answer} for sides, answer in self.ANSWERS.items()})

    def test_no_combination_is_missing_or_loses_a_text(self):
        for disk, base, r2 in itertools.product((None, "a", "b", "c"), (None, "a"), (None, DELETED, "a", "b", "c")):
            names = {}  # the first new text is b, or a when there is no base
            same = lambda t: t if t in (None, DELETED) else "a" if t == base else names.setdefault(t, "abc"[len(names) + (base is not None)])
            answer = self.ANSWERS[same(disk), same(base), same(r2)]
            # A text that only one side has is overwritten or deleted only when it is the base.
            if answer in ("fetch", "delete here"):
                self.assertIn(disk, (None, base))
            if answer in ("send", "delete there"):
                self.assertIn(r2, (None, DELETED, base))
            if answer == "nothing" and disk != r2:
                self.assertIn((disk, r2), [(None, DELETED)])

    def test_an_empty_file_is_a_file(self):
        self.assertEqual(ask(("decide", "", None, None), ("decide", "", "a", "a"), ("decide", None, "", ""), ("decide", "a", "a", "")),
                         [{"do": "send"}, {"do": "send"}, {"do": "delete there"}, {"do": "fetch"}])

    def test_a_secret_is_held_only_when_it_would_leave(self):
        secret = "# Notes\n\nDB_PASSWORD=correct-horse\n"
        held = {"do": "hold", "reason": "secret", "line": 3, "why": "a password"}
        got = ask(*(("decide", *sides) for sides in [(secret, None, None), (secret, "a", "a"), (secret, "a", "b"), (secret, "a", DELETED), (secret, secret, None),
                                                     (secret, secret, secret), (secret, secret, "b"), (secret, secret, DELETED)]))
        self.assertEqual(got, [held] * 5 + [{"do": "nothing"}, {"do": "fetch"}, {"do": "delete here"}])
        self.assertNotIn("horse", json.dumps(got))


class MergeSpec(unittest.TestCase):
    """Two changed texts give one, or a conflict. Each case also runs with the sides swapped."""

    def merge(self, disk, r2, base=STATE, path="STATE.md"):
        got = ask(("merge", path, base, disk, r2))[0]
        return got["text"], got["conflict"]

    def assertMerges(self, disk, r2, expected, **more):
        self.assertEqual(self.merge(disk, r2, **more), (expected, False))
        self.assertEqual(self.merge(r2, disk, **more), (expected, False))

    def assertConflict(self, disk, r2, **more):
        """The text of R2 stays. The caller keeps the whole text on disk."""
        self.assertEqual(self.merge(disk, r2, **more), (r2, True))
        self.assertEqual(self.merge(r2, disk, **more), (disk, True))

    def test_different_rows_and_a_log_line_each(self):
        one = "- 2027-01-01 11:00: Ticket 01: done."
        two = "- 2027-01-01 11:05: Ticket 02: in review."
        expected = log(state(state(STATE, "01", "done"), "02", "in review"), two, one)
        self.assertMerges(log(state(STATE, "01", "done"), one), log(state(STATE, "02", "in review"), two), expected)
        read = ask(("parse", expected))[0]
        self.assertEqual([t["state"] for t in read["tickets"]], ["done", "review", "waiting"])
        self.assertEqual((len(read["log"]), read["problems"]), (4, []))

    def test_log_lines_stay_newest_first(self):
        a = ["- 2027-01-02 12:00: a3.", "- 2027-01-02 10:00: a2\n  on two lines.", "- 2027-01-01 12:00: a1."]
        b = ["- 2027-01-02 11:00: b2.", "- 2027-01-01 11:00: b1."]
        self.assertMerges(log(STATE, *a), log(STATE, *b), log(STATE, a[0], b[0], a[1], a[2], b[1]))

    def test_log_lines_without_a_time_all_stay(self):
        self.assertEqual(self.merge(log(STATE, "- One."), log(STATE, "- Two.", "- Three.")), (log(STATE, "- Two.", "- Three.", "- One."), False))

    def test_the_first_lines_of_an_empty_log(self):
        empty = STATE[:STATE.index("- 2027")]
        self.assertEqual(self.merge(empty + "- One.\n", empty + "- Two.\n", base=empty), (empty + "- Two.\n- One.\n", False))

    def test_a_log_line_that_both_have_is_there_once(self):
        old, new = "- 2027-01-01 11:00: Ticket 01: done.", "- 2027-01-01 11:05: Ticket 03: building."
        done = log(state(STATE, "01", "done"), old)
        self.assertMerges(log(state(done, "03", "building"), new), done, log(state(done, "03", "building"), new))

    def test_a_ticket_each(self):
        last = "| none | not started | |\n\n## Human"
        ten, eleven = ("| 10 | Ring a bell | 1 | 03 | none | not started | |", "| 11 | Send a mail | 1 | 03 | none | not started | |")
        add = lambda *rows: change(STATE, (last, last.replace("\n\n", "\n" + "\n".join(rows) + "\n\n")))
        self.assertEqual(self.merge(add(ten), add(eleven)), (add(eleven, ten), False))
        self.assertConflict(add(ten), add(eleven.replace("11", "10")))

    def test_the_same_row_twice_is_a_conflict(self):
        self.assertConflict(state(STATE, "01", "done"), state(STATE, "01", "blocked"))

    def test_two_cells_of_one_row(self):
        notes = change(STATE, ("| map | building | |", "| map | building | Ask Ann |"))
        both = state(notes, "01", "done")
        self.assertMerges(state(STATE, "01", "done"), notes, both)
        self.assertMerges(both, notes, both)
        self.assertConflict(both, state(STATE, "01", "blocked"))
        # Other spaces are no change of a cell.
        wide = change(STATE, ("| map | building | |", "|  map  |  building  |  |"))
        self.assertMerges(wide, state(STATE, "01", "done"), change(wide, ("  building  ", " done ")))

    def test_a_conflict_keeps_the_other_changes(self):
        one, two = "- 2027-01-01 11:00: Ticket 01: done.", "- 2027-01-01 11:05: Ticket 01: blocked."
        disk = state(log(state(STATE, "01", "done"), one), "03", "building")
        self.assertEqual(self.merge(disk, log(state(STATE, "01", "blocked"), two)), (state(log(state(STATE, "01", "blocked"), two, one), "03", "building"), True))

    def test_a_row_that_one_side_removed_and_the_other_changed(self):
        row = next(line for line in STATE.split("\n") if line.startswith("| 03"))
        self.assertConflict(change(STATE, (row + "\n", "")), state(STATE, "03", "building"))

    def test_a_new_column_and_a_changed_row(self):
        wide = "\n".join(line + " x |" if line.startswith(("| NN", "| 0")) else line + "---|" if line == "|---|---|---|---|---|---|---|" else line for line in STATE.split("\n"))
        self.assertConflict(wide, state(STATE, "01", "done"))
        self.assertMerges(wide, log(STATE, "- New."), log(wide, "- New."))

    def test_changed_columns_with_the_same_number(self):
        swapped = change(STATE, ("| Branch | State |", "| State | Branch |"))
        self.assertConflict(swapped, state(STATE, "03", "done"))

    def test_a_merge_that_breaks_the_plan_is_a_conflict(self):
        rows = [line + "\n" for line in STATE.split("\n") if line.startswith("| 0")]
        moved = lambda *order: change(STATE, ("".join(rows), "".join(rows[i] for i in order)))
        self.assertConflict(moved(1, 0, 2), moved(1, 2, 0))  # the row 01 would be there twice
        free = change(STATE, ("| 01, 02 |", "| 01 |"))
        without = change(free, (rows[1], ""))
        needs = change(free, ("\n\n## Human", "\n| 04 | Ring a bell | 1 | 02 | none | not started | |\n\n## Human"))
        self.assertConflict(without, needs, base=free)  # 04 would need a ticket that is gone

    def test_rows_with_the_same_number_are_not_mixed_up(self):
        twice = change(STATE, ("| 02 | [F", "| 01 | [F"))
        disk, r2 = change(twice, ("| map | building |", "| map | done |")), change(twice, ("| trains | building |", "| trains | done |"))
        self.assertConflict(disk, r2, base=twice)

    def test_a_document_merges_by_line(self):
        base = "# Map\n\nDraw it.\n\nShow it.\n\nEnd.\n"
        a, b = base.replace("Draw", "Paint"), base.replace("End.", "End.\nMore.")
        self.assertMerges(a, b, a.replace("End.", "End.\nMore."), base=base, path="plan.md")
        self.assertConflict(a, base.replace("Draw", "Print"), base=base, path="plan.md")
        self.assertConflict(base + "- One.\n", base + "- Two.\n", base=base, path="plan.md")
        self.assertConflict("", b, base=base, path="plan.md")

    def test_the_same_change_or_one_change_is_no_conflict(self):
        new = state(STATE, "01", "done")
        self.assertMerges(new, new, new)
        self.assertMerges(new, STATE, new)

    def test_without_a_base_it_is_not_sure(self):
        self.assertConflict(log(STATE, "- New."), STATE, base=None)

    def test_line_ends_stay(self):
        dos = STATE.replace("\n", "\r\n")
        self.assertMerges(state(dos, "01", "done"), state(dos, "02", "done"), state(state(dos, "01", "done"), "02", "done"), base=dos)
        bare = STATE.rstrip("\n")
        self.assertMerges(state(bare, "01", "done"), log(bare, "- New."), log(state(bare, "01", "done"), "- New."), base=bare)

    def test_a_text_too_long_to_compare_is_a_conflict(self):
        long = lambda word: "".join(f"{word} {i}\n" for i in range(6000))
        self.assertConflict(long("a"), long("b"), base=long("c"), path="plan.md")

    def test_a_code_block_in_a_log_entry_stays_whole(self):
        entry = lambda time, line: f"- 2027-01-02 {time}: Ran it.\n```\n{line}\n```"
        for mine, other in (("- make a", "- make b"), ("- make test", "- make test")):
            one, two = entry("11:00", mine), entry("10:00", other)
            for disk, r2 in ((one, two), (two, one)):
                with self.subTest(mine=mine, disk=disk):
                    text, conflict = self.merge(log(STATE, disk), log(STATE, r2))
                    self.assertTrue(conflict or (one in text and two in text), text)

    def test_an_undated_line_stays_below_its_log_entry(self):
        for mine, other in (("- Seen by Ann.", "- Seen by Bob."), ("- Tests pass.", "- Tests pass.")):
            one, two = f"- 2027-01-02 11:00: Ticket 01: done.\n{mine}", f"- 2027-01-02 10:00: Ticket 02: done.\n{other}"
            with self.subTest(mine=mine):
                text, conflict = self.merge(log(STATE, one), log(STATE, two))
                self.assertTrue(conflict or (one in text and two in text), text)

    def test_lines_without_a_date_that_could_move_or_vanish(self):
        plain = STATE[:STATE.index("- 2027")] + "- Drew it.\n- Began.\n"
        ann, bob, dated = "- Ann did a.\n- Tests pass.", "- Bob did b.\n- Tests pass.", "- 2027-01-02 11:00: b."
        self.assertEqual(self.merge(log(plain, ann), log(plain, bob), base=plain), (log(plain, bob, ann), False))
        self.assertMerges(log(plain, ann), log(plain, dated), log(plain, ann, dated), base=plain)
        under = lambda line: change(plain, ("- Drew it.\n", f"- Drew it.\n{line}\n"))
        self.assertConflict(under("- Ann saw it."), under("- Bob did b."), base=plain)
        self.assertMerges(log(STATE, "- Ann did a."), log(STATE, dated), log(STATE, "- Ann did a.", dated))

    def test_new_entries_above_old_lines_without_a_date(self):
        plain = STATE[:STATE.index("- 2027")] + "- Drew it.\n- Began.\n- 2026-12-01 10:00: Asked.\n"
        a, b, c = "- 2027-01-02 12:00: a\n  on two lines.", "- 2027-01-02 11:00: b.\n- Seen.", "- 2027-01-02 10:00: c."
        for base in (plain, plain.replace("| NN |", "| Number |")):  # also in a plan that the board cannot read
            self.assertMerges(log(base, a, c), log(base, b), log(base, a, b, c), base=base)
            self.assertMerges(log(state(base, "01", "done"), a), log(state(base, "02", "done"), b), log(state(state(base, "01", "done"), "02", "done"), a, b), base=base)
            self.assertEqual(self.merge(log(base, "- One.", c), log(base, "- Two.", b), base=base), (log(base, "- Two.", b, "- One.", c), False))
            self.assertConflict(log(base, a + "\n### Yesterday"), log(base, b), base=base)

    def test_an_entry_moves_with_all_that_is_below_it(self):
        one = "- 2027-01-02 11:00: a.\n\n  More.\n- Seen.\n\n~~~\n- 2026-01-01 10:00: old\n\n```\n~~~"
        two, three = "- 2027-01-02 12:00: b.\n- Seen.", "- 2027-01-02 10:00: c.\n- Seen."
        self.assertMerges(log(STATE, one), log(STATE, two, three), log(STATE, two, one, three))

    def test_an_entry_that_is_not_clear_is_a_conflict(self):
        two = "- 2027-01-02 10:00: b."
        for one in ("- 2027-01-02 11:00: a.\n```\nno end", "- 2027-01-02 11:00: a.\n### Yesterday"):
            self.assertConflict(log(STATE, one), log(STATE, two))
        self.assertConflict(change(STATE, (FIRST, FIRST + "- Seen.\n")), change(STATE, (FIRST, FIRST + "- Sent.\n")))

    def test_a_ticket_with_a_new_number(self):
        row = next(line for line in STATE.split("\n") if line.startswith("| 03")) + "\n"
        four = change(STATE, ("| 03 |", "| 04 |"))
        self.assertConflict(four, state(STATE, "03", "done"))
        self.assertConflict(four, change(STATE, (row, row + row.replace("03", "04"))))
        self.assertConflict(change(STATE, ("| Branch | State |", "| Git | State |")), change(STATE, (row, row + row.replace("03", "04"))))

    def test_escaped_pipes_and_a_table_in_a_code_block(self):
        pipes = change(STATE, ("| map | building | |", "| map | building | a \\| b |"))
        new = ("a \\| b", "a \\| c")
        self.assertMerges(change(pipes, new), state(pipes, "02", "done"), change(state(pipes, "02", "done"), new), base=pipes)
        self.assertConflict(change(pipes, new), change(pipes, ("a \\| b", "z \\| b")), base=pipes)
        head = STATE[STATE.index("| NN"):STATE.index("| 01 |")]
        code = change(STATE, ("## Human gates", f"```\n{head}| 01 | Example | 1 | none | none | building | |\n```\n\n## Human gates"))
        sample, done = ("| Example |", "| Sample |"), ("| map | building |", "| map | done |")
        self.assertMerges(change(code, sample), change(code, done), change(code, sample, done), base=code)

    def test_only_one_side_changes_every_line_end(self):
        dos = STATE.replace("\n", "\r\n")
        self.assertConflict(dos, state(STATE, "01", "done"))
        self.assertConflict(dos, log(STATE, "- New."))

    def test_a_merge_again_changes_nothing(self):
        disk, r2 = log(state(STATE, "01", "done"), "- 2027-01-02 11:00: a."), log(state(STATE, "02", "done"), "- 2027-01-02 10:00: b.")
        both, _ = self.merge(disk, r2)
        self.assertMerges(both, disk, both)
        self.assertMerges(both, r2, both)
        self.assertMerges(both, both, both)

    def test_empty_texts(self):
        self.assertMerges("", "", "", base="")
        text, conflict = self.merge("", log(STATE, "- New."))
        self.assertTrue(conflict)
        self.assertIn("- New.", text)

    def test_many_changes_lose_nothing(self):
        dice = random.Random(7)
        rows = "".join(f"| {n:02} | Task {n} | 1 | none | none | building | |\n" for n in range(4, 12))
        base = change(STATE, ("\n\n## Human", "\n" + rows + "\n## Human"))
        cases = []
        for turn in range(60):
            nns = [f"{n:02}" for n in dice.sample(range(1, 12), 6)]
            sides = []
            for who, mine in (("ann", nns[:3]), ("bob", nns[3:])):
                text = base
                for nn in mine:
                    text = state(text, nn, f"done by {who} {turn}")
                sides.append((log(text, *(f"- 2027-01-02 1{dice.randrange(10)}:00: {who} {turn} {nn}." for nn in mine)), mine))
            cases.append(sides)
        merged = ask(*(("merge", "STATE.md", base, a, b) for (a, _), (b, _) in cases))
        read = ask(*(("parse", got["text"]) for got in merged))
        for turn, (got, plan, ((_, a), (_, b))) in enumerate(zip(merged, read, cases)):
            self.assertFalse(got["conflict"])
            self.assertEqual(plan["problems"], [])
            states = {t["nn"]: t["stateText"] for t in plan["tickets"]}
            self.assertEqual(states, {t: f"done by ann {turn}" if t in a else f"done by bob {turn}" if t in b else states[t] for t in states})
            self.assertEqual((len(states), len(plan["log"]), len(set(plan["log"]))), (11, 8, 8))


class NameSpec(unittest.TestCase):
    """A name from R2 becomes a path on disk only when it is a plan document."""

    HERE = ["trains/STATE.md", "trains/tickets/01-map.md", "caf\u00e9/plan.md"]

    def test_good_names(self):
        names = [*self.HERE, "trains/plan.md", "new plan/tickets/01-a b.md", "trains/research/caf\u00e9.md", "a.b/goal.md"]
        self.assertEqual(ask(("refused", names, self.HERE)), [{}])

    def test_hostile_names(self):
        names = ["../x.md", "trains/../x.md", "trains/tickets/../../x.md", "../trains/x.md", "./x.md", ".ssh/x.md", "/etc/x.md", "//x.md", "x.md", "", "trains/", "trains//x.md",
                 "trains/..%2fx.md", "trains/tickets%2Fx.md", "%2e%2e/x.md", "trains/x\0.md", "trains/x.md\0", "trains/x\n.md", "trains/..\\x.md", "trains/tickets/a/b.md",
                 "trains/conflicts/x.md", "trains/x.sh", "trains/.md", "trains/x.MD", "trains/Tickets/x.md", f"trains/{'x' * 253}.md", "a\u0300" * 99 + "/x.md"]
        self.assertEqual(set(ask(("refused", names, self.HERE))[0]), set(names))

    def test_hidden_names_and_signs_that_nobody_sees(self):
        names = [".trains/plan.md", "trains/.plan.md", "trains/tickets/.01-map.md", "trains/.tickets/x.md", "..trains/plan.md"]
        signs = "\x01\x7f\x85\u00a0\u00ad\u034f\u061c\u115f\u180e\u200b\u200d\u200f\u2028\u2029\u202a\u202e\u202f\u2060\u2066\u2069\u2800\u3164\ufe0f\ufeff\U000e0041"
        names += [name for sign in signs for name in (f"trains/a{sign}b.md", f"tra{sign}ins/a.md")]
        self.assertEqual(set(ask(("refused", names, self.HERE))[0]), set(names))

    def test_instructions_for_agents(self):
        """On a disk of macOS, agents.md is AGENTS.md. On Linux, agents load only the exact name."""
        exact = ["trains/AGENTS.md", "trains/tickets/CLAUDE.md", "trains/CLAUDE.local.md", "trains/research/GEMINI.md"]
        others = ["trains/research/agents.md", "boats/Claude.md", "trains/gemini.md"]
        on_mac, on_linux = ask(("refused", [*exact, *others], self.HERE, True), ("refused", [*exact, *others], self.HERE, False))
        self.assertEqual((set(on_mac), set(on_linux)), ({*exact, *others}, set(exact)))

    def test_names_that_differ_only_in_capitals(self):
        names = ["trains/state.md", "Trains/other.md", "trains/tickets/01-MAP.md", "cafe\u0301/goal.md", "new/a.md", "new/A.md", "NEW/b.md"]
        got = ask(("refused", names, self.HERE))[0]
        self.assertEqual(set(got), set(names) - {"new/a.md"})
        self.assertIn('"trains/STATE.md"', got["trains/state.md"])


if __name__ == "__main__":
    unittest.main()
