#!/usr/bin/env node
// heartbell CLI: wrap a command and report start, then success or its exit status, to a Heartbell check.
import { spawn } from "node:child_process";
import { constants } from "node:os";
import { readFileSync } from "node:fs";
import { ping, normalizeUrl } from "../index.js";
import { cmdInit, InitError } from "./init.js";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const USAGE = `Usage:
  heartbell init <name> (--every <30m|1h|1d> | --cron "<expr>" [--tz <zone>]) [--grace <dur>] [-- <command...>]
      Creates the check (and an account the first time), saves the token in ~/.config/heartbell/config.json (600),
      and prints the alert link and a crontab line. Running it again reuses the account and the ping URL.
      Options: --account <name>  --new-account  --json
  heartbell run [<ping_url>] [options] -- <command> [args...]
      Sends /start, runs the command, then /<exit status> with the last 1 KB of its output.
      Exits with the command's exit status.
  heartbell ping [<ping_url>] [success|start|fail|log|<exit status>] [-m <message>]

The ping URL can come from HEARTBELL_PING_URL instead of the command line (better: it stays out of ps).

Options for run:
  --no-start     do not send /start
  --no-output    do not send the command's output with the final ping
  -q, --quiet    do not print Heartbell notes on stderr`;

const PING_URL_RE = /^https?:\/\//i;

function fail(msg, code = 2) {
  process.stderr.write(`heartbell: ${msg}\n`);
  process.exit(code);
}

function takeUrl(args) {
  if (args.length && PING_URL_RE.test(args[0])) return args.shift();
  if (process.env.HEARTBELL_PING_URL) return process.env.HEARTBELL_PING_URL;
  fail("no ping URL: pass the check's ping_url or set HEARTBELL_PING_URL\n\n" + USAGE);
}

function checkUrl(url) {
  try {
    return normalizeUrl(url);
  } catch (e) {
    fail(e.message.replace(/^heartbell: /, ""));
  }
}

async function cmdPing(args) {
  const url = checkUrl(takeUrl(args));
  let kind = "success";
  let body;
  while (args.length) {
    const a = args.shift();
    if (a === "-m" || a === "--message") body = args.shift() ?? "";
    else if (/^(success|start|fail|log|\d{1,3})$/.test(a)) kind = a;
    else fail(`unknown argument for ping: ${a}\n\n${USAGE}`);
  }
  const opts = { body };
  if (kind === "start" || kind === "fail" || kind === "log") opts[kind] = true;
  else if (kind !== "success") {
    opts.status = Number(kind);
    if (opts.status > 255) fail("exit status must be 0-255");
  }
  const ok = await ping(url, opts);
  if (!ok) fail("the ping could not be delivered", 1);
}

async function cmdRun(args) {
  const sep = args.indexOf("--");
  if (sep === -1) fail("missing -- before the command\n\n" + USAGE);
  const command = args.slice(sep + 1);
  const opts = args.slice(0, sep);
  if (!command.length) fail("no command after --\n\n" + USAGE);
  const url = checkUrl(takeUrl(opts));
  let sendStart = true;
  let sendOutput = true;
  let quiet = false;
  for (const o of opts) {
    if (o === "--no-start") sendStart = false;
    else if (o === "--no-output") sendOutput = false;
    else if (o === "-q" || o === "--quiet") quiet = true;
    else fail(`unknown option for run: ${o}\n\n${USAGE}`);
  }
  const note = (m) => { if (!quiet) process.stderr.write(`heartbell: ${m}\n`); };

  if (sendStart && !(await ping(url, { start: true }))) note("could not send /start (continuing)");

  // Output goes through unchanged; the last 1 KB is kept for the final ping.
  let out = "";
  const keep = (chunk) => {
    out += chunk.toString("utf8");
    if (out.length > 4096) out = out.slice(-2048);
  };
  const child = spawn(command[0], command.slice(1), { stdio: ["inherit", "pipe", "pipe"] });
  child.stdout.on("data", (c) => { process.stdout.write(c); keep(c); });
  child.stderr.on("data", (c) => { process.stderr.write(c); keep(c); });
  const forward = (sig) => () => { try { child.kill(sig); } catch { /* already gone */ } };
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, forward(sig));

  const { code, signal, error } = await new Promise((resolve) => {
    child.on("error", (error) => resolve({ code: null, signal: null, error }));
    child.on("close", (code, signal) => resolve({ code, signal, error: null }));
  });

  let status;
  let message = sendOutput ? out : "";
  if (error) {
    status = error.code === "ENOENT" ? 127 : 126;
    message = `heartbell: could not start ${command[0]}: ${error.code || error.message}`;
  } else if (signal) {
    status = 128 + (constants.signals[signal] ?? 0);
    message = `killed by ${signal}\n${message}`;
  } else {
    status = code ?? 1;
  }
  if (error) process.stderr.write(message + "\n");

  const opts2 = { status: Math.min(status, 255), body: message.slice(-1024) };
  if (!(await ping(url, opts2))) note(`could not report exit status ${status}`);
  process.exit(status);
}

async function runInit(args) {
  try {
    const code = await cmdInit(args, {
      out: (t) => process.stdout.write(t),
      err: (t) => process.stderr.write(t),
      version: VERSION,
    });
    process.exitCode = code;
  } catch (e) {
    if (e instanceof InitError) fail(e.message, e.exitCode);
    fail(`init failed: ${e.message}`, 1);
  }
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === undefined) process.stdout.write(USAGE + "\n");
else if (cmd === "init") await runInit(rest);
else if (cmd === "run") await cmdRun(rest);
else if (cmd === "ping") await cmdPing(rest);
else if (cmd === "-h" || cmd === "--help" || cmd === "help") process.stdout.write(USAGE + "\n");
else if (cmd === "-v" || cmd === "--version") process.stdout.write(VERSION + "\n");
else fail(`unknown command: ${cmd}\n\n${USAGE}`);
