import { AGENT_INQUIRY_LANGS, AGENT_INQUIRY_LIMITS, AGENT_INQUIRY_MODES, buildCalcomPrefillUrl, DEFAULT_BOOKING_URL, resolveAllConsultationBookingUrls, resolveConsultationBookingUrl, validateAgentInquiryJson } from "../_lib/agent-inquiry.mjs";
import { sendGoogleMail } from "../_lib/google-mail.js";
import { environmentName, environmentValue } from "../_lib/environment.js";
import { SITE_CONTACT } from "../_lib/inquiry-config.js";

const MAX_BODY_BYTES = 16384;
const CORS_ORIGINS = new Set(["https://dev.senshac-frontend.pages.dev", "https://dev.senshac.com", "https://senshac.com"]);
function corsHeaders(request) {
  const origin = request?.headers.get("Origin") || "";
  return CORS_ORIGINS.has(origin) ? { "Access-Control-Allow-Origin": origin, "Vary": "Origin", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" } : {};
}
function json(body, status = 200, extra = {}, request) { return new Response(JSON.stringify(body, null, 2), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders(request), ...extra } }); }
async function readBounded(request) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > MAX_BODY_BYTES) return null;
  const reader = request.body?.getReader();
  if (!reader) return await request.text();
  const chunks = []; let size = 0;
  while (true) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > MAX_BODY_BYTES) { await reader.cancel(); return null; } chunks.push(value); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

export async function onRequestGet({ request }) {
  return json({ endpoint: new URL("/api/inquiry", request.url).toString(), method: "POST", contentType: "application/json", maxBodyBytes: MAX_BODY_BYTES, booking: { url: resolveAllConsultationBookingUrls(SITE_CONTACT).es, bookingUrls: resolveAllConsultationBookingUrls(SITE_CONTACT), prefillParams: ["name", "email", "notes"] }, schema: { type: "object", required: ["name", "email", "message"], properties: { mode: { type: "string", enum: AGENT_INQUIRY_MODES, default: "direct" }, name: { type: "string", minLength: 1, maxLength: AGENT_INQUIRY_LIMITS.name }, email: { type: "string", format: "email", maxLength: AGENT_INQUIRY_LIMITS.email }, message: { type: "string", minLength: 1, maxLength: AGENT_INQUIRY_LIMITS.message }, phone: { type: "string", maxLength: AGENT_INQUIRY_LIMITS.phone }, company: { type: "string", maxLength: AGENT_INQUIRY_LIMITS.company }, lang: { type: "string", enum: AGENT_INQUIRY_LANGS, default: "es" }, situation: { type: "string", maxLength: AGENT_INQUIRY_LIMITS.situation }, service: { type: "string", maxLength: AGENT_INQUIRY_LIMITS.service }, agentName: { type: "string", maxLength: AGENT_INQUIRY_LIMITS.agentName }, website_hp: { type: "string", const: "" } } }, examples: { direct: { mode: "direct", name: "Laura Martín", email: "laura@example.com", company: "Café Brava", lang: "es", message: "We are planning a new hospitality space." }, guided: { mode: "guided", name: "Marc Soler", email: "marc@example.com", lang: "ca", situation: "existing-space", service: "decorative-restyling", message: "We want to update our shop." }, consultation: { mode: "consultation", name: "Elena Ruiz", email: "elena@example.com", lang: "en", service: "strategic-consultation", message: "Interested in a strategic consultation." } } }, 200, { "Cache-Control": "public, max-age=3600" }, request);
}

export async function onRequestPost({ request, env }) {
  if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) return json({ ok: false, error: "unsupported-media-type" }, 415, {}, request);
  const text = await readBounded(request);
  if (text === null) return json({ ok: false, error: "payload-too-large" }, 413, {}, request);
  let payload;
  try { payload = JSON.parse(text); } catch { return json({ ok: false, error: "invalid-json" }, 400, {}, request); }
  const result = validateAgentInquiryJson(payload);
  if (!result.ok) return json({ ok: false, error: result.error, ...(result.field ? { field: result.field } : {}) }, 400, {}, request);
  const { data } = result;
  const to = environmentValue(env, "CONTACT_EMAIL")?.trim();
  const missing = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN", "CONTACT_EMAIL"]
    .filter((name) => !environmentValue(env, name)?.trim()).map((name) => environmentName(env, name));
  if (missing.length) return json({ ok: false, error: "delivery-unavailable", missing }, 503, {}, request);
  const lines = ["New agent JSON inquiry from senshac.com (/api/inquiry)", `Mode: ${data.mode}`, `Name: ${data.name}`, `Email: ${data.email}`, `Company: ${data.company || "Not provided"}`, `Phone: ${data.phone || "Not provided"}`, `Language: ${data.lang}`, ...(data.situation ? [`Business situation: ${data.situation}`] : []), ...(data.service ? [`Desired service: ${data.service}`] : []), ...(data.agentName ? [`Agent: ${data.agentName}`] : []), "", "Message:", data.message];
  let id = null;
  try {
    const response = await sendGoogleMail(env, { to, replyTo: data.email, subject: `[Agent Inquiry] (${data.mode}) ${data.name}`, text: lines.join("\n") });
    if (!response?.ok) return json({ ok: false, error: "delivery-failed" }, 502, {}, request);
    id = (await response.json().catch(() => null))?.id || null;
  } catch { return json({ ok: false, error: "delivery-failed" }, 502, {}, request); }
  const configured = resolveConsultationBookingUrl(SITE_CONTACT, data.lang);
  const bookingUrl = configured ? buildCalcomPrefillUrl(configured, { name: data.name, email: data.email, notes: data.message.slice(0, 500) }) || null : null;
  return json({ ok: true, id, mode: data.mode, bookingUrl }, 200, {}, request);
}

export function onRequestOptions({ request }) { return new Response(null, { status: 204, headers: corsHeaders(request) }); }
export function onRequest({ request }) { return json({ ok: false, error: "method-not-allowed" }, 405, { Allow: "GET, POST, OPTIONS" }, request); }
