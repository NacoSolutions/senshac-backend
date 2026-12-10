const PRODUCTION_PAGES_ORIGIN = "https://senshac-frontend.pages.dev";
const TRUSTED_ORIGINS = new Set([
	"https://senshac.com",
	"https://dev.senshac.com",
	"https://dev.senshac-frontend.pages.dev",
	PRODUCTION_PAGES_ORIGIN,
]);

export function isTrustedContactOrigin(value) {
  try {
    const url = new URL(value);
    return url.origin === value && TRUSTED_ORIGINS.has(url.origin);
  } catch {
    return false;
  }
}

export function contactReturnPaths(lang) {
  return new Set([
    `/${lang}/contact`,
    `/${lang}/contact/guided/`,
    `/${lang}/consultation`,
    `/${lang}/methods/consultation`,
  ]);
}

export function safeContactReturnUrl(request, lang, fallback = `/${lang}/contact`) {
  const requestOrigin = new URL(request.url).origin;
  const allowedPaths = contactReturnPaths(lang);
  for (const headerName of ["Origin", "Referer"]) {
    const value = request.headers.get(headerName);
    if (!value) continue;
    try {
      const candidate = new URL(value);
      const trustedOrigin = candidate.origin === requestOrigin || isTrustedContactOrigin(candidate.origin);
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
