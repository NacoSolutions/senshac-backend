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

export function safeContactReturnUrl(request, lang, fallback = `/${lang}/contact`, env = null) {
  const isPreview = env?.APP_ENV === "preview";
  const extraOrigin = previewReturnOrigin(env);
  const requestOrigin = new URL(request.url).origin;
  const allowedPaths = contactReturnPaths(lang);
  for (const headerName of ["Origin", "Referer"]) {
    const value = request.headers.get(headerName);
    if (!value) continue;
    try {
      const candidate = new URL(value);
      const trustedOrigin = candidate.origin === requestOrigin ||
        (isPreview ? candidate.origin === extraOrigin : isTrustedContactOrigin(candidate.origin));
      if (
        trustedOrigin &&
        allowedPaths.has(candidate.pathname) &&
        (headerName !== "Origin" || candidate.pathname === "/")
      ) {
        const targetOrigin = candidate.origin === requestOrigin ? requestOrigin : candidate.origin;
        return new URL(`${candidate.pathname}${candidate.search}`, targetOrigin);
      }
    } catch {
      // Invalid browser metadata falls back to the localized contact page.
    }
  }
  return new URL(fallback, requestOrigin);
}
