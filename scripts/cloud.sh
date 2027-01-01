#!/usr/bin/env bash
# Shows this Claude cloud session on the workstream board, for as long as the session runs.
# Usage: cloud.sh. It does nothing outside a cloud session, or when a variable below is not set.
# Needs in the cloud environment: BOARD_TAILSCALE_KEY (a tagged, ephemeral key), BOARD_OWNER (your Tailscale login).
set -euo pipefail

[ "${CLAUDE_CODE_REMOTE:-}" = true ] || exit 0
[ -n "${BOARD_TAILSCALE_KEY:-}" ] || exit 0
[ "$(uname -s)" = Linux ] || exit 0

app="$(CDPATH= cd -- "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
state="${XDG_STATE_HOME:-$HOME/.local/state}/workstream-board/cloud"
version=1.106.8
board="$state/board.sock"
umask 077
mkdir -p "$state"

say() { echo "$(date -u +%H:%M:%S) $*"; }

# The first call returns at once, so a session never waits for this.
if [ "${1:-}" != run ]; then
  if [ -z "${BOARD_OWNER:-}" ]; then
    echo "Workstream board: BOARD_OWNER is not set, so this session is not shared." >&2
    exit 0
  fi
  setsid nohup bash "${BASH_SOURCE[0]}" run >>"$state/log" 2>&1 </dev/null &
  exit 0
fi

exec 9>"$state/lock"
flock -n 9 || { say "Another copy already does this."; exit 0; }

session="${CLAUDE_CODE_REMOTE_SESSION_ID:-}"
case "$session" in *[!A-Za-z0-9_]*) session="" ;; esac
session="${session#cse_}"
session="${session#session_}"
name="cloud-$(printf '%s' "${session:-$(hostname)}" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9' | tail -c 8)"
page=()
[ -z "$session" ] || page=(--session-url "https://claude.ai/code/session_$session")

# The server needs its packages. This takes a few seconds, and only the first time.
env -u BOARD_TAILSCALE_KEY bash "$app/bin/workstream-board" packages </dev/null 9>&- || { say "The packages of the board are missing. The environment must allow registry.npmjs.org"; exit 1; }

# A file instead of a port: userspace Tailscale passes every port of this machine on, past the owner check.
if ! curl -s --unix-socket "$board" --max-time 2 http://localhost/api/health | grep -q '"app":"workstream-board"'; then
  env -u BOARD_TAILSCALE_KEY setsid nohup node "$app/server/main.ts" --socket "$board" --owner "$BOARD_OWNER" --name "$name" ${page[@]+"${page[@]}"} >>"$state/server.log" 2>&1 </dev/null 9>&- &
  say "Started the board as $name"
fi
# Your other boards need no page from here, so the session is on them while its own page is still being built.
env -u BOARD_TAILSCALE_KEY bash "$app/bin/workstream-board" build </dev/null 9>&- &

tools="$state/tailscale-$version"
if command -v tailscaled >/dev/null 2>&1 && command -v tailscale >/dev/null 2>&1; then
  tools="$(dirname "$(command -v tailscaled)")"
elif [ ! -x "$tools/tailscaled" ]; then
  case "$(uname -m)" in x86_64) arch=amd64 ;; aarch64 | arm64) arch=arm64 ;; *) say "No Tailscale for $(uname -m)"; exit 1 ;; esac
  file="tailscale_${version}_$arch.tgz"
  new="$(mktemp -d "$state/new.XXXXXX")"
  trap 'rm -rf "$new"' EXIT
  say "Downloading $file"
  curl -fsSL --max-time 120 -o "$new/$file" "https://pkgs.tailscale.com/stable/$file" || { say "The download failed. The environment must allow pkgs.tailscale.com"; exit 1; }
  sum="$(curl -fsSL --max-time 30 "https://pkgs.tailscale.com/stable/$file.sha256")"
  [ "$(sha256sum "$new/$file" | cut -d ' ' -f 1)" = "$(printf '%s' "$sum" | tr -d '[:space:]')" ] || { say "The download is damaged"; exit 1; }
  tar -xzf "$new/$file" -C "$new" --strip-components 1 --no-same-owner
  mkdir -p "$tools"
  mv "$new/tailscale" "$new/tailscaled" "$tools/"
fi

socket="$state/tailscaled.sock"
ts() { "$tools/tailscale" --socket="$socket" "$@"; }

# Userspace mode needs no network device. No proxy is opened, so nothing in this session can reach the tailnet.
if ! ts status --json >/dev/null 2>&1; then
  env -u BOARD_TAILSCALE_KEY TS_NO_LOGS_NO_SUPPORT=true setsid nohup "$tools/tailscaled" --no-logs-no-support --tun=userspace-networking \
    --state="$state/tailscaled.state" --statedir="$state" --socket="$socket" >>"$state/tailscaled.log" 2>&1 </dev/null 9>&- &
  for _ in 1 2 3 4 5 6 7 8 9 10; do ts status --json >/dev/null 2>&1 && break; sleep 1; done
fi

# The key goes through a private file, because every program can read the arguments of another.
key="$(mktemp "$state/key.XXXXXX")"
printf '%s' "$BOARD_TAILSCALE_KEY" >"$key"
if ! ts up --auth-key="file:$key" --hostname="$name" --accept-dns=false --accept-routes=false --timeout=60s; then
  rm -f "$key"
  say "Tailscale did not connect. The environment must allow *.tailscale.com, and the key must be valid."
  exit 1
fi
rm -f "$key"
if [ "$(ts status --json | node -e 'let t="";process.stdin.on("data",(d)=>(t+=d)).on("end",()=>console.log((JSON.parse(t).Self.Tags||[]).includes("tag:board-cloud")))')" != true ]; then
  ts logout || true
  say "The key has no tag:board-cloud, so this machine left the tailnet again. Make a key with that tag."
  exit 1
fi
ts serve --bg --http=80 "unix:$board"
say "Shared as $name"
