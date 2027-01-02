# Where the board's data comes from

The board never changes your transcripts. It changes your plans only in [remote mode](sync.md), when it writes what your other computers sent to the bucket. `server/types.ts` is the contract with the web app.

Everything else that it saves is its own, in `~/.local/state/workstream-board/`: your options, its log and process id, the changes of tasks (90 days), the summaries (7 days), the short names of agents, the state of pull requests, what it found in large transcripts, the address of the messages (`messages-address`), up to where the hook of each session has read, with a lock while it runs and a note when the store did not answer (`looked/`), a copy of the messages when they are in S3 (`copies/`), what the sync knows about the bucket with the texts that it replaced in the last 30 days and the pictures of other computers (`sync/`, only in remote mode), and the messages (`messages.db`), which stay until you delete them. Each file but `messages.db` and those in `sync/` is replaced in one step, and a file that is damaged is ignored.

## Sources

| Source | What is read |
|---|---|
| Plans | Each folder in `~/.agents/plans/` that holds a `STATE.md` is one workstream. `server/state.ts` parses it. In a plan folder, the board goes three folders deep. It leaves out `node_modules`, `dist`, folders whose name starts with a dot, links, and folders that are a project of their own. |
| Claude Code | `projects/*/<session>.jsonl` and `<session>/subagents/**/agent-*.jsonl` in `~/.claude` and every `~/.claude-*`, changed in the last 3 days (`--days`). Status files `sessions/<pid>.json` in the same folders. |
| Logins | The email address of each Claude Code login, to show which account an agent uses. It is one address, `oauthAccount.emailAddress`, from each login file: `~/.claude.json` for `~/.claude`, and `.claude.json` inside any other login folder. |
| tmux | The list of panes, if you use tmux: `tmux list-panes -a`, with the pane options `@claude_status`, `@claude_session_id` and `@claude_task`. This repository does not set them. Without them, the board uses the transcripts and status files alone. To set them, call `tmux set-option -p` from a hook of Claude Code, with a status of `working`, `waiting`, `ready` or `idle`. |
| GitHub | `gh api graphql` for the pull requests on the board, only while a page is open or was used in the last 10 seconds. One call asks for up to 20 of them, and the calls go one after the other. An open one is checked about once a minute, a closed one once a day, and a merged one never again. One that `gh` cannot see: every 30 minutes. |
| Images | Image files in a plan folder, and image blocks in tool results. Up to 40 per agent and the newest 60 per plan. The same folders are left out as for plans. |

## When it reads

File events say what to read again: one folder of a plan, one transcript, or the status files. A change shows within about 2 seconds while a page is open. With no page open, the board reads only the plans, to know when a task changed, and notes which transcripts to read later.

| How often | What |
|---|---|
| Every 5 seconds | The time and size of each `STATE.md`. With a page open also tmux, and whether the processes of the sessions still run |
| Every 30 seconds, with a page open | The snapshot is made again, because pauses, the status "stale" and how fresh a plan is come from the clock alone |
| Every 5 minutes | All files, for a change that no event reported, and for transcripts that are older than 3 days now. Transcripts only with a page open. Every 30 seconds when the system refuses a file watcher |

The board watches at most 3,000 folders of plans and 3,000 of transcripts. What did not change keeps the same objects from one snapshot to the next.

A transcript is read in two parts: the first 256 KB, and the last 8 MB (512 KB when it has not changed for an hour). After that only new bytes are read. A record that the board cannot use is skipped and counted. A second later the board reads the part between them once, in the background, for two things: the times of the records, for the timeline, and the prompts that name a plan or ticket. Until then the agent has no task, unless its branch or a prompt in the last part names one. The output view can open all of it. What it finds there is kept in `transcripts-<plans folder>.json` with the place and size of the file: times, and the names of plans and tickets, never other text. So the next start reads only what is new. A transcript with a name that would show as `[hidden]` is not kept.

A transcript with no readable line still shows its agent, with "Transcript cannot be read". The note of the Claude Code source counts these.

A workstream that needs nothing from you and did not change for 3 days is hidden. The Hidden bar at the bottom of the list shows it again.

A source that is missing shows as not ok, with the reason, and the rest of the board works.

A plan that the code cannot handle keeps its place without tasks, and its `problems` say why. When a whole refresh fails, the board keeps the last data and sends `stale` with the time of that data. The next `snapshot` or `diff` ends it.

## Plans that belong together

A line `Part of: <folder>` above the first section of `STATE.md` names the plan that this one belongs to. The server sends it as `partOf`, and the page joins the plans in `web/src/data/linked-plans.ts`.

- The plan at the top gives the name, the goal and the address. The lists show it once, with the tasks, agents, questions and pull requests of all its plans. A pull request that two plans know counts once, and so does the request to review or merge it. A part of a part belongs to the same workstream.
- `/w/<folder>` shows all plans together, `/w/<folder>?alone=1` only the plan at the top, and `/w/<part>` only that part. Each of them has links to the others.
- The id of a task keeps the folder of its own plan, such as `quick-refunds/01`, so two plans can have the same numbers. "Depends on" still names tasks of the same plan only.
- The graph never mixes two plans: each has its own pages, or stands under its own title. The timeline has rows for each plan.
- A name that is not on the board, a plan that names itself and plans that name each other in a circle join nothing. The plan stands alone, and says why where it lists the rows that could not be read.
- When a plan comes from another machine, the name means the folder on that machine.

## Task state

The `plan-files` skill holds the rules, in [`state-format.md`](../skills/plan-files/references/state-format.md). `blockedBy` lists the full dependencies that are not met. A dropped or cancelled task does not count for the phase. For a task at "blocked", the numbers in the text "blocked by 02" come first.

`state` is what the plan says. It never says that somebody is at work: `building` only means that the task was started.

| Words in `State` | `state` |
|---|---|
| The states of `state-format.md`, and `in progress`, `planned`, `to do`, `ready`, `waiting on ...` | As the `state.py` of the plan-state skill reads them |
| `deferred`, `postponed`, `folded into ...`, `closed` at the end or before a comma, colon or bracket, `superseded`, `replaced by ...`, `abandoned`, `not needed`, `out of scope` | `done`, and left out of the phase, as `dropped` is. The page shows the word of the plan. A task that depends on one of these still waits, because the plan-state skill does not know these words |
| `PR open`, `PR ready` | `review` |
| `partial`, `half merged`, `part done` | `building`: started, and not running unless an agent is at work |
| Anything else | `building`, and the page shows the words with "Not known" |

## Who is at work

"Running" means that somebody is at work on it now. `work` of a task says so, and `server/work.ts` is the only place with the rule. The page uses `work` for the word, the mark, the filters and the order. It is worked out again when an agent starts or stops, so the plan does not have to change. The first row that fits decides.

| `is` | `by` | When |
|---|---|---|
| running | agent | An agent of the task has the status "working". That includes one that waits for its own subagents. The plan can say "not started", "in review" or "done" |
| null | | The plan says that the task is finished |
| waiting | agent | An agent of the task waits on the person |
| null | | The plan says "not started", "blocked" or "in review", and nobody is at work |
| unknown | words | The words of the plan do not tell |
| unknown | away | An agent of the task is on a machine that is quiet |
| unknown | others | An agent without a task is at work on the plan, or on a plan that this one is part of, and the board does not know on which task. Or `STATE.md` changed in the last 20 minutes: somebody that the board cannot see, such as Codex, can be at work |
| unknown | away | An agent without a task, on the plan or on one that this plan is part of, is on a machine that is quiet. Or the plan is from such a machine, and no agent of the task is known |
| stopped | agent, plan | Everything else. `since` is when its last agent was at work, or else when `STATE.md` last changed |

- `machine` is the name of the quiet machine when `by` is "away".
- A finished task keeps its state and its mark while an agent is still at work on it. The page adds "agent at work" to the word, the card shows what the agent does, and the filter "Running" has the task too.
- Plans that name each other in a circle do not count for each other.
- A change of `STATE.md` does not count when only agents that have stopped since were at work at that time. They made it themselves.
- A task with "partial" or "half merged" skips the rows that come from the plan alone.
- A workstream runs when one of its agents works or one of its tasks runs. Else it is "Not known" when somebody can be at work on a task: the rows "others" and "away". Else it is "Stopped" when a task is stopped. Then its sentence starts with "Nobody is at work now."
- "Needs you" has one closed fold with all stopped tasks, the newest first. They do not count as something that needs you. The timeline has a filter for them.
- The board that joins several machines works it out again from all agents. An older board does not send `work`, and its `building` is read again from `stateText`.

## Times on the timeline

- **Spans.** An agent has a "working" span from its first record to the last one before a pause of more than 5 minutes. A command that runs longer than that shows as a pause. "Waiting" runs from a question to its answer, whatever the time between. `to` is null while the span runs.
- **Not recorded.** The time of a permission prompt is known only while it is open. A question in the part of a large transcript that is not read shows as a pause.
- **Task changes.** `STATE.md` holds no times, so `changes` has only the changes that the server saw while it ran. It sees them also when nobody has the page open. A change that it finds after a restart or a sleep has no known time and is left out. They are kept for 90 days in `~/.local/state/workstream-board/changes-<id>.json`, one file for each plans folder.

## What needs the person

`needsYou` has one entry for each real thing. An agent that asks comes first, then gates, tasks and pull requests.

| Source | When |
|---|---|
| Gate | It is live, not finished, and does not wait on somebody else. "Changes requested" and "replanning" wait on an agent. While work is left, an approval in the gate "Plan approval" counts only for the version that it names. |
| Task | Its `State` or `Notes` says it waits on you ("waiting on you to choose a name"), or it is blocked with a question or parked. |
| Pull request | Open, checks not failing or running, and with no review yet ("Review") or approved ("Merge"). Left out when its gate or task is in the list, and when the plan already says that it is merged. |
| Agent | Its status is waiting. When it asks about a gate, task or pull request in the list, that entry gets its `agentId`. |

`since` is known for agents and pull requests only, because `STATE.md` holds no times.

## Which workstream and task an agent belongs to

The first rule that fits decides. `linkedBy` says which one it was.

1. **Branch.** The agent's branch is in a `Branch` cell, or ends in the whole file name of a ticket, with or without `-r<N>`. When several names fit, the longest wins.
2. **Prompt.** Its newest prompt that names a plan or ticket on the board, as `plans/<folder>` or `tickets/<name>`. Messages from its lead count too. A path that only looks like one, such as `src/plans/list.ts`, does not.
3. **Parent** (subagents only). It takes the parent's workstream and task.
4. **Files.** Its tool calls name a plan folder or ticket file. The plan it names most often wins.
5. **Folder.** One open plan, and only one, names the agent's folder or its `owner/repo`.
6. **None.** It goes in an "unplanned" workstream for its repository.

A task is set only when the evidence names exactly one. An agent that writes `STATE.md`, or that hands tickets to other agents, runs the whole plan, so rule 4 gives it no task.

An agent can get another ticket later. Each step, picture, pull request and stretch of work belongs to the ticket that it had at that time, and what it did before its first ticket belongs to none. `turns` lists these times. The newest ticket is the `taskId` of the agent. A subagent has the ticket that its parent had when it started.

## Agent status

The first rule that fits decides.

| Status | Session | Subagent |
|---|---|---|
| waiting | An open `AskUserQuestion` or `ExitPlanMode`, a last message that ends in a question while its process runs, or tmux status "waiting" (a permission prompt) | An open `AskUserQuestion` |
| done | never | It handed back, ended its turn, or its parent heard that it completed |
| idle | tmux says "ready" or "idle", or its turn ended, and none of its subagents works | never |
| working | A tool call is open, its process runs, and its status file says "busy", however long it wrote nothing | A tool call is open, the process of its session runs, and that session does not wait for a permission |
| stale | It looks at work, but it and its subagents wrote nothing for 20 minutes | the same |
| working | Anything else | the same |

A command can be silent for hours, so an open tool call counts for as long as the process runs. The process must have started before the last record: after a crash and a resume, an old call stays open for ever. For this rule only, a "busy" that is older than the transcript counts. When a session waits for a permission, the board cannot tell which of its agents asked, so a silent subagent is stale then.

A closing line such as "Anything else?" is no question. A status file or a tmux status shows that a process runs.

When the process of a status file has ended, its session is idle, or stale when its turn did not end and it wrote nothing for 20 minutes. Its subagents that did not finish are stale. This goes before the table. A process number that another program got after a restart does not count: the start time must fit too.

A subagent that an error from Claude stopped, that its parent stopped with `TaskStop`, whose call in the parent failed or was interrupted, or that its parent heard had failed or was killed, is stale, unless it had handed back.

With no tmux pane, the status file is used when it is newer than the transcript. A permission prompt outside tmux is known only from that file. An agent that ended its turn while its subagents work is "working", and `now` reads "Waiting for 2 agents".

## Names

A subagent has the name its lead gave it. A session has the first of these: its own title, the tmux task (unless that is only the start of a prompt), "Lead" when it runs a whole plan, or the first sentence of its prompt.

`short` is its role in one or two words, such as "Designer" or "Server fixer". It comes from the verb and the subject of the name: "Fix the server review findings" gives "Server fixer". A session that leads other agents is "Lead". No two agents of a workstream have the same one: the later agent gets its next best name, or a number. A name is saved in `names.json` in the state folder and stays when the work changes or other agents leave. The small model can replace it once, with its first summary of that agent.

## Stories

Each agent has a `story`: its goal, what it does now, and what blocks it. Each has steps: what it did, found, finished and asked, with its screenshots, pull requests and task changes. All of it is plain sentences. A sentence that needs a command, a path or a name from code to make sense is left out. So is one that says nothing alone ("Landed.") and one that only tells what comes next. `needsYou` is true when only you can move the agent on: a question, a permission, an approval or a review.

| Field | From |
|---|---|
| Goal | The title of its task, with the first acceptance requirement in the ticket when that tells an outcome. A session on a plan with no task: the outcome of the plan. Else the sentence of its prompt that says what to deliver. Empty when it only repeats the name of the agent |
| Now | Its newest message, when that is less than 4 minutes older than its last work. Else what the last 5 minutes of tool calls amount to, such as "Running the tests". When it only read or tried things, or wrote in a scratch folder, its last message counts for 15 minutes |
| Blocked | The question that is open now, or the permission, an error from Claude, what its plan or task waits on you for while it stands still, or tasks that are not merged yet. A lead that waits for its own agents is not blocked. A question shows without the text before it. When it has fewer than six words or points back ("Merge it now?"), the sentence before it stays too, cut when both are over 200 characters |
| Steps | Its messages, without those that repeat one of its last 12, its report, the changes of its task, its pull requests and screenshots |
| Caption of a screenshot | The message of the agent next to it, when that tells something about the work. Else the task of the agent, or its name, with the size and colour from the file name ("phone width, dark"). A picture in the plan's folder: the words in its file name when each is a common word or a word of the plan, else its task or the plan |

A workstream has `now`: one sentence on what happens in the whole of it. The small model writes it. Without that, it is the newest useful sentence of an agent, those at work first. It is null when no agent has said anything.

`from` says who wrote it: `agent` for its own words, `board` for what the board worked out, `summary` for the small model.

### Summaries

Summaries are off until you run `workstream-board --summaries on`. Many agents write almost nothing while they work. When summaries are on, a small model, Haiku, reads what an agent did and writes its goal, now, blocked, role and up to three steps. It also writes the `now` of a workstream, from the goal, the tasks that run, stopped or are blocked, and the sentences of the agents. The server runs the local `claude` for this, with the login of that agent, so it counts as Claude usage of that login. Outside a cloud session, API keys, tokens and other addresses for Claude in the environment of the server are not passed on.

- It runs only while somebody has the board open, for agents that did something new in the last 30 minutes: at most once in 2 minutes for one agent, and two at a time.
- For a workstream the same limits hold. It is asked only when a task or a sentence changed, and only when two or more agents have something to tell. With one agent, the sentence of that agent is enough.
- `claude` reports what each update costs at list price, and `/api/health` adds it up for the day under `summaries.dollars`. In use in December 2026, the average was about 0.001 US dollars for one update. The board starts `claude` with a limit of 0.05 dollars for each update. After 1,500 updates in a day (UTC, `--summary-limit`) it stops until the next day.
- `workstream-board --summaries off` turns them off again. The choice stays.
- For an agent, the model gets these parts, with the known forms of secrets hidden:
  - What is new in the transcript since the last summary: at most the newest 100 entries, and up to 9,000 characters. An instruction is cut to 1,500 characters and a message to 900. A tool call gives its title, whether it worked, and the last 260 characters of its output.
  - Up to 2,500 characters of the first instruction to the agent, however old it is. This goes only with the first summary of the agent, when the new part does not hold that instruction. It goes again when the saved summary is gone.
  - What the board already knows: the name, status, role and goal of the agent, the last summary of what it does, up to six of its latest steps, and the short names of up to 40 other agents in the workstream. The goal can come from the plan or the ticket, and a step can name a task or a pull request.
- For a workstream, the model gets the goal (for a plan, its title and summary), the titles and states of up to 12 tasks that were started, and the short name, status and sentences of up to 12 agents: what each does now and what blocks it. Secrets are hidden here too.
- When a tool call worked and seems only to read a file or a log, its output is left out and its title stays. The model is told to give no number that the record does not state, so old text is not told as news.
- The model gets all of this as data. It has no tools, no settings and no memory, and runs in an empty folder. A text in a transcript can still make it write a wrong sentence, but it can do nothing else.
- When `claude` is missing, is not logged in or fails, the board uses its own words and tries again later: after 1 minute, then 2, then 4, up to an hour. `/api/health` says why in one line.
- The summaries are kept for 7 days in `~/.local/state/workstream-board/summaries.json`. Several boards on one computer can share this file.

## Live connection

A page opens one WebSocket, `/api/live`, and only listens. A hidden tab closes it. Each message is JSON: `{ event, n, data }`.

| `event` | `data` |
|---|---|
| `snapshot` | The whole snapshot. It comes first, and again when a reader was too slow |
| `diff` | What changed since the message before it. `n` is one higher each time. When a number is missing, the page connects again |
| `activity`, `story` | New or changed items, newest first |
| `stale` | The board cannot read its files. `since` is the time of the data that the page has |
| `messages` | An empty list. The messages changed, or their store went away or came back, so read `/api/messages` again. Only pages get it |
| `alive` | Nothing. It comes every 15 seconds, so 35 seconds of silence mean that the connection is dead |

A diff has one of four forms, one inside the other:

| Form | Meaning |
|---|---|
| `{ set }` | A new value |
| `{ fields, gone }` | An object: a diff for each field that changed, and the names of those that are gone |
| `{ items, gone, put, order }` | A list whose items have an `id` or `key`: a diff for each item that changed, the ids that are gone, the new items with their places, and the new order of a part when items moved |
| `{ from, cut, put }` | Any other list: at `from`, take `cut` items out and put these in |

- The server compares each change once and sends the same text to every page. Messages over 4 KB are compressed.
- At most 1 MB waits for a slow reader, on top of one snapshot. After that it gets nothing until its queue is empty, and then the newest snapshot. A reader that does not answer for about a minute is disconnected.
- Of `log`, only the first five lines are sent, because the page shows no more. `/api/snapshot` has all of them.

## Live feed

A feed item has the id of its output entry in `entryId`. A tool call is sent when it starts, with `ok` null, and again when its result arrives. The board keeps at least the newest 300 entries of each agent, so "Show earlier" ends there, and the output view goes on. `failed` counts failed tool calls in the part of the transcript that was read, and `unread` gives the times around the part that was not.

## Output

`GET /api/agents/<id>/output` gives one page of prompts, messages and tool calls, newest first. The server reads that page from the transcript when somebody opens it, backwards from the given place, and keeps none of it.

- A page has 50 entries, or fewer after 32 MB of transcript. `next` is the address of the older page.
- Output and messages stop at 16,000 characters and tool input at 8,000. `cut` is then true. `GET /api/agents/<id>/output/<entry id>` gives one entry with up to 400,000 characters.
- `gap` is true when a record on the page is damaged, is longer than 8 MB, or has its result more than 8 MB further on.
- Thinking, system reminders, task notices and other text that Claude Code writes itself are left out.

| Error | `code` | When |
|---|---|---|
| 400 | deleted | The address is not valid, or that place in the transcript is gone |
| 403 | unreadable | The request comes from another computer |
| 404, 410 | deleted | The agent or its transcript is gone |
| 422 | unreadable | No line of the transcript can be read, or the entry is longer than 8 MB |
| 500 | unreadable | The transcript cannot be opened |
| 502 | unreadable | Another machine sent an answer that is not valid |
| 503 | away, ended | Another machine does not answer, or its cloud session is over |

## Messages

`/api/messages` is the only address that takes something. `server/messages/types.ts` has the events, and `state.ts` works out threads and open decisions from them.

| Call | Answer |
|---|---|
| `GET /api/messages` | 200 `{ events, cursor, token }`, with every event |
| `GET /api/messages?since=<cursor>` | Only what came after. 410 when the store does not know the cursor: read again without `since` |
| `POST /api/messages` | 201 `{ event }`, as it was stored |

A POST has one of these bodies. Any other field, such as an author, is refused.

| `type` | Fields |
|---|---|
| `message` | `id`, `thread`, `text`. The page makes the id, a ULID, and sends the same one when it tries again |
| `answer` | `thread`, `decision`, `key` (null for a written answer), `text` |
| `read` | `thread`, `upTo`: the last item that was seen |

- **Who can write.** The rules for reading hold here too. A POST must also have an `Origin` that is the address of the board, the content type `application/json`, and the `token` of a GET in `X-Board-Token`. The token is new each time the board starts.
- **What is stored.** The author is always the owner. `via` says "tailnet" when Tailscale brought the answer. The words of the person are never changed to hide a secret: a text with a part that looks like one is refused with 400, and `error` names the part. Control characters are left out. HTML stays as text, so a reader must not run it.
- **Limits.** 20,000 characters of text, and 128 KB for the body.
- **Errors.** 400 wrong body or a text that looks like a secret, 403 not allowed, 404 no such thread, decision or item, 408 the body came too slowly, 409 already answered or withdrawn, 413 too long, 415 wrong content type, 503 the store does not answer. The log then says why, and the board tries again at the next call. After a 503 the event can still be stored. Send a message again with the same `id`, and it is kept once.
- **News.** While a page is open, the board looks once a second for what other programs wrote, and every 5 seconds in a store that is not on this computer.
- **Where they are.** `--messages <address>`, then `BOARD_MESSAGES`, then the address of the last start, then `messages.db` in the state folder. The board and `msg` use the same rule, so they use the same store. The last start is in `messages-address` in the state folder: `start` and `install` write it, and an empty address removes it. A demo has its own store and looks at none of these.

  | Address | Store |
  |---|---|
  | `sqlite:<file>` | One SQLite file, the default. Several processes can use it at once |
  | `files:<folder>` | One JSON file for each event, numbered in order. It needs a disk with hard links |
  | `postgres://<user>@<host>/<database>` | One table, `workstream_board_events`. Read from the primary, not from a replica |
  | `s3://<bucket>/<prefix>?region=<region>&endpoint=<url>` | Numbered objects of up to 200 events. `endpoint` is for services other than Amazon |

  A file or folder needs its full path or `~/`, because `msg` runs in other folders. A password or key in the address is refused. [messages.md](messages.md#where-the-messages-are) says where to keep it and what S3 needs.
- **What an answer proves.** Other websites and other people's devices cannot answer. A program on this computer can, because it can read the token as the page does. So can any program on any device that is signed in with the Tailscale login of the owner.

## Several machines

| Data | Rule |
|---|---|
| Agent, image and step ids | Ids of another machine start with its name, such as `mac~<id>`. |
| The same plan folder with the same title | One workstream. The copy whose `STATE.md` changed last gives the whole plan. A time in the future counts as the oldest. A cloud machine never replaces the plan of a computer. |
| The same folder with another title | Two workstreams. The second is `<folder>@<machine>`. |
| An agent that names a plan of another machine | It is matched again after the join, by its branch, its prompt and its files. The clue "the only open plan that names this repository" works inside one machine only. |
| A pull request that several machines know | What this computer got from GitHub counts first, then the newest from another computer. A cloud machine, or a time in the future, only names a pull request: this computer looks up its state with `gh`, and shows it as unknown until then. The address always comes from the repository and the number. |
| The same session on two machines | It shows once: on a computer before a cloud machine, then on the connected one, then on the one heard from last. A quiet machine that came back under another name leaves the list. |
| Sessions without a plan | Grouped by repository, across machines. |

A machine is quiet when its live connection says nothing for 40 seconds, or when it stops answering. Its last data stays with the time it was last heard. Its working agents show as stale. A question that waits for you stays. A machine that was found by itself leaves the board after 3 quiet days. The last data is in memory, so a restart of the board forgets quiet machines.

## Privacy

- The server listens on 127.0.0.1, answers GET only, except for [messages](#messages), and refuses any other `Host` name. A page of another website cannot call `/api/` or open the live connection: its `Origin` must be the address of the board. [machines.md](machines.md#who-can-open-a-board) says who can open it through Tailscale.
- Tool output leaves the server only through the output address above, masked and cut, and only to this computer. A tunnel counts as this computer. The snapshot, the activity lists and the live feed never hold it. An activity shows the tool name with its description or file name; a command with no description shows only the program name.
- With summaries on, masked parts of transcripts go to Claude with the login that the agent itself uses. With summaries off, which is the default, none do.
- Of a login file, only the email address is used.
- Text that looks like a token, key, password or Authorization header shows as `[hidden]`. A plain hexadecimal key of 32 or 40 characters is hidden only after a word such as "key" or "token", because it looks like a commit hash. This is pattern matching, so a secret in an unusual form can pass.
- Images are not masked. A screenshot that shows a secret shows it on the board, and in remote mode it goes to the bucket too.
- In remote mode, plans, messages and the pictures of plans go to your bucket. [sync.md](sync.md#what-syncs-and-what-is-held) says what is held back.
