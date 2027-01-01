---
name: plan-files
description: >-
  Orchestrate work from Markdown files in ~/.agents/plans/<name>/: set a goal,
  split it into tickets, delegate each ticket to a subagent, check the results,
  and keep the state true. Use when a job has several parts or will outlast one
  session, when the user asks to plan, track or delegate work, and when the
  user asks to continue or report on work that has a folder there. Skip it for
  a question or a single small edit.
---

# Run work from plan files

You are the orchestrator. You set the goal, split the work, give each part to a subagent, check what comes back, and report to the user.

Your session must stay clear enough to lead the whole job. Give long reading, building and testing to subagents. What they learn goes into files, because a file survives your session and a chat message does not.

## The folder

Each job has one folder, `~/.agents/plans/<name>/`. The name is two to four words, such as `faster-checkout`.

| File | What it is for | Who writes it |
|---|---|---|
| `goal.md` | What is true at the end, and the check that proves it | You |
| `STATE.md` | One row for each ticket, with its state now, and a log | Only you |
| `tickets/01-<name>.md` | One piece of work for one subagent | You |
| `plan.md` | The approach, and each decision with its reason | You |
| `research/<topic>.md` | What was found, with the source of each fact | Subagents |
| `screenshots/01-<name>/` | Pictures that show the result of ticket 01 | Subagents |

Every job needs `goal.md`, `STATE.md` and `tickets/`. Add the others when you have something to put in them.

## The process

If the user asks only for a plan, stop after step 3 and show it. If the user asks only for a report, read `goal.md` and `STATE.md`, say what is done, what is blocked and what comes next, and stop there.

### 1. Set the goal

Look in `~/.agents/plans/` first. If a folder covers this work, go to "Resume in a new session". If the work is a new part of a job that another session runs, make a folder of its own and write `Part of: <the other folder>` under the title of its `STATE.md`. If no folder covers it, copy `assets/template/` from the folder of this skill to `~/.agents/plans/<name>/`.

Fill in `goal.md`. Commit, push or publish only if the user asked for it, and write in `goal.md` how you will hand over the changes. If you cannot tell what the user wants at the end, ask in one message, and give the answer that you recommend.

This step is done when `goal.md` says what is true at the end and names a check that somebody else can run.

### 2. Find out what you need to know

If the answer is in a few short files, read them yourself. For anything longer, send a subagent. It writes what it found to `research/<topic>.md` and returns a few lines to you. Write the approach that you choose, and why, in `plan.md`.

This step is done when you know enough to write a check for each ticket.

### 3. Split the work into tickets

Write one ticket file for each piece that one subagent can finish and prove. Copy the sample ticket for each one, and give the file a number and a name. Add its row to `STATE.md`. One stage is enough for most jobs. If two tickets change the same file, make one depend on the other.

This step is done when the tickets together reach the goal, each row has a ticket file, and no `<...>` from the template is left.

### 4. Delegate the tickets

A ticket is ready when its state is `not started` and every ticket in its `Depends on` cell is `done`, merged or dropped. Start all ready tickets at the same time. Delegate a ticket even when it looks quick, because the work fills your session and you cannot check your own work with fresh eyes. Only a correction of one or two lines is yours to make. For each ticket, set its row to `building`, then start a subagent with a prompt like this:

```text
Your ticket: ~/.agents/plans/<name>/tickets/01-<name>.md
Read it and ../goal.md first. Work in <folder or branch>.
Run the check in the ticket and fix what fails. After three failed tries, or when you cannot continue, stop and report what you tried.
Write long findings to ~/.agents/plans/<name>/research/, and leave STATE.md to me.
Report in at most ten lines: what you changed, the result of the check, and any doubt.
```

This step is done when every ready ticket has a subagent.

### 5. Check what comes back

Run the check of the ticket yourself. A report that says "done" is not proof. If the check passes, write the result in `Proof`. Set the row to `done` if the ticket has no pull request. If it has one, set the row to `in review`, or to the merged state that fits. If the check fails, write the failure in `Notes`, keep the row at `building`, and send the failure back to the subagent. After three failures, change the ticket or ask the user.

Then choose what comes next:

- If a ticket is ready, go back to step 4.
- If a subagent still works, wait for its result.
- If every ticket is `done`, merged or dropped, go to step 6.
- If every ticket that is left waits on something, have a new subagent check the finished part. Then tell the user what is done, what each ticket waits on and who can act, and stop.

### 6. Finish

Give the check in `goal.md` to a new subagent that built nothing. If it finds a fault that keeps the goal from being true, add a ticket for it and go back to step 4. Write any other fault in the log. If the check passes, write the result in the log. Then tell the user what is true now, what proves it, which faults are left, and what they must do.

## Keep `STATE.md` true

Change the row at the moment the work changes, before you do anything else. The user and the next session trust this file.

| When | Set `State` to | Also |
|---|---|---|
| You are about to start a subagent on it | `building` | Write its branch in `Branch`, if it has one |
| It needs an answer or an action from the user | `blocked: waiting on you to <verb> ...` | Ask the user now, and continue with other tickets |
| Something else stops it | `blocked: <reason>` | |
| Its check passed, and it has no pull request | `done` | Write the command and its result in `Proof` |
| Its check passed, and its pull request is open | `in review` | Put the link in `Branch` |
| Its pull request merged into a branch that comes before main | `merged to stage` | |
| Its pull request merged into main | `merged to main` | |
| It is not needed | `dropped: <reason>` | |

The user reads this file, so "you" in a cell means the user.

A ticket that waits for another ticket stays at `not started`. Its `Depends on` cell says the rest.

Then add one sentence with the date and time at the top of `## Log`. Change the row in `## Stages` too: `building` when its first ticket starts, `blocked: <reason>` when none of its tickets can continue, and `done` when all of them are finished.

Read [references/state-format.md](references/state-format.md) when you need another column, another state, or a step that only the user can take, such as a review or a release.

## Resume in a new session

1. Read `goal.md` and `STATE.md`. Open other files only when you need them. If the goal or the tickets are not complete, go to the first step of the process that is not done.
2. Look at each ticket at `building`. If a subagent still works on it, leave it alone. If not, run its check. If the check passes, set the row as in step 5. If it fails, keep the work that fits the ticket, write in `Notes` what is left, and set the row to `not started`.
3. Look at each open pull request and each blocked ticket, and correct the rows to match what is true now. If the user answered a question, write the answer in the ticket, and in `goal.md` if it changes the goal. When nothing blocks a ticket any more, set its row to `not started`.
4. Add a line to the log that says you resumed. If the user asked only for a plan, show it and stop. If not, continue at step 4 of the process.

## If you have no subagents

Do the tickets yourself, one at a time, in the same process. Write what you learned to the files before you start the next ticket. Read each ticket again before you check it, and run the check from the start. Run the check in `goal.md` yourself too, and tell the user that nobody else checked the work.
