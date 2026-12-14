'use strict';
/**
 * Doxa Court - notification function (SMS + email)
 * ------------------------------------------------
 * URL:   POST /.netlify/functions/notify
 * Auth:  Authorization: Bearer <Firebase ID token of the signed-in user>
 * Body:  { "type": "welcome" | "signin" | "ready" | "test", "orderId"?: "...", "message"?: "..." }
 * Reply: { ok: boolean, sent: { sms: boolean, email: boolean }, reason?: string }
 *
 * No npm packages and no Firebase Admin SDK. We:
 *   1. check the caller's Firebase ID token (Google "accounts:lookup" REST call),
 *   2. read Firestore over REST using the CALLER'S token, so your Firestore
 *      security rules still protect the data,
 *   3. send through Arkesel / mNotify (SMS) and Resend (email) if configured.
 *
 * If no provider is configured the function answers 200 "not-configured"
 * so the app keeps working silently.
 *
 * File map (top to bottom): settings -> small helpers -> Firebase -> SMS
 * providers -> email -> rate limits -> message builders -> handlers -> main.
 */

/* ============================== 1. SETTINGS ============================== */

// Env vars are read when a request arrives (not at load time) so changes and tests work.
const env = (name, fallback = '') => (process.env[name] || '').trim() || fallback;

const firebaseApiKey = () => env('FIREBASE_API_KEY', 'AIzaSyDAimhbHOoXAZf3HsywxxuuCORKHQeAkDk'); // public web key
const firebaseProject = () => env('FIREBASE_PROJECT_ID', 'doxa-court');

// Roles that may tell a customer "your order is ready".
const STAFF_ROLES = ['staff', 'admin', 'cashier', 'chef', 'cook', 'supervisor'];

const SYNTHETIC_EMAIL_SUFFIX = '@phone.doxacourt.app'; // fake address for phone-only accounts
const MAX_BODY_BYTES = 2048;
const FETCH_TIMEOUT_MS = 8000;
const ORDER_ID_RE = /^[A-Za-z0-9]{10,40}$/;

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/* ============================== 2. SMALL HELPERS ============================== */

/** Error that carries an HTTP status; the main handler turns it into a JSON reply. */
class HttpError extends Error {
  constructor(status, reason) {
    super(reason);
    this.status = status;
    this.reason = reason;
  }
}

/** Escape text before putting it in HTML. Use on EVERY dynamic value. */
function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Remove control characters (newlines, tabs...) and trim. Used for SMS text and subjects. */
function oneLine(value, maxLen) {
  const s = String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return maxLen ? s.slice(0, maxLen) : s;
}

/**
 * Turn a Ghana (or other international) number into digits only, no plus sign.
 *   0247447730 -> 233247447730 ; +233 24 744 7730 -> 233247447730
 * Returns null if it does not look like a real number (must end up 10-15 digits).
 */
function normalisePhone(input) {
  if (input == null) return null;
  let s = String(input).trim().replace(/[\s\-().]/g, ''); // drop spaces, dashes, brackets, dots
  if (s.startsWith('+')) s = s.slice(1);
  if (s.startsWith('00')) s = s.slice(2); // 00233... style
  if (!/^\d+$/.test(s)) return null; // letters or odd symbols -> reject
  if (s.startsWith('0')) {
    // Local format: 0 + 9 digits. Anything else starting with 0 is not valid.
    if (s.length !== 10) return null;
    s = '233' + s.slice(1);
  }
  return s.length >= 10 && s.length <= 15 ? s : null;
}

/** Real email? (not blank, looks like an email, and NOT the fake phone-account address) */
function realEmail(input) {
  const s = String(input || '').trim();
  if (!s || s.length > 254) return null;
  if (s.toLowerCase().endsWith(SYNTHETIC_EMAIL_SUFFIX)) return null;
  return /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(s) ? s : null;
}

/** Hide most of a phone number for logs: 233247447730 -> *********730 */
function maskPhone(p) {
  const s = String(p || '');
  return s.length <= 3 ? '***' : '*'.repeat(s.length - 3) + s.slice(-3);
}

/** First word of a name, safe for SMS. Falls back to "Guest". */
function firstNameOf(...records) {
  for (const r of records) {
    if (!r) continue;
    for (const key of ['firstName', 'name', 'fullName', 'displayName', 'customerName']) {
      const first = oneLine(r[key], 60).split(' ')[0];
      if (first) return first.slice(0, 30);
    }
  }
  return 'Guest';
}

/** fetch() with a timeout so a slow provider can never hang the function. */
async function fetchT(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Log line that never contains secrets or full phone numbers. */
function log(...parts) {
  console.log('[notify]', ...parts);
}

/* ============================== 3. FIREBASE (REST) ============================== */

/** Decode one Firestore REST value ({stringValue: "x"}, {mapValue: {...}} ...) into plain JS. */
function fromFs(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue; // ISO string
  if ('nullValue' in v) return null;
  if ('mapValue' in v) return fromFsFields(v.mapValue.fields);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFs);
  if ('referenceValue' in v) return v.referenceValue;
  return null; // geoPoint, bytes... not needed here
}

/** Decode a Firestore "fields" object into a plain object. */
function fromFsFields(fields) {
  const out = {};
  for (const key of Object.keys(fields || {})) out[key] = fromFs(fields[key]);
  return out;
}

/** Ask Google who this ID token belongs to. Returns { uid, email, emailVerified }. */
async function verifyToken(idToken) {
  let res;
  try {
    res = await fetchT(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey())}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }) }
    );
  } catch (e) {
    throw new HttpError(502, 'auth-unavailable');
  }
  if (res.status >= 500) throw new HttpError(502, 'auth-unavailable');
  if (!res.ok) throw new HttpError(401, 'invalid-token');
  const data = await res.json().catch(() => ({}));
  const user = data && data.users && data.users[0];
  if (!user || !user.localId || user.disabled) throw new HttpError(401, 'invalid-token');
  return { uid: user.localId, email: user.email || '', emailVerified: !!user.emailVerified };
}

/**
 * Read one Firestore document using the caller's own token.
 * Returns the decoded object, or null if the document does not exist.
 * `path` looks like "users/abc123".
 */
async function getDoc(path, idToken) {
  const url =
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebaseProject())}` +
    `/databases/(default)/documents/${path}`;
  let res;
  try {
    res = await fetchT(url, { headers: { Authorization: `Bearer ${idToken}` } });
  } catch (e) {
    throw new HttpError(502, 'database-unavailable');
  }
  if (res.status === 404) return null;
  if (res.status === 401) throw new HttpError(401, 'invalid-token');
  if (res.status === 403) throw new HttpError(403, 'forbidden');
  if (!res.ok) throw new HttpError(502, 'database-unavailable');
  const doc = await res.json().catch(() => ({}));
  return fromFsFields(doc.fields);
}

/** The caller's own profile (users/{uid}); an empty object if they have none yet. */
async function loadProfile(uid, idToken) {
  return (await getDoc(`users/${encodeURIComponent(uid)}`, idToken)) || {};
}

function hasRole(profile, allowed) {
  return allowed.includes(String(profile.role || '').trim().toLowerCase());
}

/* ============================== 4. SMS PROVIDERS ============================== */
/*
 * To add another SMS company (Hubtel, Twilio...): write one small function like
 * sendArkesel below, then add a line to SMS_PROVIDERS. Each entry says:
 *   configured() -> true when its env vars are set
 *   send(phone, message) -> resolves true if the provider accepted the message
 * Then set SMS_PROVIDER=<your key> in Netlify.
 */

/** Sender name shown on the phone. Max 11 characters (a rule for alphanumeric sender IDs). */
const senderId = () => env('SMS_SENDER_ID', env('ARKESEL_SENDER_ID', 'DoxaCourt')).slice(0, 11);

async function sendArkesel(phone, message) {
  const res = await fetchT('https://sms.arkesel.com/api/v2/sms/send', {
    method: 'POST',
    headers: { 'api-key': env('ARKESEL_API_KEY'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ sender: senderId(), message, recipients: [phone] }),
  });
  const data = await res.json().catch(() => ({}));
  return res.ok && String(data.status || 'success').toLowerCase() !== 'error';
}

async function sendMnotify(phone, message) {
  const res = await fetchT(
    `https://api.mnotify.com/api/sms/quick?key=${encodeURIComponent(env('MNOTIFY_API_KEY'))}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient: [phone], sender: senderId(), message }),
    }
  );
  const data = await res.json().catch(() => ({}));
  return res.ok && String(data.status || 'success').toLowerCase() === 'success';
}

const SMS_PROVIDERS = {
  arkesel: { configured: () => !!env('ARKESEL_API_KEY'), send: sendArkesel },
  mnotify: { configured: () => !!env('MNOTIFY_API_KEY'), send: sendMnotify },
};

function activeSmsProvider() {
  return SMS_PROVIDERS[env('SMS_PROVIDER', 'arkesel').toLowerCase()] || null;
}
const smsConfigured = () => !!(activeSmsProvider() && activeSmsProvider().configured());

/** Send one SMS. Never throws; returns true/false. */
async function sendSms(phone, message) {
  try {
    const ok = await activeSmsProvider().send(phone, oneLine(message, 480));
    log('sms', ok ? 'sent' : 'rejected', 'to', maskPhone(phone));
    return ok;
  } catch (e) {
    log('sms failed', 'to', maskPhone(phone), e && e.name);
    return false;
  }
}

/* ============================== 5. EMAIL (Resend) ============================== */

const emailConfigured = () => !!env('RESEND_API_KEY');

/** Send one email through Resend. Never throws; returns true/false. */
async function sendEmail(to, { subject, html, text }) {
  try {
    const res = await fetchT('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: env('EMAIL_FROM', 'Doxa Court <onboarding@resend.dev>'),
        to: [to],
        subject: oneLine(subject, 150),
        html,
        text,
      }),
    });
    log('email', res.ok ? 'sent' : `rejected (${res.status})`);
    return res.ok;
  } catch (e) {
    log('email failed', e && e.name);
    return false;
  }
}

/** The site's own web address (origin only), or '' if SITE_URL is missing/invalid. */
function siteOrigin() {
  try {
    const u = new URL(env('SITE_URL'));
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : '';
  } catch (e) {
    return '';
  }
}

const FOOTER_TEXT = 'Soe, Bolgatanga, Ghana · 0247447730 / 0382097370 · info@doxacourt.com';

/** Wrap content in the Doxa Court email look. `bodyHtml` must already be escaped HTML. */
function emailLayout({ heading, bodyHtml }) {
  const site = siteOrigin();
  const siteLine = site
    ? `<br><a href="${esc(site)}" style="color:#9a6f0c;text-decoration:none">${esc(site.replace(/^https?:\/\//, ''))}</a>`
    : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px 12px;background:#f5f0e8;font-family:Helvetica,Arial,sans-serif;color:#2b2233">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:6px;overflow:hidden">
  <div style="background:#34084f;padding:30px 24px 26px;text-align:center;border-bottom:4px solid #d9a21b">
    <div style="font-family:Georgia,'Times New Roman',serif;font-size:28px;letter-spacing:3px;color:#ffffff">DOXA COURT</div>
    <div style="font-family:Georgia,'Times New Roman',serif;font-style:italic;font-size:14px;color:#d9a21b;margin-top:6px">You can dream again.</div>
  </div>
  <div style="padding:28px 24px;font-size:16px;line-height:1.65">
    <h1 style="font-family:Georgia,'Times New Roman',serif;font-weight:normal;font-size:24px;color:#34084f;margin:0 0 16px">${esc(heading)}</h1>
    ${bodyHtml}
  </div>
  <div style="background:#faf7f2;padding:18px 24px;font-size:12px;line-height:1.7;color:#6b6075;text-align:center;border-top:1px solid #eee">
    ${esc(FOOTER_TEXT)}${siteLine}
  </div>
</div>
</body></html>`;
}

/** Plain-text twin of every email (some mail apps only show this). */
function emailText(heading, lines) {
  const site = siteOrigin();
  return [heading, '', ...lines, '', '-- Doxa Court. You can dream again.', FOOTER_TEXT, site].filter((l) => l !== null).join('\n').trim();
}

const para = (text) => `<p style="margin:0 0 14px">${esc(text)}</p>`;

/** Time in Ghana, e.g. "10 Dec 2026, 14:05 (Ghana time)". */
function accraTime(ms) {
  try {
    const t = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Accra', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
    return `${t} (Ghana time)`;
  } catch (e) {
    return new Date(ms).toISOString();
  }
}

/* ============================== 6. MESSAGES ============================== */

function welcomeSms(name) {
  return `Welcome to Doxa Court, ${name}. Your account is ready. We look forward to hosting you in Bolgatanga. You can dream again.`;
}

function welcomeEmail(name) {
  const lines = [
    `Dear ${name},`,
    'Welcome to Doxa Court. Your account is ready, and we are delighted to have you with us.',
    'Whether you are staying the night, dining with friends or planning an occasion, our team in Bolgatanga is here to make every moment feel considered.',
    'You can dream again.',
  ];
  return {
    subject: 'Welcome to Doxa Court',
    html: emailLayout({ heading: `Welcome, ${name}`, bodyHtml: lines.map(para).join('') }),
    text: emailText(`Welcome, ${name}`, lines),
  };
}

function signinSms(when) {
  return `Doxa Court security: a new sign-in to your account was made on ${when}. If this wasn't you, change your password immediately.`;
}

function signinEmail(name, when) {
  const lines = [
    `Dear ${name},`,
    `We noticed a sign-in to your Doxa Court account from a new device on ${when}.`,
    "If this wasn't you, change your password immediately.",
  ];
  return {
    subject: 'New sign-in to your Doxa Court account',
    html: emailLayout({ heading: 'New sign-in detected', bodyHtml: lines.map(para).join('') }),
    text: emailText('New sign-in detected', lines),
  };
}

function readySms(name, orderId, note) {
  const ref = '#' + orderId.slice(-6).toUpperCase();
  const base = `Hi ${name}, your Doxa Court order ${ref} is ready for collection. Thank you!`;
  return note ? `${base} Note: ${note}` : base;
}

function testEmail() {
  const lines = ['This is a test message from your Doxa Court site.', 'If you can read this, email notifications are working.'];
  return {
    subject: 'Doxa Court test notification',
    html: emailLayout({ heading: 'Email is working', bodyHtml: lines.map(para).join('') }),
    text: emailText('Email is working', lines),
  };
}

/* ============================== 7. RATE LIMITS (best effort, in memory) ============================== */
/*
 * Netlify may start a fresh copy of this function at any time, which empties
 * this memory. So these limits are a brake against accidents and casual
 * abuse, not a perfect guarantee.
 */
const hits = new Map(); // key -> [timestamps in ms]
const MAX_KEYS = 5000;

/**
 * rules = [{ windowMs, max }, ...]. Returns true (and records the hit) if every rule
 * still has room, otherwise false.
 */
function allow(key, rules) {
  const now = Date.now();
  const longest = Math.max(...rules.map((r) => r.windowMs));
  const recent = (hits.get(key) || []).filter((t) => now - t < longest);
  for (const r of rules) {
    if (recent.filter((t) => now - t < r.windowMs).length >= r.max) {
      hits.set(key, recent);
      return false;
    }
  }
  recent.push(now);
  hits.delete(key); // re-insert so the oldest keys are first in the Map
  hits.set(key, recent);
  while (hits.size > MAX_KEYS) hits.delete(hits.keys().next().value);
  return true;
}

const LIMITS = {
  welcome: [{ windowMs: 6 * HOUR, max: 1 }],
  signin: [{ windowMs: 6 * HOUR, max: 1 }, { windowMs: DAY, max: 3 }],
  ready: [{ windowMs: 7 * DAY, max: 3 }], // per ORDER, not per user
  test: [{ windowMs: 60 * 1000, max: 3 }],
};

/* ============================== 8. SENDING ============================== */

const NONE = { sms: false, email: false };

/**
 * Shared sending step.
 *   phone  - normalised phone or null        sms  - text or null
 *   email  - real email or null              mail - {subject, html, text} or null
 *   limit  - { key, rules } to rate limit
 */
async function deliver({ phone, sms, email, mail, limit }) {
  const smsOn = smsConfigured();
  const emailOn = emailConfigured();
  if (!smsOn && !emailOn) return { status: 200, ok: true, sent: NONE, reason: 'not-configured' };

  const toSms = smsOn && phone && sms;
  const toEmail = emailOn && email && mail;
  if (!toSms && !toEmail) return { status: 200, ok: true, sent: NONE, reason: 'no-contact' };

  if (limit && !allow(limit.key, limit.rules)) return { status: 429, ok: false, sent: NONE, reason: 'rate-limited' };

  const [smsSent, emailSent] = await Promise.all([
    toSms ? sendSms(phone, sms) : false,
    toEmail ? sendEmail(email, mail) : false,
  ]);
  const ok = smsSent || emailSent;
  return { status: ok ? 200 : 502, ok, sent: { sms: smsSent, email: emailSent }, ...(ok ? {} : { reason: 'send-failed' }) };
}

/** Contact details from a user profile (+ the email Firebase Auth knows about). */
function contactOf(profile, auth) {
  return {
    phone: normalisePhone(profile.phone),
    email: realEmail(profile.email) || realEmail(auth.email),
    name: firstNameOf(profile),
  };
}

/* ============================== 9. REQUEST TYPES ============================== */

async function handleWelcome(ctx) {
  const profile = await loadProfile(ctx.auth.uid, ctx.token);
  const c = contactOf(profile, ctx.auth);
  return deliver({
    phone: c.phone,
    sms: welcomeSms(c.name),
    email: c.email,
    mail: welcomeEmail(c.name),
    limit: { key: `welcome:${ctx.auth.uid}`, rules: LIMITS.welcome },
  });
}

async function handleSignin(ctx) {
  const profile = await loadProfile(ctx.auth.uid, ctx.token);
  const c = contactOf(profile, ctx.auth);
  const when = accraTime(Date.now());
  return deliver({
    phone: c.phone,
    sms: signinSms(when),
    email: c.email,
    mail: signinEmail(c.name, when),
    limit: { key: `signin:${ctx.auth.uid}`, rules: LIMITS.signin },
  });
}

async function handleReady(ctx) {
  const { orderId } = ctx.body;
  if (typeof orderId !== 'string' || !ORDER_ID_RE.test(orderId)) throw new HttpError(400, 'invalid-order-id');

  const me = await loadProfile(ctx.auth.uid, ctx.token);
  if (!hasRole(me, STAFF_ROLES)) throw new HttpError(403, 'forbidden');

  const order = await getDoc(`orders/${orderId}`, ctx.token);
  if (!order) throw new HttpError(404, 'order-not-found');

  // The phone ALWAYS comes from the order document, never from the request.
  const phone = normalisePhone(order.phone || order.customerPhone);
  if (!phone) return { status: 200, ok: true, sent: NONE, reason: 'no-contact' };

  // Optional short staff note; only text, max 80 characters.
  const note = typeof ctx.body.message === 'string' ? oneLine(ctx.body.message, 80) : '';

  return deliver({
    phone,
    sms: readySms(firstNameOf(order), orderId, note),
    limit: { key: `ready:${orderId}`, rules: LIMITS.ready },
  });
}

async function handleTest(ctx) {
  const me = await loadProfile(ctx.auth.uid, ctx.token);
  if (!hasRole(me, ['admin'])) throw new HttpError(403, 'forbidden');

  const c = contactOf(me, ctx.auth);
  const result = await deliver({
    phone: c.phone,
    sms: 'Doxa Court test: SMS notifications are working.',
    email: c.email,
    mail: testEmail(),
    limit: { key: `test:${ctx.auth.uid}`, rules: LIMITS.test },
  });
  return { ...result, providers: { sms: smsConfigured(), email: emailConfigured() } };
}

const HANDLERS = { welcome: handleWelcome, signin: handleSignin, ready: handleReady, test: handleTest };

/* ============================== 10. CORS + MAIN HANDLER ============================== */

/** Returns the value for Access-Control-Allow-Origin, or '' if this origin is not allowed. */
function allowedOrigin(origin) {
  if (!origin) return '';
  const list = env('ALLOWED_ORIGIN').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
  const site = siteOrigin();
  if (site) list.push(site);
  if (list.includes('*')) return '*';
  if (list.includes(origin)) return origin;
  try {
    const u = new URL(origin);
    if (u.protocol === 'https:' && u.hostname.endsWith('.netlify.app')) return origin; // previews
  } catch (e) {
    /* not a URL -> not allowed */
  }
  return '';
}

function headerOf(event, name) {
  const h = event.headers || {};
  const key = Object.keys(h).find((k) => k.toLowerCase() === name);
  return key ? String(h[key]) : '';
}

exports.handler = async (event) => {
  // Response headers (CORS only added for allowed origins).
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin' };
  const origin = allowedOrigin(headerOf(event, 'origin'));
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
    headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    headers['Access-Control-Max-Age'] = '86400';
  }

  // Always the same JSON shape.
  const reply = (status, { ok = false, sent = NONE, reason, ...extra } = {}) => ({
    statusCode: status,
    headers,
    body: JSON.stringify({ ok, sent, ...(reason ? { reason } : {}), ...extra }),
  });

  try {
    if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers, body: '' };
    if (event.httpMethod !== 'POST') throw new HttpError(405, 'method-not-allowed');

    // Body: size limit first (cheap), parsed later.
    let raw = event.body || '';
    if (event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8');
    if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) throw new HttpError(413, 'body-too-large');

    // Who is calling?
    const m = /^Bearer\s+(\S+)$/i.exec(headerOf(event, 'authorization').trim());
    if (!m) throw new HttpError(401, 'missing-token');
    const token = m[1];
    const auth = await verifyToken(token);

    let body;
    try {
      body = JSON.parse(raw || '{}');
    } catch (e) {
      throw new HttpError(400, 'invalid-json');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'invalid-body');
    if (typeof body.type !== 'string' || !Object.prototype.hasOwnProperty.call(HANDLERS, body.type)) {
      throw new HttpError(400, 'invalid-type');
    }

    const { status, ...result } = await HANDLERS[body.type]({ auth, token, body });
    log(body.type, 'uid', auth.uid.slice(0, 6), 'sms', result.sent.sms, 'email', result.sent.email, result.reason || '');
    return reply(status, result);
  } catch (e) {
    if (e instanceof HttpError) return reply(e.status, { reason: e.reason });
    log('unexpected error', e && e.name);
    return reply(500, { reason: 'server-error' });
  }
};

// Exposed only so notify.test.js can check the small pieces. Netlify ignores this.
exports._test = { normalisePhone, realEmail, fromFs, esc, maskPhone, resetLimits: () => hits.clear() };
