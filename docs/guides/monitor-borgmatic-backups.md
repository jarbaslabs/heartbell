# Monitor borgmatic backups with Heartbell

> Also on the web: [heartbell.dev/guides/monitor-borgmatic-backups](https://heartbell.dev/guides/monitor-borgmatic-backups?ref=github)

borgmatic can fail quietly: the repository server is unreachable, the disk is full, a lock is left behind, or the cron line or systemd timer stopped running months ago. borgmatic already has a monitoring hook for this. Its `healthchecks` hook pings a URL when a backup starts, finishes or fails, and Heartbell's ping URLs accept exactly those requests, so no wrapper script is needed.

## The short version

1. One `curl -X PUT` with the backup's schedule creates the check and an account. No signup, no browser.
2. Put the returned `ping_url` under `healthchecks:` in the borgmatic config.
3. A failed, hung or missed backup becomes a `check.down` event with the end of borgmatic's log. Open `alert_url` or `telegram_url` once to get it on a phone.

## 1. Create the check

Use the schedule borgmatic runs on. The sample cron file that ships with borgmatic runs it at `0 3 * * *`; use the time zone of the machine's cron:

```sh
curl -s -X PUT 'https://heartbell.dev/v1/checks/borgmatic-nightly?ref=github' \
  -H 'content-type: application/json' \
  -d '{"cron":"0 3 * * *","tz":"UTC","ping":false}'
```

*response (trimmed)*

```json
{
  "name": "borgmatic-nightly",
  "state": "new",
  "cron": "0 3 * * *",
  "tz": "UTC",
  "grace": "PT2H24M",
  "next_due_at": "2026-12-31T03:00:00.000Z",
  "down_after": "2026-12-31T05:24:00.000Z",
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

Keep `account.token` (shown once) as `HEARTBELL_TOKEN`: it reads and changes checks. borgmatic only needs `ping_url`. The check is watched from the moment it is created (`"ping": false`), so a first night that never runs is caught too. The default grace is 10% of the time between runs: 2 h 24 min for a daily backup.

## 2. Point the healthchecks hook at it

Add a `healthchecks:` section to the borgmatic configuration file. `ping_url` must be the full URL: a bare UUID is sent to hc-ping.com.

*config.yaml*

```yaml
# /etc/borgmatic/config.yaml (or ~/.config/borgmatic/config.yaml)
source_directories:
    - /home

repositories:
    - path: ssh://user@backupserver/./main.borg
      label: backupserver

keep_daily: 7

healthchecks:
    ping_url: https://heartbell.dev/p/<uuid>
    send_logs: true
    ping_body_limit: 1024
```

- **send_logs: true** attaches borgmatic's log to the finish, fail and log pings, so the alert says what went wrong. Since borgmatic 2.1.0, logs are only sent when this is set.
- **ping_body_limit: 1024**: Heartbell keeps 1 KB of each ping body. borgmatic keeps the most recent log lines within the limit, so with 1024 the part you get is the end of the log, where the error is.
- On borgmatic before 1.8.0, the `healthchecks:` section goes inside `hooks:`.
- Leave out `create_slug`: it only applies to Healthchecks.io slug URLs. Other options (`states`, `verify_tls`) work as documented in [borgmatic's healthchecks reference](https://torsion.org/borgmatic/reference/configuration/monitoring/healthchecks/).

## 3. Run it once

```sh
$ borgmatic --verbosity 1
config.yaml: Pinging Healthchecks start
backupserver: Creating archive
...
config.yaml: Pinging Healthchecks log
config.yaml: Pinging Healthchecks finish

summary:
config.yaml: Successfully ran configuration file
```

borgmatic sends `https://heartbell.dev/p/<uuid>/start` when the backup begins, `/log` with the log, and the bare URL (finish) or `/fail` at the end, each as a POST. Heartbell records the run and its duration:

```sh
curl -s https://heartbell.dev/v1/checks/borgmatic-nightly \
  -H "Authorization: Bearer $HEARTBELL_TOKEN"
```

*response (trimmed)*

```json
{
  "name": "borgmatic-nightly",
  "state": "up",
  "last_status": "ok",
  "last_message": "Pinging Healthchecks start\nCreating archive\nCreating archive at \"...::host-2026-12-30T16:28:13\"\nPruning archives\n...\nArchive consistency check complete, no problems found.\nPinging Healthchecks log\nPinging Healthchecks finish\n",
  "last_duration_ms": 2462,
  "next_due_at": "2026-12-31T03:00:00.000Z",
  "down_after": "2026-12-31T05:24:00.000Z"
}
```

## 4. What each failure looks like

| What happened | What Heartbell records |
|---|---|
| borgmatic hit an error (repository unreachable, borg failed, a hook failed) | borgmatic sends `/fail`: `check.down` at once, reason `fail`, with the end of the log |
| borgmatic started and never finished (hung on a lock, the machine died mid-backup) | `check.down`, reason `start_timeout`, one grace period after `/start` |
| borgmatic did not run at all (cron or timer disabled, machine off) | `check.down`, reason `late`, at `down_after` |
| The next good run | `check.up` |

A real failed run from the test (the repository path was wrong), and the event it produced:

```sh
$ borgmatic --verbosity 1
config.yaml: Pinging Healthchecks start
backupserver: Creating archive
Repository /srv/backup/main.borg does not exist.
backupserver: Error running actions for repository
backupserver: Command 'borg create ...' returned non-zero exit status 13.
config.yaml: Pinging Healthchecks log
config.yaml: Pinging Healthchecks fail
config.yaml: Error running configuration
```

```sh
curl -s "https://heartbell.dev/v1/events?types=check.down,check.up&wait=50" \
  -H "Authorization: Bearer $HEARTBELL_TOKEN"
```

*response (trimmed)*

```json
{
  "events": [
    { "type": "check.down", "at": "2026-12-30T19:32:41.198Z",
      "data": { "name": "borgmatic-nightly", "reason": "fail",
                "last_message": "Pinging Healthchecks start\nCreating archive\nRepository /srv/backup/main.borg does not exist.\nError running actions for repository\nCommand 'borg create ...' returned non-zero exit status 13.\n...",
                "alerted": ["inbox"] } }
  ],
  "cursor": "evt_..."
}
```

A script or an agent can long-poll that endpoint (pass the returned `cursor` on the next call).

## 5. Get the alert to a person

On a new account, `alerts_to` is `["inbox"]`: events are recorded, but no one is told. Open `alert_url` from the create response and turn on Telegram, email or push, or open `telegram_url` and tap Start. No account or passkey is needed for that. The account itself is still deleted after 14 days unless it is claimed (`POST https://heartbell.dev/v1/agent/claim` gives a code to enter at [https://heartbell.dev/claim](https://heartbell.dev/claim)). The borgmatic config does not change after either step.

## Running from the systemd timer

The sample `borgmatic.timer` uses `OnCalendar=daily`, which is midnight in the machine's local time, plus a random delay of up to 10 minutes. Match it with `0 0 * * *` and the machine's time zone. A shorter grace gets the alert sooner:

```sh
curl -s -X PUT https://heartbell.dev/v1/checks/borgmatic-nightly \
  -H "Authorization: Bearer $HEARTBELL_TOKEN" -H 'content-type: application/json' \
  -d '{"cron":"0 0 * * *","tz":"Europe/Berlin","grace":"PT1H","ping":false}'
```

With `Persistent=true`, a run missed while the machine was off happens at the next boot. If that is later than the grace, the check goes down first and comes back up when the late run finishes.

## Limits, honestly

- **No human, no alert.** Until someone opens `alert_url` or `telegram_url`, a failed backup only lands in the inbox.
- **Unclaimed accounts are deleted after 14 days** (14 more at a time while in use with an alert channel on), with their checks. Claim it if the backup matters.
- **1 KB of log per ping.** Enough for the error line; the full log stays in borgmatic's own output or syslog.
- **One check per configuration file.** borgmatic pings once per config file, covering all its repositories. To watch two repositories separately, use two config files with two checks.
- **Standard 5-field cron only** for the schedule; for a plain interval use `"every": "PT6H"` instead.
- **No SLA.** Alerts can be late or lost (see the [terms](https://heartbell.dev/terms)).
- A ping proves borgmatic ran and reported success. Restores are not tested; borgmatic's `check` action and an occasional test restore are what prove that.

## Other tools

borgmatic's hook was written for [Healthchecks.io](https://healthchecks.io/) (also [open source and self-hostable](https://github.com/healthchecks/healthchecks)), and borgmatic has hooks for several other services too, listed in [its monitoring guide](https://torsion.org/borgmatic/how-to/monitor-your-backups/). Check their sites for current plans and prices. Heartbell's difference is that the check, and the account, come from one API call with no signup. If you already use Healthchecks.io, switching is a change of `ping_url`. For backups run by a plain script, see [Monitor a cron job with one curl](https://heartbell.dev/guides/monitor-cron-job-with-curl).

## Reference

- [borgmatic: healthchecks hook options](https://torsion.org/borgmatic/reference/configuration/monitoring/healthchecks/)
- [llms.txt](https://heartbell.dev/llms.txt): every Heartbell endpoint on one page
- [openapi.json](https://heartbell.dev/openapi.json): OpenAPI 3.1, including the ping URLs

*Tested with borgmatic 2.2.3 and borg 1.4.5 against heartbell.dev on December 30, 2026.*
