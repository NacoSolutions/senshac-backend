import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';
import { contactReturnPaths, isTrustedContactOrigin, safeContactReturnUrl } from '../src/_lib/contact-return.mjs';

const backendUrl = 'https://api.senshac.com/en/contact';

test('trusts production Senshac and Pages origins plus Pages previews', () => {
  for (const origin of [
    'https://senshac.com',
    'https://senshac-frontend.pages.dev',
    'https://feature-branch.senshac-frontend.pages.dev',
    'https://fix-123.preview.senshac-frontend.pages.dev',
  ]) assert.equal(isTrustedContactOrigin(origin), true, origin);
});

test('rejects untrusted or deceptive origins', () => {
  for (const origin of [
    'https://evil.example',
    'https://senshac.com.evil.example',
    'https://evil-senshac-frontend.pages.dev',
    'http://senshac.com',
    'https://foo.senshac-frontend.pages.dev.evil.example',
    'https://senshac-frontend.pages.dev:444',
  ]) assert.equal(isTrustedContactOrigin(origin), false, origin);
});

test('allows only expected localized contact and consultation paths', () => {
  assert.deepEqual([...contactReturnPaths('en')], [
    '/en/contact',
    '/en/contact/',
    '/en/contact/guided/',
    '/en/consultation',
    '/en/consultation/',
    '/en/methods/consultation',
  ]);
  for (const path of ['/en/contact/guided', '/en/contact//', '/en/consultation//', '/es/contact/', '/en/admin', '//evil.example']) {
    const request = new Request(backendUrl, { headers: { Referer: `https://senshac.com${path}` } });
    assert.equal(safeContactReturnUrl(request, 'en').pathname, '/en/contact', path);
  }
});

test('uses trusted cross-origin referer path and preserves its query', () => {
  const request = new Request(backendUrl, {
    headers: { Referer: 'https://feature-branch.senshac-frontend.pages.dev/en/contact/guided/?situation=growth&service=integral&keep=1' },
  });
  const url = safeContactReturnUrl(request, 'en');
  assert.equal(url.origin, 'https://feature-branch.senshac-frontend.pages.dev');
  assert.equal(url.pathname, '/en/contact/guided/');
  assert.equal(url.search, '?situation=growth&service=integral&keep=1');
});

test('uses the bare Pages production origin for direct contact returns', () => {
  const request = new Request(backendUrl, {
    headers: { Referer: 'https://senshac-frontend.pages.dev/en/contact?mode=direct&source=pages' },
  });
  const url = safeContactReturnUrl(request, 'en');
  assert.equal(url.origin, 'https://senshac-frontend.pages.dev');
  assert.equal(url.pathname, '/en/contact');
  assert.equal(url.search, '?mode=direct&source=pages');
});

test('keeps same-origin return behavior', () => {
  const request = new Request(backendUrl, {
    headers: { Referer: 'https://api.senshac.com/en/consultation?from=same-origin' },
  });
  const url = safeContactReturnUrl(request, 'en', '/en/consultation');
  assert.equal(url.href, 'https://api.senshac.com/en/consultation?from=same-origin');
});

test('only uses Origin when it names an allowed localized path root', () => {
  const request = new Request(backendUrl, {
    headers: { Origin: 'https://senshac.com/en/contact', Referer: 'https://senshac.com/en/contact?mode=direct' },
  });
  assert.equal(safeContactReturnUrl(request, 'en').href, 'https://senshac.com/en/contact?mode=direct');
});

test('contact preflight allows bare Pages production origin and previews', async () => {
  for (const origin of [
    'https://senshac-frontend.pages.dev',
    'https://feature-branch.senshac-frontend.pages.dev',
    'https://senshac.com',
  ]) {
    const response = await worker.fetch(new Request('https://api.senshac.com/en/contact', {
      method: 'OPTIONS', headers: { Origin: origin },
    }), {});
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  }
});

test('contact preflight rejects untrusted origins', async () => {
  const response = await worker.fetch(new Request('https://api.senshac.com/en/contact', {
    method: 'OPTIONS', headers: { Origin: 'https://evil.example' },
  }), {});
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
});

test('accepts canonical trailing-slash returns for every language and trusted host', () => {
  for (const lang of ['en', 'es', 'ca']) for (const page of ['contact', 'consultation']) {
    for (const origin of ['https://senshac.com', 'https://senshac-frontend.pages.dev', 'https://pr-119.senshac-frontend.pages.dev']) {
      for (const path of [`/${lang}/${page}/`, `/${lang}/${page}`]) {
        const request = new Request(`https://api.senshac.com/${lang}/api/contact`, { headers: { Referer: `${origin}${path}?x=1` } });
        const url = safeContactReturnUrl(request, lang);
        assert.equal(url.href, `${origin}${path}?x=1`);
        url.searchParams.set('contact_success', '1');
        assert.equal(url.pathname, path);
      }
    }
  }
});

test('malicious return inputs fall back to localized contact on the backend origin', () => {
  for (const referer of [
    'https://evil.example/en/contact/',
    'https://senshac.com.evil.example/en/consultation/',
    'https://senshac.com@evil.example/en/contact/',
    'javascript:alert(1)',
    '//evil.example/en/contact/',
    'https://dev.senshac.com/en/contact/',
  ]) {
    const request = new Request('https://api.senshac.com/en/api/contact', { headers: { Referer: referer } });
    assert.equal(safeContactReturnUrl(request, 'en').href, 'https://api.senshac.com/en/contact', referer);
  }
});

test('trusted-origin referers with non-allowlisted paths use the fallback path on that origin only', () => {
  for (const referer of [
    'https://senshac.com/en/contact/../admin',
    'https://senshac.com/en/contact%2F..%2Fadmin',
    'https://senshac.com//evil.example/en/contact/',
    'https://senshac.com/en/admin',
  ]) {
    const request = new Request('https://api.senshac.com/en/api/contact', { headers: { Referer: referer } });
    assert.equal(safeContactReturnUrl(request, 'en').href, 'https://senshac.com/en/contact', referer);
  }
});

test('discovery JSON advertises the api host inquiry endpoint', async () => {
  const response = await worker.fetch(new Request('https://api.senshac.com/api/inquiry'), {});
  assert.equal((await response.json()).endpoint, 'https://api.senshac.com/api/inquiry');
});

test('POST /{lang}/api/contact redirects validation errors to the canonical trailing-slash page', async () => {
  for (const lang of ['en', 'es', 'ca']) for (const mode of ['direct', 'consultation']) {
    const page = mode === 'direct' ? 'contact' : 'consultation';
    const body = new FormData();
    body.set('mode', mode);
    const response = await worker.fetch(new Request(`https://api.senshac.com/${lang}/api/contact`, {
      method: 'POST', body, headers: { Referer: `https://senshac.com/${lang}/${page}/` },
    }), {});
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('Location'), `https://senshac.com/${lang}/${page}/?contact_error=missingFields`);
  }
});

const previewEnv = { APP_ENV: 'preview', PREVIEW_RETURN_ORIGIN: 'https://dev.senshac-frontend.pages.dev' };

test('preview return origin is trusted only when APP_ENV is preview', () => {
  const request = new Request('https://x.workers.dev/en/api/contact', { headers: { Referer: `${previewEnv.PREVIEW_RETURN_ORIGIN}/en/contact/?a=1` } });
  assert.equal(safeContactReturnUrl(request, 'en', '/en/contact', previewEnv).href, `${previewEnv.PREVIEW_RETURN_ORIGIN}/en/contact/?a=1`);
  assert.equal(safeContactReturnUrl(request, 'en', '/en/contact', { PREVIEW_RETURN_ORIGIN: previewEnv.PREVIEW_RETURN_ORIGIN }).origin, previewEnv.PREVIEW_RETURN_ORIGIN); // non-preview: pages.dev wildcard still applies
  const prod = new Request('https://x.workers.dev/en/api/contact', { headers: { Referer: 'https://senshac.com/en/contact/' } });
  assert.equal(safeContactReturnUrl(prod, 'en', '/en/contact', previewEnv).origin, 'https://x.workers.dev', 'preview must not return to production origin');
  for (const bad of ['http://dev.senshac-frontend.pages.dev', 'https://evil.example/path', '*', 'https://evil.example/']) {
    const other = new Request('https://x.workers.dev/en/api/contact', { headers: { Referer: 'https://evil.example/en/contact/' } });
    assert.equal(safeContactReturnUrl(other, 'en', '/en/contact', { APP_ENV: 'preview', PREVIEW_RETURN_ORIGIN: bad }).origin, 'https://x.workers.dev', bad);
  }
});

test('preview worker exposes only form routes, scopes CORS, and skips cron', async () => {
  for (const path of ['/auth', '/callback', '/api/media/upload']) {
    const res = await worker.fetch(new Request(`https://x.workers.dev${path}`, { method: 'POST' }), previewEnv);
    assert.equal(res.status, 404, path);
  }
  assert.equal((await worker.fetch(new Request('https://x.workers.dev/health'), previewEnv)).status, 200);
  const ok = await worker.fetch(new Request('https://x.workers.dev/en/contact', { method: 'OPTIONS', headers: { Origin: previewEnv.PREVIEW_RETURN_ORIGIN } }), previewEnv);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), previewEnv.PREVIEW_RETURN_ORIGIN);
  const no = await worker.fetch(new Request('https://x.workers.dev/en/contact', { method: 'OPTIONS', headers: { Origin: 'https://senshac.com' } }), previewEnv);
  assert.equal(no.headers.get('Access-Control-Allow-Origin'), null);
  let touched = false;
  const env = { ...previewEnv, get LALIGA_STATE() { touched = true; return {}; } };
  await worker.scheduled({ cron: '*/2 * * * *', scheduledTime: Date.now() }, env, { waitUntil() { touched = true; } });
  assert.equal(touched, false);
});

test('preview contact form mock: redirects to preview origin, sends via mocked Resend only', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), to: JSON.parse(init.body).to }); return new Response('{"id":"mock"}', { status: 200 }); };
  try {
    const form = new FormData();
    for (const [k, v] of Object.entries({ mode: 'direct', name: 'Test', email: 'a@example.com', message: 'hello there, mock', privacy: 'accepted', 'cf-turnstile-response': 't' })) form.set(k, v);
    const env = { ...previewEnv, RESEND_API_KEY: 'mock', CONTACT_EMAIL: 'recipient@example.com' };
    const res = await worker.fetch(new Request('https://x.workers.dev/en/api/contact', { method: 'POST', body: form, headers: { Referer: `${previewEnv.PREVIEW_RETURN_ORIGIN}/en/contact/` } }), env);
    assert.equal(res.status, 303);
    assert.equal(new URL(res.headers.get('Location')).origin, previewEnv.PREVIEW_RETURN_ORIGIN);
    // No Turnstile secret + no override => fail closed, no email.
    assert.equal(calls.length, 0);
    assert.match(res.headers.get('Location'), /contact_error=/);
    const ok = await worker.fetch(new Request('https://x.workers.dev/en/api/contact', { method: 'POST', body: form, headers: { Referer: `${previewEnv.PREVIEW_RETURN_ORIGIN}/en/contact/` } }), { ...env, ALLOW_UNVERIFIED_TURNSTILE: 'true' });
    assert.match(ok.headers.get('Location'), /contact_success=1/);
    assert.deepEqual(calls.map((c) => [c.url, c.to]), [['https://api.resend.com/emails', 'recipient@example.com']]);
  } finally { globalThis.fetch = realFetch; }
});

test('origin-only Origin/Referer (strict-origin-when-cross-origin) returns to trusted origin with handler fallback', () => {
  for (const origin of ['https://senshac.com', 'https://senshac-frontend.pages.dev', 'https://feature.senshac-frontend.pages.dev'])
    for (const headers of [{ Origin: origin, Referer: `${origin}/` }, { Origin: origin }, { Referer: `${origin}/` }])
      for (const [fallback, path] of [['/en/contact', '/en/contact'], ['/en/consultation', '/en/consultation']]) {
        const request = new Request('https://api.senshac.com/en/api/contact', { method: 'POST', headers });
        assert.equal(safeContactReturnUrl(request, 'en', fallback).href, `${origin}${path}`, JSON.stringify(headers));
      }
});

test('exact Referer path wins over fallback; mismatched Referer origin is ignored', () => {
  const exact = new Request('https://api.senshac.com/en/api/contact', {
    headers: { Origin: 'https://senshac.com', Referer: 'https://senshac.com/en/consultation/?x=1' },
  });
  assert.equal(safeContactReturnUrl(exact, 'en').href, 'https://senshac.com/en/consultation/?x=1');
  const mismatch = new Request('https://api.senshac.com/en/api/contact', {
    headers: { Origin: 'https://senshac.com', Referer: 'https://senshac-frontend.pages.dev/en/contact/' },
  });
  assert.equal(safeContactReturnUrl(mismatch, 'en', '/en/consultation').href, 'https://senshac.com/en/consultation');
});

test('untrusted origins never become the redirect origin', () => {
  for (const headers of [
    { Origin: 'https://evil.example', Referer: 'https://evil.example/' },
    { Origin: 'https://evil.example', Referer: 'https://senshac.com.evil.example/en/contact/' },
    { Origin: 'null' },
    { Origin: 'https://dev.senshac.com' },
    { Origin: 'https://senshac.com@evil.example' },
  ]) {
    const request = new Request('https://api.senshac.com/en/api/contact', { headers });
    assert.equal(safeContactReturnUrl(request, 'en', '/en/consultation').href, 'https://api.senshac.com/en/consultation', JSON.stringify(headers));
  }
});

test('preview stays exact-origin scoped for origin-only headers', () => {
  const req = (origin) => new Request('https://senshac-backend-preview.x.workers.dev/en/api/contact', { headers: { Origin: origin, Referer: `${origin}/` } });
  assert.equal(safeContactReturnUrl(req('https://dev.senshac-frontend.pages.dev'), 'en', '/en/contact', previewEnv).href, 'https://dev.senshac-frontend.pages.dev/en/contact');
  for (const o of ['https://senshac.com', 'https://other.senshac-frontend.pages.dev', 'https://senshac-frontend.pages.dev'])
    assert.equal(safeContactReturnUrl(req(o), 'en', '/en/contact', previewEnv).origin, 'https://senshac-backend-preview.x.workers.dev', o);
});

test('POST contact and consultation with origin-only headers redirect to trusted origin, never Worker host', async () => {
  for (const lang of ['en', 'es', 'ca']) for (const mode of ['direct', 'consultation']) {
    const page = mode === 'direct' ? 'contact' : 'consultation';
    for (const headers of [{ Origin: 'https://senshac.com', Referer: 'https://senshac.com/' }, { Origin: 'https://senshac.com' }]) {
      const body = new FormData(); body.set('mode', mode);
      const res = await worker.fetch(new Request(`https://api.senshac.com/${lang}/api/contact`, { method: 'POST', body, headers }), {});
      assert.equal(res.headers.get('Location'), `https://senshac.com/${lang}/${page}?contact_error=missingFields`);
    }
    const body = new FormData(); body.set('mode', mode);
    const bad = await worker.fetch(new Request(`https://api.senshac.com/${lang}/api/contact`, { method: 'POST', body, headers: { Origin: 'https://evil.example', Referer: 'https://evil.example/' } }), {});
    assert.equal(bad.headers.get('Location'), `https://api.senshac.com/${lang}/${page}?contact_error=missingFields`);
  }
});
