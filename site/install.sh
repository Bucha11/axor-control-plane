#!/bin/sh
# Axor: set up this computer for a Control Plane, once.
#
#   curl -LsSf https://useaxor.net/install.sh | sh -s -- <plane-url> <key>
#
# Installs uv if it is missing, then axor-wrap, then runs
# `axor-wrap connect <plane-url> --key <key>`: the agents' hooks and the
# background service. The key comes from the plane's Connect page; an open
# plane needs none. macOS and Linux, and Ubuntu on WSL for agents run there
# (Windows itself: install.ps1, in PowerShell).
set -eu

fail() {
  echo "axor: $*" >&2
  exit 1
}

[ $# -ge 1 ] && [ $# -le 2 ] || fail "usage: curl -LsSf https://useaxor.net/install.sh | sh -s -- <plane-url> <key>"
url=$1

case "$(uname -s)" in
  Darwin | Linux) ;;
  MINGW* | MSYS* | CYGWIN* | Windows_NT) fail "Windows: run the PowerShell line in PowerShell — & ([scriptblock]::Create((irm https://useaxor.net/install.ps1))) <plane-url> <key>" ;;
  *) fail "$(uname -s) is not supported: macOS or Linux (Windows: https://useaxor.net/install.ps1 in PowerShell)" ;;
esac

command -v curl >/dev/null 2>&1 || fail "curl is needed: install it, then run this again"

if ! command -v uv >/dev/null 2>&1; then
  echo "axor: installing uv (https://astral.sh/uv)"
  curl -LsSf https://astral.sh/uv/install.sh | sh
  PATH="$HOME/.local/bin:$PATH"
  command -v uv >/dev/null 2>&1 || fail "uv was installed but is not on PATH: open a new terminal and run this again"
fi

echo "axor: installing axor-wrap"
uv tool install --upgrade 'axor-wrap[plane]'
PATH="$(uv tool dir --bin):$PATH"
export PATH

# The pipe this script came through is not where a person answers: connect
# offers to pair a phone (a QR, then "the same code? [y/N]") only when it has a
# terminal. Given one when there is one; none (CI) — nothing waits.
connect() {
  if [ -t 1 ] && (: </dev/tty) 2>/dev/null; then
    exec axor-wrap connect "$@" </dev/tty
  fi
  exec axor-wrap connect "$@"
}

if [ $# -eq 2 ]; then
  connect "$url" --key "$2"
fi
connect "$url"
