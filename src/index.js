import { handleOgCardGenerate } from './_lib/og-cards.js';
import { environmentValue } from './_lib/environment.js';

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

const corsOrigins = new Set(['https://senshac.com', 'https://dev.senshac.com', 'https://dev.senshac-frontend.pages.dev']);
function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const allowed = corsOrigins.has(origin);
  return allowed ? { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' } : {};
}
function withCors(response, request) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(request))) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}
async function handleInquiry(request, env) {
  const path = new URL(request.url).pathname;
  if (!['/api/inquiry', '/en/api/contact', '/es/api/contact', '/ca/api/contact'].includes(path)) return json({ ok: false, error: 'not-found' }, 404);
  const lang = path.split('/')[1];
  const module = path === '/api/inquiry' ? await import('./api/inquiry.js') : await import(`./${lang}/api/contact.js`);
  const context = { request, env, params: { lang } };
  if (request.method === 'OPTIONS') return withCors(module.onRequestOptions?.(context) || new Response(null, { status: 204 }), request);
  const handler = module[`onRequest${request.method[0]}${request.method.slice(1).toLowerCase()}`] || module.onRequest;
  return withCors(handler ? await handler(context) : json({ ok: false, error: 'method-not-allowed' }, 405), request);
}
const LALIGA_FEED_URL = 'https://hayahora.futbol/estado/data.json';
const LALIGA_STATE_KEY = 'last-blocked-poll';
const LALIGA_COOLDOWN_MS = 15 * 60 * 1000;
const LALIGA_HOSTS = [
  'senshac.com',
  'www.senshac.com',
  'cutover.senshac.com',
  'media.senshac.com',
];
const CLOUDFLARE_RECORDS = [
  { name: 'senshac.com', type: 'CNAME', content: 'senshac-frontend.pages.dev', proxied: true },
  { name: 'www.senshac.com', type: 'CNAME', content: 'senshac-frontend.pages.dev', proxied: true },
  { name: 'cutover.senshac.com', type: 'CNAME', content: 'senshac-web.pages.dev', proxied: true },
  { name: 'media.senshac.com', type: 'A', content: '192.0.2.1', proxied: true },
];
const DNS_RECORD_COMMENT = 'Managed by Senshac LaLiga DNS toggle';
const MADRID_RECORDS = LALIGA_HOSTS.map((name) => ({
  name, type: 'A', content: '172.233.114.73', proxied: false, ttl: 60,
}));
for (const record of [...CLOUDFLARE_RECORDS, ...MADRID_RECORDS]) record.comment = DNS_RECORD_COMMENT;
const STATIC_ISP_IPS = new Set(['188.114.96.5', '188.114.97.5']);

function isIpv4(value) {
  return typeof value === 'string' && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)
    && value.split('.').every((part) => Number(part) <= 255);
}

async function resolveFrontendIps() {
  const ips = new Set(STATIC_ISP_IPS);
  for (const hostname of ['senshac-frontend.pages.dev', 'senshac-web.pages.dev', 'r2-origin.senshac.com']) {
    const response = await fetch(`https://cloudflare-dns.com/dns-query?name=${hostname}&type=A`, {
      headers: { Accept: 'application/dns-json' },
    });
    if (!response.ok) throw new Error('dns-resolution-failed');
    const data = await response.json();
    if (!data || !Array.isArray(data.Answer)) throw new Error('invalid-dns-response');
    for (const answer of data.Answer) if (answer.type === 1 && isIpv4(answer.data)) ips.add(answer.data);
  }
  return ips;
}

function activeBlockedIps(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.data)) return null;
  const blocked = new Set();
  for (const entry of data.data) {
    if (!entry || typeof entry !== 'object' || !isIpv4(entry.ip)) return null;
    if (entry.stateChanges == null || entry.stateChanges === '') continue;
    if (!Array.isArray(entry.stateChanges)) return null;
    if (entry.stateChanges.length === 0) continue;
    const latest = entry.stateChanges[entry.stateChanges.length - 1];
    if (!latest || typeof latest.state !== 'boolean'
      || typeof latest.timestamp !== 'string' || !Number.isFinite(Date.parse(latest.timestamp))) return null;
    if (latest.state) blocked.add(entry.ip);
  }
  return blocked;
}

async function applyDnsRecords(env, records) {
  const token = env.CLOUDFLARE_API_TOKEN;
  const zoneId = 'c5165b963b0ba5dcf4ddfd9fffefe6de';
  if (!token) return { ok: false, error: 'missing-cloudflare-token' };
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const base = `https://api.cloudflare.com/client/v4/zones/${zoneId}/dns_records`;
  for (const record of records) {
    const lookup = new URL(base);
    lookup.searchParams.set('name', record.name);
    const listed = await fetch(lookup, { headers });
    const data = await listed.json();
    if (!listed.ok || !data.success || !Array.isArray(data.result)) return { ok: false, error: 'dns-record-lookup-failed' };
    const managedTypes = new Set(['A', 'CNAME']);
    const matching = data.result.find((item) => item.name === record.name && item.type === record.type);
    const conflicting = data.result.filter((item) => item.name === record.name
      && item.type !== record.type && managedTypes.has(item.type));
    for (const existing of conflicting) {
      const deleted = await fetch(`${base}/${existing.id}`, { method: 'DELETE', headers });
      let deleteResult;
      try { deleteResult = await deleted.json(); } catch { deleteResult = null; }
      if (!deleted.ok || (deleteResult && !deleteResult.success)) {
        return { ok: false, error: `dns-record-delete-failed:${record.name}:${existing.type}` };
      }
    }
    if (matching) {
      const desiredFields = ['type', 'content', 'proxied', 'ttl', 'comment'];
      const drifted = desiredFields.some((field) => Object.hasOwn(record, field)
        && matching[field] !== record[field]);
      if (!drifted) continue;
      const response = await fetch(`${base}/${matching.id}`, {
        method: 'PUT', headers, body: JSON.stringify(record),
      });
      let result;
      try { result = await response.json(); } catch { result = null; }
      if (!response.ok || !result?.success) return { ok: false, error: `dns-record-update-failed:${record.name}` };
      continue;
    }
    const response = await fetch(base, {
      method: 'POST', headers,
      body: JSON.stringify(record),
    });
    let result;
    try { result = await response.json(); } catch { result = null; }
    if (!response.ok || !result?.success) return { ok: false, error: `dns-record-create-failed:${record.name}` };
  }
  return { ok: true };
}

async function changeoverLaLigaDns(env) {
  if (!env.LALIGA_STATE || typeof env.LALIGA_STATE.get !== 'function'
    || typeof env.LALIGA_STATE.put !== 'function') return { ok: false, error: 'missing-laliga-state-binding' };
  const feedResponse = await fetch(LALIGA_FEED_URL);
  if (!feedResponse.ok) return { ok: false, error: 'invalid-laliga-feed-response' };
  let feed;
  try { feed = await feedResponse.json(); } catch { return { ok: false, error: 'invalid-laliga-feed-response' }; }
  const blockedIps = activeBlockedIps(feed);
  if (!blockedIps) return { ok: false, error: 'invalid-laliga-feed-response' };
  let frontendIps;
  try { frontendIps = await resolveFrontendIps(); } catch { return { ok: false, error: 'dns-resolution-failed' }; }
  const matchingBlock = [...blockedIps].some((ip) => frontendIps.has(ip));
  const now = Date.now();
  let lastBlockedAt = Number(await env.LALIGA_STATE.get(LALIGA_STATE_KEY));
  if (!Number.isFinite(lastBlockedAt)) lastBlockedAt = 0;
  if (matchingBlock) {
    lastBlockedAt = now;
    await env.LALIGA_STATE.put(LALIGA_STATE_KEY, String(lastBlockedAt));
  }
  const useMadrid = matchingBlock || (lastBlockedAt > 0 && now - lastBlockedAt < LALIGA_COOLDOWN_MS);
  return applyDnsRecords(env, useMadrid ? MADRID_RECORDS : CLOUDFLARE_RECORDS);
}

async function handleAuth(request, env) {
  const url = new URL(request.url);
  const clientId = environmentValue(env, 'GITHUB_CLIENT_ID');
  if (!clientId) return new Response('GitHub OAuth client not configured', { status: 503 });
  const redirectUri = `${url.origin}/callback`;
  const authUrl = new URL('https://github.com/login/oauth/authorize');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('scope', 'repo,user');
  return Response.redirect(authUrl.toString(), 302);
}

async function handleCallback(request, env) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  if (!code) return new Response('Missing OAuth code', { status: 400 });
  const clientId = environmentValue(env, 'GITHUB_CLIENT_ID');
  const clientSecret = environmentValue(env, 'GITHUB_CLIENT_SECRET');
  if (!clientId || !clientSecret) {
    return new Response('GitHub OAuth secrets not configured', { status: 503 });
  }
  const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/og-cards/generate') return handleOgCardGenerate(request, env);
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
      return withCors(new Response(null, { status: 204 }), request);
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
      if (request.method === 'OPTIONS') return withCors(new Response(null, { status: 204 }), request);
      return withCors(await module.onRequestPost({ request, env, params: { lang } }), request);
    }
    return json({ ok: false, error: 'not-found' }, 404);
  },

  async scheduled(event, env, ctx) {
    if (event.cron === '*/2 * * * *') {
      ctx.waitUntil(changeoverLaLigaDns(env));
      return;
    }
    ctx.waitUntil(prunePagesDeployments(env));
  },
};
