#!/bin/sh
# Claude Code hook (Stop, Notification): send a short alert to your phone through Heartbell.
# Needs: curl. Optional: jq (better text). Token: $HEARTBELL_TOKEN or ~/.config/heartbell/token.
# Heartbell has no plain "notify" endpoint: this posts a question (POST /v1/approvals, no wait), which reaches the
# phone channels you turned on at alert_url. Never blocks Claude Code: always exits 0 with no output.
HB_URL="${HEARTBELL_URL:-https://heartbell.dev}"
TOKEN="${HEARTBELL_TOKEN:-$(cat "$HOME/.config/heartbell/token" 2>/dev/null)}"
[ -n "$TOKEN" ] || exit 0
input=$(cat)

field() { # field <name>: a top-level string field of the hook input
  if command -v jq >/dev/null 2>&1; then printf '%s' "$input" | jq -r --arg k "$1" '.[$k] // empty' 2>/dev/null
  else printf '%s' "$input" | tr '\n' ' ' | sed -n "s/.*\"$1\" *: *\"\\([^\"]*\\)\".*/\\1/p" | sed 's/\\n/ /g'; fi
}
esc() { # JSON string body, cut to 1500 bytes before escaping so the JSON stays valid (limit 2 KB)
  printf '%s' "$1" | LC_ALL=C tr '\000-\037' ' ' | LC_ALL=C cut -b1-1500 | LC_ALL=C sed 's/\\/\\\\/g; s/"/\\"/g'; }

event=$(field hook_event_name)
dir=$(basename "$(field cwd)")
case "$event" in
  Stop) title="Claude Code finished in $dir"; text=$(field last_assistant_message) ;;
  Notification) title="Claude Code needs you in $dir"; text=$(field message) ;;
  *) title="Claude Code ($event) in $dir"; text="" ;;
esac
[ -n "$text" ] && q="$title: $text" || q="$title"

printf 'Authorization: Bearer %s\n' "$TOKEN" | curl -s -m 10 -o /dev/null -X POST "$HB_URL/v1/approvals" \
  -H @- -H 'content-type: application/json' \
  -d "{\"question\":\"$(esc "$q")\",\"options\":[\"ok\",\"dismiss\"],\"expires_in\":\"PT1H\"}" || true
exit 0
