"""The short names of agents."""
import json
import unittest

from .case import BRIEF, BoardCase, LEAD, MAIN


class NameSpec(BoardCase):
    """One or two words for each agent, one of a kind, and the same tomorrow."""

    def child(self, name, description, at):
        self.append(self.lead, self.tool_use(f"call-{name}", name="Agent", description=description, subagent_type="general-purpose", at=at))
        self.append(self.lead, {**self.tool_result(f"call-{name}", "started", at=at), "toolUseResult": {"agentId": name, "status": "async_launched"}})
        path = self.lead.with_suffix("") / f"subagents/agent-{name}.jsonl"
        self.append(path, self.user(BRIEF, at, isSidechain=True, agentId=name))
        self.append(path, self.tool_use("t", at=at + 1))
        return path

    def shorts(self):
        return {i: a["short"] for i, a in self.agents().items()}

    def test_a_description_gives_a_role(self):
        names = {
            "Design the workstream board": "Board designer", "Fix the server review findings": "Server fixer", "Review the web app": "Web reviewer",
            "Review scripts, tests and docs": "Script reviewer", "Final security and correctness review": "Security reviewer", "Independent early review": "Reviewer",
            "Build expandable agent output": "Output builder", "Write a skill for the plan files": "Skill writer", "Run the checkout plan": "Lead", "Payment element": "Payment builder",
        }
        got = self.node(f"""
            import {{ roleNames }} from "{MAIN.parent / 'role.ts'}";
            console.log(JSON.stringify({json.dumps(list(names))}.map((name) => roleNames({{ kind: "subagent", name, type: "agent" }}, false)[0])));
        """)
        self.assertEqual(dict(zip(names, got)), names)

    def test_names_differ_and_stay_when_others_come_and_go(self):
        state = str(self.dir / "state")
        first = self.child("one", "Fix the server", -50)
        self.child("two", "Fix the server", -40)
        server = self.start("--state", state)
        shorts = self.shorts()
        self.assertEqual((shorts[LEAD], shorts["one"], shorts["two"]), ("Lead", "Server fixer", "Server fixer 2"))
        server.kill()
        first.unlink()
        self.child("three", "Fix the server", -30)
        self.start("--state", state)
        shorts = self.shorts()
        self.assertEqual((shorts["two"], shorts["three"]), ("Server fixer 2", "Server fixer"))
        own = [a["short"] for a in self.agents().values() if a["workstreamId"] == "alpha"]
        self.assertEqual(len(own), len(set(own)))


if __name__ == "__main__":
    unittest.main()
