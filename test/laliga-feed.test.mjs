import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';

const now = Date.parse('2026-12-12T12:00:00Z');
const ip = '188.114.96.5';
const row = (address, state, timestamp = new Date(now).toISOString()) => ({ ip: address, stateChanges: [{ state, timestamp }] });

async function run(feed, kv, dnsResult = { ok: true }) {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const writes = [];
  const state = new Map(Object.entries(kv));
  const env = { CLOUDFLARE_API_TOKEN: 'fixture-token', LALIGA_STATE: {
    async get(key) { return state.get(key) ?? null; },
    async put(key, value) { writes.push([key, value]); state.set(key, value); },
  } };
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('hayahora.futbol')) return new Response(JSON.stringify(feed));
    if (url.includes('cloudflare-dns.com')) return new Response(JSON.stringify({ Answer: [{ type: 1, data: ip }] }));
    if (url.includes('api.cloudflare.com')) return dnsResult.ok ? new Response(JSON.stringify({ success: true, result: [] })) : new Response(JSON.stringify({ success: false }), { status: 500 });
    throw new Error(`unexpected-fetch:${url}`);
  };
  Date.now = () => now;
  try {
    let pending;
    await worker.scheduled({ cron: '*/2 * * * *' }, env, { waitUntil(promise) { pending = promise; } });
    const result = await pending;
    return { result, state, writes };
  } finally { globalThis.fetch = originalFetch; Date.now = originalNow; }
}

test('feed confirmation state persists distinct polls and ignores malformed unrelated rows', async () => {
  const feed = { data: [row(ip, true), { ip: 'bad', stateChanges: [] }] };
  const first = await run(feed, {});
  assert.equal(first.result.ok, true);
  assert.equal(first.state.get('last-blocked-poll'), undefined);
  assert.equal(JSON.parse(first.state.get('feed-confirmation-state')).count, 1);
  const repeated = await run(feed, Object.fromEntries(first.state));
  assert.equal(JSON.parse(repeated.state.get('feed-confirmation-state')).count, 1);
  const nextFeed = { data: [row(ip, true, '2026-12-12T11:59:01Z')] };
  const confirmed = await run(nextFeed, Object.fromEntries(repeated.state));
  assert.equal(JSON.parse(confirmed.state.get('feed-confirmation-state')).count, 2);
  assert.equal(confirmed.state.has('last-blocked-poll'), true);
});

test('stale or malformed relevant evidence is unknown and does not change direction', async () => {
  const stale = { data: [row(ip, true, '2026-12-12T11:00:00Z')] };
  const outcome = await run(stale, { 'last-blocked-poll': String(now - 60_000) });
  assert.equal(JSON.parse(outcome.state.get('feed-confirmation-state')).status, 'unknown');
  assert.equal(outcome.state.get('last-blocked-poll'), String(now - 60_000));
  const invalid = await run({ data: [row(ip, 'true')] }, {});
  assert.equal(JSON.parse(invalid.state.get('feed-confirmation-state')).status, 'unknown');
});

test('confirmed clear evidence switches back only after two distinct polls; DNS errors reported', async () => {
  let state = { 'last-blocked-poll': String(now - 60_000) };
  let first = await run({ data: [row(ip, false)] }, state);
  state = Object.fromEntries(first.state);
  assert.equal(JSON.parse(state['feed-confirmation-state']).count, 1);
  const second = await run({ data: [row(ip, false, '2026-12-12T12:01:00Z')] }, state);
  assert.equal(second.result.ok, true);
  const failed = await run({ data: [row(ip, false)] }, {}, { ok: false });
  assert.equal(failed.result.ok, false);
});
