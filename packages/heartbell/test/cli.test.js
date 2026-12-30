import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fakeServer } from "../test-support/fake-server.js";

const CLI = fileURLToPath(new URL("../bin/heartbell.js", import.meta.url));

function run(args, env = {}) {
  return new Promise((resolve) => {
    const env2 = { ...process.env, ...env };
    if (!("HEARTBELL_PING_URL" in env)) delete env2.HEARTBELL_PING_URL;
    const p = spawn(process.execPath, [CLI, ...args], { env: env2 });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (c) => (stdout += c));
    p.stderr.on("data", (c) => (stderr += c));
    p.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

const node = (code) => [process.execPath, "-e", code];

test("run: success reports /start then /0 and passes output through", async () => {
  const s = await fakeServer();
  try {
    const r = await run(["run", s.url, "--", ...node("console.log('hello')")]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, "hello\n");
    assert.deepEqual(s.requests.map((q) => q.path), [`/p/${s.uuid}/start`, `/p/${s.uuid}/0`]);
    assert.equal(s.requests[1].body, "hello\n");
  } finally {
    await s.close();
  }
});

test("run: failure reports the exit status and the output tail, and exits with it", async () => {
  const s = await fakeServer();
  try {
    const r = await run(["run", s.url, "--", ...node("console.error('x'.repeat(3000) + 'boom'); process.exit(7)")]);
    assert.equal(r.code, 7);
    assert.equal(s.requests[1].path, `/p/${s.uuid}/7`);
    assert.equal(s.requests[1].body.length, 1024);
    assert.ok(s.requests[1].body.endsWith("boom\n"));
  } finally {
    await s.close();
  }
});

test("run: URL from HEARTBELL_PING_URL, --no-start and --no-output", async () => {
  const s = await fakeServer();
  try {
    const r = await run(["run", "--no-start", "--no-output", "--", ...node("console.log('secret output')")], { HEARTBELL_PING_URL: s.url });
    assert.equal(r.code, 0);
    assert.deepEqual(s.requests.map((q) => [q.path, q.body]), [[`/p/${s.uuid}/0`, ""]]);
  } finally {
    await s.close();
  }
});

test("run: a missing command reports 127", async () => {
  const s = await fakeServer();
  try {
    const r = await run(["run", s.url, "--", "definitely-not-a-command-hb"]);
    assert.equal(r.code, 127);
    assert.equal(s.requests[1].path, `/p/${s.uuid}/127`);
    assert.match(s.requests[1].body, /ENOENT/);
  } finally {
    await s.close();
  }
});

test("run: Heartbell down does not change the exit status, and the URL is never printed", async () => {
  const url = "http://127.0.0.1:1/p/0f9a1b2c-secret";
  const r = await run(["run", url, "--", ...node("process.exit(3)")]);
  assert.equal(r.code, 3);
  assert.ok(!r.stderr.includes("secret") && !r.stdout.includes("secret"));
  assert.match(r.stderr, /could not/);
});

test("run: usage errors", async () => {
  assert.equal((await run(["run", "http://x/p/y", "echo"])).code, 2);
  assert.equal((await run(["run", "--"])).code, 2);
  assert.equal((await run(["run", "--", "true"])).code, 2);
  assert.equal((await run(["nope"])).code, 2);
});

test("ping subcommand", async () => {
  const s = await fakeServer();
  try {
    assert.equal((await run(["ping", s.url])).code, 0);
    assert.equal((await run(["ping", s.url, "start"])).code, 0);
    assert.equal((await run(["ping", s.url, "fail", "-m", "broke"])).code, 0);
    assert.equal((await run(["ping", s.url, "42"])).code, 0);
    assert.equal((await run(["ping", s.url, "300"])).code, 2);
    assert.deepEqual(
      s.requests.map((q) => [q.path, q.body]),
      [
        [`/p/${s.uuid}`, ""],
        [`/p/${s.uuid}/start`, ""],
        [`/p/${s.uuid}/fail`, "broke"],
        [`/p/${s.uuid}/42`, ""],
      ],
    );
  } finally {
    await s.close();
  }
});
