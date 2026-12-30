// heartbell init: create (or update) a check, keep the account token in a 0600 config file,
// and print what a human needs: the alert link first, then a crontab line.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_BASE = "https://heartbell.dev";
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const MIN_S = 60;
const MAX_S = 366 * 86400;

export class InitError extends Error {
  constructor(message, code = 2) {
    super(message);
    this.exitCode = code;
  }
}

/**
 * "30s|5m|1h|1d|1w", ISO 8601 ("PT30M", "P1D") or plain seconds -> { iso, seconds }.
 * Returns null when it is not a duration.
 */
export function parseDuration(raw) {
  const s = String(raw ?? "").trim();
  let m = /^(\d+)(s|m|h|d|w)?$/i.exec(s);
  if (m) {
    const n = Number(m[1]);
    const unit = (m[2] || "s").toLowerCase();
    const seconds = n * { s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[unit];
    const iso = unit === "s" ? `PT${n}S` : unit === "m" ? `PT${n}M` : unit === "h" ? `PT${n}H` : unit === "d" ? `P${n}D` : `P${n * 7}D`;
    return { iso, seconds };
  }
  m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(s);
  if (m && s.length > 1 && !/T$/i.test(s)) {
    const [w, d, h, mi, se] = m.slice(1).map((x) => Number(x || 0));
    return { iso: s.toUpperCase(), seconds: w * 604800 + d * 86400 + h * 3600 + mi * 60 + se };
  }
  return null;
}

/** A crontab schedule for an interval, or null when cron cannot express it exactly. */
export function cronSchedule(seconds) {
  if (seconds % 60) return null;
  const min = seconds / 60;
  if (min < 60) return 60 % min === 0 ? (min === 1 ? "* * * * *" : `*/${min} * * * *`) : null;
  if (min % 60) return null;
  const h = min / 60;
  if (h < 24) return 24 % h === 0 ? (h === 1 ? "0 * * * *" : `0 */${h} * * *`) : null;
  if (h === 24) return "0 3 * * *";
  if (h === 168) return "0 3 * * 1";
  return null;
}

const SAFE_ARG = /^[A-Za-z0-9_@%+=:,./-]+$/;
export const shellQuote = (a) => (SAFE_ARG.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`);

/**
 * The job's command, wrapped by `heartbell run`. cron's PATH is /usr/bin:/bin, where npx and node (nvm, Homebrew)
 * usually are not, so npx is absolute and its folder goes first in PATH (npx starts with #!/usr/bin/env node).
 * A relative command (./backup.sh) becomes absolute: cron runs from the home folder.
 */
export function jobCommand(pingUrl, command, npx, cwd = process.cwd()) {
  const argv = command.slice();
  if (argv.length && /^\.\.?\//.test(argv[0])) argv[0] = path.resolve(cwd, argv[0]);
  const cmd = argv.length ? argv.map(shellQuote).join(" ") : "<your command>";
  const binDir = path.dirname(npx);
  return `HEARTBELL_PING_URL=${pingUrl} PATH=${shellQuote(binDir + ":/usr/bin:/bin")} ${shellQuote(npx)} -y heartbell run -- ${cmd}`;
}

/** Lines to paste in crontab -e. `%` is special in crontab, so it is escaped. */
export function cronLines({ every, everyLabel, cron, pingUrl, command, npx, cwd }) {
  const job = jobCommand(pingUrl, command, npx, cwd).replace(/%/g, "\\%");
  if (cron) return [`${cron} ${job}`];
  const sched = cronSchedule(every);
  if (!sched) return [`# every ${everyLabel} has no exact cron schedule: run this from your scheduler every ${everyLabel}`, job];
  const lines = [`${sched} ${job}`];
  if (every === 86400 || every === 604800) lines.unshift("# runs at 03:00: pick the hour");
  return lines;
}

/** The machine's IANA time zone (what cron uses), or "UTC". */
export const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/**
 * True when two time zones keep the same clock all year (UTC = Etc/UTC). An unknown name counts as different.
 * Checked at 24 instants over the next year, so a DST mismatch shows up too.
 */
export function sameClock(a, b, now = Date.now()) {
  if (a === b) return true;
  try {
    const fmt = (tz) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    const fa = fmt(a);
    const fb = fmt(b);
    for (let i = 0; i < 24; i++) {
      const t = new Date(now + i * 15.25 * 86400e3);
      if (fa.format(t) !== fb.format(t)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function configPath(env = process.env, platform = process.platform) {
  if (env.XDG_CONFIG_HOME) return path.join(env.XDG_CONFIG_HOME, "heartbell", "config.json");
  if (platform === "win32" && env.APPDATA) return path.join(env.APPDATA, "heartbell", "config.json");
  return path.join(os.homedir(), ".config", "heartbell", "config.json");
}

const tilde = (p) => {
  const home = os.homedir();
  return home && p.startsWith(home + path.sep) ? "~" + p.slice(home.length) : p;
};

/** Reads the config. Missing -> {}. Corrupt -> InitError (never overwritten). Too open -> chmod 600 + warning. */
export function readConfig(file, warn) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return {};
    throw new InitError(`cannot read ${tilde(file)} (${e.code}): fix or delete it`);
  }
  if (process.platform !== "win32") {
    const mode = fs.statSync(file).mode & 0o777;
    if (mode & 0o077) {
      fs.chmodSync(file, 0o600);
      warn(`${tilde(file)} was readable by others; changed it to 600`);
    }
  }
  try {
    const c = JSON.parse(text);
    if (!c || typeof c !== "object" || Array.isArray(c)) throw new Error("not an object");
    return c;
  } catch {
    throw new InitError(`${tilde(file)} is not valid JSON: fix or delete it`);
  }
}

function ensureWritableDir(file) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const probe = path.join(dir, `.probe-${process.pid}`);
  fs.writeFileSync(probe, "", { mode: 0o600 });
  fs.unlinkSync(probe);
}

export function writeConfig(file, config) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.config.json.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

const USAGE_INIT = `heartbell init <name> (--every <30m|1h|1d|PT30M> | --cron "<expr>" [--tz <IANA>]) [--grace <dur>]
               [--account <name>] [--new-account] [--json] [-- <command...>]`;

export function parseInitArgs(argv, env = process.env) {
  const sep = argv.indexOf("--");
  const command = sep === -1 ? [] : argv.slice(sep + 1);
  const args = sep === -1 ? argv.slice() : argv.slice(0, sep);
  const o = { name: undefined, every: undefined, cron: undefined, tz: undefined, grace: undefined, account: env.HEARTBELL_ACCOUNT_NAME || undefined, json: false, newAccount: false, command };
  const valued = { "--every": "every", "--cron": "cron", "--tz": "tz", "--grace": "grace", "--account": "account" };
  while (args.length) {
    let a = args.shift();
    let v;
    const eq = a.indexOf("=");
    if (a.startsWith("--") && eq > 0) [a, v] = [a.slice(0, eq), a.slice(eq + 1)];
    if (valued[a]) {
      v ??= args.shift();
      if (v === undefined || v === "") throw new InitError(`${a} needs a value\n\n${USAGE_INIT}`);
      o[valued[a]] = v;
    } else if (a === "--json") o.json = true;
    else if (a === "--new-account") o.newAccount = true;
    else if (!a.startsWith("-") && o.name === undefined) o.name = a;
    else throw new InitError(`unknown argument for init: ${a}\n\n${USAGE_INIT}`);
  }
  if (!o.name) throw new InitError(`missing the check name\n\n${USAGE_INIT}`);
  if (!NAME_RE.test(o.name)) throw new InitError("the check name must start with a letter or digit and use only letters, digits, '.', '_' or '-' (up to 100)");
  if (!o.every === !o.cron) throw new InitError(`pass exactly one of --every or --cron\n\n${USAGE_INIT}`);
  if (o.tz && !o.cron) throw new InitError("--tz only goes with --cron");
  if (o.every) {
    const d = parseDuration(o.every);
    if (!d) throw new InitError(`--every ${o.every} is not a duration: use 30m, 1h, 1d or ISO 8601 like PT30M`);
    if (d.seconds < MIN_S || d.seconds > MAX_S) throw new InitError("--every must be between 1m and 366d");
    o.everyIso = d.iso;
    o.everySeconds = d.seconds;
  }
  if (o.cron) {
    if (o.cron.trim().split(/\s+/).length !== 5) throw new InitError('--cron needs 5 fields, like "0 3 * * *"');
    o.cron = o.cron.trim().replace(/\s+/g, " ");
    o.tzGiven = !!o.tz;
    o.tz ??= localTimeZone();
  }
  if (o.grace) {
    const d = parseDuration(o.grace);
    if (!d) throw new InitError(`--grace ${o.grace} is not a duration: use 10m, 1h or ISO 8601 like PT10M`);
    o.graceIso = d.iso;
  }
  if (o.account !== undefined && (o.account.length < 1 || o.account.length > 40)) throw new InitError("--account must be 1-40 characters");
  return o;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(base, method, route, { token, body, ua, retryMs }) {
  const headers = { "user-agent": ua, accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers["content-type"] = "application/json";
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(base + route, { method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    } catch {
      res = null;
    }
    if (res && res.status < 500) {
      let json = {};
      try { json = await res.json(); } catch { /* not JSON */ }
      return { status: res.status, json, headers: res.headers };
    }
    if (attempt >= 2) throw new InitError(`could not reach ${new URL(base).host}${res ? ` (HTTP ${res.status})` : ""}; nothing was saved`, 1);
    await sleep(retryMs * 2 ** attempt);
  }
}

function apiError(r, { hadToken, fromEnv, file }) {
  const e = r.json?.error ?? {};
  const msg = e.message || `HTTP ${r.status}`;
  if (r.status === 400) return new InitError(msg, 2);
  if (r.status === 401) {
    if (fromEnv) return new InitError(`HEARTBELL_TOKEN was rejected (${msg})`, 3);
    return new InitError(`the saved token was rejected (${msg}) Run with --new-account to start a new account; the old config is kept as ${tilde(file)}.bak`, 3);
  }
  if (r.status === 402) return new InitError([msg, e.next_step].filter(Boolean).join(" "), 4);
  if (r.status === 429) {
    const after = Number(e.retry_after ?? r.headers?.get?.("retry-after")) || 60;
    const mins = Math.max(1, Math.ceil(after / 60));
    if (!hadToken)
      return new InitError(`Heartbell allows 5 new accounts per hour per IP. Retry in ${mins} min, or reuse an account: HEARTBELL_TOKEN=<token> npx heartbell init ...`, 75);
    return new InitError(`${msg} Retry in ${mins} min.`, 75);
  }
  return new InitError(msg, 1);
}

/**
 * Runs `heartbell init`. Returns the exit code; output goes through `out` (stdout) and `err` (stderr).
 * The account token is never written to stdout.
 */
export async function cmdInit(argv, { env = process.env, out, err, version = "0", npx } = {}) {
  const o = parseInitArgs(argv, env);
  const base = (env.HEARTBELL_URL || DEFAULT_BASE).replace(/\/+$/, "");
  const ua = `heartbell-cli/${version}`;
  const retryMs = Number(env.HEARTBELL_RETRY_DELAY_MS) || 500;
  const file = configPath(env);
  const warn = (m) => err(`heartbell: ${m}\n`);
  npx ??= path.join(path.dirname(process.execPath), process.platform === "win32" ? "npx.cmd" : "npx");

  let config = readConfig(file, warn);
  const fromEnv = !!env.HEARTBELL_TOKEN;
  if (o.newAccount && !fromEnv && Object.keys(config).length) {
    fs.copyFileSync(file, file + ".bak");
    fs.chmodSync(file + ".bak", 0o600);
    config = {};
  }
  if (!fromEnv && config.token && config.base && config.base !== base)
    throw new InitError(`${tilde(file)} holds an account for ${config.base}, not ${base}. Run with --new-account to replace it (kept as config.json.bak).`);
  let token = fromEnv ? env.HEARTBELL_TOKEN : config.token;

  // No token: a new account will be made. Fail before that if the token could not be saved.
  if (!token) {
    try {
      ensureWritableDir(file);
    } catch (e) {
      throw new InitError(`cannot write ${tilde(path.dirname(file))} (${e.code || e.message}); nothing was created. Set XDG_CONFIG_HOME to a writable folder.`, 2);
    }
  }

  const route = `/v1/checks/${encodeURIComponent(o.name)}`;
  const ctx = { hadToken: !!token, fromEnv, file };
  let before = null;
  if (token) {
    const g = await api(base, "GET", route, { token, ua, retryMs });
    if (g.status === 200) before = g.json;
    else if (g.status !== 404) throw apiError(g, ctx);
  }

  const body = { ping: false };
  if (o.everyIso) body.every = o.everyIso;
  if (o.cron) Object.assign(body, { cron: o.cron, tz: o.tz });
  if (o.graceIso) body.grace = o.graceIso;
  if (o.account !== undefined) body.account_name = o.account;
  const put = () => api(base, "PUT", `${route}?ref=cli-init`, { token, body, ua, retryMs });
  let r = await put();
  if (r.status === 429 && token) {
    const after = Number(r.json?.error?.retry_after ?? r.headers.get("retry-after")) || 0;
    if (after > 0 && after <= 10) {
      await sleep(after * 1000);
      r = await put();
    }
  }
  if (r.status !== 200 && r.status !== 201) throw apiError(r, ctx);

  const res = r.json;
  const account = res.account ?? {};
  const newToken = r.headers.get("heartbell-token") || account.token;
  let saved = false;
  if (!fromEnv) {
    const next = {
      ...config,
      base,
      token: newToken || token,
      account_id: account.id ?? config.account_id,
      account_name: account.name ?? config.account_name,
      saved_at: new Date().toISOString(),
      checks: { ...(config.checks ?? {}), [o.name]: { ping_url: res.ping_url, ...(o.cron ? { cron: o.cron, tz: o.tz } : { every: o.everyIso }) } },
    };
    try {
      writeConfig(file, next);
      saved = true;
    } catch (e) {
      if (newToken)
        err(`heartbell: could not save ${tilde(file)} (${e.code || e.message}). Account token, save this now, it is shown only once:\n${newToken}\n`);
      else warn(`could not update ${tilde(file)} (${e.code || e.message})`);
    }
  }

  const everyLabel = o.every && /^\d+[smhdw]$/i.test(o.every) ? o.every.toLowerCase() : o.everyIso;
  const lines = cronLines({ every: o.everySeconds, everyLabel, cron: o.cron, pingUrl: res.ping_url, command: o.command, npx });
  const alertsTo = Array.isArray(res.alerts_to) ? res.alerts_to : ["inbox"];
  // cron runs the line in the machine's time zone; the check expects --tz. CRON_TZ is not added: most crons ignore it.
  const localTz = localTimeZone();
  const tzWarning = o.cron && o.tzGiven && !sameClock(o.tz, localTz)
    ? `Time zones differ: this machine's cron runs in ${localTz}, but the check expects "${o.cron}" in ${o.tz}. If cron runs here, write the schedule in ${localTz} time and run init again with --tz ${localTz}, or the check will go down.`
    : null;

  if (o.json) {
    out(JSON.stringify({
      check_name: o.name,
      ping_url: res.ping_url,
      alert_url: res.alert_url ?? null,
      telegram_url: res.telegram_url ?? null,
      alerts_to: alertsTo,
      account_id: account.id ?? null,
      config_path: saved ? file : null,
      cron_line: lines.filter((l) => !l.startsWith("#")).join("\n"),
      ...(tzWarning ? { warning: tzWarning } : {}),
    }, null, 2) + "\n");
    if (tzWarning) warn(tzWarning);
    return 0;
  }

  const schedule = o.cron ? `cron "${o.cron}" ${o.tz}` : `every ${everyLabel}`;
  const where = fromEnv ? "using HEARTBELL_TOKEN" : saved ? `token saved in ${tilde(file)}` : "token not saved";
  const state = !before
    ? "ready"
    : (o.cron ? before.cron === o.cron && before.tz === o.tz : before.every === o.everyIso)
      ? "already set up"
      : `updated (was ${before.cron ? `cron "${before.cron}"` : `every ${before.every}`}); ping URL unchanged, existing cron lines keep working`;
  const acc = account.name ? `, account "${account.name}"` : "";
  const p = [`heartbell: check "${o.name}" ${state} (${schedule}${acc}, ${where})`];
  if (newToken) p.push("New account. On another machine, reuse it with HEARTBELL_TOKEN (the token is in the config file).");
  p.push("");

  let step = 1;
  const channels = alertsTo.filter((c) => c !== "inbox");
  if (channels.length) p.push(`Alerts go to: ${channels.join(", ")}`, "");
  else if (res.alert_url || res.telegram_url) {
    p.push(`${step++}. Get alerted (no one is alerted yet). Open on your phone:`);
    if (res.telegram_url) p.push(`   ${res.telegram_url}   (Telegram: tap Start)`);
    if (res.alert_url) p.push(`   ${res.telegram_url ? "or " : ""}${res.alert_url}   (Telegram, email or push)`);
    p.push("");
  } else if (!account.anonymous) {
    p.push(`${step++}. Get alerted (no one is alerted yet): turn on Telegram, email or push at ${base}/h`, "");
  }

  p.push(`${step++}. Add to crontab (crontab -e):`);
  for (const l of lines) p.push(`   ${l}`);
  if (tzWarning) p.push("", `!! ${tzWarning}`);
  p.push("", `Ping URL (keep it secret): ${res.ping_url}`);
  if (o.cron) p.push("The check is watching now: if no ping arrives by the next scheduled run plus grace, it goes down.");
  else p.push("The check starts watching at its first ping.");
  if (account.anonymous)
    p.push(`Before a claim, this account is free. It is deleted after 14 days unless it is still in use with an alert channel on. Opening the alert link does not claim it. To keep it: POST ${base}/v1/agent/claim with the saved token.`);
  out(p.join("\n") + "\n");
  return 0;
}
