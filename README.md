# Workstream board

Workstream board is a local web page that shows every plan in `~/.agents/plans/` and every Claude Code agent on your computer. It shows what runs, what is blocked and what waits on you, and it changes by itself while the work moves.

![The board with seven invented plans, the agents at work and what waits on you](docs/images/board.png)

A plan is a folder of Markdown files. The [`plan-files` skill](skills/plan-files/SKILL.md) in this repository teaches an agent to write that folder, give each ticket to a subagent and keep the state true. The skill works without the board, and the board works without the skill.

## Start the demo

![A short film of the demo: the list, a plan as a graph, a task and its agent](docs/images/demo.gif)

You need Node 22.18 or newer with npm, `curl`, `bash`, and macOS or Linux. Copy the address of this repository from the **Code** button, and put it in the first command:

```sh
git clone your_copied_address workstream-board
cd workstream-board
bin/workstream-board demo --live
```

The first start gets the packages from npm and builds the page, which can take a minute. Then open the address that it prints, such as `http://127.0.0.1:4317`. Everything in the demo is invented, and it reads none of your own files. Press Ctrl C to stop it. Add `--tasks 60` to see a large plan.

## Show your own work

```sh
bin/workstream-board            # start it, or find the one that runs, and open the browser
bin/workstream-board status     # say whether it runs, and where
bin/workstream-board stop
bin/workstream-board install    # keep it running with launchd or systemd
bin/workstream-board uninstall
```

`bin/workstream-board --help` lists every option. To run the command from any folder, link it into a folder on your `PATH`:

```sh
mkdir -p ~/.local/bin
ln -s "$PWD/bin/workstream-board" ~/.local/bin/workstream-board
```

If a start fails, it prints the reason. The logs are `server.log` and `build.log` in `~/.local/state/workstream-board/`.

## Install the skill

The skill is a folder with Markdown files, so you install it with a copy. For Claude Code:

```sh
mkdir -p ~/.claude/skills
cp -R skills/plan-files ~/.claude/skills/
```

For Codex and other agents that read skills from `~/.agents/skills/`:

```sh
mkdir -p ~/.agents/skills
cp -R skills/plan-files ~/.agents/skills/
```

If your agent uses another folder, copy `skills/plan-files` there. If it has no skills, tell it to read `SKILL.md` in that folder.

Then start a new session and ask for a job, for example: `Use the plan-files skill to plan and build the CSV export.` The plan shows on the board after the agent writes its `STATE.md`.

## What the board reads

The board never changes your plans or transcripts. It reads:

- **Plans**: each folder in `~/.agents/plans/` that has a `STATE.md`
- **Agents**: the Claude Code transcripts of the last 3 days in `~/.claude` and every `~/.claude-*` folder
- **Logins**: the email address of each Claude Code login, to show which account an agent uses
- **Pull requests**: their state, through the GitHub command `gh`, if you installed it and logged in
- **Terminals**: the list of panes from `tmux`, if you use it

In a plan folder, the board goes three folders deep. It leaves out `node_modules`, `dist`, folders whose name starts with a dot, links, and folders that are a project of their own.

A workstream that needs nothing from you and did not change for 3 days is hidden. The Hidden bar at the bottom of the list shows it again.

[Where the data comes from](docs/data.md) explains each status, each rule and each limit.

## Privacy and security

The server listens on `127.0.0.1` only, so other computers cannot open the board. It has no login: every program and every user on your computer can open it. It answers only requests that read.

Transcripts can hold secrets. The board replaces text that looks like a token, a key or a password with `[hidden]`. This is pattern matching, so a secret in an unusual form can still show. Pictures are not masked.

The board sends no usage data. It uses the network for these things:

- npm, to get the packages for the first build and after an update
- GitHub, through `gh`, to read the state of your pull requests
- your other computers, only if you [connect them through Tailscale](docs/machines.md)
- Claude, only if you turn on summaries

### Summaries send parts of your transcripts to Claude

Summaries are off by default. Without them, the board shows the sentences that your agents wrote. With them, a small Claude model (Haiku) writes what each agent does in plain words.

```sh
bin/workstream-board --summaries on
bin/workstream-board --summaries off
```

When summaries are on and a page is open, the server runs your local `claude` command for the agents and workstreams that did something new. It hides the known forms of secrets first. It can miss a secret in another form.

For each busy agent, it sends:

- up to 9,000 characters from the newest part of the transcript: instructions, messages, the titles of tool calls and the end of their output
- up to 2,500 characters of the first instruction to the agent, however old it is, with the first summary of that agent
- what the board already knows: the name, status, role, goal, last summary and latest steps of the agent, and the short names of the other agents in its workstream

For each busy workstream, it sends the goal, the titles of its running tasks, and the short names, status and sentences of its agents. A sentence says what an agent does now or what blocks it. [The data page](docs/data.md#summaries) gives every limit.

This counts as Claude usage of the login that the agent uses. `claude` reports what each update costs at list price, and `/api/health` adds it up for the day under `summaries.dollars`. In use in December 2026, the average was about 0.001 US dollars for one update. The board stops after 1,500 updates in a day. Your choice stays until you change it.

## Limits and what is not tested

- The board shows agents of Claude Code only. Plans from any agent show, because they are Markdown files.
- Transcripts are not a public format. A new version of Claude Code can change them, and the board can then miss something.
- Windows is not supported.
- The app was developed and tested on Linux. The tests of the macOS service use a stand-in for `launchd`.
- [Cloud sessions](docs/cloud.md) were never tested against the real Tailscale service. They are off.

## How the repository is organized

| Path | What it holds |
| --- | --- |
| `bin/workstream-board` | The command |
| `server/` | The Node server. Node runs the TypeScript files as they are, and the one package is `ws` |
| `web/` | The React page and its tests |
| `scripts/` | The parts of the command that build the page and install the service |
| `demo/` | The invented plans and agents of the demo |
| `skills/plan-files/` | The skill |
| `tests/` | The tests of the server and the command |
| `docs/` | [Data](docs/data.md), [several machines](docs/machines.md) and [cloud sessions](docs/cloud.md) |

[CONTRIBUTING.md](CONTRIBUTING.md) says how to run the tests.

## License

The code and the skill have the [MIT license](LICENSE). The fonts Schibsted Grotesk and IBM Plex Mono have the SIL Open Font License, and [their license texts](web/src/styles/fonts) are beside them.
