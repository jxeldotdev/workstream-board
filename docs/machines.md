# Several machines on one board

One board can show the plans and agents of all your computers, and you can open it on your phone. The computers find each other through [Tailscale](https://tailscale.com), a private network between your own devices.

This shows the work of every computer, and copies nothing. To have the same plans on each of them, [sync them with a bucket](sync.md). You can use both.

Start with the computer that shows everything, the main computer. Then do the others, then the phone.

## Main computer

1. Make sure that Tailscale uses the network that you want:

   ```sh
   tailscale status --json | jq -r '.CurrentTailnet.Name, .User[(.Self.UserID|tostring)].LoginName'
   ```

   The second line is your login. All your devices must use the same network and login.
2. Install the service, and let it look for your other computers:

   ```sh
   workstream-board install --discover on
   ```

   It builds the page and uses the login that Tailscale knows. When it finds no login, add `--owner your_login`.
3. Run the `tailscale serve` command that it prints. If HTTPS is off in your network, Tailscale prints a link that turns it on.

On Linux, run `loginctl enable-linger` once, so that the board also runs when you are logged out.

## Each other computer

1. Run `workstream-board install`.
2. Run the `tailscale serve` command that it prints. The main computer shows this one about a minute later.
3. Run `workstream-board status`. You should see `Running` and `Kept running by launchd` or `Kept running by systemd`.

The macOS service was tested only with a stand-in for `launchd`. The first time on a Mac, also check that it goes away: run `workstream-board uninstall`, then `status`. You should see `Not running`. Then install it again.

Good to know:

- Your options stay, so give only what changes. `--discover off` turns the search for machines off. An empty value, such as `--owner ""`, removes a saved option. A removed owner stays removed, also after the next `install`.
- After a `git pull`, run `workstream-board`. It builds a new page and starts the service again when something changed.
- After you move the checkout of this repository, install again.
- The search for machines tries only the normal HTTPS port. For a computer that uses another port, give its address: `--peer desktop=https://desktop.<tailnet>.ts.net:8443`.

## Phone

1. Turn on Tailscale.
2. Open `https://<name of the main computer>.<tailnet>.ts.net`.

## Cloud sessions

These are off. [cloud.md](cloud.md) has the steps.

## When a machine does not show

| Check | Meaning |
|---|---|
| `curl https://<name>.<tailnet>.ts.net/api/health` on the main computer | "This board has no owner yet" or "This board is private": set the same owner there. No answer: `tailscale serve` does not run there. |
| `workstream-board status` on that machine | Shows whether the board runs, and what keeps it running. |
| The machine list on the board | Says why a machine that it knows is quiet. |

## Who can open a board

- A loopback `Host` works as before, for programs on that computer and for an SSH tunnel.
- A `*.ts.net` name works only when `Tailscale-User-Login` equals the owner. `tailscale serve` sets that header itself and replaces a forged one.
- Every other name, every Tailscale Funnel request, and every tailnet request when no owner is set gets 403.
- The live connection has the same rules. A browser must also open it from the page of that same board.

Data from another machine is not trusted: only known fields are copied, with size limits, checked ids, `https` or `http` links, and images that are really images.

## How it works

- **Finding machines:** with `--discover`, the board reads `tailscale status --json` once a minute. It asks only devices that belong to the same person, and devices with the tag `tag:board-cloud`. It tries `https://<name>/api/health`, then `http://`. `--peer <name>=<url>` names a machine by hand.
- **Live data:** while a page is open, the board holds one live connection to each machine, a WebSocket at `/api/live?own=1`. It gets everything once and then only what changed, as [data.md](data.md#live-connection) describes. With no page open, it asks each machine once a minute.
- **Older boards:** a machine whose board has no `/api/live` is read through `/api/events?own=1`, which sends everything again on each change. This board still answers there too, so you can update the machines in any order.
- **On demand:** output, images, documents and task files come from the machine that has them, when you open them. Each request has a time limit.
- **No loops:** a board asks another with `?own=1`. The answer has only what that computer read from its own files.
- **Summaries:** each machine writes the summaries of its own agents. The board that joins them only shows them.

[data.md](data.md#several-machines) says how the data of several machines is joined.
