# Monitor runitor jobs with Heartbell

> Also on the web: [heartbell.dev/guides/monitor-runitor-jobs](https://heartbell.dev/guides/monitor-runitor-jobs?ref=github)

[runitor](https://github.com/bdd/runitor) runs a command, captures its output and reports the result to a Healthchecks-style ping API: a start ping, then success or the exit code, with the last lines of output in the body. It sends them to `-api-url` (or `HC_API_URL`) followed by the check's UUID. Heartbell's ping URLs follow the same scheme, so runitor needs no change: set the API URL to `https://heartbell.dev/p` and pass the UUID from your check.

## The short version

1. One `curl -X PUT` with the job's schedule creates the check and an account. No signup, no browser.
2. Run the job as `HC_API_URL=https://heartbell.dev/p runitor -uuid <uuid> -- your-command`, from cron or a systemd unit.
3. A non-zero exit, a hung job or a run that never happens becomes a `check.down` event with the job's last output. Open `alert_url` or `telegram_url` once to get it on a phone.

## 1. Install runitor

With Go installed (runitor also publishes [release binaries](https://github.com/bdd/runitor/releases); this guide was tested with the go install build):

```sh
go install bdd.fi/x/runitor/cmd/runitor@latest
runitor -version
runitor v1.4.1
```

## 2. Create the check

Use the job's cron expression and the time zone cron runs it in:

```sh
curl -s -X PUT 'https://heartbell.dev/v1/checks/db-dump?ref=github' \
  -H 'content-type: application/json' \
  -d '{"cron":"0 4 * * *","tz":"UTC","ping":false}'
```

*response (trimmed)*

```json
{
  "name": "db-dump",
  "state": "new",
  "cron": "0 4 * * *",
  "tz": "UTC",
  "grace": "PT2H24M",
  "next_due_at": "2026-12-31T04:00:00.000Z",
  "down_after": "2026-12-31T06:24:00.000Z",
  "alerts_to": ["inbox"],
  "ping_url": "https://heartbell.dev/p/<uuid>",
  "alert_url": "https://heartbell.dev/alerts#<secret>",
  "telegram_url": "https://t.me/HeartbellAlertsBot?start=<secret>",
  "account": {
    "anonymous": true,
    "token": "hb_... (shown once)",
    ...
  }
}
```

The UUID is the last part of `ping_url`. Keep `account.token` (shown once) as `HEARTBELL_TOKEN`: it reads and changes checks. runitor only needs the UUID. A cron check is watched from the moment it is created (`"ping": false`), so a first night that never runs is caught too. The default grace is 10% of the time between runs: 2 h 24 min for a daily job.

## 3. Wrap the job

```sh
export HC_API_URL=https://heartbell.dev/p
runitor -uuid <uuid> -ping-body-limit 1024 -- /usr/local/bin/db-dump.sh
```

runitor sends `/start`, runs the command, then sends the bare URL on exit 0 or `/<exit code>` otherwise, each with a run id (`?rid=`) that Heartbell ignores. It passes the command's output through and exits with the command's exit code, so the job's logs and cron mail stay as they were.

`-ping-body-limit 1024` is worth adding: runitor keeps the *last* N bytes of output (10000 by default) and Heartbell stores the first 1 KB of a ping body. With the limit at 1024, what arrives is the end of the output, where the error usually is.

**In a crontab:**

*crontab*

```
HC_API_URL=https://heartbell.dev/p
0 4 * * * runitor -uuid <uuid> -ping-body-limit 1024 -- /usr/local/bin/db-dump.sh
```

**In a systemd service** (run by a timer), with the UUID read from a file through runitor's `file:` prefix:

*db-dump.service*

```ini
[Service]
Type=oneshot
Environment=HC_API_URL=https://heartbell.dev/p
Environment=CHECK_UUID=file:/etc/heartbell/db-dump.uuid
ExecStart=/usr/local/bin/runitor -ping-body-limit 1024 -- /usr/local/bin/db-dump.sh
```

## 4. Check that it works

Run the job once by hand, then read the check:

```sh
curl -s https://heartbell.dev/v1/checks/db-dump \
  -H "Authorization: Bearer $HEARTBELL_TOKEN"
```

*response (trimmed)*

```json
{
  "name": "db-dump",
  "state": "up",
  "last_status": "ok",
  "last_message": "backup ok: 42 files\n",
  "last_duration_ms": 2395,
  "pings": 2,
  "started_at": null,
  "next_due_at": "2026-12-31T04:00:00.000Z"
}
```

Two pings per run (start and finish), and `last_duration_ms` is the time between them.

## 5. What each failure looks like

| What happened | What Heartbell records |
|---|---|
| The command exited non-zero | runitor sends `/<exit code>`: `check.down` at once, reason `fail`, with `exit status N` and the last output |
| The command could not start (wrong path, not executable) | runitor sends `/fail`: `check.down`, reason `fail`, with the `fork/exec` error |
| The job started and never finished, or runitor was killed mid-run | `check.down`, reason `start_timeout`, one grace period after `/start` |
| The job did not run at all (cron stopped, timer disabled, machine off) | `check.down`, reason `late`, at `down_after` |
| The next good run | `check.up` |

In the test, a job that printed an error and exited 3:

```sh
$ runitor -uuid <uuid> -ping-body-limit 1024 -- sh -c \
    'echo "dumping db"; echo "pg_dump: error: connection to server failed" >&2; exit 3'
dumping db
pg_dump: error: connection to server failed
$ echo $?
3
```

became a `check.down` right away, and the next good run brought it back up:

```sh
curl -s "https://heartbell.dev/v1/events?types=check.down,check.up&wait=50" \
  -H "Authorization: Bearer $HEARTBELL_TOKEN"
```

*response (trimmed)*

```json
{
  "events": [
    { "type": "check.down", "at": "2026-12-30T22:28:43.867Z",
      "data": { "name": "db-dump", "reason": "fail",
                "last_message": "exit status 3\ndumping db\npg_dump: error: connection to server failed\n\n[runitor] exit status 3",
                "alerted": ["inbox"] } },
    { "type": "check.up", "at": "2026-12-30T22:28:45.666Z",
      "data": { "name": "db-dump", "alerted": ["inbox"] } }
  ],
  "cursor": "evt_..."
}
```

A script or an agent can long-poll that endpoint (pass the returned `cursor` on the next call). In the same test, a job left hanging on a check with a 1-minute grace went down with reason `start_timeout` one minute after its start ping, and killing runitor with SIGTERM afterwards sent no further ping, so the check stayed down.

## 6. Get the alert to a person

On a new account, `alerts_to` is `["inbox"]`: events are recorded, but no one is told. Open `alert_url` from the create response and turn on Telegram, email or push, or open `telegram_url` and tap Start. No account or passkey is needed for that. The account itself is still deleted after 14 days unless it is claimed (`POST https://heartbell.dev/v1/agent/claim` gives a code to enter at [https://heartbell.dev/claim](https://heartbell.dev/claim)). The runitor command does not change after either step.

## Limits, honestly

- **UUID only.** runitor's `-slug` with `-ping-key`, and `-create`, are Healthchecks.io project features; Heartbell has no ping keys. Create each check with the `PUT` above and pass `-uuid` (or `CHECK_UUID`).
- **No human, no alert.** Until someone opens `alert_url` or `telegram_url`, a failed job only lands in the inbox.
- **Unclaimed accounts are deleted after 14 days** (14 more at a time while in use with an alert channel on), with their checks. Claim it if the job matters.
- **1 KB per ping**, as above. The full output is still in the job's own log.
- **Standard 5-field cron only** for the schedule. If runitor schedules the job itself (`-every`), create the check with `"every"` instead, for example `"every": "PT1H"`.
- **No SLA.** Alerts can be late or lost (see the [terms](https://heartbell.dev/terms)).

## Other tools

runitor was written for [Healthchecks.io](https://healthchecks.io/), its default API URL, and works with self-hosted [Healthchecks](https://github.com/healthchecks/healthchecks) servers. Healthchecks.io adds ping keys and slugs, and check creation from runitor (`-create`); check its site for current plans and prices. Heartbell's difference is that the check, and the account, come from one API call with no signup, and the same account has timers, a webhook inbox and human approval for agents. If you already use Healthchecks.io, switching is a change of `HC_API_URL` and the UUID. Without runitor, the same pings are a few lines of shell: see [Monitor a cron job with one curl](https://heartbell.dev/guides/monitor-cron-job-with-curl).

## Reference

- [runitor README: flags and environment variables](https://github.com/bdd/runitor#readme)
- [llms.txt](https://heartbell.dev/llms.txt): every Heartbell endpoint on one page
- [openapi.json](https://heartbell.dev/openapi.json): OpenAPI 3.1, including the ping URLs

*Tested with runitor v1.4.1 against heartbell.dev on December 30, 2026.*
