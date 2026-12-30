import { test } from "node:test";
import assert from "node:assert/strict";
import { ping, wrap, suffixFor } from "../index.js";
import { fakeServer } from "../test-support/fake-server.js";
import { readFileSync } from "node:fs";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

test("suffixes", () => {
  assert.equal(suffixFor(), "");
  assert.equal(suffixFor({ start: true }), "/start");
  assert.equal(suffixFor({ fail: true }), "/fail");
  assert.equal(suffixFor({ log: true }), "/log");
  assert.equal(suffixFor({ status: 0 }), "/0");
  assert.equal(suffixFor({ status: 255 }), "/255");
  assert.throws(() => suffixFor({ status: 256 }), TypeError);
  assert.throws(() => suffixFor({ status: 1.5 }), TypeError);
  assert.throws(() => suffixFor({ start: true, fail: true }), TypeError);
});

test("ping sends POST to the right path with the body", async () => {
  const s = await fakeServer();
  try {
    assert.equal(await ping(s.url), true);
    assert.equal(await ping(s.url + "/", { start: true }), true);
    assert.equal(await ping(s.url, { status: 3, body: "disk full" }), true);
    assert.deepEqual(
      s.requests.map((r) => [r.method, r.path, r.body]),
      [
        ["POST", `/p/${s.uuid}`, ""],
        ["POST", `/p/${s.uuid}/start`, ""],
        ["POST", `/p/${s.uuid}/3`, "disk full"],
      ],
    );
  } finally {
    await s.close();
  }
});

test("ping keeps only the last 1024 characters of the body", async () => {
  const s = await fakeServer();
  try {
    await ping(s.url, { log: true, body: "a".repeat(2000) + "END" });
    assert.equal(s.requests[0].body.length, 1024);
    assert.ok(s.requests[0].body.endsWith("END"));
  } finally {
    await s.close();
  }
});

test("ping retries on 5xx and 429, not on 404", async () => {
  const s = await fakeServer((_r, n) => (n === 1 ? 500 : n === 2 ? 429 : 200));
  try {
    assert.equal(await ping(s.url, { retryDelay: 1 }), true);
    assert.equal(s.requests.length, 3);
  } finally {
    await s.close();
  }
  const s404 = await fakeServer(() => 404);
  try {
    assert.equal(await ping(s404.url, { retryDelay: 1 }), false);
    assert.equal(s404.requests.length, 1);
  } finally {
    await s404.close();
  }
});

test("ping resolves false, never rejects, when the host is unreachable", async () => {
  const ok = await ping("http://127.0.0.1:1/p/x", { retries: 1, retryDelay: 1, timeout: 500 });
  assert.equal(ok, false);
});

test("ping rejects invalid URLs without echoing them", async () => {
  await assert.rejects(() => ping(""), TypeError);
  await assert.rejects(() => ping("ftp://secret-host/p/x"), (e) => e instanceof TypeError && !e.message.includes("secret"));
  await assert.rejects(() => ping("not a url secret"), (e) => !e.message.includes("secret"));
});

test("wrap: start then success, returning the result", async () => {
  const s = await fakeServer();
  try {
    const v = await wrap(s.url, async () => 42);
    assert.equal(v, 42);
    assert.deepEqual(s.requests.map((r) => r.path), [`/p/${s.uuid}/start`, `/p/${s.uuid}`]);
  } finally {
    await s.close();
  }
});

test("wrap: start then fail with the error message, and rethrows", async () => {
  const s = await fakeServer();
  try {
    await assert.rejects(() => wrap(s.url, () => { throw new Error("db timeout"); }), /db timeout/);
    assert.deepEqual(s.requests.map((r) => r.path), [`/p/${s.uuid}/start`, `/p/${s.uuid}/fail`]);
    assert.equal(s.requests[1].body, "Error: db timeout");
  } finally {
    await s.close();
  }
});

test("wrap: a dead Heartbell does not change the outcome", async () => {
  const v = await wrap("http://127.0.0.1:1/p/x", () => "done", { retries: 0, timeout: 500 });
  assert.equal(v, "done");
});

test("wrap: start can be turned off", async () => {
  const s = await fakeServer();
  try {
    await wrap(s.url, () => {}, { start: false });
    assert.deepEqual(s.requests.map((r) => r.path), [`/p/${s.uuid}`]);
  } finally {
    await s.close();
  }
});

test("ping user-agent carries the version from package.json", async () => {
  const s = await fakeServer();
  try {
    assert.equal(await ping(s.url), true);
    assert.equal(s.requests[0].headers["user-agent"], `heartbell-js/${VERSION}`);
  } finally {
    await s.close();
  }
});
