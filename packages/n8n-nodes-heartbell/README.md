# n8n-nodes-heartbell

An [n8n](https://n8n.io) community node for [Heartbell](https://heartbell.dev): get alerted when a workflow stops
running. Ping a heartbeat check at the end of a workflow; if the ping does not arrive on time, Heartbell alerts you
by Telegram, email or push.

No signup: the Ping operation needs no account, and the first Create or Update Check makes one and returns its token.

## Install

In n8n: **Settings > Community Nodes > Install**, then enter `n8n-nodes-heartbell`.
See the [n8n guide](https://docs.n8n.io/integrations/community-nodes/installation/).

## Operations

| Resource | Operations |
| --- | --- |
| Ping | Send: success, start, fail, log or an exit status to a ping URL. No credentials. |
| Check | Create or Update (works without a token), Get, Get Many, Delete |
| Timer | Create (in, at or cron; works without a token), Get, Get Many, Delete |
| Event | Get Many: read the inbox (check.down, timer.fired, webhook.received...), with long-poll |

The node is usable as a tool by the n8n AI Agent.

## Quick start (1 minute)

1. Get a ping URL. Either run this once:
   `curl -fsS -X PUT https://heartbell.dev/v1/checks/my-workflow -H 'content-type: application/json' -d '{"every":"P1D"}'`
   or add a Heartbell node with **Check > Create or Update** and run it once. Keep `ping_url`, and the
   `account.token` (shown once) if you want to manage checks from n8n later.
2. Open `alert_url` from the same response and choose Telegram, email or push. That is who gets alerted.
3. Add a Heartbell node at the end of your workflow: **Ping > Send**, paste the ping URL, signal **Success**.
   Optionally a second one on the error path with signal **Fail**.

If the workflow does not ping within the schedule (plus grace), you get an alert. An example workflow is in
[examples/daily-workflow-heartbeat.json](examples/daily-workflow-heartbeat.json).

Any Healthchecks-compatible ping URL works in the Ping operation.

## Credentials

**Heartbell API** (optional, only for Check, Timer and Event):

- **Account Token**: the `hb_...` token from your first Create or Update Check (or `POST /v1/agent/identity`).
  Empty is allowed, but then Create or Update Check and Timer Create make a new anonymous account on every run.
- **Base URL**: `https://heartbell.dev`.

Anonymous accounts are deleted after 14 days unless claimed (or 14 more at a time while in use with an
alert channel on). To keep yours, `POST /v1/agent/claim` with the
token and open the `claim_url` it returns.

## Notes

- **Create without a token makes a new account on every run.** In a scheduled workflow, or with the AI Agent
  calling the tool in a loop, that leaves a trail of accounts and checks no one watches. Run Create once, on its
  own, save `account.token` in the credentials, and only ping from the scheduled workflow.
- Messages are limited to 1 KB: a Ping message keeps its first 1024 characters, and a Create or Update Check
  message over 1 KB is refused.
- Check names, ping messages and timer payloads are sent to heartbell.dev. Do not put secrets in them.
- API reference: [heartbell.dev/llms.txt](https://heartbell.dev/llms.txt) and
  [openapi.json](https://heartbell.dev/openapi.json).

## Development

```sh
npm install
npm run lint
npm test            # build + unit tests
npm run test:live   # one live run against heartbell.dev (creates a throwaway anonymous account)
npm run dev         # n8n with this node loaded, at http://localhost:5678
```

## License

MIT
