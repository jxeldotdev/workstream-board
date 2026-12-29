"""Goals, what an agent does now, what blocks it, and its steps, all in plain sentences."""
import json
import unittest

from .case import BRIEF, BoardCase, LEAD, LONER, MAIN, PNG


class StorySpec(BoardCase):
    def story(self, agent):
        return self.agents()[agent]["story"]

    def steps(self, agent, query=""):
        return self.get(f"/api/agents/{agent}/story{query}")

    def edit(self, path, at):
        return self.assistant({"type": "tool_use", "id": f"e{at}", "name": "Edit", "input": {"file_path": path}}, at=at)

    def test_goal_and_now_without_any_message(self):
        self.session("quiet", self.user(BRIEF, -300), self.edit("/w/src/timeline.tsx", -40), self.tool_use("t", "cd /w && npm test", at=-20))
        self.start()
        story = self.story("quiet")
        self.assertEqual(story["goal"], "Build a page that shows every train that is late.")
        self.assertEqual(story["now"], "Changing the timeline page and running the tests.")
        self.assertEqual((story["blocked"], story["from"]), (None, "board"))

    def test_its_own_message_says_what_it_does_now(self):
        text = "The fault is in `src/pages/login-form.tsx`. The **login page** is slow on a phone. Next: `npm run build --fast`."
        self.session("talker", self.user("Hi", -90), self.assistant({"type": "text", "text": text}, at=-30))
        self.start()
        story = self.story("talker")
        self.assertEqual((story["now"], story["from"]), ("The login page is slow on a phone.", "agent"))

    def test_the_ticket_gives_the_goal_only_when_it_tells_an_outcome(self):
        ticket = lambda nn: next((self.plans / "alpha/tickets").glob(f"{nn}-*.md"))
        ticket("03").write_text("# Third thing\n\n## Acceptance requirements\n\n- [ ] A draft comes back after a crash.\n- [ ] Tests pass.\n")
        ticket("02").write_text("# Second thing\n\n## Acceptance requirements\n\n- Prompts, thinking and system reminders written by the harness are left out.\n")
        for nn in ("02", "03"):
            self.session(f"solo{nn}", self.user(f"Work on {ticket(nn)}", -60), self.tool_use("t", at=-20))
        self.start()
        self.assertEqual(self.story("solo03")["goal"], "Third thing: a draft comes back after a crash.")
        self.assertEqual(self.story("solo02")["goal"], "Second thing.")

    def test_no_goal_comes_from_code_or_repeats_the_name(self):
        goal = self.plans / "alpha/goal.md"
        goal.write_text("- **End state:** `/team:alpha` starts a server. Its home page shows every late train.\n")
        launch = self.tool_use("w9", name="Agent", description="Build the late trains page", subagent_type="general-purpose", at=-50)
        self.append(self.lead, launch)
        self.append(self.lead, {**self.tool_result("w9", "started", at=-49), "toolUseResult": {"agentId": "same", "status": "async_launched"}})
        path = self.lead.with_suffix("") / "subagents/agent-same.jsonl"
        self.append(path, self.user("Build the late trains page.", -48, isSidechain=True, agentId="same"))
        self.append(path, self.tool_use("t", at=-20))
        self.start()
        self.assertEqual(self.agents()["same"]["name"], "Build the late trains page")
        self.assertEqual(self.story("same")["goal"], "")
        self.assertEqual(self.story(LEAD)["goal"], "The home page shows every late train.")

    def test_blocked_by_a_question_or_an_error(self):
        ask = {"type": "tool_use", "id": "q", "name": "AskUserQuestion", "input": {"questions": [{"question": "Both look good. Red or blue?"}]}}
        self.session("asker", self.user(BRIEF, -60), self.assistant(ask, at=-10))
        failed = self.assistant({"type": "text", "text": "You have reached your usage limit."}, at=-10, reason="stop_sequence")
        self.session("limit", self.user(BRIEF, -60), {**failed, "isApiErrorMessage": True})
        self.start()
        self.assertEqual(self.story("asker")["blocked"], "It asks you: Both look good. Red or blue?")
        self.assertEqual(self.steps("asker")[0]["kind"], "asked")
        self.assertEqual(self.story("limit")["blocked"], "An error from Claude stopped it: You have reached your usage limit.")
        self.assertEqual(self.steps("limit")[0]["kind"], "blocked")
        self.assertEqual((self.story("asker")["needsYou"], self.story("limit")["needsYou"]), (True, False))

    def test_a_lead_that_waits_for_its_agents_is_not_blocked(self):
        self.append(self.lead, {**self.says("Both agents are at work."), "message": {"role": "assistant", "content": [{"type": "text", "text": "Both agents are at work."}], "stop_reason": "end_turn"}})
        self.start()
        story = self.story(LEAD)
        self.assertRegex(story["now"], r"^Waiting for \d agents?\.$")
        self.assertEqual((story["blocked"], story["needsYou"]), (None, False))

    def test_an_agent_that_an_error_stopped_says_why(self):
        path = next(self.projects.rglob("agent-worker1.jsonl"))
        self.append(path, {**self.says("You have reached your usage limit."), "isApiErrorMessage": True, "isSidechain": True, "agentId": "worker1"})
        self.start()
        agent = self.agents()["worker1"]
        self.assertEqual((agent["status"], agent["story"]["blocked"]), ("stale", "An error from Claude stopped it: You have reached your usage limit."))

    def test_only_the_open_question_blocks(self):
        said = lambda text, at: self.assistant({"type": "text", "text": text}, at=at, reason="end_turn")
        path = self.projects / f"-work-loner/{LONER}.jsonl"
        self.append(path, said("Should I delete the old database?", -8))
        self.append(path, self.user("No, keep it.", -6))
        self.start()
        self.assertEqual((self.story(LONER)["blocked"], self.story(LONER)["needsYou"]), (None, False))
        stream = self.stream()
        self.append(path, said("The page is done. Want me to merge it (or wait for the review?)", 0))
        snapshot = stream.wait(lambda s: self.agents(s)[LONER]["story"]["needsYou"], 5)
        self.assertIsNotNone(snapshot)
        self.assertEqual(self.agents(snapshot)[LONER]["story"]["blocked"], "It asks you: The page is done. Want me to merge it (or wait for the review?)")

    def test_steps_leave_out_what_says_nothing_alone(self):
        said = [
            "Landed.", "Both are mine.", "Now 4391.", "The server's `--port` is clean.", "It reads live from the real `~/.agents/plans` and `CLAUDE.md`.",
            "I'll run the tests again.", "The empty page now has a clear message.", "The fault is in `src/a.ts`. The late trains sort by time again.",
        ]
        self.session("quiet", self.user(BRIEF, -100), *[self.assistant({"type": "text", "text": t}, at=-90 + n) for n, t in enumerate(said)])
        self.start()
        self.assertEqual([s["text"] for s in self.steps("quiet")][::-1], ["Started work.", "The empty page now has a clear message.", "The late trains sort by time again."])

    def test_steps_hold_no_commands_and_page_backwards(self):
        words = ["I found the cause of the delay.", "The page is done.", "The list is sorted."]
        said = [r for n, w in enumerate(words) for r in (self.tool_use(f"c{n}", "rm -rf /secret/place", at=-60 + n * 10), self.assistant({"type": "text", "text": w}, at=-55 + n * 10))]
        self.session("steps", self.user(BRIEF, -100), *said)
        self.start()
        steps = self.steps("steps")
        self.assertEqual([(s["kind"], s["text"]) for s in steps], [
            ("progress", words[2]), ("finished", words[1]), ("found", words[0]), ("start", "Started work."),
        ])
        self.assertNotIn("secret", json.dumps(steps))
        page = self.steps("steps", "?limit=2")
        self.assertEqual(page, steps[:2])
        self.assertEqual(self.steps("steps", f"?limit=2&before={page[-1]['at']}"), steps[2:])
        self.assertEqual({s["agentId"] for s in self.get("/api/story")} - set(self.agents()), set())
        self.assertIn("worker1", {s["agentId"] for s in self.get("/api/workstreams/alpha/story")})
        self.assertEqual(self.request("/api/agents/nobody/story")[0], 404)
        self.assertEqual(self.request("/api/story?before=x")[0], 400)

    def test_secrets_are_hidden_in_stories(self):
        key = "ghp_" + "a1B2" * 9
        self.session("leak", self.user(f"Build a page with the token {key} in it.", -60), self.assistant({"type": "text", "text": f"I use {key} now."}, at=-20))
        self.start()
        for path in ("/api/snapshot", "/api/story", "/api/agents/leak/story"):
            self.assertNotIn(key.encode(), self.request(path)[2])

    def test_captions_come_from_the_words_around_a_picture(self):
        image = lambda n: [{"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": n}}]
        read = lambda n, path: self.assistant({"type": "tool_use", "id": n, "name": "Read", "input": {"file_path": path}}, at=-40)
        text = lambda t, at: self.assistant({"type": "text", "text": t}, at=at)
        self.session("eyes", self.user(BRIEF, -90), text("The list now fits.", -50), read("a", "/w/list-1440-dark.png"), self.tool_result("a", image("iVBORw0KGgoAAAAB"), at=-39))
        self.session("late", self.user(BRIEF, -90), read("a", "/w/p1.png"), self.tool_result("a", image("iVBORw0KGgoAAAAC"), at=-39), text("The empty page reads well.", -30))
        self.session("mute", self.user(BRIEF, -90), self.edit("/w/timeline.tsx", -45), self.assistant({"type": "tool_use", "id": "a", "name": "Read", "input": {"file_path": "/w/wtl-390.png"}}, at=-40), self.tool_result("a", image("iVBORw0KGgoAAAAD"), at=-39))
        self.start()
        captions = {s["agentId"]: s["caption"] for s in self.get("/api/snapshot")["shots"]}
        self.assertEqual(captions["eyes"], "The list now fits.")
        self.assertEqual(captions["late"], "The empty page reads well.")
        self.assertEqual(captions["mute"], f"{self.agents()['mute']['name']}, phone width")

    def test_new_steps_reach_the_stream(self):
        self.start()
        stream = self.stream()
        self.assertIsNotNone(stream.wait(lambda s: True, 5))
        self.append(self.lead, self.says("The first part is finished."))
        items = stream.steps.get(timeout=5)
        self.assertEqual([(s["agentId"], s["kind"], s["text"]) for s in items], [(LEAD, "finished", "The first part is finished.")])

    def test_no_longer_blocked_is_not_a_blocked_step(self):
        texts = {
            "The build is not blocked any more.": "progress", "Task 03 is no longer blocked.": "progress", "The export isn\u2019t stuck now.": "progress",
            "I unblocked the build of the page.": "progress", "The review no longer needs your approval.": "progress",
            "I am blocked by the missing login.": "blocked", "The page is not ready, and I am stuck.": "blocked", "The plan needs your approval.": "blocked",
        }
        for n, text in enumerate(texts):
            self.session(f"says{n}", self.user("Go", -65), self.assistant({"type": "text", "text": text}, at=-60))
        self.start()
        kinds = {text: self.get(f"/api/agents/says{n}/story")[0]["kind"] for n, text in enumerate(texts)}
        self.assertEqual(kinds, texts)

    def test_work_that_is_thrown_away_is_no_change(self):
        said = self.assistant({"type": "text", "text": "The list of late trains reads the wrong table."}, at=-500)
        write = lambda at: self.tool_use(f"w{at}", "cd /tmp/try && cat > probe.css <<'E'\nE", at=at)
        self.session("reviewer", self.user(BRIEF, -600), said, write(-40), write(-20))
        self.session("silent", self.user(BRIEF, -600), write(-40), write(-20))
        self.session("styler", self.user(BRIEF, -600), self.edit("/w/src/css.ts", -20))
        self.start()
        self.assertEqual(self.story("reviewer")["now"], "The list of late trains reads the wrong table.")
        self.assertEqual(self.story("silent")["now"], "Trying something out.")
        self.assertEqual(self.story("styler")["now"], "Changing the code.")

    def test_a_picture_of_the_first_address_is_the_home_page(self):
        folder = self.plans / "alpha/shots"
        for name in ("slash-1440.png", "root.png"):
            (folder / name).write_bytes(PNG)
        self.start()
        captions = [s["caption"] for s in self.get("/api/snapshot")["shots"]]
        self.assertIn("Home page, desktop width", captions)
        self.assertFalse([c for c in captions if "lash" in c or "oot" in c], captions)

    def test_a_bold_label_can_open_the_requirements(self):
        ticket = next((self.plans / "alpha/tickets").glob("03-*.md"))
        ticket.write_text("# Third thing\n\n**Acceptance requirements**\n\n- [ ] A draft comes back after a crash.\n")
        self.session("solo", self.user(f"Work on {ticket}", -60), self.tool_use("t", at=-20))
        self.start()
        self.assertEqual(self.story("solo")["goal"], "Third thing: a draft comes back after a crash.")

    def test_a_weak_file_name_is_no_caption(self):
        folder = self.plans / "alpha/shots"
        for name in ("windark.png", "sheet.png", "app-task.png", "xy-390-dark.png", "03-third-thing-windark.png", "empty-list-390.png"):
            (folder / name).write_bytes(PNG + name.encode())
        self.start()
        captions = sorted(s["caption"] for s in self.get("/api/snapshot")["shots"] if not s["agentId"])
        self.assertEqual(captions, sorted(["Alpha plan"] * 3 + ["Alpha plan, phone width, dark", "Third thing", "Empty list, phone width", "Second thing"]))

    def test_chat_around_a_picture_is_no_caption(self):
        image = [{"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "iVBORw0KGgoAAAAE"}}]
        text = lambda t, at: self.assistant({"type": "text", "text": t}, at=at)
        read = self.assistant({"type": "tool_use", "id": "a", "name": "Read", "input": {"file_path": "/w/win.png"}}, at=-40)
        self.session("chat", self.user(BRIEF, -90), text("Agreed, it is too big for a small box.", -50), read, self.tool_result("a", image, at=-39), text("The page has landed, so I'm changing the next one.", -30))
        self.start()
        self.assertEqual([s["caption"] for s in self.get("/api/snapshot")["shots"] if s["agentId"] == "chat"], [self.agents()["chat"]["name"]])

    def test_a_workstream_says_what_its_newest_agent_says(self):
        text = lambda t, at, **more: self.assistant({"type": "text", "text": t}, at=at, **more)
        self.session("older", self.user(BRIEF, -90), text("The list of late trains sorts by time now.", -60))
        self.session("newer", self.user(BRIEF, -90), text("Every late train now has its platform beside it.", -30))
        self.session("vague", self.user(BRIEF, -90), text("Very close to it now.", -10))
        self.start()
        self.assertEqual(self.workstreams()["unplanned-loner"]["now"], "Every late train now has its platform beside it.")
        self.assertIsNone(self.workstreams()["beta"]["now"])

    def test_a_question_makes_sense_alone(self):
        long = "Search, Agents, Timeline and the pull request button do not do anything in it yet, and the other three workstreams on the page are made up, so only the first one shows what really happened in this session today."
        look = "Timeline and full screen would stay, in the new look."
        clear = "Should Haiku look at each screenshot and write its caption?"
        texts = {
            # Clear without the text before it.
            f"I'm still waiting on one decision from you. {clear}": clear,
            "I'd add the captions next, as a separate change.\n\nWant me to open a pull request for the workstream board?": "Want me to open a pull request for the workstream board?",
            '"Show in the cloud" could mean two things. Which do you want from the workstream board?': "Which do you want from the workstream board?",
            # Points back, or is too short.
            f"I'll rebuild the real board to look like this. {look}\n\nShould I build this one?": f"{look} Should I build this one?",
            "The hiding that's already there stays.\n\nShould the main map keep big workstreams folded like this, or show all 60 tasks?":
                "The hiding that's already there stays. Should the main map keep big workstreams folded like this, or show all 60 tasks?",
            "All checks pass. Merge now?": "All checks pass. Merge now?",
            "Should I build this one?": "Should I build this one?",
        }
        ask = lambda text: json.dumps([*texts, text])
        got = self.node(f"""
            import {{ askedIn }} from "{MAIN.parent / 'words.ts'}";
            console.log(JSON.stringify({ask(f"{long}\n\nShould I build this one?")}.map((text) => askedIn(text))));
        """)
        self.assertEqual(dict(zip(texts, got)), texts)
        # Too long together: the older sentence is cut, and the question stays whole.
        self.assertLessEqual(len(got[-1]), 200)
        self.assertTrue(got[-1].startswith("Search, Agents, Timeline") and got[-1].endswith("… Should I build this one?"), got[-1])


if __name__ == "__main__":
    unittest.main()
