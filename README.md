# Senshac backend

Cloudflare Worker API for contact inquiries, consultation booking, media uploads, and LaLiga DNS automation.

## Direct contact form contract

`POST /<lang>/contact` (where `<lang>` is `en`, `es`, or `ca`) continues to accept the legacy `multipart/form-data` direct submission. The frontend wire representation for `mode=direct` is form fields: required `name`, `email`, and `privacy=accepted`; optional `company`, `phone`, and `message`; optional `website` as a valid absolute HTTP(S) URL; zero or more repeated `services` fields whose values are `spatial-branding`, `layout-flows`, `visual-impact`, `customer-experience`, `materials-finishes`, `furniture`, `lighting`, `site-coordination`, or `other`; optional singular `stage` with an allowed value `first-space`, `validating-location`, `existing-renovation`, `restyling`, `growth`, `specific-change`, `quick-advice`, or `other`; and optional singular `newsletter_opt_in` whose explicit value is `true` or `false`. Omitted service/stage values mean empty selection, and omitted newsletter opt-in defaults to `false`; privacy acceptance never implies marketing consent. Include the existing `cf-turnstile-response` field as before.

The inquiry email records website, selected service/stage IDs, privacy acceptance, and the explicit newsletter opt-in value. Opt-in is recorded with the inquiry only: this backend does not subscribe the contact to a mailing list or send marketing. Unknown fields and invalid/duplicate singular fields remain rejected, while the existing Turnstile verification and delivery protections remain in force. Consultation submissions are unchanged.

## Authenticated Open Graph cards

`POST /api/og-cards/generate` accepts `Authorization: Bearer <OG_CARD_API_TOKEN>` and a JSON body containing `cards` for exactly `en`, `es`, and `ca`, each with a `tagline` and `headline`. It generates immutable 1200×630 PNGs and returns `{ "cards": { "<locale>": { "key": "...", "url": "https://media.senshac.com/...", "contentHash": "..." } } }`. Invalid credentials and malformed input are rejected; there is no public rendering route.

The Worker reads Sinteca Regular and Semibold fonts, the white wordmark, and homepage hero from the existing `senshac-media-prod` bucket through the top-level `OG_MEDIA` production binding. Preview configuration explicitly sets `previews.r2_buckets = []`, so Previews cannot write to production media; the generation endpoint responds with `503 service-unavailable` until a separate development media bucket is provisioned and safely bound. Configure `OG_CARD_API_TOKEN` as a Worker secret in the intended environment before use; do not put it in `wrangler.toml`, source, or request logs. No new bucket or credential is configured here. Generated PNGs are stored at `images/og/v1/<locale>/<contentHash>.png` with `image/png` and immutable one-year cache metadata.

## Development Worker Preview

The repository uses Bun and commits `bun.lock`; run `bun install --frozen-lockfile`. Build and validate the Worker bundle without deploying using `bun run build`, which runs Wrangler's dry-run deployment build.

```sh
npx wrangler@4.156.0 preview --name dev
```

Run the Preview command from the `dev` branch to create or update the Preview named `dev` on the existing `senshac-backend` Worker. Its stable Preview URL is expected to be `https://dev-senshac-backend.estercobles.workers.dev` after the first Preview deployment. The Preview URL always follows the latest deployment for that Preview.

The production Worker URL is `https://senshac-backend.estercobles.workers.dev`; the requested production custom hostname is `https://api.senshac.com`. Cloudflare Version URLs matching `*-senshac-backend.estercobles.workers.dev` are version-specific URLs for production deployments; they are not branch Previews and use production resources. Do not use them for development. Once Cloudflare enables Preview traffic on the `api.senshac.com` custom domain, the Preview named `dev` resolves at `https://dev.api.senshac.com`. Domain attachment is external setup and is not performed by this PR. The `workers.dev` Preview URL remains available as a fallback.

This repository does not configure a Google OAuth redirect URI: Google access uses a refresh token. Create the development refresh token with the redirect URI required by the OAuth consent flow/tool used to issue that token; do not use this Worker’s `/callback` route for Google. `/auth` and `/callback` implement GitHub OAuth only, and the callback URI is derived from the request origin as `<Worker origin>/callback`.

Connecting the Worker to the GitHub repository `NacoSolutions/senshac-backend` for Cloudflare Workers Builds is external Cloudflare setup. Configure `main` for production builds and `dev` for the named Preview; this PR does not change repository integrations or deploy settings.

### Development-only Preview secrets

Set these on the Preview named `dev`, entering each value at the Wrangler prompt. Do not set them on Production or in Preview Base settings:

```sh
npx wrangler preview secret put DEV_GOOGLE_CLIENT_ID --name dev
npx wrangler preview secret put DEV_GOOGLE_CLIENT_SECRET --name dev
npx wrangler preview secret put DEV_GOOGLE_REFRESH_TOKEN --name dev
npx wrangler preview secret put DEV_CONTACT_EMAIL --name dev
npx wrangler preview secret put DEV_TURNSTILE_SECRET_KEY --name dev
```

Development code reads only the `DEV_`-prefixed credentials when `APP_ENV = "development"`; it never falls back to production names. `DEV_GOOGLE_CLIENT_ID`, `DEV_GOOGLE_CLIENT_SECRET`, and `DEV_GOOGLE_REFRESH_TOKEN` are required for Gmail delivery and Calendar/Drive integration. `DEV_CONTACT_EMAIL` is the development inquiry recipient. `DEV_TURNSTILE_SECRET_KEY` enables Turnstile verification; without it, submissions are rejected unless `ALLOW_UNVERIFIED_TURNSTILE` is explicitly set to `true` in the Preview configuration (do not enable this for a public Preview).
Gmail sends from the mailbox associated with the development refresh token; this code does not configure a separate sender address. Consultation invites use `DEV_CONTACT_EMAIL` as the development calendar owner. To use a different development attendee, configure this optional Preview-only secret:

```sh
npx wrangler preview secret put DEV_CONSULTATION_OWNER_EMAIL --name dev
```

The dev Preview does not invite the production consultation owner by default.

If the GitHub OAuth routes are needed in the Preview, configure separate development GitHub OAuth credentials as Preview-only secrets:

```sh
npx wrangler preview secret put DEV_GITHUB_CLIENT_ID --name dev
npx wrangler preview secret put DEV_GITHUB_CLIENT_SECRET --name dev
```

Register `https://dev.api.senshac.com/callback` as the GitHub OAuth callback for that development application (or use `https://dev-senshac-backend.estercobles.workers.dev/callback` before the custom domain is attached). This is unrelated to Google OAuth.

### Google OAuth scopes

Authorize the development refresh token with these scopes:

- Gmail delivery: `https://www.googleapis.com/auth/gmail.send`
- Calendar availability: `https://www.googleapis.com/auth/calendar.freebusy`
- Calendar event creation, attendee updates, and Meet conference creation: `https://www.googleapis.com/auth/calendar.events`
- Drive file upload and sharing: `https://www.googleapis.com/auth/drive`

Meet creation uses Calendar event `conferenceData` with `conferenceDataVersion=1`; the repository does not call the separate Meet API.

Use a development Google account/calendar/Drive folder. `DEV_GOOGLE_CALENDAR_ID` and `DEV_GOOGLE_DRIVE_FOLDER_ID` are optional non-secret values to add under `[previews.vars]` if the development resources are not `primary` or the Drive root.

### Preview isolation

`[previews.vars]` configures only the Preview and declares `APP_ENV = "development"`. `previews.r2_buckets` is explicitly an empty list, so Preview has no `OG_MEDIA`, `MEDIA_RAW`, or `LALIGA_STATE` bindings and cannot touch production storage. The authenticated OG-card endpoint returns `503 service-unavailable` in Preview until a separate development media bucket is provisioned and bound; media upload likewise remains unavailable until its own development bucket is configured. Do not bind either production bucket to Preview. The Preview also has no Cron Triggers or production DNS/Pages cleanup behavior. No remote resources, routes, or domains are created by this repository configuration.

Do not configure `CLOUDFLARE_API_TOKEN`, `RESEND_API_KEY`, production Turnstile/GitHub credentials, production Google credentials, or production storage bindings on the `dev` Preview. Email in this branch uses Gmail only and returns service unavailable when its required credentials are missing; it does not fall back to Resend.

The development frontend origins allowed by CORS are the fixed Pages branch origin `https://dev.senshac-frontend.pages.dev` and the requested custom hostname `https://dev.senshac.com`. Production origin `https://senshac.com` remains allowed. No wildcard or arbitrary Pages preview origins are allowed.

## Deploying a development Preview

After the dev-only credentials are supplied, deploy the current branch as the named Preview:

```sh
npx wrangler@4.156.0 preview --name dev
```

This command is documented for operators and was not run as part of this change. It deploys a Preview of the existing Worker, not a separate Worker or a production version.
