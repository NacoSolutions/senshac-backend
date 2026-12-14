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
    'https://senshac.com/en/contact/../admin',
    'https://senshac.com/en/contact%2F..%2Fadmin',
    'https://senshac.com//evil.example/en/contact/',
    'javascript:alert(1)',
    '//evil.example/en/contact/',
    'https://dev.senshac.com/en/contact/',
  ]) {
    const request = new Request('https://api.senshac.com/en/api/contact', { headers: { Referer: referer } });
    assert.equal(safeContactReturnUrl(request, 'en').href, 'https://api.senshac.com/en/contact', referer);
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
