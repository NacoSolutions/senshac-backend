import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';

const now = Date.parse('2026-12-12T12:00:00Z');
const ip = '188.114.96.5';
const row = (address, state, timestamp = new Date(now).toISOString()) => ({ ip: address, stateChanges: [{ state, timestamp }] });
const monitoredHostnameFixture = [
  'senshac-frontend.pages.dev',
  'dev.senshac-frontend.pages.dev',
  'senshac.com',
  'dev.senshac.com',
];
const managedProductionHostnameFixture = ['senshac.com', 'www.senshac.com', 'media.senshac.com'];
const cloudflareWriteFixture = [
  { name: 'senshac.com', type: 'CNAME', content: 'senshac-frontend.pages.dev' },
  { name: 'www.senshac.com', type: 'CNAME', content: 'senshac-frontend.pages.dev' },
  { name: 'media.senshac.com', type: 'A', content: '192.0.2.1' },
];
const madridWriteFixture = managedProductionHostnameFixture.map((name) => ({
  name, type: 'A', content: '172.233.114.73',
}));

async function run(feed, kv, dnsResult = { ok: true }, scheduledTime = now, failures = {}) {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalLog = console.log;
  const logs = [];
  const writes = [];
  const dnsQueries = [];
  const dnsRecordLookups = [];
  const dnsWriteTargets = [];
  let dnsDeleteCalls = 0;
  let dnsCalls = 0;
  const state = new Map(Object.entries(kv));
  const env = { CLOUDFLARE_API_TOKEN: 'fixture-token', LALIGA_STATE: {
    async get(key) {
      if (failures.kvRead) throw new Error('private KV read detail');
      return state.get(key) ?? null;
    },
    async put(key, value) {
      if (failures.kvWrite) throw new Error('private KV write detail');
      writes.push([key, value]); state.set(key, value);
    },
  } };
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    if (url.includes('hayahora.futbol')) {
      if (feed instanceof Error) throw feed;
      if (failures.feedStatus) return new Response('private feed body', { status: failures.feedStatus });
      if (failures.feedJson) return new Response('private invalid feed body', { status: 200 });
      return new Response(JSON.stringify(feed));
    }
    if (url.includes('cloudflare-dns.com')) {
      const hostname = new URL(url).searchParams.get('name');
      dnsQueries.push(hostname);
      if (failures.nxdomainHostname === hostname) return new Response(JSON.stringify({ Status: 3 }));
      if (failures.dnsRequest) throw new Error('private DNS request detail');
      if (failures.dnsStatus) return new Response('private DNS body', { status: failures.dnsStatus });
      if (failures.dnsJson) return new Response('private invalid DNS body', { status: 200 });
      if (failures.dnsStatusCode) return new Response(JSON.stringify({ Status: failures.dnsStatusCode }));
      return new Response(JSON.stringify({ Answer: [{ type: 1, data: ip }] }));
    }
    if (url.includes('api.cloudflare.com')) {
      dnsCalls++;
      if (!dnsResult.ok) return new Response(JSON.stringify({ success: false }), { status: 500 });
      if (!options.method || options.method === 'GET') dnsRecordLookups.push(new URL(url).searchParams.get('name'));
      if (options.method === 'POST') dnsWriteTargets.push(JSON.parse(options.body));
      if (options.method === 'DELETE') dnsDeleteCalls++;
      return new Response(JSON.stringify({ success: true, result: [] }));
    }
    throw new Error(`unexpected-fetch:${url}`);
  };
  console.log = (line) => logs.push(JSON.parse(line));
  Date.now = () => now;
  try {
    let pending;
    await worker.scheduled({ cron: '*/2 * * * *', scheduledTime }, env, { waitUntil(promise) { pending = promise; } });
    const result = await pending;
    return { result, state, writes, dnsQueries, dnsRecordLookups, dnsWriteTargets, dnsDeleteCalls, dnsCalls, logs };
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
  assert.deepEqual(outcome.dnsQueries, monitoredHostnameFixture);
  assert.deepEqual(outcome.dnsRecordLookups, managedProductionHostnameFixture);
  assert.deepEqual(outcome.dnsWriteTargets.map(({ name, type, content }) => ({ name, type, content })), cloudflareWriteFixture);
  assert.equal(outcome.dnsDeleteCalls, 0);
  assert.ok(outcome.dnsWriteTargets.every(({ name }) => !name.startsWith('dev.') && !name.endsWith('.pages.dev') && name !== 'cutover.senshac.com'));
});

test('stage failure logs identify feed, DNS, and KV failures without exception text', async () => {
  const feed = { lastUpdate: new Date(now).toISOString(), data: [row(ip, true)] };
  const cases = [
    { feed: new Error('private fetch detail'), stage: 'feed_fetch', code: 'request_failed' },
    { feed, failures: { feedStatus: 503 }, stage: 'feed_status', code: 'http_status', httpStatus: 503 },
    { feed, failures: { feedJson: true }, stage: 'feed_json', code: 'invalid_json', httpStatus: 200 },
    { feed, failures: { dnsRequest: true }, stage: 'dns_resolution', code: 'request_failed' },
    { feed, failures: { dnsStatus: 502 }, stage: 'dns_resolution', code: 'http_status', httpStatus: 502 },
    { feed, failures: { dnsJson: true }, stage: 'dns_resolution', code: 'invalid_json', httpStatus: 200 },
    { feed, failures: { dnsStatusCode: 2 }, stage: 'dns_resolution', code: 'invalid_response', httpStatus: 200, dnsStatus: 2 },
    { feed, failures: { kvRead: true }, stage: 'kv_read', code: 'read_failed' },
    { feed, failures: { kvWrite: true }, stage: 'kv_write', code: 'write_failed' },
  ];
  for (const scenario of cases) {
    const outcome = await run(scenario.feed, {}, { ok: true }, now, scenario.failures);
    assert.equal(outcome.result.ok, false);
    const failure = outcome.logs.find(({ event }) => event === 'error');
    assert.equal(failure.stage, scenario.stage);
    assert.equal(failure.code, scenario.code);
    if (scenario.httpStatus) assert.equal(failure.httpStatus, scenario.httpStatus);
    if (scenario.dnsStatus) assert.equal(failure.dnsStatus, scenario.dnsStatus);
    assert.ok(!JSON.stringify(outcome.logs).includes('private'));
    assert.ok(!JSON.stringify(outcome.logs).includes('fixture-token'));
  }
});

test('active monitored hostname NXDOMAIN persists unknown and makes no DNS writes', async () => {
  const feed = { lastUpdate: new Date(now).toISOString(), data: [row(ip, false)] };
  const outcome = await run(feed, {}, { ok: true }, now, { nxdomainHostname: 'dev.senshac.com' });
  assert.equal(outcome.result.ok, false);
  assert.deepEqual(JSON.parse(outcome.state.get('feed-confirmation-state')), {
    status: 'unknown', count: 0, pollId: String(now), updatedAt: now,
  });
  assert.deepEqual(outcome.logs.filter(({ event }) => event === 'dns_resolution').map(({ code, dnsStatus, unresolvedHostCount }) => ({ code, dnsStatus, unresolvedHostCount })), [
    { code: 'nxdomain', dnsStatus: 3, unresolvedHostCount: 1 },
  ]);
  assert.ok(outcome.logs.some(({ event, status, reason }) => event === 'decision' && status === 'unknown' && reason === 'unresolved-monitored-host'));
  assert.equal(outcome.dnsCalls, 0);
  assert.deepEqual(outcome.dnsWriteTargets, []);
  assert.deepEqual(outcome.dnsRecordLookups, []);
  assert.ok(!JSON.stringify(outcome.logs).includes('dev.senshac.com'));
  assert.equal(outcome.logs.some(({ event }) => event === 'error'), false);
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
  assert.deepEqual(confirmed.dnsQueries, monitoredHostnameFixture);
  assert.deepEqual(confirmed.dnsRecordLookups, managedProductionHostnameFixture);
  assert.deepEqual(confirmed.dnsWriteTargets.map(({ name, type, content }) => ({ name, type, content })), madridWriteFixture);
  assert.equal(confirmed.dnsDeleteCalls, 0);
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
