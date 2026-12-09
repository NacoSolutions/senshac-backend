import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import worker from '../src/index.js';
import { onRequestOptions } from '../src/_lib/consultation.js';

const previewOrigin = 'https://feature-branch.senshac-frontend.pages.dev';

test('inquiry preflight allows senshac-frontend Pages previews', async () => {
  const response = await worker.fetch(new Request('https://api.senshac.com/api/inquiry', {
    method: 'OPTIONS',
    headers: { Origin: previewOrigin },
  }), {});

  assert.equal(response.status, 204);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), previewOrigin);
});

test('consultation preflight allows senshac-frontend Pages previews', async () => {
  const response = await onRequestOptions({
    request: new Request('https://api.senshac.com/api/consultation', {
      method: 'OPTIONS',
      headers: { Origin: previewOrigin },
    }),
  });

  assert.equal(response.status, 204);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), previewOrigin);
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
