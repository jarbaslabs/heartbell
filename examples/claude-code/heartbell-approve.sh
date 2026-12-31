#!/bin/sh
# Claude Code PreToolUse hook: ask your phone before a risky tool call; approve = allow, anything else = deny.
# Needs: curl. Optional: jq (shows the exact command). Token: $HEARTBELL_TOKEN or ~/.config/heartbell/token.
# Set the hook "timeout" above HB_WAIT (default 240 s): a hook that times out is ignored by Claude Code, so this
# script gives up on its own first and denies. No answer, an error or no token = deny.
HB_URL="${HEARTBELL_URL:-https://heartbell.dev}"
TOKEN="${HEARTBELL_TOKEN:-$(cat "$HOME/.config/heartbell/token" 2>/dev/null)}"
WAIT="${HB_WAIT:-240}"; case "$WAIT" in ""|*[!0-9]*) WAIT=240 ;; esac
RISKY="${HB_RISKY:-rm -rf|rm -fr|git push|git reset --hard|drop table|terraform apply|kubectl delete}"
input=$(cat)

decide() { # decide allow|deny "reason"
  printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"%s","permissionDecisionReason":"%s"}}\n' "$1" "$2"
  exit 0
}
flat() { printf '%s' "$1" | LC_ALL=C tr '\000-\037\177' ' ' | LC_ALL=C tr '\200-\377' '?' | LC_ALL=C tr -s ' '; } # one ASCII line: no hidden breaks or blanks
esc() { # esc <text> <max bytes>: JSON string body, cut before escaping so the JSON stays valid
  flat "$1" | LC_ALL=C cut -b1-"$2" | LC_ALL=C sed 's/\\/\\\\/g; s/"/\\"/g'; }
auth() { printf 'Authorization: Bearer %s\n' "$TOKEN"; } # piped to curl -H @-, so the token is not in ps
get() { printf '%s' "$2" | tr '\n' ' ' | sed -n "s/.*\"$1\" *: *\"\\([^\"]*\\)\".*/\\1/p"; }

tool=$(get tool_name "$input")
if command -v jq >/dev/null 2>&1; then detail=$(printf '%s' "$input" | jq -r '.tool_input.command // (.tool_input | tostring)' 2>/dev/null)
else detail=$(printf '%s' "$input" | tr '\n' ' ' | sed -n 's/.*"tool_input" *: *\(.*\)/\1/p'); fi
# Bash: ask only for commands that match $RISKY; other tools reaching this hook (your matcher) always ask.
if [ "$tool" = "Bash" ] && ! printf '%s' "$detail" | grep -Eiq "$RISKY"; then exit 0; fi
[ -n "$TOKEN" ] || decide deny "Heartbell token missing: set HEARTBELL_TOKEN to approve from your phone."
# Never ask about a command the phone cannot show in full: whatever is cut off could be the risky part.
[ "$(flat "$detail" | LC_ALL=C wc -c)" -le 3500 ] || decide deny "Command too long to show on the phone (over 3500 bytes)."

dir=$(basename "$(get cwd "$input")")
expires=$(( (WAIT + 59) / 60 )); [ "$expires" -lt 1 ] && expires=1
start=$(date +%s)
r=$(auth | curl -s -m 20 -X POST "$HB_URL/v1/approvals" -H @- -H 'content-type: application/json' \
  -d "{\"question\":\"Claude Code wants to run $(esc "$tool" 200) in $(esc "$dir" 200). Allow?\",\"context\":\"$(esc "$detail" 3500)\",\"options\":[\"approve\",\"deny\"],\"expires_in\":\"PT${expires}M\",\"wait\":0}")
id=$(get approval_id "$r")
[ -n "$id" ] || decide deny "Could not ask on the phone (Heartbell: $(esc "$r" 200))."

while :; do
  left=$(( WAIT - ($(date +%s) - start) ))
  [ "$left" -le 0 ] && decide deny "No answer from the phone in ${WAIT}s."
  w=$left; [ "$w" -gt 50 ] && w=50
  r=$(auth | curl -s -m $((w + 5)) "$HB_URL/v1/approvals/$id?wait=$w" -H @-)
  case "$(get status "$r")" in
    answered) [ "$(get answer "$r")" = approve ] && decide allow "Approved on the phone." || decide deny "Denied on the phone." ;;
    expired) decide deny "No answer from the phone in time." ;;
    pending) ;;
    *) sleep 2 ;;
  esac
done
