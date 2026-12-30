#!/bin/sh
# Create (or update) a check over HTTP. Without a token, the first call creates an anonymous account
# and returns its token once: save it.
curl -fsS -X PUT 'https://heartbell.dev/v1/checks/nightly-backup?ref=github-examples' \
  -H "content-type: application/json" \
  ${HEARTBELL_TOKEN:+-H "authorization: Bearer $HEARTBELL_TOKEN"} \
  -d '{"cron": "0 3 * * *", "tz": "America/Sao_Paulo", "grace": "PT30M"}'
