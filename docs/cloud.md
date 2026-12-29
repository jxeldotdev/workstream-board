# Cloud sessions on the board

This is off, and nothing starts it. It has never run against the real Tailscale service, so set up the [other machines](machines.md) first.

With it, a Claude cloud session joins your Tailscale network for as long as it runs, and shows on your other boards.

## Turn it on

1. Open **Access controls** in the Tailscale admin console.
2. Add the tag and the rules below. Do not save yet.

   ```json
   {
     "tagOwners": { "tag:board-cloud": ["autogroup:admin"] },
     "grants": [
       { "src": ["autogroup:member"], "dst": ["autogroup:self"], "ip": ["*"] },
       { "src": ["<your login>"], "dst": ["tag:board-cloud"], "ip": ["tcp:80"] }
     ],
     "tests": [
       { "src": "<your login>", "accept": ["tag:board-cloud:80"] },
       { "src": "tag:board-cloud", "deny": ["<100.x address of your main computer>:22", "<100.x address of your main computer>:443"] }
     ]
   }
   ```

3. Remove the default rule that lets `*` reach `*`, then save. Rules only add access, so that one would undo the others.

   Your own devices stay connected to each other. They can open only port 80 of a cloud machine, and a cloud machine can reach nothing. Other tagged devices, shared devices, subnet routes and exit nodes need their own rules.
4. Open **Settings**, then **Keys**, and make an auth key. Make it reusable and ephemeral, with the tag `tag:board-cloud` and a short expiry. Do not paste it in a chat.
5. Open the settings of the cloud environment at claude.ai/code, and allow `*.tailscale.com`.
6. Add these variables there:

   | Variable | Value |
   |---|---|
   | `BOARD_TAILSCALE_KEY` | The key from step 4 |
   | `BOARD_OWNER` | Your Tailscale login |
   | `BOARD_REPO` | The folder of the checkout of this repository on the cloud machine, such as `/home/user/workstream-board` |

   Add this repository to the session, so that the checkout is there.
7. Add this hook to `.claude/settings.json` in the repository that the session works on. Each session then starts the script:

   ```json
   { "hooks": { "SessionStart": [{ "hooks": [{ "type": "command", "command": "[ -z \"$BOARD_REPO\" ] || bash \"$BOARD_REPO/scripts/cloud.sh\"" }] }] } }
   ```

   A setup script of the environment cannot do this, because a program that it starts does not stay.

## Check that it works

Start a cloud session, and open the board of your main computer. The session shows as `cloud-<end of the session id>` about a minute later.

When it does not, read `~/.local/state/workstream-board/cloud/log` in the session. The script does nothing without the key, or outside a cloud session.

## What a stolen key can do

Every command in a session can read the key. With the rules above, somebody who has it:

- cannot reach your devices.
- cannot change your plans, the state of your tasks, or what the board says about a pull request.
- can add a machine to the board that shows false agents, text, questions, pictures and links, and false plans of its own.

To stop it, revoke the key under **Settings**, **Keys**.

## How it works

The script downloads Tailscale, joins the network and serves the board on port 80. The machine leaves by itself after the session ends.

A cloud machine runs Tailscale without a network device. In that mode, Tailscale passes every port of the machine to the devices that the access rules allow. So the cloud board opens no port. It listens on a private file, and only port 80 of `tailscale serve` leads to it.

The board needs `registry.npmjs.org` for the package of its server and to build its page. The default network of a cloud environment allows it. Without it, the session does not show.
