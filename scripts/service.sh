# Sourced by bin/workstream-board: keeps the board running with launchd on macOS, or a systemd user service on Linux.
# bash 3.2 and the BSD tools of macOS run this too.
label=workstream-board
unit=workstream-board.service
plist="$HOME/Library/LaunchAgents/$label.plist"
unit_file="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$unit"
domain="gui/$(id -u 2>/dev/null || true)"

is_mac() { [ "$(uname -s)" = Darwin ]; }

# True when a service is set up, by install.
has_service() {
  if is_mac; then [ -f "$plist" ]; else
    [ -f "$unit_file" ]
  fi
}

service_name() { if is_mac; then echo launchd; else echo systemd; fi; }

# The process id of the running service, or nothing.
service_pid() {
  local id
  if is_mac; then
    id="$(launchctl print "$domain/$label" 2>/dev/null | sed -n 's/^[[:space:]]*pid = \([0-9][0-9]*\)$/\1/p' | sed -n 1p)"
  else
    id="$(systemctl --user show -p MainPID "$unit" 2>/dev/null | sed -n 's/^MainPID=//p')"
  fi
  [ "$id" = 0 ] || echo "$id"
}

service_start() {
  local i=0
  end_plain
  if is_mac; then
    # launchd still ends the old copy for a moment after bootout, and refuses a new one until then.
    until launchctl bootstrap "$domain" "$plist" 2>/dev/null || launchctl print "$domain/$label" >/dev/null 2>&1; do
      i=$((i + 1))
      [ "$i" -lt 40 ] || break
      sleep 0.25
    done
    launchctl kickstart -k "$domain/$label" >/dev/null || fail "launchd could not start the board. Its log is $log"
  else
    systemctl --user restart "$unit" || fail "systemd could not start the board. Run: journalctl --user -u $unit"
  fi
}

service_stop() {
  if is_mac; then launchctl bootout "$domain/$label" 2>/dev/null || true; else systemctl --user stop "$unit"; fi
}

# Fills pid and address from the service. The port is in the command of the process.
service_load() {
  pid="$(service_pid)"
  address=""
  ours || return 1
  address="http://127.0.0.1:$(ps -ww -p "$pid" -o command= 2>/dev/null | sed -n 's/.* --port \([0-9][0-9]*\).*/\1/p')"
}

service_wait() {
  local i=0
  while [ "$i" -lt 100 ]; do
    i=$((i + 1))
    if service_load && healthy; then return 0; fi
    sleep 0.1
  done
  if is_mac; then
    echo "The board does not answer. Its log, $log, ends with:" >&2
    tail -n 5 "$log" >&2 || true
  else
    echo "The board does not answer. Run: journalctl --user -u $unit" >&2
  fi
  exit 1
}

# The plain start command uses the service when there is one.
service_open() {
  if { [ -n "$given" ] && { service_load && healthy || true; } && ! same_options; } || [ "$(messages_address)" != "$(saved_messages)" ]; then
    echo "The options changed, so the service starts again with the new ones."
    service_install
    return 0
  fi
  if ! service_load || ! healthy || [ "$version" != "$(node "$main" --version)" ]; then
    service_start
    service_wait
  fi
  [ "$version" = "$(node "$main" --version)" ] ||
    echo "The service runs another copy of the board. To change it to this copy, run: workstream-board install" >&2
  show
}

xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
# systemd reads %, $, quotes and backslashes in a unit file.
quoted() { printf '"%s"' "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/%/%%/g' -e 's/\$/$$/g')"; }

# On a Mac, the program can be only inside the app.
tailscale_program() {
  local program
  for program in tailscale /Applications/Tailscale.app/Contents/MacOS/Tailscale; do
    if command -v "$program" >/dev/null 2>&1; then echo "$program"; return 0; fi
  done
  echo tailscale
}

# A login that Tailscale knows for this computer, or nothing.
tailnet_login() {
  local status
  status="$("$(tailscale_program)" status --json 2>/dev/null)" || return 0
  printf '%s' "$status" | node -e '
    let text = "";
    process.stdin.on("data", (d) => (text += d)).on("end", () => {
      try { const s = JSON.parse(text); if (!s.Self.Tags) console.log(s.User[s.Self.UserID].LoginName); } catch {}
    });'
}

# launchd and systemd give a program a short PATH, so the service keeps the one of today.
# Version managers give each terminal a folder for node that goes away with it, so their real folder goes first.
service_path() {
  case "$(command -v node)" in
    *fnm_multishells* | *shims*) echo "$(dirname "$(node -p process.execPath)"):$PATH" ;;
    *) echo "$PATH" ;;
  esac
}

# Where the messages are: BOARD_MESSAGES of this call, or the saved address. An empty one goes back to the default.
saved_messages() { cat "$state/messages-address" 2>/dev/null || true; }
messages_address() { if [ -n "${BOARD_MESSAGES+x}" ]; then echo "$BOARD_MESSAGES"; else saved_messages; fi; }

# Writes the settings of the service, with the options of this call and the saved ones.
service_install() {
  local path claude key arg messages wrong
  check_node
  build_page
  path="$(service_path)"
  if [ -z "$owner" ]; then
    owner="$(tailnet_login)"
    [ -z "$owner" ] || echo "Owner: $owner, from Tailscale on this computer."
  fi
  server_options
  messages="$(messages_address)"
  if [ -n "$messages" ]; then
    set_up+=(--messages "$messages")
    wrong="$(node "$main" --check "${set_up[@]}" 2>&1)" || fail "${wrong%%$'\n'*}. Nothing was changed."
  fi
  echo "$summaries" >"$choice"
  if is_mac; then
    mkdir -p "$(dirname "$plist")"
    {
      echo '<?xml version="1.0" encoding="UTF-8"?>'
      echo '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
      echo '<plist version="1.0"><dict>'
      echo "  <key>Label</key><string>$label</string>"
      echo '  <key>ProgramArguments</key><array>'
      for arg in "$command" run "${set_up[@]}" --strict-port; do echo "    <string>$(xml "$arg")</string>"; done
      echo '  </array>'
      echo "  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$(xml "$path")</string></dict>"
      echo "  <key>WorkingDirectory</key><string>$(xml "$HOME")</string>"
      echo '  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>5</integer><key>Umask</key><integer>63</integer>'
      for key in StandardOutPath StandardErrorPath; do echo "  <key>$key</key><string>$(xml "$log")</string>"; done
      echo '</dict></plist>'
    } >"$plist"
    service_stop
  else
    command -v systemctl >/dev/null 2>&1 || fail "This Linux has no systemd, so the board cannot be kept running. Use workstream-board without install."
    mkdir -p "$(dirname "$unit_file")"
    {
      printf '[Unit]\nDescription=Workstream board\n\n[Service]\nExecStart='
      for arg in "$command" run "${set_up[@]}" --strict-port; do printf '%s ' "$(quoted "$arg")"; done
      printf '\nEnvironment=%s\n' "$(printf '"PATH=%s"' "$(printf '%s' "$path" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/%/%%/g')")"
      printf 'Restart=always\nRestartSec=5\nUMask=0077\n\n[Install]\nWantedBy=default.target\n'
    } >"$unit_file"
    systemctl --user daemon-reload || fail "systemd for this user does not answer. Log in again, then repeat this command."
    systemctl --user enable "$unit" >/dev/null 2>&1 || fail "systemd could not enable $unit"
  fi
  service_start
  service_wait
  wanted >"$options"
  if [ -n "$messages" ]; then echo "$messages" >"$state/messages-address"; else rm -f "$state/messages-address"; fi
  echo "The board now runs by itself, with $(service_name). It starts again after a restart of this computer."
  echo "Workstream board: $address"
  if is_mac; then echo "Its settings: $plist"; else
    echo "Its settings: $unit_file"
    [ -e "/var/lib/systemd/linger/$(id -un)" ] || echo "To keep it running when you are logged out: loginctl enable-linger"
  fi
  claude="$(PATH="$path" command -v claude 2>/dev/null || true)"
  if [ "$summaries" = off ]; then
    echo "Written summaries are off. The README says what they send. To turn them on: workstream-board --summaries on"
  elif [ -n "$claude" ] && PATH="$path" "$claude" --version >/dev/null 2>&1; then
    echo "Summaries use $claude"
  else
    echo "Claude Code does not run from here, so the board has no written summaries. Install it, then run this again." >&2
  fi
  if [ -z "$owner" ]; then
    echo "No owner is set, so only this computer can open the board. Add: --owner <your Tailscale login>"
  else
    echo "To open it from your other devices, run this once:"
    echo "  $(tailscale_program) serve --bg --https=443 http://127.0.0.1:${address##*:}"
  fi
}

service_leftovers() {
  [ -d "$state" ] || return 0
  echo "Still in $state: its log, your options, the saved summaries, and your messages and decisions. To remove them, run:"
  printf '  rm -r %q\n' "$state"
}

service_uninstall() {
  if ! has_service; then
    echo "The board is not installed as a service."
    service_leftovers
    return 0
  fi
  service_stop || true
  if is_mac; then rm -f "$plist"; else
    systemctl --user disable "$unit" >/dev/null 2>&1 || true
    rm -f "$unit_file"
    systemctl --user daemon-reload || true
  fi
  echo "The board no longer starts by itself, and it is stopped."
  echo "If you shared it with Tailscale, run: $(tailscale_program) serve --https=443 off"
  service_leftovers
}
