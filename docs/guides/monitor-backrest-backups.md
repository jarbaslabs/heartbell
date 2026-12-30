# Monitor backrest backups with Heartbell

> Also on the web: [heartbell.dev/guides/monitor-backrest-backups](https://heartbell.dev/guides/monitor-backrest-backups?ref=github)

[backrest](https://github.com/garethgeorge/backrest) runs restic on a schedule behind a web UI, and shows failed operations in that UI. Nobody looks at it at 3 a.m., and if the backrest service, its container or the machine is down, there is no failed operation to show. backrest has a built-in Healthchecks hook that pings a URL when a backup starts, succeeds or fails. Heartbell's ping URLs accept exactly those requests, so the hook works as is.

## The short version

1. One `curl -X PUT` with the plan's schedule creates the check and an account. No signup, no browser.
2. In the plan, add a **Healthchecks** hook with the returned `ping_url` and the snapshot start, success, warning, skipped and error conditions.
3. A failed, hung or missed backup becomes a `check.down` event with backrest's error summary. Open `alert_url` or `telegram_url` once to get it on a phone.

## 1. Create the check

Use the cron expression of the backrest plan. If the plan uses the local clock (the default), set `tz` to the machine's time zone; with `CLOCK_UTC`, use `UTC`:

```sh
curl -s -X PUT 'https://heartbell.dev/v1/checks/backrest-nightly?ref=github' \
  -H 'content-type: application/json' \
  -d '{"cron":"0 3 * * *","tz":"UTC","ping":false}'
```

*response (trimmed)*

```json
{
  "name": "backrest-nightly",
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

Keep `account.token` (shown once) as `HEARTBELL_TOKEN`: it reads and changes checks. backrest only needs `ping_url`. A cron check is watched from the moment it is created (`"ping": false`), so a first night that never runs is caught too. The default grace is 10% of the time between runs: 2 h 24 min for a daily plan.

## 2. Add the Healthchecks hook to the plan

**In the web UI:** edit the plan, add a hook of type **Healthchecks**, paste the full `ping_url` (without `/start` or `/fail`), leave the template as `{{ .Summary }}`, and select these conditions:

- `CONDITION_SNAPSHOT_START`: backrest sends `/start`, so a backup that hangs is caught
- `CONDITION_SNAPSHOT_SUCCESS`, `CONDITION_SNAPSHOT_WARNING`, `CONDITION_SNAPSHOT_SKIPPED`: the bare URL, the check is up
- `CONDITION_SNAPSHOT_ERROR`: `/fail`, the check goes down at once

**In config.json** (or a file passed with `--external-config`), the same hook in the plan:

*config.json*

```json
"plans": [
  {
    "id": "nightly",
    "repo": "nas",
    "paths": ["/home"],
    "schedule": { "cron": "0 3 * * *", "clock": "CLOCK_UTC" },
    "retention": { "policyKeepLastN": 30 },
    "hooks": [
      {
        "conditions": [
          "CONDITION_SNAPSHOT_START",
          "CONDITION_SNAPSHOT_SUCCESS",
          "CONDITION_SNAPSHOT_WARNING",
          "CONDITION_SNAPSHOT_SKIPPED",
          "CONDITION_SNAPSHOT_ERROR"
        ],
        "onError": "ON_ERROR_IGNORE",
        "actionHealthchecks": { "webhookUrl": "https://heartbell.dev/p/<uuid>" }
      }
    ]
  }
]
```

Every call is a POST with the rendered template as a plain-text body. Do not use `CONDITION_SNAPSHOT_END` on its own: backrest maps it to `/log`, which records the summary but never marks the check up. `ON_ERROR_IGNORE` (the default) keeps a backup running if Heartbell cannot be reached.

To keep the URL out of the config file, backrest 1.15 can read it from a file or an environment variable:

*config.json*

```json
"actionHealthchecks": { "webhookUrl": "${file:/etc/backrest/heartbell-ping-url}" }
```

## 3. Run it once

```sh
$ backrest --validate-config --external-config /etc/backrest/config.json
Config is valid

# then click "Backup Now" on the plan, or call the API backrest's UI uses:
$ curl -s -X POST http://127.0.0.1:9898/v1.Backrest/Backup \
  -H 'content-type: application/json' -d '{"value":"nightly"}'
{}
```

backrest's log shows the two hook runs (start, then success):

*backrest log (trimmed)*

```
INFO  running task  {"task": "backup for plan \"nightly\""}
INFO  running task  {"task": "run hook healthchecks hook plan/nightly/hook/0"}
INFO  running task  {"task": "run hook healthchecks hook plan/nightly/hook/0"}
```

Heartbell records the run, its duration and the summary backrest sent:

```sh
curl -s https://heartbell.dev/v1/checks/backrest-nightly \
  -H "Authorization: Bearer $HEARTBELL_TOKEN"
```

*response (trimmed)*

```json
{
  "name": "backrest-nightly",
  "state": "up",
  "last_status": "ok",
  "last_message": "\nBackrest Snapshot Notification\nTask: backup for plan \"nightly\" at 2026-12-30T16:58:34-03:00\nEvent: snapshot success\nSnapshot: 517f36fc...\nOverview:\n- Data added: 1.616 KB\n- Total files processed: 1\n...",
  "last_duration_ms": 1656,
  "pings": 2,
  "next_due_at": "2026-12-31T03:00:00.000Z",
  "down_after": "2026-12-31T05:24:00.000Z"
}
```

## 4. What each failure looks like

| What happened | What Heartbell records |
|---|---|
| The backup failed (repository unreachable or missing, wrong password, restic error) | backrest sends `/fail`: `check.down` at once, reason `fail`, with backrest's error summary |
| The backup started and never finished (stuck on a lock, the machine died mid-backup) | `check.down`, reason `start_timeout`, one grace period after `/start` |
| The backup did not run at all (backrest stopped, container gone, machine off, plan disabled) | `check.down`, reason `late`, at `down_after` |
| The next good run | `check.up` |

In the test, the repository folder was moved away and a backup started. backrest sent `/fail`; after the folder was put back, the next backup brought the check up:

```sh
curl -s "https://heartbell.dev/v1/events?types=check.down,check.up&wait=50" \
  -H "Authorization: Bearer $HEARTBELL_TOKEN"
```

*response (trimmed)*

```json
{
  "events": [
    { "type": "check.down", "at": "2026-12-30T19:58:51.921Z",
      "data": { "name": "backrest-nightly", "reason": "fail",
                "last_message": "\nBackrest Error\nTask: backup for plan \"nightly\" at 2026-12-30T16:58:51-03:00\nEvent: snapshot error\nRepo: nas\nError: failed to get snapshots for plan: ... exit status 10\n...Fatal: repository does not exist: unable to open config file ...",
                "alerted": ["inbox"] } },
    { "type": "check.up", "at": "2026-12-30T19:59:17.288Z",
      "data": { "name": "backrest-nightly", "alerted": ["inbox"] } }
  ],
  "cursor": "evt_..."
}
```

A script or an agent can long-poll that endpoint (pass the returned `cursor` on the next call).

## 5. Get the alert to a person

On a new account, `alerts_to` is `["inbox"]`: events are recorded, but no one is told. Open `alert_url` from the create response and turn on Telegram, email or push, or open `telegram_url` and tap Start. No account or passkey is needed for that. The account itself is still deleted after 14 days unless it is claimed (`POST https://heartbell.dev/v1/agent/claim` gives a code to enter at [https://heartbell.dev/claim](https://heartbell.dev/claim)). The backrest hook does not change after either step.

## Several plans, prune and check

- **One check per plan.** Each plan has its own schedule, so give each one its own check and hook.
- To watch restic's `prune` or `check` operations too, add a second hook with `CONDITION_PRUNE_START`/`_SUCCESS`/`_ERROR` (or the `CHECK` ones) pointing at a separate check with that operation's schedule. Sharing one check between backup and prune mixes up their start and finish.
- A hook on the repository instead of the plan fires for every plan that uses it.

## Limits, honestly

- **No human, no alert.** Until someone opens `alert_url` or `telegram_url`, a failed backup only lands in the inbox.
- **Unclaimed accounts are deleted after 14 days** (14 more at a time while in use with an alert channel on), with their checks. Claim it if the backup matters.
- **1 KB per ping.** Heartbell keeps the first 1 KB of the body. backrest's error summary puts the task and the error first, so that part arrives; very long restic output is cut. The full output stays in backrest's operation list.
- **Standard 5-field cron only** for the schedule. For a plan on an interval (`maxFrequencyHours`, `maxFrequencyDays`), use `"every": "PT6H"` or `"every": "P1D"` instead.
- **No SLA.** Alerts can be late or lost (see the [terms](https://heartbell.dev/terms)).
- A ping proves backrest ran and restic reported success. Restores are not tested; a scheduled restic `check` and an occasional test restore are what prove that.

## Other tools

backrest's hook was written for [Healthchecks.io](https://healthchecks.io/) and compatible self-hosted servers (Healthchecks is also [open source](https://github.com/healthchecks/healthchecks)). backrest also has hooks that notify directly through Discord, Slack, Gotify, Telegram and Shoutrrr, listed in [its hooks documentation](https://garethgeorge.github.io/backrest/docs/hooks); those tell you about a failure, but not about a backup that never ran. Check each service's site for current plans and prices. Heartbell's difference is that the check, and the account, come from one API call with no signup. If you already use Healthchecks.io, switching is a change of the hook's URL. For restic without backrest, see [Monitor restic backups](monitor-restic-backups.md).

## Reference

- [backrest: hooks, including the Healthchecks hook](https://garethgeorge.github.io/backrest/docs/hooks)
- [llms.txt](https://heartbell.dev/llms.txt): every Heartbell endpoint on one page
- [openapi.json](https://heartbell.dev/openapi.json): OpenAPI 3.1, including the ping URLs

*Tested with backrest 1.15.1 and restic 0.20.0 against heartbell.dev on December 30, 2026.*
