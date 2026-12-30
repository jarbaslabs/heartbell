#!/bin/sh
# Wrap any cron job: reports start, then success or the exit status, to a Heartbell check.
# Usage: HEARTBELL_PING_URL=https://heartbell.dev/p/<uuid> ./cron.sh ./backup.sh
set -u
url="${HEARTBELL_PING_URL:?set HEARTBELL_PING_URL to the ping_url of the check}"
curl -fsS -m 10 --retry 3 "$url/start" >/dev/null || true
"$@"
status=$?
curl -fsS -m 10 --retry 5 "$url/$status" >/dev/null || true
exit $status
