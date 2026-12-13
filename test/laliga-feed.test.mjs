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
const devLookupFixture = [...managedProductionHostnameFixture, 'dev.senshac.com'];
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
  const dnsUpdateTargets = [];
  const lookupAttempts = {};
  let dnsDeleteCalls = 0;
  let dnsCalls = 0;
  const state = new Map(Object.entries(kv));
  const env = { ...(failures.env ?? {}), ...(failures.missingApiToken ? {} : { CLOUDFLARE_API_TOKEN: failures.apiToken ?? 'fixture-token' }), LALIGA_STATE: {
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
      const method = options.method || 'GET';
      const operation = { GET: 'lookup', DELETE: 'delete', PUT: 'update', POST: 'create' }[method];
      const recordName = method === 'GET' ? new URL(url).searchParams.get('name') : null;
      if (method === 'GET' && failures.apiFlaky && lookupAttempts[recordName] === undefined) lookupAttempts[recordName] = 0;
      if (method === 'GET' && failures.apiFlaky && lookupAttempts[recordName]++ < failures.apiFlaky.times) {
        if (failures.apiFlaky.status) return new Response('private body', { status: failures.apiFlaky.status });
        throw new Error('private Cloudflare request detail');
      }
      if (failures.apiNetworkOperation === operation && (!failures.apiNetworkName || failures.apiNetworkName === recordName)) {
        throw new Error('private Cloudflare request detail');
      }
      if (failures.apiHttpOperation === operation) {
        return new Response(JSON.stringify({ success: false, errors: [{ code: 9109, message: 'private Cloudflare error detail' }] }), { status: 403 });
      }
      if (failures.apiInvalidJsonOperation === operation) return new Response('private Cloudflare response body', { status: 200 });
      if (failures.apiErrorOperation === operation) {
        return new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: 'private Cloudflare error detail' }] }), { status: 200 });
      }
      if (!dnsResult.ok) return new Response(JSON.stringify({ success: false }), { status: 500 });
      if (method === 'GET') dnsRecordLookups.push(recordName);
      if (options.method === 'POST') dnsWriteTargets.push(JSON.parse(options.body));
      if (options.method === 'PUT') dnsUpdateTargets.push(JSON.parse(options.body));
      if (method === 'DELETE') dnsDeleteCalls++;
      const devExisting = {
        devMadrid: { id: 'dev-id', name: 'dev.senshac.com', type: 'A', content: '172.233.114.73', proxied: false, ttl: 60, comment: 'Managed by Senshac LaLiga DNS toggle' },
        devUnmanaged: { id: 'dev-id', name: 'dev.senshac.com', type: 'CNAME', content: 'dev.senshac-frontend.pages.dev', proxied: true, ttl: 1, comment: null },
        devManagedPages: { id: 'dev-id', name: 'dev.senshac.com', type: 'CNAME', content: 'dev.senshac-frontend.pages.dev', proxied: true, ttl: 1, comment: 'Managed by Senshac LaLiga DNS toggle' },
      }[failures.devRecord];
      const result = method === 'GET' && recordName === 'dev.senshac.com' && devExisting ? [devExisting]
        : method === 'GET' && recordName === 'senshac.com'
        && failures.apiExistingRecord === 'matching'
        ? [{ id: 'fixture-id', name: recordName, type: 'CNAME', content: 'old.pages.dev', proxied: true, ttl: 1, comment: 'old' }]
        : method === 'GET' && recordName === 'senshac.com'
          && failures.apiExistingRecord === 'conflicting'
          ? [{ id: 'fixture-id', name: recordName, type: 'A', content: '192.0.2.2', proxied: true, ttl: 1 }]
          : [];
      return new Response(JSON.stringify({ success: true, result }));
    }
    throw new Error(`unexpected-fetch:${url}`);
  };
  console.log = (line) => logs.push(JSON.parse(line));
  Date.now = () => now;
  try {
    let pending;
    await worker.scheduled({ cron: '*/2 * * * *', scheduledTime }, env, { waitUntil(promise) { pending = promise; } });
    const result = await pending;
    return { result, state, writes, dnsQueries, dnsRecordLookups, dnsWriteTargets, dnsUpdateTargets, dnsDeleteCalls, dnsCalls, logs };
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
  assert.deepEqual(outcome.dnsRecordLookups, devLookupFixture);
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

test('DNS API diagnostics bound token, HTTP, API, mutation, and post-mutation details', async () => {
  const feed = { lastUpdate: new Date(now).toISOString(), data: [row(ip, true)] };
  const cases = [
    { failures: { missingApiToken: true }, expected: { stage: 'credentials', operation: 'token_check', code: 'missing_token', priorMutationsConfirmed: 0 }, tokenPresent: false },
    { failures: { apiNetworkOperation: 'lookup' }, expected: { stage: 'dns_read', operation: 'lookup', code: 'network_error', priorMutationsConfirmed: 0, errorName: 'Error', attempts: 3 }, tokenPresent: true },
    { failures: { apiHttpOperation: 'lookup' }, expected: { stage: 'dns_read', operation: 'lookup', code: 'http_error', priorMutationsConfirmed: 0, httpStatus: 403, apiErrorCodes: [9109] }, tokenPresent: true },
    { failures: { apiInvalidJsonOperation: 'lookup' }, expected: { stage: 'dns_read', operation: 'lookup', code: 'invalid_json', priorMutationsConfirmed: 0, httpStatus: 200 }, tokenPresent: true },
    { failures: { apiNetworkOperation: 'create' }, expected: { stage: 'dns_mutation', operation: 'create', code: 'network_error', priorMutationsConfirmed: 0, errorName: 'Error' }, tokenPresent: true },
    { failures: { apiExistingRecord: 'matching', apiNetworkOperation: 'update' }, expected: { stage: 'dns_mutation', operation: 'update', code: 'network_error', priorMutationsConfirmed: 0, errorName: 'Error' }, tokenPresent: true },
    { failures: { apiExistingRecord: 'conflicting', apiErrorOperation: 'delete' }, expected: { stage: 'dns_mutation', operation: 'delete', code: 'api_error', priorMutationsConfirmed: 0, httpStatus: 200, apiErrorCodes: [10000] }, tokenPresent: true },
    { failures: { apiNetworkOperation: 'lookup', apiNetworkName: 'www.senshac.com' }, expected: { stage: 'dns_read', operation: 'lookup', code: 'network_error', priorMutationsConfirmed: 1, errorName: 'Error', attempts: 3 }, tokenPresent: true },
  ];
  for (const scenario of cases) {
    const outcome = await run(feed, {}, { ok: true }, now, scenario.failures);
    assert.equal(outcome.result.ok, false);
    const decision = outcome.logs.find(({ event }) => event === 'decision');
    assert.equal(decision.dnsOk, false);
    assert.deepEqual(decision.dnsFailure, scenario.expected);
    assert.ok(outcome.logs.some(({ event, apiTokenPresent }) => event === 'dns_credentials' && apiTokenPresent === scenario.tokenPresent));
    assert.ok(!JSON.stringify(outcome.logs).includes('fixture-token'));
    assert.ok(!JSON.stringify(outcome.logs).includes('private'));
  }
});

test('invalid token header is classified as request_invalid with no fetch, retry or leaked value', async () => {
  const feed = { lastUpdate: new Date(now).toISOString(), data: [row(ip, true)] };
  const secret = 'fixture\u2014secret';
  const outcome = await run(feed, {}, { ok: true }, now, { apiToken: secret });
  assert.equal(outcome.dnsCalls, 0);
  assert.deepEqual(outcome.logs.find(({ event }) => event === 'decision').dnsFailure,
    { stage: 'dns_read', operation: 'lookup', code: 'request_invalid', priorMutationsConfirmed: 0, errorName: 'TypeError' });
  assert.deepEqual(outcome.logs.find(({ event }) => event === 'dns_credentials'),
    { component: 'laliga-dns', event: 'dns_credentials', apiTokenPresent: true,
      apiTokenHeaderValid: false, apiTokenEdgeWhitespace: false, apiTokenPrintableAscii: false });
  assert.ok(!JSON.stringify(outcome.logs).includes('secret'));
  const good = await run(feed, {}, { ok: true }, now, {});
  assert.deepEqual(good.logs.find(({ event }) => event === 'dns_credentials'),
    { component: 'laliga-dns', event: 'dns_credentials', apiTokenPresent: true,
      apiTokenHeaderValid: true, apiTokenEdgeWhitespace: false, apiTokenPrintableAscii: true });
});

test('idempotent DNS lookup retries transient failures; auth errors and mutations are never retried', async () => {
  const feed = { lastUpdate: new Date(now).toISOString(), data: [row(ip, true)] };
  for (const apiFlaky of [{ times: 2 }, { times: 2, status: 503 }, { times: 1, status: 429 }]) {
    const outcome = await run(feed, {}, { ok: true }, now, { apiFlaky });
    assert.equal(outcome.result.ok, true);
    assert.equal(outcome.logs.find(({ event }) => event === 'decision').dnsOk, true);
  }
  const exhausted = await run(feed, {}, { ok: true }, now, { apiFlaky: { times: 9, status: 502 } });
  assert.deepEqual(exhausted.logs.find(({ event }) => event === 'decision').dnsFailure,
    { stage: 'dns_read', operation: 'lookup', code: 'invalid_json', priorMutationsConfirmed: 0, httpStatus: 502, attempts: 3 });
  assert.equal(exhausted.dnsCalls, 3);
  const unauthorized = await run(feed, {}, { ok: true }, now, { apiHttpOperation: 'lookup' });
  assert.equal(unauthorized.dnsCalls, 1);
  const mutation = await run(feed, {}, { ok: true }, now, { apiNetworkOperation: 'create' });
  assert.equal(mutation.dnsCalls, 2);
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
  assert.deepEqual(confirmed.dnsRecordLookups, devLookupFixture);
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
  assert.equal(failed.dnsCalls, 3);
});

test('dev custom hostname follows Madrid only when enabled; production and pages.dev stay separate', async () => {
  const blockedFeed = { lastUpdate: new Date(now).toISOString(), data: [row(ip, true)] };
  const clearFeed = { lastUpdate: new Date(now).toISOString(), data: [row(ip, false, '2026-10-14 15:04:12Z')] };
  const confirmedState = { 'feed-confirmation-state': JSON.stringify({ status: 'blocked', count: 1, pollId: String(now - 120_000), updatedAt: now }) };
  const env = { LALIGA_DEV_MADRID_ENABLED: 'true' };
  const shape = ({ name, type, content, proxied }) => ({ name, type, content, proxied });
  const devMadrid = { name: 'dev.senshac.com', type: 'A', content: '172.233.114.73', proxied: false };
  const devPages = { name: 'dev.senshac.com', type: 'CNAME', content: 'dev.senshac-frontend.pages.dev', proxied: true };

  // Enabled, confirmed blocked: dev goes to Madrid after production, log shows target.
  const blocked = await run(blockedFeed, confirmedState, { ok: true }, now, { env });
  assert.deepEqual(blocked.dnsWriteTargets.slice(-1).map(shape), [devMadrid]);
  assert.equal(blocked.dnsWriteTargets.length, 4);
  assert.ok(blocked.dnsWriteTargets.every(({ name }) => !name.endsWith('.pages.dev')));
  assert.equal(blocked.logs.find(({ event }) => event === 'decision').devTarget, 'madrid');
  assert.equal(blocked.logs.filter(({ event }) => event === 'dns_credentials').length, 1);

  // Enabled, first confirmation only (no cooldown): dev stays on Pages.
  const first = await run(blockedFeed, {}, { ok: true }, now, { env });
  assert.deepEqual(first.dnsWriteTargets.slice(-1).map(shape), [devPages]);

  // Enabled, clear after cooldown: dev returns to normal Pages routing.
  const cleared = await run(clearFeed, { 'feed-confirmation-state': JSON.stringify({ status: 'clear', count: 1, pollId: String(now - 120_000), updatedAt: now }) },
    { ok: true }, now, { env, devRecord: 'devMadrid' });
  assert.deepEqual(cleared.dnsWriteTargets.filter(({ name }) => name === 'dev.senshac.com').map(shape), [devPages]);
  assert.equal(cleared.dnsDeleteCalls, 1);

  // Disabled: a managed Madrid dev record is reverted; an unmanaged record is never touched.
  const revert = await run(clearFeed, {}, { ok: true }, now, { devRecord: 'devMadrid' });
  assert.equal(revert.dnsDeleteCalls, 1);
  assert.deepEqual(revert.dnsWriteTargets.filter(({ name }) => name === 'dev.senshac.com').map(shape), [devPages]);
  const untouched = await run(blockedFeed, confirmedState, { ok: true }, now, { devRecord: 'devUnmanaged' });
  assert.ok(untouched.dnsWriteTargets.every(({ name }) => name !== 'dev.senshac.com'));
  assert.equal(untouched.dnsUpdateTargets.length, 0);
  assert.equal(untouched.logs.find(({ event }) => event === 'decision').devTarget, 'cloudflare-if-managed');
  assert.equal(untouched.logs.find(({ event }) => event === 'decision').target, 'madrid');

  // Production failure: dev is never attempted.
  const prodFail = await run(blockedFeed, confirmedState, { ok: true }, now, { env, apiNetworkOperation: 'lookup', apiNetworkName: 'senshac.com' });
  assert.ok(!prodFail.dnsRecordLookups.includes('dev.senshac.com'));
  // Dev failure is scoped and reports prior production mutations.
  const devFail = await run(blockedFeed, confirmedState, { ok: true }, now, { env, apiNetworkOperation: 'lookup', apiNetworkName: 'dev.senshac.com' });
  const failure = devFail.logs.find(({ event }) => event === 'decision').dnsFailure;
  assert.equal(failure.scope, 'dev');
  assert.equal(failure.priorMutationsConfirmed, 3);
});
