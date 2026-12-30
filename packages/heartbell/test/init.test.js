import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fakeServer } from "../test-support/fake-server.js";
import { parseDuration, cronSchedule, cronLines, configPath, sameClock } from "../bin/init.js";

const CLI = fileURLToPath(new URL("../bin/heartbell.js", import.meta.url));
const TOKEN = "hb_tok_SECRET_123";
const PING = "http://fake/p/11111111-2222-3333-4444-555555555555";

function run(args, env) {
  return new Promise((resolve) => {
    const env2 = { ...process.env, HEARTBELL_RETRY_DELAY_MS: "1", ...env };
    for (const k of ["HEARTBELL_TOKEN", "HEARTBELL_ACCOUNT_NAME", "HEARTBELL_PING_URL"]) if (!(k in env)) delete env2[k];
    const p = spawn(process.execPath, [CLI, ...args], { env: env2 });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (c) => (stdout += c));
    p.stderr.on("data", (c) => (stderr += c));
    p.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hb-init-"));
const cfgFile = (dir) => path.join(dir, "heartbell", "config.json");

/** Emulates PUT/GET /v1/checks/<name>: no token makes an account (token in header and body); a known token reuses it. */
function api({ channels = [], anonymous = true, accounts = { n: 0 } } = {}) {
  const checks = new Map();
  return (r) => {
    const auth = r.headers.authorization;
    if (auth && auth !== `Bearer ${TOKEN}`) return { status: 401, json: { error: { code: "unauthorized", message: "Unknown or revoked token." } } };
    const name = decodeURIComponent(r.path.split("?")[0].split("/").pop());
    if (r.method === "GET") {
      const c = checks.get(name);
      return c ? { json: c } : { status: 404, json: { error: { code: "not_found", message: "No such check." } } };
    }
    const body = JSON.parse(r.body);
    const check = { name, state: "new", every: body.every ?? null, cron: body.cron ?? null, tz: body.tz ?? "UTC", alerts_to: ["inbox", ...channels], ping_url: PING };
    checks.set(name, check);
    const account = { id: "acc_test", name: body.account_name ?? "Swift Yarrow", anonymous };
    const link = channels.length ? {} : anonymous ? { alert_url: "http://fake/alerts#x", telegram_url: "https://t.me/hb_bot?start=x" } : {};
    if (!auth) {
      accounts.n++;
      return { headers: { "heartbell-token": TOKEN }, json: { ...link, ...check, account: { ...account, token: TOKEN } } };
    }
    return { json: { ...link, ...check, account } };
  };
}

test("duration parsing and cron schedules", () => {
  assert.deepEqual(parseDuration("30m"), { iso: "PT30M", seconds: 1800 });
  assert.deepEqual(parseDuration("1d"), { iso: "P1D", seconds: 86400 });
  assert.deepEqual(parseDuration("1w"), { iso: "P7D", seconds: 604800 });
  assert.deepEqual(parseDuration("PT1H30M"), { iso: "PT1H30M", seconds: 5400 });
  assert.equal(parseDuration("90").seconds, 90);
  assert.equal(parseDuration("30x"), null);
  assert.equal(parseDuration("PT"), null);
  assert.equal(cronSchedule(300), "*/5 * * * *");
  assert.equal(cronSchedule(3600), "0 * * * *");
  assert.equal(cronSchedule(6 * 3600), "0 */6 * * *");
  assert.equal(cronSchedule(86400), "0 3 * * *");
  assert.equal(cronSchedule(45 * 60), null);
  const l45 = cronLines({ every: 2700, everyLabel: "45m", pingUrl: PING, command: [], npx: "/usr/local/bin/npx" });
  assert.match(l45[0], /^# every 45m has no exact cron schedule/);
  const l1d = cronLines({ every: 86400, everyLabel: "1d", pingUrl: PING, command: ["./backup.sh", "a b", "50%"], npx: "/opt/n/npx", cwd: "/srv/job" });
  assert.deepEqual(l1d, ["# runs at 03:00: pick the hour", `0 3 * * * HEARTBELL_PING_URL=${PING} PATH=/opt/n:/usr/bin:/bin /opt/n/npx -y heartbell run -- /srv/job/backup.sh 'a b' 50\\%`]);
  assert.equal(configPath({ XDG_CONFIG_HOME: "/x" }), path.join("/x", "heartbell", "config.json"));
});

test("init: new account, token saved 0600 and never on stdout, alert link first, cron line", async () => {
  const accounts = { n: 0 };
  const s = await fakeServer(api({ accounts }));
  const dir = tmp();
  try {
    const r = await run(["init", "backup", "--every", "30m", "--account", "hb-lab-test", "--", "./backup.sh"], { XDG_CONFIG_HOME: dir, HEARTBELL_URL: s.base });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN));
    const put = s.requests.find((q) => q.method === "PUT");
    assert.equal(put.path, "/v1/checks/backup?ref=cli-init");
    assert.deepEqual(JSON.parse(put.body), { ping: false, every: "PT30M", account_name: "hb-lab-test" });
    assert.match(put.headers["user-agent"], /^heartbell-cli\/\d+\.\d+\.\d+$/);
    assert.equal(put.headers.authorization, undefined);
    assert.equal(fs.statSync(cfgFile(dir)).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(cfgFile(dir))).mode & 0o777, 0o700);
    const cfg = JSON.parse(fs.readFileSync(cfgFile(dir), "utf8"));
    assert.equal(cfg.token, TOKEN);
    assert.equal(cfg.base, s.base);
    assert.equal(cfg.checks.backup.ping_url, PING);
    assert.match(r.stdout, /check "backup" ready \(every 30m, account "hb-lab-test", token saved in /);
    assert.ok(r.stdout.indexOf("t.me/hb_bot") < r.stdout.indexOf("crontab -e"), "alert link comes before the cron line");
    assert.match(r.stdout, /\*\/30 \* \* \* \* HEARTBELL_PING_URL=http:\/\/fake\/p\/\S+ PATH=\S+:\/usr\/bin:\/bin \S*npx -y heartbell run -- \/\S*\/backup\.sh/);
    assert.ok(r.stdout.includes("It is deleted after 14 days unless it is still in use with an alert channel on."), "same sentence as the home page");
    assert.match(r.stdout, /starts watching at its first ping/);
    assert.match(r.stdout, /POST .*\/v1\/agent\/claim/);
    assert.doesNotMatch(r.stdout, /soon/);
    assert.equal(accounts.n, 1);

    // Again: same account (Bearer), same ping URL, no new account.
    const r2 = await run(["init", "backup", "--every", "30m"], { XDG_CONFIG_HOME: dir, HEARTBELL_URL: s.base });
    assert.equal(r2.code, 0, r2.stderr);
    assert.equal(accounts.n, 1);
    assert.ok(s.requests.slice(1).every((q) => q.headers.authorization === `Bearer ${TOKEN}`));
    assert.match(r2.stdout, /already set up/);
    assert.ok(r2.stdout.includes(PING));
    assert.ok(!r2.stdout.includes(TOKEN));

    // A different interval: updated, ping URL unchanged.
    const r3 = await run(["init", "backup", "--every", "1h"], { XDG_CONFIG_HOME: dir, HEARTBELL_URL: s.base });
    assert.match(r3.stdout, /updated \(was every PT30M\); ping URL unchanged/);
    assert.match(r3.stdout, /0 \* \* \* \* HEARTBELL_PING_URL/);
  } finally {
    await s.close();
  }
});

test("init: a too-open config is fixed to 600", async () => {
  const s = await fakeServer(api());
  const dir = tmp();
  try {
    fs.mkdirSync(path.dirname(cfgFile(dir)), { recursive: true });
    fs.writeFileSync(cfgFile(dir), JSON.stringify({ base: s.base, token: TOKEN }), { mode: 0o644 });
    fs.chmodSync(cfgFile(dir), 0o644);
    const r = await run(["init", "job", "--every", "5m"], { XDG_CONFIG_HOME: dir, HEARTBELL_URL: s.base });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /changed it to 600/);
    assert.equal(fs.statSync(cfgFile(dir)).mode & 0o777, 0o600);
  } finally {
    await s.close();
  }
});

test("init: --json for agents, without the token", async () => {
  const s = await fakeServer(api());
  const dir = tmp();
  try {
    const r = await run(["init", "job", "--cron", "0 3 * * *", "--tz", "America/Sao_Paulo", "--json"], { XDG_CONFIG_HOME: dir, HEARTBELL_URL: s.base, TZ: "America/Sao_Paulo" });
    assert.equal(r.code, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.warning, undefined);
    assert.equal(j.ping_url, PING);
    assert.equal(j.telegram_url, "https://t.me/hb_bot?start=x");
    assert.equal(j.config_path, cfgFile(dir));
    assert.match(j.cron_line, /^0 3 \* \* \* HEARTBELL_PING_URL=/);
    assert.ok(!r.stdout.includes(TOKEN));
    assert.deepEqual(JSON.parse(s.requests[0].body), { ping: false, cron: "0 3 * * *", tz: "America/Sao_Paulo" });
  } finally {
    await s.close();
  }
});

test("init: --cron says the check is watching from now, not from the first ping", async () => {
  const s = await fakeServer(api());
  try {
    const r = await run(["init", "job", "--cron", "0 3 * * *"], { XDG_CONFIG_HOME: tmp(), HEARTBELL_URL: s.base });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /watching now: if no ping arrives by the next scheduled run plus grace, it goes down/);
    assert.doesNotMatch(r.stdout, /first ping/);
    assert.ok(r.stdout.includes("It is deleted after 14 days unless it is still in use with an alert channel on."));
  } finally {
    await s.close();
  }
});

test("init: --tz different from the machine's time zone is warned about, without CRON_TZ in the line", async () => {
  assert.equal(sameClock("UTC", "Etc/UTC"), true);
  assert.equal(sameClock("America/Sao_Paulo", "America/Sao_Paulo"), true);
  assert.equal(sameClock("Europe/Lisbon", "Europe/London"), true);
  assert.equal(sameClock("Europe/Lisbon", "UTC"), false); // summer time
  assert.equal(sameClock("America/Sao_Paulo", "Not/AZone"), false);
  const s = await fakeServer(api());
  try {
    const args = ["init", "job", "--cron", "0 3 * * *", "--tz", "America/Sao_Paulo"];
    const r = await run(args, { XDG_CONFIG_HOME: tmp(), HEARTBELL_URL: s.base, TZ: "Europe/Lisbon" });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.includes(`this machine's cron runs in Europe/Lisbon, but the check expects "0 3 * * *" in America/Sao_Paulo`));
    assert.match(r.stdout, /--tz Europe\/Lisbon, or the check will go down/);
    assert.doesNotMatch(r.stdout, /CRON_TZ/);
    assert.match(r.stdout, /\n   0 3 \* \* \* HEARTBELL_PING_URL=/);

    const j = await run([...args, "--json"], { XDG_CONFIG_HOME: tmp(), HEARTBELL_URL: s.base, TZ: "Europe/Lisbon" });
    assert.equal(j.code, 0, j.stderr);
    assert.match(JSON.parse(j.stdout).warning, /Time zones differ/);
    assert.match(j.stderr, /heartbell: Time zones differ/);

    const same = await run(["init", "job2", "--cron", "0 3 * * *", "--tz", "UTC"], { XDG_CONFIG_HOME: tmp(), HEARTBELL_URL: s.base, TZ: "Etc/UTC" });
    assert.equal(same.code, 0, same.stderr);
    assert.doesNotMatch(same.stdout + same.stderr, /Time zones differ/);

    const noTz = await run(["init", "job3", "--cron", "0 3 * * *"], { XDG_CONFIG_HOME: tmp(), HEARTBELL_URL: s.base, TZ: "Asia/Tokyo" });
    assert.equal(noTz.code, 0, noTz.stderr);
    assert.doesNotMatch(noTz.stdout + noTz.stderr, /Time zones differ/);
    assert.equal(JSON.parse(s.requests.at(-1).body).tz, "Asia/Tokyo");
  } finally {
    await s.close();
  }
});

test("init: a channel already on says where alerts go, without the alert link", async () => {
  const s = await fakeServer(api({ channels: ["telegram"] }));
  try {
    const r = await run(["init", "job", "--every", "1d"], { XDG_CONFIG_HOME: tmp(), HEARTBELL_URL: s.base });
    assert.match(r.stdout, /Alerts go to: telegram/);
    assert.doesNotMatch(r.stdout, /Get alerted/);
  } finally {
    await s.close();
  }
});

test("init: 429 on a new account saves nothing and exits 75", async () => {
  const s = await fakeServer(() => ({ status: 429, headers: { "retry-after": "1876" }, json: { error: { code: "rate_limited", message: "5 new accounts per hour from one IP.", retry_after: 1876 } } }));
  const dir = tmp();
  try {
    const r = await run(["init", "job", "--every", "30m"], { XDG_CONFIG_HOME: dir, HEARTBELL_URL: s.base });
    assert.equal(r.code, 75);
    assert.match(r.stderr, /5 new accounts per hour per IP\. Retry in 32 min, or reuse an account: HEARTBELL_TOKEN=/);
    assert.equal(fs.existsSync(cfgFile(dir)), false);
    assert.equal(s.requests.length, 1);
  } finally {
    await s.close();
  }
});

test("init: a rejected saved token does not make a new account; --new-account does, keeping a .bak", async () => {
  const accounts = { n: 0 };
  const s = await fakeServer(api({ accounts }));
  const dir = tmp();
  try {
    fs.mkdirSync(path.dirname(cfgFile(dir)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(cfgFile(dir), JSON.stringify({ base: s.base, token: "hb_old_revoked" }), { mode: 0o600 });
    const r = await run(["init", "job", "--every", "30m"], { XDG_CONFIG_HOME: dir, HEARTBELL_URL: s.base });
    assert.equal(r.code, 3);
    assert.match(r.stderr, /saved token was rejected \(Unknown or revoked token\.\).*--new-account/);
    assert.equal(accounts.n, 0);
    assert.ok(s.requests.every((q) => q.headers.authorization));

    const r2 = await run(["init", "job", "--every", "30m", "--new-account"], { XDG_CONFIG_HOME: dir, HEARTBELL_URL: s.base });
    assert.equal(r2.code, 0, r2.stderr);
    assert.equal(accounts.n, 1);
    assert.equal(JSON.parse(fs.readFileSync(cfgFile(dir) + ".bak", "utf8")).token, "hb_old_revoked");
    assert.equal(JSON.parse(fs.readFileSync(cfgFile(dir), "utf8")).token, TOKEN);
  } finally {
    await s.close();
  }
});

test("init: HEARTBELL_TOKEN wins and is not written to disk", async () => {
  const s = await fakeServer(api());
  const dir = tmp();
  try {
    const r = await run(["init", "job", "--every", "30m"], { XDG_CONFIG_HOME: dir, HEARTBELL_URL: s.base, HEARTBELL_TOKEN: TOKEN });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(s.requests.every((q) => q.headers.authorization === `Bearer ${TOKEN}`));
    assert.match(r.stdout, /using HEARTBELL_TOKEN/);
    assert.equal(fs.existsSync(cfgFile(dir)), false);
  } finally {
    await s.close();
  }
});

test("init: bad input fails before any request; corrupt config is never overwritten", async () => {
  const s = await fakeServer(api());
  const dir = tmp();
  try {
    const env = { XDG_CONFIG_HOME: dir, HEARTBELL_URL: s.base };
    for (const args of [["init"], ["init", "bad name", "--every", "30m"], ["init", "j", "--every", "30x"], ["init", "j", "--every", "30s"],
      ["init", "j", "--every", "400d"], ["init", "j", "--every", "1h", "--cron", "0 * * * *"], ["init", "j"]]) {
      assert.equal((await run(args, env)).code, 2, args.join(" "));
    }
    fs.mkdirSync(path.dirname(cfgFile(dir)), { recursive: true });
    fs.writeFileSync(cfgFile(dir), "{not json", { mode: 0o600 });
    const r = await run(["init", "j", "--every", "1h"], env);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /fix or delete/);
    assert.equal(fs.readFileSync(cfgFile(dir), "utf8"), "{not json");
    assert.equal(s.requests.length, 0);
  } finally {
    await s.close();
  }
});

test("init: 402 limit shows message and next step; 5xx retries then gives up without saving", async () => {
  const s = await fakeServer(() => ({ status: 402, json: { error: { code: "limit_reached", message: "10 checks on this plan.", next_step: "Claim the account." } } }));
  const dir = tmp();
  try {
    const r = await run(["init", "j", "--every", "1h"], { XDG_CONFIG_HOME: dir, HEARTBELL_URL: s.base });
    assert.equal(r.code, 4);
    assert.match(r.stderr, /10 checks on this plan\. Claim the account\./);
  } finally {
    await s.close();
  }
  const s2 = await fakeServer(() => 503);
  try {
    const r = await run(["init", "j", "--every", "1h"], { XDG_CONFIG_HOME: dir, HEARTBELL_URL: s2.base });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /could not reach .*nothing was saved/);
    assert.equal(s2.requests.length, 3);
    assert.equal(fs.existsSync(cfgFile(dir)), false);
  } finally {
    await s2.close();
  }
});

test("version comes from package.json; bare heartbell lists init first", async () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal((await run(["--version"], {})).stdout.trim(), pkg.version);
  const r = await run([], {});
  assert.equal(r.code, 0);
  assert.match(r.stdout, /^Usage:\n {2}heartbell init /);
});
