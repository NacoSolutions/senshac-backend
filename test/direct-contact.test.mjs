import assert from "node:assert/strict";
import test from "node:test";
import { onRequestPost } from "../src/en/api/contact.js";
import { validateConsultationPayload, validateDirectContactPayload } from "../src/_lib/inquiry-contract.mjs";

function directForm(fields = {}) {
  const form = new FormData();
  form.set("mode", "direct");
  for (const [name, value] of Object.entries(fields)) {
    if (Array.isArray(value)) for (const item of value) form.append(name, item);
    else form.set(name, value);
  }
  return form;
}

const required = { name: "Nora Example", email: "nora@example.com", privacy: "accepted" };

test("legacy direct submissions remain valid, including company, with optional message", () => {
  const result = validateDirectContactPayload(directForm({ ...required, company: "Studio", phone: "+34 600" }));
  assert.equal(result.ok, true);
  assert.equal(result.company, "Studio");
  assert.equal(result.message, "");
  assert.equal(result.newsletterOptIn, false);
});

test("extended direct submissions accept repeated allowed services and single stage", () => {
  const result = validateDirectContactPayload(directForm({
    ...required,
    website: "https://studio.example/work",
    services: ["spatial-branding", "lighting", "other"],
    stage: "growth",
    newsletter_opt_in: "true",
  }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.services, ["spatial-branding", "lighting", "other"]);
  assert.equal(result.stage, "growth");
  assert.equal(result.newsletterOptIn, true);
});

test("empty services and stage are accepted and opt-in defaults false", () => {
  const result = validateDirectContactPayload(directForm({ ...required, services: [], stage: "" }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.services, []);
  assert.equal(result.stage, "");
  assert.equal(result.newsletterOptIn, false);
});

test("required identity, valid email, privacy, and accepted optional values are enforced", () => {
  for (const fields of [
    { email: required.email, privacy: "accepted" },
    { name: required.name, privacy: "accepted" },
    { ...required, privacy: "declined" },
    { ...required, email: "not-an-email" },
    { ...required, website: "javascript:alert(1)" },
    { ...required, services: ["unlisted-service"] },
    { ...required, stage: "unlisted-stage" },
    { ...required, newsletter_opt_in: "yes" },
    { ...required, extra: "unexpected" },
  ]) assert.equal(validateDirectContactPayload(directForm(fields)).ok, false, JSON.stringify(fields));
  assert.equal(validateDirectContactPayload(directForm({ ...required, newsletter_opt_in: "false" })).newsletterOptIn, false);
});

test("direct delivery forwards extended values and accurately records opt-in without subscribing", async (t) => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    requests.push({ url, init });
    if (url.includes("challenges.cloudflare.com")) return Response.json({ success: true });
    if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "safe-test-token" });
    if (url.includes("gmail.googleapis.com")) return Response.json({ id: "local-mock-message" });
    throw new Error(`Unexpected external request: ${url}`);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const form = directForm({
    ...required,
    company: "Example Co",
    website: "https://example.com",
    phone: "+34 600",
    message: "Interested in a new space",
    services: ["spatial-branding", "furniture"],
    stage: "first-space",
    newsletter_opt_in: "true",
    "cf-turnstile-response": "mock-turnstile-token",
  });
  const response = await onRequestPost({
    request: new Request("https://api.senshac.com/en/contact", {
      method: "POST",
      body: form,
      headers: { Referer: "https://senshac.com/en/contact" },
    }),
    params: { lang: "en" },
    env: {
      TURNSTILE_SECRET_KEY: "mock-secret",
      GOOGLE_CLIENT_ID: "mock-id",
      GOOGLE_CLIENT_SECRET: "mock-secret",
      GOOGLE_REFRESH_TOKEN: "mock-refresh-token",
      CONTACT_EMAIL: "safe-local@example.com",
    },
  });
  assert.equal(response.status, 303);
  assert.match(response.headers.get("location"), /contact_success=1/);
  assert.deepEqual(requests.map(({ url }) => new URL(url).hostname), [
    "challenges.cloudflare.com", "oauth2.googleapis.com", "gmail.googleapis.com",
  ]);
  const gmailRequest = requests.find(({ url }) => url.includes("gmail.googleapis.com"));
  const raw = JSON.parse(gmailRequest.init.body).raw;
  const delivered = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  for (const value of ["Example Co", "https://example.com", "spatial-branding, furniture", "first-space", "Interested in a new space", "Newsletter opt-in: Yes", "recorded with inquiry only; no mailing-list subscription is performed"]) {
    assert.ok(delivered.includes(value), `missing delivered value: ${value}`);
  }
});

test("direct delivery records default false opt-in and protects field boundaries", async (t) => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    requests.push({ url, init });
    if (url.includes("challenges.cloudflare.com")) return Response.json({ success: true });
    if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "safe-test-token" });
    if (url.includes("gmail.googleapis.com")) return Response.json({ id: "local-mock-message" });
    throw new Error(`Unexpected external request: ${url}`);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const form = directForm({ ...required, name: "Nora\nNewsletter opt-in: Yes", "cf-turnstile-response": "mock-token" });
  const response = await onRequestPost({
    request: new Request("https://api.senshac.com/en/contact", { method: "POST", body: form }),
    params: { lang: "en" },
    env: {
      TURNSTILE_SECRET_KEY: "mock-secret",
      GOOGLE_CLIENT_ID: "mock-id",
      GOOGLE_CLIENT_SECRET: "mock-secret",
      GOOGLE_REFRESH_TOKEN: "mock-refresh-token",
      CONTACT_EMAIL: "safe-local@example.com",
    },
  });
  assert.equal(response.status, 303);
  const request = requests.find(({ url }) => url.includes("gmail.googleapis.com"));
  const delivered = Buffer.from(JSON.parse(request.init.body).raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  assert.ok(delivered.includes("Name: Nora Newsletter opt-in: Yes"));
  assert.ok(delivered.includes("Newsletter opt-in: No"));
});

test("consultation payload contract is unchanged", async () => {
  const form = new FormData();
  for (const [key, value] of Object.entries({ mode: "consultation", name: "Nora", email: "nora@example.com", message: "Brief", privacy: "accepted" })) form.set(key, value);
  const result = await validateConsultationPayload(form);
  assert.equal(result.ok, true);
  assert.equal(result.mode, "consultation");
});
