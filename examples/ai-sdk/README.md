# Heartbell tools for the Vercel AI SDK

[`heartbell-tools.ts`](heartbell-tools.ts) defines AI SDK (v7) tools over Heartbell's HTTP API:

- `heartbell_heartbeat`: create or update a check by name and ping it (`PUT /v1/checks/<name>`)
- `heartbell_ask_human`: ask a person and wait up to 50 s (`POST /v1/approvals`)
- `heartbell_get_answer`: keep waiting for that answer (`GET /v1/approvals/<id>?wait=50`)

The token is sent as a header and stripped from tool results, so it never reaches the model.
[`agent.ts`](agent.ts) uses them with `generateText`.

```sh
npm install
curl -fsS -X POST 'https://heartbell.dev/v1/agent/identity?ref=ai-sdk-example' -H 'content-type: application/json' -d '{"name":"Cleanup bot"}'   # once; save account.token
HEARTBELL_TOKEN=... AI_GATEWAY_API_KEY=... npm start
```
