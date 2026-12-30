const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeContext, execute, NODE } = require('./harness');
const { pingUrl, checkBody, timerBody, eventsQuery, Heartbell } = require('../dist/nodes/Heartbell/Heartbell.node.js');
const { HeartbellApi } = require('../dist/credentials/HeartbellApi.credentials.js');

const UUID = '0b5c3f4e-1a2b-4c3d-8e9f-001122334455';
const ok = (body = 'OK') => async () => ({ statusCode: 200, body });

test('pingUrl: UUID, URL, signals, Healthchecks hosts', () => {
  assert.equal(pingUrl(NODE, UUID, 'success'), `https://heartbell.dev/p/${UUID}`);
  assert.equal(pingUrl(NODE, ` ${UUID.toUpperCase()} `, 'start'), `https://heartbell.dev/p/${UUID}/start`);
  assert.equal(pingUrl(NODE, `https://heartbell.dev/p/${UUID}/`, 'fail'), `https://heartbell.dev/p/${UUID}/fail`);
  assert.equal(pingUrl(NODE, `https://hc-ping.com/${UUID}`, 'log'), `https://hc-ping.com/${UUID}/log`);
  assert.equal(pingUrl(NODE, `https://heartbell.dev/p/${UUID}`, 'exitStatus', 0), `https://heartbell.dev/p/${UUID}/0`);
  assert.equal(pingUrl(NODE, `https://heartbell.dev/p/${UUID}`, 'exitStatus', 2), `https://heartbell.dev/p/${UUID}/2`);
  assert.throws(() => pingUrl(NODE, 'not a url', 'success'), /Ping URL must be a URL/);
  assert.throws(() => pingUrl(NODE, `ftp://x/${UUID}`, 'success'), /https/);
  assert.throws(() => pingUrl(NODE, UUID, 'exitStatus', 300), /0 to 255/);
});

test('Ping: GET without a token, plain output', async () => {
  const ctx = makeContext({ params: { resource: 'ping', operation: 'send', pingUrl: UUID, signal: 'start' }, http: ok() });
  const [[item]] = await execute(ctx);
  assert.deepEqual(item.json, { ok: true, signal: 'start' });
  assert.equal(ctx.requests.length, 1);
  assert.equal(ctx.requests[0].method, 'GET');
  assert.equal(ctx.requests[0].url, `https://heartbell.dev/p/${UUID}/start`);
  assert.equal(ctx.requests[0].headers.Authorization, undefined);
});

test('Ping: a message is sent as a POST text body', async () => {
  const ctx = makeContext({
    params: { resource: 'ping', operation: 'send', pingUrl: UUID, signal: 'exitStatus', exitStatus: 3, message: 'disk full' },
    http: ok(),
  });
  const [[item]] = await execute(ctx);
  assert.deepEqual(item.json, { ok: true, signal: 'exitStatus', exit_status: 3 });
  assert.equal(ctx.requests[0].method, 'POST');
  assert.equal(ctx.requests[0].url, `https://heartbell.dev/p/${UUID}/3`);
  assert.equal(ctx.requests[0].body, 'disk full');
  assert.equal(ctx.requests[0].headers['content-type'], 'text/plain');
});

test('Ping: unknown URL fails with the server text', async () => {
  const ctx = makeContext({
    params: { resource: 'ping', operation: 'send', pingUrl: UUID, signal: 'success' },
    http: async () => ({ statusCode: 404, body: 'not found' }),
  });
  await assert.rejects(execute(ctx), /not found/);
});

test('Check upsert without a token: PUT, no Authorization, returns the new account', async () => {
  const response = { name: 'nightly-backup', ping_url: `https://heartbell.dev/p/${UUID}`, account: { token: 'hb_x' } };
  const ctx = makeContext({
    params: { resource: 'check', operation: 'upsert', name: ' nightly-backup ', scheduleType: 'every', every: 'P1D', options: {} },
    http: ok(response),
  });
  const [[item]] = await execute(ctx);
  assert.deepEqual(item.json, response);
  const r = ctx.requests[0];
  assert.equal(r.method, 'PUT');
  assert.equal(r.url, 'https://heartbell.dev/v1/checks/nightly-backup');
  assert.deepEqual(r.body, { every: 'P1D' });
  assert.equal(r.json, true);
  assert.equal(r.headers.Authorization, undefined);
});

test('Check upsert with cron, tz and options, with a token and a custom base URL', async () => {
  const ctx = makeContext({
    params: {
      resource: 'check', operation: 'upsert', name: 'db.dump', scheduleType: 'cron', cron: '0 3 * * *', timezone: 'America/Sao_Paulo',
      options: { grace: 'PT10M', ping: false, accountName: 'hb-lab-unit', status: 'start', message: 'hi' },
    },
    creds: { token: 'hb_secret', baseUrl: 'http://localhost:8787/' },
    http: ok({}),
  });
  await execute(ctx);
  const r = ctx.requests[0];
  assert.equal(r.url, 'http://localhost:8787/v1/checks/db.dump');
  assert.equal(r.headers.Authorization, 'Bearer hb_secret');
  assert.deepEqual(r.body, { cron: '0 3 * * *', tz: 'America/Sao_Paulo', grace: 'PT10M', status: 'start', message: 'hi', ping: false, account_name: 'hb-lab-unit' });
});

test('An empty token counts as no token', async () => {
  const ctx = makeContext({
    params: { resource: 'check', operation: 'upsert', name: 'a', scheduleType: 'every', every: 'PT1H', options: {} },
    creds: { token: '  ', baseUrl: 'https://heartbell.dev' },
    http: ok({}),
  });
  await execute(ctx);
  assert.equal(ctx.requests[0].headers.Authorization, undefined);
});

test('Get check needs a token: clear error, no request', async () => {
  const ctx = makeContext({ params: { resource: 'check', operation: 'get', name: 'a' }, http: ok({}) });
  await assert.rejects(execute(ctx), /needs an account token/);
  assert.equal(ctx.requests.length, 0);
});

test('Get, Get Many and Delete check', async () => {
  const creds = { token: 'hb_t', baseUrl: 'https://heartbell.dev' };
  for (const [operation, method, url] of [
    ['get', 'GET', '/v1/checks/my%20check'],
    ['delete', 'DELETE', '/v1/checks/my%20check'],
    ['getAll', 'GET', '/v1/checks'],
  ]) {
    const ctx = makeContext({ params: { resource: 'check', operation, name: 'my check' }, creds, http: ok({ checks: [] }) });
    await execute(ctx);
    assert.equal(ctx.requests[0].method, method);
    assert.equal(ctx.requests[0].url, `https://heartbell.dev${url}`);
  }
});

test('API errors show message and next_step', async () => {
  const ctx = makeContext({
    params: { resource: 'check', operation: 'upsert', name: 'a', scheduleType: 'every', every: 'PT1S', options: {} },
    http: async () => ({ statusCode: 400, body: { error: { code: 'bad_request', message: '`every` must be between PT1M and P366D', next_step: 'Use PT5M.' } } }),
  });
  await assert.rejects(execute(ctx), (e) => {
    assert.match(e.message, /every. must be between/);
    assert.equal(e.description, 'Use PT5M.');
    return true;
  });
});

test('continueOnFail turns an error into an item and keeps going', async () => {
  let n = 0;
  const ctx = makeContext({
    params: [
      { resource: 'ping', operation: 'send', pingUrl: 'nope', signal: 'success' },
      { resource: 'ping', operation: 'send', pingUrl: UUID, signal: 'success' },
    ],
    http: async () => (n++, { statusCode: 200, body: 'OK' }),
    continueOnFail: true,
  });
  const [items] = await execute(ctx);
  assert.equal(items.length, 2);
  assert.match(items[0].json.error, /Ping URL/);
  assert.deepEqual(items[1].json, { ok: true, signal: 'success' });
  assert.equal(n, 1);
});

test('Timer create: in, at with tz, cron with max runs, payload JSON', async () => {
  assert.deepEqual(timerBody({ when: 'in', in: 'PT45M', timezone: 'UTC', payload: '{"task":"x"}', options: { idempotencyKey: 'k1' } }, NODE),
    { in: 'PT45M', payload: { task: 'x' }, idempotency_key: 'k1' });
  assert.deepEqual(timerBody({ when: 'at', at: '2030-01-02T09:00:00', timezone: 'Europe/Lisbon', payload: '' }, NODE),
    { at: '2030-01-02T09:00:00', tz: 'Europe/Lisbon' });
  assert.deepEqual(timerBody({ when: 'cron', cron: '*/30 * * * *', payload: { a: 1 }, options: { maxRuns: 10 } }, NODE),
    { cron: '*/30 * * * *', payload: { a: 1 }, max_runs: 10 });
  assert.throws(() => timerBody({ when: 'in', in: 'PT1M', payload: '{bad' }, NODE), /valid JSON/);

  const ctx = makeContext({
    params: { resource: 'timer', operation: 'create', when: 'in', in: 'PT1H', payload: '', options: {} },
    http: async () => ({ statusCode: 201, body: { timer_id: 'tmr_1' } }),
  });
  const [[item]] = await execute(ctx);
  assert.equal(item.json.timer_id, 'tmr_1');
  assert.equal(ctx.requests[0].method, 'POST');
  assert.equal(ctx.requests[0].url, 'https://heartbell.dev/v1/timers');
  assert.deepEqual(ctx.requests[0].body, { in: 'PT1H' });
});

test('Timer get/delete check the ID and need a token', async () => {
  const creds = { token: 'hb_t' };
  await assert.rejects(execute(makeContext({ params: { resource: 'timer', operation: 'get', timerId: '../x' }, creds, http: ok({}) })), /tmr_/);
  const ctx = makeContext({ params: { resource: 'timer', operation: 'delete', timerId: 'tmr_abc' }, creds, http: ok({}) });
  await execute(ctx);
  assert.equal(ctx.requests[0].method, 'DELETE');
  assert.equal(ctx.requests[0].url, 'https://heartbell.dev/v1/timers/tmr_abc');
});

test('Events: query from options', async () => {
  assert.deepEqual(eventsQuery({ options: { types: ['timer.fired', 'check.down'], limit: 5, wait: 0, cursor: 'c1' } }),
    { cursor: 'c1', types: 'timer.fired,check.down', limit: 5 });
  const ctx = makeContext({ params: { resource: 'event', operation: 'getAll', options: { wait: 10 } }, creds: { token: 'hb_t' }, http: ok({ events: [] }) });
  await execute(ctx);
  assert.equal(ctx.requests[0].url, 'https://heartbell.dev/v1/events');
  assert.deepEqual(ctx.requests[0].qs, { wait: 10 });
});

test('checkBody keeps only what was set', () => {
  assert.deepEqual(checkBody({ scheduleType: 'every', every: ' PT5M ', options: { ping: true } }), { every: 'PT5M' });
});

test('Description: credential optional and hidden for Ping; usable as tool', () => {
  const d = new Heartbell().description;
  assert.equal(d.name, 'heartbell');
  assert.equal(d.usableAsTool, true);
  assert.equal(d.credentials[0].name, new HeartbellApi().name);
  assert.equal(d.credentials[0].required, false);
  assert.deepEqual(d.credentials[0].displayOptions.show.resource, ['check', 'timer', 'event']);
  const cred = new HeartbellApi();
  assert.equal(cred.authenticate.properties.headers.Authorization, '=Bearer {{$credentials.token}}');
  assert.equal(cred.test.request.url, '/v1/account');
});

test('package.json follows the community node format', () => {
  const root = path.join(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.match(pkg.name, /^n8n-nodes-/);
  assert.ok(pkg.keywords.includes('n8n-community-node-package'));
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.dependencies, undefined, 'verified nodes must not have runtime dependencies');
  for (const f of [...pkg.n8n.nodes, ...pkg.n8n.credentials]) assert.ok(fs.existsSync(path.join(root, f)), f);
  for (const f of ['dist/icons/heartbell.svg', 'dist/icons/heartbell.dark.svg']) assert.ok(fs.existsSync(path.join(root, f)), f);
});
