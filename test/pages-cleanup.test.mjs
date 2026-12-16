import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import worker from '../src/index.js';
import { onRequestOptions } from '../src/_lib/consultation.js';

const fixedDevOrigin = 'https://dev.senshac-frontend.pages.dev';
const previewOrigin = 'https://feature-branch.senshac-frontend.pages.dev';

async function inquiryOptions(origin) {
  return worker.fetch(new Request('https://api.senshac.com/api/inquiry', {
    method: 'OPTIONS', headers: { Origin: origin },
  }), {});
}

async function consultationOptions(origin) {
  return onRequestOptions({
    request: new Request('https://api.senshac.com/api/consultation', {
      method: 'OPTIONS', headers: { Origin: origin },
    }),
  });
}

test('inquiry preflight allows fixed origins and rejects arbitrary Pages previews', async () => {
  for (const origin of [fixedDevOrigin, 'https://dev.senshac.com', 'https://senshac.com']) {
    const response = await inquiryOptions(origin);
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  }
  const rejected = await inquiryOptions(previewOrigin);
  assert.equal(rejected.status, 204);
  assert.equal(rejected.headers.get('Access-Control-Allow-Origin'), null);
});

test('consultation preflight allows fixed origins and rejects arbitrary Pages previews', async () => {
  for (const origin of [fixedDevOrigin, 'https://dev.senshac.com', 'https://senshac.com']) {
    const response = await consultationOptions(origin);
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  }
  const rejected = await consultationOptions(previewOrigin);
  assert.equal(rejected.status, 204);
  assert.equal(rejected.headers.get('Access-Control-Allow-Origin'), null);
});

test('scheduled Pages cleanup uses senshac-frontend by default', async () => {
  const originalFetch = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (input) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ success: true, result: [] }), {
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const pending = [];
    await worker.scheduled({}, { CLOUDFLARE_API_TOKEN: 'test-token' }, {
      waitUntil(promise) { pending.push(promise); },
    });
    await Promise.all(pending);
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(urls.length, 1);
  assert.match(urls[0], /\/pages\/projects\/senshac-frontend\/deployments\?/);
});

test('wrangler Pages cleanup target is senshac-frontend', async () => {
  const config = await readFile(new URL('../wrangler.toml', import.meta.url), 'utf8');
  assert.match(config, /^PAGES_PROJECT = "senshac-frontend"$/m);
});
