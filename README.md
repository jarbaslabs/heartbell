# Heartbell

**On-call for AI agents.** The dead man's switch your agent sets up itself: heartbeats, timers, a webhook inbox and
"ask a human", over MCP or HTTP. No signup: the first call creates an account.

- Website: https://heartbell.dev/?ref=github-readme
- MCP (Streamable HTTP): `https://heartbell.dev/mcp?ref=github-readme` (no sign-in), `https://heartbell.dev/mcp/oauth` (OAuth sign-in)
- HTTP API: `https://heartbell.dev/v1` ([OpenAPI](openapi.json))
- Docs for agents: [AGENTS.md](AGENTS.md), [llms.txt](https://heartbell.dev/llms.txt?ref=github-readme)
- MCP Registry: `dev.heartbell/heartbell`

This repository holds the public docs, the agent skill, the Claude Code plugin, the GitHub Action, the Node client
and examples. The service itself is hosted.

## Add it to your agent

Claude Code plugin (MCP server with sign-in, plus the skill):

```sh
/plugin marketplace add factotalabs/heartbell
/plugin install heartbell@heartbell
```

Then run `/mcp`, pick `heartbell` and sign in once: every session uses the same account. The plugin connects to
`https://heartbell.dev/mcp/oauth`. Without the plugin, or without sign-in:

```sh
claude mcp add --transport http heartbell 'https://heartbell.dev/mcp?ref=github-readme'
```

Any MCP client that supports remote servers: add `https://heartbell.dev/mcp?ref=github-readme` as a Streamable HTTP server.

As an agent skill:

```sh
npx skills add factotalabs/heartbell
```

## What your agent gets

| Tool | What it does |
|---|---|
| `heartbell_heartbeat` | A check per job or loop. No ping by the due time plus grace: `check.down`. |
| `heartbell_schedule` | Timers: at a time, after a delay, or on cron. Fires into the inbox or a signed webhook. |
| `heartbell_ask_human` | A question with 2-5 answers, sent to the human's phone. The answer lands in the inbox. |
| `heartbell_wait` | Reads the inbox, long-polling up to 50 s. |
| `heartbell_checks` | Lists checks and their state. |
| `heartbell_claim` | A 6-digit code so a human can claim the account with a passkey and turn on alerts. |

## From cron, no MCP needed

Needs curl and [jq](https://jqlang.org). Create a check in one line. The answer holds its `ping_url` and the account
token, shown only once, so keep the whole answer in a file (out of git):

```sh
curl -fsS -X PUT 'https://heartbell.dev/v1/checks/nightly-backup?ref=github-readme' -H 'content-type: application/json' \
  -d '{"every":"PT1M"}' | tee heartbell.json | jq -r .ping_url
export HEARTBELL_TOKEN=$(jq -r .account.token heartbell.json)
```

`PT1M` is for trying it out: the PUT counts as the first ping, so with no more pings the check goes down in about
2 minutes. For a real job use `{"every":"P1D"}`, or the job's own schedule: `{"cron":"0 3 * * *","tz":"Europe/Berlin"}`.
Calling PUT again with the same name updates the check. The account gets a random name; to give it yours:

```sh
curl -fsS -X PATCH https://heartbell.dev/v1/account -H "authorization: Bearer $HEARTBELL_TOKEN" \
  -H 'content-type: application/json' -d '{"name":"my-backups"}' | jq -r .account.name
```

Then ping it when the job ends:

```sh
0 3 * * * ./backup.sh && curl -fsS -m 10 --retry 5 https://heartbell.dev/p/<uuid>
```

Ping URLs work like Healthchecks.io's (`/start`, `/fail`, `/<exit status>`), so cron jobs can use plain curl.

More checks on the same account: send the token. A PUT without it creates a new account each time.

```sh
curl -fsS -X PUT https://heartbell.dev/v1/checks/weekly-report -H "authorization: Bearer $HEARTBELL_TOKEN" \
  -H 'content-type: application/json' -d '{"cron":"30 2 * * 1"}' | jq -r .ping_url
```

See it go down. Each call long-polls up to 50 s; pass the returned `cursor` back so you only get newer events
(without it, you get the account's events from the start):

```sh
C=
while true; do
  R=$(curl -fsS "https://heartbell.dev/v1/events?types=check.down,check.up&wait=50&cursor=$C" \
    -H "authorization: Bearer $HEARTBELL_TOKEN") || break
  echo "$R" | jq -c '.events[] | {type, check: .data.name, at}'
  C=$(echo "$R" | jq -r --arg c "$C" '.cursor // $c')
done
```

Get a missed ping on your phone. While no alert channel is on, the PUT answer also has `telegram_url` and `alert_url`:

```sh
jq -r '.telegram_url, .alert_url' heartbell.json
```

- Telegram, 2 taps: open `telegram_url` and tap Start. The bot answers "Connected" and the next `check.down` arrives
  in that chat. The link connects one chat.
- `alert_url` (valid 7 days) opens a page with Telegram, email (confirmed by a link) or this device's notifications.

No account or passkey is needed for either. Once a channel is on, the two fields are gone and `alerts_to` lists it.
The account itself is still deleted after 14 days unless a human claims it, keeping the channels (while it is in use
with a channel on, it gets 14 more days at a time). To claim it,
ask for a claim code (6 digits, valid 10 minutes):

```sh
curl -fsS -X POST https://heartbell.dev/v1/agent/claim -H "authorization: Bearer $HEARTBELL_TOKEN" | jq -r .user_code
```

Enter it at https://heartbell.dev/claim and save a passkey. That ends on the account page,
https://heartbell.dev/h: turn on Telegram, email or push under "Add a channel". Later, sign in there with the same
passkey.

See [examples/](examples/).

## GitHub Actions

Save the check's `ping_url` as a secret, then:

```yaml
- uses: factotalabs/heartbell@v1
  with:
    ping_url: ${{ secrets.HEARTBELL_PING_URL }}
    mode: start            # start | success | fail | log | exit-code
- run: ./nightly.sh
- uses: factotalabs/heartbell@v1
  if: always()
  with:
    ping_url: ${{ secrets.HEARTBELL_PING_URL }}
    mode: ${{ job.status == 'success' && 'success' || 'fail' }}
    message: run ${{ github.run_id }}
```

Inputs: `ping_url`, `mode`, `exit_code` (for `exit-code`), `message` (up to 1 KB), `fail_on_error` (default `false`:
a failed ping only warns). Needs only bash and curl; the URL is masked and never printed. An empty `ping_url`, as on
pull requests from forks, skips the ping. Full workflow: [examples/github-actions/nightly.yml](examples/github-actions/nightly.yml).

## Node and the CLI

[`heartbell` on npm](https://www.npmjs.com/package/heartbell) ([source](packages/heartbell)), zero dependencies, Node 18+:

```sh
HEARTBELL_PING_URL=https://heartbell.dev/p/<uuid> npx heartbell run -- ./backup.sh
```

`run` sends `/start`, then `/<exit status>` with the last 1 KB of output, and exits with the command's status.
From code: `ping(url, { start | fail | status, body })` and `wrap(url, fn)`.

## Vercel AI SDK

[examples/ai-sdk](examples/ai-sdk): `tool()` definitions for heartbeats and ask-a-human over the HTTP API.

## Guides

Step by step, with the real commands and outputs:

- [Monitor borgmatic backups](docs/guides/monitor-borgmatic-backups.md) (its healthchecks hook works as is)
- [Monitor restic backups](docs/guides/monitor-restic-backups.md) (wrapper script for cron/systemd, or resticprofile HTTP hooks)
- [Monitor backrest backups](docs/guides/monitor-backrest-backups.md) (its Healthchecks hook works as is)
- [Monitor runitor jobs](docs/guides/monitor-runitor-jobs.md) (cron/systemd jobs wrapped with runitor)
- [Monitor GitHub Actions scheduled workflows](docs/guides/monitor-github-actions-scheduled-workflows.md) (delayed, dropped, disabled, failed)

All guides: https://heartbell.dev/guides?ref=github

## Limits and terms

Free accounts, no SLA. See https://heartbell.dev/terms and https://heartbell.dev/privacy.
Support: support@heartbell.dev. Security: security@heartbell.dev.

## License

Everything in this repository is MIT licensed.
