const PRODUCTION_PAGES_ORIGIN = "https://senshac-frontend.pages.dev";
const TRUSTED_ORIGINS = new Set(["https://senshac.com", PRODUCTION_PAGES_ORIGIN]);
const TRUSTED_PREVIEW_ORIGIN = /^https:\/\/(?:[a-z0-9]+(?:-[a-z0-9]+)*\.)+senshac-frontend\.pages\.dev$/;

// Preview Workers set PREVIEW_RETURN_ORIGIN to exactly one https origin; invalid values are ignored.
export function previewReturnOrigin(env) {
  const value = env?.APP_ENV === "preview" ? env.PREVIEW_RETURN_ORIGIN : null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value ? value : null;
  } catch {
    return null;
  }
}

export function isTrustedContactOrigin(value) {
  try {
    const url = new URL(value);
    return url.origin === value && (TRUSTED_ORIGINS.has(url.origin) || TRUSTED_PREVIEW_ORIGIN.test(url.origin));
  } catch {
    return false;
  }
}

export function contactReturnPaths(lang) {
  // Astro canonical (trailing slash) and legacy (bare) forms; exact matches only.
  return new Set([
    `/${lang}/contact`,
    `/${lang}/contact/`,
    `/${lang}/contact/guided/`,
    `/${lang}/consultation`,
    `/${lang}/consultation/`,
    `/${lang}/methods/consultation`,
  ]);
}

function parseOrigin(value) {
  if (!value) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

// Exact allowlisted Referer path wins. Browsers using strict-origin-when-cross-origin send origin-only
// Origin/Referer; then the handler-provided localized fallback path is used on the validated browser origin.
// Only origins from a fixed allowlist (or the request's own origin) are ever emitted; paths never come from headers
// unless they exactly match the allowlist.
export function safeContactReturnUrl(request, lang, fallback = `/${lang}/contact`, env = null) {
  const isPreview = env?.APP_ENV === "preview";
  const extraOrigin = previewReturnOrigin(env);
  const requestOrigin = new URL(request.url).origin;
  const allowedPaths = contactReturnPaths(lang);
  const isTrusted = (origin) =>
    origin === requestOrigin || (isPreview ? origin === extraOrigin : isTrustedContactOrigin(origin));

  const origin = parseOrigin(request.headers.get("Origin"));
  const referer = parseOrigin(request.headers.get("Referer"));
  const trustedOrigin = origin && isTrusted(origin.origin) ? origin.origin : null;
  // A Referer that disagrees with a trusted Origin header is ignored.
  const refererUsable = referer && isTrusted(referer.origin) && (!trustedOrigin || referer.origin === trustedOrigin);

  if (refererUsable && allowedPaths.has(referer.pathname)) {
    return new URL(`${referer.pathname}${referer.search}`, referer.origin);
  }
  const fallbackOrigin = trustedOrigin ?? (refererUsable ? referer.origin : requestOrigin);
  return new URL(fallback, fallbackOrigin);
}
