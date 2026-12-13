import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';

const now = Date.parse('2026-12-12T12:00:00Z');
const ip = '188.114.96.5';
const row = (address, state, timestamp = new Date(now).toISOString()) => ({ ip: address, stateChanges: [{ state, timestamp }] });

async function run(feed, kv, dnsResult = { ok: true }, scheduledTime = now) {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalLog = console.log;
  const logs = [];
  const writes = [];
  let dnsCalls = 0;
  const state = new Map(Object.entries(kv));
  const env = { CLOUDFLARE_API_TOKEN: 'fixture-token', LALIGA_STATE: {
    async get(key) { return state.get(key) ?? null; },
    async put(key, value) { writes.push([key, value]); state.set(key, value); },
  } };
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('hayahora.futbol')) {
      if (feed instanceof Error) throw feed;
      return new Response(JSON.stringify(feed));
    }
    if (url.includes('cloudflare-dns.com')) return new Response(JSON.stringify({ Answer: [{ type: 1, data: ip }] }));
    if (url.includes('api.cloudflare.com')) { dnsCalls++; return dnsResult.ok ? new Response(JSON.stringify({ success: true, result: [] })) : new Response(JSON.stringify({ success: false }), { status: 500 }); }
    throw new Error(`unexpected-fetch:${url}`);
  };
  console.log = (line) => logs.push(JSON.parse(line));
  Date.now = () => now;
  try {
    let pending;
    await worker.scheduled({ cron: '*/2 * * * *', scheduledTime }, env, { waitUntil(promise) { pending = promise; } });
    const result = await pending;
    return { result, state, writes, dnsCalls, logs };
  } finally { globalThis.fetch = originalFetch; Date.now = originalNow; console.log = originalLog; }
}

test('scheduled LaLiga execution emits bounded lifecycle breadcrumbs', async () => {
  const feed = { lastUpdate: new Date(now).toISOString(), data: [row(ip, true)] };
  const outcome = await run(feed, {}, { ok: true }, now);
  assert.deepEqual(outcome.logs.filter(({ event }) => event.startsWith('cron_')).map(({ event, ok }) => ({ event, ok })), [
    { event: 'cron_entry', ok: undefined },
    { event: 'cron_exit', ok: true },
  ]);
  const lifecycle = outcome.logs.filter(({ event }) => event.startsWith('cron_'));
  assert.ok(lifecycle.every((entry) => entry.component === 'laliga-dns' && entry.scheduledTime === now));
  assert.ok(!JSON.stringify(outcome.logs).includes('fixture-token'));
  assert.ok(!JSON.stringify(outcome.logs).includes(ip));
});

test('scheduled failure logs retain error type without arbitrary exception text', async () => {
  const outcome = await run(new Error('private request detail'), {});
  assert.equal(outcome.result.ok, false);
  assert.deepEqual(outcome.logs.filter(({ event }) => event === 'error').map(({ errorType }) => errorType), ['Error']);
  assert.ok(!JSON.stringify(outcome.logs).includes('private request detail'));
  assert.deepEqual(outcome.logs.filter(({ event }) => event.startsWith('cron_')).map(({ event, ok }) => ({ event, ok })), [
    { event: 'cron_entry', ok: undefined },
    { event: 'cron_exit', ok: false },
  ]);
});

test('fresh feed observation confirms unchanged active evidence only across distinct scheduled polls', async () => {
  const feed = { lastUpdate: new Date(now).toISOString(), data: [row(ip, true, '2026-10-14 15:04:12Z'), { ip: 'bad', stateChanges: [] }] };
  const first = await run(feed, {}, { ok: true }, now);
  assert.equal(first.result.ok, true);
  assert.equal(first.state.get('last-blocked-poll'), undefined);
  assert.equal(JSON.parse(first.state.get('feed-confirmation-state')).count, 1);
  const repeated = await run(feed, Object.fromEntries(first.state), { ok: true }, now);
  assert.equal(JSON.parse(repeated.state.get('feed-confirmation-state')).count, 1);
  const confirmed = await run(feed, Object.fromEntries(repeated.state), { ok: true }, now + 120_000);
  assert.equal(JSON.parse(confirmed.state.get('feed-confirmation-state')).count, 2);
  assert.equal(confirmed.state.has('last-blocked-poll'), true);
});

test('stale feed, malformed evidence, and unknown status make zero DNS calls', async () => {
  const stale = { lastUpdate: '2026-12-12T11:00:00Z', data: [row(ip, true)] };
  const outcome = await run(stale, { 'last-blocked-poll': String(now - 60_000) });
  assert.equal(JSON.parse(outcome.state.get('feed-confirmation-state')).status, 'unknown');
  assert.equal(outcome.state.get('last-blocked-poll'), String(now - 60_000));
  assert.equal(outcome.dnsCalls, 0);
  const invalid = await run({ lastUpdate: new Date(now).toISOString(), data: [row(ip, 'true')] }, {});
  assert.equal(JSON.parse(invalid.state.get('feed-confirmation-state')).status, 'unknown');
  assert.equal(invalid.dnsCalls, 0);
});

test('confirmed clear evidence switches back only after two distinct polls; DNS errors reported', async () => {
  let state = { 'last-blocked-poll': String(now - 60_000) };
  const feed = { lastUpdate: new Date(now).toISOString(), data: [row(ip, false, '2026-10-14 15:04:12Z')] };
  let first = await run(feed, state, { ok: true }, now);
  state = Object.fromEntries(first.state);
  assert.equal(JSON.parse(state['feed-confirmation-state']).count, 1);
  const second = await run(feed, state, { ok: true }, now + 120_000);
  assert.equal(second.result.ok, true);
  const failed = await run(feed, {}, { ok: false }, now + 240_000);
  assert.equal(failed.result.ok, false);
  assert.equal(failed.dnsCalls, 1);
});
