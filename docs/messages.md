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
| `msg copy` | Copies all messages of one store to another |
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
| `s3://bucket/prefix?region=eu-west-1` | Objects of up to 200 events. For another service than Amazon, such as [Cloudflare R2](#messages-in-cloudflare-r2), add `&endpoint=https://...` |

Give the address once. The board keeps it for the next start, and `msg` reads it too, so agents write where the board reads:

```sh
workstream-board --messages postgres://board@db.example.com/board
```

`--messages ""` goes back to the default. In [remote mode](#messages-in-cloudflare-r2), the default is the folder `messages` in the bucket of your plans. `BOARD_MESSAGES` in the environment does the same as the option, for the board and for `msg`. When it names another store than the board uses, `msg` says so. Messages do not move by themselves when you change the address: [copy them](#copy-messages-to-another-store).

**Passwords and keys.** An address with a password is refused, also one in `endpoint`, because other programs can read it. Postgres takes the password from `~/.pgpass` or `PGPASSWORD`. S3 takes `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` from the file `~/.config/workstream-board/r2.env`, which only you may read, and not from a profile. Cloudflare calls them Access Key ID and Secret Access Key. Without that file it takes them, and `AWS_SESSION_TOKEN`, from the environment. When the file is there, keys in the environment do not count, because they can be for other work. A service that `install` made, and the hook of each agent, do not get the environment of your terminal, so they need the file.

**Which server.** Only the address decides it. Without `endpoint` it is Amazon, and `AWS_ENDPOINT_URL` in the environment does not count. An `endpoint` must start with `https://`, except on this computer.

**What S3 needs.** The key needs `s3:GetObject`, `s3:PutObject` and `s3:ListBucket`. The service must obey `If-Match` and `If-None-Match` on PUT, which the board tests at the first start. No lifecycle rule may delete the objects. It was tested with the local version of Cloudflare R2 that Cloudflare gives to developers, and not with R2 in the cloud or with Amazon.

**Several computers.** Boards that are [connected](machines.md) do not send messages to each other. To see the messages of all your computers on one board, give each of them the same Postgres or S3 address.

### Messages in Cloudflare R2

```sh
workstream-board --messages "s3://my-bucket/messages?region=auto&endpoint=https://<account id>.r2.cloudflarestorage.com"
```

When the board runs with `--mode remote --bucket <address>`, it syncs your plans with that bucket and keeps the messages there too, so you need no `--messages`. [Sync with Cloudflare R2](sync.md) has the steps. The first start shows the server, what goes there and what is held back, and asks for a yes. A script gives `--yes`. The messages that you had before stay where they were, and the start prints the command that copies them.

**The hook stays fast.** Each computer keeps a copy of the messages in `~/.local/state/workstream-board/copies/`. The hook looks only in that copy, and takes less than 50 ms when there is no news. At most once in 10 seconds it also starts a look at R2 in the background, and no agent waits for that. So an answer reaches a working agent with its next tool call after about 10 seconds, also when no board runs on its computer. Before an agent that wrote on the board stops, the hook asks R2 itself, for 2 seconds at most.

The copy only makes reading fast. Each write goes to R2 with a condition, so one decision still gets one answer, whichever computer is first. A damaged copy is thrown away and read from R2 again. You can delete the folder `copies` at any time.

**When R2 cannot be reached:**

- **Nothing waits.** The hook shows nothing and is as fast as before. It can take 2 seconds in two cases: before an agent stops, and once a minute when it has shown news that R2 does not know as read yet.
- **The agent learns that its message was not sent.** `msg new`, `say`, `ask` and `withdraw` give up after about 5 seconds, or 10 when R2 goes away in the middle. They end with exit code 1 and say `Not sent. The person does not see this.`
- **A question that was not sent does not hold up the agent.** It is told to go on with the option that it recommends. If that step needs a yes, the agent leaves it and does other work.
- **Nothing is sent later by itself.** The agent runs the same command again.
- **Sometimes nobody knows.** When the answer of R2 gets lost after the message left, the command says `Nobody knows if this was sent.` The agent then looks in the thread before it sends it again.
- **On the page** your answer is not taken, and your text stays there.

### Copy messages to another store

```sh
workstream-board msg copy sqlite:$HOME/.local/state/workstream-board/messages.db "s3://my-bucket/messages?region=auto&endpoint=https://..."
```

It changes nothing in the first store. Run it again to add what came later: nothing is there twice. When a decision has an answer in both stores, the second store keeps its own, and the command says how many it left out. To change over, copy, start the board with the new address, and copy once more for what agents wrote in between.

## What an answer proves

- **Only the page can answer.** No command does it, and the page always names you as the author.
- Other websites cannot answer, and neither can devices or people with another Tailscale login. Each answer says whether it came from this computer or over your tailnet.
- **It does not protect you from your own devices.** Any program on any device that is signed in with your Tailscale login can answer, not only a program on this computer. The board sees the login, and not which program or person uses it.
- **It does not protect you from somebody with the key of the store.** When the messages are in R2, S3 or Postgres, who has the key or password can write an answer there in your name, without the page. In remote mode the same key can also read, change and remove your plans. So give it only to computers that you trust as much as this one.
- **Agents see when an answer came through a bucket.** `msg` then says that the answer is no proof for a step that cannot be undone. The agent confirms such a step with you in its own session. For everything else it goes on as usual.
- **It does not protect you from your own computer.** The board has no login there, so every program and every user of this computer can open the page and answer. A program that runs as you can also write to the store. This guards against mistakes, and not against an attacker who is already on your computer.
- Anybody who can write to your Postgres or S3 store can write an answer in it.
- What an agent writes is stored with `[hidden]` in place of text that looks like a secret, and `msg` tells the agent where. What you write is never changed: the board refuses it, says which part looks like a secret, and the page keeps your text. This is pattern matching, so it can miss one.

Nothing is changed or deleted later: the store is a list that only grows. To remove all messages, stop the board and delete the store. For S3, also delete the folder `copies` on each computer.

[The data page](data.md#messages) has the details of the API.
