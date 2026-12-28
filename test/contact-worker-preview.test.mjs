import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.js";

// A fetch capture sink keeps all Turnstile and Gmail traffic local to this test.
test("dedicated worker entry accepts the multipart contact wire contract on /<lang>/contact", async (t) => {
  const originalFetch = globalThis.fetch;
  const captured = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    captured.push({ url, init });
    if (url.hostname === "challenges.cloudflare.com") {
      assert.equal(init.method, "POST");
      assert.ok(init.body instanceof FormData);
      return Response.json({ success: true });
    }
    if (url.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "fake-local-token" });
    if (url.hostname === "gmail.googleapis.com") return Response.json({ id: "local-capture-only" });
    throw new Error(`Unexpected outbound request: ${url.hostname}`);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const form = new FormData();
  for (const [key, value] of Object.entries({
    mode: "direct",
    name: "Preview Test Contact",
    email: "preview-test@example.invalid",
    privacy: "accepted",
    website: "https://example.invalid/portfolio",
    phone: "+1 555 0100",
    message: "Local contract verification",
    company: "Fake Preview Studio",
    stage: "growth",
    newsletter_opt_in: "true",
    "cf-turnstile-response": "fake-preview-token",
  })) form.set(key, value);
  form.append("services", "spatial-branding");
  form.append("services", "lighting");

  const response = await worker.fetch(new Request("https://preview.invalid/en/contact", {
    method: "POST",
    headers: { Origin: "https://dev.senshac-frontend.pages.dev" },
    body: form,
  }), {
    APP_ENV: "development",
    PREVIEW_RETURN_ORIGIN: "https://dev.senshac-frontend.pages.dev",
    DEV_TURNSTILE_SECRET_KEY: "fake-test-secret",
    DEV_GOOGLE_CLIENT_ID: "fake-client-id",
    DEV_GOOGLE_CLIENT_SECRET: "fake-client-secret",
    DEV_GOOGLE_REFRESH_TOKEN: "fake-refresh-token",
    DEV_CONTACT_EMAIL: "preview-capture@example.invalid",
  });
  assert.equal(response.status, 303);
  assert.match(response.headers.get("location"), /contact_success=1/);
  assert.deepEqual(captured.map(({ url }) => url.hostname), [
    "challenges.cloudflare.com", "oauth2.googleapis.com", "gmail.googleapis.com",
  ]);
  const turnstile = captured[0].init.body;
  assert.equal(turnstile.get("secret"), "fake-test-secret");
  assert.equal(turnstile.get("response"), "fake-preview-token");
  const mail = JSON.parse(captured[2].init.body);
  const delivered = Buffer.from(mail.raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  for (const value of [
    "To: preview-capture@example.invalid", "Reply-To: preview-test@example.invalid",
    "Preview Test Contact", "https://example.invalid/portfolio", "+1 555 0100",
    "Local contract verification", "Fake Preview Studio", "spatial-branding, lighting",
    "Stage: growth", "Privacy accepted: Yes", "Newsletter opt-in: Yes",
    "recorded with inquiry only; no mailing-list subscription is performed",
  ]) assert.ok(delivered.includes(value), `capture sink missing ${value}`);

  const wrongPath = await worker.fetch(new Request("https://preview.invalid/api/contact", { method: "POST", body: new FormData() }), {});
  assert.equal(wrongPath.status, 404);
});
