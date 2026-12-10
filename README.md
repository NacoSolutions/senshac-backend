# Senshac backend

Cloudflare Worker API for contact inquiries, consultation booking, media uploads, and LaLiga DNS automation.

## Development Worker Preview

The repository does not include a package manifest or lockfile. Worker Previews require Wrangler 4.135.0 or later; the available Wrangler version during this change was 4.156.0. Use a current Wrangler explicitly, for example:

```sh
npx wrangler@4.156.0 preview --name dev
```

This creates or updates the branch Preview named `dev` on the existing `senshac-backend` Worker. Its stable Preview URL is expected to be `https://dev-senshac-backend.estercobles.workers.dev` after the first Preview deployment. The Preview URL always follows the latest deployment for that Preview.

The production Worker URL is `https://senshac-backend.estercobles.workers.dev`. Cloudflare Version URLs matching `*-senshac-backend.estercobles.workers.dev` are version-specific URLs for production deployments; they are not branch Previews and use production resources. Do not use them for development. No custom Preview domain is configured here.

This repository does not configure a Google OAuth redirect URI: Google access uses a refresh token. Create the development refresh token with the redirect URI required by the OAuth consent flow/tool used to issue that token; do not use this Worker’s `/callback` route for Google. `/auth` and `/callback` implement GitHub OAuth only, and the callback URI is derived from the request origin as `<Worker origin>/callback`.

### Development-only Preview secrets

Set these on the Preview named `dev`, entering each value at the Wrangler prompt. Do not set them on Production or in Preview Base settings:

```sh
npx wrangler preview secret put GOOGLE_CLIENT_ID --name dev
npx wrangler preview secret put GOOGLE_CLIENT_SECRET --name dev
npx wrangler preview secret put GOOGLE_REFRESH_TOKEN --name dev
npx wrangler preview secret put CONTACT_EMAIL --name dev
npx wrangler preview secret put TURNSTILE_SECRET_KEY --name dev
```

`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REFRESH_TOKEN` are required for Gmail delivery and Calendar/Drive integration. `CONTACT_EMAIL` is the development inquiry recipient. `TURNSTILE_SECRET_KEY` enables Turnstile verification; without it, submissions are rejected unless `ALLOW_UNVERIFIED_TURNSTILE` is explicitly set to `true` in the Preview configuration (do not enable this for a public Preview).
Gmail sends from the mailbox associated with the development refresh token; this code does not configure a separate sender address.

If the GitHub OAuth routes are needed in the Preview, configure separate development GitHub OAuth credentials as Preview-only secrets:

```sh
npx wrangler preview secret put GITHUB_CLIENT_ID --name dev
npx wrangler preview secret put GITHUB_CLIENT_SECRET --name dev
```

Register `https://dev-senshac-backend.estercobles.workers.dev/callback` as the GitHub OAuth callback for that development application. This is unrelated to Google OAuth.

### Google OAuth scopes

Authorize the development refresh token with these scopes:

- Gmail delivery: `https://www.googleapis.com/auth/gmail.send`
- Calendar free/busy lookup, event booking, attendee updates, and Meet conference creation: `https://www.googleapis.com/auth/calendar`
- Drive file upload and sharing: `https://www.googleapis.com/auth/drive`

Use a development Google account/calendar/Drive folder. `GOOGLE_CALENDAR_ID` and `GOOGLE_DRIVE_FOLDER_ID` are optional non-secret values to add under `[previews.vars]` if the development resources are not `primary` or the Drive root.

### Preview isolation

`[previews.vars]` configures only the Preview. It declares `APP_ENV = "development"` and no resource bindings. Production top-level resources remain unchanged. The Preview intentionally has no Cron Triggers, production DNS/Pages cleanup behavior, `LALIGA_STATE` KV binding, or `MEDIA_RAW` R2 binding. Media upload therefore remains unavailable until a separate development R2 bucket is provisioned and bound under the Preview configuration; do not bind the production `senshac-media-raw` bucket. No remote resources, routes, or domains are created by this repository configuration.

Do not configure `CLOUDFLARE_API_TOKEN`, `RESEND_API_KEY`, production Turnstile/GitHub credentials, production Google credentials, or production storage bindings on the `dev` Preview. Email in this branch uses Gmail only and returns service unavailable when its required credentials are missing; it does not fall back to Resend.

The development Pages frontend origin allowed by CORS is `https://dev.senshac-frontend.pages.dev`. Production origin `https://senshac.com` remains allowed. No wildcard or arbitrary Pages preview origins are allowed.

## Deploying a development Preview

After the dev-only credentials are supplied, deploy the current branch as the named Preview:

```sh
npx wrangler@4.156.0 preview --name dev
```

This command is documented for operators and was not run as part of this change. It deploys a Preview of the existing Worker, not a separate Worker or a production version.
