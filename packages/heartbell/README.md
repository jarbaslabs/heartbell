# heartbell

Ping [Heartbell](https://heartbell.dev) checks from Node and wrap any command with start, success and failure
reports. Zero dependencies, Node 18+.

Create a check first (over MCP, or `curl -X PUT https://heartbell.dev/v1/checks/<name> -H 'content-type: application/json' -d '{"every":"P1D"}'`)
and use its `ping_url`. Treat the ping URL as a secret.

Not published on npm yet: do not install a `heartbell` package from npm. Run it from a clone of this repository
(`node bin/heartbell.js` in this folder), as below.

## CLI

```sh
export HEARTBELL_PING_URL=https://heartbell.dev/p/<uuid>
node bin/heartbell.js run -- ./backup.sh --full
```

`run` sends `/start`, runs the command with its output passed through, then sends `/<exit status>` with the last
1 KB of output, and exits with the command's status. Options: `--no-start`, `--no-output`, `-q`.
The URL can also be the first argument (`heartbell run <ping_url> -- ...`), but the environment keeps it out of `ps`.

```sh
node bin/heartbell.js ping                 # success
node bin/heartbell.js ping start
node bin/heartbell.js ping fail -m "disk full"
node bin/heartbell.js ping 3               # exit status
```

## Library

```js
import { ping, wrap } from "./packages/heartbell/index.js"; // the path in a clone of this repository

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
