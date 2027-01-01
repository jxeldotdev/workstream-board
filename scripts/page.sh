# Sourced by bin/workstream-board: gets the packages of the server, and builds the web page into dist/ when its sources changed.
web="$app/web"
dist="$app/dist"
build_log="$state/build.log"

# One line that changes when a file that goes into the page changes, or gets another name.
page_sources() {
  # The page also holds files of the server, which read the messages.
  (cd "$web" && { find . \( -name node_modules -o -name test \) -prune -o -type f ! -name '.*' -print | LC_ALL=C sort; printf "%s\n" ../server/diff.ts ../server/messages/final.ts ../server/messages/id.ts ../server/messages/types.ts ../server/messages/state.ts; } | xargs cksum | cksum)
}

page_is_built() { [ -f "$dist/index.html" ] && [ "$(cat "$dist/.sources" 2>/dev/null)" = "$1" ]; }

# npm itself can wait for minutes, or fail without a reason, when there is no network.
registry_answers() {
  local address code=0
  address="$(npm config get registry 2>/dev/null)"
  curl -s -o /dev/null --max-time 15 "$address" || code=$?
  # The codes of curl for: no name found, no connection, no answer in time, a proxy that refuses.
  case "$code" in 5 | 6 | 7 | 28 | 56) ;; *) return 0 ;; esac
  echo "The package registry of npm, $address, cannot be reached. Check the network, then run this again." >&2
  return 1
}

# Shows the log from its first error on.
build_failed() {
  local why
  why="$(sed -n '/[Ee]rror/,$p' "$build_log" | sed 8q)"
  printf '%s\n' "$1" "${why:-$(tail -n 6 "$build_log")}" "The whole log: $build_log" >&2
}

# True when the packages in a folder fit its lock file. npm writes this file at the end of a good install.
packages_fit() { [ "$1/node_modules/.package-lock.json" -nt "$1/package-lock.json" ]; }

# Gets the packages of one folder. The second word says whose they are.
get_packages() {
  command -v npm >/dev/null 2>&1 || { echo "npm is not on PATH. The board needs it to get its packages and build its page. It comes with Node, for example: brew install node" >&2; return 1; }
  registry_answers || return 1
  if ! (cd "$1" && npm ci --include=dev --ignore-scripts --no-audit --no-fund --prefer-offline) >>"$build_log" 2>&1 || [ ! -f "$1/node_modules/.package-lock.json" ]; then
    build_failed "npm could not install the packages of the $2."
    return 1
  fi
}

# The server does not start without its packages.
server_packages() {
  packages_fit "$app" && return 0
  mkdir -p "$state"
  take_lock "$dist.lock"
  if ! packages_fit "$app"; then
    : >"$build_log"
    echo "Getting the packages of the server." >&2
    if ! get_packages "$app" server; then
      [ -f "$app/node_modules/ws/package.json" ] || fail "The board cannot start without its packages."
      echo "The board goes on with the packages that it had before." >&2
    fi
  fi
  drop_lock "$dist.lock"
}

# Builds beside dist/ and swaps at the end, so a build that fails leaves the old page as it was.
make_page() {
  local begin=$SECONDS
  command -v npm >/dev/null 2>&1 || { echo "npm is not on PATH. The board needs it to build its page. It comes with Node, for example: brew install node" >&2; return 1; }
  : >"$build_log"
  echo "Building the page of the board. The first time can take a minute." >&2
  if ! packages_fit "$web"; then
    echo "  1 of 2: getting the packages" >&2
    get_packages "$web" page || return 1
  fi
  echo "  2 of 2: building" >&2
  if ! (cd "$web" && npm run build -- --outDir "$dist.new" --emptyOutDir) >>"$build_log" 2>&1 || [ ! -f "$dist.new/index.html" ]; then
    rm -f "$web/node_modules/.package-lock.json" # the next try installs the packages again
    build_failed "The page does not build."
    return 1
  fi
  echo "$1" >"$dist.new/.sources" && rm -rf "$dist.old" || return 1
  [ ! -e "$dist" ] || mv "$dist" "$dist.old" || return 1
  mv "$dist.new" "$dist" && rm -rf "$dist.old" || return 1
  echo "Built the page in $((SECONDS - begin)) seconds." >&2
}

# Makes the board ready to start: the packages of the server, then the page.
build_page() {
  local sources
  server_packages
  sources="$(page_sources)"
  page_is_built "$sources" && return 0
  mkdir -p "$state"
  take_lock "$dist.lock"
  if ! page_is_built "$sources" && ! make_page "$sources"; then
    [ "$action" != build ] && [ -f "$dist/index.html" ] || fail "The page is not built."
    echo "The board goes on with the page that it had before." >&2
  fi
  drop_lock "$dist.lock"
}
