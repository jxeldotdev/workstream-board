# Sync your plans with Cloudflare R2

In remote mode, the board copies your plans to a bucket that you own in Cloudflare R2, and brings in what your other computers and agents wrote there. Agents keep writing plain files in `~/.agents/plans`. Messages, answers and pictures go through the same bucket.

It is off until you turn it on. Without it the board is in local mode, and sends nothing to a bucket.

- [Turn it on](#turn-it-on)
- [Add a second computer](#add-a-second-computer)
- [Add an agent in the cloud, without a board](#add-an-agent-in-the-cloud-without-a-board)
- [What syncs, and what is held](#what-syncs-and-what-is-held)
- [When two people change one file](#when-two-people-change-one-file)
- [Get a text back](#get-a-text-back)
- [Turn it off](#turn-it-off)
- [What it costs](#what-it-costs)
- [What the key allows](#what-the-key-allows)
- [What was not tested](#what-was-not-tested)

## Turn it on

You need a Cloudflare account and a board that runs on your computer. The commands below need `workstream-board` [on your `PATH`](../README.md#use-it-for-your-own-work). Without that, write `bin/workstream-board` in the folder that you cloned.

### 1. Make a bucket

1. Open [R2 object storage](https://dash.cloudflare.com/?to=/:account/r2/overview) in the Cloudflare dashboard. The first time, Cloudflare asks you to add R2 to your account. It has a free part, which is [enough for most people](#what-it-costs).
2. Select **Create bucket**, and give it a name, such as `my-bucket`.
3. Keep **Standard** as the storage class, because the free part does not count for the other one. Then select **Create bucket**.

Leave the bucket private, and give it no rule that deletes old objects.

### 2. Make a key for only this bucket

1. On the same page, under **Account Details**, select **Manage** next to **API Tokens**.
2. Select **Create User API token**. It stops when your user leaves the account. **Create Account API token** works too, and does not depend on a user.
3. Under **Permissions**, choose **Object Read & Write**. The two Admin permissions allow more than the board needs.
4. Choose **Apply to specific buckets only**, and select your bucket.
5. Create the token. Keep the page open, because Cloudflare shows the **Secret Access Key** only once.

Make one token for each computer. Then you can revoke the one of a lost computer alone. [Cloudflare's page about tokens](https://developers.cloudflare.com/r2/api/tokens/) has the details.

### 3. Put the key in a file

This makes a file that only you can read, and opens it:

```sh
mkdir -p ~/.config/workstream-board && (umask 077; printf '%s=\n' AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY >~/.config/workstream-board/r2.env) && ${EDITOR:-nano} ~/.config/workstream-board/r2.env
```

Put the **Access Key ID** after the first `=` and the **Secret Access Key** after the second one. The names start with `AWS` because R2 speaks the language of Amazon S3. Nothing goes to Amazon.

### 4. See what would go

Put the address of your bucket in a variable. In place of `<account id>`, write your account ID. [Cloudflare says where to find it](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/).

```sh
BUCKET="s3://my-bucket/board?endpoint=https://<account id>.r2.cloudflarestorage.com"
workstream-board sync --bucket "$BUCKET" --dry-run
```

`board` is a folder in the bucket, and you can choose another name. For a bucket in the jurisdiction of the European Union, the address ends with `.eu.r2.cloudflarestorage.com`.

The dry run sends and changes nothing. It prints something like this:

```
What a sync does now with the bucket s3://my-bucket/board on <account id>.r2.cloudflarestorage.com:
  3 documents of 1 plan to send, 1 KB
  20 pictures of 1 plan to send, about 282 KB after compression (747 KB on disk)
    Nobody can check the text in a picture for secrets. To leave pictures out: --pictures off
  1 held, so both sides stay as they are:
    late-trains/research/login.md, line 3: a key of GitHub
```

### 5. Begin

```sh
workstream-board --mode remote --bucket "$BUCKET"
```

It shows the same list again and asks. None of your plans, messages or pictures leaves your computer before you write `yes`. Where nobody can answer, such as in a script, add `--yes`.

The board keeps the mode and the address for the next start. To see how it goes:

```sh
workstream-board sync status
```

The sync sends the time of each file too, so another computer shows when a plan really changed. A file that is replaced there gets the time of that moment.

Messages that you had before stay where they were. The start prints the command that copies them to the bucket.

## Add a second computer

1. [Install the board](../README.md#try-the-demo) there.
2. Start with an empty plans folder. If `~/.agents/plans` has plans already, move them away first:

   ```sh
   mv ~/.agents/plans ~/.agents/plans-before
   ```

3. Do [steps 2 to 5](#2-make-a-key-for-only-this-bucket) there, with the same bucket address.
4. If you moved plans away, copy back the ones that the bucket does not have.

The plans arrive within a few seconds. In a test with two boards on one computer, each of 42 changes arrived within 4 seconds. Each board looks in the bucket every 5 seconds, and the real R2 is further away, so expect up to about 10 seconds. A picture can take about a minute.

If both computers already have a plan with the same folder name and another text, [both texts stay](#when-two-people-change-one-file). Each such document can leave a copy for you to check, so an empty folder saves work. The dry run says how many there are.

## Add an agent in the cloud, without a board

A machine that has no board can sync with one command. It needs Node 22.18 or newer with npm, a clone of this repository, and network access to `registry.npmjs.org` and to the address of your bucket.

1. Give the machine its own token, as two secret environment variables: `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. First read [what the key allows](#what-the-key-allows).
2. Set `BUCKET` to the address of the bucket, as in [step 4](#4-see-what-would-go).
3. Before the agent works, bring the plans:

   ```sh
   workstream-board sync --bucket "$BUCKET" --once --yes
   ```

4. Let it write its messages and questions to the bucket too:

   ```sh
   export BOARD_MESSAGES="${BUCKET/\?//messages?}"
   ```

5. After the agent worked, run the command of step 3 again. It sends what the agent wrote, and ends.
6. Look at its exit code. **Do not throw the machine away until it is 0.**

   | Exit code | Meaning |
   |---|---|
   | 0 | All documents and pictures of the plans are in the bucket |
   | 1 | The sync failed or did not finish. Run it again |
   | 2 | The command was refused, and says what to write |
   | 3 | Something stayed behind, such as a file with a password or a copy in `conflicts`. The output lists it. Solve it, then run the command again |

   When another process of the machine already syncs, the command waits until that one looked at everything. After 2 minutes without an end, it gives 1.

The exit code is about documents and pictures only. [All other files](#what-syncs-and-what-is-held) in a plan go away with the machine, and so do messages when step 4 was left out.

To sync all the time while the agent works, leave out `--once`. Ctrl C ends it.

## What syncs, and what is held

| What | Does it sync? |
|---|---|
| `*.md` in the folder of a plan, in its `tickets/` and in its `research/` | Yes, in both directions |
| The pictures of a plan that the board shows, at most the newest 60 | Yes, as a smaller copy. The original does not change. Another computer gets a picture when somebody opens it there, and keeps it outside the plan |
| Messages, questions and answers | Yes, unless you chose another place with `--messages` |
| Pictures that are only in the transcript of an agent, and the transcripts | No |
| `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md` and `GEMINI.md` | No, because agents take them as orders. On macOS this holds for `agents.md` too, because that system finds it under both names |
| All other files | No |

**Held** means that the file stays as it is on both sides. The board shows each held file with the reason, under **Needs you**. So does `workstream-board sync status`. Two kinds need nothing from you, and stay as they are: a file with instructions for agents, and a plan folder that was always a link. These are held until you solve them:

- **A file that looks like it has a key or a password.** Take the secret out, and the file goes by itself. If it is a false alarm, this shows how to let this one version go:

  ```sh
  workstream-board sync release late-trains/research/login.md
  ```

  The check knows many forms of keys, and it can miss one. So do not write secrets in a plan.
- **Many deletions at once.** When a whole plan vanishes, or more than 20 documents in a day, the other side keeps them until you agree. This shows the list, and how to agree:

  ```sh
  workstream-board sync confirm-deletions
  ```

  To keep the files of a plan instead, use this. What is gone here comes back, and what another computer deleted stays and goes to the bucket again:

  ```sh
  workstream-board sync keep-deletions late-trains
  ```

- **A file that cannot sync,** because it has more than 5 MB, is not UTF-8 text, is a link, or has a name that is not safe on every computer. Two files whose names differ only in capitals, such as `plan.md` and `Plan.md`, are not safe, because a Mac can keep only one of them. The sync keeps the first one and holds the other, until you give one of them another name.

You can change only the capitals in the name of a file, also on a Mac. The other computers then change the name too. If somebody changed the file under its old name at the same time, both texts stay, and each computer holds the one that it does not have.

Nobody can check the text in a picture. To leave all pictures out:

```sh
workstream-board --pictures off
```

Pictures that are in the bucket already stay there.

## When two people change one file

- **They changed lines in different places.** Both changes stay. In `STATE.md` this also works for two cells of one row, and for new lines of the log.
- **They changed the same line, or two lines next to each other.** The text that reached the bucket first stays in the file. The other text goes to a copy in the folder `conflicts` of the plan, on the computer that came second. The board says so under **Needs you**. Move what you need from the copy into the file, then delete the copy.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/sync-dark.png">
  <img src="images/sync-light.png" width="100%" alt="The page Sync: one document that changed on two computers with the place of its copy, and two documents that are held because they look like they have a secret">
</picture>

## Get a text back

Each computer keeps every text that the sync replaced or removed there, for 30 days. List the ones of a plan, or of one file:

```sh
workstream-board sync trash late-trains
workstream-board sync trash late-trains/plan.md
```

Each line starts with a number. This puts number 13 in its place again, on all computers:

```sh
workstream-board sync put-back 13
```

What was there before goes to the trash, so you can go back again.

## Turn it off

For a while, also after a restart:

```sh
workstream-board sync pause
workstream-board sync resume
```

For good:

```sh
workstream-board --mode local
```

This deletes nothing, here or in the bucket. The board then shows the messages on this computer again, and the start prints the command that copies those of the bucket. `workstream-board --mode remote` goes on with the saved address, and asks you again first.

Do this also before you go back to an older version of the board, because a version from before the sync does not know remote mode.

To remove everything from Cloudflare, turn it off on each computer. Then empty the bucket, and delete it and the tokens in the dashboard.

## What it costs

For most people, nothing. Cloudflare counts reads, writes and the space that you use. [Each month this much is free](https://developers.cloudflare.com/r2/pricing/), and this is what three computers use that run all day, every day:

| | Free in a month | Three computers in a month |
|---|---|---|
| Reads | 10 million | About 3.4 million with a page of the board open all the time on each, and 1.8 million with none open. Busy agents add up to 0.8 million, to look for your answers |
| Writes and lists | 1 million | About 13,000 when nothing changes, and 4 more for each change of a document |
| Space | 10 GB | The size of your plans, and of the smaller copies of their pictures |

So the writes stay free up to about 8,000 changes of documents in a day. With more than 1,000 documents it is about 5,500, because one list then takes two requests. The requests of an idle board were counted for 13 minutes with the local R2, of which one minute with an open page, and multiplied. Cloudflare's own bill was not seen.

After the free part, a million writes cost 4.50 US dollars, a million reads 0.36 dollars, and one GB for a month about 0.02 dollars. Cloudflare rounds each of them up. These are the prices of January 2027.

## What the key allows

Who has the key can:

- read every plan, picture and message in the bucket
- change and remove plans on each of your computers
- write messages and answers in your name, which your agents act on

So the key is as strong as your computer. Give it only to computers, and to agents in the cloud, that you trust as much as this one. An agent with the key can read and change all plans, and not only its own. There is no key for one plan.

- Never put the key in a chat, a plan, a repository or an option of a command. The board refuses an address with a key in it.
- When you lose a computer, or a key got out, revoke its token in the Cloudflare dashboard, where you made it. Then look through your plans and answers for changes that are not yours.
- Agents are told that an answer from the bucket is no proof for a step that cannot be undone. They [ask you again](messages.md#what-an-answer-proves) in their own session.

## What was not tested

- **The real R2.** All tests use the local version of R2 that Cloudflare gives to developers. So the steps in the dashboard come from Cloudflare's pages, and the times and costs of the real service are not measured.
- **Daily use on a Mac.** All tests pass on the Macs of GitHub, but the sync was developed and tried by hand only on Linux.
- **Other S3 services,** such as Amazon. The server must obey the conditions `If-Match` and `If-None-Match`. The sync tests this at the start, and writes nothing if it does not.
