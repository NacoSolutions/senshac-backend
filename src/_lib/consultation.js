import { environmentValue } from './environment.js';
import { googleCredentials, sendGoogleMail } from './google-mail.js';

const ZONE = 'Europe/Madrid';
const SLOT_MINUTES = 90;
const TIMES = ['09:30', '11:30', '13:30', '15:30', '16:30'];

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

function dateValid(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`));
}

function slotsFor(date) {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  return weekday > 0 && weekday < 6 ? TIMES : [];
}

async function googleToken(env) {
  const credentials = googleCredentials(env);
  if (!credentials.clientId || !credentials.clientSecret || !credentials.refreshToken) return null;
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: credentials.clientId, client_secret: credentials.clientSecret, refresh_token: credentials.refreshToken, grant_type: 'refresh_token' }),
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw new Error('Google authentication failed');
  return data.access_token;
}

function localDateTime(date, time) {
  return `${date}T${time}:00`;
}

function madridDateTime(date, time) {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let instant = target;
  for (let i = 0; i < 3; i += 1) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(instant));
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    const represented = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day), Number(values.hour), Number(values.minute));
    instant += target - represented;
  }
  return instant;
}

const GOOGLE_CALENDAR_ERROR_CODES = new Set([
  'accessNotConfigured', 'authError', 'backendError', 'calendarNotFound', 'dailyLimitExceeded',
  'forbiddenForNonOrganizer', 'insufficientPermissions', 'internalError', 'invalid', 'invalidCredentials',
  'invalidParameter', 'notFound', 'rateLimitExceeded', 'quotaExceeded', 'required', 'serviceUnavailable',
  'userRateLimitExceeded', 'domainPolicy', 'PERMISSION_DENIED', 'RESOURCE_EXHAUSTED', 'UNAUTHENTICATED',
  'INVALID_ARGUMENT', 'NOT_FOUND', 'FAILED_PRECONDITION', 'INTERNAL', 'UNAVAILABLE',
]);

function googleErrorReason(data) {
  const reason = data?.error?.errors?.[0]?.reason || data?.error?.status || data?.error?.reason;
  return typeof reason === 'string' && GOOGLE_CALENDAR_ERROR_CODES.has(reason) ? reason : 'UNKNOWN';
}

async function availability(date, env) {
  const slots = slotsFor(date);
  const credentials = googleCredentials(env);
  if (!credentials.clientId || !credentials.clientSecret || !credentials.refreshToken) return slots;
  const token = await googleToken(env);
  const start = new Date(madridDateTime(date, '00:00')).toISOString();
  const end = new Date(madridDateTime(date, '23:59')).toISOString();
  const response = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ timeMin: start, timeMax: end, timeZone: ZONE, items: [{ id: environmentValue(env, 'GOOGLE_CALENDAR_ID') || 'primary' }] }),
  });
  const data = await response.json();
  if (!response.ok) {
    console.error('Google Calendar availability failed', { status: response.status, reason: googleErrorReason(data) });
    throw new Error('Google Calendar availability failed');
  }
  const calendarId = environmentValue(env, 'GOOGLE_CALENDAR_ID') || 'primary';
  const busy = data.calendars?.[calendarId]?.busy || [];
  return slots.filter((time) => {
    const begin = madridDateTime(date, time);
    const finish = begin + SLOT_MINUTES * 60_000;
    return busy.every(({ start: from, end: to }) => finish <= Date.parse(from) || begin >= Date.parse(to));
  });
}

async function uploadDrive(file, token, folderId) {
  const metadata = { name: file.name, ...(folderId ? { parents: [folderId] } : {}) };
  const body = new FormData();
  body.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  body.append('file', file, file.name);
  const response = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink', {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body,
  });
  const data = await response.json();
  if (!response.ok) throw new Error('Google Drive upload failed');
  const permission = await fetch(`https://www.googleapis.com/drive/v3/files/${data.id}/permissions`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'anyone', role: 'reader' }),
  });
  if (!permission.ok) throw new Error('Google Drive sharing failed');
  return { name: data.name, url: data.webViewLink || `https://drive.google.com/file/d/${data.id}/view` };
}

export async function onRequestOptions({ request }) {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const allowed = ['https://senshac.com', 'https://dev.senshac.com', 'https://dev.senshac-frontend.pages.dev'].includes(origin);
  return allowed ? { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' } : {};
}

function withCors(response, request) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(request))) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}

export async function onRequestGet({ request, env }) {
  const date = new URL(request.url).searchParams.get('date') || '';
  if (!dateValid(date)) return withCors(json({ ok: false, error: 'invalid-date' }, 400), request);
  try { return withCors(json({ slots: await availability(date, env) }), request); }
  catch (error) { return withCors(json({ ok: false, error: error.message }, 502), request); }
}

export async function onRequestPost({ request, env }) {
  try {
    const multipart = request.headers.get('Content-Type')?.includes('multipart/form-data');
    const form = multipart ? await request.formData() : null;
    const data = form ? Object.fromEntries(form.entries()) : await request.json();
    const files = form ? form.getAll('files').filter((file) => file instanceof File && file.size) : [];
    if (!data.name?.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email || '') || !dateValid(data.date) || !slotsFor(data.date).includes(data.time)) return withCors(json({ ok: false, error: 'invalid-booking' }, 400), request);
    if (env.TURNSTILE_SECRET_KEY) {
      const tokenValue = data.turnstileToken || data['cf-turnstile-response'];
      const result = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: tokenValue || '', remoteip: request.headers.get('CF-Connecting-IP') || '' }) });
      if (!(await result.json()).success) return withCors(json({ ok: false, error: 'turnstile-failed' }, 400), request);
    }
    let tags = data.tags || data.projectTags || [];
    if (typeof tags === 'string') { try { tags = JSON.parse(tags); } catch { tags = tags.split(',').map((tag) => tag.trim()).filter(Boolean); } }
    if (!Array.isArray(tags)) return withCors(json({ ok: false, error: 'invalid-tags' }, 400), request);
    const token = await googleToken(env);
    if (!token) return withCors(json({ ok: false, error: 'google-not-configured' }, 503), request);
    const driveLinks = [];
    for (const file of files) driveLinks.push(await uploadDrive(file, token, environmentValue(env, 'GOOGLE_DRIVE_FOLDER_ID')));
    const ownerEmail = environmentValue(env, 'CONSULTATION_OWNER_EMAIL')
      || (env.APP_ENV === 'development' ? environmentValue(env, 'CONTACT_EMAIL') : 'ester@senshac.com');
    const attendees = [...new Set([data.email, ownerEmail].filter(Boolean))].map((email) => ({ email }));
    const event = {
      summary: `Senshac consultation — ${data.name.trim()}`,
      description: [`Client: ${data.name.trim()} <${data.email}>`, `Project: ${tags.join(', ')}`, `Notes: ${data.notes || ''}`, ...driveLinks.map((link) => `File: ${link.url}`)].join('\n'),
      start: { dateTime: localDateTime(data.date, data.time), timeZone: ZONE },
      end: { dateTime: localDateTime(data.date, (() => { const [h, m] = data.time.split(':').map(Number); const total = h * 60 + m + SLOT_MINUTES; return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`; })()), timeZone: ZONE },
      attendees,
      conferenceData: { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
    };
    const calendarId = environmentValue(env, 'GOOGLE_CALENDAR_ID') || 'primary';
    const calendarUrl = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
    calendarUrl.searchParams.set('conferenceDataVersion', '1');
    calendarUrl.searchParams.set('sendUpdates', 'all');
    const calendarResponse = await fetch(calendarUrl, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(event) });
    const calendarEvent = await calendarResponse.json();
    if (!calendarResponse.ok) throw new Error('Google Calendar booking failed');
    const meetLink = calendarEvent.hangoutLink || calendarEvent.conferenceData?.entryPoints?.find((entry) => entry.entryPointType === 'video')?.uri || '';
    const emailResponse = await sendGoogleMail(env, { to: data.email, subject: 'Your Senshac consultation is booked', text: [`Hi ${data.name.trim()},`, `Your consultation is booked for ${data.date} at ${data.time} (${ZONE}).`, `Google Meet: ${meetLink}`, ...driveLinks.map((link) => `${link.name}: ${link.url}`)].join('\n\n') });
    if (!emailResponse?.ok) throw new Error('Confirmation email unavailable');
    return withCors(json({ ok: true, meetLink, eventId: calendarEvent.id, driveLinks }), request);
  } catch (error) { return withCors(json({ ok: false, error: error.message || 'booking-failed' }, 502), request); }
}
