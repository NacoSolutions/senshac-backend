import { environmentValue } from "./environment.js";

function encodeBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function wrapBase64(value) {
  return value.match(/.{1,76}/g)?.join("\r\n") || "";
}

function encodeHeader(value) {
  return `=?UTF-8?B?${encodeBase64(new TextEncoder().encode(value))}?=`;
}

function safeHeader(value) {
  return String(value || "").replace(/[\r\n]+/g, " ").trim();
}

export async function sendGoogleMail(env, { to, replyTo, subject, text, attachments = [] }) {
  const credentials = googleCredentials(env);
  if (!credentials.clientId || !credentials.clientSecret || !credentials.refreshToken || !to) return null;

  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      refresh_token: credentials.refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const tokenData = await tokenResponse.json();
  if (!tokenResponse.ok || !tokenData.access_token) throw new Error("Google authentication failed");

  const boundary = `senshac_${crypto.randomUUID().replaceAll("-", "")}`;
  const headers = [
    `To: ${safeHeader(to)}`,
    ...(replyTo ? [`Reply-To: ${safeHeader(replyTo)}`] : []),
    `Subject: ${encodeHeader(subject)}`,
    "MIME-Version: 1.0",
    attachments.length ? `Content-Type: multipart/mixed; boundary=\"${boundary}\"` : "Content-Type: text/plain; charset=UTF-8",
  ];
  const body = attachments.length
    ? [
        `--${boundary}`,
        "Content-Type: text/plain; charset=UTF-8",
        "Content-Transfer-Encoding: base64",
        "",
        wrapBase64(encodeBase64(new TextEncoder().encode(text))),
        ...attachments.flatMap((attachment) => [
          `--${boundary}`,
          `Content-Type: ${safeHeader(attachment.type || "application/octet-stream")}; name=\"${safeHeader(attachment.name)}\"`,
          `Content-Disposition: attachment; filename=\"${safeHeader(attachment.name)}\"`,
          "Content-Transfer-Encoding: base64",
          "",
          wrapBase64(encodeBase64(attachment.bytes)),
        ]),
        `--${boundary}--`,
      ].join("\r\n")
    : text;
  const raw = encodeBase64(new TextEncoder().encode(`${headers.join("\r\n")}\r\n\r\n${body}`))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${tokenData.access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw }),
  });
}

export function googleCredentials(env) {
  return {
    clientId: environmentValue(env, "GOOGLE_CLIENT_ID"),
    clientSecret: environmentValue(env, "GOOGLE_CLIENT_SECRET"),
    refreshToken: environmentValue(env, "GOOGLE_REFRESH_TOKEN"),
  };
}
