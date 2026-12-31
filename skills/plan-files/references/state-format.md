# The format of STATE.md

`STATE.md` is a normal Markdown file. Programs can read it too, for example a board that shows every plan. Keep the headings and the column names as they are here, so that a program finds each cell.

## Sections

| Section | What it holds |
|---|---|
| `# <title>` | The name of the job |
| `## Stages` | The columns `Stage`, `PR` and `State`. Write a stage as a number and a name, such as `1 Build the importer`. Write its `State` as `not started`, `building` or `done`. Write `blocked: <reason>` when no ticket in it can continue. |
| `## Tickets` | One row for each ticket. See the next table. |
| `## Human gates` | The columns `Gate`, `State` and `Link`. One row for each step that only the user can take. |
| `## Log` | A list, with the newest entry first |

Use one table in each section. Start each row with `|`, and write a `|` inside a cell as `\|`. You can add sections of your own after `## Log`.

## A plan that belongs to another plan

When this job is a part of a larger one that has its own folder, write one line under the title, above `## Stages`:

```text
Part of: faster-checkout
```

Write only the name of the other folder in `~/.agents/plans/`. A board can then show both plans as one job. Leave the file of the other plan as it is. Ticket numbers can be the same in both plans, and `Depends on` names only tickets of this plan.

## Columns of the tickets table

| Column | What to write |
|---|---|
| `NN` | A number that no other row has, such as `03` or `03a` |
| `Ticket` | The title, as a link to the ticket file |
| `Stage` | The number of a stage, such as `1` |
| `Depends on` | `none`, or numbers with commas between them, such as `01, 03`. Copy each number exactly as it stands in `NN`. Write nothing else here. |
| `Branch` | `none`, or the name of the branch and a link to the pull request |
| `State` | One of the states in the next table |
| `Proof` | The command that passed and its result, or a commit, or a file |
| `Notes` | Anything else that a reader needs |

## States of a ticket

Write the state exactly as it stands here. Put everything else in `Notes`, because other words in this cell can change what a program reads.

| State | Meaning |
|---|---|
| `not started` | Nobody works on it yet |
| `building` | Somebody works on it now |
| `blocked: <reason>` | It cannot continue. For the user, write `blocked: waiting on you to <verb> ...`. |
| `in review` | Its pull request is open |
| `merged to stage` | Its pull request merged to a branch that comes before main |
| `merged to main` | Its pull request merged into main |
| `done` | Its check passed, and it has no pull request |
| `dropped: <reason>` | It is not needed |

The tickets after a ticket can start when it is `merged to stage`, `merged to main` or `dropped`. They can also start when it is `done` with no pull request.

## Steps that only the user can take

Some steps belong to the user, such as a review, a release or a message to customers. Add a row to `## Human gates` for each one. Start its name with a verb, such as `Publish the package`.

| State | Meaning |
|---|---|
| `not reached` | The work before it is not finished |
| `waiting on you` | The user can do it now |
| `done` | The user did it |

Use a gate for a step that comes after a ticket. Use `blocked: waiting on you to ...` for an answer that a ticket needs before it can continue.
