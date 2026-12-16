import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';
import { contactReturnPaths, isTrustedContactOrigin, safeContactReturnUrl } from '../src/_lib/contact-return.mjs';

const backendUrl = 'https://api.senshac.com/en/contact';

test('trusts fixed Senshac and Pages origins, not arbitrary Pages previews', () => {
  for (const origin of [
    'https://senshac.com',
    'https://dev.senshac.com',
    'https://dev.senshac-frontend.pages.dev',
    'https://senshac-frontend.pages.dev',
  ]) assert.equal(isTrustedContactOrigin(origin), true, origin);
  for (const origin of [
    'https://feature-branch.senshac-frontend.pages.dev',
    'https://fix-123.preview.senshac-frontend.pages.dev',
  ]) assert.equal(isTrustedContactOrigin(origin), false, origin);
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
    '/en/contact/guided/',
    '/en/consultation',
    '/en/methods/consultation',
  ]);
  for (const path of ['/en/contact/', '/en/contact/guided', '/en/admin', '//evil.example']) {
    const request = new Request(backendUrl, { headers: { Referer: `https://senshac.com${path}` } });
    assert.equal(safeContactReturnUrl(request, 'en').pathname, '/en/contact', path);
  }
});

test('uses fixed dev Pages referer path and preserves its query', () => {
  const request = new Request(backendUrl, {
    headers: { Referer: 'https://dev.senshac-frontend.pages.dev/en/contact/guided/?situation=growth&service=integral&keep=1' },
  });
  const url = safeContactReturnUrl(request, 'en');
  assert.equal(url.origin, 'https://dev.senshac-frontend.pages.dev');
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

test('contact preflight allows only documented fixed origins', async () => {
  for (const origin of [
    'https://dev.senshac-frontend.pages.dev',
    'https://dev.senshac.com',
    'https://senshac.com',
  ]) {
    const response = await worker.fetch(new Request('https://api.senshac.com/en/contact', {
      method: 'OPTIONS', headers: { Origin: origin },
    }), {});
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  }
});

test('contact preflight rejects arbitrary Pages previews and unconfigured Pages origins', async () => {
  for (const origin of [
    'https://evil.example',
    'https://feature-branch.senshac-frontend.pages.dev',
    'https://fix-123.preview.senshac-frontend.pages.dev',
    'https://senshac-frontend.pages.dev',
  ]) {
    const response = await worker.fetch(new Request('https://api.senshac.com/en/contact', {
      method: 'OPTIONS', headers: { Origin: origin },
    }), {});
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null, origin);
  }
});
