'use strict';
/* Visitor portal accounts.
 *
 * Identity used to be the `vid` cookie alone, so favorites and saved
 * searches vanished on a new device or a cleared browser. An account
 * is an email + salted PBKDF2 hash linked to one lead and one primary
 * visitorId. Signing in stitches the current anonymous visitor into
 * that primary visitor (activity, reactions, saved searches, shares,
 * inquiries), then points the vid cookie at the primary, so every
 * existing portal endpoint keeps working unchanged.
 *
 * Nothing is deleted by a stitch: the anonymous visitor record stays,
 * marked mergedInto, and copied activity carries sourceVisitorId.
 * Accounts are optional. The registration gate still works with name
 * and email alone, exactly as before.
 */
const crypto = require('node:crypto');

const USER_SESSION_MS = 30 * 24 * 3600 * 1000;
const MAX_PASSWORD = 200;

function hashPassword(pw, salt) {
  return crypto.pbkdf2Sync(String(pw), salt, 150000, 32, 'sha256').toString('hex');
}
function newPasswordRecord(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: hashPassword(pw, salt) };
}
function verifyPassword(rec, pw) {
  if (!rec || typeof pw !== 'string' || !pw || pw.length > MAX_PASSWORD) return false;
  if (typeof rec.salt !== 'string' || typeof rec.hash !== 'string') return false;
  const h = Buffer.from(hashPassword(pw, rec.salt));
  const expect = Buffer.from(rec.hash);
  // A damaged stored hash must fail, not throw.
  return h.length === expect.length && crypto.timingSafeEqual(h, expect);
}
function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Password must be at least 8 characters';
  if (pw.length > MAX_PASSWORD) return 'Password is too long';
  return '';
}

function signUserSession(secret, account) {
  const payload = Buffer.from(JSON.stringify({
    user: account.id, v: account.tokenVersion || 0,
    csrf: crypto.randomBytes(24).toString('base64url'),
    exp: Date.now() + USER_SESSION_MS,
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update('user.' + payload).digest('base64url');
  return payload + '.' + sig;
}
function checkUserSession(secret, cookieVal) {
  if (!cookieVal) return null;
  const [payload, sig] = String(cookieVal).split('.');
  if (!payload || !sig) return null;
  const expect = crypto.createHmac('sha256', secret).update('user.' + payload).digest('base64url');
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.exp > Date.now() && data.user ? data : null;
  } catch { return null; }
}

function accountByEmail(store, email) {
  const e = String(email || '').trim().toLowerCase();
  return (store.userAccounts || []).find((a) => String(a.email).toLowerCase() === e) || null;
}
function accountById(store, id) {
  return (store.userAccounts || []).find((a) => a.id === id) || null;
}
// Resolve a session cookie against the store on every request, the same
// way admin roles are resolved: a bumped tokenVersion (password change,
// reset, sign-out-everywhere) kills every older session at once.
function sessionAccount(store, secret, cookieVal) {
  const s = checkUserSession(secret, cookieVal);
  if (!s) return null;
  const a = accountById(store, s.user);
  if (!a || (a.tokenVersion || 0) !== (s.v || 0)) return null;
  return a;
}

const DEFAULT_ALERT_PREFS = Object.freeze({ emailAlerts: true, smsAlerts: false, priceChanges: true, newListings: true });
function alertPrefsOf(rec) {
  const out = { ...DEFAULT_ALERT_PREFS };
  const src = (rec && rec.alertPrefs) || {};
  for (const k of Object.keys(DEFAULT_ALERT_PREFS)) if (typeof src[k] === 'boolean') out[k] = src[k];
  return out;
}

// The account whose private portal lives on this visitor id, if any.
function accountByVisitor(store, vid) {
  return (store.userAccounts || []).find((a) => a.visitorId === vid) || null;
}
// Visitor ids come from a cookie, so they're untrusted object keys.
// "__proto__" as a visitor id wrote through to Object.prototype.
function safeVisitorId(v) {
  return typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v) && !(v in Object.prototype) ? v : '';
}

/* Stitch an anonymous visitor into an account's primary visitor.
 * Returns a summary for the activity log, or null when there is nothing
 * to move (same visitor, or the anonymous side never did anything). */
function stitchVisitor(store, fromVid, toVid, nowIso) {
  if (!fromVid || !toVid || fromVid === toVid) return null;
  const from = store.visitors[fromVid];
  if (!from || from.mergedInto === toVid) return null;
  if (!store.visitors[toVid]) {
    store.visitors[toVid] = { id: toVid, createdAt: nowIso(), lastActiveAt: nowIso(), activity: [], reactions: {}, viewCount: 0, viewedKeys: [] };
  }
  const to = store.visitors[toVid];
  const moved = { activity: 0, reactions: 0, savedSearches: 0, inquiries: 0, shares: 0, views: 0, chats: 0 };

  for (const a of from.activity || []) {
    to.activity.push({ ...a, detail: { ...(a.detail || {}), sourceVisitorId: fromVid } });
    moved.activity++;
  }
  to.activity.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  if (to.activity.length > 2000) to.activity = to.activity.slice(-2000);

  for (const [key, r] of Object.entries(from.reactions || {})) {
    // The newer reaction wins; an existing newer choice is never clobbered.
    if (!to.reactions[key] || String(r.ts || '') > String(to.reactions[key].ts || '')) {
      to.reactions[key] = r;
      moved.reactions++;
    }
  }
  for (const key of from.viewedKeys || []) {
    if (!to.viewedKeys.includes(key)) { to.viewedKeys.push(key); moved.views++; }
  }
  to.viewCount = to.viewedKeys.length;
  if (!to.firstTouch && from.firstTouch) to.firstTouch = from.firstTouch;

  for (const s of store.savedSearches || []) {
    if (s.visitorId === fromVid) { s.visitorId = toVid; moved.savedSearches++; }
  }
  for (const i of store.inquiries || []) {
    if (i.visitorId === fromVid) { i.visitorId = toVid; moved.inquiries++; }
  }
  for (const sh of store.shares || []) {
    if (sh.visitorId === fromVid) { sh.visitorId = toVid; moved.shares++; }
  }
  // Chats used to stay behind, so a conversation held
  // before signing in vanished from the client's record and the export.
  for (const c of store.chats || []) {
    if (c.visitorId === fromVid) { c.visitorId = toVid; moved.chats++; }
  }
  if (from.createdAt && (!to.createdAt || String(from.createdAt) < String(to.createdAt))) to.createdAt = from.createdAt;
  from.mergedInto = toVid;
  from.mergedAt = nowIso();
  return moved;
}

module.exports = {
  USER_SESSION_MS, MAX_PASSWORD, hashPassword, newPasswordRecord, verifyPassword,
  passwordProblem, signUserSession, checkUserSession, accountByEmail, accountById,
  sessionAccount, DEFAULT_ALERT_PREFS, alertPrefsOf, stitchVisitor, accountByVisitor, safeVisitorId,
};
