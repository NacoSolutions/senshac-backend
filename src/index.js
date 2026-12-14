import { previewReturnOrigin } from './_lib/contact-return.mjs';

function json(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function timingSafeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function oauthPopupHtml(provider, status, content) {
  const payload = JSON.stringify(content).replace(/</g, '\\u003c');
  return `<!doctype html><html><body><script>
    (function() {
      function receiveMessage(e) {
        window.opener.postMessage('authorization:${provider}:${status}:' + ${JSON.stringify(payload)}, e.origin);
        window.removeEventListener('message', receiveMessage, false);
      }
      window.addEventListener('message', receiveMessage, false);
      window.opener.postMessage('authorizing:${provider}', '*');
    })();
  </script></body></html>`;
}

const corsOrigins = ['https://senshac.com', 'https://senshac-frontend.pages.dev'];
function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = env?.APP_ENV === 'preview' ? origin !== '' && origin === previewReturnOrigin(env) : corsOrigins.includes(origin) || /^https:\/\/[a-z0-9]+(?:-[a-z0-9]+)*\.senshac-frontend\.pages\.dev$/.test(origin);
  return allowed ? { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' } : {};
}
function withCors(response, request, env) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(request, env))) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}
async function handleInquiry(request, env) {
  const path = new URL(request.url).pathname;
  if (!['/api/inquiry', '/en/api/contact', '/es/api/contact', '/ca/api/contact'].includes(path)) return json({ ok: false, error: 'not-found' }, 404);
  const lang = path.split('/')[1];
  const module = path === '/api/inquiry' ? await import('./api/inquiry.js') : await import(`./${lang}/api/contact.js`);
  const context = { request, env, params: { lang } };
  if (request.method === 'OPTIONS') return withCors(module.onRequestOptions?.(context) || new Response(null, { status: 204 }), request, env);
  const handler = module[`onRequest${request.method[0]}${request.method.slice(1).toLowerCase()}`] || module.onRequest;
  return withCors(handler ? await handler(context) : json({ ok: false, error: 'method-not-allowed' }, 405), request, env);
}
const LALIGA_FEED_URL = 'https://hayahora.futbol/estado/data.json';
const LALIGA_STATE_KEY = 'last-blocked-poll';
const LALIGA_FEED_STATE_KEY = 'feed-confirmation-state';
const LALIGA_CONFIRMATIONS = 2;
const LALIGA_MAX_FEED_AGE_MS = 5 * 60 * 1000;
const LALIGA_COOLDOWN_MS = 15 * 60 * 1000;
const LALIGA_MONITORED_HOSTNAMES = [
  'senshac-frontend.pages.dev',
  'dev.senshac-frontend.pages.dev',
  'senshac.com',
  'dev.senshac.com',
];
const LALIGA_PRODUCTION_DNS_HOSTS = [
  'senshac.com',
  'www.senshac.com',
  'media.senshac.com',
];
const CLOUDFLARE_RECORDS = [
  { name: 'senshac.com', type: 'CNAME', content: 'senshac-frontend.pages.dev', proxied: true },
  { name: 'www.senshac.com', type: 'CNAME', content: 'senshac-frontend.pages.dev', proxied: true },
  { name: 'media.senshac.com', type: 'A', content: '192.0.2.1', proxied: true },
];
const DNS_RECORD_COMMENT = 'Managed by Senshac LaLiga DNS toggle';
const MADRID_RECORDS = LALIGA_PRODUCTION_DNS_HOSTS.map((name) => ({
  name, type: 'A', content: '172.233.114.73', proxied: false, ttl: 60,
}));
// Dev custom hostname follows the production decision but is managed separately and restores to its own dev Pages target.
// pages.dev hostnames are monitor-only and never written.
const DEV_CLOUDFLARE_RECORDS = [
  { name: 'dev.senshac.com', type: 'CNAME', content: 'dev.senshac-frontend.pages.dev', proxied: true },
];
const DEV_MADRID_RECORDS = DEV_CLOUDFLARE_RECORDS.map(({ name }) => ({
  name, type: 'A', content: '172.233.114.73', proxied: false, ttl: 60,
}));
for (const record of [...CLOUDFLARE_RECORDS, ...MADRID_RECORDS, ...DEV_CLOUDFLARE_RECORDS, ...DEV_MADRID_RECORDS]) {
  record.comment = DNS_RECORD_COMMENT;
}
const STATIC_ISP_IPS = new Set(['188.114.96.5', '188.114.97.5']);

class StageFailure extends Error {
  constructor(stage, code, details = {}) {
    super(code);
    this.stage = stage;
    this.code = code;
    Object.assign(this, details);
  }
}

function safeFailureDetails(error) {
  if (!(error instanceof StageFailure)) return { stage: 'unknown', code: 'unhandled' };
  return {
    stage: error.stage,
    code: error.code,
    ...(Number.isInteger(error.httpStatus) ? { httpStatus: error.httpStatus } : {}),
    ...(Number.isInteger(error.dnsStatus) ? { dnsStatus: error.dnsStatus } : {}),
  };
}

function isIpv4(value) {
  return typeof value === 'string' && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)
    && value.split('.').every((part) => Number(part) <= 255);
}

async function resolveFrontendIps() {
  const ips = new Set(STATIC_ISP_IPS);
  let unresolvedHostCount = 0;
  for (const hostname of LALIGA_MONITORED_HOSTNAMES) {
    let response;
    try {
      response = await fetch(`https://cloudflare-dns.com/dns-query?name=${hostname}&type=A`, {
        headers: { Accept: 'application/dns-json' },
      });
    } catch { throw new StageFailure('dns_resolution', 'request_failed'); }
    if (!response.ok) throw new StageFailure('dns_resolution', 'http_status', { httpStatus: response.status });
    let data;
    try { data = await response.json(); } catch {
      throw new StageFailure('dns_resolution', 'invalid_json', { httpStatus: response.status });
    }
    if (data?.Status === 3) {
      unresolvedHostCount++;
      continue;
    }
    if (!data || !Array.isArray(data.Answer)) {
      throw new StageFailure('dns_resolution', 'invalid_response', {
        httpStatus: response.status,
        ...(Number.isInteger(data?.Status) ? { dnsStatus: data.Status } : {}),
      });
    }
    for (const answer of data.Answer) if (answer.type === 1 && isIpv4(answer.data)) ips.add(answer.data);
  }
  return { ips, unresolvedHostCount };
}

function activeBlockedIps(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.data)) return null;
  const blocked = new Set();
  let validRows = 0;
  let invalidRows = 0;
  for (const entry of data.data) {
    if (!entry || typeof entry !== 'object' || !isIpv4(entry.ip)
      || !Array.isArray(entry.stateChanges) || entry.stateChanges.length === 0) {
      invalidRows++;
      continue;
    }
    let previousTimestamp = -Infinity;
    let valid = true;
    for (const change of entry.stateChanges) {
      const timestamp = Date.parse(change?.timestamp);
      if (typeof change?.state !== 'boolean' || !Number.isFinite(timestamp) || timestamp < previousTimestamp) {
        valid = false;
        break;
      }
      previousTimestamp = timestamp;
    }
    if (!valid) { invalidRows++; continue; }
    validRows++;
    const latest = entry.stateChanges[entry.stateChanges.length - 1];
    if (latest.state) blocked.add(entry.ip);
  }
  return { blocked, validRows, invalidRows, totalRows: data.data.length };
}

function classifyFeed(feed, monitoredIps, now = Date.now()) {
  const observedAt = Date.parse(feed?.lastUpdate);
  if (!Number.isFinite(observedAt) || observedAt > now || now - observedAt > LALIGA_MAX_FEED_AGE_MS) {
    return { status: 'unknown', reason: 'stale-or-invalid-feed-observation' };
  }
  const parsed = activeBlockedIps(feed);
  if (!parsed || parsed.validRows === 0) return { status: 'unknown', ...parsed };
  const relevant = [...parsed.blocked].filter((ip) => monitoredIps.has(ip));
  // lastUpdate describes when the feed was observed; stateChanges timestamps describe
  // historical transitions and can remain unchanged across fresh feed polls.
  const relevantRows = (feed.data || []).filter((row) => row && monitoredIps.has(row.ip));
  for (const row of relevantRows) {
    if (!Array.isArray(row.stateChanges) || row.stateChanges.length === 0) return { status: 'unknown', ...parsed };
    const latest = row.stateChanges[row.stateChanges.length - 1];
    if (typeof latest?.state !== 'boolean') return { status: 'unknown', ...parsed };
  }
  if (relevant.length) return { status: 'blocked', ...parsed };
  if (relevantRows.length) return { status: 'clear', ...parsed };
  return { status: 'unknown', ...parsed };
}

function parseState(value) {
  if (!value) return { status: 'unknown', count: 0 };
  try {
    const parsed = JSON.parse(value);
    return ['blocked', 'clear'].includes(parsed.status) && Number.isFinite(parsed.count)
      ? parsed : { status: 'unknown', count: 0 };
  } catch { return { status: 'unknown', count: 0 }; }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function dnsApiErrorCodes(data) {
  if (!Array.isArray(data?.errors)) return [];
  return data.errors.slice(0, 5)
    .map((error) => error?.code)
    .filter(Number.isInteger);
}

function dnsApiFailure(stage, operation, code, response, data, priorMutationsConfirmed, extra = {}) {
  const apiErrorCodes = dnsApiErrorCodes(data);
  return {
    ok: false,
    failure: {
      stage, operation, code, priorMutationsConfirmed,
      ...(Number.isInteger(response?.status) ? { httpStatus: response.status } : {}),
      ...(apiErrorCodes.length ? { apiErrorCodes } : {}),
      ...extra,
    },
  };
}

const DNS_LOOKUP_MAX_ATTEMPTS = 3;
const DNS_LOOKUP_RETRY_DELAY_MS = 250;
const isRetryableStatus = (status) => status === 429 || (status >= 500 && status <= 599);
const safeErrorName = (error) => (typeof error?.name === 'string' && /^[A-Za-z]{1,32}$/.test(error.name)
  ? error.name : 'unknown');

// Retries only idempotent lookups, and only for transport failures, 429, or 5xx.
// Mutations are never retried; auth errors and invalid bodies fail immediately.
async function requestDnsApi(url, options, stage, operation, priorMutationsConfirmed) {
  // Constructing the Request validates URL, method and header values without any network I/O,
  // so a TypeError here is separated from a genuine transport failure.
  try { new Request(String(url), options); } catch (error) {
    return dnsApiFailure(stage, operation, 'request_invalid', null, null, priorMutationsConfirmed,
      { errorName: safeErrorName(error) });
  }
  const maxAttempts = operation === 'lookup' ? DNS_LOOKUP_MAX_ATTEMPTS : 1;
  for (let attempt = 1; ; attempt++) {
    const attempts = attempt > 1 ? { attempts: attempt } : {};
    const canRetry = attempt < maxAttempts;
    let response;
    try { response = await fetch(String(url), options); } catch (error) {
      if (canRetry) { await sleep(DNS_LOOKUP_RETRY_DELAY_MS * attempt); continue; }
      return dnsApiFailure(stage, operation, 'network_error', null, null, priorMutationsConfirmed,
        { errorName: safeErrorName(error), ...attempts });
    }
    if (canRetry && isRetryableStatus(response.status)) {
      await response.body?.cancel?.().catch(() => {});
      await sleep(DNS_LOOKUP_RETRY_DELAY_MS * attempt);
      continue;
    }
    let data;
    try { data = await response.json(); } catch {
      return dnsApiFailure(stage, operation, 'invalid_json', response, null, priorMutationsConfirmed, attempts);
    }
    if (!response.ok) return dnsApiFailure(stage, operation, 'http_error', response, data, priorMutationsConfirmed, attempts);
    if (data?.success !== true) return dnsApiFailure(stage, operation, 'api_error', response, data, priorMutationsConfirmed, attempts);
    if (operation === 'lookup' && (!Array.isArray(data.result)
      || data.result.some((item) => !item || typeof item.name !== 'string' || typeof item.type !== 'string' || typeof item.id !== 'string'))) {
      return dnsApiFailure(stage, operation, 'invalid_result', response, data, priorMutationsConfirmed, attempts);
    }
    return { ok: true, data };
  }
}

// Boolean-only description of the token; never exposes its value, length or characters.
function credentialShape(token) {
  if (typeof token !== 'string') return {};
  let headerValueValid = true;
  try { new Headers({ Authorization: `Bearer ${token}` }); } catch { headerValueValid = false; }
  return {
    apiTokenHeaderValid: headerValueValid,
    apiTokenEdgeWhitespace: token !== token.trim(),
    apiTokenPrintableAscii: /^[\x21-\x7e]+$/.test(token),
  };
}

async function applyDnsRecords(env, records, log, { logCredentials = true } = {}) {
  const token = env.CLOUDFLARE_API_TOKEN;
  const zoneId = 'c5165b963b0ba5dcf4ddfd9fffefe6de';
  const tokenPresent = typeof token === 'string' && token.length > 0;
  if (logCredentials) log('dns_credentials', { apiTokenPresent: tokenPresent, ...credentialShape(token) });
  if (!tokenPresent) {
    return { ok: false, failure: { stage: 'credentials', operation: 'token_check', code: 'missing_token', priorMutationsConfirmed: 0 } };
  }
  const readHeaders = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  const headers = { ...readHeaders, 'Content-Type': 'application/json' };
  const base = `https://api.cloudflare.com/client/v4/zones/${zoneId}/dns_records`;
  let mutationsConfirmed = 0;
  for (const record of records) {
    const lookup = new URL(base);
    lookup.searchParams.set('name', record.name);
    const listed = await requestDnsApi(lookup, { method: 'GET', headers: readHeaders }, 'dns_read', 'lookup', mutationsConfirmed);
    if (!listed.ok) return listed;
    const data = listed.data;
    const managedTypes = new Set(['A', 'CNAME']);
    const matching = data.result.find((item) => item.name === record.name && item.type === record.type);
    const conflicting = data.result.filter((item) => item.name === record.name
      && item.type !== record.type && managedTypes.has(item.type));
    for (const existing of conflicting) {
      const deleted = await requestDnsApi(`${base}/${existing.id}`, { method: 'DELETE', headers }, 'dns_mutation', 'delete', mutationsConfirmed);
      if (!deleted.ok) return deleted;
      mutationsConfirmed++;
    }
    if (matching) {
      const desiredFields = ['type', 'content', 'proxied', 'ttl', 'comment'];
      const drifted = desiredFields.some((field) => Object.hasOwn(record, field)
        && matching[field] !== record[field]);
      if (!drifted) continue;
      const updated = await requestDnsApi(`${base}/${matching.id}`, {
        method: 'PUT', headers, body: JSON.stringify(record),
      }, 'dns_mutation', 'update', mutationsConfirmed);
      if (!updated.ok) return updated;
      mutationsConfirmed++;
      continue;
    }
    const created = await requestDnsApi(base, {
      method: 'POST', headers,
      body: JSON.stringify(record),
    }, 'dns_mutation', 'create', mutationsConfirmed);
    if (!created.ok) return created;
    mutationsConfirmed++;
  }
  return { ok: true, mutationsConfirmed };
}

async function changeoverLaLigaDns(env, scheduledTime) {
  const log = (event, details = {}) => console.log(JSON.stringify({ component: 'laliga-dns', event, ...details }));
  try {
    if (!env.LALIGA_STATE || typeof env.LALIGA_STATE.get !== 'function'
      || typeof env.LALIGA_STATE.put !== 'function') throw new StageFailure('kv_read', 'binding_missing');
    let feedResponse;
    try { feedResponse = await fetch(LALIGA_FEED_URL); } catch {
      throw new StageFailure('feed_fetch', 'request_failed');
    }
    if (!feedResponse.ok) throw new StageFailure('feed_status', 'http_status', { httpStatus: feedResponse.status });
    let feed;
    try { feed = await feedResponse.json(); } catch {
      throw new StageFailure('feed_json', 'invalid_json', { httpStatus: feedResponse.status });
    }
    const { ips: frontendIps, unresolvedHostCount } = await resolveFrontendIps();
    if (unresolvedHostCount) log('dns_resolution', { code: 'nxdomain', dnsStatus: 3, unresolvedHostCount });
    const evidence = unresolvedHostCount
      ? { status: 'unknown', reason: 'unresolved-monitored-host' }
      : classifyFeed(feed, frontendIps);
    const now = Date.now();
    let priorValue;
    try { priorValue = await env.LALIGA_STATE.get(LALIGA_FEED_STATE_KEY); } catch {
      throw new StageFailure('kv_read', 'read_failed');
    }
    const prior = parseState(priorValue);
    const pollId = Number.isFinite(scheduledTime) ? String(scheduledTime) : null;
    let streak = prior.status === evidence.status ? prior.count : 0;
    if (evidence.status === 'unknown') streak = 0;
    else if (pollId && prior.pollId !== pollId) streak++;
    const confirmed = evidence.status !== 'unknown' && streak >= LALIGA_CONFIRMATIONS;
    const next = { status: evidence.status, count: streak, pollId, updatedAt: now };
    try { await env.LALIGA_STATE.put(LALIGA_FEED_STATE_KEY, JSON.stringify(next)); } catch {
      throw new StageFailure('kv_write', 'write_failed');
    }
    if (evidence.status === 'unknown' || !pollId) {
      const reason = evidence.reason || (!pollId ? 'missing-scheduled-time' : 'unknown-feed-evidence');
      log('decision', { status: 'unknown', reason, confirmations: streak, confirmed: false, target: 'none', dnsOk: null });
      return { ok: false, error: reason };
    }
    let lastBlockedValue;
    try { lastBlockedValue = await env.LALIGA_STATE.get(LALIGA_STATE_KEY); } catch {
      throw new StageFailure('kv_read', 'read_failed');
    }
    let lastBlockedAt = Number(lastBlockedValue);
    if (!Number.isFinite(lastBlockedAt)) lastBlockedAt = 0;
    if (confirmed && evidence.status === 'blocked') {
      lastBlockedAt = now;
      try { await env.LALIGA_STATE.put(LALIGA_STATE_KEY, String(lastBlockedAt)); } catch {
        throw new StageFailure('kv_write', 'write_failed');
      }
    }
    const useMadrid = (confirmed && evidence.status === 'blocked')
      || (lastBlockedAt > 0 && now - lastBlockedAt < LALIGA_COOLDOWN_MS);
    let result = await applyDnsRecords(env, useMadrid ? MADRID_RECORDS : CLOUDFLARE_RECORDS, log);
    if (result.ok) {
      const dev = await applyDnsRecords(env, useMadrid ? DEV_MADRID_RECORDS : DEV_CLOUDFLARE_RECORDS, log, { logCredentials: false });
      result = dev.ok ? { ok: true, mutationsConfirmed: result.mutationsConfirmed + dev.mutationsConfirmed }
        : { ...dev, failure: { ...dev.failure, scope: 'dev', priorMutationsConfirmed: (dev.failure?.priorMutationsConfirmed ?? 0) + result.mutationsConfirmed } };
    }
    log('decision', {
      devTarget: useMadrid ? 'madrid' : 'cloudflare',
      status: evidence.status,
      confirmations: streak,
      confirmed,
      invalidRows: evidence.invalidRows,
      totalRows: evidence.totalRows,
      target: useMadrid ? 'madrid' : 'cloudflare',
      dnsOk: result.ok,
      ...(result.failure ? { dnsFailure: result.failure } : {}),
    });
    return result;
  } catch (error) {
    log('error', safeFailureDetails(error));
    return { ok: false, error: error?.message || 'laliga-failover-failed' };
  }
}

async function handleAuth(request, env) {
  const url = new URL(request.url);
  if (!env.GITHUB_CLIENT_ID) return new Response('GITHUB_CLIENT_ID not configured', { status: 503 });
  const redirectUri = `${url.origin}/callback`;
  const authUrl = new URL('https://github.com/login/oauth/authorize');
  authUrl.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('scope', 'repo,user');
  return Response.redirect(authUrl.toString(), 302);
}

async function handleCallback(request, env) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  if (!code) return new Response('Missing OAuth code', { status: 400 });
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
    return new Response('GitHub OAuth secrets not configured', { status: 503 });
  }
  const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
    }),
  });
  const data = await tokenRes.json();
  if (!tokenRes.ok || data.error || !data.access_token) {
    return new Response(oauthPopupHtml('github', 'error', data), {
      status: 400,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
  return new Response(
    oauthPopupHtml('github', 'success', { token: data.access_token, provider: 'github' }),
    { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
}
async function handleConsultation(request, env) {
  const module = await import('./_lib/consultation.js');
  const context = { request, env };
  if (request.method === 'OPTIONS') return module.onRequestOptions(context);
  const handler = module[`onRequest${request.method[0]}${request.method.slice(1).toLowerCase()}`];
  return handler ? handler(context) : json({ ok: false, error: 'method-not-allowed' }, 405);
}

async function handleMediaUpload(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!env.MEDIA_UPLOAD_TOKEN || !timingSafeEqual(token, env.MEDIA_UPLOAD_TOKEN)) {
    return json({ ok: false, error: 'unauthorized' }, 401);
  }
  const formData = await request.formData();
  const file = formData.get('file');
  const key = String(formData.get('key') || '').replace(/^\/+/, '');
  const dispatch = formData.get('dispatch') !== 'false';
  if (!(file instanceof File) || !key || key.includes('..')) {
    return json({ ok: false, error: 'invalid-file-or-key' }, 400);
  }
  await env.MEDIA_RAW.put(key, file.stream(), {
    httpMetadata: { contentType: file.type || 'application/octet-stream' },
  });

  let dispatched = false;
  if (dispatch && env.GITHUB_DISPATCH_TOKEN && env.MEDIA_RUNNER_REPO) {
    const ghRes = await fetch(`https://api.github.com/repos/${env.MEDIA_RUNNER_REPO}/dispatches`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'senshac-backend',
      },
      body: JSON.stringify({
        event_type: 'process-media',
        client_payload: { raw_key: key },
      }),
    });
    dispatched = ghRes.ok;
  }
  return json({ ok: true, key, bucket: 'senshac-media-raw', dispatched });
}

async function prunePagesDeployments(env) {
  const token = env.CLOUDFLARE_API_TOKEN;
  const accountId = env.CLOUDFLARE_ACCOUNT_ID || '41d4ea19fb0990f630257332c927aedb';
  const project = env.PAGES_PROJECT || 'senshac-frontend';
  if (!token) return { ok: false, error: 'missing-cloudflare-token' };
  const base = `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${project}`;
  const headers = { Authorization: `Bearer ${token}` };
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const res = await fetch(`${base}/deployments?per_page=25&page=${page}`, { headers });
    const data = await res.json();
    if (!data.success) break;
    const list = data.result || [];
    all.push(...list);
    if (list.length < 25) break;
  }
  const toDelete = all.slice(20);
  let deleted = 0;
  for (let i = 0; i < toDelete.length; i += 10) {
    const batch = toDelete.slice(i, i + 10);
    const results = await Promise.all(
      batch.map((d) =>
        fetch(`${base}/deployments/${d.id}?force=true`, { method: 'DELETE', headers }).then((r) => r.ok),
      ),
    );
    deleted += results.filter(Boolean).length;
  }
  return { ok: true, total: all.length, deleted, kept: Math.min(all.length, 20) };
}

// Preview Workers expose only the form endpoints and health; no OAuth, media, or DNS surface.
const PREVIEW_ROUTES = new Set(['/health', '/api/inquiry', '/api/consultation', '/api/consultation/availability', '/en/api/contact', '/es/api/contact', '/ca/api/contact', '/en/contact', '/es/contact', '/ca/contact']);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (env.APP_ENV === 'preview' && !PREVIEW_ROUTES.has(url.pathname)) return json({ ok: false, error: 'not-found' }, 404);
    if (['/api/consultation', '/api/consultation/availability'].includes(url.pathname) && ['GET', 'POST', 'OPTIONS'].includes(request.method)) {
      return handleConsultation(request, env);
    }
    if (['/api/inquiry', '/en/api/contact', '/es/api/contact', '/ca/api/contact'].includes(url.pathname) && ['GET', 'POST', 'OPTIONS'].includes(request.method)) {
      return handleInquiry(request, env);
    }
    if (request.method === 'GET' && url.pathname === '/health') {
      return json({ ok: true, service: 'senshac-backend' });
    }
    if (request.method === 'OPTIONS' && ['/api/inquiry', '/en/api/contact', '/es/api/contact', '/ca/api/contact'].includes(url.pathname)) {
      return withCors(new Response(null, { status: 204 }), request, env);
    }
    if (request.method === 'GET' && url.pathname === '/auth') {
      return handleAuth(request, env);
    }
    if (request.method === 'GET' && url.pathname === '/callback') {
      return handleCallback(request, env);
    }
    if (request.method === 'POST' && url.pathname === '/api/media/upload') {
      return handleMediaUpload(request, env);
    }
    if (['/en/contact', '/es/contact', '/ca/contact'].includes(url.pathname) && ['POST', 'OPTIONS'].includes(request.method)) {
      const lang = url.pathname.split('/')[1];
      const module = await import(`./${lang}/api/contact.js`);
      if (request.method === 'OPTIONS') return withCors(new Response(null, { status: 204 }), request, env);
      return withCors(await module.onRequestPost({ request, env, params: { lang } }), request, env);
    }
    return json({ ok: false, error: 'not-found' }, 404);
  },

  async scheduled(event, env, ctx) {
    if (env.APP_ENV === 'preview') return;
    if (event.cron === '*/2 * * * *') {
      const scheduledTime = Number.isFinite(event.scheduledTime) ? event.scheduledTime : null;
      const log = (name, details = {}) => console.log(JSON.stringify({ component: 'laliga-dns', event: name, scheduledTime, ...details }));
      log('cron_entry');
      const run = changeoverLaLigaDns(env, event.scheduledTime);
      ctx.waitUntil(run.then(
        (result) => {
          log('cron_exit', { ok: result?.ok === true });
          return result;
        },
        (error) => {
          log('cron_error', { errorType: error instanceof Error ? 'Error' : 'unknown-error' });
          return { ok: false };
        },
      ));
      return;
    }
    ctx.waitUntil(prunePagesDeployments(env));
  },
};
