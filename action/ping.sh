#!/usr/bin/env bash
# Heartbell ping for the GitHub Action (action.yml). Reads its inputs from the environment.
# The ping URL is a secret: it is masked and never printed.
set -euo pipefail

url="${HEARTBELL_PING_URL:-}"
mode="${HEARTBELL_MODE:-success}"
code="${HEARTBELL_EXIT_CODE:-}"
message="${HEARTBELL_MESSAGE:-}"
strict="${HEARTBELL_FAIL_ON_ERROR:-false}"

if [ -n "${GITHUB_ACTIONS:-}" ] && [ -n "$url" ]; then
  echo "::add-mask::$url"
fi

if [ -z "$url" ]; then
  # Common on pull requests from forks, where secrets are not available.
  echo "::warning title=Heartbell::ping_url is empty, skipping the ping."
  exit 0
fi

case "$url" in
  https://*|http://*) ;;
  *) echo "::error title=Heartbell::ping_url must be an http(s) URL (the check's ping_url)."; exit 1 ;;
esac
url="${url%/}"

case "$mode" in
  success) suffix="" ;;
  start|fail|log) suffix="/$mode" ;;
  exit-code)
    if ! [[ "$code" =~ ^[0-9]{1,3}$ ]] || [ "$code" -gt 255 ]; then
      echo "::error title=Heartbell::mode exit-code needs exit_code between 0 and 255."
      exit 1
    fi
    suffix="/$((10#$code))"
    ;;
  *) echo "::error title=Heartbell::mode must be start, success, fail, log or exit-code."; exit 1 ;;
esac

# Up to 1 KB is kept; send the message on stdin so it never appears in a process list.
message="${message:0:1024}"
status=0
printf '%s' "$message" | curl -fsS -m 10 --retry 5 --retry-connrefused -o /dev/null \
  -X POST -H 'content-type: text/plain' --data-binary @- "$url$suffix" 2>/dev/null || status=$?

if [ "$status" -eq 0 ]; then
  label="$mode"
  [ "$mode" = "exit-code" ] && label="exit code ${suffix#/}"
  echo "Heartbell: ping sent ($label)."
  exit 0
fi

note="The ping could not be delivered (curl exit $status)."
if [ "$strict" = "true" ]; then
  echo "::error title=Heartbell::$note"
  exit 1
fi
echo "::warning title=Heartbell::$note"
