<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.png">
  <img src="docs/images/banner-light.png" width="100%" alt="Workstream board. See what your agents are doing and what waits on you.">
</picture>
</p>

Workstream board is a local web page that shows every plan in `~/.agents/plans/` and every Claude Code agent on your computer. It changes by itself while the work moves. Your agents write to you there, and you decide there.

[![Tests](https://img.shields.io/github/actions/workflow/status/jxeldotdev/workstream-board/test.yml?branch=main&style=flat-square&label=tests&labelColor=141413&color=64615b)](https://github.com/jxeldotdev/workstream-board/actions/workflows/test.yml) [![MIT license](https://img.shields.io/badge/license-MIT-64615b?style=flat-square&labelColor=141413)](LICENSE)

[Try the demo](#try-the-demo) &nbsp;/&nbsp; [Use it](#use-it-for-your-own-work) &nbsp;/&nbsp; [Privacy](#privacy-and-security) &nbsp;/&nbsp; [Limits](#limits) &nbsp;/&nbsp; [Docs](#documentation)

![A short film of the demo: a plan as a graph, then a question of an agent that the viewer answers, and the agent that goes on](docs/images/demo.gif)

## Try the demo

You need Node 22.18 or newer with npm, `curl`, `bash`, and macOS or Linux.

```sh
git clone https://github.com/jxeldotdev/workstream-board
cd workstream-board
bin/workstream-board demo --live
```

Open the address that it prints, such as `http://127.0.0.1:4317`. The first start gets the packages from npm and builds the page, which can take a minute. Press Ctrl C to stop it.

The demo has eight invented plans. One of them has 60 tasks, and two of them show together as one workstream. Its agents write to you under **Messages**. Answer one of them, and watch it follow your answer. After about 20 seconds another one asks something new. The demo reads none of your own files and writes no message in your own store.

## What you see

### Agents that ask, and go on

An agent starts a thread, tells you what it did, and asks when a choice is yours. The question tells the whole story, so you can decide without remembering the work. Most agents go ahead with what they recommend, and change course if you choose something else. Only a step that cannot be undone, or that touches money, a live system or other people, waits for you.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/messages-dark.png">
  <img src="docs/images/messages-light.png" width="100%" alt="The page Messages: one question that waits, two where the agent went ahead, and the card of the first one with its situation, impact and options">
</picture>

It works the same on your phone:

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/phone-question-dark.png">
  <img src="docs/images/phone-question-light.png" width="45%" alt="A question on the phone, with what it is about and what it changes">
</picture>&nbsp;
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/phone-choose-dark.png">
  <img src="docs/images/phone-choose-light.png" width="45%" alt="The options on the phone, each with its result and risk and a button">
</picture>
</p>

[Messages and decisions](docs/messages.md) says how to set it up for your agents, and how to keep the messages in SQLite, Postgres, S3 or plain files.

### A plan as a graph

The lines show which task waits for which, so you can see what runs now and what can start next. The plan in this picture has 60 tasks.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/plan-dark.png">
  <img src="docs/images/plan-light.png" width="100%" alt="A plan with 60 tasks as a graph, with lines from each task to the tasks that wait for it">
</picture>

### What an agent did

Open a task to read its ticket, the goal of its agent, and each step in plain sentences, with the screenshots and pull requests that the agent made.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/task-dark.png">
  <img src="docs/images/task-light.png" width="100%" alt="The window of a task: the goal of the agent, what it does now, its steps with their times, and its newest screenshot">
</picture>

### What waits on you

Questions from agents, plans to approve, decisions, and pull requests to review or merge are in one list.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/needs-you-dark.png">
  <img src="docs/images/needs-you-light.png" width="100%" alt="The list of what waits on you: a plan to approve, a pull request to merge, a decision and a question from an agent">
</picture>

### Every plan on one page

Each row says whether a plan runs, is blocked, is done or needs you, and how many of its tasks are finished. The newest words and screenshots of your agents arrive beside it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/board-dark.png">
  <img src="docs/images/board-light.png" width="100%" alt="The board: a list of plans with their status, tasks, agents and pull requests, and the live messages of the agents beside it">
</picture>

### Plans that belong together

When one job grows out of another, add one line to the top of the `STATE.md` of the new plan, such as `Part of: faster-checkout`. The board then shows both plans as one workstream, and you can still open each one alone.

### The same plans on all your computers

Turn on remote mode, and the board syncs your plans, messages and pictures with your own bucket in Cloudflare R2, in both directions. Agents on your other computers, or in the cloud, then work with the same plans. When a file looks like it has a secret, it stays on your computer, and the board says why. It is off until you turn it on.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/sync-dark.png">
  <img src="docs/images/sync-light.png" width="100%" alt="The page Sync: one file that changed on two computers with the place of its copy, and two files that are held because they look like they have a secret">
</picture>

[Sync with Cloudflare R2](docs/sync.md) has the steps, what it sends and what it costs.

## Use it for your own work

Run this in the folder that you cloned. It starts the board, or finds the one that runs, and opens your browser:

```sh
bin/workstream-board
```

Your Claude Code agents of the last 3 days show at once. Plans show when they have a folder in `~/.agents/plans/`.

### Let your agent write the plans

A plan is a folder of Markdown files. The [`plan-files` skill](skills/plan-files/SKILL.md) in this repository teaches an agent to write that folder, give each ticket to a subagent and keep the state true. The skill works without the board, and the board works without the skill.

To install it for Claude Code, copy its folder:

```sh
mkdir -p ~/.claude/skills
cp -R skills/plan-files ~/.claude/skills/
```

Then start a new session and ask for a job, for example: `Use the plan-files skill to plan and build the CSV export.` The plan shows on the board after the agent writes its `STATE.md`.

The [`ask-on-the-board` skill](skills/ask-on-the-board/SKILL.md) teaches an agent to ask you on the board and to keep working. [Its page](docs/messages.md#set-it-up-for-your-agents) says how to install it.

<details>
<summary><b>Install the skill for plans for Codex and other agents</b></summary>

<br>

For Codex and other agents that read skills from `~/.agents/skills/`:

```sh
mkdir -p ~/.agents/skills
cp -R skills/plan-files ~/.agents/skills/
```

If your agent uses another folder, copy `skills/plan-files` there. If it has no skills, tell it to read `SKILL.md` in that folder.

</details>

<details>
<summary><b>All commands, and what to do when a start fails</b></summary>

<br>

```sh
bin/workstream-board            # start it, or find the one that runs, and open the browser
bin/workstream-board status     # say whether it runs, and where
bin/workstream-board stop
bin/workstream-board install    # keep it running with launchd or systemd
bin/workstream-board uninstall
bin/workstream-board demo --live --tasks 20    # the demo, with 10 to 60 tasks in its largest plan
```

`bin/workstream-board --help` lists every option. To run the command from any folder, link it into a folder on your `PATH`:

```sh
mkdir -p ~/.local/bin
ln -s "$PWD/bin/workstream-board" ~/.local/bin/workstream-board
```

If a start fails, it prints the reason. The logs are `server.log` and `build.log` in `~/.local/state/workstream-board/`.

</details>

## Privacy and security

- **It listens on `127.0.0.1` only.** Other computers cannot open the board, unless you [share it through Tailscale](docs/machines.md#who-can-open-a-board). It sends no usage data.
- **It has no login.** Every program and every user on your computer can open it. It answers requests that read, and takes one thing: your messages and answers, only from its own page.
- **In local mode, nobody else can answer your agents over the network.** A program or a person on this computer can, as you can. In remote mode, or with messages in S3 or Postgres, so can everybody who has the key. [More about this](docs/messages.md#what-an-answer-proves).
- **It never changes your transcripts, and changes your plans only in remote mode.** Then it also writes what your other computers sent to the bucket. It reads your plans and transcripts, the email address of each Claude Code login, and your `tmux` panes if you use `tmux`. [The data page](docs/data.md#sources) gives the exact places.
- **The key of the bucket is as strong as this computer.** In remote mode, who has it can read all plans and messages there, change or remove plans on each of your computers, and write answers in your name. Agents act on both. So give the key only to computers that you trust as much as this one, make a key for this bucket alone, and replace it in Cloudflare when you lose a computer.
- **It hides secrets, but it can miss some.** Text that looks like a token, a key or a password shows as `[hidden]`. This is pattern matching, so a secret in an unusual form can still show. Pictures are not masked.
- **Summaries are off by default.** When you turn them on, the board sends masked parts of your transcripts to Claude.

The board uses the network for these things only:

- npm, to get the packages for the first build and after an update
- GitHub, through the command `gh` if you installed it and logged in, to read the state of your pull requests
- your other computers, only if you [connect them through Tailscale](docs/machines.md)
- Claude, only if you turn on summaries
- your bucket in Cloudflare R2 or S3, only if you turn on remote mode, to sync your plans and their pictures. Nobody can check the text in a picture for secrets, so `--pictures off` leaves them out. Messages and answers go there too. [Sync with Cloudflare R2](docs/sync.md#what-syncs-and-what-is-held) says what it sends and what it holds back
- your Postgres or S3, only if you [keep the messages there](docs/messages.md#where-the-messages-are)

### Summaries send parts of your transcripts to Claude

Without summaries, the board shows the sentences that your agents wrote. With them, a small Claude model (Haiku) writes what each agent does in plain words. Your choice stays until you change it.

```sh
bin/workstream-board --summaries on
bin/workstream-board --summaries off
```

The known forms of secrets are hidden before anything is sent, but a secret in another form can be missed. Summaries count as Claude usage of the login that the agent uses.

<details>
<summary><b>What summaries send, and what they cost</b></summary>

<br>

When summaries are on and a page is open, the server runs your local `claude` command for the agents and workstreams that did something new.

For each busy agent, it sends:

- up to 9,000 characters from the newest part of the transcript: instructions, messages, the titles of tool calls and the end of their output
- up to 2,500 characters of the first instruction to the agent, however old it is, with the first summary of that agent
- what the board already knows: the name, status, role, goal, last summary and latest steps of the agent, and the short names of the other agents in its workstream

For each busy workstream, it sends the goal, the titles of its running tasks, and the short names, status and sentences of its agents. A sentence says what an agent does now or what blocks it.

`claude` reports what each update costs at list price, and `/api/health` adds it up for the day under `summaries.dollars`. In use in December 2026, the average was about 0.001 US dollars for one update. The board stops after 1,500 updates in a day.

[The data page](docs/data.md#summaries) gives every limit.

</details>

## Limits

- The board shows agents of Claude Code only. Plans from any agent show, because they are Markdown files.
- Transcripts are not a public format. A new version of Claude Code can change them, and the board can then miss something.
- The sync and the messages in S3 were tested with the local version of Cloudflare R2 that Cloudflare gives to developers. They were not tested with R2 in the cloud, or with Amazon.
- Windows is not supported.
- The app was developed and tested on Linux. The tests of the macOS service use a stand-in for `launchd`.
- [Cloud sessions](docs/cloud.md) were never tested against the real Tailscale service. They are off.

## Documentation

| Page | What it explains |
| :--- | :--- |
| [Messages and decisions](docs/messages.md) | How agents ask, how you answer, and where the messages are kept |
| [Sync with Cloudflare R2](docs/sync.md) | The same plans, messages and pictures on all your computers, and for agents in the cloud |
| [Data](docs/data.md) | What the board reads, and each status, rule and limit |
| [Several machines](docs/machines.md) | One board for all your computers, and how to open it on your phone |
| [Cloud sessions](docs/cloud.md) | How a Claude cloud session can join the board |
| [Contributing](CONTRIBUTING.md) | How to run the tests |

<details>
<summary><b>How the repository is organized</b></summary>

<br>

| Path | What it holds |
| :--- | :--- |
| `bin/workstream-board` | The command |
| `server/` | The Node server. Node runs the TypeScript files as they are, and the one package that it always needs is `ws`. Postgres, S3, the check for secrets and the pictures of the sync have one more each |
| `web/` | The React page and its tests |
| `scripts/` | The parts of the command that build the page and install the service |
| `demo/` | The invented plans, agents and messages of the demo |
| `skills/` | The two skills |
| `tests/` | The tests of the server and the command |
| `docs/` | The pages in the table above, and the pictures |

</details>

## License

The code and the skills have the [MIT license](LICENSE). The fonts Schibsted Grotesk and IBM Plex Mono have the SIL Open Font License, and [their license texts](web/src/styles/fonts) are beside them.
