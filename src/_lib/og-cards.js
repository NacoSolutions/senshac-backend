import satori from 'satori';
import { Resvg, initWasm } from '@resvg/resvg-wasm';
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm';
import { createElement as h } from 'satori/jsx';

const LOCALES = ['en', 'es', 'ca'];
const DESIGN_VERSION = 'v1';
const WIDTH = 1200;
const HEIGHT = 630;
const MAX_TAGLINE = 160;
const MAX_HEADLINE = 500;
const MEDIA_BASE = 'https://media.senshac.com';
const ASSETS = {
  fontRegular: 'fonts/sinteca-regular.woff2',
  fontSemibold: 'fonts/sinteca/f0d31aad8d62d053c99b97190a47e2d246ae227e9e99c6a5d5cff09ac4bf19cd/sinteca-semibold.woff2',
  wordmark: 'images/brand/logo-senshac-white/1200.webp',
  hero: 'images/home/hero/1200.webp',
};
let wasmReady;

function response(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function equalSecret(actual, expected) {
  if (!actual || !expected || actual.length !== expected.length) return false;
  let result = 0;
  for (let i = 0; i < actual.length; i++) result |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return result === 0;
}

function validateCards(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
      || !payload.cards || typeof payload.cards !== 'object' || Array.isArray(payload.cards)) return null;
  const locales = Object.keys(payload.cards);
  if (locales.length !== LOCALES.length || LOCALES.some((locale) => !Object.hasOwn(payload.cards, locale))) return null;
  const cards = {};
  for (const locale of LOCALES) {
    const card = payload.cards[locale];
    if (!card || typeof card !== 'object' || Array.isArray(card)
        || Object.keys(card).length !== 2 || typeof card.tagline !== 'string' || typeof card.headline !== 'string') return null;
    const tagline = card.tagline.trim();
    const headline = card.headline.trim();
    if (!tagline || tagline.length > MAX_TAGLINE || !headline || headline.length > MAX_HEADLINE
        || /[\u0000-\u001f\u007f-\u009f]/.test(tagline + headline)) return null;
    cards[locale] = { tagline, headline };
  }
  return cards;
}

async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function readAsset(bucket, key) {
  const object = await bucket.get(key);
  if (!object) throw new Error('asset-unavailable');
  return new Uint8Array(await object.arrayBuffer());
}

function dataUrl(bytes, mime) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

async function initializeRenderer() {
  wasmReady ??= initWasm(resvgWasm);
  await wasmReady;
}

async function renderCard(locale, copy, fontRegular, fontSemibold, wordmark, hero) {
  const fontData = (font) => font.buffer.slice(font.byteOffset, font.byteOffset + font.byteLength);
  const fontFaces = [
    { name: 'Sinteca', data: fontData(fontRegular), weight: 400, style: 'normal' },
    { name: 'Sinteca', data: fontData(fontSemibold), weight: 600, style: 'normal' },
  ];
  const svg = await satori(h('div', {
    style: {
      width: WIDTH, height: HEIGHT, display: 'flex', position: 'relative', overflow: 'hidden',
      backgroundColor: '#10151b', fontFamily: 'Sinteca', color: '#fff',
    },
    children: [
      h('img', { src: dataUrl(hero, 'image/webp'), style: { position: 'absolute', inset: 0, width: WIDTH, height: HEIGHT, objectFit: 'cover' } }),
      h('div', { style: { position: 'absolute', inset: 0, backgroundImage: 'linear-gradient(90deg, rgba(7,12,18,0.42) 0%, rgba(7,12,18,0.68) 42%, rgba(7,12,18,0.82) 100%)' } }),
      h('img', { src: dataUrl(wordmark, 'image/webp'), style: { position: 'absolute', left: 72, top: 52, width: 220, height: 74, objectFit: 'contain', objectPosition: 'left center' } }),
      h('div', { style: { position: 'absolute', left: 400, right: 72, top: 0, bottom: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', paddingTop: 210 } , children: [
        h('div', { style: { fontSize: 24, fontWeight: 600, lineHeight: 1.25, marginBottom: 22, textShadow: '0 2px 8px rgba(0,0,0,0.65)' }, children: copy.tagline }),
        h('div', { style: { fontSize: 66, fontWeight: 400, lineHeight: 1.08, letterSpacing: '-0.01em', textShadow: '0 3px 12px rgba(0,0,0,0.75)' }, children: copy.headline }),
      ] }),
    ],
  }), { width: WIDTH, height: HEIGHT, fonts: fontFaces, lang: locale });
  await initializeRenderer();
  const renderer = new Resvg(svg, { fitTo: { mode: 'width', value: WIDTH }, font: { loadSystemFonts: false } });
  try { return renderer.render().asPng(); } finally { renderer.free(); }
}

async function saveImmutable(bucket, key, png, hash) {
  const existing = await bucket.head(key);
  if (existing) return;
  const stored = await bucket.put(key, png, {
    onlyIf: { etagDoesNotMatch: '*' },
    httpMetadata: { contentType: 'image/png', cacheControl: 'public, max-age=31536000, immutable' },
    customMetadata: { contentHash: hash },
  });
  if (!stored && !(await bucket.head(key))) throw new Error('image-storage-failed');
}

export async function handleOgCardGenerate(request, env) {
  if (request.method !== 'POST') return response({ ok: false, error: 'method-not-allowed' }, 405);
  const configuredToken = env.OG_CARD_API_TOKEN;
  const authorization = request.headers.get('Authorization') || '';
  const suppliedToken = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  if (!equalSecret(suppliedToken, configuredToken)) return response({ ok: false, error: 'unauthorized' }, 401);
  if (!env.OG_MEDIA || typeof env.OG_MEDIA.get !== 'function') return response({ ok: false, error: 'service-unavailable' }, 503);
  const length = Number(request.headers.get('Content-Length') || 0);
  if (length > 16_384) return response({ ok: false, error: 'invalid-input' }, 400);
  let payload;
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).byteLength > 16_384) return response({ ok: false, error: 'invalid-input' }, 400);
    payload = JSON.parse(body);
  } catch { return response({ ok: false, error: 'invalid-input' }, 400); }
  const cards = validateCards(payload);
  if (!cards) return response({ ok: false, error: 'invalid-input' }, 400);
  if (!env.OG_MEDIA || typeof env.OG_MEDIA.put !== 'function' || typeof env.OG_MEDIA.head !== 'function') {
    return response({ ok: false, error: 'service-unavailable' }, 503);
  }

  try {
    const [fontRegular, fontSemibold, wordmark, hero] = await Promise.all([
      readAsset(env.OG_MEDIA, ASSETS.fontRegular),
      readAsset(env.OG_MEDIA, ASSETS.fontSemibold),
      readAsset(env.OG_MEDIA, ASSETS.wordmark),
      readAsset(env.OG_MEDIA, ASSETS.hero),
    ]);
    if (new TextDecoder().decode(fontRegular.subarray(0, 4)) !== 'wOF2' || new TextDecoder().decode(fontSemibold.subarray(0, 4)) !== 'wOF2') throw new Error('invalid-font-asset');
    const results = {};
    for (const locale of LOCALES) {
      const copy = cards[locale];
      const contentHash = await sha256(JSON.stringify({ version: DESIGN_VERSION, locale, ...copy }));
      const key = `images/og/${DESIGN_VERSION}/${locale}/${contentHash}.png`;
      if (!(await env.OG_MEDIA.head(key))) {
        const png = await renderCard(locale, copy, fontRegular, fontSemibold, wordmark, hero);
        await saveImmutable(env.OG_MEDIA, key, png, contentHash);
      }
      results[locale] = { key, url: `${MEDIA_BASE}/${key}`, contentHash };
    }
    return response({ cards: results }, 200);
  } catch {
    return response({ ok: false, error: 'generation-failed' }, 500);
  }
}
