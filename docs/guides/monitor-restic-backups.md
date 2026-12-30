# Monitor restic backups with Heartbell

> Also on the web: [heartbell.dev/guides/monitor-restic-backups](https://heartbell.dev/guides/monitor-restic-backups?ref=github)

restic does exactly what it is told, and says nothing when it is not run. A changed password file, a full or unreachable repository, a stale lock, or a cron job that stopped after a server move, and the last snapshot quietly gets older. A heartbeat catches all of these: the backup pings a URL when it starts and when it ends, and a failure or a missing ping becomes an alert.

## The short version

1. One `curl -X PUT` with the backup's schedule creates the check and an account. No signup, no browser.
2. Plain restic: run it through the wrapper script below, which sends `/start`, then restic's exit status with the end of the log. With resticprofile: three `send-*` hooks, no script.
3. A failed, hung or missed backup becomes a `check.down` event. Open `alert_url` or `telegram_url` once to get it on a phone.

## 1. Create the check

Use the backup's schedule and the time zone its cron runs in:

```sh
curl -s -X PUT 'https://heartbell.dev/v1/checks/restic-nightly?ref=github' \
  -H 'content-type: application/json' \
  -d '{"cron":"30 2 * * *","tz":"Europe/Berlin","ping":false}'
```

*response (trimmed)*

```json
{
  "name": "restic-nightly",
  "state": "new",
  "cron": "30 2 * * *",
  "tz": "Europe/Berlin",
  "grace": "PT2H24M",
  "next_due_at": "2026-12-31T01:30:00.000Z",
  "down_after": "2026-12-31T03:54:00.000Z",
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

Keep `account.token` (shown once) as `HEARTBELL_TOKEN`: it reads and changes checks. The backup only needs `ping_url`. The check is watched from the moment it is created (`"ping": false`), so a first night that never runs is caught too. The default grace is 10% of the time between runs: 2 h 24 min for a daily backup.

## 2a. Plain restic: a wrapper script

restic has no ping hook of its own, so the script does it. It reports the start (so a hang is caught), runs backup and forget, then sends restic's exit status with the last 1000 bytes of output. `/0` counts as success; anything else is recorded as a failure with `exit status N` (restic's codes are in [its scripting docs](https://restic.readthedocs.io/en/stable/075_scripting.html)).

*restic-backup.sh*

```sh
#!/bin/sh
# restic-backup.sh: back up with restic, report start, exit status and the end of the log to Heartbell.
# Needs RESTIC_REPOSITORY, RESTIC_PASSWORD_FILE (or RESTIC_PASSWORD) and HEARTBELL_PING_URL in the environment.
url=$HEARTBELL_PING_URL
curl -fsS -m 10 --retry 5 -o /dev/null "$url/start"

log=$(mktemp)
{
  restic backup /home --exclude-caches &&
  restic forget --keep-daily 7 --keep-weekly 4 --prune
} >"$log" 2>&1
rc=$?

cat "$log"
tail -c 1000 "$log" | curl -fsS -m 10 --retry 5 -o /dev/null --data-binary @- "$url/$rc"
rm -f "$log"
exit $rc
```

*crontab*

```
# /etc/cron.d/restic
RESTIC_REPOSITORY=sftp:user@backupserver:/srv/restic
RESTIC_PASSWORD_FILE=/root/.restic-password
HEARTBELL_PING_URL=https://heartbell.dev/p/<uuid>
30 2 * * *  root  /usr/local/bin/restic-backup.sh
```

The same script works from a systemd service: put the three variables in `Environment=` lines or an `EnvironmentFile=`, and match the timer's `OnCalendar` in the check's `cron`.

After a good run:

```sh
curl -s https://heartbell.dev/v1/checks/restic-nightly \
  -H "Authorization: Bearer $HEARTBELL_TOKEN"
```

*response (trimmed)*

```json
{
  "name": "restic-nightly",
  "state": "up",
  "last_status": "ok",
  "last_message": "no parent snapshot found, will read all files\n\nFiles: 1 new, 0 changed, 0 unmodified\n...\nsnapshot 077a4e97 saved\nApplying Policy: keep 7 daily, 4 weekly snapshots\n...",
  "last_duration_ms": 1946,
  "down_after": "2026-12-31T03:54:00.000Z"
}
```

And a real failure from the test, with the wrong password file:

*response (trimmed)*

```json
{
  "name": "restic-nightly",
  "state": "down",
  "last_status": "fail",
  "last_message": "exit status 12\nFatal: wrong password or no key found\n"
}
```

## 2b. resticprofile: built-in HTTP hooks

[resticprofile](https://github.com/creativeprojects/resticprofile) sends HTTP requests before and after each command ([its HTTP hooks docs](https://creativeprojects.github.io/resticprofile/configuration/http_hooks/) use Healthchecks.io as the example). Heartbell's ping URLs take the same requests, so only the host changes:

*profiles.yaml*

```yaml
# profiles.yaml
version: "1"

default:
    repository: "sftp:user@backupserver:/srv/restic"
    password-file: "/root/.restic-password"

    backup:
        source:
          - "/home"
        send-before:
          - method: HEAD
            url: https://heartbell.dev/p/<uuid>/start
        send-after:
          - method: HEAD
            url: https://heartbell.dev/p/<uuid>
        send-after-fail:
          - method: POST
            url: https://heartbell.dev/p/<uuid>/fail
            body: "${ERROR}\n\n${ERROR_STDERR}"
            headers:
              - name: Content-Type
                value: "text/plain; charset=UTF-8"
```

```sh
$ resticprofile -c profiles.yaml backup
profile 'default': starting 'backup'
Fatal: wrong password or no key found
backup on profile 'default': exit status 12
```

*check after the failed run (trimmed)*

```json
{
  "state": "down",
  "last_status": "fail",
  "last_message": "backup on profile 'default': exit status 12\n\nFatal: wrong password or no key found\n"
}
```

The `HEAD` pings carry no body, so a good run clears `last_message` (an old error never shows up next to a passing backup); the state and time change too. If resticprofile also schedules the backup (`schedule:`), put the same time in the check's `cron`.

## 3. What each failure looks like

| What happened | What Heartbell records |
|---|---|
| restic exited non-zero (wrong password, repository unreachable or locked, files unreadable) | `check.down` at once, reason `fail`, with the exit status and the end of the log |
| restic started and never finished | `check.down`, reason `start_timeout`, one grace period after `/start` |
| The backup did not run at all (cron or timer gone, machine off) | `check.down`, reason `late`, at `down_after` |
| The next good run | `check.up` |

*GET /v1/events?types=check.down (trimmed)*

```
{
  "type": "check.down",
  "at": "2026-12-30T19:31:12.138Z",
  "data": {
    "name": "restic-nightly",
    "reason": "fail",
    "last_message": "exit status 12\nFatal: wrong password or no key found\n",
    "cron": "30 2 * * *",
    "tz": "Europe/Berlin",
    "alerted": ["inbox"]
  }
}
```

A script or an agent can long-poll `https://heartbell.dev/v1/events?types=check.down&wait=50` with the token (pass the returned `cursor` on the next call).

## 4. Get the alert to a person

On a new account, `alerts_to` is `["inbox"]`: events are recorded, but no one is told. Open `alert_url` from the create response and turn on Telegram, email or push, or open `telegram_url` and tap Start. No account or passkey is needed for that. The account itself is still deleted after 14 days unless it is claimed (`POST https://heartbell.dev/v1/agent/claim` gives a code to enter at [https://heartbell.dev/claim](https://heartbell.dev/claim)). The script and the profile do not change after either step.

## Limits, honestly

- **No human, no alert.** Until someone opens `alert_url` or `telegram_url`, a failed backup only lands in the inbox.
- **Unclaimed accounts are deleted after 14 days** (14 more at a time while in use with an alert channel on), with their checks. Claim it if the backup matters.
- **1 KB of message per ping**, which is why the script sends only the end of the log.
- restic exit status `3` means the snapshot was saved but some files could not be read. The script reports it as a failure on purpose; if you would rather accept it, map `3` to `0` before the last curl.
- **Standard 5-field cron only** for the schedule; for a plain interval use `"every": "PT6H"` instead.
- **No SLA.** Alerts can be late or lost (see the [terms](https://heartbell.dev/terms)).
- A ping proves restic ran and exited 0. It does not prove the snapshot restores; an occasional `restic check` and a test restore do.

## Other tools

[Healthchecks.io](https://healthchecks.io/) (also [open source and self-hostable](https://github.com/healthchecks/healthchecks)), [Cronitor](https://cronitor.io/) and [Dead Man's Snitch](https://deadmanssnitch.com/) are established heartbeat monitors with dashboards and sign-up; check their sites for current plans and prices. Heartbell's difference is that the check, and the account, come from one API call with no signup. Its ping URLs accept the same `/start`, `/fail`, `/log` and `/<exit-status>` suffixes as Healthchecks.io, so an existing script or profile only needs the URL swapped. Using borgmatic instead? See [Monitor borgmatic backups](monitor-borgmatic-backups.md). For any other cron job, [Monitor a cron job with one curl](https://heartbell.dev/guides/monitor-cron-job-with-curl).

## Reference

- [resticprofile: HTTP hooks](https://creativeprojects.github.io/resticprofile/configuration/http_hooks/)
- [llms.txt](https://heartbell.dev/llms.txt): every Heartbell endpoint on one page
- [openapi.json](https://heartbell.dev/openapi.json): OpenAPI 3.1, including the ping URLs

*Tested with restic 0.20.0 and resticprofile 0.35.0 against heartbell.dev on December 30, 2026.*
