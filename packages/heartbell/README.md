# heartbell

Ping [Heartbell](https://heartbell.dev/?ref=npm-readme) checks from Node and wrap any command with start, success and failure
reports. Zero dependencies, Node 18+.

Create a check first (with `init` below, the `curl` in [Get alerted](#get-alerted), or over MCP) and use its
`ping_url`. Treat the ping URL as a secret.

```sh
npm install heartbell      # or run the CLI with npx heartbell
```

## Quick start

No signup. One command creates the check, saves the account token in `~/.config/heartbell/config.json` (mode 600),
and prints the alert link and a line for `crontab -e`:

```sh
npx heartbell init nightly-backup --every 1d -- ./backup.sh
# or: npx heartbell init nightly-backup --cron "0 3 * * *" --tz Europe/Berlin -- ./backup.sh
```

Open the alert link on your phone, paste the crontab line, done. `--json` prints the same for scripts and agents.

## Get alerted

No signup. One call creates the check and an anonymous account:

```sh
curl -fsS -X PUT 'https://heartbell.dev/v1/checks/nightly-backup?ref=npm-readme' \
  -H 'content-type: application/json' \
  -d '{"every":"P1D","grace":"PT2H"}'
```

`every` is an ISO 8601 duration from `PT1M` to `P366D` (or use `"cron"` and `"tz"` instead). `grace` is how late a ping
may be before the check goes down, and how long a job may run after `/start`; set it to your longest expected run
(default: 10% of the period, at least 1 minute).

The response has:

- `ping_url`: put it in `HEARTBELL_PING_URL` for the CLI or library below.
- `telegram_url`: open it and tap Start in Telegram. Alerts go to that chat.
- `alert_url`: open it to pick Telegram, email or browser push instead. No account or passkey needed. Both links
  are in the response until a channel is on.
- `account.token`: shown only once. Save it.

Opening `alert_url` does not claim the account. Unclaimed accounts are deleted after 14 days, with their checks and
alert channels (one in use with a channel on gets 14 more days at a time). To keep it, call `POST /v1/agent/claim` with the token and open the `claim_url` it returns (valid
10 minutes):

```sh
curl -fsS -X POST https://heartbell.dev/v1/agent/claim -H "Authorization: Bearer $HEARTBELL_TOKEN"
```

To change a check later, send the same `PUT` with `-H "Authorization: Bearer $HEARTBELL_TOKEN"`. Without it, the
call creates a new account and a new `ping_url`.

## CLI

```sh
export HEARTBELL_PING_URL=https://heartbell.dev/p/<uuid>
npx heartbell run -- ./backup.sh --full
```

`run` sends `/start`, runs the command with its output passed through, then sends `/<exit status>` with the last
1 KB of output, and exits with the command's status. Options: `--no-start`, `--no-output`, `-q`.
The URL can also be the first argument (`heartbell run <ping_url> -- ...`), but the environment keeps it out of `ps`.

```sh
npx heartbell ping                 # success
npx heartbell ping start
npx heartbell ping fail -m "disk full"
npx heartbell ping 3               # exit status
```

## Library

```js
import { ping, wrap } from "heartbell";

const url = process.env.HEARTBELL_PING_URL;

await ping(url);                              // success
await ping(url, { start: true });
await ping(url, { fail: true, body: "disk full" });
await ping(url, { status: 3 });               // exit status, 0 = success

// /start, then success, or /fail with the error message (rethrown)
const rows = await wrap(url, () => exportRows());
```

`ping` resolves to `true` when Heartbell accepted the ping and `false` when it could not be delivered after retries;
it never rejects for delivery problems, so monitoring cannot break your job. Options: `timeout` (ms, default 10000),
`retries` (default 3), `retryDelay`, `fetch`.

## License

MIT
