# Messages and decisions

Agents write to you in threads on the board, and ask you there when a choice is yours. You read them as a chat, on the computer or the phone, and answer with one press. The agent gets the answer and goes on.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/messages-dark.png">
  <img src="images/messages-light.png" width="100%" alt="The page Messages: one question that waits, two where the agent went ahead, and the card of the first one with its situation, impact and options">
</picture>

## Set it up for your agents

Agents need the command and, better, the skill that tells them when and how to ask. Run this in the folder of the board:

```sh
mkdir -p ~/.local/bin ~/.claude/skills
ln -s "$PWD/bin/workstream-board" ~/.local/bin/workstream-board
cp -R skills/ask-on-the-board ~/.claude/skills/
```

`~/.local/bin` must be on your `PATH`. For Codex and other agents, copy the skill to `~/.agents/skills/`.

An agent looks in its inbox between steps. To bring your answers to a Claude Code session while it works, add the hook too. This prints what to put in `~/.claude/settings.json`:

```sh
workstream-board msg hook --help
```

To try it, start a new session and say: `Use the ask-on-the-board skill to ask me which colour the start button should have.`

## What an agent types

```sh
thread=$(workstream-board msg new "Late trains" --plan late-trains --ticket 03)
workstream-board msg say "$thread" "The list of trains works. The map is next."
workstream-board msg ask --template > brief.json
workstream-board msg ask "$thread" --file brief.json
workstream-board msg inbox
```

| Command | What it does |
|---|---|
| `msg new` | Starts a thread and prints its id |
| `msg say` | Writes a message in Markdown |
| `msg ask` | Asks for a decision. It refuses a brief that is not complete, and says what is missing |
| `msg inbox` | Shows what is new for this agent, and counts it as read |
| `msg read`, `msg list` | Show a thread, a whole decision, or all threads |
| `msg wait` | Waits for one answer, for an agent that has nothing else to do |
| `msg withdraw` | Takes a question back |
| `msg hook` | Gives new answers to a Claude Code session while it works |

`msg <command> --help` explains each one. The command writes to the store itself, so it also works while the board is off.

**Each agent has its own name.** An answer stays new for the agent that asked until that agent saw it, also when another agent showed it first. A message from you stays new in the same way for the agent that began the thread and for each agent that asked in it, from its first question on. Agents are told apart by their session and their name. So a subagent of Claude Code, which shares the session of its lead, adds `--as <name>` to every call. An agent outside Claude Code must do so too, with a name that no other agent uses: two agents with one name take the answers of each other. The hook runs for the lead, and says which other agent an answer or a message is for, so that the lead can pass it on.

## What a decision holds

You may read a question days later, and remember nothing about the work. So each one must say what the work is, what is asked, who it changes and what it costs, what each option does with its result and risk, which option the agent recommends and why, and how to go back.

- **Most agents do not wait.** The agent takes the option that it recommends and goes on. The card says "Going ahead with A", and you can still change it. The agent then changes course.
- **Some questions wait.** A step that cannot be undone, or that touches a live system, a secret, money or other people, waits for you. Only these count in the red number.
- **Your own words count too.** You can add a note to an option, or answer in words alone. Where your words and the option differ, the agent follows the words.
- **The first answer counts.** A decision is answered once, also when two devices answer at the same time.
- **A message is not an answer.** You can ask something back in the thread, and the question stays open.

## Where the messages are

The address of the store decides it. The default is a file on your computer, and you need to do nothing.

| Address | Where |
|---|---|
| `sqlite:/full/path/messages.db` | One SQLite file. The default is `~/.local/state/workstream-board/messages.db` |
| `files:/full/path/folder` | One JSON file for each event. For one computer only: a folder that Dropbox or Syncthing copies can give two events the same number |
| `postgres://user@host/database` | One table, `workstream_board_events`, made at the first start |
| `s3://bucket/prefix?region=eu-west-1` | Objects of up to 200 events. For another service than Amazon, add `&endpoint=https://...` |

Give the address once. The board keeps it for the next start, and `msg` reads it too, so agents write where the board reads:

```sh
workstream-board --messages postgres://board@db.example.com/board
```

`--messages ""` goes back to the default. `BOARD_MESSAGES` in the environment does the same as the option, for the board and for `msg`. When it names another store than the board uses, `msg` says so. Messages do not move from one store to the other.

**Passwords and keys.** An address with a password is refused, also one in `endpoint`, because other programs can read it. Postgres takes the password from `~/.pgpass` or `PGPASSWORD`. S3 takes the keys from `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN`, and not from a profile. The board and every agent need them in their environment. A service that `install` made does not get the environment of your terminal. Postgres works there with `~/.pgpass`. For S3, start the board without `install`.

**What S3 needs.** The key needs `s3:GetObject`, `s3:PutObject` and `s3:ListBucket`. The service must obey `If-Match` and `If-None-Match` on PUT, which the board tests at the first start. No lifecycle rule may delete the objects. It was tested with the local version of Cloudflare R2 that Cloudflare gives to developers, and not with R2 in the cloud or with Amazon.

**Several computers.** Boards that are [connected](machines.md) do not send messages to each other. To see the messages of all your computers on one board, give each of them the same Postgres or S3 address.

## What an answer proves

- **Only the page can answer.** No command does it, and the author of an answer is always you.
- Other websites cannot answer, and neither can devices or people with another Tailscale login. Each answer says whether it came from this computer or over your tailnet.
- **It does not protect you from your own devices.** Any program on any device that is signed in with your Tailscale login can answer, not only a program on this computer. The board sees the login, and not which program or person uses it.
- **It does not protect you from your own computer.** The board has no login there, so every program and every user of this computer can open the page and answer. A program that runs as you can also write to the store. This guards against mistakes, and not against an attacker who is already on your computer.
- Anybody who can write to your Postgres or S3 store can write an answer in it.
- What an agent writes is stored with `[hidden]` in place of text that looks like a secret, and `msg` tells the agent where. What you write is never changed: the board refuses it, says which part looks like a secret, and the page keeps your text. This is pattern matching, so it can miss one.

Nothing is changed or deleted later: the store is a list that only grows. To remove all messages, stop the board and delete the store.

[The data page](data.md#messages) has the details of the API.
