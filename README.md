# Heartbell

**On-call for AI agents.** The dead man's switch your agent sets up itself: heartbeats, timers, a webhook inbox and
"ask a human", over MCP or HTTP. No signup: the first call creates an account.

- Website: https://heartbell.dev
- MCP (Streamable HTTP): `https://heartbell.dev/mcp`
- HTTP API: `https://heartbell.dev/v1` ([OpenAPI](openapi.json))
- Docs for agents: [AGENTS.md](AGENTS.md), [llms.txt](https://heartbell.dev/llms.txt)
- MCP Registry: `dev.heartbell/heartbell`

This repository holds the public docs, the agent skill and examples. The service itself is hosted.

## Add it to your agent

Claude Code:

```sh
claude mcp add --transport http heartbell https://heartbell.dev/mcp
```

Any MCP client that supports remote servers: add `https://heartbell.dev/mcp` as a Streamable HTTP server.

As an agent skill:

```sh
npx skills add jarbaslabs/heartbell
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

Ping URLs follow the Healthchecks.io format, so existing scripts only change the host:

```sh
0 3 * * * ./backup.sh && curl -fsS -m 10 --retry 5 https://heartbell.dev/p/<uuid>
```

Append `/start`, `/fail` or `/<exit-status>`. See [examples/](examples/).

## Limits and terms

Free accounts, no SLA. See https://heartbell.dev/terms and https://heartbell.dev/privacy.
Support: support@heartbell.dev. Security: security@heartbell.dev.

## License

The docs, skill and examples in this repository are MIT licensed.
