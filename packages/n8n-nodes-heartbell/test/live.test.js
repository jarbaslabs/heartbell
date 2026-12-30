// Live test against heartbell.dev (or HEARTBELL_BASE_URL). Runs only with HEARTBELL_LIVE=1: npm run test:live.
// Creates one anonymous account named hb-lab-n8n (lab accounts are named hb-lab-* and left out of the stats),
// then a check, pings, a timer, reads events and cleans up the check and timer. Never prints the token.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeContext, execute, realHttp } = require('./harness');

const LIVE = process.env.HEARTBELL_LIVE === '1';
const BASE = process.env.HEARTBELL_BASE_URL || 'https://heartbell.dev';

const run = async (params, creds) => {
  const [[item]] = await execute(makeContext({ params, creds, http: realHttp }));
  return item.json;
};

test('live: check, ping, timer, events with the n8n node', { skip: !LIVE && 'set HEARTBELL_LIVE=1' }, async () => {
  const name = `n8n-live-${Date.now()}`;
  // 1. Create or Update Check without a token: makes the hb-lab-n8n account.
  const anonCreds = { token: '', baseUrl: BASE };
  const created = await run(
    { resource: 'check', operation: 'upsert', name, scheduleType: 'every', every: 'PT1H', options: { accountName: 'hb-lab-n8n', ping: false } },
    anonCreds,
  );
  assert.equal(created.name, name);
  assert.match(created.ping_url, /\/p\/[0-9a-f-]{36}$/);
  assert.equal(created.account.name, 'hb-lab-n8n');
  assert.ok(typeof created.account.token === 'string' && created.account.token.startsWith('hb_'), 'token returned once');
  const creds = { token: created.account.token, baseUrl: BASE };

  // 2. Ping: start, then success with a message, no credentials.
  assert.deepEqual(await run({ resource: 'ping', operation: 'send', pingUrl: created.ping_url, signal: 'start' }), { ok: true, signal: 'start' });
  assert.deepEqual(
    await run({ resource: 'ping', operation: 'send', pingUrl: created.ping_url, signal: 'success', message: 'from n8n live test' }),
    { ok: true, signal: 'success' },
  );

  // 3. Get check with the token: the pings landed.
  const got = await run({ resource: 'check', operation: 'get', name }, creds);
  assert.equal(got.name, name);
  assert.equal(got.state, 'up');
  assert.ok(got.pings >= 1);
  assert.equal(got.last_message, 'from n8n live test');

  // 4. Timer: create, get, cancel.
  const timer = await run({ resource: 'timer', operation: 'create', when: 'in', in: 'PT1H', payload: '{"from":"n8n"}', options: {} }, creds);
  assert.match(timer.timer_id, /^tmr_/);
  const t = await run({ resource: 'timer', operation: 'get', timerId: timer.timer_id }, creds);
  assert.equal(t.timer_id, timer.timer_id);
  assert.deepEqual(t.payload, { from: 'n8n' });
  const cancelled = await run({ resource: 'timer', operation: 'delete', timerId: timer.timer_id }, creds);
  assert.equal(cancelled.timer_id, timer.timer_id);

  // 5. Events: readable with the token.
  const ev = await run({ resource: 'event', operation: 'getAll', options: { limit: 5 } }, creds);
  assert.ok(Array.isArray(ev.events));

  // 6. A wrong ping URL is an error, not a silent success.
  await assert.rejects(
    run({ resource: 'ping', operation: 'send', pingUrl: `${BASE}/p/00000000-0000-4000-8000-000000000000`, signal: 'success' }),
    /not found/,
  );

  // 7. Clean up.
  const del = await run({ resource: 'check', operation: 'delete', name }, creds);
  assert.ok(del.deleted);
});
