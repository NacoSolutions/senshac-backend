# Senshac backend

Cloudflare Worker API for contact inquiries, consultation booking, media uploads, and LaLiga DNS automation.

## Direct contact form contract

`POST /<lang>/contact` (where `<lang>` is `en`, `es`, or `ca`) continues to accept the legacy `multipart/form-data` direct submission. The frontend wire representation for `mode=direct` is form fields: required `name`, `email`, and `privacy=accepted`; optional `company`, `phone`, and `message`; optional `website` as a valid absolute HTTP(S) URL; zero or more repeated `services` fields whose values are `spatial-branding`, `layout-flows`, `visual-impact`, `customer-experience`, `materials-finishes`, `furniture`, `lighting`, `site-coordination`, or `other`; optional singular `stage` with an allowed value `first-space`, `validating-location`, `existing-renovation`, `restyling`, `growth`, `specific-change`, `quick-advice`, or `other`; and optional singular `newsletter_opt_in` whose explicit value is `true` or `false`. Omitted service/stage values mean empty selection, and omitted newsletter opt-in defaults to `false`; privacy acceptance never implies marketing consent. Include the existing `cf-turnstile-response` field as before.

The inquiry email records website, selected service/stage IDs, privacy acceptance, and the explicit newsletter opt-in value. Opt-in is recorded with the inquiry only: this backend does not subscribe the contact to a mailing list or send marketing. Unknown fields and invalid/duplicate singular fields remain rejected, while the existing Turnstile verification and delivery protections remain in force. Consultation submissions are unchanged.

## Authenticated Open Graph cards

`POST /api/og-cards/generate` accepts `Authorization: Bearer <OG_CARD_API_TOKEN>` and a JSON body containing `cards` for exactly `en`, `es`, and `ca`, each with a `tagline` and `headline`. It generates immutable 1200×630 PNGs and returns `{ "cards": { "<locale>": { "key": "...", "url": "https://media.senshac.com/...", "contentHash": "..." } } }`. Invalid credentials and malformed input are rejected; there is no public rendering route.

The Worker reads Sinteca Regular and Semibold fonts, the white wordmark, and homepage hero from the existing `senshac-media-prod` bucket through the top-level `OG_MEDIA` production binding. Preview configuration explicitly sets `previews.r2_buckets = []`, so Previews cannot write to production media; the generation endpoint responds with `503 service-unavailable` until a separate development media bucket is provisioned and safely bound. Configure `OG_CARD_API_TOKEN` as a Worker secret in the intended environment before use; do not put it in `wrangler.toml`, source, or request logs. No new bucket or credential is configured here. Generated PNGs are stored at `images/og/v1/<locale>/<contentHash>.png` with `image/png` and immutable one-year cache metadata.

## Isolated contact preview Worker

The contact preview is a separate Worker configured in `wrangler.preview.toml`; it is not a Cloudflare branch Preview of the production Worker. It uses a dedicated Worker name, `workers.dev` only, and a fixed development return origin. The config has no production routes, KV/R2 bindings, cron triggers, API token, or recipient configuration. Do not edit or deploy production `wrangler.toml` for this task.

Install and verify locally with `bun install --frozen-lockfile`, `bun test`, and `bun run build`. The worker-entry integration test submits the exact multipart direct-contact contract to `/<lang>/contact` and uses a fake Turnstile/Gmail capture sink; it sends no real request.

A live deployment is permitted only when an already-existing dedicated preview Worker and dedicated test-only secrets are available. Required names are `DEV_GOOGLE_CLIENT_ID`, `DEV_GOOGLE_CLIENT_SECRET`, `DEV_GOOGLE_REFRESH_TOKEN`, `DEV_CONTACT_EMAIL` (a safe test-only recipient), and `DEV_TURNSTILE_SECRET_KEY`. Never configure production credentials or enable unverified Turnstile. Deploy only with `wrangler deploy --config wrangler.preview.toml`; do not submit a POST to Cloudflare. Verify deployed reachability only with side-effect-free GET/OPTIONS requests.
