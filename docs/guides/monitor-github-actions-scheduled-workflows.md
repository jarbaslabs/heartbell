# Monitor GitHub Actions scheduled workflows

> Also on the web: [heartbell.dev/guides/monitor-github-actions-scheduled-workflows](https://heartbell.dev/guides/monitor-github-actions-scheduled-workflows?ref=github)

A workflow on `schedule:` can stop without anyone noticing. GitHub's own docs list the ways: runs can be delayed at busy times, and when load is high enough some queued jobs are dropped; in a public repository, scheduled workflows are disabled after 60 days with no repository activity; they only run from the default branch; and failure notifications go to the person who last edited the cron line. A run that never starts sends no failure email at all. The fix is a heartbeat: the workflow pings a URL when it ends, and a missing or failed ping becomes an alert.

## The short version

1. One `curl -X PUT` with the workflow's cron creates the check and an account. No signup, no browser.
2. Store its `ping_url` as the repository secret `HEARTBELL_PING_URL`.
3. Add the `factotalabs/heartbell@v1` step with `if: always()` at the end of the job. A run that fails pings `/fail`; a run that never happens does not ping, and the check goes down at its deadline.

## 1. Create the check

Use the same cron as the workflow. GitHub runs `schedule` in UTC unless you set its `timezone` key, so use `"tz":"UTC"` (or the same zone). Pick a minute that is not `0`: GitHub says the start of every hour is when delays are most likely.

```sh
curl -fsS -X PUT 'https://heartbell.dev/v1/checks/nightly-workflow?ref=github' \
  -H 'content-type: application/json' \
  -d '{"cron":"17 3 * * *","tz":"UTC","grace":"PT1H","ping":false}' \
  | tee heartbell.json | jq '{state, cron, tz, grace, next_due_at, down_after}'
```

*response (trimmed)*

```json
{
  "state": "new",
  "cron": "17 3 * * *",
  "tz": "UTC",
  "grace": "PT1H",
  "next_due_at": "2026-12-31T03:17:00.000Z",
  "down_after": "2026-12-31T04:17:00.000Z"
}
```

- `heartbell.json` holds `account.token`, shown only once, and the `ping_url`. Keep the file somewhere safe and out of git.
- `"ping": false` means the workflow has not run yet. A cron check is watched from creation, so if the very first scheduled run never comes, that is caught too.
- `grace` is how late a run may be before it counts as missed. The default is 10% of the time between runs (2 h 24 min for a daily job, 6 min for an hourly one). Scheduled workflows can start late, so set it to the delay you tolerate plus the job's run time. One hour is a sane start for a nightly job.

## 2. Save the ping URL as a secret

```sh
jq -r .ping_url heartbell.json | gh secret set HEARTBELL_PING_URL
export HEARTBELL_TOKEN=$(jq -r .account.token heartbell.json)
```

Piping into `gh secret set` keeps the URL out of your shell history. The ping URL can only ping this one check; the token can read and change every check on the account, so it does not go into the repository. To add a second check to the same account, send the token: `-H "Authorization: Bearer $HEARTBELL_TOKEN"`. A PUT without it creates a new account each time.

## 3. Ping from the workflow

*workflow*

```yaml
# .github/workflows/nightly.yml
name: nightly
on:
  schedule:
    - cron: "17 3 * * *"     # same schedule as the check (GitHub runs it in UTC)
  workflow_dispatch:

jobs:
  nightly:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4

      - uses: factotalabs/heartbell@v1
        with:
          ping_url: ${{ secrets.HEARTBELL_PING_URL }}
          mode: start

      - run: ./scripts/nightly.sh

      - uses: factotalabs/heartbell@v1
        if: always()
        with:
          ping_url: ${{ secrets.HEARTBELL_PING_URL }}
          mode: ${{ job.status == 'success' && 'success' || 'fail' }}
          message: "${{ github.workflow }} run ${{ github.run_id }}: ${{ job.status }}"
```

- `mode: start` marks the start of the run. If the job then hangs past the grace period, the check goes down with reason `start_timeout`. It is optional; `timeout-minutes` also stops a hung job, and then the last step reports it.
- The last step runs `if: always()`, so a failed or cancelled job still pings, with `/fail`. The message (up to 1 KB) is kept with the ping.
- The Action only needs bash and curl. It masks the URL, never prints it, and by default a ping that cannot be delivered only warns: monitoring never breaks the job (set `fail_on_error: "true"` to change that). With an empty `ping_url`, as on pull requests from forks where secrets are not available, it skips the ping.
- For a script that reports its own exit code, use `mode: exit-code` with `exit_code: ${{ steps.<id>.outputs.<name> }}`: `0` is success, anything else is a failure recorded as `exit status N`.

Without the Action, the last step is a plain `curl`:

*workflow step*

```yaml
      - if: always()
        env:
          PING_URL: ${{ secrets.HEARTBELL_PING_URL }}
          JOB_STATUS: ${{ job.status }}
        run: |
          suffix=""; [ "$JOB_STATUS" = success ] || suffix=/fail
          curl -fsS -m 10 --retry 5 -o /dev/null --data-binary "run $GITHUB_RUN_ID: $JOB_STATUS" "$PING_URL$suffix" || true
```

## 4. What each failure looks like

| What happened on GitHub | What Heartbell records |
|---|---|
| The run was delayed past the grace period, or dropped | `check.down`, reason `late`, at `down_after` |
| The workflow was disabled (60 days of inactivity, or by hand) | the next scheduled time passes with no ping: `check.down`, reason `late` |
| A step failed, or the job was cancelled or timed out | `check.down` at once, reason `fail`, with the message |
| The job sent `start` and never finished | `check.down`, reason `start_timeout`, one grace period after the start |
| The next good run | `check.up` |

```sh
curl -s https://heartbell.dev/v1/checks/nightly-workflow \
  -H "Authorization: Bearer $HEARTBELL_TOKEN" | jq '{state, last_status, last_message}'
```

*response (trimmed)*

```json
{
  "state": "down",
  "last_status": "fail",
  "last_message": "nightly run 1234567890: failure"
}
```

Every change of state is also an event, which a script or an agent can long-poll (pass the returned `cursor` on the next call):

```sh
curl -s "https://heartbell.dev/v1/events?types=check.down,check.up&wait=50" \
  -H "Authorization: Bearer $HEARTBELL_TOKEN"
```

*response (trimmed)*

```json
{
  "events": [{
    "type": "check.down",
    "at": "2026-12-30T13:29:00.047Z",
    "data": { "name": "every-minute", "reason": "late", ... }
  }],
  "cursor": "evt_..."
}
```

## 5. Get the alert to a person

On a new account, `alerts_to` is `["inbox"]`: events are recorded, but no one is notified. The create response has an `alert_url`: open it and turn on Telegram, email or push (or open `telegram_url` and tap Start). No account or passkey is needed. The account is still deleted after 14 days unless it is claimed. To keep it, claim it once:

1. curl -s -X POST https://heartbell.dev/v1/agent/claim -H "Authorization: Bearer $HEARTBELL_TOKEN" returns a 6-digit code, valid 10 minutes.
2. Open [https://heartbell.dev/claim](https://heartbell.dev/claim), enter the code and create a passkey.
3. On [https://heartbell.dev/h](https://heartbell.dev/h), manage alerts. Channels turned on from `alert_url` stay.

The secret and the workflow do not change after the claim.

## When the alert says the workflow was disabled

Re-enable it from the Actions tab, or with the GitHub CLI ([GitHub docs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows)):

```sh
gh workflow list --all     # shows each workflow and whether it is disabled
gh workflow enable nightly.yml
```

Heartbell cannot keep the workflow enabled for you; it makes sure you hear about it on the first missed run instead of weeks later.

## Limits, honestly

- **No human, no alert.** Until someone opens `alert_url` (or claims the account), a missed run only lands in the inbox.
- **Unclaimed accounts are deleted after 14 days** (14 more at a time while in use with an alert channel on), with their checks. Claim it if the workflow matters.
- **Standard 5-field cron only**, the same syntax GitHub accepts (GitHub also rejects `@daily` and the like). Grace is between 1 minute and 366 days.
- **Time zones:** if the workflow uses `timezone:`, put the same IANA name in `tz`, or the check will expect the run at the wrong hour.
- **Messages** keep the first 1 KB. A success with no message clears the previous one; a fail or log with no message leaves it in place.
- **Counts:** 10 checks on an anonymous account, 20 once claimed (free). 5 new accounts per hour per IP address.
- **No SLA.** Alerts can be late or lost (see the [terms](https://heartbell.dev/terms)).
- A ping proves the job ran and reported success. It does not check what the job produced.

## Other tools

GitHub itself emails failed runs ([to the user who last modified the cron syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)), which covers failures but not runs that never start. [Healthchecks.io](https://healthchecks.io/) (also [open source](https://github.com/healthchecks/healthchecks)), [Cronitor](https://cronitor.io/) and [Dead Man's Snitch](https://deadmanssnitch.com/) are established heartbeat monitors with dashboards and sign-up; check their sites for current plans and prices. Heartbell's difference is that the check and the account come from one API call with no signup, and its ping URLs accept the same `/start`, `/fail` and `/<exit-status>` suffixes as Healthchecks.io.

## Reference

- [factotalabs/heartbell](https://github.com/factotalabs/heartbell): the Action (`action.yml`), with a full example workflow
- [GitHub docs: the schedule event](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) (delays, 60-day disable, default branch, UTC)
- [Monitor a cron job with one curl](https://heartbell.dev/guides/monitor-cron-job-with-curl): the same check for a crontab
- [llms.txt](https://heartbell.dev/llms.txt) and [openapi.json](https://heartbell.dev/openapi.json): every endpoint

*Commands and outputs on this page were checked against heartbell.dev on December 30, 2026.*
