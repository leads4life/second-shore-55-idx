'use strict';
/* Second Shore IDX — standalone server edition. Node.js standard library only. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { AsyncLocalStorage } = require('node:async_hooks');
const { readStore, mutate, DATA_DIR, listBackups, backupStore, storeBlogCategories, cleanBlogCategories, normalizeFeatures, normalizeLeadDistribution } = require('./lib/store');
const spark = require('./lib/spark');
const age55 = require('./lib/age55');
const { COUNTIES, areaName } = require('./lib/counties');
const assistant = require('./lib/assistant');
const { sendMail } = require('./lib/smtp');
const notify = require('./lib/notify');
const twilio = require('./lib/twilio');
const ai = require('./lib/ai');
const sample = require('./lib/sample');
const subdivisionsLib = require('./lib/subdivisions');
const mcp = require('./lib/mcp');
const { sanitizeCmsHtml, sanitizeCmsDeep } = require('./lib/sanitize');
const { excerpt } = require('./lib/text');
const { plainBlog } = require('./lib/blog-markup');
const portalAuth = require('./lib/portal-auth');
const staticPages = require('./lib/static-pages');
const indexnow = require('./lib/indexnow');
const community3d = require('./lib/community-3d');
const { cmsVars, publicPages, realLinks } = require('./lib/cms-render');
const { marketMethodology } = require('./lib/market-methodology');
let contentGuard = null; try { contentGuard = require('./lib/content-guard'); } catch { /* guard optional until present */ }

// Footer IDX disclaimer shown until the owner edits it in Configuration
// (Configuration → Site settings → IDX disclaimer). This is the wording that
// shipped on the site; do not replace it with invented MLS legal text.
const DEFAULT_DISCLAIMER = "IDX information is provided exclusively for consumers' personal, non-commercial use, may not be used for any purpose other than to identify prospective properties consumers may be interested in purchasing, and is deemed reliable but is not guaranteed accurate by BeachesMLS. All listings featuring the BMLS logo are provided by BeachesMLS, Inc. This information is not verified for authenticity or accuracy and is not guaranteed. Copyright ©2026 BeachesMLS, Inc.";
// Default is the live Render URL until the the website domain
// cutover; set SITE_URL in the environment to flip it.
// Demo until SITE_LIVE=1: every answer tells search engines to stay out,
// and each page carries a label saying the firm is made up.
const DEMO = process.env.SITE_LIVE !== '1';
const SITE_URL = (process.env.SITE_URL || 'https://www.secondshorerealty.example').replace(/\/+$/, '');

// Spin-off branding for server templates: values come from
// config.branding (Configuration/store); defaults are the current
// Second Shore values, so rendered output is unchanged until rebranded.
// Accepts either a config object or a whole store.
function brand(cfg) {
  const b = (cfg && cfg.branding) || (cfg && cfg.config && cfg.config.branding) || {};
  return {
    shortName: b.shortName || 'Second Shore',
    brokerageName: b.brokerageName || 'Second Shore Realty',
    phone: b.phone || '561-555-0155'
  };
}

// ---------- .env ----------
(function loadEnv() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* .env optional when env vars are set directly */ }
})();

const PORT = Number(process.env.PORT || 3000);
// Bootstrap only: until the owner completes the one-time back-end setup
// (username + password, stored as a salted PBKDF2 hash), ADMIN_PASSWORD from
// .env still opens the agent area so an existing deployment is never locked
// out. Once setup is done, the env password stops working.
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const PUBLIC_DIR = path.join(__dirname, 'public');
// Everything the site writes lives under DATA_DIR, so a
// persistent disk mounted there keeps the store, backups, branding
// uploads, onboarding attachments, session secret and roster cache
// through a redeploy. Uploads used to sit in public/, which a deploy
// replaces; /uploads/* is served from DATA_DIR first, public/ second.
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const ONBOARDING_FILES = path.join(DATA_DIR, 'onboarding');

// ---- Static HTML pages (Dec 19, 2026, the owner: "we need each page to be its
// own static HTML file... some method to rebuild the page if something
// changed") ----
// Guides/directory/markets/content pages are real files under
// DATA_DIR/static-pages, generated from the store. Full rebuild on every
// content save (measured fast; dependency tracking would be a way to
// miss a page, and a missed page is stale public copy under the owner's
// license). Boot calls ensure(), so a wiped Render disk rebuilds itself
// without anyone pressing anything. A store-mtime check before serving
// catches writes that bypass the known save paths (MCP, scripts).
staticPages.configure({ siteUrl: SITE_URL, publicDir: PUBLIC_DIR, dataDir: DATA_DIR, markets: spark.MARKET_CITIES, defaultDisclaimer: DEFAULT_DISCLAIMER, demo: DEMO });
const STORE_FILE_PATH = process.env.STORE_FILE || path.join(DATA_DIR, 'store.json');
let staticStoreMtime = 0;
function noteStoreMtime() { try { staticStoreMtime = fs.statSync(STORE_FILE_PATH).mtimeMs; } catch { staticStoreMtime = 0; } }
// Tell IndexNow which public pages changed. Does nothing without INDEXNOW_KEY.
function announce(out) { if (!DEMO && out && out.rebuilt !== false && out.changed && out.changed.length) indexnow.submit(SITE_URL, out.changed).catch(() => {}); }
function guardWarnings(store) {
  if (!contentGuard) return [];
  try { const r = contentGuard.checkContent(store); return Array.isArray(r) ? r : (r.warnings || r.findings || []); } catch (e) { console.error('content guard:', e && e.message); return []; }
}
function rebuildStatic(reason) {
  try {
    const store = readStore();
    const warnings = guardWarnings(store);
    if (warnings.length) console.warn(`[static-pages] content guard: ${warnings.length} price/fee-language warning(s) in guide content. First:`, JSON.stringify(warnings.slice(0, 3)));
    const out = staticPages.rebuild(store, reason);
    noteStoreMtime();
    announce(out);
    console.log(`[static-pages] ${reason}: ${out.pages} pages in ${out.ms}ms`);
    return { ...out, guardWarnings: warnings.length, guardSample: warnings.slice(0, 20) };
  } catch (e) { console.error('[static-pages] rebuild failed:', e); return { ok: false, error: String(e && e.message || e) }; }
}
// Stamp updatedAt only on guides whose text actually changed, so sitemap
// lastmod means something (no fake freshness).
function stampChangedGuides(before, s) {
  const now = new Date().toISOString();
  const key = (g) => JSON.stringify([g.intro, g.overview, g.faq, g.published, g.hoaUrl, g.neighborhoodsHtml]);
  const beforeCities = new Map(((before && before.communities) || []).map((c) => [c.slug, c]));
  for (const c of s.communities || []) {
    const bc = beforeCities.get(c.slug);
    if (!bc || key(bc) !== key(c)) c.updatedAt = now; else if (bc.updatedAt) c.updatedAt = bc.updatedAt;
    const beforeSubs = new Map(((bc && bc.subdivisions) || []).map((x) => [x.slug, x]));
    for (const sub of c.subdivisions || []) {
      const bs = beforeSubs.get(sub.slug);
      if (!bs || key(bs) !== key(sub)) sub.updatedAt = now; else if (bs.updatedAt) sub.updatedAt = bs.updatedAt;
    }
  }
}
let staticCheckAt = 0;
function ensureStaticFresh() {
  if (Date.now() - staticCheckAt < 10000) return; staticCheckAt = Date.now();
  try {
    const m = fs.statSync(STORE_FILE_PATH).mtimeMs;
    if (m !== staticStoreMtime) { const out = staticPages.ensure(readStore()); noteStoreMtime(); announce(out); if (out.rebuilt) console.log(`[static-pages] store changed, rebuilt ${out.pages} pages in ${out.ms}ms`); }
  } catch { /* no store file yet */ }
}

// Session signing secret: from env or generated + persisted in data/
function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const f = path.join(DATA_DIR, '.session-secret');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch {
    const s = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, s, { mode: 0o600 });
    return s;
  }
}
const SECRET = sessionSecret();
function addCookie(res, value) {
  const cur = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', cur ? [].concat(cur, value) : [value]);
}
// Recently Sold note: factual, not invented MLS legal
// text. The governing disclaimer stays the BeachesMLS IDX disclaimer
// above; the owner can replace this line in Configuration (site.soldDisclaimer)
// once BeachesMLS confirms the sold-display rules, and the soldDisplay
// switch can hide every sold surface without a redeploy.
const DEFAULT_SOLD_NOTE = 'Recently sold homes come from the BeachesMLS feed and show closed sales reported by participating brokers. A sold price is what was reported at closing, not an appraisal or a promise of what another home is worth.';
const adminHash = ADMIN_PASSWORD ? crypto.scryptSync(ADMIN_PASSWORD, 'second-shore-salt', 64) : null;

function verifyAdminPassword(pw) {
  if (!adminHash || typeof pw !== 'string') return false;
  const h = crypto.scryptSync(pw, 'second-shore-salt', 64);
  return crypto.timingSafeEqual(h, adminHash);
}

// ---------- back-end login (username + password, PBKDF2) ----------
// The gate over ALL agent areas. First run: no credentials exist, so the
// Agent Log In screen offers the one-time setup that creates the owner's
// username + password. Only a salted PBKDF2 hash is ever stored.
function hashPassword(pw, salt) {
  return crypto.pbkdf2Sync(String(pw), salt, 150000, 32, 'sha256').toString('hex');
}
function verifyAgentPassword(auth, pw) {
  // Length-capped, and a damaged stored hash fails instead of throwing
  // in timingSafeEqual.
  if (!auth || typeof pw !== 'string' || !pw || pw.length > 200) return false;
  if (typeof auth.salt !== 'string' || typeof auth.hash !== 'string') return false;
  const h = Buffer.from(hashPassword(pw, auth.salt));
  const expect = Buffer.from(auth.hash);
  return h.length === expect.length && crypto.timingSafeEqual(h, expect);
}
// Sign-in throttling: 5 failures from one IP lock sign-in for 10 minutes.
const loginAttempts = new Map();
function loginThrottle(ip) {
  const rec = loginAttempts.get(ip);
  if (!rec) return 0;
  if (rec.blockedUntil && rec.blockedUntil > Date.now()) return Math.ceil((rec.blockedUntil - Date.now()) / 1000);
  if (Date.now() - rec.firstAt > 10 * 60000) { loginAttempts.delete(ip); return 0; }
  return 0;
}
function loginFailed(ip) {
  const now = Date.now();
  let rec = loginAttempts.get(ip);
  if (!rec || now - rec.firstAt > 10 * 60000) rec = { count: 0, firstAt: now, blockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= 5) rec.blockedUntil = now + 10 * 60000;
  loginAttempts.set(ip, rec);
}
function loginSucceeded(ip) { loginAttempts.delete(ip); }

const SESSION_MS = 7 * 24 * 3600 * 1000; // queue 3: 7-day admin session, sliding renewal on auth-state
function signSession(username, role, csrf, v) {
  const payload = Buffer.from(JSON.stringify({ admin: true, agent: username || 'owner', role: role || 'owner', v: v || 0, csrf: csrf || crypto.randomBytes(24).toString('base64url'), exp: Date.now() + SESSION_MS })).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function sessionCookieValue(cookieVal) { const s = checkSession(cookieVal); return s && s.csrf ? s.csrf : ''; }
function checkSession(cookieVal) {
  if (!cookieVal) return null;
  const [payload, sig] = cookieVal.split('.');
  if (!payload || !sig) return null;
  const expect = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.exp > Date.now() ? data : null;
  } catch { return null; }
}

// ---------- owner vs agent ----------
// The first account created at agent setup is the OWNER. The owner can
// create additional AGENT accounts. Role is resolved from the store on
// every request (never trusted from the session payload alone): a
// username matching agentAuth is the owner (including pre-split records
// with no role field), a username in agentAccounts is an agent, and the
// bootstrap 'owner' session only counts before any setup exists. A
// signed-in session matching no account is invalid (e.g. an agent whose
// account was deleted) and admin routes refuse it with 401.
function accountFor(store, username, sessionV) {
  if (!username) return null;
  const u = String(username).toLowerCase();
  // tokenVersion revocation: a password
  // change or owner reset bumps it, and every older session stops
  // resolving. Callers that hold a session must pass session.v.
  const live = (rec) => sessionV === undefined || (rec.tokenVersion || 0) === (sessionV || 0);
  if (store.agentAuth && String(store.agentAuth.username).toLowerCase() === u) return live(store.agentAuth) ? { username: store.agentAuth.username, role: 'owner', tokenVersion: store.agentAuth.tokenVersion || 0 } : null;
  const a = (store.agentAccounts || []).find((x) => String(x.username).toLowerCase() === u);
  if (a) return live(a) ? { username: a.username, role: 'agent', tokenVersion: a.tokenVersion || 0 } : null;
  if (u === 'owner' && !store.agentAuth) return { username: 'owner', role: 'owner' };
  return null;
}
function campaignAudience(store, camp) {
  // Audience rule (transparent, computed from existing data only): a lead
  // counts when at least one of its ACTIVE (not unsubscribed) saved
  // searches matches every campaign field that is set. Blank fields match
  // anything. City/type must equal when the saved search sets them; price
  // bands must overlap; beds must equal when both are set. Never a
  // prediction, never invented recipients.
  const city = String(camp.city || '').trim().toLowerCase();
  const type = String(camp.type || '').trim().toLowerCase();
  const minP = camp.minPrice == null ? null : Number(camp.minPrice);
  const maxP = camp.maxPrice == null ? null : Number(camp.maxPrice);
  const beds = camp.beds == null ? null : Number(camp.beds);
  const out = [];
  for (const lead of Object.values(store.leads || {})) {
    const prof = leadProfile(store, lead);
    const active = (prof.savedSearches || []).filter((s) => !s.unsubscribed);
    const hit = active.some((s) => {
      const c = s.criteria || {};
      if (city && String(c.city || '').toLowerCase() !== city) return false;
      if (type && c.type && String(c.type).toLowerCase() !== type) return false;
      if (maxP != null && c.minPrice != null && Number(c.minPrice) > maxP) return false;
      if (minP != null && c.maxPrice != null && Number(c.maxPrice) < minP) return false;
      if (beds != null && c.beds != null && Number(c.beds) !== beds) return false;
      return true;
    });
    if (hit) out.push({ id: lead.id, name: lead.name || '', email: lead.email || '', phone: lead.phone || '' });
  }
  return out;
}
function publicCampaign(store, camp) {
  return Object.assign({}, camp, { audienceCount: campaignAudience(store, camp).length });
}
const PENDING_SEND_NOTE = 'No email sent. Campaign send stays pending until SMTP is configured AND the owner approves the exact text — a queued record, never an automatic send.';

const uid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

// Config change log (queue 10): diff config before/after a save and
// append who/when/what. Secret-looking keys record only changed:true,
// never values. Long strings/arrays are summarized, not dumped.
const SECRET_KEY_RE = /(password|passwd|secret|token|apikey|api_key|auth|credential|private)/i;
function configDiff(before, after, prefix, out) {
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  for (const k of keys) {
    const path = prefix ? prefix + '.' + k : k;
    const a = before ? before[k] : undefined, b = after ? after[k] : undefined;
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    if (SECRET_KEY_RE.test(k)) { out.push({ path, secretChanged: true }); continue; }
    if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) { configDiff(a, b, path, out); continue; }
    const brief = (v) => Array.isArray(v) ? `[${v.length} item${v.length === 1 ? '' : 's'}]` : (typeof v === 'string' && v.length > 120 ? v.slice(0, 120) + '…' : (v === undefined ? null : v));
    out.push({ path, from: brief(a), to: brief(b) });
  }
  return out;
}
function logConfigChange(store, actor, role, before, after) {
  const changes = configDiff(before, after, '', []);
  if (!changes.length) return 0;
  if (!Array.isArray(store.configChangeLog)) store.configChangeLog = [];
  store.configChangeLog.push({ at: nowIso(), actor: String(actor || ''), role: String(role || ''), changes });
  if (store.configChangeLog.length > 1000) store.configChangeLog = store.configChangeLog.slice(-1000);
  return changes.length;
}

// ---------- helpers ----------
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { const raw = part.slice(i + 1).trim(); try { out[part.slice(0, i).trim()] = decodeURIComponent(raw); } catch { out[part.slice(0, i).trim()] = raw; } }
  }
  return out;
}
// Go-live hardening: security headers, gzip for text
// responses, HEAD like GET without a body. The request context carries
// req into the send helpers without changing every call site.
const reqCtx = new AsyncLocalStorage();
function isHttpsReq(req) {
  return !!req && (String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' || process.env.NODE_ENV === 'production');
}
function securityHeaders(req) {
  const h = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };
  if (isHttpsReq(req)) h['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  return h;
}
function cookieSecureSuffix(req) { return isHttpsReq(req) ? '; Secure' : ''; }
const COMPRESSIBLE = /^(application\/json|text\/|application\/javascript)/;
function sendBody(res, code, headers, body) {
  const req = (reqCtx.getStore() || {}).req;
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const out = Object.assign({}, securityHeaders(req), headers);
  // Revalidation for the big cacheable answers. /api/site is close to a
  // megabyte and every visit downloaded it again.
  if (req && req.method === 'GET' && code === 200 && buf.length > 1024 && /no-cache|max-age/.test(out['Cache-Control'] || '')) {
    const tag = 'W/"' + crypto.createHash('sha1').update(buf).digest('base64url').slice(0, 22) + '"';
    out.ETag = tag;
    if (String(req.headers['if-none-match'] || '').split(/,\s*/).includes(tag)) {
      delete out['Content-Type'];
      res.writeHead(304, out);
      return res.end();
    }
  }
  if (req && COMPRESSIBLE.test(out['Content-Type'] || '') && buf.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    buf = zlib.gzipSync(buf);
    out['Content-Encoding'] = 'gzip';
    out['Vary'] = 'Accept-Encoding';
  }
  out['Content-Length'] = buf.length;
  res.writeHead(code, out);
  if (req && req.method === 'HEAD') return res.end();
  return res.end(buf);
}
function sendJson(res, code, obj) {
  return sendBody(res, code, { 'Content-Type': 'application/json' }, JSON.stringify(obj));
}
function sendDownload(res, filename, contentType, body) {
  return sendBody(res, 200, { 'Content-Type': contentType, 'Content-Disposition': `attachment; filename="${filename}"` }, body);
}
function sendHtml(res, code, html) {
  return sendBody(res, code, { 'Content-Type': 'text/html; charset=utf-8' }, html);
}
function sendText(res, code, contentType, text) {
  return sendBody(res, code, { 'Content-Type': contentType }, text);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 9e6) req.destroy(); });
    req.on('end', () => {
      if (!data) return resolve({});
      // The static Contact form posts ordinary form encoding, so it works
      // without JavaScript. Everything else still speaks JSON.
      if (/application\/x-www-form-urlencoded/i.test(String(req.headers['content-type'] || ''))) {
        const out = {};
        for (const [k, v] of new URLSearchParams(data)) out[k] = v;
        return resolve(out);
      }
      try { resolve(JSON.parse(data)); } catch { resolve({}); }
    });
    req.on('error', reject);
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.woff2': 'font/woff2' };
function serveStatic(req, res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\//, '');
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return false;
  const ext = path.extname(file).toLowerCase();
  const hashed = /^\/assets\/index-[A-Za-z0-9_-]+\.(js|css)$/.test(urlPath);
  const cache = ext === '.html' ? 'no-cache' : hashed ? 'public, max-age=31536000, immutable' : 'public, max-age=3600';
  const type = MIME[ext] || 'application/octet-stream';
  if (COMPRESSIBLE.test(type)) { sendBody(res, 200, { 'Content-Type': type, 'Cache-Control': cache }, fs.readFileSync(file)); return true; }
  const ctxReq = (reqCtx.getStore() || {}).req;
  res.writeHead(200, Object.assign({}, securityHeaders(ctxReq), { 'Content-Type': type, 'Cache-Control': cache, 'Content-Length': fs.statSync(file).size }));
  if (ctxReq && ctxReq.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(file).pipe(res);
  return true;
}

function getVisitor(store, vid) {
  if (!store.visitors[vid]) store.visitors[vid] = { id: vid, createdAt: nowIso(), lastActiveAt: nowIso(), activity: [], reactions: {}, viewCount: 0, viewedKeys: [] };
  return store.visitors[vid];
}
function logActivity(store, vid, type, detail) {
  const v = getVisitor(store, vid);
  v.lastActiveAt = nowIso();
  v.activity.push({ ts: nowIso(), type, detail: detail || {} });
  // The export says so when a very long history has been trimmed.
  if (v.activity.length > 2000) { v.activityTrimmed = (v.activityTrimmed || 0) + v.activity.length - 2000; v.activity = v.activity.slice(-2000); }
}
function leadForVisitor(store, vid) {
  return Object.values(store.leads).find((l) => l.visitorId === vid) || null;
}

// One lead per visitor, many forms. A visitor who
// chats with only a phone number and registers later used to keep the
// blank email forever, because the later form saw a lead and stopped.
// Blanks fill in; anything that disagrees with what's on file is kept in
// otherContacts instead of overwriting or disappearing.
function mergeLeadContact(lead, input, via) {
  const next = { name: cleanStr(input.name, 120), email: validEmail(input.email) ? cleanStr(input.email, 160) : '', phone: cleanStr(input.phone, 40) };
  const same = { name: (a, b) => a.toLowerCase() === b.toLowerCase(), email: (a, b) => a.toLowerCase() === b.toLowerCase(), phone: (a, b) => a.replace(/\D/g, '').slice(-10) === b.replace(/\D/g, '').slice(-10) };
  const differs = {};
  for (const k of ['name', 'email', 'phone']) {
    if (!next[k]) continue;
    if (!lead[k]) lead[k] = next[k];
    else if (!same[k](String(lead[k]), next[k])) differs[k] = next[k];
  }
  if (Object.keys(differs).length) {
    const list = Array.isArray(lead.otherContacts) ? lead.otherContacts : [];
    if (!list.some((o) => ['name', 'email', 'phone'].every((k) => (o[k] || '') === (differs[k] || '')))) list.push({ ...differs, via, at: nowIso() });
    lead.otherContacts = list.slice(-25);
  }
  return lead;
}
// Consent is recorded with where it came from, first one wins.
function noteConsent(lead, body, via) {
  if (body.consent !== true && body.consent !== 'true' && body.consent !== 'on') return;
  if (!lead.consentAt) { lead.consentAt = nowIso(); lead.consentVia = via; }
}

// ---------- feature switches + round-robin lead distribution ----------
// Dec 5, 2026: anything not working gets a switch so it can stay
// off until solved and tested. The server is the enforcement point;
// disabled endpoints answer 503 and the client hides entry points.
// Defaults/back-compat live in lib/store.js (missing flag = default).
// Marina AI is not a switch and remains dormant under the no-AI rule.
function featuresOf(storeOrConfig) {
  const cfg = storeOrConfig && storeOrConfig.config ? storeOrConfig.config : (storeOrConfig || {});
  return normalizeFeatures(cfg.features);
}
function featureOn(store, key) {
  return !!featuresOf(store)[key];
}
// Community 3D needs two things, and the public site only hears about
// it when both exist: the switch on, and a Google browser key. The
// environment wins over the store so a Render store wipe can't take
// the key with it; Configuration is the other place it can live.
function maps3dKey(store) {
  const env = String(process.env.GOOGLE_MAPS_3D_API_KEY || '').trim();
  if (env) return env;
  const cfg = (store && store.config) || {};
  return String((cfg.maps3d || {}).apiKey || '').trim();
}
function community3dReady(store) {
  return featureOn(store, 'community3d') && !!maps3dKey(store);
}
function publicFeatures(store) {
  const f = featuresOf(store);
  // Only the flags the public client needs to hide/disable entry points.
  // Admin-only switches (email, campaigns, SMS, MCP, distribution) stay
  // in the owner-only Configuration response; no secrets either way.
  return {
    savedSearchAlerts: f.savedSearchAlerts,
    socialSignIn: f.socialSignIn,
    blog: f.blog,
    openHouses: f.openHouses,
    registrationGate: f.registrationGate,
    portal: f.portal,
    liveChat: f.liveChat,
    joyChat: f.joyChat,
    contactForm: f.contactForm,
    sellerEstimate: f.sellerEstimate,
    retargeting: f.retargeting,
    behavioralTriggers: f.behavioralTriggers,
    agentPages: f.agentPages,
    soldDisplay: f.soldDisplay,
    marketDerivatives: f.marketDerivatives,
    // Not the raw switch: on-without-a-key must look exactly like off,
    // or the client would offer a button that can't work.
    community3d: community3dReady(store)
  };
}
function featureOff(res, label) {
  return sendJson(res, 503, { ok: false, error: `${label} is turned off` });
}
// Lead-capture validation shared by register/contact/inquiry/seller/RSVP:
// the forms already require these client-side; the server must too, or a
// direct POST creates junk leads with no way to contact them.
const validEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || '').trim());
const cleanStr = (v, max) => (typeof v === 'string' || typeof v === 'number') ? String(v).trim().slice(0, max) : '';
// Saved-search alert frequency: while the savedSearchAlerts switch is
// off, every create/patch/resume/auto-save stores Off (the UI already
// promises "email alerts are turned off right now"); turning the switch
// on later must not silently start mailing searches saved while off.
const ALERT_FREQUENCIES = ['Daily', 'Weekly', 'Bi-weekly', 'Monthly', 'Off'];
function alertFrequency(store, requested) {
  if (!featureOn(store, 'savedSearchAlerts')) return 'Off';
  if (ALERT_FREQUENCIES.includes(requested)) return requested;
  const dflt = store.config && store.config.email && store.config.email.defaultFrequency;
  return ALERT_FREQUENCIES.includes(dflt) ? dflt : 'Daily';
}
// Preferred frequency: the visitor's chosen cadence is
// remembered even while alerts are off, but the EFFECTIVE frequency
// above stays Off, so nothing sends until alerts are switched on AND
// the visitor turns their search on (no silent mailing on switch flip).
function preferredFrequency(requested, fallback) {
  if (ALERT_FREQUENCIES.includes(requested)) return requested;
  return ALERT_FREQUENCIES.includes(fallback) ? fallback : 'Daily';
}
// Auto-suggested saved-search name from structured criteria only
// (mirrors client/src/savedSearch.ts suggestedSearchName).
function suggestedSavedSearchName(c) {
  const subs = Array.isArray(c.subdivisions) ? c.subdivisions.filter(Boolean) : [];
  const place = subs.length ? subs[0] + (subs.length > 1 ? ` +${subs.length - 1} more` : '')
    : c.city || (c.zip ? `ZIP ${c.zip}` : 'All 55+ areas');
  const parts = [place];
  if (c.beds) parts.push(`${c.beds}+ bd`);
  const types = { SingleFamily: 'Single family', Condo: 'Condo', Townhouse: 'Townhome' };
  if (c.type) parts.push(types[c.type] || c.type);
  const short = (v) => { const n = Number(v); return n >= 1000000 ? `$${(n / 1000000).toFixed(n % 1000000 ? 2 : 0)}M` : n > 0 ? `$${Math.round(n / 1000)}k` : ''; };
  const min = short(c.minPrice), max = short(c.maxPrice);
  if (min && max) parts.push(`${min}–${max}`); else if (max) parts.push(`up to ${max}`); else if (min) parts.push(`${min}+`);
  return parts.join(' · ').slice(0, 80);
}
function distributionOf(store) {
  const cfg = (store && store.config) || {};
  return normalizeLeadDistribution(cfg.distribution);
}
function normalizeAreaText(v) {
  return String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}
function areaMatches(area, candidate) {
  const a = normalizeAreaText(area);
  const c = normalizeAreaText(candidate);
  if (!a || !c) return false;
  return c === a || ` ${c} `.includes(` ${a} `);
}
function leadAreaCandidates(store, lead, context) {
  const ctx = context || {};
  const out = [ctx.city, ctx.propertyCity, ctx.searchCity, ctx.address, ctx.property];
  const v = (store.visitors && store.visitors[lead.visitorId]) || {};
  for (let i = (v.activity || []).length - 1; i >= 0; i--) {
    const d = (v.activity[i] && v.activity[i].detail) || {};
    out.push(d.city, d.address, d.criteria && d.criteria.city);
  }
  for (const s of store.savedSearches || []) {
    if (s.visitorId === lead.visitorId && s.criteria) out.push(s.criteria.city);
  }
  for (const q of store.inquiries || []) {
    if (q.visitorId === lead.visitorId) out.push(q.city, q.address);
  }
  for (const r of Object.values(v.reactions || {})) {
    if (r && r.listing) out.push(r.listing.city, r.listing.address);
  }
  return out.filter(Boolean).map((x) => String(x).slice(0, 200));
}
function assignmentPlan(store, lead, agent, method, context) {
  const ctx = context || {};
  const cfg = store.config || {};
  const notificationPending = !featureOn(store, 'emailNotifications') || !smtpReady(cfg);
  const reasons = Array.isArray(ctx.reasons) && ctx.reasons.length
    ? ctx.reasons.map((x) => String(x).slice(0, 160))
    : [ctx.source || lead.method || 'New website lead'];
  return {
    leadId: lead.id,
    visitorId: lead.visitorId,
    agent: { name: agent.name, email: agent.email },
    method,
    leadName: lead.name || '',
    leadEmail: lead.email || '',
    leadPhone: lead.phone || '',
    property: String(ctx.property || ctx.address || '').slice(0, 240),
    city: String(ctx.city || ctx.propertyCity || ctx.searchCity || '').slice(0, 120),
    reasons,
    notificationPending
  };
}
function recordAssignment(store, lead, agent, method, context) {
  const previous = lead.assignedAgent || null;
  lead.assignedAgent = { name: agent.name, email: agent.email, at: nowIso(), method };
  const plan = assignmentPlan(store, lead, agent, method, context);
  logActivity(store, lead.visitorId, 'assigned', {
    agentName: agent.name,
    agentEmail: agent.email,
    method,
    city: plan.city,
    property: plan.property,
    previousAgent: previous ? { name: previous.name || '', email: previous.email || '' } : null
  });
  if (plan.notificationPending) {
    logActivity(store, lead.visitorId, 'assignment_notification', {
      status: 'pending',
      agentName: agent.name,
      agentEmail: agent.email,
      note: 'Assignment notification pending — email notifications are turned off or SMTP is not configured.'
    });
  }
  return plan;
}

// Routing v2: price-range and
// source rules, daily caps, idle reassignment, claim/pond. Empty v2
// fields = v1 behavior exactly (area first, then round-robin).
function leadPriceHint(store, lead, context) {
  const ctx = context || {};
  if (Number(ctx.price) > 0) return Number(ctx.price);
  const v = (store.visitors && store.visitors[lead.visitorId]) || {};
  for (let i = (v.activity || []).length - 1; i >= 0; i--) {
    const d = (v.activity[i] && v.activity[i].detail) || {};
    if (Number(d.price) > 0) return Number(d.price);
    const c = d.criteria || {};
    if (Number(c.maxPrice) > 0) return Number(c.maxPrice);
    if (Number(c.minPrice) > 0) return Number(c.minPrice);
  }
  return 0;
}
function agentEligible(store, agent, lead, context) {
  if (agent.dailyCap > 0) {
    const today = nowIso().slice(0, 10);
    const used = Object.values(store.leads || {}).filter((l) => l.assignedAgent && l.assignedAgent.email === agent.email && String(l.assignedAgent.at || '').slice(0, 10) === today).length;
    if (used >= agent.dailyCap) return false;
  }
  const price = leadPriceHint(store, lead, context);
  if (price > 0) {
    if (agent.minPrice > 0 && price < agent.minPrice) return false;
    if (agent.maxPrice > 0 && price > agent.maxPrice) return false;
  }
  const src = String((context && (context.source || context.method)) || lead.method || '').toLowerCase();
  if ((agent.sources || []).length && src && !agent.sources.some((s) => src.includes(String(s).toLowerCase()))) return false;
  return true;
}
function maybeIdleReassign(store) {
  const distribution = distributionOf(store);
  const hours = distribution.idleReassignHours || 0;
  if (!hours || !featureOn(store, 'leadDistribution')) return [];
  const active = distribution.agents.filter((a) => a.active);
  if (active.length < 2) return [];
  const plans = [];
  for (const lead of Object.values(store.leads || {})) {
    if (!lead.assignedAgent || !lead.assignedAgent.at) continue;
    if (Date.now() - Date.parse(lead.assignedAgent.at) < hours * 3600 * 1000) continue;
    const v = (store.visitors && store.visitors[lead.visitorId]) || {};
    const acted = (v.activity || []).some((a) => Date.parse(a.ts) > Date.parse(lead.assignedAgent.at) && ['assigned', 'assignment_notification', 'crm_webhook'].includes(a.type) === false);
    if (acted) continue;
    const others = active.filter((a) => a.email !== lead.assignedAgent.email && agentEligible(store, a, lead, {}));
    if (!others.length) continue;
    const idx = ((distribution.pointer % others.length) + others.length) % others.length;
    const agent = others[idx];
    distribution.pointer = (distribution.pointer + 1) % active.length;
    store.config.distribution = distribution;
    const plan = recordAssignment(store, lead, agent, 'idle-reassign', { source: `Idle ${hours}h reassignment` });
    logActivity(store, lead.visitorId, 'idle_reassign', { agentName: agent.name, hours });
    plans.push(plan);
  }
  return plans;
}
// CRM webhook handoff: POST JSON to
// the owner-configured URL (Zapier-compatible) on new lead / assignment
// / hot lead / inquiry. Fire-and-forget, one retry, result logged on
// the timeline; never blocks a visitor request.
async function fireCrmWebhook(event, vid, extra) {
  try {
    const store = readStore();
    const cfg = store.config || {};
    const hook = cfg.crmWebhook || {};
    if (!featureOn(store, 'crmWebhook') || !hook.url || !/^https?:\/\//i.test(hook.url)) return;
    const lead = leadForVisitor(store, vid);
    const v = (store.visitors && store.visitors[vid]) || {};
    const payload = {
      event, at: nowIso(), schemaVersion: 2, source: brand(cfg).shortName + ' website',
      lead: lead ? { id: lead.id, name: lead.name || '', email: lead.email || '', phone: lead.phone || '', method: lead.method || '', registeredAt: lead.registeredAt || '', ownHomeAddress: lead.ownHomeAddress || '', tags: lead.tags || [], qualification: lead.qualification || null } : null,
      assignedAgent: lead ? (lead.assignedAgent || null) : null,
      firstTouch: v.firstTouch || null,
      timeline: (v.activity || []).slice(-50),
      ...(extra || {})
    };
    let ok = false; let status = 0;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      try {
        const r = await fetch(hook.url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(hook.secret ? { 'X-Second-Shore-Secret': hook.secret } : {}) }, body: JSON.stringify(payload), signal: AbortSignal.timeout(8000) });
        status = r.status; ok = r.ok;
      } catch { status = 0; }
      if (!ok && attempt === 0) await new Promise((res) => setTimeout(res, 1500));
    }
    await mutate((s) => logActivity(s, vid, 'crm_webhook', { event, status: ok ? 'sent' : 'failed', httpStatus: status }));
  } catch (e) { console.error('crm webhook failed:', e.message); }
}

// Auto-assignment runs ONLY at first lead creation (callers pass a
// just-created lead). An already-assigned lead is never reassigned
// automatically; switch off or empty/inactive roster = no assignment.
function assignLeadInStore(store, lead, context) {
  if (!lead || lead.assignedAgent) return null;
  if (!featureOn(store, 'leadDistribution')) return null;
  const distribution = distributionOf(store);
  const active = distribution.agents.filter((a) => a.active && agentEligible(store, a, lead, context));
  if (!active.length) return null; // all capped/ruled out -> lead stays in the pond for claim
  const candidates = leadAreaCandidates(store, lead, context);
  const areaAgent = active.find((agent) => (agent.areas || []).some((area) => candidates.some((candidate) => areaMatches(area, candidate))));
  if (areaAgent) {
    store.config.distribution = distribution;
    return recordAssignment(store, lead, areaAgent, 'area', context);
  }
  const idx = ((distribution.pointer % active.length) + active.length) % active.length;
  const agent = active[idx];
  distribution.pointer = (idx + 1) % active.length;
  store.config.distribution = distribution;
  return recordAssignment(store, lead, agent, 'round-robin', context);
}
function assignLeadManuallyInStore(store, lead, agentEmail, context) {
  const distribution = distributionOf(store);
  const agent = distribution.agents.find((a) => a.active && a.email.toLowerCase() === String(agentEmail || '').trim().toLowerCase());
  if (!lead || !agent) return null;
  store.config.distribution = distribution;
  return recordAssignment(store, lead, agent, 'manual', context || { source: 'Manual reassignment by owner' });
}
async function notifyAssignment(plan) {
  if (!plan) return;
  fireCrmWebhook('lead_assigned', plan.visitorId, { assignment: { agent: plan.agent, method: plan.method, property: plan.property, city: plan.city, reasons: plan.reasons } });
  if (plan.notificationPending) return;
  try {
    const store = readStore();
    const cfg = store.config || {};
    if (!featureOn(store, 'emailNotifications') || !smtpReady(cfg)) {
      await mutate((s) => logActivity(s, plan.visitorId, 'assignment_notification', {
        status: 'pending', agentName: plan.agent.name, agentEmail: plan.agent.email,
        note: 'Assignment notification pending — email notifications are turned off or SMTP is not configured.'
      }));
      return;
    }
    const lines = [
      `A new ${brand(cfg).shortName} website lead has been assigned to you (${plan.method}).`,
      '',
      `Lead: ${plan.leadName || '(no name)'}`,
      plan.leadEmail ? `Email: ${plan.leadEmail}` : '',
      plan.leadPhone ? `Phone: ${plan.leadPhone}` : '',
      plan.property ? `Property: ${plan.property}` : '',
      plan.city ? `City/area: ${plan.city}` : '',
      `Why: ${plan.reasons.join(' · ')}`,
      '',
      `Open the Leads CRM timeline in the agent area: ${SITE_URL}/admin`,
      '',
      '— ' + brand(cfg).brokerageName
    ].filter(Boolean);
    await sendMail(cfg.smtp, {
      to: plan.agent.email,
      subject: `New lead assigned: ${plan.leadName || plan.leadEmail || plan.leadPhone || 'Website lead'}`,
      text: lines.join('\n')
    });
    await mutate((s) => logActivity(s, plan.visitorId, 'assignment_notification', {
      status: 'sent', agentName: plan.agent.name, agentEmail: plan.agent.email
    }));
  } catch (e) {
    console.error('assignment notification failed:', e.message);
    try {
      await mutate((s) => logActivity(s, plan.visitorId, 'assignment_notification', {
        status: 'pending', agentName: plan.agent.name, agentEmail: plan.agent.email,
        note: 'Assignment notification pending — email send failed.'
      }));
    } catch { /* timeline logging must never break the visitor request */ }
  }
}

function computeHot(store, lead) {
  const v = store.visitors[lead.visitorId];
  if (!v) return { hot: false, reasons: [] };
  const reasons = [];
  const acts = v.activity || [];
  const weekAgo = Date.now() - 7 * 864e5;
  const views = acts.filter((a) => a.type === 'view');
  const byKey = {};
  for (const a of views) { const k = a.detail && a.detail.key; if (k) byKey[k] = (byKey[k] || 0) + 1; }
  for (const [k, n] of Object.entries(byKey)) if (n >= 3) { const a = views.find((x) => x.detail.key === k); reasons.push(`Viewed ${a.detail.address || 'a property'} ${n} times`); }
  if (views.filter((a) => new Date(a.ts).getTime() > weekAgo).length >= 10) reasons.push('10+ property views this week');
  const days = new Set(acts.filter((a) => new Date(a.ts).getTime() > weekAgo).map((a) => a.ts.slice(0, 10)));
  if (days.size >= 3) reasons.push('Active 3+ days this week');
  if (v.createdAt && (new Date(v.lastActiveAt) - new Date(v.createdAt)) > 14 * 864e5 && acts.length > 3) {
    const sorted = acts.map((a) => new Date(a.ts).getTime()).sort((x, y) => x - y);
    let gap = false;
    for (let i = 1; i < sorted.length; i++) if (sorted[i] - sorted[i - 1] > 14 * 864e5) gap = true;
    if (gap) reasons.push('Returned after 14+ days away');
  }
  if (Object.values(v.reactions || {}).some((r) => r.fav)) reasons.push('Favorited a home');
  if (store.savedSearches.some((s) => s.visitorId === lead.visitorId)) reasons.push('Saved a search');
  if (acts.some((a) => a.type === 'home_value')) reasons.push('Seller — home value request');
  if (acts.some((a) => a.type === 'mortgage_calc')) reasons.push('Ran a mortgage payment estimate');
  if (acts.some((a) => ['inquiry', 'showing', 'chat', 'contact', 'valuation', 'live_chat', 'assistant_request'].includes(a.type))) reasons.push('Submitted a request');
  return { hot: reasons.length > 0, reasons };
}

function leadProfile(store, lead) {
  const v = store.visitors[lead.visitorId] || { activity: [], reactions: {} };
  const hot = computeHot(store, lead);
  return {
    id: lead.id, name: lead.name, email: lead.email, phone: lead.phone, method: lead.method,
    registeredAt: lead.registeredAt, consentAt: lead.consentAt || null, hot: hot.hot, hotReasons: hot.reasons,
    hotNew: !!lead.hotNew && hot.hot,
    welcomeEmail: lead.welcomeEmail || null,
    lastSellerReportAt: lead.lastSellerReportAt || null,
    tags: lead.tags || [],
    qualification: lead.qualification || null,
    firstTouch: lead.firstTouch || null,
    assignedAgent: lead.assignedAgent || null,
    notes: Array.isArray(lead.notes) ? lead.notes : [],
    ownHomeAddress: lead.ownHomeAddress || '',
    firstTouchAttribution: v.firstTouch || null,
    otherContacts: Array.isArray(lead.otherContacts) ? lead.otherContacts : [],
    portalAccount: ((a) => (a ? { email: a.email, createdAt: a.createdAt, lastSignInAt: a.lastSignInAt || null } : null))((store.userAccounts || []).find((a) => a.leadId === lead.id)),
    activity: v.activity || [],
    reactions: v.reactions || {},
    chats: (store.chats || []).filter((c) => c.visitorId === lead.visitorId).map((c) => ({ id: c.id, status: c.status, createdAt: c.createdAt, name: c.name || '', phone: c.phone || '', messages: c.messages || [] })),
    savedSearches: store.savedSearches.filter((s) => s.visitorId === lead.visitorId).map(publicSavedSearch),
    inquiries: store.inquiries.filter((i) => i.visitorId === lead.visitorId)
  };
}
function publicSavedSearch(s) {
  return { id: s.id, name: s.name || '', criteria: s.criteria, frequency: s.frequency, preferredFrequency: s.preferredFrequency || null, unsubscribed: !!s.unsubscribedAt, unsubscribedAt: s.unsubscribedAt || null, createdAt: s.createdAt, lastSentAt: s.lastSentAt || null, snapshotCount: s.snapshot ? Object.keys(s.snapshot).length : 0, lastCheckedAt: s.lastCheckedAt || null, lastCount: typeof s.lastCount === 'number' ? s.lastCount : null, previousCount: typeof s.previousCount === 'number' ? s.previousCount : null };
}
// ---------- live chat ----------
function publicChatMessage(m, i) { return { i, from: m.from, text: m.text, at: m.at }; }
function chatSummary(c) {
  const last = c.messages[c.messages.length - 1];
  return {
    id: c.id, visitorId: c.visitorId, leadId: c.leadId || null, name: c.name || '', phone: c.phone || '',
    status: c.status, createdAt: c.createdAt, updatedAt: c.updatedAt || c.createdAt,
    lastMessage: last ? { from: last.from, text: last.text, at: last.at } : null,
    agentUnread: c.agentUnread || 0, visitorUnread: c.visitorUnread || 0,
    messageCount: c.messages.length,
    ageMinutes: Math.max(0, Math.floor((Date.now() - new Date(c.createdAt).getTime()) / 60000))
  };
}
// Lazy "still waiting" fallback: appended once when a thread has waited ~4 minutes with no agent reply.
function maybeChatFallback(c) {
  if (c.status !== 'waiting' || c.fallbackSent) return false;
  if (c.messages.some((m) => m.from === 'agent')) return false;
  if (Date.now() - new Date(c.createdAt).getTime() < 4 * 60000) return false;
  c.messages.push({ from: 'system', text: 'An agent has your number and will call you back.', at: nowIso() });
  c.fallbackSent = true;
  c.visitorUnread = (c.visitorUnread || 0) + 1;
  c.updatedAt = nowIso();
  return true;
}
async function applyChatFallbacks() {
  const store = readStore();
  const need = (store.chats || []).some((c) => c.status === 'waiting' && !c.fallbackSent && !c.messages.some((m) => m.from === 'agent') && Date.now() - new Date(c.createdAt).getTime() >= 4 * 60000);
  if (need) await mutate((s) => { for (const c of s.chats || []) maybeChatFallback(c); });
}
function findOpenChat(store, vid) {
  return (store.chats || []).find((c) => c.visitorId === vid && c.status !== 'closed') || null;
}

// ---------- Marina pill-tree search helpers ----------
// Sanitize pill-tree / typed criteria to fields the feed actually uses.
// Type is restricted to the feed's own PropertyType values; features to
// KNOWN_FEATURES; maxDom (New pill) to 1–90 days. Nothing is invented.
function sanitizeJoyCriteria(raw) {
  const c = {};
  const r = raw || {};
  if (typeof r.city === 'string' && r.city.trim()) c.city = r.city.trim().slice(0, 60);
  if (typeof r.zip === 'string' && /^\d{5}$/.test(r.zip)) c.zip = r.zip;
  if (typeof r.subdivision === 'string' && r.subdivision.trim()) c.subdivision = r.subdivision.trim().slice(0, 80);
  if (['Condo', 'SingleFamily', 'Townhouse'].includes(r.type)) c.type = r.type;
  for (const k of ['minPrice', 'maxPrice']) if (Number(r[k]) > 0) c[k] = Math.round(Number(r[k]));
  for (const k of ['beds', 'baths']) if (Number(r[k]) > 0 && Number(r[k]) <= 12) c[k] = Number(r[k]);
  if (Number(r.maxDom) > 0 && Number(r.maxDom) <= 90) c.maxDom = Math.round(Number(r.maxDom));
  const feats = (Array.isArray(r.features) ? r.features : String(r.features || '').split(',')).map((f) => String(f).trim().toLowerCase()).filter((f) => spark.KNOWN_FEATURES.includes(f));
  if (feats.length) c.features = feats;
  return c;
}
// Execute one Marina search, page-sized, for-sale PBC only (shared search
// path: /api/search semantics, low→high default, 24/page). Sample mode
// serves the fixture snapshot; live mode hits Spark once. Rows are the
// public fields only (key, mls, address, city, price, beds, baths).
async function executeJoySearch(criteria) {
  const q = Object.assign({}, criteria, { sort: spark.DEFAULT_SORT, top: spark.FEED_PAGE_SIZE, skip: 0 });
  const storeCfg = readStore();
  const result = storeCfg.config.site.sampleMode
    ? sample.querySnapshot(storeCfg.sampleSnapshot.listings, q)
    : await spark.searchListingsPaged(q);
  const rows = (result.rows || []).map((r) => ({ key: r.key, mls: r.mls, address: r.address, city: r.city, zip: r.zip || '', price: r.price, beds: r.beds ?? null, baths: r.baths ?? null, sqft: r.sqft ?? null, type: r.type || '' }));
  return { rows, total: result.total };
}

// ---------- AI assistant (rules-based link serving, done-for-you) ----------
/* Builds the assistant's answer for one parsed message. Pure except for the
   MLS# verification (mlsListing resolved by the caller). Side effects
   (logging, saved-search creation, request filing) happen in the endpoints. */
function buildAssistantAnswer(store, parsed, context, mlsListing) {
  const c = parsed.criteria || {};
  const base = { intent: parsed.intent, criteria: c, reply: '', link: null, dfy: null, humanOptions: false };
  if (parsed.intent === 'search') {
    // Marina search workflow: NO AI decipher —
    // pill clicks only, in a tree. The answer carries the tree (one branch
    // at a time) and the Precision Search URL; the final tap navigates to
    // that page with the homes showing. Nothing is executed from typed
    // text alone — execution + activity logging happen at the final tap
    // (POST /api/assistant/joy-search).
    const label = assistant.criteriaLabel(c);
    const seeAllUrl = assistant.precisionSearchUrl(c);
    base.tree = true;
    base.treeBranches = assistant.JOY_TREE_BRANCHES;
    base.pills = assistant.JOY_PILLS.map((d) => Object.assign({}, d, { selected: d.kind === 'type' ? c.type === d.value : d.kind === 'feature' ? (c.features || []).includes(d.value) : String(c.maxDom) === d.value }));
    base.seeAllUrl = seeAllUrl;
    base.needsClarification = !assistant.hasCriteria(c);
    base.reply = assistant.hasCriteria(c)
      ? `Got it — ${label}. Narrow it with the choices below, then tap See homes.`
      : "Every home here is in a 55+ community. Tap a type, city, price, bedrooms and features, then See homes.";
    base.link = { label: assistant.hasCriteria(c) ? 'See ' + label : 'Precision Search', url: seeAllUrl };
    base.dfy = { kind: 'search', label: 'Search: ' + (label || 'Precision Search'), url: seeAllUrl, criteria: c };
    return base;
  }
  if (parsed.intent === 'alerts') {
    const label = assistant.criteriaLabel(c);
    const url = assistant.searchUrl(c);
    base.reply = `I can set up new-listing alerts for ${label}. If you're signed in, tap below and we'll take care of the rest.`;
    base.link = { label: 'See ' + label + ' now', url };
    base.dfy = { kind: 'alerts', label: 'Alerts: ' + label, url, criteria: c };
    return base;
  }
  if (parsed.intent === 'valuation') {
    base.reply = "Tell us the address and an agent will prepare a value range for your home. There's no charge and nothing to sign.";
    base.link = { label: "What's my home worth?", url: '/page/selling' };
    base.dfy = { kind: 'valuation', label: 'Home valuation request', url: '/page/selling', criteria: c };
    return base;
  }
  if (parsed.intent === 'showing') {
    if (context && context.lastKey) {
      const addr = context.lastAddress || 'that home';
      base.reply = `Happy to set up a showing for ${addr}. Pick a time on the listing page, or have an agent schedule it for you.`;
      base.link = { label: 'Schedule a showing — ' + addr, url: '/listing/' + encodeURIComponent(context.lastKey) };
      base.dfy = { kind: 'showing', label: 'Showing request: ' + addr, url: base.link.url, criteria: c, listingKey: context.lastKey, address: addr };
    } else {
      base.reply = 'Which home would you like to see? Open any listing and tap “Schedule a showing”, or tell me the city and I’ll pull up homes.';
      base.humanOptions = true;
    }
    return base;
  }
  if (parsed.intent === 'mls') {
    if (mlsListing) {
      const addr = `${mlsListing.address}, ${mlsListing.city}`;
      base.reply = `Found it — ${addr} at $${Number(mlsListing.price).toLocaleString('en-US')} (${mlsListing.beds ?? '—'} bd · ${mlsListing.baths ?? '—'} ba).`;
      base.link = { label: 'View ' + addr, url: '/listing/' + encodeURIComponent(mlsListing.key) };
      base.dfy = { kind: 'showing', label: 'Info on MLS# ' + parsed.mls + ' — ' + addr, url: base.link.url, criteria: c, listingKey: mlsListing.key, address: addr };
    } else {
      base.reply = `I couldn't verify MLS# ${parsed.mls} in the live listings. Double-check the number, or have an agent look it up for you.`;
      base.dfy = { kind: 'search', label: 'Look up MLS# ' + parsed.mls, url: '', criteria: c };
      base.humanOptions = true;
    }
    return base;
  }
  if (parsed.intent === 'community') {
    const name = (parsed.city || '').toLowerCase();
    const comm = (store.communities || []).find((x) => x.published !== false && (x.name.toLowerCase() === name || x.slug === name.replace(/\s+/g, '-')));
    if (comm) {
      const intro = String(comm.intro || '').split(/\n\n+/)[0].slice(0, 320);
      const faqs = (comm.faq || []).slice(0, 2).map((f) => `${f.q} ${f.a}`).join(' ');
      base.reply = (`${comm.name}: ${intro} ${faqs}`).trim().slice(0, 700);
      base.link = { label: 'Explore ' + comm.name, url: '/community/' + comm.slug };
      base.dfy = { kind: 'community', label: 'Community info: ' + comm.name, url: base.link.url, criteria: c };
    } else {
      base.reply = `We cover 55+ communities in ${(store.communities || []).filter((x) => x.published !== false).map((x) => x.name).join(', ')}. Name a city and I'll bring up its guide.`;
      base.humanOptions = true;
    }
    return base;
  }
  if (parsed.intent === 'contact') {
    base.reply = `You can reach ${brand(store.config).shortName} anytime at ${brand(store.config).phone} (call or text), or send a message on the Contact page — a real person will get back to you.`;
    base.link = { label: 'Contact ' + brand(store.config).shortName, url: '/page/contact' };
    base.humanOptions = true;
    return base;
  }
  base.reply = `A person is the better one to answer that. You can chat with an agent, call or text ${brand(store.config).phone}, or use the Contact page.`;
  base.humanOptions = true;
  return base;
}

// ---------- CRM export (staging format for the Leads4Life CRM) ----------
// People are matched on phone OR email OR an explicit sign-in merge
//. Matching on phone first and email second split
// one person in two whenever only one of their visits left a phone.
function leadGroups(store) {
  const leads = Object.values(store.leads || {});
  const parent = new Map(leads.map((l) => [l.id, l.id]));
  const find = (id) => { let x = id; while (parent.get(x) !== x) x = parent.get(x); return x; };
  const join = (x, y) => { if (parent.has(x) && parent.has(y)) parent.set(find(x), find(y)); };
  const seen = new Map();
  for (const l of leads) {
    const keys = [];
    const digits = String(l.phone || '').replace(/\D/g, '');
    if (digits.length >= 10) keys.push('p:' + digits.slice(-10));
    const email = String(l.email || '').trim().toLowerCase();
    if (email) keys.push('e:' + email);
    for (const k of keys) { if (seen.has(k)) join(l.id, seen.get(k)); else seen.set(k, l.id); }
    if (l.mergedIntoLeadId) join(l.id, l.mergedIntoLeadId);
  }
  const groups = new Map();
  for (const l of leads) { const r = find(l.id); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(l); }
  return [...groups.values()];
}
const SEARCH_TYPES = ['search', 'joy_search', 'sold_search'];
// opts: onlyNew = never exported; onlyChanged = never exported, or active
// since the last export; idSet = just these leads.
function buildCrmExport(store, onlyNew, idSet, onlyChanged) {
  const records = [];
  const stampedIds = [];
  for (const group of leadGroups(store)) {
    // An account holder's own record leads the group; otherwise oldest.
    const accounts = (store.userAccounts || []).filter((a) => group.some((l) => l.id === a.leadId));
    const account = accounts[0] || null;
    group.sort((a, b) => (Number(accounts.some((x) => x.leadId === b.id)) - Number(accounts.some((x) => x.leadId === a.id))) || String(a.registeredAt || '').localeCompare(String(b.registeredAt || '')));
    const primary = group[0];
    const leadIds = group.map((l) => l.id);
    if (idSet && !leadIds.some((id) => idSet.has(id))) continue;
    const alreadyExported = leadIds.every((id) => store.exports && store.exports[id]);
    if (onlyNew && alreadyExported) continue;
    // Every visitor this person has been, including the browsers folded
    // into the account at sign-in. A folded browser's activity was copied
    // across, so it's read once from the account side, never twice.
    const allVisitorIds = Array.from(new Set([...group.map((l) => l.visitorId), ...accounts.flatMap((a) => [a.visitorId, ...(a.stitchedVisitorIds || [])])]));
    const visitorIds = allVisitorIds.filter((v) => { const into = (store.visitors[v] || {}).mergedInto; return !into || !allVisitorIds.includes(into); });
    const mine = (x) => allVisitorIds.includes(x.visitorId) || (x.leadId && leadIds.includes(x.leadId));
    const visitors = visitorIds.map((v) => store.visitors[v]).filter(Boolean);
    const activity = visitors.flatMap((v) => v.activity || []).sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    const chats = (store.chats || []).filter(mine);
    const lastExportedAt = leadIds.map((id) => (store.exports || {})[id]).filter(Boolean).sort().pop() || null;
    const lastEventAt = [activity.length ? activity[activity.length - 1].ts : '', ...chats.map((c) => c.updatedAt || c.createdAt || ''), ...group.map((l) => l.updatedAt || ''), ...group.flatMap((l) => (l.notes || []).map((n) => n.at || ''))].sort().pop() || null;
    const changedSinceLastExport = !!(lastExportedAt && lastEventAt && lastEventAt > lastExportedAt);
    if (onlyChanged && alreadyExported && !changedSinceLastExport) continue;

    const first = (k) => { for (const l of group) if (l[k]) return l[k]; return ''; };
    const latest = (k, at) => group.filter((l) => l[k]).sort((a, b) => String((b[k] || {})[at] || '').localeCompare(String((a[k] || {})[at] || '')))[0];
    const name = first('name'), email = first('email'), phone = first('phone');
    const others = group.flatMap((l) => [...(l.id === primary.id ? [] : [{ name: l.name || '', email: l.email || '', phone: l.phone || '', via: l.method || '', at: l.registeredAt || null }]), ...(l.otherContacts || [])]);
    const uniq = (list, norm) => { const seen = new Set(); return list.filter((x) => { const k = norm(String(x || '')); if (!k || seen.has(k)) return false; seen.add(k); return true; }); };
    const notes = activity.map((a) => `[${a.ts}] ${a.type} — ${JSON.stringify(a.detail || {})}`).join('\n');
    const leadNotes = group.flatMap((l) => (Array.isArray(l.notes) ? l.notes : [])).sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
    const inqs = (store.inquiries || []).filter(mine).sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')));
    const views = activity.filter((a) => a.type === 'view');
    const propertyOfInterest = (inqs.filter((i) => i.address && i.type !== 'home_value').pop() || {}).address || (views.length && views[views.length - 1].detail && views[views.length - 1].detail.address) || '';
    const hots = group.map((l) => computeHot(store, l));
    const firstTouch = visitors.map((v) => v.firstTouch).filter(Boolean).sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')))[0] || null;
    const reactions = visitors.flatMap((v) => Object.entries(v.reactions || {}));
    const reactionsOf = (flag) => reactions.filter(([, r]) => r && r[flag]).map(([listingKey, r]) => ({ listingKey, at: r.ts || null, listing: r.listing || null }));
    const favorites = reactions.filter(([, r]) => r && r.fav).map(([listingKey, r]) => ({ listingKey, ...r }));
    const saved = (store.savedSearches || []).filter(mine);
    const byType = {};
    for (const a of activity) byType[a.type] = (byType[a.type] || 0) + 1;
    const lastActivityAt = activity.length ? activity[activity.length - 1].ts : null;
    records.push({
      schemaVersion: 2,
      siteLeadId: primary.id,
      mergedSiteLeadIds: leadIds,
      name, email, phone,
      method: primary.method || '',
      source: brand(store.config).shortName + ' website',
      registeredAt: group.map((l) => l.registeredAt).filter(Boolean).sort()[0] || '',
      propertyOfInterest,
      hot: hots.some((h) => h.hot),
      hotReasons: Array.from(new Set(hots.flatMap((h) => h.reasons))),
      tags: Array.from(new Set(group.flatMap((l) => l.tags || []))),
      assignedAgent: first('assignedAgent') || null,
      ownHomeAddress: first('ownHomeAddress'),
      consentAt: group.map((l) => l.consentAt).filter(Boolean).sort()[0] || null,
      consentVia: (group.find((l) => l.consentAt && l.consentVia) || {}).consentVia || (group.some((l) => l.consentAt) ? (group.find((l) => l.consentAt).method || '') : ''),
      firstTouchAttribution: firstTouch,
      account: account ? { hasAccount: true, email: account.email, createdAt: account.createdAt, lastSignInAt: account.lastSignInAt || null, stitchedVisitorIds: account.stitchedVisitorIds || [], emailVerified: false } : { hasAccount: false },
      alertPrefs: portalAuth.alertPrefsOf(primary),
      activitySummary: { totalEvents: activity.length, byType, firstActivityAt: activity.length ? activity[0].ts : null, lastActivityAt, listingViews: views.length, searches: SEARCH_TYPES.reduce((n, t) => n + (byType[t] || 0), 0), gateHits: byType.gate_hit || 0, signIns: byType.account_signin || 0, trimmedEvents: visitors.reduce((n, v) => n + (v.activityTrimmed || 0), 0) },
      searches: activity.filter((a) => SEARCH_TYPES.includes(a.type)).map((a) => ({ at: a.ts, kind: a.type, criteria: a.detail || {} })),
      liked: reactionsOf('like'),
      disliked: reactionsOf('dislike'),
      hidden: reactionsOf('hidden'),
      qualification: (latest('qualification', 'at') || {}).qualification || null,
      contact: {
        name, email, phone,
        allNames: uniq([name, ...others.map((o) => o.name)], (x) => x.trim().toLowerCase()),
        allEmails: uniq([email, ...others.map((o) => o.email), ...accounts.map((a) => a.email)], (x) => x.trim().toLowerCase()),
        allPhones: uniq([phone, ...others.map((o) => o.phone)], (x) => x.replace(/\D/g, '').slice(-10)),
      },
      otherContacts: others,
      favorites,
      viewedListings: views.map((a) => ({ viewedAt: a.ts, ...(a.detail || {}) })),
      guidesViewed: activity.filter((a) => a.type === 'guide_view').map((a) => ({ at: a.ts, city: (a.detail || {}).city || '', subdivision: (a.detail || {}).subdivision || '', path: (a.detail || {}).path || '' })),
      inquiries: inqs,
      homeValueRequests: inqs.filter((i) => i.type === 'home_value'),
      showingRequests: inqs.filter((i) => i.type === 'showing'),
      sharedLists: (store.shares || []).filter(mine).map((sh) => ({ id: sh.id, url: SITE_URL + '/share/' + sh.id, createdAt: sh.createdAt, listings: sh.listings || [] })),
      websiteActivity: activity,
      portal: { registered: true, hasAccount: !!account, portalUrl: SITE_URL + '/portal', visitorIds: allVisitorIds, favoritesCount: favorites.length, savedSearchCount: saved.length, inquiryCount: inqs.length, activityCount: activity.length, lastActivityAt },
      savedSearches: saved.map((x) => ({ id: x.id, name: x.name || '', criteria: x.criteria, frequency: x.frequency, preferredFrequency: x.preferredFrequency || null, unsubscribed: !!x.unsubscribedAt, createdAt: x.createdAt, lastCheckedAt: x.lastCheckedAt || null, lastCount: typeof x.lastCount === 'number' ? x.lastCount : null, lastSentAt: x.lastSentAt || null })),
      chatTranscripts: chats.map((ch) => ({ id: ch.id, status: ch.status, createdAt: ch.createdAt, updatedAt: ch.updatedAt || ch.createdAt, name: ch.name || '', phone: ch.phone || '', messages: (ch.messages || []).map((m) => ({ from: m.from, text: m.text, at: m.at })) })),
      notes,
      leadNotes,
      timeline: activity,
      exportedAt: alreadyExported ? (store.exports[primary.id] || null) : null,
      lastExportedAt,
      changedSinceLastExport
    });
    stampedIds.push(...leadIds);
  }
  return { records, stampedIds };
}
// Visitors who did something worth following up but never said who they
// are. Off unless asked for: there's nobody to contact yet, and most of
// these are one visit.
function buildAnonymousExport(store) {
  const known = new Set([...Object.values(store.leads || {}).map((l) => l.visitorId), ...(store.userAccounts || []).flatMap((a) => [a.visitorId, ...(a.stitchedVisitorIds || [])])]);
  const out = [];
  for (const v of Object.values(store.visitors || {})) {
    if (!v || known.has(v.id) || v.mergedInto) continue;
    const reactions = Object.entries(v.reactions || {}).filter(([, r]) => r && (r.fav || r.like));
    const saved = (store.savedSearches || []).filter((x) => x.visitorId === v.id);
    const inqs = (store.inquiries || []).filter((x) => x.visitorId === v.id);
    const chats = (store.chats || []).filter((x) => x.visitorId === v.id);
    if (!reactions.length && !saved.length && !inqs.length && !chats.length) continue;
    out.push({ recordType: 'anonymous', visitorId: v.id, createdAt: v.createdAt || null, lastActiveAt: v.lastActiveAt || null, firstTouchAttribution: v.firstTouch || null,
      favorites: reactions.filter(([, r]) => r.fav).map(([listingKey, r]) => ({ listingKey, ...r })), liked: reactions.filter(([, r]) => r.like).map(([listingKey, r]) => ({ listingKey, at: r.ts || null, listing: r.listing || null })),
      savedSearches: saved.map((x) => ({ id: x.id, name: x.name || '', criteria: x.criteria, createdAt: x.createdAt })), inquiries: inqs,
      chatTranscripts: chats.map((ch) => ({ id: ch.id, status: ch.status, createdAt: ch.createdAt, messages: (ch.messages || []).map((m) => ({ from: m.from, text: m.text, at: m.at })) })), timeline: v.activity || [] });
  }
  return out;
}
function crmExportCsv(records) {
  // A visitor controls these values, and a spreadsheet runs a cell that
  // starts with = + - or @. A leading apostrophe keeps it text; ordinary
  // phone numbers such as +1 561... are left alone.
  const safe = (v) => { const t = String(v == null ? '' : v); return /^[=@\t\r]/.test(t) || (/^[+-]/.test(t) && !/^[+-][\d\s().-]+$/.test(t)) ? "'" + t : t; };
  const escCsv = (v) => '"' + safe(v).replace(/"/g, '""') + '"';
  const listing = (f) => `${(f.listing || {}).address || f.listingKey}${(f.listing || {}).price ? ' $' + f.listing.price : ''}`;
  const head = ['siteLeadId', 'name', 'email', 'phone', 'method', 'registeredAt', 'propertyOfInterest', 'assignedAgentName', 'assignedAgentEmail', 'assignmentMethod', 'hot', 'hotReasons', 'ownHomeAddress', 'utmSource', 'utmMedium', 'utmCampaign', 'referrer', 'savedSearches', 'chatTranscripts', 'notes', 'leadNotes', 'consentAt', 'intent', 'timeline', 'favorites', 'inquiries', 'otherEmails', 'otherPhones', 'hasPortalAccount', 'lastActivityAt'];
  const lines = [head.join(',')];
  for (const r of records) {
    const saved = r.savedSearches.map((s) => JSON.stringify(s.criteria) + ' (' + s.frequency + ')').join(' | ');
    const chats = r.chatTranscripts.map((ch) => ch.messages.map((m) => `${m.from}: ${m.text}`).join(' / ')).join(' || ');
    lines.push([r.siteLeadId, r.name, r.email, r.phone, r.method, r.registeredAt, r.propertyOfInterest, r.assignedAgent ? r.assignedAgent.name : '', r.assignedAgent ? r.assignedAgent.email : '', r.assignedAgent ? r.assignedAgent.method : '', r.hot ? 'HOT' : '', r.hotReasons.join(' | '), r.ownHomeAddress || '', (r.firstTouchAttribution || {}).utm_source || '', (r.firstTouchAttribution || {}).utm_medium || '', (r.firstTouchAttribution || {}).utm_campaign || '', (r.firstTouchAttribution || {}).referrer || '', saved, chats, r.notes, (r.leadNotes || []).map((n) => `[${n.at}] ${n.actor} (${n.role}): ${n.text}`).join('\n'),
      r.consentAt || '', (r.qualification || {}).intent || '', (r.qualification || {}).timeline || '', r.favorites.map(listing).join(' | '), r.inquiries.map((i) => [i.type, i.address, i.date, i.timeOfDay, i.message].filter(Boolean).join(' · ')).join(' | '), r.contact.allEmails.slice(1).join(' | '), r.contact.allPhones.slice(1).join(' | '), r.account.hasAccount ? 'yes' : 'no', r.activitySummary.lastActivityAt || ''].map(escCsv).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

function maybeAutoSaveSearch(store, vid) {
  const v = store.visitors[vid];
  if (!v) return;
  const searches = (v.activity || []).filter((a) => a.type === 'search');
  if (!searches.length) return;
  const last = searches[searches.length - 1].detail || {};
  if (!last.city && !last.zip) return;
  const criteria = { city: last.city || '', zip: last.zip || '', minPrice: last.minPrice || '', maxPrice: last.maxPrice || '', beds: last.beds || '', sort: last.sort || spark.DEFAULT_SORT };
  const dup = store.savedSearches.some((s) => s.visitorId === vid && JSON.stringify(s.criteria) === JSON.stringify(criteria));
  if (dup) return;
  store.savedSearches.push({ id: uid(), visitorId: vid, leadId: (leadForVisitor(store, vid) || {}).id || null, criteria, frequency: alertFrequency(store), unsubToken: crypto.randomBytes(16).toString('hex'), unsubscribedAt: null, lastSentAt: null, snapshot: {}, createdAt: nowIso() });
  logActivity(store, vid, 'saved_search', { auto: true, criteria });
}

// ---------- lead notifications: hot-lead alerts + speed-to-lead ----------
// Both are fire-and-forget from the endpoints (never block a visitor's
// request on SMTP) and fully logged on the lead timeline. Email goes through
// the Configuration SMTP settings only; when no channel is configured the
// alert simply stays pending instead of being faked.

function smtpReady(cfg) {
  return !!(cfg && cfg.smtp && cfg.smtp.host && cfg.smtp.fromEmail);
}

async function processHotAlert(vid) {
  try {
    const plan = await mutate((store) => {
      const lead = leadForVisitor(store, vid);
      if (!lead) return null;
      const hot = computeHot(store, lead);
      if (!hot.hot) { lead.hotNew = false; return null; }
      const alerted = new Set(lead.hotAlertReasons || []);
      const fresh = hot.reasons.filter((r) => !alerted.has(r));
      if (!fresh.length) return null;
      lead.hotNew = true;
      lead.hotPendingReasons = Array.from(new Set([...(lead.hotPendingReasons || []), ...fresh]));
      const last = lead.hotAlertAt ? Date.parse(lead.hotAlertAt) : 0;
      if (notify.nowMs() - last < 24 * 3600 * 1000) {
        logActivity(store, vid, 'hot_lead', { state: 'new', alert: 'throttled (24h)', reasons: fresh });
        return null;
      }
      return { leadId: lead.id, name: lead.name || '', email: lead.email || '', phone: lead.phone || '', reasons: lead.hotPendingReasons.slice() };
    });
    if (!plan) return;
    fireCrmWebhook('hot_lead', vid, { hotReasons: plan.reasons });
    const store = readStore();
    const cfg = store.config || {};
    const targets = [];
    if (cfg.email && cfg.email.ownerAlertEmail) targets.push({ to: cfg.email.ownerAlertEmail, channel: 'email' });
    if (cfg.email && cfg.email.smsGatewayEmail) targets.push({ to: cfg.email.smsGatewayEmail, channel: 'sms-gateway email' });
    const sentChannels = [];
    const emailOn = featureOn(store, 'emailNotifications');
    if (targets.length && emailOn && smtpReady(cfg)) {
      const subject = `🔥 Hot lead: ${plan.name || plan.email || plan.phone || 'Website lead'}`;
      const lines = [
        `${plan.name || 'A website visitor'} just became a HOT lead on the website.`,
        '',
        `Why hot: ${plan.reasons.join(' · ')}`,
        plan.email ? `Email: ${plan.email}` : '',
        plan.phone ? `Phone: ${plan.phone}` : '',
        '',
        'Open the Leads CRM in the agent area for the full timeline.'
      ].filter(Boolean);
      for (const t of targets) {
        try { await sendMail(cfg.smtp, { to: t.to, subject, text: lines.join('\n') }); sentChannels.push(t.channel); }
        catch (e) { console.error('hot alert send failed (' + t.channel + '):', e.message); }
      }
    }
    // SMS channel (Twilio): same alert as a text to the owner's alert phone.
    // Enabled-but-unconfigured stays honestly "pending" on the timeline.
    let smsPending = false;
    const twState = twilio.twilioState(cfg);
    if (featureOn(store, 'smsAlerts') && twState.enabled) {
      if (twState.configured && cfg.twilio.alertPhone) {
        try {
          await twilio.sendSms(cfg, cfg.twilio.alertPhone, `🔥 Hot lead: ${plan.name || plan.email || plan.phone || 'Website lead'} — ${plan.reasons.join(' · ')}`);
          sentChannels.push('sms (Twilio)');
        } catch (e) { console.error('hot alert SMS failed:', e.message); smsPending = true; }
      } else smsPending = true;
    }
    await mutate((store) => {
      const lead = store.leads[plan.leadId];
      if (!lead) return;
      if (sentChannels.length) {
        lead.hotAlertReasons = Array.from(new Set([...(lead.hotAlertReasons || []), ...plan.reasons]));
        lead.hotPendingReasons = (lead.hotPendingReasons || []).filter((r) => !plan.reasons.includes(r));
        lead.hotAlertAt = nowIso();
      }
      lead.hotNew = true;
      logActivity(store, lead.visitorId, 'hot_lead', { state: 'new', alert: sentChannels.length ? 'sent' : (smsPending ? 'pending (Twilio enabled but not fully configured)' : (targets.length && !emailOn ? 'pending (email notifications turned off)' : (targets.length && !smtpReady(cfg) ? 'pending (SMTP not configured)' : (targets.length ? 'send failed' : 'no alert channel configured')))), channels: sentChannels, reasons: plan.reasons });
    });
  } catch (e) { console.error('processHotAlert:', e.message); }
}

// One friendly first-touch email per lead, only inside 09:00–21:30
// America/New_York, only before any human/agent has messaged the lead.
// SMTP unconfigured → a "First-touch pending" task on the timeline instead.
async function maybeFirstTouch(vid) {
  try {
    const plan = await mutate((store) => {
      const lead = leadForVisitor(store, vid);
      if (!lead) return null;
      // Welcome email (maybeWelcomeEmail) is the registration confirmation.
      // If it already went out (or is sending), do not send a second
      // welcome-style email to the lead here.
      if (lead.welcomeEmail && (lead.welcomeEmail.status === 'sent' || lead.welcomeEmail.status === 'sending')) {
        lead.firstTouch = { status: 'covered-by-welcome', at: nowIso() };
        return null;
      }
      // Pending is retryable, not a permanent latch: a first touch that
      // could not send (SMTP missing, outside the window) may succeed later.
      if (lead.firstTouch && ['sent', 'sending', 'skipped-human', 'covered-by-welcome'].includes(lead.firstTouch.status)) return null;
      const humanTouched = (store.chats || []).some((c) => c.visitorId === vid && (c.messages || []).some((m) => m.from === 'agent'));
      if (humanTouched) { lead.firstTouch = { status: 'skipped-human', at: nowIso() }; return null; }
      if (!notify.inSpeedWindow(notify.nowMs())) return null;
      if (!featureOn(store, 'emailNotifications')) {
        lead.firstTouch = { status: 'pending', at: nowIso() };
        logActivity(store, vid, 'first_touch', { status: 'pending', note: 'Email notifications are turned off — first-touch email not sent.' });
        return null;
      }
      if (!lead.email || !smtpReady(store.config)) {
        lead.firstTouch = { status: 'pending', at: nowIso() };
        logActivity(store, vid, 'first_touch', { status: 'pending', note: !lead.email ? 'No email address on file — follow up by phone/text.' : 'SMTP not configured — send the first-touch email manually.' });
        return null;
      }
      lead.firstTouch = { status: 'sending', at: nowIso() };
      const v = store.visitors[vid] || { activity: [] };
      let city = '';
      for (let i = v.activity.length - 1; i >= 0; i--) {
        const a = v.activity[i];
        if (a.detail && a.detail.city) { city = a.detail.city; break; }
      }
      return { leadId: lead.id, name: lead.name || '', email: lead.email, city };
    });
    if (!plan) return;
    const store = readStore();
    const first = (plan.name || '').split(' ')[0];
    const area = plan.city || areaName();
    const text = [
      `Hi ${first || 'there'} — thank you for looking at 55+ homes in ${area} with ${brand(store.config).shortName}.`,
      '',
      `An agent will write to you next. If it helps, reply with the communities you have in mind, whether the home is for full-time or seasonal living, and your price range.`,
      '',
      `You can also call or text ${brand(store.config).phone}.`,
      '',
      '— ' + brand(store.config).brokerageName
    ].join('\n');
    let ok = false;
    try { await sendMail(store.config.smtp, { to: plan.email, subject: `Your 55+ home search in ${area}`, text }); ok = true; }
    catch (e) { console.error('first-touch send failed:', e.message); }
    // Speed-to-lead SMS alert to the owner (Twilio), logged by channel.
    let smsState = 'off';
    if (ok) {
      const twState = twilio.twilioState(store.config);
      if (featureOn(store, 'smsAlerts') && twState.enabled) {
        if (twState.configured && store.config.twilio.alertPhone) {
          try { await twilio.sendSms(store.config, store.config.twilio.alertPhone, `New lead on the website: ${plan.name || plan.email} (${area}) — speed-to-lead email sent.`); smsState = 'sent'; }
          catch (e) { console.error('speed-to-lead SMS failed:', e.message); smsState = 'pending'; }
        } else smsState = 'pending';
      }
    }
    await mutate((store) => {
      const lead = store.leads[plan.leadId];
      if (!lead) return;
      lead.firstTouch = { status: ok ? 'sent' : 'pending', at: nowIso(), channel: ok ? 'email' : '' };
      logActivity(store, lead.visitorId, 'first_touch', { status: lead.firstTouch.status, city: plan.city || '', sms: smsState, note: ok ? 'Speed-to-lead email sent.' : 'Email send failed — follow up manually.' });
    });
  } catch (e) { console.error('maybeFirstTouch:', e.message); }
}

// ---------- welcome / confirmation email after registration ----------
// Original idea, completed: the moment a visitor registers (by any route —
// manual form, chat, assistant, seller funnel, open house — all of which call
// touchLead), they get ONE welcome/confirmation email via SMTP. This is
// separate from the window-gated first-touch email below: if the welcome
// email has already gone out, maybeFirstTouch skips its own lead email so
// the lead never gets two welcome-style messages. If SMTP is not
// configured, the welcome is logged as pending with the exact missing
// dependency and RETRIED on the next touch — it is never silently dropped
// and never faked. No email is ever sent without SMTP configured.
async function maybeWelcomeEmail(vid) {
  try {
    const plan = await mutate((store) => {
      const lead = leadForVisitor(store, vid);
      if (!lead || !lead.email) return null;
      const w = lead.welcomeEmail || null;
      if (w && (w.status === 'sent' || w.status === 'sending')) return null;
      const v = store.visitors[vid] || { activity: [] };
      let city = '';
      for (let i = (v.activity || []).length - 1; i >= 0; i--) {
        const a = v.activity[i];
        if (a.detail && a.detail.city) { city = a.detail.city; break; }
      }
      if (!featureOn(store, 'emailNotifications')) {
        lead.welcomeEmail = { status: 'pending', at: nowIso(), note: 'Email notifications are turned off — welcome email not sent.' };
        logActivity(store, vid, 'welcome_email', { status: 'pending', note: 'Email notifications are turned off — welcome email not sent.' });
        return null;
      }
      lead.welcomeEmail = { status: 'sending', at: nowIso() };
      if (!smtpReady(store.config)) {
        lead.welcomeEmail = { status: 'pending', at: nowIso(), note: 'SMTP not configured — add SMTP host, port, encryption, username, password, From name/email in Configuration → SMTP Outbound.' };
        logActivity(store, vid, 'welcome_email', { status: 'pending', note: 'SMTP not configured — welcome email not sent, will retry on next activity.' });
        return null;
      }
      return { leadId: lead.id, name: lead.name || '', email: lead.email, city };
    });
    if (!plan) return;
    const store = readStore();
    const first = (plan.name || '').split(' ')[0];
    const area = plan.city || areaName();
    const text = [
      `Hi ${first || 'there'} — your ${brand(store.config).shortName} account is ready.`,
      '',
      `You can open every 55+ listing in ${area} and nearby, keep favorites, compare homes side by side and save a search.`,
      '',
      `Want a short list made for you? Reply with your price range and what you need on one floor, and an agent will put it together.`,
      '',
      `You can also call or text ${brand(store.config).phone}.`,
      '',
      '— ' + brand(store.config).brokerageName
    ].join('\n');
    let ok = false;
    try { await sendMail(store.config.smtp, { to: plan.email, subject: `Welcome to ${brand(store.config).shortName} — you're registered`, text }); ok = true; }
    catch (e) { console.error('welcome email send failed:', e.message); }
    // Speed-to-lead SMS to the owner (Twilio), logged by channel, never faked.
    let smsState = 'off';
    if (ok) {
      const twState = twilio.twilioState(store.config);
      if (featureOn(store, 'smsAlerts') && twState.enabled) {
        if (twState.configured && store.config.twilio.alertPhone) {
          try { await twilio.sendSms(store.config, store.config.twilio.alertPhone, `New registered lead: ${plan.name || plan.email} (${area}) — welcome email sent.`); smsState = 'sent'; }
          catch (e) { console.error('welcome SMS failed:', e.message); smsState = 'pending'; }
        } else smsState = 'pending';
      }
    }
    await mutate((store) => {
      const lead = store.leads[plan.leadId];
      if (!lead) return;
      lead.welcomeEmail = { status: ok ? 'sent' : 'pending', at: nowIso(), sms: smsState, note: ok ? 'Welcome/confirmation email sent.' : 'Welcome email send failed — will retry on next activity.' };
      logActivity(store, lead.visitorId, 'welcome_email', { status: lead.welcomeEmail.status, sms: smsState });
    });
  } catch (e) { console.error('maybeWelcomeEmail:', e.message); }
}

// Run after any endpoint that can create a lead or change its hotness.
function touchLead(vid) {
  maybeWelcomeEmail(vid);
  maybeFirstTouch(vid);
  processHotAlert(vid);
}

// ---------- market / sold / open-house caches ----------
const marketCache = new Map(); // slug -> { at, data }
const MARKET_TTL = 4 * 3600 * 1000;
const soldCache = new Map(); // city|zip -> { at, rows }
const SOLD_TTL = 3600 * 1000;
// Subdivision roster: seed = guide
// roster + Century Village sections; grows from the feed one page-sized
// query at a time (rotating cursor, 6h between pulls, 1h backoff on
// 429/error), cached in DATA_DIR. Never a bulk scan.
const ROSTER_FILE = path.join(DATA_DIR, 'subdivision-roster.json');
const ROSTER_REFRESH_MS = 6 * 3600 * 1000;
let rosterCache = null; // { names, seedCount, feedCount, cursor, updatedAt, nextRefreshAt }
function loadRoster(communities) {
  if (rosterCache) return rosterCache;
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(ROSTER_FILE, 'utf8')); } catch { /* first run */ }
  const seed = subdivisionsLib.seedRoster(communities);
  const names = subdivisionsLib.mergeRoster(seed, saved && saved.names);
  rosterCache = {
    names, seedCount: seed.length,
    feedCount: Math.max(0, names.length - seed.length),
    cursor: (saved && Number(saved.cursor)) || 0,
    updatedAt: (saved && saved.updatedAt) || null,
    nextRefreshAt: (saved && Number(saved.nextRefreshAt)) || 0,
  };
  return rosterCache;
}
function saveRoster() {
  try {
    fs.mkdirSync(path.dirname(ROSTER_FILE), { recursive: true });
    const tmp = ROSTER_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(rosterCache));
    fs.renameSync(tmp, ROSTER_FILE);
  } catch { /* cache only — seed roster still serves */ }
}
async function getSubdivisionRoster(store) {
  const roster = loadRoster(store.communities || []);
  const due = Date.now() >= (roster.nextRefreshAt || 0);
  if (due && process.env.SPARK_ACCESS_TOKEN && !(store.config.site && store.config.site.sampleMode)) {
    try {
      const page = await spark.fetchSubdivisionRosterPage(roster.cursor);
      roster.names = subdivisionsLib.mergeRoster(roster.names, page.names);
      roster.feedCount = Math.max(0, roster.names.length - roster.seedCount);
      roster.cursor = page.exhausted ? 0 : roster.cursor + page.fetched;
      roster.updatedAt = new Date().toISOString();
      roster.nextRefreshAt = Date.now() + ROSTER_REFRESH_MS;
    } catch (e) {
      // 429 or any feed error: stop, back off, serve what we have.
      roster.nextRefreshAt = Date.now() + 3600 * 1000;
    }
    saveRoster();
  }
  return roster;
}
const ohFeedCache = new Map(); // listingKey -> { at, oh }
const OH_TTL = 10 * 60 * 1000;

async function getMarket(slug) {
  const store = readStore();
  const derivatives = featureOn(store, 'marketDerivatives');
  // The switch belongs in the cache key. Without it, turning calculated
  // statistics off would keep serving the cached medians for four hours,
  // which is exactly when the owner would be turning them off in a hurry.
  const key = `${slug}|${derivatives ? 'derived' : 'counts'}`;
  const c = marketCache.get(key);
  if (c && Date.now() - c.at < MARKET_TTL) return c.data;
  const city = spark.MARKET_CITIES.find((x) => x.slug === slug);
  if (!city) return null;
  const stats = await spark.marketStats(city.name);
  if (!derivatives) {
    stats.medianPrice = null;
    stats.medianDaysOnMarket = null;
    stats.daysOnMarketBasis = null;
    stats.daysOnMarketSample = null;
  }
  const now = new Date();
  const data = Object.assign({
    city: city.name, slug, asOf: now.toISOString().slice(0, 10),
    asOfAt: now.toISOString(), cacheHours: MARKET_TTL / 3600000,
    derivatives, methodology: marketMethodology(brand(store.config).brokerageName),
  }, stats);
  marketCache.set(key, { at: Date.now(), data });
  return data;
}
async function getSold(city, zip, top = 6, fetchTop) {
  const k = (city || '') + '|' + (zip || '') + '|' + top + '|' + (fetchTop || '');
  const c = soldCache.get(k);
  if (c && Date.now() - c.at < SOLD_TTL) return c.rows;
  const rows = await spark.searchSold({ city, zip, top, fetchTop });
  soldCache.set(k, { at: Date.now(), rows });
  return rows;
}
// Deep research cache: one entry per city|zip
// holding the DEEPEST fetched set; a request whose window is already
// covered (or feed exhausted) filters from it, a deeper request refetches
// deeper and replaces it. Shallow rows never serve a deeper window.
const soldInflight = new Map(); // research key -> Promise (stampede guard)
async function getSoldResearch(city, zip, windowStart, opts = {}) {
  const k = (city || '') + '|' + (zip || '') + '|research';
  const c = soldCache.get(k);
  if (c && Date.now() - c.at < SOLD_TTL && c.coverage
      && (c.coverage.windowCoveredFor != null && c.coverage.windowCoveredFor <= windowStart || c.exhausted)) {
    return c;
  }
  // Concurrent identical research shares one deep scan instead of each
  // visitor launching their own 20-page pull.
  const flightKey = k + '|' + windowStart + '|' + (opts.maxPages || '');
  if (soldInflight.has(flightKey)) return soldInflight.get(flightKey);
  const flight = (async () => {
  const deep = await spark.searchSoldDeep({ city, zip, windowStart, maxPages: opts.maxPages, deadlineMs: opts.deadlineMs });
  const entry = {
    at: Date.now(), rows: deep.rows, exhausted: deep.exhausted,
    coverage: Object.assign({}, deep.coverage, {
      windowCoveredFor: deep.coverage.windowCovered ? windowStart : null,
    }),
  };
  // Keep a deeper cached set if this fetch came back shallower (e.g. 429),
  // unless the cached set is a capped county-wide partial and this fetch
  // covered its window.
  const cachedShallower = c && !c.exhausted && !(c.coverage && c.coverage.windowCoveredFor != null);
  if (!(c && c.rows.length > entry.rows.length && Date.now() - c.at < SOLD_TTL && !cachedShallower)) {
    soldCache.set(k, entry);
    return entry;
  }
  return c;
  })();
  soldInflight.set(flightKey, flight);
  try { return await flight; } finally { soldInflight.delete(flightKey); }
}
async function getFeedOpenHouse(key) {
  const c = ohFeedCache.get(key);
  if (c && Date.now() - c.at < OH_TTL) return c.oh;
  const oh = await spark.getOpenHouse(key);
  ohFeedCache.set(key, { at: Date.now(), oh });
  return oh;
}
// Admin-flagged open house for a listing (by MLS# or listing key), not past.
function flaggedOpenHouse(store, listing) {
  const today = new Date().toISOString().slice(0, 10);
  return (store.openHouses || []).find((o) =>
    ((o.mls && listing.mls && o.mls === listing.mls) || (o.key && listing.key && o.key === listing.key)) && o.date >= today
  ) || null;
}
function publicOpenHouse(o) {
  return o ? { date: o.date, start: o.start || '', end: o.end || '', source: o.source || 'office' } : null;
}
// Open-house reminder roster: leads who RSVP'd for, or favorited, the home.
function openHouseRoster(store, o) {
  const out = [];
  for (const lead of Object.values(store.leads)) {
    const v = store.visitors[lead.visitorId] || { activity: [], reactions: {} };
    const sources = [];
    if ((v.activity || []).some((a) => a.type === 'open_house' && a.detail && a.detail.action === 'rsvp' && ((o.mls && a.detail.mls === o.mls) || (o.key && a.detail.key === o.key)))) sources.push('RSVP');
    if (Object.values(v.reactions || {}).some((r) => r.fav && r.listing && ((o.key && r.listing.key === o.key) || (o.mls && r.listing.mls === o.mls)))) sources.push('Favorite');
    if (sources.length) out.push({ leadId: lead.id, name: lead.name || '', email: lead.email || '', phone: lead.phone || '', sources, reminded: (o.remindedTo || []).includes(lead.id) });
  }
  return out;
}


// Public POST rate limit (security pass Dec 5, 2026): in-memory,
// per-IP, generous for humans, stops form/chat flooding. Admin and
// GET unaffected. Resets on restart (acceptable; login has its own).
const postHits = new Map();
function publicPostRateLimited(req, p) {
  if (req.method !== 'POST' || !p.startsWith('/api/')) return false;
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
  const now = Date.now();
  const hits = (postHits.get(ip) || []).filter((t) => now - t < 60000);
  hits.push(now); postHits.set(ip, hits);
  if (postHits.size > 5000) postHits.clear();
  return hits.length > 120;
}
// CMS HTML sanitizer lives in lib/sanitize.js (shared with lib/mcp.js
// and the onboarding draft-approve path below).

// ---------- server ----------
const server = http.createServer((req, res) => reqCtx.run({ req }, () => handleRequest(req, res)));
async function handleRequest(req, res) {
  if (DEMO) res.setHeader('X-Robots-Tag', 'noindex');
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;
  const cookies = parseCookies(req);
  let vid = portalAuth.safeVisitorId(cookies.vid);
  // The signed session decides whose portal this is.
  // The visitor cookie alone used to be enough: after "other devices were
  // signed out", or once a session expired, the old cookie still opened
  // the account's favorites, searches and contact details. Now a visitor
  // id that belongs to an account only counts alongside that account's
  // live session, and a live session finds its own data even if the
  // visitor cookie was cleared.
  if ((vid || cookies.usess) && (p.startsWith('/api/') && !p.startsWith('/api/admin/'))) {
    try {
      const idStore = readStore();
      const signedIn = portalAuth.sessionAccount(idStore, SECRET, cookies.usess);
      if (signedIn) vid = signedIn.visitorId;
      else if (vid && portalAuth.accountByVisitor(idStore, vid)) vid = '';
    } catch { /* a damaged store answers 500 below, same as before */ }
  }
  const newVisitor = !vid || vid !== cookies.vid;
  if (!vid) vid = uid();
  if (newVisitor) res.setHeader('Set-Cookie', `vid=${vid}; Path=/; HttpOnly; Max-Age=31536000; SameSite=Lax${cookieSecureSuffix(req)}`);
  const setVid = () => {};
  if (publicPostRateLimited(req, p)) return sendJson(res, 429, { error: 'Too many requests — please wait a minute and try again.' });
  const session = checkSession(cookies.session);
  const isAdmin = !!session;

  try {
    // ---- unsubscribe landing ----
    if (req.method === 'GET' && p.startsWith('/unsubscribe/')) {
      const token = decodeURIComponent(p.slice('/unsubscribe/'.length));
      const result = await mutate((store) => {
        const s = store.savedSearches.find((x) => x.unsubToken === token);
        if (!s) return { found: false };
        if (!s.unsubscribedAt) { s.unsubscribedAt = nowIso(); s.frequency = 'Off'; logActivity(store, s.visitorId, 'unsubscribe', { scope: 'search', criteria: s.criteria }); }
        return { found: true };
      });
      setVid();
      return sendHtml(res, result.found ? 200 : 404, unsubscribePage(result.found, token, readStore().config));
    }
    if (req.method === 'POST' && p === '/api/unsubscribe-all') {
      const body = await readBody(req);
      const out = await mutate((store) => {
        const s = store.savedSearches.find((x) => x.unsubToken === body.token);
        if (!s) return { ok: false };
        for (const x of store.savedSearches.filter((y) => y.visitorId === s.visitorId)) { x.unsubscribedAt = x.unsubscribedAt || nowIso(); x.frequency = 'Off'; }
        logActivity(store, s.visitorId, 'unsubscribe', { scope: 'all' });
        return { ok: true };
      });
      return sendJson(res, out.ok ? 200 : 404, out);
    }

    // ---- MCP (AWS Lightsail edition) ----
    // POST /mcp is the owner's assistant channel for scheduled content
    // write-ups. Bearer-token only (MCP_SECRET = read+write, optional
    // MCP_READ_SECRET = read-only, or a key generated in Configuration →
    // MCP Keys, of which only its hash is stored). Disabled until a
    // secret or a generated key is set — no secret is ever baked into
    // this package.
    // GET /mcp answers only with the protocol version and tool count,
    // and only to a valid token, so unauthenticated probes learn nothing.
    if (p === '/mcp') {
      if (!featureOn(readStore(), 'mcp')) return featureOff(res, 'MCP');
      if (req.method === 'POST') {
        const body = await readBody(req);
        const out = await mcp.handleMcp(body, req.headers.authorization || '');
        if (out.json === null) { res.writeHead(out.status); return res.end(); }
        return sendJson(res, out.status, out.json);
      }
      if (req.method === 'GET') {
        const auth = mcp.authenticate(req.headers.authorization || '');
        if (!auth.scope) return sendJson(res, 401, { error: auth.error });
        return sendJson(res, 200, { name: 'second-shore-idx-mcp', protocolVersion: mcp.PROTOCOL_VERSION, scope: auth.scope, toolCount: mcp.toolsForScope(auth.scope).length });
      }
      return sendJson(res, 405, { error: 'Method not allowed' });
    }

    // ---- public API ----
    if (p === '/api/site') {
      const store = readStore();
      const socials = {};
      for (const [k, v] of Object.entries(store.config.social || {})) if (v && v !== '#') socials[k] = v;
      return sendBody(res, 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' }, JSON.stringify({
        config: { gateViews: store.config.site.gateViews, chatbot: store.config.site.chatbot },
        features: publicFeatures(store),
        disclaimer: (store.config.site && store.config.site.idxDisclaimer) || DEFAULT_DISCLAIMER,
        soldDisclaimer: (store.config.site && store.config.site.soldDisclaimer) || DEFAULT_SOLD_NOTE,
        markets: spark.MARKET_CITIES, demo: DEMO,
        counties: COUNTIES.filter((k) => (store.communities || []).some((c) => c.published !== false && (c.county || COUNTIES[0].slug) === k.slug)).map(({ feedName: _, ...k }) => k),
        pageSize: spark.FEED_PAGE_SIZE,
        socials,
        branding: { navLogo: (store.config.branding && store.config.branding.navLogo) || '', shortName: (store.config.branding && store.config.branding.shortName) || 'Second Shore', phone: (store.config.branding && store.config.branding.phone) || '561-555-0155', brokerageName: (store.config.branding && store.config.branding.brokerageName) || 'Second Shore Realty', licenceLine: (store.config.branding && store.config.branding.licenceLine) || '', brokerName: (store.config.branding && store.config.branding.brokerName) || '', yearsExperience: (store.config.branding && store.config.branding.yearsExperience) || 0, images: (store.config.branding && store.config.branding.images) || {} },
        pillPages: (store.pillPages || []).filter((x) => x.published !== false).map((x) => ({ slug: x.slug, title: x.title, city: x.city || '', zip: x.zip || '', label: x.label || x.title, intro: x.intro || '', overview: x.overview || '', faq: x.faq || [], disclosure: x.disclosure || '', communities: x.communities || [] })),
        // One CMS copy, placeholders filled from Configuration. Admin
        // reads the raw placeholders; people and Google get the values.
        pages: publicPages(store.pages || {}, cmsVars(store.config, SITE_URL)),
        marketMethodology: marketMethodology(brand(store.config).brokerageName),
        communities: (store.communities || []).filter((c) => c.published !== false).map((c) => ({ slug: c.slug, name: c.name, county: c.county || COUNTIES[0].slug, intro: c.intro, overview: c.overview || '', faq: c.faq || [], neighborhoodsHtml: realLinks(c.neighborhoodsHtml || ''), image: c.image || '', imageIllustrative: !!c.imageIllustrative, subdivisions: (c.subdivisions || []).filter((s) => s.published !== false).map((s) => ({ slug: s.slug, name: s.name, intro: s.intro, overview: s.overview || '', faq: s.faq || [], hoaUrl: s.hoaUrl || '', hoaKind: s.hoaKind || '', hoaNote: s.hoaNote || '', hoaManager: s.hoaManager || '', hoaManagerPhone: s.hoaManagerPhone || '', hoaManagerUrl: s.hoaManagerUrl || '', hoaManagerEmail: s.hoaManagerEmail || '', full: !!s.full, contentOnly: !!s.contentOnly, propertyGroup: ['condo', 'single-family'].includes(s.propertyGroup) ? s.propertyGroup : 'other', image: s.image || '', imageIllustrative: !!s.imageIllustrative, ageRestriction: typeof s.ageRestriction === 'string' ? s.ageRestriction.slice(0, 300) : '' })) })),
        // Blog: general information only — never listings, never an IDX
        // feed. Categories come from the store (universal rule), never
        // hard-coded; published posts only, newest first.
        analytics: featureOn(store, 'retargeting') ? { metaPixelId: (store.config.analytics || {}).metaPixelId || '', googleTagId: (store.config.analytics || {}).googleTagId || '' } : { metaPixelId: '', googleTagId: '' },
        agents: featureOn(store, 'agentPages') ? distributionOf(store).agents.filter((a) => a.active).map((a) => ({ slug: a.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), name: a.name, photoUrl: a.photoUrl || '', bio: a.bio || '', areas: a.areas || [] })) : [],
        blogCategories: featureOn(store, 'blog') ? storeBlogCategories(store) : [],
        blogPosts: featureOn(store, 'blog') ? (store.blogPosts || []).filter((p) => p.published !== false).map((p) => ({ slug: p.slug, title: p.title || '', category: p.category || '', date: p.date || '', excerpt: excerpt(plainBlog(p.body), 220) })).sort((a, b) => (b.date || '').localeCompare(a.date || '')) : []
      }));
    }
    if (p === '/api/me') {
      const store = readStore();
      const lead = leadForVisitor(store, vid);
      const acct = portalAuth.sessionAccount(store, SECRET, cookies.usess);
      return sendJson(res, 200, { registered: !!lead, lead: lead ? { name: lead.name, email: lead.email, phone: lead.phone, method: lead.method } : null, signedIn: !!acct, account: acct ? { email: acct.email, createdAt: acct.createdAt } : null });
    }
    if (p === '/api/subdivisions' && req.method === 'GET') {
      const roster = await getSubdivisionRoster(readStore());
      setVid();
      return sendJson(res, 200, {
        subdivisions: roster.names, count: roster.names.length,
        seedCount: roster.seedCount, feedCount: roster.feedCount,
        source: roster.feedCount > 0 ? 'guide seed + feed-grown' : 'guide seed (feed refresh pending)',
        updatedAt: roster.updatedAt,
      });
    }
    // Community 3D centre lookup. One guide at a time,
    // asked only by a subdivision guide when the feature is ready, so
    // /api/site doesn't grow for every visitor and crawlers never see
    // it. Off, keyless, unknown guide, and no sourced centre all answer
    // the same 404 — the client treats every one as "no button", and
    // the response can't be used to probe the configuration. The key
    // rides along only here, only when a button will actually show; a
    // Google browser key is public by design and protected by its
    // website/API restrictions, but there's no reason to broadcast it
    // on pages that don't offer 3D. No listing data: the overlay
    // reuses the guide's own page-sized search result in the browser,
    // so this feature costs zero extra Spark calls.
    if (p.startsWith('/api/community-3d/') && req.method === 'GET') {
      const store = readStore();
      const parts = p.split('/').filter(Boolean); // api, community-3d, city, sub
      const missing = () => sendJson(res, 404, { error: 'No 3D view for this guide' });
      if (parts.length !== 4 || !community3dReady(store)) return missing();
      let citySlug, subSlug;
      try { citySlug = decodeURIComponent(parts[2]); subSlug = decodeURIComponent(parts[3]); }
      catch { return missing(); }
      // The guide itself must exist and be published. Centre data alone
      // doesn't create a surface for a guide the owner pulled down.
      const city = (store.communities || []).find((c) => c.slug === citySlug && c.published !== false);
      const sub = city && (city.subdivisions || []).find((x) => x.slug === subSlug && x.published !== false);
      if (!sub) return missing();
      const center = community3d.centerFor(citySlug, subSlug);
      if (!center) return missing();
      return sendJson(res, 200, { center, apiKey: maps3dKey(store) });
    }
    if (p === '/api/search' && req.method === 'GET') {
      const features = (u.searchParams.get('features') || '').split(',').map((f) => f.trim().toLowerCase().replace(/\s+/g, '')).filter((f) => spark.KNOWN_FEATURES.includes(f));
      const pageSize = spark.FEED_PAGE_SIZE;
      const page = Math.max(1, parseInt(u.searchParams.get('page') || '1', 10) || 1);
      const q = { city: u.searchParams.get('city') || '', zip: u.searchParams.get('zip') || '', subdivision: u.searchParams.get('subdivision') || '', subdivisions: subdivisionsLib.normalizeSelection([...u.searchParams.getAll('subdivision'), ...u.searchParams.getAll('subdivisions')]), type: u.searchParams.get('type') || '', minPrice: u.searchParams.get('minPrice') || '', maxPrice: u.searchParams.get('maxPrice') || '', beds: u.searchParams.get('beds') || '', baths: u.searchParams.get('baths') || '', features, keywords: u.searchParams.get('keywords') || '', minSqft: u.searchParams.get('minSqft') || '', minYearBuilt: u.searchParams.get('minYearBuilt') || '', maxDom: u.searchParams.get('maxDom') || '', minLotAcres: u.searchParams.get('minLotAcres') || '', priceReduced: (u.searchParams.get('priceReduced') === '1' || u.searchParams.get('priceReduced') === 'true') ? '1' : '', sort: u.searchParams.get('sort') || spark.DEFAULT_SORT, top: pageSize, skip: (page - 1) * pageSize };
      const storeCfg = readStore();
      const result = storeCfg.config.site.sampleMode
        ? sample.querySnapshot(storeCfg.sampleSnapshot.listings, q)
        : await spark.searchListingsPaged(q);
      const rows = result.rows;
      const store1 = readStore();
      for (const r of rows) { const oh = featureOn(store1, 'openHouses') ? flaggedOpenHouse(store1, r) : null; if (oh) r.openHouse = publicOpenHouse(oh); }
      await mutate((store) => logActivity(store, vid, 'search', { city: q.city, zip: q.zip, subdivision: q.subdivisions.join(', '), subdivisions: q.subdivisions, type: q.type, keywords: q.keywords, minPrice: q.minPrice, maxPrice: q.maxPrice, beds: q.beds, baths: q.baths, features: q.features, minSqft: q.minSqft, minYearBuilt: q.minYearBuilt, maxDom: q.maxDom, minLotAcres: q.minLotAcres, priceReduced: q.priceReduced, sort: q.sort, page, total: result.total, resultKeys: rows.map((r) => r.key) }));
      setVid();
      return sendJson(res, 200, { results: rows, total: result.total, page, pageSize, appliedFeatures: features });
    }
    if (p === '/api/featured' && req.method === 'GET') {
      const storeCfg = readStore();
      const rows = storeCfg.config.site.sampleMode
        ? sample.featuredFromSnapshot(storeCfg.sampleSnapshot.listings)
        : await spark.searchFeatured();
      const store1 = readStore();
      for (const r of rows) { const oh = featureOn(store1, 'openHouses') ? flaggedOpenHouse(store1, r) : null; if (oh) r.openHouse = publicOpenHouse(oh); }
      setVid();
      return sendJson(res, 200, { results: rows });
    }
    if (p === '/api/sold' && req.method === 'GET') {
      if (!featureOn(readStore(), 'soldDisplay')) return featureOff(res, 'Recently sold');
      const city = u.searchParams.get('city') || '';
      const zip = u.searchParams.get('zip') || '';
      // Structured research filters: labelled fields only,
      // no free-text parsing. Plain city/zip callers keep the old shape.
      const f = {
        keyword: u.searchParams.get('keyword') || '',
        subdivisions: subdivisionsLib.normalizeSelection([...u.searchParams.getAll('subdivision'), ...u.searchParams.getAll('subdivisions')]),
        bedsMin: u.searchParams.get('bedsMin') || '', bathsMin: u.searchParams.get('bathsMin') || '',
        sqftMin: u.searchParams.get('sqftMin') || '', sqftMax: u.searchParams.get('sqftMax') || '',
        priceMin: u.searchParams.get('priceMin') || '', priceMax: u.searchParams.get('priceMax') || '',
        days: u.searchParams.get('days') || '', type: u.searchParams.get('type') || '',
        dateFrom: u.searchParams.get('dateFrom') || '', dateTo: u.searchParams.get('dateTo') || '',
        sort: u.searchParams.get('sort') || 'date-desc',
      };
      const researching = Object.entries(f).some(([k, v]) => k !== 'sort' && v !== '' && !(Array.isArray(v) && !v.length)) || f.sort !== 'date-desc';
      const storeCfg = readStore();
      // The sample snapshot holds active listings only — Recently Sold is a
      // live-feed view and honestly returns empty while sample mode is on.
      // Research pages deeper (100/page, capped) until the requested
      // closed-date window is covered, then
      // post-filters; results display capped at 100, stats over all matches.
      if (!researching || storeCfg.config.site.sampleMode) {
        const scanned = storeCfg.config.site.sampleMode ? []
          : await getSold(city, zip, spark.FEED_PAGE_SIZE, undefined);
        await mutate((store) => logActivity(store, vid, 'sold_search', { city, zip, criteria: f, total: scanned.length }));
        setVid();
        return sendJson(res, 200, { results: scanned, total: scanned.length, scanned: scanned.length, stats: spark.soldStats(scanned) });
      }
      const windowStart = spark.soldWindowStart(f);
      // County-wide default (no city/ZIP/subdivision/keyword) must
      // resolve fast:
      // cap at 6 pages / 12s and let the coverage note say so honestly.
      // Narrowed research (e.g. Boca + Mansfield) keeps the full deep
      // scan so subdivision counts stay correct.
      const narrowed = !!(city || zip || f.subdivisions.length || f.keyword);
      // The MLS can file one community under several mailing cities.
      const picked = age55.pickedCommunities(f.subdivisions, city);
      const soldCity = picked ? [...new Set(picked.flatMap((com) => com.cityNames))].join('|') : city;
      const deep = await getSoldResearch(soldCity, zip, windowStart,
        narrowed ? { maxPages: 20, deadlineMs: 25000 } : { maxPages: 6, deadlineMs: 12000 });
      const matched = spark.filterSoldRows(deep.rows, { ...f, city });
      await mutate((store) => logActivity(store, vid, 'sold_search', { city, zip, criteria: f, total: matched.length }));
      setVid();
      return sendJson(res, 200, {
        results: matched.slice(0, 100), total: matched.length,
        scanned: deep.rows.length, stats: spark.soldStats(matched),
        coverage: {
          oldestSoldDate: deep.coverage.oldestSoldDate,
          newestSoldDate: deep.coverage.newestSoldDate,
          windowCovered: !!(deep.exhausted || (deep.coverage.oldestSoldDate && Date.parse(deep.coverage.oldestSoldDate) < windowStart)),
          capped: !!deep.coverage.capped,
        },
      });
    }
    if (p.startsWith('/api/listing/') && req.method === 'GET') {
      const key = decodeURIComponent(p.slice('/api/listing/'.length));
      const storeCfg = readStore();
      const sampleMode = !!storeCfg.config.site.sampleMode;
      const listing = sampleMode ? sample.listingFromSnapshot(storeCfg.sampleSnapshot.listings, key) : await spark.getListing(key);
      if (!listing) return sendJson(res, 404, { error: 'Listing not found' });
      const gate = await mutate((store) => {
        const v = getVisitor(store, vid);
        const lead = leadForVisitor(store, vid);
        if (!v.viewedKeys.includes(key)) { v.viewedKeys.push(key); v.viewCount += 1; }
        logActivity(store, vid, 'view', { key, address: listing.address, city: listing.city, price: listing.price, mls: listing.mls, photo: listing.photo || '' });
        const limit = store.config.site.gateViews || 2;
        const gated = featureOn(store, 'registrationGate') && !lead && v.viewCount > limit;
        if (gated) logActivity(store, vid, 'gate_hit', { key, address: listing.address, city: listing.city, price: listing.price, views: v.viewCount, limit });
        return { gated, views: v.viewCount, limit };
      });
      setVid();
      if (gate.gated) return sendJson(res, 403, { gated: true, views: gate.views, limit: gate.limit, listing: { address: listing.address, city: listing.city, price: listing.price, photo: listing.photo } });
      const store2 = readStore();
      let openHouse = featureOn(store2, 'openHouses') ? publicOpenHouse(flaggedOpenHouse(store2, listing)) : null;
      if (featureOn(store2, 'openHouses') && !openHouse && !sampleMode) { try { openHouse = publicOpenHouse(await getFeedOpenHouse(key)); } catch { openHouse = null; } }
      let sold = [];
      if (!sampleMode && featureOn(store2, 'soldDisplay')) { try { sold = await getSold(listing.city, listing.zip); } catch { sold = []; } }
      return sendJson(res, 200, { listing, openHouse, sold });
    }
    if (p.startsWith('/api/similar/') && req.method === 'GET') {
      const key = decodeURIComponent(p.slice('/api/similar/'.length));
      const storeCfg = readStore();
      const sampleMode = !!storeCfg.config.site.sampleMode;
      const src = sampleMode ? sample.listingFromSnapshot(storeCfg.sampleSnapshot.listings, key) : await spark.getListing(key);
      if (!src) return sendJson(res, 404, { error: 'Listing not found' });
      const store0 = readStore();
      const hidden = new Set(Object.entries((store0.visitors[vid] || {}).reactions || {}).filter(([, r]) => r.hidden).map(([k]) => k));
      const run = async (spread, bedsMin) => {
        const q = { city: src.city, minPrice: Math.round(src.price * (1 - spread) / 1000) * 1000, maxPrice: Math.round(src.price * (1 + spread) / 1000) * 1000, beds: bedsMin || '', sort: spark.DEFAULT_SORT, top: 24 };
        const rows = sampleMode ? sample.querySnapshot(storeCfg.sampleSnapshot.listings, q).rows : await spark.searchListings(q);
        return rows.filter((r) => r.key !== key && !hidden.has(r.key));
      };
      let rows = await run(0.30, src.beds ? Math.max(1, src.beds - 1) : '');
      if (!rows.length) rows = await run(0.50, '');
      await mutate((store) => logActivity(store, vid, 'similar', { key, address: src.address }));
      setVid();
      return sendJson(res, 200, { results: rows.slice(0, 12) });
    }
    if (p === '/api/activity' && req.method === 'POST') {
      const body = await readBody(req);
      // Client-reported events are an allowlist: a browser can't forge
      // server events (hot_lead, register, account_signin...) into a
      // lead timeline the CRM will trust.
      const CLIENT_EVENTS = ['page_view', 'guide_view', 'mortgage_calc', 'map_draw', 'map_pin', 'photo_view', 'tour_open', 'call_click', 'text_click', 'email_click', 'share_click', 'portal_view'];
      const type = CLIENT_EVENTS.includes(body.type) ? body.type : 'event';
      const rawDetail = (body.detail && typeof body.detail === 'object') ? body.detail : {};
      const detail = {};
      for (const k of ['page', 'path', 'city', 'subdivision', 'address', 'key', 'label', 'slug', 'mls']) if (rawDetail[k] != null) detail[k] = String(rawDetail[k]).slice(0, 200);
      if (Number(rawDetail.price) > 0) detail.price = Number(rawDetail.price);
      await mutate((store) => {
        const v = getVisitor(store, vid);
        // First-touch attribution (UTM/referrer) captured once, never overwritten.
        const attr = (body.attribution && typeof body.attribution === 'object') ? body.attribution : null;
        if (attr && !v.firstTouch) {
          const clean = {};
          for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'referrer']) if (attr[k]) clean[k] = String(attr[k]).slice(0, 300);
          if (Object.keys(clean).length) v.firstTouch = { ...clean, at: nowIso() };
        }
        // Dedupe guide/page views: same page within 30 minutes logs once.
        if (type === 'guide_view' || type === 'page_view') {
          const key = [detail.page || '', detail.city || '', detail.subdivision || '', detail.path || ''].join('|');
          const dup = (v.activity || []).some((a) => a.type === type && [a.detail.page || '', a.detail.city || '', a.detail.subdivision || '', a.detail.path || ''].join('|') === key && Date.now() - Date.parse(a.ts) < 30 * 60000);
          if (dup) return;
        }
        logActivity(store, vid, type, detail);
      });
      setVid();
      if (body.type === 'mortgage_calc') processHotAlert(vid);
      return sendJson(res, 200, { ok: true });
    }
    // ---- visitor portal accounts ----
    // Optional on top of the name/email registration gate. An account
    // lets a visitor sign in from another browser and keep favorites,
    // saved searches and history; signing in stitches the current
    // anonymous visitor into the account (see lib/portal-auth.js).
    if (p.startsWith('/api/auth/')) {
      if (!featureOn(readStore(), 'portal')) return featureOff(res, 'Portal');
      const ip = 'user:' + String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'local').split(',')[0].trim();
      const setUserCookies = (account, visitorId) => {
        addCookie(res, `usess=${portalAuth.signUserSession(SECRET, account)}; Path=/; HttpOnly; Max-Age=${Math.floor(portalAuth.USER_SESSION_MS / 1000)}; SameSite=Lax${cookieSecureSuffix(req)}`);
        if (visitorId) addCookie(res, `vid=${visitorId}; Path=/; HttpOnly; Max-Age=31536000; SameSite=Lax${cookieSecureSuffix(req)}`);
      };
      const publicAccount = (store, a) => {
        const lead = (store.leads || {})[a.leadId] || {};
        return { email: a.email, name: lead.name || '', phone: lead.phone || '', createdAt: a.createdAt, lastSignInAt: a.lastSignInAt || null, alertPrefs: portalAuth.alertPrefsOf(lead) };
      };
      if (p === '/api/auth/me' && req.method === 'GET') {
        const store = readStore();
        const a = portalAuth.sessionAccount(store, SECRET, cookies.usess);
        // Sliding renewal: someone who keeps coming back stays signed in.
        const live = a && portalAuth.checkUserSession(SECRET, cookies.usess);
        if (live && live.exp - Date.now() < portalAuth.USER_SESSION_MS / 2) setUserCookies(a, a.visitorId);
        return sendJson(res, 200, { signedIn: !!a, account: a ? publicAccount(store, a) : null });
      }
      if (p === '/api/auth/signup' && req.method === 'POST') {
        const body = await readBody(req);
        const formPost = /application\/x-www-form-urlencoded/i.test(String(req.headers['content-type'] || ''));
        if (!cleanStr(body.name, 120) || !validEmail(body.email)) return sendJson(res, 400, { ok: false, error: 'Name and a valid email address are required' });
        if (body.consent !== true && body.consent !== 'true' && body.consent !== 'on') return formPost
        ? sendHtml(res, 400, '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>One more thing</title></head><body><main><h1>Please check the consent box</h1><p>We need your permission to contact you about this inquiry. <a href="/page/contact">Back to the contact form</a></p></main></body></html>')
        : sendJson(res, 400, { ok: false, error: 'Consent is required' });
        const pwProblem = portalAuth.passwordProblem(body.password);
        if (pwProblem) return sendJson(res, 400, { ok: false, error: pwProblem });
        let assignment = null;
        const out = await mutate((store) => {
          // Signing up while signed in used to rewrite the first person's
          // name and email with the second person's.
          const current = portalAuth.sessionAccount(store, SECRET, cookies.usess);
          if (current) return { ok: false, status: 409, error: `You're already signed in as ${current.email}. Sign out first to create a different account.` };
          if (portalAuth.accountByEmail(store, body.email)) return { ok: false, status: 409, error: 'An account with that email already exists — sign in instead.' };
          // Same-browser lead (registration gate, contact form, inquiry)
          // becomes the account's lead, so nothing the visitor already
          // did is orphaned. A lead with this email in ANOTHER browser
          // is not claimed: without email verification that would let
          // anyone who knows an address take over its history. The CRM
          // export still groups both by email.
          let lead = leadForVisitor(store, vid);
          const createdLead = !lead;
          if (!lead) {
            lead = { id: uid(), visitorId: vid, name: cleanStr(body.name, 120), email: cleanStr(body.email, 160), phone: cleanStr(body.phone, 40), method: 'Portal account', registeredAt: nowIso(), consentAt: nowIso() };
            store.leads[lead.id] = lead;
          } else {
            // The account's own details win, and what they replace is kept.
            const before = { name: lead.name, email: lead.email, phone: lead.phone };
            lead.name = cleanStr(body.name, 120) || lead.name;
            lead.email = cleanStr(body.email, 160);
            if (cleanStr(body.phone, 40)) lead.phone = cleanStr(body.phone, 40);
            mergeLeadContact(lead, before, 'Before portal account');
            noteConsent(lead, body, 'Portal account');
          }
          const account = { id: uid(), email: lead.email, leadId: lead.id, visitorId: vid, ...portalAuth.newPasswordRecord(body.password), tokenVersion: 0, createdAt: nowIso(), lastSignInAt: nowIso(), stitchedVisitorIds: [] };
          store.userAccounts.push(account);
          if (createdLead) logActivity(store, vid, 'register', { method: 'Portal account' });
          logActivity(store, vid, 'account_created', { existingLead: !createdLead });
          maybeAutoSaveSearch(store, vid);
          for (const s of store.savedSearches.filter((x) => x.visitorId === vid)) s.leadId = lead.id;
          if (createdLead) assignment = assignLeadInStore(store, lead, { city: body.city || '', source: 'Portal account' });
          return { ok: true, account: { id: account.id, email: account.email, tokenVersion: 0 }, profile: publicAccount(store, account) };
        });
        if (!out.ok) return sendJson(res, out.status || 400, { ok: false, error: out.error });
        setUserCookies(out.account, vid);
        notifyAssignment(assignment);
        fireCrmWebhook('new_lead', vid, { method: 'Portal account' });
        touchLead(vid);
        return sendJson(res, 200, { ok: true, account: out.profile });
      }
      if (p === '/api/auth/signin' && req.method === 'POST') {
        const body = await readBody(req);
        // Per address and per account: the address comes from a header a
        // client can change, so the account needs its own limit.
        const acctKey = 'acct:' + cleanStr(body.email, 160).toLowerCase();
        const wait = Math.max(loginThrottle(ip), loginThrottle(acctKey));
        if (wait > 0) return sendJson(res, 429, { ok: false, error: `Too many sign-in attempts — try again in ${Math.ceil(wait / 60)} minute(s).` });
        const out = await mutate((store) => {
          const a = portalAuth.accountByEmail(store, body.email);
          if (!a || !portalAuth.verifyPassword(a, body.password)) return { ok: false };
          a.lastSignInAt = nowIso();
          // Stitch this browser's anonymous trail into the account,
          // unless the browser already belongs to a different lead
          // (shared computer): then just switch identity.
          const here = leadForVisitor(store, vid);
          let stitched = null;
          if (vid !== a.visitorId && !portalAuth.accountByVisitor(store, vid) && (!here || !here.email || String(here.email).toLowerCase() === String(a.email).toLowerCase())) {
            stitched = portalAuth.stitchVisitor(store, vid, a.visitorId, nowIso);
            if (stitched) {
              a.stitchedVisitorIds = Array.from(new Set([...(a.stitchedVisitorIds || []), vid]));
              for (const s of store.savedSearches.filter((x) => x.visitorId === a.visitorId)) if (!s.leadId) s.leadId = a.leadId;
              // What this browser told us before signing in belongs to
              // the same person: phone, home address, answers, tags.
              const mine = store.leads[a.leadId];
              if (here && mine && here.id !== mine.id) {
                mergeLeadContact(mine, here, here.method || 'Same browser');
                if (!mine.ownHomeAddress && here.ownHomeAddress) mine.ownHomeAddress = here.ownHomeAddress;
                if (!mine.qualification && here.qualification) mine.qualification = here.qualification;
                if (!mine.consentAt && here.consentAt) { mine.consentAt = here.consentAt; mine.consentVia = here.consentVia || here.method || ''; }
                mine.tags = Array.from(new Set([...(mine.tags || []), ...(here.tags || [])]));
                here.mergedIntoLeadId = mine.id;
              }
            }
          }
          logActivity(store, a.visitorId, 'account_signin', { via: 'password', stitched: stitched || undefined, fromVisitorId: vid !== a.visitorId ? vid : undefined });
          return { ok: true, account: { id: a.id, email: a.email, tokenVersion: a.tokenVersion || 0 }, visitorId: a.visitorId, stitched, profile: publicAccount(store, a) };
        });
        if (!out.ok) { loginFailed(ip); loginFailed(acctKey); return sendJson(res, 401, { ok: false, error: 'Wrong email or password' }); }
        loginSucceeded(ip); loginSucceeded(acctKey);
        setUserCookies(out.account, out.visitorId);
        return sendJson(res, 200, { ok: true, account: out.profile, stitched: out.stitched });
      }
      if (p === '/api/auth/signout' && req.method === 'POST') {
        const store = readStore();
        const a = portalAuth.sessionAccount(store, SECRET, cookies.usess);
        if (a) await mutate((s) => logActivity(s, a.visitorId, 'account_signout', {}));
        addCookie(res, `usess=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax${cookieSecureSuffix(req)}`);
        // Fresh anonymous visitor too, so the next person on this
        // browser doesn't inherit the signed-out portal.
        addCookie(res, `vid=${uid()}; Path=/; HttpOnly; Max-Age=31536000; SameSite=Lax${cookieSecureSuffix(req)}`);
        return sendJson(res, 200, { ok: true });
      }
      if (p === '/api/auth/password' && req.method === 'POST') {
        const body = await readBody(req);
        const pwProblem = portalAuth.passwordProblem(body.newPassword);
        if (pwProblem) return sendJson(res, 400, { ok: false, error: pwProblem });
        const out = await mutate((store) => {
          const a = portalAuth.sessionAccount(store, SECRET, cookies.usess);
          if (!a) return { ok: false, status: 401, error: 'Sign in first.' };
          if (!portalAuth.verifyPassword(a, body.currentPassword)) return { ok: false, status: 400, error: 'Current password is incorrect.' };
          Object.assign(a, portalAuth.newPasswordRecord(body.newPassword));
          a.tokenVersion = (a.tokenVersion || 0) + 1;
          a.changedAt = nowIso();
          logActivity(store, a.visitorId, 'account_password_changed', {});
          return { ok: true, account: { id: a.id, email: a.email, tokenVersion: a.tokenVersion }, visitorId: a.visitorId };
        });
        if (!out.ok) return sendJson(res, out.status || 400, { ok: false, error: out.error });
        setUserCookies(out.account, null); // this session reissued, others revoked
        return sendJson(res, 200, { ok: true });
      }
      if (p === '/api/auth/reset-request' && req.method === 'POST') {
        const body = await readBody(req);
        const store = readStore();
        // Wired but inert without email: no fake "check your inbox"
        // when nothing can send. Same answer for every address.
        if (!featureOn(store, 'emailNotifications') || !smtpReady(store.config)) {
          return sendJson(res, 503, { ok: false, inert: 'smtp', error: `Password reset by email isn't set up on this site yet, so no email was sent. Call or text ${brand(store.config).phone} and we'll help you back in.` });
        }
        const issued = await mutate((s) => {
          const a = portalAuth.accountByEmail(s, body.email);
          if (!a) return null;
          const token = crypto.randomBytes(32).toString('base64url');
          a.resetTokenHash = crypto.createHash('sha256').update(token).digest('hex');
          a.resetExpiresAt = new Date(Date.now() + 3600000).toISOString();
          logActivity(s, a.visitorId, 'account_reset_requested', {});
          return { email: a.email, token };
        });
        if (issued) {
          try {
            await sendMail(store.config.smtp, { to: issued.email, subject: `${brand(store.config).shortName} — reset your portal password`, text: `Someone asked to reset the portal password for this email.\n\nOpen this link within one hour to choose a new password:\n${SITE_URL}/portal?reset=${issued.token}\n\nIf you didn't ask for this, ignore this email — your password hasn't changed.` });
          } catch (e) { console.error('reset email failed:', e.message); }
        }
        return sendJson(res, 200, { ok: true, message: 'If an account uses that email, a reset link is on its way.' });
      }
      if (p === '/api/auth/reset' && req.method === 'POST') {
        const body = await readBody(req);
        const pwProblem = portalAuth.passwordProblem(body.newPassword);
        if (pwProblem) return sendJson(res, 400, { ok: false, error: pwProblem });
        const hash = crypto.createHash('sha256').update(String(body.token || '')).digest('hex');
        const out = await mutate((store) => {
          const a = (store.userAccounts || []).find((x) => x.resetTokenHash && x.resetTokenHash === hash && Date.parse(x.resetExpiresAt || 0) > Date.now());
          if (!a) return { ok: false, status: 400, error: 'That reset link is invalid or has expired.' };
          Object.assign(a, portalAuth.newPasswordRecord(body.newPassword));
          a.tokenVersion = (a.tokenVersion || 0) + 1;
          delete a.resetTokenHash; delete a.resetExpiresAt;
          a.lastSignInAt = nowIso();
          logActivity(store, a.visitorId, 'account_password_reset', {});
          return { ok: true, account: { id: a.id, email: a.email, tokenVersion: a.tokenVersion }, visitorId: a.visitorId };
        });
        if (!out.ok) return sendJson(res, out.status || 400, { ok: false, error: out.error });
        setUserCookies(out.account, out.visitorId);
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 404, { ok: false, error: 'Not found' });
    }
    if (p === '/api/register' && req.method === 'POST') {
      const body = await readBody(req);
      const formPost = /application\/x-www-form-urlencoded/i.test(String(req.headers['content-type'] || ''));
      // Social sign-in is not built; name/email registration stays on.
      // A social method label must never fake an OAuth registration.
      if (/facebook|google|social/i.test(String(body.method || ''))) {
        if (!featureOn(readStore(), 'socialSignIn')) return featureOff(res, 'Social sign-in');
        return sendJson(res, 503, { ok: false, error: 'Social sign-in is not available — register with name and email.' });
      }
      if (!cleanStr(body.name, 120) || !validEmail(body.email)) return sendJson(res, 400, { ok: false, error: 'Name and a valid email address are required' });
      if (body.consent !== true && body.consent !== 'true' && body.consent !== 'on') return formPost
        ? sendHtml(res, 400, '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>One more thing</title></head><body><main><h1>Please check the consent box</h1><p>We need your permission to contact you about this inquiry. <a href="/page/contact">Back to the contact form</a></p></main></body></html>')
        : sendJson(res, 400, { ok: false, error: 'Consent is required' });
      let assignment = null;
      const out = await mutate((store) => {
        let lead = leadForVisitor(store, vid);
        const createdLead = !lead;
        if (!lead) {
          lead = { id: uid(), visitorId: vid, name: cleanStr(body.name, 120), email: cleanStr(body.email, 160), phone: cleanStr(body.phone, 40), method: String(body.method || 'Manual').slice(0, 30), registeredAt: nowIso(), consentAt: nowIso() };
          store.leads[lead.id] = lead;
        } else {
          mergeLeadContact(lead, body, 'Registration');
          noteConsent(lead, body, 'Registration');
        }
        logActivity(store, vid, 'register', { method: lead.method, ref: String(body.ref || '').slice(0, 60) });
        const ownHome = String(body.ownHomeAddress || '').trim().slice(0, 240);
        if (ownHome) { lead.ownHomeAddress = ownHome; lead.tags = Array.from(new Set([...(lead.tags || []), 'seller'])); logActivity(store, vid, 'seller_signals', { address: ownHome }); }
        if (body.ref === 'share') logActivity(store, vid, 'shared_list', { action: 'registered', note: 'Came from a shared list' });
        if (typeof body.ref === 'string' && body.ref.startsWith('lp:')) logActivity(store, vid, 'landing', { action: 'signup', slug: body.ref.slice(3) });
        maybeAutoSaveSearch(store, vid);
        const l = leadForVisitor(store, vid);
        if (l) for (const s of store.savedSearches.filter((x) => x.visitorId === vid)) s.leadId = l.id;
        if (createdLead) assignment = assignLeadInStore(store, lead, { city: body.city || '', source: 'Registration' });
        return { ok: true, lead: { name: lead.name, email: lead.email, phone: lead.phone, method: lead.method } };
      });
      setVid();
      notifyAssignment(assignment);
      fireCrmWebhook('new_lead', vid, { method: out.lead.method });
      touchLead(vid);
      return sendJson(res, 200, out);
    }
    if (p === '/api/register/qualify' && req.method === 'POST') {
      const body = await readBody(req);
      const out = await mutate((store) => {
        const lead = leadForVisitor(store, vid);
        if (!lead) return { ok: false, error: 'Register first' };
        if (body.name) lead.name = String(body.name).slice(0, 120);
        if (body.phone) lead.phone = String(body.phone).slice(0, 40);
        const intent = String(body.intent || '').slice(0, 40);
        const timeline = String(body.timeline || '').slice(0, 40);
        if (intent || timeline) {
          lead.qualification = { intent, timeline, at: nowIso() };
          logActivity(store, vid, 'qualified', { intent, timeline });
          if (/sell/i.test(intent)) { lead.tags = Array.from(new Set([...(lead.tags || []), 'seller'])); }
        }
        return { ok: true, qualification: lead.qualification || null };
      });
      touchLead(vid);
      return sendJson(res, out.ok ? 200 : 400, out);
    }
    if (p === '/api/reaction' && req.method === 'POST') {
      if (!featureOn(readStore(), 'portal')) return featureOff(res, 'Portal');
      const body = await readBody(req);
      const key = cleanStr(body.key, 120);
      const kind = body.kind;
      if (!key || key in Object.prototype || !['fav', 'like', 'dislike', 'hide', 'unhide'].includes(kind)) return sendJson(res, 400, { ok: false, error: 'A listing key and a valid reaction are required' });
      const out = await mutate((store) => {
        const v = getVisitor(store, vid);
        const cur = v.reactions[key] || { fav: false, like: false, dislike: false, hidden: false };
        // Single-select, Oct 29, 2026: only one of fav/like/dislike/
        // hide may be active per listing; selecting one clears the others,
        // and clicking the active one toggles it off (hide included — it was
        // previously one-way true, which could stack with fav/like).
        if (kind === 'fav') { cur.fav = !cur.fav; if (cur.fav) { cur.like = false; cur.dislike = false; cur.hidden = false; } }
        if (kind === 'like') { cur.like = !cur.like; if (cur.like) { cur.fav = false; cur.dislike = false; cur.hidden = false; } }
        if (kind === 'dislike') { cur.dislike = !cur.dislike; if (cur.dislike) { cur.fav = false; cur.like = false; cur.hidden = false; } }
        if (kind === 'hide') { cur.hidden = !cur.hidden; if (cur.hidden) { cur.fav = false; cur.like = false; cur.dislike = false; } }
        if (kind === 'unhide') cur.hidden = false;
        // Store only the fields the portal renders — never the raw
        // client-supplied listing object (unbounded store bloat).
        if (body.listing && typeof body.listing === 'object') {
          const L = body.listing;
          cur.listing = { key, mls: cleanStr(L.mls, 40), address: cleanStr(L.address, 240), city: cleanStr(L.city, 80), zip: cleanStr(L.zip, 10), price: Number(L.price) || 0, beds: Number(L.beds) || null, baths: Number(L.baths) || null, sqft: Number(L.sqft) || null, status: cleanStr(L.status, 40) || 'Active', photo: cleanStr(L.photo, 600), subdivision: cleanStr(L.subdivision, 160), type: cleanStr(L.type, 80) };
        } else if (!cur.listing) cur.listing = null;
        cur.ts = nowIso();
        v.reactions[key] = cur;
        logActivity(store, vid, 'reaction', { key, kind, state: cur, address: (cur.listing || {}).address || '' });
        return { ok: true, state: cur };
      });
      setVid();
      processHotAlert(vid);
      return sendJson(res, 200, out);
    }
    if (p === '/api/portal' && req.method === 'GET') {
      if (!featureOn(readStore(), 'portal')) return featureOff(res, 'Portal');
      const store = readStore();
      const v = store.visitors[vid] || { reactions: {}, activity: [] };
      const viewed = [];
      const seen = new Set();
      for (let i = (v.activity || []).length - 1; i >= 0 && viewed.length < 24; i--) {
        const a = v.activity[i];
        if (a.type === 'view' && a.detail && a.detail.key && !seen.has(a.detail.key) && (!v.viewedClearedAt || String(a.ts) > v.viewedClearedAt)) { seen.add(a.detail.key); viewed.push(a.detail); }
      }
      const lead = leadForVisitor(store, vid);
      const acct = portalAuth.sessionAccount(store, SECRET, cookies.usess);
      return sendJson(res, 200, { reactions: v.reactions || {}, viewed, savedSearches: store.savedSearches.filter((s) => s.visitorId === vid).map(publicSavedSearch),
        profile: lead ? { name: lead.name || '', email: lead.email || '', phone: lead.phone || '', registeredAt: lead.registeredAt || null, method: lead.method || '', qualification: lead.qualification || null, alertPrefs: portalAuth.alertPrefsOf(lead) } : null,
        account: acct ? { email: acct.email, createdAt: acct.createdAt, lastSignInAt: acct.lastSignInAt || null } : null,
        inquiries: (store.inquiries || []).filter((i) => i.visitorId === vid).slice(-20).map((i) => ({ type: i.type, address: i.address || '', message: String(i.message || '').slice(0, 500), ts: i.ts })) });
    }
    if (p === '/api/portal/profile' && req.method === 'POST') {
      if (!featureOn(readStore(), 'portal')) return featureOff(res, 'Portal');
      const body = await readBody(req);
      const out = await mutate((store) => {
        const lead = leadForVisitor(store, vid);
        if (!lead) return { ok: false, status: 401, error: 'Register or sign in first.' };
        const changed = [];
        if (typeof body.name === 'string' && cleanStr(body.name, 120)) { lead.name = cleanStr(body.name, 120); changed.push('name'); }
        if (typeof body.phone === 'string') { lead.phone = cleanStr(body.phone, 40); changed.push('phone'); }
        // Email is the login identity, so it isn't editable here; an
        // unverified change could lock the real owner out.
        if (body.alertPrefs && typeof body.alertPrefs === 'object') {
          const prefs = portalAuth.alertPrefsOf(lead);
          for (const k of Object.keys(prefs)) if (typeof body.alertPrefs[k] === 'boolean') prefs[k] = body.alertPrefs[k];
          lead.alertPrefs = prefs; changed.push('alertPrefs');
        }
        if (body.qualification && typeof body.qualification === 'object') {
          lead.qualification = { intent: cleanStr(body.qualification.intent, 40), timeline: cleanStr(body.qualification.timeline, 40), at: nowIso() };
          changed.push('qualification');
        }
        lead.updatedAt = nowIso();
        logActivity(store, vid, 'profile_updated', { changed, alertPrefs: portalAuth.alertPrefsOf(lead) });
        return { ok: true, profile: { name: lead.name, email: lead.email, phone: lead.phone, alertPrefs: portalAuth.alertPrefsOf(lead), qualification: lead.qualification || null } };
      });
      return sendJson(res, out.ok ? 200 : out.status || 400, out.ok ? out : { ok: false, error: out.error });
    }
    if (p === '/api/portal/clear-viewed' && req.method === 'POST') {
      if (!featureOn(readStore(), 'portal')) return featureOff(res, 'Portal');
      await mutate((store) => { const v = getVisitor(store, vid); v.viewedClearedAt = nowIso(); logActivity(store, vid, 'viewed_cleared', {}); });
      setVid();
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/saved-search' && req.method === 'POST') {
      if (!featureOn(readStore(), 'portal')) return featureOff(res, 'Portal');
      const body = await readBody(req);
      if (!body.criteria || typeof body.criteria !== 'object' || Array.isArray(body.criteria)) return sendJson(res, 400, { ok: false, error: 'Search criteria are required' });
      const out = await mutate((store) => {
        // Save the EXACT criteria from the search page, basic + advanced:
        // previously subdivision and keywords were dropped here, so a
        // saved search could not replay exactly. Advanced fields are
        // stored verbatim; the portal "Run" button replays every field
        // as search-page query params, and alerts.js post-filters on them.
        const cs = (v, max = 120) => cleanStr(v, max);
        const criteria = { city: cs(body.criteria.city, 80), zip: cs(body.criteria.zip, 10), subdivision: Array.isArray(body.criteria.subdivisions) ? body.criteria.subdivisions.map((x) => cs(x, 160)).filter(Boolean).join(', ') : cs(body.criteria.subdivision, 500), subdivisions: subdivisionsLib.normalizeSelection(body.criteria.subdivisions || body.criteria.subdivision), type: cs(body.criteria.type, 80), minPrice: cs(body.criteria.minPrice, 20), maxPrice: cs(body.criteria.maxPrice, 20), beds: cs(body.criteria.beds, 10), baths: cs(body.criteria.baths, 10), features: Array.isArray(body.criteria.features) ? body.criteria.features.map((x) => cs(x, 60)).filter(Boolean).join(',') : cs(body.criteria.features, 500), keywords: cs(body.criteria.keywords, 200), minSqft: cs(body.criteria.minSqft, 20), minYearBuilt: cs(body.criteria.minYearBuilt, 10), maxDom: cs(body.criteria.maxDom, 10), minLotAcres: cs(body.criteria.minLotAcres, 20), priceReduced: (body.criteria.priceReduced === true || body.criteria.priceReduced === '1' || body.criteria.priceReduced === 'true') ? '1' : '', sort: cs(body.criteria.sort, 40) || spark.DEFAULT_SORT };
        const lead = leadForVisitor(store, vid);
        const name = (typeof body.name === 'string' && body.name.trim()) ? body.name.trim().slice(0, 80) : suggestedSavedSearchName(criteria);
        // Dedupe (competitor standard): re-saving identical criteria
        // updates the existing search instead of stacking duplicates.
        const existing = store.savedSearches.find((x) => x.visitorId === vid && JSON.stringify(x.criteria) === JSON.stringify(criteria));
        if (existing) {
          existing.name = name;
          existing.preferredFrequency = preferredFrequency(body.frequency, existing.preferredFrequency);
          existing.frequency = alertFrequency(store, existing.preferredFrequency);
          if (existing.frequency !== 'Off') existing.unsubscribedAt = null;
          if (lead && !existing.leadId) existing.leadId = lead.id;
          logActivity(store, vid, 'saved_search', { criteria, duplicate: true });
          return { ...publicSavedSearch(existing), duplicate: true };
        }
        const s = { id: uid(), visitorId: vid, leadId: lead ? lead.id : null, name, criteria, frequency: alertFrequency(store, body.frequency), preferredFrequency: preferredFrequency(body.frequency), unsubToken: crypto.randomBytes(16).toString('hex'), unsubscribedAt: null, lastSentAt: null, snapshot: {}, lastCheckedAt: null, lastCount: null, previousCount: null, createdAt: nowIso() };
        store.savedSearches.push(s);
        logActivity(store, vid, 'saved_search', { criteria });
        return publicSavedSearch(s);
      });
      setVid();
      processHotAlert(vid);
      return sendJson(res, 200, out);
    }
    if (p.startsWith('/api/saved-search/') && (req.method === 'PATCH' || req.method === 'DELETE' || req.method === 'POST')) {
      if (!featureOn(readStore(), 'portal')) return featureOff(res, 'Portal');
      const parts = p.split('/');
      const id = parts[3];
      const action = parts[4] || '';
      const body = req.method === 'DELETE' ? {} : await readBody(req);
      const out = await mutate((store) => {
        const idx = store.savedSearches.findIndex((s) => s.id === id && s.visitorId === vid);
        if (idx < 0) return { ok: false };
        const s = store.savedSearches[idx];
        if (req.method === 'DELETE') { logActivity(store, vid, 'saved_search_deleted', { name: s.name || '', criteria: s.criteria }); store.savedSearches.splice(idx, 1); return { ok: true }; }
        if (action === 'resume') { s.preferredFrequency = preferredFrequency(body.frequency, s.preferredFrequency); s.frequency = alertFrequency(store, s.preferredFrequency); if (s.frequency !== 'Off') s.unsubscribedAt = null; logActivity(store, vid, 'alerts_resumed', { criteria: s.criteria }); return { ok: true, savedSearch: publicSavedSearch(s) }; }
        // Portal live-count check: record total + when, so the next
        // visit can show an honest "+N since last check" (count only,
        // from one page-sized search query client-side).
        if (action === 'run') { const n = Number(body.count); if (!Number.isInteger(n) || n < 0 || n > 1000000) return { ok: false, badCount: true }; s.previousCount = typeof s.lastCount === 'number' ? s.lastCount : null; s.lastCount = n; s.lastCheckedAt = nowIso(); logActivity(store, vid, 'saved_search_run', { name: s.name || '', criteria: s.criteria, total: n }); return { ok: true, savedSearch: publicSavedSearch(s) }; }
        if (ALERT_FREQUENCIES.includes(body.frequency)) { s.preferredFrequency = body.frequency; s.frequency = alertFrequency(store, body.frequency); if (s.frequency !== 'Off') s.unsubscribedAt = null; }
        // Rename (queue 4): PATCH {name} sets the display name; an empty
        // string clears it back to the criteria-summary default.
        if (typeof body.name === 'string') s.name = body.name.trim().slice(0, 80);
        logActivity(store, vid, 'saved_search_updated', { name: s.name || '', criteria: s.criteria, frequency: s.frequency, preferredFrequency: s.preferredFrequency });
        return { ok: true, savedSearch: publicSavedSearch(s) };
      });
      return sendJson(res, out.ok ? 200 : out.badCount ? 400 : 404, out);
    }
    if (p === '/api/inquiry' && req.method === 'POST') {
      const body = await readBody(req);
      if (!cleanStr(body.name, 120) || !validEmail(body.email)) return sendJson(res, 400, { ok: false, error: 'Name and a valid email address are required' });
      let assignment = null;
      const out = await mutate((store) => {
        let lead = leadForVisitor(store, vid);
        let createdLead = false;
        // An inquiry always creates the lead (Dec 19, 2026, audit issue
        // 5). It used to depend on distribution being on, so a person
        // who asked about a home could be missing from Leads entirely
        // and still blocked by the registration gate. Distribution now
        // only decides assignment, like the contact form.
        if (!lead) {
          lead = { id: uid(), visitorId: vid, name: String(body.name || '').slice(0, 120), email: String(body.email || '').slice(0, 160), phone: String(body.phone || '').slice(0, 40), method: body.type === 'showing' ? 'Showing request' : 'Listing inquiry', registeredAt: nowIso() };
          store.leads[lead.id] = lead;
          createdLead = true;
          logActivity(store, vid, 'register', { method: lead.method });
          maybeAutoSaveSearch(store, vid);
        } else mergeLeadContact(lead, body, 'Listing inquiry');
        noteConsent(lead, body, 'Listing inquiry');
        const inq = { id: uid(), visitorId: vid, leadId: lead ? lead.id : null, type: String(body.type || 'info').slice(0, 30), listingKey: cleanStr(body.listingKey, 120), address: cleanStr(body.address, 240), city: cleanStr(body.city, 80), mls: cleanStr(body.mls, 40), price: Number(body.price) || null, name: cleanStr(body.name, 120) || lead.name, email: cleanStr(body.email, 160) || lead.email, phone: cleanStr(body.phone, 40) || lead.phone, message: cleanStr(body.message, 4000), date: cleanStr(body.date, 40), timeOfDay: cleanStr(body.timeOfDay, 40), ts: nowIso() };
        store.inquiries.push(inq);
        logActivity(store, vid, inq.type === 'showing' ? 'showing' : 'inquiry', { address: inq.address, city: inq.city, type: inq.type, listingKey: inq.listingKey, mls: inq.mls, message: String(inq.message || '').slice(0, 1000), date: inq.date, timeOfDay: inq.timeOfDay, price: Number(body.price) || undefined });
        if (createdLead && lead) assignment = assignLeadInStore(store, lead, { city: inq.city, address: inq.address, property: inq.address, price: Number(body.price) || 0, source: inq.type === 'showing' ? 'Showing request' : 'Listing inquiry' });
        return { ok: true };
      });
      setVid();
      notifyAssignment(assignment);
      fireCrmWebhook('inquiry', vid, { inquiryType: String(body.type || 'info'), address: String(body.address || ''), city: String(body.city || '') });
      touchLead(vid);
      return sendJson(res, 200, out);
    }
    // Contact form processing, Oct 29, 2026 (the owner: a real form is expected,
    // and form processing is needed). Mirrors /api/inquiry: validate,
    // trim/limit, store in store.inquiries with type 'contact', attach or
    // create a lead for the visitor, log activity. NO email is sent here:
    // the Render test site has no live SMTP configured, and the owner's
    // Gmail-approval rule requires his approval in Gmail before anything
    // sends in his name. Submissions surface in the admin Leads view
    // (same store as inquiries); email notification, if ever wanted, is a
    // separate owner-approved step and is NOT wired now.
    if (p === '/api/contact' && req.method === 'POST') {
      if (!featureOn(readStore(), 'contactForm')) return featureOff(res, 'Contact form');
      const body = await readBody(req);
      const formPost = /application\/x-www-form-urlencoded/i.test(String(req.headers['content-type'] || ''));
      const firstName = String(body.firstName || '').trim();
      const lastName = String(body.lastName || '').trim();
      const email = String(body.email || '').trim();
      const phone = String(body.phone || '').trim();
      const message = String(body.message || '').trim();
      const contactBad = (msg) => formPost
        ? sendHtml(res, 400, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Check the form</title></head><body><main><h1>${msg}</h1><p><a href="/page/contact">Back to the contact form</a></p></main></body></html>`)
        : sendJson(res, 400, { ok: false, error: msg });
      if (!firstName || !email || !message) return contactBad('First name, email, and message are required');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return contactBad('A valid email address is required');
      if (body.consent !== true && body.consent !== 'true' && body.consent !== 'on') return formPost
        ? sendHtml(res, 400, '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>One more thing</title></head><body><main><h1>Please check the consent box</h1><p>We need your permission to contact you about this inquiry. <a href="/page/contact">Back to the contact form</a></p></main></body></html>')
        : sendJson(res, 400, { ok: false, error: 'Consent is required' });
      let assignment = null;
      const out = await mutate((store) => {
        let lead = leadForVisitor(store, vid);
        const createdLead = !lead;
        if (!lead) {
          lead = { id: uid(), visitorId: vid, name: [firstName, lastName].filter(Boolean).join(' ').slice(0, 120), email: email.slice(0, 160), phone: phone.slice(0, 40), method: 'Contact form', registeredAt: nowIso(), consentAt: nowIso() };
          store.leads[lead.id] = lead;
          logActivity(store, vid, 'register', { method: 'Contact form' });
          maybeAutoSaveSearch(store, vid);
        } else {
          mergeLeadContact(lead, { name: [firstName, lastName].filter(Boolean).join(' '), email, phone }, 'Contact form');
          noteConsent(lead, body, 'Contact form');
        }
        const inq = { id: uid(), visitorId: vid, leadId: lead ? lead.id : null, type: 'contact', firstName: firstName.slice(0, 120), lastName: lastName.slice(0, 120), name: [firstName, lastName].filter(Boolean).join(' ').slice(0, 120), email: email.slice(0, 160), phone: phone.slice(0, 40), message: message.slice(0, 4000), consent: true, ts: nowIso() };
        store.inquiries.push(inq);
        logActivity(store, vid, 'contact', { name: inq.name, email: inq.email, phone: inq.phone, message: inq.message.slice(0, 1000) });
        if (createdLead) assignment = assignLeadInStore(store, lead, { city: body.city || '', source: 'Contact form' });
        return { ok: true };
      });
      setVid();
      notifyAssignment(assignment);
      touchLead(vid);
      if (formPost) return sendHtml(res, 200, '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Message received</title></head><body style="font-family:system-ui,sans-serif;margin:0;background:#f7f6f2;color:#123"><main style="max-width:640px;margin:48px auto;padding:28px;background:#fff;border:1px solid #dbe5e3;border-radius:12px"><h1 style="color:#14505c">Thank you — your message was received.</h1><p>An agent will follow up. If it is urgent, call or text us any time.</p><p><a href="/">Back to the home page</a> · <a href="/search">Search homes</a></p></main></body></html>');
      return sendJson(res, 200, out);
    }
    if (p === '/api/chat' && req.method === 'POST') {
      if (!featureOn(readStore(), 'joyChat')) return featureOff(res, 'Marina chat');
      const body = await readBody(req);
      let assignment = null;
      const out = await mutate((store) => {
        let lead = leadForVisitor(store, vid);
        let created = false;
        if (!lead && body.capture && cleanStr(body.capture.name, 120) && (validEmail(body.capture.email) || cleanStr(body.capture.phone, 40))) {
          lead = { id: uid(), visitorId: vid, name: String(body.capture.name || '').slice(0, 120), email: String(body.capture.email || '').slice(0, 160), phone: String(body.capture.phone || '').slice(0, 40), method: 'Chat', registeredAt: nowIso() };
          store.leads[lead.id] = lead;
          created = true;
          logActivity(store, vid, 'register', { method: 'Chat' });
          maybeAutoSaveSearch(store, vid);
        }
        if (lead && !created && body.capture && typeof body.capture === 'object') mergeLeadContact(lead, body.capture, 'Marina chat');
        const inq = { id: uid(), visitorId: vid, leadId: lead ? lead.id : null, type: body.branch === 'precision' ? 'precision' : 'chat', branch: String(body.branch || ''), answers: body.answers || {}, message: String(body.message || '').slice(0, 4000), name: lead ? lead.name : '', email: lead ? lead.email : '', phone: lead ? lead.phone : '', ts: nowIso() };
        store.inquiries.push(inq);
        logActivity(store, vid, 'chat', { branch: inq.branch, answers: inq.answers });
        if (created && lead) assignment = assignLeadInStore(store, lead, { city: (body.answers && body.answers.city) || body.city || '', source: 'Chat' });
        return { ok: true, createdLead: created };
      });
      setVid();
      notifyAssignment(assignment);
      touchLead(vid);
      return sendJson(res, 200, out);
    }

    // ---- AI assistant: ask + done-for-you request ----
    if (p === '/api/assistant/ask' && req.method === 'POST') {
      if (!featureOn(readStore(), 'joyChat')) return featureOff(res, 'Marina chat');
      const body = await readBody(req);
      const textIn = String(body.text || '');
      // NO AI / LLM decipher anywhere in the search + Marina workflow (the owner,
      // Oct 27, 2026, hard rule): the deterministic rules parser runs, and
      // the answer always carries the pill tree — typed text that cannot
      // be read by the rules gets the pill tree as the way to search,
      // never an LLM guess. parseCriteriaWithAi is never called here (or
      // from any other search/Joy handler); see
      // docs/no-ai-search-2026-10-27.md.
      let parsed = assistant.parseIntent(textIn);
      let mlsListing = null;
      if (parsed.intent === 'mls') { try { mlsListing = await spark.getByMls(parsed.mls); } catch { mlsListing = null; } }
      const store0 = readStore();
      const answer = buildAssistantAnswer(store0, parsed, body.context || {}, mlsListing);
      const out = await mutate((store) => {
        const lead = leadForVisitor(store, vid);
        logActivity(store, vid, 'chat_assistant', { intent: answer.intent, label: answer.link ? answer.link.label : '', url: answer.link ? answer.link.url : '', text: textIn.slice(0, 300) });
        let alertsCreated = false;
        if (parsed.intent === 'alerts' && lead) {
          const c = answer.criteria || {};
          const criteria = { city: c.city || '', zip: c.zip || '', minPrice: c.minPrice || '', maxPrice: c.maxPrice || '', beds: c.beds || '', baths: c.baths || '', features: (c.features || []).join(','), sort: spark.DEFAULT_SORT };
          const dup = store.savedSearches.some((s) => s.visitorId === vid && JSON.stringify(s.criteria) === JSON.stringify(criteria));
          if (!dup) {
            store.savedSearches.push({ id: uid(), visitorId: vid, leadId: lead.id, criteria, frequency: alertFrequency(store), unsubToken: crypto.randomBytes(16).toString('hex'), unsubscribedAt: null, lastSentAt: null, snapshot: {}, createdAt: nowIso() });
            logActivity(store, vid, 'saved_search', { via: 'assistant', criteria });
            alertsCreated = true;
          }
        }
        return { alertsCreated };
      });
      setVid();
      return sendJson(res, 200, Object.assign({}, answer, out));
    }
    // ---- Marina pill-tree final search: execute + report, then navigate ----
    // The client navigates to seeAllUrl on success, so the homes show on
    // the Precision Search page itself. Execution is one page-sized probe
    // (top 24, low→high default, for-sale PBC only via the shared search
    // path); on a feed error (incl. 429) nothing is logged as executed and
    // the client still offers the search-page link. Listing keys only are
    // logged — never a cached listing copy.
    if (p === '/api/assistant/joy-search' && req.method === 'POST') {
      if (!featureOn(readStore(), 'joyChat')) return featureOff(res, 'Marina chat');
      const body = await readBody(req);
      const criteria = sanitizeJoyCriteria(body.criteria || {});
      if (!assistant.hasCriteria(criteria)) {
        setVid();
        return sendJson(res, 400, { ok: false, error: 'No search criteria — pick a choice first.', tree: true, treeBranches: assistant.JOY_TREE_BRANCHES, pills: assistant.JOY_PILLS });
      }
      const seeAllUrl = assistant.precisionSearchUrl(criteria);
      let result;
      try { result = await executeJoySearch(criteria); }
      catch (e) {
        console.error('Marina search feed failed:', e.message);
        setVid();
        return sendJson(res, 200, { ok: false, feedError: true, error: 'The live feed is unavailable right now — try again shortly.', criteria, label: assistant.criteriaLabel(criteria), seeAllUrl });
      }
      await mutate((store) => logActivity(store, vid, 'joy_search', { via: 'joy-pill-tree', criteria, resultCount: result.total, listingKeys: result.rows.map((r) => r.key), seeAllUrl }));
      setVid();
      return sendJson(res, 200, { ok: true, logged: true, criteria, label: assistant.criteriaLabel(criteria), results: result.rows, total: result.total, seeAllUrl });
    }
    // ---- Marina AI helper status: WIRED DORMANT ----
    // The "Speak to Marina, the AI helper" chat entry is wired but dormant.
    // It becomes live only when ALL three are true: (1) a real Meta Model
    // API key is hooked up server-side only (in .env / Configuration,
    // never in chat/repo), (2) AI is switched on in Configuration, and
    // (3) the owner explicitly lifts the standing no-AI rule.
    // There is no config flag that flips (3) on its own: lifting requires
    // the owner's explicit instruction, at which point this gate is updated.
    // Until then this endpoint always answers dormant/ready:false, makes
    // zero LLM calls, returns no key or key state, and the client shows
    // the not-switched-on message with Choices / Talk-to-a-human offers.
    if (p === '/api/assistant/joy-ai-status' && req.method === 'GET') {
      setVid();
      return sendJson(res, 200, { ok: true, dormant: true, ready: false, aiHelper: 'not switched on', message: "Marina, the AI helper, isn't switched on, so typed questions aren't read by a computer. Tap Choices to search with buttons, or ask for a person.", offers: ['choices', 'human'] });
    }
    if (p === '/api/assistant/request' && req.method === 'POST') {
      if (!featureOn(readStore(), 'joyChat')) return featureOff(res, 'Marina chat');
      const body = await readBody(req);
      let assignment = null;
      const out = await mutate((store) => {
        let lead = leadForVisitor(store, vid);
        let createdLead = false;
        if (!lead && body.capture && cleanStr(body.capture.name, 120) && (validEmail(body.capture.email) || cleanStr(body.capture.phone, 40))) {
          lead = { id: uid(), visitorId: vid, name: String(body.capture.name || '').slice(0, 120), email: String(body.capture.email || '').slice(0, 160), phone: String(body.capture.phone || '').slice(0, 40), method: 'Assistant', registeredAt: nowIso() };
          store.leads[lead.id] = lead;
          createdLead = true;
          logActivity(store, vid, 'register', { method: 'Assistant' });
          maybeAutoSaveSearch(store, vid);
        }
        if (lead) for (const s of store.savedSearches.filter((x) => x.visitorId === vid)) s.leadId = lead.id;
        if (lead && !createdLead && body.capture && typeof body.capture === 'object') mergeLeadContact(lead, body.capture, 'Marina request');
        const inq = { id: uid(), visitorId: vid, leadId: lead ? lead.id : null, type: 'assistant_request', kind: String(body.kind || 'search').slice(0, 30), criteria: body.criteria || {}, label: String(body.label || '').slice(0, 300), url: String(body.url || '').slice(0, 500), listingKey: body.listingKey || '', address: body.address || '', name: lead ? lead.name : '', email: lead ? lead.email : '', phone: lead ? lead.phone : '', ts: nowIso() };
        store.inquiries.push(inq);
        logActivity(store, vid, 'assistant_request', { kind: inq.kind, label: inq.label, url: inq.url });
        let alertsCreated = false;
        if (inq.kind === 'alerts') {
          const c = body.criteria || {};
          const criteria = { city: c.city || '', zip: c.zip || '', minPrice: c.minPrice || '', maxPrice: c.maxPrice || '', beds: c.beds || '', baths: c.baths || '', features: (c.features || []).join(','), sort: spark.DEFAULT_SORT };
          const dup = store.savedSearches.some((s) => s.visitorId === vid && JSON.stringify(s.criteria) === JSON.stringify(criteria));
          if (!dup) { store.savedSearches.push({ id: uid(), visitorId: vid, leadId: lead ? lead.id : null, criteria, frequency: alertFrequency(store), unsubToken: crypto.randomBytes(16).toString('hex'), unsubscribedAt: null, lastSentAt: null, snapshot: {}, createdAt: nowIso() }); logActivity(store, vid, 'saved_search', { via: 'assistant', criteria }); alertsCreated = true; }
        }
        if (createdLead && lead) assignment = assignLeadInStore(store, lead, { city: (body.criteria && body.criteria.city) || '', address: body.address || '', property: body.address || '', source: 'Assistant request' });
        return { ok: true, createdLead, alertsCreated };
      });
      setVid();
      notifyAssignment(assignment);
      touchLead(vid);
      return sendJson(res, 200, out);
    }

    // ---- home-page AI search bar: DISABLED ----
    // HARD RULE: everything in the search + Marina workflow must be structured
    // pills / structured form choices — no AI / LLM parsing anywhere in it
    // for now. The former /api/ai/parse endpoint (home "Ask AI" bar) is
    // therefore disabled: it never calls parseCriteriaWithAi, never falls
    // back to a rules parse, and never logs an ai_assist. A visitor who
    // types something gets the pill tree in Marina or the structured filters
    // on Precision Search, never an LLM guess. lib/ai.js is retained only
    // for non-search admin uses (content drafting / connection test) and
    // is NOT invoked from any search or Marina path. Re-enable this endpoint
    // only on the owner's explicit lift of the rule — see
    // docs/no-ai-search-2026-10-27.md.
    if (p === '/api/ai/parse' && req.method === 'POST') {
      setVid();
      return sendJson(res, 410, { ok: false, disabled: true, tree: true, searchUrl: '/search', error: 'AI/LLM search parsing is disabled — use the pill tree in Marina or the structured filters on Precision Search.' });
    }

    // ---- live chat (visitor) ----
    if (p === '/api/chat/start' && req.method === 'POST') {
      if (!featureOn(readStore(), 'liveChat')) return featureOff(res, 'Live chat');
      const body = await readBody(req);
      let assignment = null;
      const out = await mutate((store) => {
        let lead = leadForVisitor(store, vid);
        let createdLead = false;
        if (!lead && (body.name || body.phone)) {
          lead = { id: uid(), visitorId: vid, name: String(body.name || '').slice(0, 120), email: '', phone: String(body.phone || '').slice(0, 40), method: 'Chat', registeredAt: nowIso() };
          store.leads[lead.id] = lead;
          createdLead = true;
          logActivity(store, vid, 'register', { method: 'Chat' });
          maybeAutoSaveSearch(store, vid);
        } else if (lead) {
          mergeLeadContact(lead, body, 'Live chat');
        }
        if (lead) for (const s of store.savedSearches.filter((x) => x.visitorId === vid)) s.leadId = lead.id;
        let chat = findOpenChat(store, vid);
        if (!chat) {
          chat = {
            id: uid(), visitorId: vid, leadId: lead ? lead.id : null,
            name: lead ? lead.name : String(body.name || '').slice(0, 120),
            phone: lead ? lead.phone : String(body.phone || '').slice(0, 40),
            status: 'waiting', createdAt: nowIso(), updatedAt: nowIso(), agentUnread: 0, visitorUnread: 0, fallbackSent: false,
            messages: [{ from: 'system', text: `You're connected with ${brand(store.config).shortName} — an agent will be right with you. While you wait, tell us which 55+ community or city you have in mind.`, at: nowIso() }]
          };
          store.chats.push(chat);
          logActivity(store, vid, 'live_chat', { action: 'started', chatId: chat.id });
        } else if (lead) {
          chat.leadId = lead.id;
          if (lead.name) chat.name = lead.name;
          if (lead.phone) chat.phone = lead.phone;
        }
        if (createdLead && lead) assignment = assignLeadInStore(store, lead, { city: body.city || '', source: 'Live chat' });
        return { ok: true, chatId: chat.id, status: chat.status, createdLead, messages: chat.messages.map(publicChatMessage), total: chat.messages.length };
      });
      setVid();
      notifyAssignment(assignment);
      touchLead(vid);
      return sendJson(res, 200, out);
    }
    if (p === '/api/chat/visitor-message' && req.method === 'POST') {
      if (!featureOn(readStore(), 'liveChat')) return featureOff(res, 'Live chat');
      const body = await readBody(req);
      const text = String(body.text || '').trim().slice(0, 2000);
      if (!text) return sendJson(res, 400, { ok: false, error: 'Empty message' });
      // While the thread is WAITING (no agent reply yet), the assistant may
      // answer basic questions / serve links. Once an agent replies (open),
      // the assistant goes silent — enforced here by the status check.
      const pre = readStore();
      const preChat = (pre.chats || []).find((c) => c.id === body.id);
      let assistantMsg = null;
      let assistantLog = null;
      // NO AI decipher in chat either: rules only.
      // A typed search in-thread is executed + logged, then linked to the
      // Precision Search page (plain-text thread has no pill UI; the pill
      // tree lives in the Marina panel).
      let joySearchLog = null;
      if (preChat && preChat.visitorId === vid && preChat.status === 'waiting') {
        let parsed = assistant.parseIntent(text);
        if (parsed.intent !== 'none') {
          let mlsListing = null;
          if (parsed.intent === 'mls') { try { mlsListing = await spark.getByMls(parsed.mls); } catch { mlsListing = null; } }
          const ans = buildAssistantAnswer(pre, parsed, {}, mlsListing);
          if (parsed.intent === 'search' && assistant.hasCriteria(parsed.criteria)) {
            try {
              const exec = await executeJoySearch(parsed.criteria);
              joySearchLog = { via: 'joy-in-thread', criteria: parsed.criteria, resultCount: exec.total, listingKeys: exec.rows.map((r) => r.key), seeAllUrl: assistant.precisionSearchUrl(parsed.criteria) };
              assistantMsg = `Found ${exec.total} homes for ${assistant.criteriaLabel(parsed.criteria)} — see them here: ${assistant.precisionSearchUrl(parsed.criteria)}`;
            } catch (e) { assistantMsg = ans.reply + (ans.link ? ` ${ans.link.label}: ${ans.link.url}` : ''); }
          } else if (parsed.intent === 'search') {
            assistantMsg = "Tap the choices in the Marina panel (type, city, price, beds, features), then See homes to go straight to those homes.";
          } else {
            assistantMsg = ans.reply + (ans.link ? ` ${ans.link.label}: ${ans.link.url}` : '');
          }
          assistantLog = { intent: ans.intent, label: ans.link ? ans.link.label : '', url: ans.link ? ans.link.url : '' };
        }
      }
      const out = await mutate((store) => {
        const chat = (store.chats || []).find((c) => c.id === body.id);
        if (!chat || chat.visitorId !== vid) return { ok: false, error: 'Chat not found' };
        if (chat.status === 'closed') return { ok: false, error: 'This chat is closed' };
        chat.messages.push({ from: 'visitor', text, at: nowIso() });
        chat.agentUnread = (chat.agentUnread || 0) + 1;
        chat.updatedAt = nowIso();
        let assistantIndex = -1;
        if (assistantMsg && chat.status === 'waiting') {
          chat.messages.push({ from: 'assistant', text: assistantMsg, at: nowIso() });
          chat.visitorUnread = (chat.visitorUnread || 0) + 1;
          assistantIndex = chat.messages.length - 1;
          logActivity(store, vid, 'chat_assistant', Object.assign({ inThread: true, chatId: chat.id }, assistantLog || {}));
          if (joySearchLog) logActivity(store, vid, 'joy_search', joySearchLog);
        }
        return { ok: true, index: chat.messages.length - 1, assistantIndex };
      });
      return sendJson(res, out.ok ? 200 : 404, out);
    }
    if (p === '/api/chat/thread' && req.method === 'GET') {
      if (!featureOn(readStore(), 'liveChat')) return featureOff(res, 'Live chat');
      const id = u.searchParams.get('id') || '';
      const since = Number(u.searchParams.get('since'));
      const sinceIdx = Number.isFinite(since) ? since : -1;
      await applyChatFallbacks();
      const out = await mutate((store) => {
        const chat = (store.chats || []).find((c) => c.id === id);
        if (!chat || chat.visitorId !== vid) return { ok: false };
        chat.visitorUnread = 0;
        return { ok: true, status: chat.status, messages: chat.messages.map(publicChatMessage).filter((m) => m.i > sinceIdx), total: chat.messages.length };
      });
      return sendJson(res, out.ok ? 200 : 404, out);
    }

    // ---- seller funnel: instant ballpark from live SALE comps ----
    if (p === '/api/seller/estimate' && req.method === 'POST') {
      if (!featureOn(readStore(), 'sellerEstimate')) return featureOff(res, 'Seller estimate');
      const body = await readBody(req);
      const city = String(body.city || '').slice(0, 80);
      const zip = String(body.zip || '').slice(0, 5);
      const beds = body.beds ? Number(body.beds) : '';
      const sqft = body.sqft ? Number(body.sqft) : 0;
      if (!city && !/^\d{5}$/.test(zip)) return sendJson(res, 400, { ok: false, error: 'City or ZIP is needed for an estimate' });
      await mutate((s2) => logActivity(s2, vid, 'seller_estimate', { city, zip, beds: beds || undefined, sqft: sqft || undefined }));
      let comps = [];
      try { comps = await spark.searchSaleComps({ city, zip, beds }); } catch { comps = []; }
      if (comps.length < 3 && zip && city) { try { const alt = await spark.searchSaleComps({ city: '', zip, beds }); if (alt.length > comps.length) comps = alt; } catch { /* keep first set */ } }
      const usable = comps.filter((c) => c.price > 0);
      if (usable.length < 3) return sendJson(res, 200, { ok: false, reason: 'not-enough-comps', compCount: usable.length });
      let mid;
      const ppsf = usable.filter((c) => c.sqft > 0).map((c) => c.price / c.sqft).sort((a, b) => a - b);
      if (sqft > 0 && ppsf.length >= 3) {
        mid = sqft * ppsf[Math.floor((ppsf.length - 1) / 2)];
      } else {
        const prices = usable.map((c) => c.price).sort((a, b) => a - b);
        mid = prices[Math.floor((prices.length - 1) / 2)];
      }
      const round1k = (n) => Math.round(n / 1000) * 1000;
      return sendJson(res, 200, { ok: true, low: round1k(mid * 0.9), high: round1k(mid * 1.1), compCount: usable.length, basis: sqft > 0 && ppsf.length >= 3 ? 'per-sqft' : 'median-price', label: 'Rough estimate from current listings — not an appraisal' });
    }
    if (p === '/api/seller/submit' && req.method === 'POST') {
      const body = await readBody(req);
      // The static selling page posts ordinary form encoding with flat
      // fields, so a visitor without JavaScript still reaches an agent.
      const formPost = /application\/x-www-form-urlencoded/i.test(String(req.headers['content-type'] || ''));
      if (formPost && !body.capture) body.capture = { name: body.name, email: body.email, phone: body.phone };
      const capture = (body.capture && typeof body.capture === 'object') ? body.capture : {};
      if (!cleanStr(capture.name, 120) || !validEmail(capture.email)) return formPost
        ? sendHtml(res, 400, '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Check the form</title></head><body><main><h1>Please enter your name and a valid email</h1><p>An agent needs both to verify your home value. <a href="/page/selling">Back to the selling page</a></p></main></body></html>')
        : sendJson(res, 400, { ok: false, error: 'Name and a valid email address are required' });
      let assignment = null;
      const out = await mutate((store) => {
        let lead = leadForVisitor(store, vid);
        let createdLead = false;
        if (!lead && body.capture && cleanStr(body.capture.name, 120) && (validEmail(body.capture.email) || cleanStr(body.capture.phone, 40))) {
          lead = { id: uid(), visitorId: vid, name: String(body.capture.name || '').slice(0, 120), email: String(body.capture.email || '').slice(0, 160), phone: String(body.capture.phone || '').slice(0, 40), method: 'Seller funnel', registeredAt: nowIso() };
          store.leads[lead.id] = lead;
          createdLead = true;
          logActivity(store, vid, 'register', { method: 'Seller funnel' });
          maybeAutoSaveSearch(store, vid);
        }
        if (lead) {
          mergeLeadContact(lead, capture, 'Home value request');
          noteConsent(lead, body, 'Home value request');
          // The home someone wants valued is the home they own.
          if (!lead.ownHomeAddress && cleanStr(body.address, 200)) lead.ownHomeAddress = [cleanStr(body.address, 200), cleanStr(body.city, 80), cleanStr(body.zip, 5)].filter(Boolean).join(', ');
          lead.tags = Array.from(new Set([...(lead.tags || []), 'seller']));
        }
        const est = body.estimate || {};
        const inq = { id: uid(), visitorId: vid, leadId: lead ? lead.id : null, type: 'home_value', address: String(body.address || '').slice(0, 200), city: String(body.city || '').slice(0, 80), zip: String(body.zip || '').slice(0, 5), beds: body.beds || '', baths: body.baths || '', sqft: body.sqft || '', condition: String(body.condition || '').slice(0, 40), estimateLow: est.low || null, estimateHigh: est.high || null, compCount: est.compCount || null, name: lead ? lead.name : '', email: lead ? lead.email : '', phone: lead ? lead.phone : '', ts: nowIso() };
        store.inquiries.push(inq);
        logActivity(store, vid, 'home_value', { address: inq.address, city: inq.city, zip: inq.zip, low: inq.estimateLow, high: inq.estimateHigh, compCount: inq.compCount, condition: inq.condition });
        if (createdLead && lead) assignment = assignLeadInStore(store, lead, { city: inq.city, address: inq.address, property: inq.address, source: 'Home-value request' });
        return { ok: true, createdLead };
      });
      setVid();
      notifyAssignment(assignment);
      touchLead(vid);
      if (formPost) return sendHtml(res, 200, '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Request received</title></head><body style="font-family:system-ui,sans-serif;margin:0;background:#f7f6f2;color:#123"><main style="max-width:640px;margin:48px auto;padding:28px;background:#fff;border:1px solid #dbe5e3;border-radius:12px"><h1 style="color:#14505c">Thank you — your request was received.</h1><p>An agent will look at your home and the recent sales around it, then get back to you with a number you can price with.</p><p><a href="/">Back to the home page</a> · <a href="/search">Search homes</a></p></main></body></html>');
      return sendJson(res, 200, out);
    }

    // ---- market reports (8 cities, cached several hours) ----
    if (p.startsWith('/api/market/') && req.method === 'GET') {
      const slug = decodeURIComponent(p.slice('/api/market/'.length));
      const data = await getMarket(slug);
      if (!data) return sendJson(res, 404, { error: 'Unknown market' });
      return sendJson(res, 200, data);
    }

    // ---- blog (general information only — never listings, never a feed) ----
    if (p.startsWith('/api/blog/') && req.method === 'GET') {
      if (!featureOn(readStore(), 'blog')) return featureOff(res, 'Blog');
      const slug = decodeURIComponent(p.slice('/api/blog/'.length));
      const store = readStore();
      const post = (store.blogPosts || []).find((x) => x.slug === slug && x.published !== false);
      if (!post) return sendJson(res, 404, { error: 'Unknown blog post' });
      await mutate((s2) => logActivity(s2, vid, 'blog_view', { slug: post.slug, label: post.title || '', category: post.category || '' }));
      return sendJson(res, 200, { post: { slug: post.slug, title: post.title || '', category: post.category || '', date: post.date || '', body: post.body || '' } });
    }

    // ---- share + compare ----
    if (p === '/api/share' && req.method === 'POST') {
      if (!featureOn(readStore(), 'portal')) return featureOff(res, 'Portal');
      const body = await readBody(req);
      const listings = Array.isArray(body.listings) ? body.listings.slice(0, 12).map((l) => ({ key: String(l.key || ''), mls: String(l.mls || ''), address: String(l.address || ''), city: String(l.city || ''), zip: String(l.zip || ''), price: Number(l.price) || 0, beds: l.beds ?? null, baths: l.baths ?? null, sqft: l.sqft ?? null, status: String(l.status || 'Active'), photo: String(l.photo || '') })) : [];
      if (!listings.length) return sendJson(res, 400, { ok: false, error: 'Nothing to share' });
      const out = await mutate((store) => {
        const tokenStr = crypto.randomBytes(9).toString('hex');
        store.shares.push({ id: tokenStr, visitorId: vid, listings, createdAt: nowIso() });
        if (store.shares.length > 500) store.shares = store.shares.slice(-500);
        logActivity(store, vid, 'shared_list', { action: 'created', count: listings.length });
        return { ok: true, token: tokenStr, url: '/share/' + tokenStr };
      });
      return sendJson(res, 200, out);
    }
    if (p.startsWith('/api/share/') && req.method === 'GET') {
      if (!featureOn(readStore(), 'portal')) return featureOff(res, 'Portal');
      const tokenStr = decodeURIComponent(p.slice('/api/share/'.length));
      const store = readStore();
      const share = (store.shares || []).find((s) => s.id === tokenStr);
      if (!share) return sendJson(res, 404, { error: 'Shared list not found' });
      await mutate((s2) => logActivity(s2, vid, 'shared_list', { action: 'viewed', count: (share.listings || []).length, keys: (share.listings || []).map((l) => l.key) }));
      return sendJson(res, 200, { listings: share.listings, createdAt: share.createdAt });
    }

    // ---- campaign landing pages ----
    if (p.startsWith('/api/lp/') && req.method === 'GET') {
      const slug = decodeURIComponent(p.slice('/api/lp/'.length));
      const store = readStore();
      const lp = (store.landingPages || []).find((x) => x.slug === slug);
      if (!lp) return sendJson(res, 404, { error: 'Landing page not found' });
      await mutate((s2) => logActivity(s2, vid, 'landing', { action: 'view', slug }));
      return sendJson(res, 200, { slug: lp.slug, headline: lp.headline, subtext: lp.subtext, criteria: lp.criteria });
    }

    // ---- open house RSVP ----
    if (p === '/api/open-house/rsvp' && req.method === 'POST') {
      if (!featureOn(readStore(), 'openHouses')) return featureOff(res, 'Open houses');
      const body = await readBody(req);
      if (!cleanStr(body.name, 120) || (!cleanStr(body.phone, 40) && !validEmail(body.email))) return sendJson(res, 400, { ok: false, error: 'Name and a phone number or valid email are required' });
      if (cleanStr(body.email, 160) && !validEmail(body.email)) return sendJson(res, 400, { ok: false, error: 'A valid email address is required' });
      let assignment = null;
      const out = await mutate((store) => {
        let lead = leadForVisitor(store, vid);
        let createdLead = false;
        if (!lead && (body.name || body.phone)) {
          lead = { id: uid(), visitorId: vid, name: String(body.name || '').slice(0, 120), email: String(body.email || '').slice(0, 160), phone: String(body.phone || '').slice(0, 40), method: 'Open House', registeredAt: nowIso() };
          store.leads[lead.id] = lead;
          createdLead = true;
          logActivity(store, vid, 'register', { method: 'Open House' });
          maybeAutoSaveSearch(store, vid);
        } else if (lead) {
          mergeLeadContact(lead, body, 'Open house');
        }
        const inq = { id: uid(), visitorId: vid, leadId: lead ? lead.id : null, type: 'open_house_rsvp', listingKey: body.key || '', mls: String(body.mls || ''), address: String(body.address || '').slice(0, 200), date: String(body.date || '').slice(0, 20), name: lead ? lead.name : String(body.name || ''), email: lead ? lead.email : '', phone: lead ? lead.phone : String(body.phone || ''), ts: nowIso() };
        store.inquiries.push(inq);
        logActivity(store, vid, 'open_house', { action: 'rsvp', mls: inq.mls, key: inq.listingKey, address: inq.address, date: inq.date });
        if (createdLead && lead) assignment = assignLeadInStore(store, lead, { city: body.city || '', address: inq.address, property: inq.address, source: 'Open-house RSVP' });
        return { ok: true, createdLead };
      });
      setVid();
      notifyAssignment(assignment);
      touchLead(vid);
      return sendJson(res, 200, out);
    }

    // ---- agent auth: one-time setup, then username + password ----
    if (p === '/admin/api/auth-state' && req.method === 'GET') {
      const store = readStore();
      const acct = session ? accountFor(store, session.agent, session.v) : null;
      if (acct && session && session.csrf) res.setHeader('Set-Cookie', `session=${signSession(acct.username, acct.role, session.csrf, acct.tokenVersion)}; Path=/; HttpOnly; Max-Age=604800; SameSite=Lax${cookieSecureSuffix(req)}`);
      return sendJson(res, 200, {
        csrfToken: acct && session ? (session.csrf || '') : '',
        setupRequired: !store.agentAuth,
        bootstrap: !store.agentAuth && !!ADMIN_PASSWORD,
        signedIn: isAdmin && !!acct,
        username: acct ? acct.username : (session ? (session.agent || '') : ''),
        role: acct ? acct.role : '',
        isOwner: acct ? acct.role === 'owner' : false
      });
    }
    if (p === '/admin/setup' && req.method === 'POST') {
      const body = await readBody(req);
      const username = String(body.username || '').trim().slice(0, 60);
      const password = String(body.password || '');
      if (username.length < 3) return sendJson(res, 400, { error: 'Choose a username (at least 3 characters).' });
      if (password.length < 8) return sendJson(res, 400, { error: 'Choose a password of at least 8 characters.' });
      const out = await mutate((store) => {
        if (store.agentAuth) return { ok: false, error: 'The back-end login is already set up — sign in instead.' };
        const salt = crypto.randomBytes(16).toString('hex');
        store.agentAuth = { username, salt, hash: hashPassword(password, salt), role: 'owner', createdAt: nowIso() };
        return { ok: true };
      });
      if (!out.ok) return sendJson(res, 409, out);
      const sv = signSession(username, 'owner'); res.setHeader('Set-Cookie', `session=${sv}; Path=/; HttpOnly; Max-Age=604800; SameSite=Lax${cookieSecureSuffix(req)}`);
      return sendJson(res, 200, { ok: true, username, csrfToken: sessionCookieValue(sv) });
    }
    if (p === '/admin/login' && req.method === 'POST') {
      const body = await readBody(req);
      const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'local').toString().split(',')[0].trim();
      const wait = loginThrottle(ip);
      if (wait > 0) return sendJson(res, 429, { error: `Too many sign-in attempts — try again in ${Math.ceil(wait / 60)} minute(s).` });
      const store = readStore();
      let ok = false;
      let username = '';
      let role = 'owner';
      let tv = 0;
      if (store.agentAuth) {
        username = store.agentAuth.username;
        ok = String(body.username || '').trim().toLowerCase() === username.toLowerCase() && verifyAgentPassword(store.agentAuth, body.password || '');
        role = 'owner'; tv = store.agentAuth.tokenVersion || 0;
      }
      if (!ok) {
        const acct = (store.agentAccounts || []).find((x) => String(x.username).toLowerCase() === String(body.username || '').trim().toLowerCase());
        if (acct && verifyAgentPassword(acct, body.password || '')) { ok = true; username = acct.username; role = 'agent'; tv = acct.tokenVersion || 0; }
      }
      if (!ok && !store.agentAuth && ADMIN_PASSWORD) {
        // Bootstrap path (pre-setup deployments only).
        username = 'owner';
        role = 'owner';
        ok = verifyAdminPassword(body.password || '');
      }
      if (!store.agentAuth && !ADMIN_PASSWORD) {
        return sendJson(res, 500, { error: 'Back-end login is not set up yet — complete the one-time setup.' });
      }
      if (ok) {
        loginSucceeded(ip);
        const sv = signSession(username, role, null, tv); res.setHeader('Set-Cookie', `session=${sv}; Path=/; HttpOnly; Max-Age=604800; SameSite=Lax${cookieSecureSuffix(req)}`);
        return sendJson(res, 200, { ok: true, username, role, csrfToken: sessionCookieValue(sv) });
      }
      loginFailed(ip);
      return sendJson(res, 401, { error: 'Wrong username or password' });
    }
    if (p === '/admin/logout' && req.method === 'POST') {
      res.setHeader('Set-Cookie', `session=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax${cookieSecureSuffix(req)}`);
      return sendJson(res, 200, { ok: true });
    }
    if (p.startsWith('/admin/api/')) {
      if (!isAdmin) return sendJson(res, 401, { error: 'Agent sign-in required.' });
      const store = readStore();
      const acct = accountFor(store, session.agent, session.v);
      if (!acct) return sendJson(res, 401, { error: 'Sign-in is no longer valid — sign in again.' });
      // CSRF (queue 3): session-bound token required on admin mutations.
      if (!['GET', 'HEAD'].includes(req.method)) {
        const tok = String(req.headers['x-csrf-token'] || '');
        const expect = String(session.csrf || '');
        if (!expect || tok.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(expect))) return sendJson(res, 403, { error: 'Security token missing or expired — reload the agent area and try again.' });
      }
      const isOwner = acct.role === 'owner';
      // Owner-only routes (server-enforced; the UI hides them too, but the
      // gate is here): Configuration, MCP Admin, sample/branding controls,
      // Best-Fit lead detail, the IDX-token endpoint, and account
      // management. Agents keep: lead list (summary only, below), chats,
      // CMS, landing pages, open houses, onboarding, campaigns.
      const ownerOnly = p === '/admin/api/best-fit' || /^\/admin\/api\/leads\/[^/]+\/(assign|notes|portal-reset)$/.test(p) || p.startsWith('/admin/api/config') || p.startsWith('/admin/api/mcp/') || p.startsWith('/admin/api/sample/') || p.startsWith('/admin/api/branding/') || p === '/admin/api/future-onboarding/idx-token' || p.startsWith('/admin/api/accounts');
      if (ownerOnly && !isOwner) return sendJson(res, 403, { error: 'Owner only — this area is reserved for the brokerage owner.' });
      if (p === '/admin/api/leads' && req.method === 'GET') {
        const idlePlans = await mutate((s) => maybeIdleReassign(s));
        for (const plan of idlePlans || []) notifyAssignment(plan);
        const fresh = readStore();
        const all = Object.values(fresh.leads).map((l) => leadProfile(fresh, l)).sort((a, b) => (b.hot - a.hot) || (b.registeredAt || '').localeCompare(a.registeredAt || ''));
        if (isOwner) return sendJson(res, 200, { leads: all, role: 'owner', distributionRoster: distributionOf(fresh).agents.filter((a) => a.active).map((a) => ({ name: a.name, email: a.email, areas: a.areas })), leadDistributionEnabled: featureOn(fresh, 'leadDistribution'), pondCount: all.filter((l) => !l.assignedAgent).length });
        // Agents see the lead list only: no activity timeline, reactions,
        // chats, saved searches, or inquiries (lead detail is owner-only).
        return sendJson(res, 200, { leads: all.map((l) => ({ id: l.id, name: l.name, email: l.email, phone: l.phone, method: l.method, registeredAt: l.registeredAt, hot: l.hot, hotReasons: l.hotReasons, hotNew: l.hotNew, tags: l.tags, assignedAgent: l.assignedAgent || null })), role: 'agent', distributionRoster: distributionOf(fresh).agents.filter((a) => a.active).map((a) => ({ name: a.name, email: a.email, areas: a.areas })), leadDistributionEnabled: featureOn(fresh, 'leadDistribution'), pondCount: all.filter((l) => !l.assignedAgent).length });
      }
      // ---- Best-Fit Leads (BoomTown original, agent-only) ----
      // Agent types a property (city/price/beds/baths) and gets the
      // database leads searching for that type of property, each with a
      // fit score and the reasons for it. Score is a transparent ranking
      // of already-recorded intent — saved-search criteria match, favorited
      // or repeatedly viewed homes in the same city/price band, hot-lead
      // status — never a prediction presented as a guarantee, and never
      // a reason to contact a lead who has not consented to contact.
      // Signed-in agents only: this block sits behind the isAdmin gate above.
      if (p === '/admin/api/best-fit' && req.method === 'GET') {
        const q = u.searchParams;
        const city = (q.get('city') || '').trim().toLowerCase();
        const price = Number(q.get('price') || 0) || null;
        const beds = Number(q.get('beds') || 0) || null;
        const baths = Number(q.get('baths') || 0) || null;
        const scored = Object.values(store.leads).map((l) => {
          const prof = leadProfile(store, l);
          let score = 0;
          const reasons = [];
          for (const s of (prof.savedSearches || [])) {
            const c = s.criteria || {};
            if (city && (c.city || '').toLowerCase() === city) { score += 30; reasons.push('Saved search in ' + c.city); }
            if (price && c.minPrice && price >= Number(c.minPrice)) { score += 10; reasons.push('Price in saved-search range'); }
            if (price && c.maxPrice && price <= Number(c.maxPrice)) { score += 10; reasons.push('Price in saved-search range'); }
            if (beds && Number(c.beds || 0) <= beds) { score += 10; reasons.push('Beds fit saved search'); }
          }
          const favCities = Object.values(prof.reactions || {}).filter((r) => r.fav && r.listing && city && (r.listing.city || '').toLowerCase() === city);
          if (favCities.length) { score += 20; reasons.push('Favorited ' + favCities.length + ' home(s) in ' + (q.get('city') || '')); }
          if (prof.hot) { score += 15; reasons.push('Hot lead: ' + (prof.hotReasons || []).join('; ')); }
          if (baths && (prof.activity || []).some((a) => a.type === 'search' && Number((a.detail || {}).baths || 0) <= baths)) { score += 5; reasons.push('Searched similar baths'); }
          return { id: l.id, name: l.name || '', email: l.email || '', phone: l.phone || '', registeredAt: l.registeredAt || '', hot: prof.hot, score, reasons: Array.from(new Set(reasons)) };
        }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 25);
        return sendJson(res, 200, { matches: scored });
      }
      if (p === '/admin/api/config/change-log' && req.method === 'GET') {
        const log = Array.isArray(store.configChangeLog) ? store.configChangeLog : [];
        return sendJson(res, 200, { entries: log.slice(-200).reverse(), total: log.length });
      }
      if (p === '/admin/api/config' && req.method === 'GET') {
        const c = JSON.parse(JSON.stringify(store.config));
        const pwSet = !!c.smtp.password;
        c.smtp.password = '';
        const twilioTokenSet = !!(c.twilio && c.twilio.authToken);
        if (c.twilio) c.twilio.authToken = '';
        const aiKeySet = !!(c.ai && c.ai.apiKey);
        if (c.ai) c.ai.apiKey = '';
        const crmWebhookSecretSet = !!(c.crmWebhook && c.crmWebhook.secret);
        if (c.crmWebhook) c.crmWebhook.secret = '';
        const maps3dKeySet = !!(c.maps3d && c.maps3d.apiKey);
        if (c.maps3d) c.maps3d.apiKey = '';
        return sendJson(res, 200, {
          config: c,
          smtpPasswordSet: pwSet,
          crmWebhookSecretSet,
          maps3dKeySet,
          maps3dKeyFromEnv: !!String(process.env.GOOGLE_MAPS_3D_API_KEY || '').trim(),
          community3dCenters: community3d.centerCount(store.communities),
          twilioTokenSet,
          aiKeySet,
          // "Secret key is required" shows ONLY in this state: AI on, no key.
          aiKeyRequired: ai.aiState(store.config).keyRequired,
          aiConfigured: ai.aiState(store.config).configured,
          twilioState: twilio.twilioState(store.config),
          sample: { mode: !!store.config.site.sampleMode, snapshotAt: store.sampleSnapshot.at || null, snapshotCount: (store.sampleSnapshot.listings || []).length },
          agentUsername: store.agentAuth ? store.agentAuth.username : ''
        });
      }
      if (p === '/admin/api/config' && req.method === 'POST') {
        const body = await readBody(req);
        const out = await mutate((s) => {
          const beforeConfig = JSON.parse(JSON.stringify(s.config));
          const cur = readStore().config;
          if (body.smtp) { const pw = body.smtp.password; s.config.smtp = Object.assign({}, s.config.smtp, body.smtp); if (!pw) s.config.smtp.password = cur.smtp.password; }
          if (body.email) s.config.email = Object.assign({}, s.config.email, body.email);
          if (body.site) {
            s.config.site = Object.assign({}, s.config.site, body.site);
            // gateViews 0/negative used to gate the first view or fall
            // back silently (audit issue 8): clamp to a sane 1..20.
            const gv = Number(s.config.site.gateViews);
            s.config.site.gateViews = Number.isFinite(gv) ? Math.min(20, Math.max(1, Math.round(gv))) : 2;
            for (const k of ['idxDisclaimer', 'soldDisclaimer']) s.config.site[k] = String(s.config.site[k] || '').slice(0, 2000);
          }
          if (body.social) {
            // Social URLs render as hrefs; onboarding answers feed them,
            // so only http(s) or the '#' placeholder survive.
            for (const [k, v] of Object.entries(body.social)) {
              const t = String(v || '').trim().slice(0, 500);
              s.config.social[k] = (t === '#' || /^https?:\/\//i.test(t)) ? t : '#';
            }
          }
          if (body.twilio) { const tok = body.twilio.authToken; s.config.twilio = Object.assign({}, s.config.twilio, body.twilio); if (!tok) s.config.twilio.authToken = cur.twilio.authToken; }
          if (body.features && typeof body.features === 'object') s.config.features = normalizeFeatures(Object.assign({}, cur.features, body.features));
          if (body.distribution && typeof body.distribution === 'object') {
            const nextDistribution = normalizeLeadDistribution(body.distribution);
            // The roster editor does not own the pointer: preserve it
            // unless a caller explicitly sends a valid pointer value.
            if (!Number.isInteger(body.distribution.pointer)) nextDistribution.pointer = distributionOf(s).pointer;
            s.config.distribution = nextDistribution;
          }
          if (body.crmWebhook && typeof body.crmWebhook === 'object') { const sec = body.crmWebhook.secret; s.config.crmWebhook = { url: String(body.crmWebhook.url || '').trim().slice(0, 500), secret: sec ? String(sec).slice(0, 200) : ((cur.crmWebhook || {}).secret || '') }; }
          if (body.analytics && typeof body.analytics === 'object') s.config.analytics = { metaPixelId: String(body.analytics.metaPixelId || '').trim().slice(0, 60), googleTagId: String(body.analytics.googleTagId || '').trim().slice(0, 60) };
          if (body.ai) { const key = body.ai.apiKey; s.config.ai = Object.assign({}, s.config.ai, body.ai); if (!key) s.config.ai.apiKey = cur.ai.apiKey; }
          if (body.maps3d && typeof body.maps3d === 'object') {
            // Blank keeps the stored key (same rule as every key here);
            // clearing takes the explicit flag, so an ordinary save can
            // never wipe it by accident.
            const key = String(body.maps3d.apiKey || '').trim().slice(0, 200);
            s.config.maps3d = { apiKey: body.maps3d.clear === true ? '' : (key || ((cur.maps3d || {}).apiKey || '')) };
          }
          if (body.branding) {
            if (typeof body.branding.navLogo === 'string') s.config.branding.navLogo = body.branding.navLogo;
            for (const k of ['shortName', 'phone', 'brokerageName', 'licenceLine', 'brokerName']) if (typeof body.branding[k] === 'string' && body.branding[k].trim()) s.config.branding[k] = body.branding[k].trim().slice(0, 160);
            if (body.branding.yearsExperience !== undefined) { const n = Number(body.branding.yearsExperience); if (Number.isFinite(n) && n > 0) s.config.branding.yearsExperience = Math.min(80, Math.round(n)); }
            if (body.branding.images) s.config.branding.images = Object.assign({}, s.config.branding.images, body.branding.images);
          }
          const logged = logConfigChange(s, session.agent, acct.role, beforeConfig, s.config);
          return { ok: true, loggedChanges: logged };
        });
        rebuildStatic('config-save');
        return sendJson(res, 200, out);
      }
      // ---- MCP Keys (Configuration → MCP Keys) ----
      // Admin-session ONLY: these endpoints never accept a Bearer token,
      // and never return a key except generate, which returns the new key
      // ONCE so the signed-in agent can copy it into the Vault. Status
      // returns booleans only; only the SHA-256 hash is stored.
      if (p === '/admin/api/mcp/status' && req.method === 'GET') {
        return sendJson(res, 200, Object.assign({}, mcp.mcpKeyStatus(), { featureEnabled: featureOn(store, 'mcp') }));
      }
      if (p === '/admin/api/mcp/generate' && req.method === 'POST') {
        if (!featureOn(store, 'mcp')) return featureOff(res, 'MCP');
        const body = await readBody(req);
        const scope = String(body.scope || '');
        if (scope !== 'write' && scope !== 'read') return sendJson(res, 400, { error: 'scope must be write or read' });
        const key = await mcp.generateStoredMcpKey(scope);
        return sendJson(res, 200, { ok: true, scope, key, note: 'Copy this key now — it will not be shown again. Only its hash is stored on the server.' });
      }
      if (p === '/admin/api/mcp/revoke' && req.method === 'POST') {
        const body = await readBody(req);
        const scope = String(body.scope || '');
        if (scope !== 'write' && scope !== 'read') return sendJson(res, 400, { error: 'scope must be write or read' });
        await mcp.revokeStoredMcpKey(scope);
        const st = mcp.mcpKeyStatus();
        return sendJson(res, 200, { ok: true, scope, envStillSet: scope === 'write' ? st.envWriteSet : st.envReadSet, note: 'Generated key revoked. An .env secret for this scope, if set, still works until removed from .env.' });
      }
      if (p === '/admin/api/change-password' && req.method === 'POST') {
        const body = await readBody(req);
        const out = await mutate((s) => {
          // Each account changes its OWN password only: the owner can
          // never be re-keyed by an agent, and vice versa.
          let rec = null;
          if (s.agentAuth && String(s.agentAuth.username).toLowerCase() === String(session.agent || '').toLowerCase()) rec = s.agentAuth;
          if (!rec) rec = (s.agentAccounts || []).find((x) => String(x.username).toLowerCase() === String(session.agent || '').toLowerCase()) || null;
          if (!rec) return { ok: false, error: 'Sign-in is no longer valid — sign in again.' };
          if (!verifyAgentPassword(rec, body.currentPassword || '')) return { ok: false, error: 'Current password is incorrect.' };
          const next = String(body.newPassword || '');
          if (next.length < 8) return { ok: false, error: 'New password must be at least 8 characters.' };
          const salt = crypto.randomBytes(16).toString('hex');
          rec.salt = salt;
          rec.hash = hashPassword(next, salt);
          rec.changedAt = nowIso();
          rec.tokenVersion = (rec.tokenVersion || 0) + 1;
          return { ok: true, tokenVersion: rec.tokenVersion };
        });
        if (out.ok) {
          // Other sessions are revoked; this one is reissued so the
          // person who just changed their password isn't logged out.
          const sv = signSession(acct.username, acct.role, session.csrf, out.tokenVersion);
          res.setHeader('Set-Cookie', `session=${sv}; Path=/; HttpOnly; Max-Age=604800; SameSite=Lax${cookieSecureSuffix(req)}`);
          delete out.tokenVersion;
        }
        return sendJson(res, out.ok ? 200 : 400, out);
      }
      if (p === '/admin/api/static-pages' && req.method === 'GET') {
        ensureStaticFresh();
        return sendJson(res, 200, { ...staticPages.status(), guardWarnings: guardWarnings(readStore()).slice(0, 50) });
      }
      if (p === '/admin/api/static-pages/rebuild' && req.method === 'POST') {
        const out = rebuildStatic('manual');
        return sendJson(res, out.ok === false ? 500 : 200, { ...staticPages.status(), ...out });
      }
      if (p === '/admin/api/pages' && req.method === 'GET') {
        return sendJson(res, 200, { pages: store.pages || {}, communities: store.communities || [], pillPages: store.pillPages || [], blogPosts: store.blogPosts || [], blogCategories: storeBlogCategories(store) });
      }
      if (p === '/admin/api/pages' && req.method === 'POST') {
        const body = await readBody(req);
        const beforePages = readStore();
        const out = await mutate((s) => {
          if (body.pages) s.pages = sanitizeCmsDeep(body.pages);
          if (body.communities) s.communities = sanitizeCmsDeep(body.communities);
          if (body.pillPages) s.pillPages = sanitizeCmsDeep(body.pillPages);
          if (Array.isArray(body.blogPosts)) s.blogPosts = sanitizeCmsDeep(body.blogPosts);
          // Blog categories live in the store (universal rule): the agent
          // edits them here; an empty/invalid list leaves them unchanged.
          if (body.blogCategories !== undefined) {
            const cleaned = cleanBlogCategories(body.blogCategories); if (cleaned) s.blogCategories = cleaned;
          }
          stampChangedGuides(beforePages, s);
          return { ok: true };
        });
        // the owner's rebuild method: every CMS save regenerates the static
        // files before we answer, so "saved" means the file on disk changed.
        const staticOut = rebuildStatic('cms-save');
        return sendJson(res, 200, { ...out, staticPages: staticOut });
      }
      // ---- agent accounts (owner only) ----
      if (p === '/admin/api/accounts' && req.method === 'GET') {
        return sendJson(res, 200, { owner: store.agentAuth ? store.agentAuth.username : '', accounts: (store.agentAccounts || []).map((a) => ({ username: a.username, role: 'agent', createdAt: a.createdAt || null, createdBy: a.createdBy || '' })) });
      }
      if (p === '/admin/api/accounts' && req.method === 'POST') {
        const body = await readBody(req);
        const username = String(body.username || '').trim().slice(0, 60);
        const password = String(body.password || '');
        if (username.length < 3) return sendJson(res, 400, { error: 'Choose a username (at least 3 characters).' });
        if (password.length < 8) return sendJson(res, 400, { error: 'Choose a password of at least 8 characters.' });
        const out = await mutate((s) => {
          const taken = (s.agentAuth && String(s.agentAuth.username).toLowerCase() === username.toLowerCase()) || (s.agentAccounts || []).some((x) => String(x.username).toLowerCase() === username.toLowerCase());
          if (taken) return { ok: false, error: 'That username is already in use.' };
          const salt = crypto.randomBytes(16).toString('hex');
          if (!Array.isArray(s.agentAccounts)) s.agentAccounts = [];
          s.agentAccounts.push({ username, salt, hash: hashPassword(password, salt), role: 'agent', createdAt: nowIso(), createdBy: session.agent || '' });
          return { ok: true, username };
        });
        return sendJson(res, out.ok ? 200 : 400, out);
      }
      const acctM = p.match(/^\/admin\/api\/accounts\/([^/]+)(\/reset)?$/);
      if (acctM && (req.method === 'DELETE' || req.method === 'POST')) {
        const target = decodeURIComponent(acctM[1]);
        if (acctM[2] === '/reset' && req.method === 'POST') {
          const body = await readBody(req);
          const password = String(body.password || '');
          if (password.length < 8) return sendJson(res, 400, { error: 'New password must be at least 8 characters.' });
          const out = await mutate((s) => {
            const rec = (s.agentAccounts || []).find((x) => String(x.username).toLowerCase() === target.toLowerCase());
            if (!rec) return { ok: false, error: 'No such agent account.' };
            const salt = crypto.randomBytes(16).toString('hex');
            rec.salt = salt; rec.hash = hashPassword(password, salt); rec.changedAt = nowIso(); rec.tokenVersion = (rec.tokenVersion || 0) + 1;
            return { ok: true, username: rec.username };
          });
          return sendJson(res, out.ok ? 200 : 404, out);
        }
        if (req.method === 'DELETE') {
          if (store.agentAuth && String(store.agentAuth.username).toLowerCase() === target.toLowerCase()) return sendJson(res, 400, { error: 'The owner account cannot be deleted.' });
          const out = await mutate((s) => {
            const i = (s.agentAccounts || []).findIndex((x) => String(x.username).toLowerCase() === target.toLowerCase());
            if (i < 0) return { ok: false, error: 'No such agent account.' };
            s.agentAccounts.splice(i, 1);
            return { ok: true };
          });
          return sendJson(res, out.ok ? 200 : 404, out);
        }
      }
      // ---- campaigns (audience outreach; distinct from campaign landing
      // pages). Signed-in agents may create/manage them; send/schedule is
      // always recorded as pending — nothing is ever emailed from here
      // without configured SMTP and the owner's Gmail approval of the exact
      // text, and no AI is involved anywhere in this flow. ----
      if (p === '/admin/api/campaigns' && req.method === 'GET') {
        return sendJson(res, 200, { campaigns: (store.campaigns || []).map((c) => publicCampaign(store, c)), campaignsEnabled: featureOn(store, 'campaigns'), smtpConfigured: smtpReady(store.config), pendingNote: PENDING_SEND_NOTE });
      }
      if (p === '/admin/api/campaigns/preview' && req.method === 'POST') {
        const body = await readBody(req);
        const st = readStore();
        const draft = { city: String(body.city || '').trim().slice(0, 80), type: String(body.type || '').trim().slice(0, 40), minPrice: num(body.minPrice), maxPrice: num(body.maxPrice), beds: num(body.beds) };
        return sendJson(res, 200, { ok: true, audienceCount: campaignAudience(st, draft).length });
      }
      if (p === '/admin/api/campaigns' && req.method === 'POST') {
        const body = await readBody(req);
        const name = String(body.name || '').trim().slice(0, 120);
        if (!name) return sendJson(res, 400, { error: 'A campaign name is required.' });
        const slug = String(body.landingPageSlug || '').trim();
        if (slug && !(store.landingPages || []).some((x) => x.slug === slug)) return sendJson(res, 400, { error: 'Linked landing page not found — create it under Landing Pages first.' });
        const num = (v) => (v === '' || v == null ? null : (Number(v) >= 0 ? Number(v) : null));
        const out = await mutate((s) => {
          if (!Array.isArray(s.campaigns)) s.campaigns = [];
          const camp = { id: uid(), name, subject: String(body.subject || '').slice(0, 200), message: String(body.message || '').slice(0, 2000), city: String(body.city || '').trim().slice(0, 80), type: String(body.type || '').trim().slice(0, 40), minPrice: num(body.minPrice), maxPrice: num(body.maxPrice), beds: num(body.beds), landingPageSlug: slug, status: 'draft', sendState: 'pending', sendNote: PENDING_SEND_NOTE, scheduledAt: null, audienceCountSnapshot: null, createdBy: session.agent || '', createdAt: nowIso(), activatedAt: null };
          s.campaigns.push(camp);
          return { ok: true, campaign: publicCampaign(s, camp) };
        });
        return sendJson(res, 200, out);
      }
      const campM = p.match(/^\/admin\/api\/campaigns\/([^/]+)(\/(audience|activate|pause|archive|schedule))?$/);
      if (campM) {
        const id = decodeURIComponent(campM[1]);
        const action = campM[3] || '';
        if (action === 'audience' && req.method === 'GET') {
          const camp = (store.campaigns || []).find((c) => c.id === id);
          if (!camp) return sendJson(res, 404, { error: 'Campaign not found.' });
          return sendJson(res, 200, { campaign: publicCampaign(store, camp), audience: campaignAudience(store, camp) });
        }
        if (action === 'activate' && req.method === 'POST') {
          if (!featureOn(store, 'campaigns')) return featureOff(res, 'Campaigns');
          const out = await mutate((s) => {
            const camp = (s.campaigns || []).find((c) => c.id === id);
            if (!camp) return { ok: false, error: 'Campaign not found.' };
            if (camp.status === 'archived') return { ok: false, error: 'Archived campaigns cannot be activated.' };
            if (camp.status !== 'active' && (s.campaigns || []).some((c) => c.status === 'active' && c.id !== id)) return { ok: false, error: 'Another campaign is already active — pause it first. Only one campaign runs at a time.' };
            camp.status = 'active'; camp.activatedAt = nowIso(); camp.sendState = 'pending'; camp.sendNote = PENDING_SEND_NOTE;
            camp.audienceCountSnapshot = campaignAudience(s, camp).length;
            return { ok: true, campaign: publicCampaign(s, camp) };
          });
          return sendJson(res, out.ok ? 200 : (out.error && out.error.includes('already active') ? 409 : 400), out);
        }
        if (action === 'pause' && req.method === 'POST') {
          const out = await mutate((s) => {
            const camp = (s.campaigns || []).find((c) => c.id === id);
            if (!camp) return { ok: false, error: 'Campaign not found.' };
            if (camp.status !== 'active') return { ok: false, error: 'Only an active campaign can be paused.' };
            camp.status = 'draft'; camp.sendState = 'pending';
            return { ok: true, campaign: publicCampaign(s, camp) };
          });
          return sendJson(res, out.ok ? 200 : 400, out);
        }
        if (action === 'archive' && req.method === 'POST') {
          const out = await mutate((s) => {
            const camp = (s.campaigns || []).find((c) => c.id === id);
            if (!camp) return { ok: false, error: 'Campaign not found.' };
            if (camp.status === 'active') return { ok: false, error: 'Pause an active campaign before archiving it.' };
            camp.status = 'archived';
            return { ok: true, campaign: publicCampaign(s, camp) };
          });
          return sendJson(res, out.ok ? 200 : 400, out);
        }
        if (action === 'schedule' && req.method === 'POST') {
          if (!featureOn(store, 'campaigns')) return featureOff(res, 'Campaigns');
          const body = await readBody(req);
          const when = String(body.scheduledAt || '').trim();
          if (!when || Number.isNaN(Date.parse(when))) return sendJson(res, 400, { error: 'A valid scheduled date/time is required.' });
          const out = await mutate((s) => {
            const camp = (s.campaigns || []).find((c) => c.id === id);
            if (!camp) return { ok: false, error: 'Campaign not found.' };
            if (camp.status === 'archived') return { ok: false, error: 'Archived campaigns cannot be scheduled.' };
            camp.scheduledAt = when; camp.sendState = 'pending';
            camp.sendNote = `Scheduled for ${when} — still pending: ${PENDING_SEND_NOTE}`;
            return { ok: true, campaign: publicCampaign(s, camp) };
          });
          return sendJson(res, out.ok ? 200 : 400, out);
        }
      }
      const assignM = p.match(/^\/admin\/api\/leads\/([^/]+)\/assign$/);
      if (assignM && req.method === 'POST') {
        const body = await readBody(req);
        let assignment = null;
        const out = await mutate((s) => {
          const lead = s.leads[decodeURIComponent(assignM[1])];
          if (!lead) return { ok: false, error: 'Lead not found.' };
          assignment = assignLeadManuallyInStore(s, lead, body.agentEmail || body.email || '', { source: 'Manual reassignment by owner' });
          if (!assignment) return { ok: false, error: 'Choose an active agent from the distribution roster.' };
          return { ok: true, assignedAgent: lead.assignedAgent, notificationPending: assignment.notificationPending };
        });
        if (out.ok) notifyAssignment(assignment);
        return sendJson(res, out.ok ? 200 : 400, out);
      }
      const claimM = p.match(/^\/admin\/api\/leads\/([^/]+)\/claim$/);
      if (claimM && req.method === 'POST') {
        if (!featureOn(store, 'leadDistribution')) return featureOff(res, 'Lead distribution');
        const body = await readBody(req);
        let assignment = null;
        const out = await mutate((s) => {
          const lead = s.leads[decodeURIComponent(claimM[1])];
          if (!lead) return { ok: false, error: 'Lead not found.' };
          if (lead.assignedAgent) return { ok: false, error: 'Lead is already assigned — it is not in the pond.' };
          assignment = assignLeadManuallyInStore(s, lead, body.agentEmail || body.email || '', { source: 'Claimed from pond' });
          if (!assignment) return { ok: false, error: 'Choose an active agent from the distribution roster.' };
          assignment.method = 'claim';
          lead.assignedAgent.method = 'claim';
          logActivity(s, lead.visitorId, 'claimed', { agentName: lead.assignedAgent.name });
          return { ok: true, assignedAgent: lead.assignedAgent, notificationPending: assignment.notificationPending };
        });
        if (out.ok) notifyAssignment(assignment);
        return sendJson(res, out.ok ? 200 : 400, out);
      }
      const seenM = p.match(/^\/admin\/api\/leads\/([^/]+)\/seen$/);
      if (seenM && req.method === 'POST') {
        const id = decodeURIComponent(seenM[1]);
        const out = await mutate((s) => {
          const lead = s.leads[id];
          if (!lead) return { ok: false };
          lead.hotNew = false;
          return { ok: true };
        });
        return sendJson(res, out.ok ? 200 : 404, out);
      }
      // Per-lead notes (owner-only, like lead detail — agents get the
      // summary list only, so notes never reach an agent payload).
      // Append-only: no edit/delete endpoint. CSRF is enforced by the
      // admin-mutation gate above, same as assign/claim/seen.
      // Hand-delivered password reset. The portal
      // tells a locked-out client to call the office, and the office had
      // no way to help until email is set up. The owner makes a one-time
      // link here, confirms who's asking, and passes it on. Only the hash
      // is stored, so this response is the only time the link is visible.
      const resetM = p.match(/^\/admin\/api\/leads\/([^/]+)\/portal-reset$/);
      if (resetM && req.method === 'POST') {
        const id = decodeURIComponent(resetM[1]);
        const token = crypto.randomBytes(32).toString('base64url');
        const out = await mutate((s) => {
          const a = (s.userAccounts || []).find((x) => x.leadId === id);
          if (!a) return { ok: false, error: 'This lead has no portal account.' };
          a.resetTokenHash = crypto.createHash('sha256').update(token).digest('hex');
          a.resetExpiresAt = new Date(Date.now() + 24 * 3600000).toISOString();
          logActivity(s, a.visitorId, 'account_reset_link_issued', { by: session.agent || '' });
          return { ok: true, email: a.email, expiresAt: a.resetExpiresAt };
        });
        return sendJson(res, out.ok ? 200 : 404, out.ok ? { ...out, url: `${SITE_URL}/portal?reset=${token}` } : out);
      }
      const notesM = p.match(/^\/admin\/api\/leads\/([^/]+)\/notes$/);
      if (notesM && req.method === 'POST') {
        const body = await readBody(req);
        const text = String(body.text || '').trim();
        if (!text) return sendJson(res, 400, { error: 'Write a note first — empty notes are not saved.' });
        if (text.length > 2000) return sendJson(res, 400, { error: 'Note is too long — keep it to 2,000 characters or fewer.' });
        const out = await mutate((s) => {
          const lead = s.leads[decodeURIComponent(notesM[1])];
          if (!lead) return { ok: false, error: 'Lead not found.' };
          if (!Array.isArray(lead.notes)) lead.notes = [];
          const note = { at: nowIso(), actor: String(session.agent || ''), role: acct.role, text };
          lead.notes.push(note);
          logActivity(s, lead.visitorId, 'note', { actor: note.actor, role: note.role, text });
          return { ok: true, note, notes: lead.notes };
        });
        return sendJson(res, out.ok ? 200 : 404, out);
      }
      if (p === '/admin/api/config/storage' && req.method === 'GET') {
        // Owner-only by the /admin/api/config prefix rule above.
        let bytes = 0; try { bytes = fs.statSync(path.join(DATA_DIR, 'store.json')).size; } catch { /* first run */ }
        return sendJson(res, 200, { dataDir: DATA_DIR, persistentEnv: !!process.env.DATA_DIR, storeBytes: bytes, backups: listBackups().slice(-10),
          note: process.env.DATA_DIR ? 'DATA_DIR is set — store, backups, uploads and session secret live there.' : 'DATA_DIR is NOT set, so data lives in the app folder and a Render redeploy wipes it. Attach a persistent disk and set DATA_DIR (see render.persistent.yaml).' });
      }
      if (p === '/admin/api/config/storage/backup' && req.method === 'POST') {
        const name = backupStore('manual');
        return sendJson(res, name ? 200 : 400, name ? { ok: true, backup: name } : { ok: false, error: 'No store file to back up yet.' });
      }
      if (p === '/admin/api/config/test-email' && req.method === 'POST') {
        const cfg = store.config || {};
        const to = cfg.email && cfg.email.ownerAlertEmail;
        if (!to) return sendJson(res, 200, { ok: false, error: 'Set the Owner alert email (Configuration → Email & alert defaults) first — the test email is sent there.' });
        if (!smtpReady(cfg)) return sendJson(res, 200, { ok: false, error: 'SMTP is not fully configured (host and From email are required) — fill in the SMTP panel and save first.' });
        try {
          const r = await sendMail(cfg.smtp, { to, subject: `${brand(cfg).shortName} — SMTP test email`, text: `This is a test email from your ${brand(cfg).shortName} website Configuration panel.\n\nIf you received this, outbound email (hot-lead alerts, first-touch emails, saved-search alerts, open-house reminders) is working.\n\n— ${brand(cfg).shortName} IDX server` });
          return sendJson(res, 200, { ok: true, sentTo: to, response: r.response || '' });
        } catch (e) {
          return sendJson(res, 200, { ok: false, error: String(e.message || e) });
        }
      }
      if (p === '/admin/api/config/test-text' && req.method === 'POST') {
        const body = await readBody(req);
        const cfg = store.config || {};
        const st = twilio.twilioState(cfg);
        if (!st.enabled) return sendJson(res, 200, { ok: false, error: 'Twilio is switched off — enable it and save first.' });
        if (!st.configured) return sendJson(res, 200, { ok: false, error: 'Twilio is enabled but not fully configured (Account SID, auth token, and From number are required).' });
        const to = String(body.to || cfg.twilio.alertPhone || '');
        if (!to) return sendJson(res, 200, { ok: false, error: 'Give a destination number for the test text (or set the Alert phone).' });
        try {
          const r = await twilio.sendSms(cfg, to, `${brand(cfg).shortName} — Twilio test text. If you got this, SMS hot-lead and speed-to-lead alerts are working.`);
          return sendJson(res, 200, { ok: true, sentTo: to, sid: r.sid || '', status: r.status || '' });
        } catch (e) {
          return sendJson(res, 200, { ok: false, error: String(e.message || e) });
        }
      }
      if (p === '/admin/api/config/test-ai' && req.method === 'POST') {
        const cfg = store.config || {};
        const st = ai.aiState(cfg);
        if (st.keyRequired) return sendJson(res, 200, { ok: false, keyRequired: true, error: 'Secret key is required — paste the Meta Model API key above and save first.' });
        if (!st.enabled) return sendJson(res, 200, { ok: false, error: 'AI features are switched off — enable Marina AI and save first.' });
        try {
          const r = await ai.testConnection(cfg);
          return sendJson(res, 200, { ok: true, model: r.model, reply: r.reply });
        } catch (e) {
          return sendJson(res, 200, { ok: false, error: String(e.message || e) });
        }
      }
      // ---- sample-listings snapshot: ONE manual refresh (page-sized) ----
      if (p === '/admin/api/sample/refresh' && req.method === 'POST') {
        try {
          const rows = await spark.searchListings({ top: spark.FEED_PAGE_SIZE, sort: spark.DEFAULT_SORT });
          const out = await mutate((s) => { s.sampleSnapshot = { at: nowIso(), listings: rows }; return { ok: true, count: rows.length, at: s.sampleSnapshot.at }; });
          return sendJson(res, 200, out);
        } catch (e) {
          return sendJson(res, 200, { ok: false, error: 'Snapshot refresh failed: ' + String(e.message || e) });
        }
      }
      // ---- branding: nav-logo + image slots (upload / gallery / reset) ----
      if (p === '/admin/api/branding/upload' && req.method === 'POST') {
        const body = await readBody(req);
        const m = String(body.dataUrl || '').match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
        if (!m) return sendJson(res, 400, { ok: false, error: 'Send an image as a data URL (PNG, JPG, or WebP).' });
        const buf = Buffer.from(m[2], 'base64');
        if (buf.length > 4 * 1024 * 1024) return sendJson(res, 400, { ok: false, error: 'Image is too large (4 MB max).' });
        const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
        const kind = body.kind === 'logo' ? 'logo' : 'image';
        const fname = kind + '-' + crypto.randomBytes(6).toString('hex') + '.' + ext;
        fs.mkdirSync(UPLOAD_DIR, { recursive: true });
        fs.writeFileSync(path.join(UPLOAD_DIR, fname), buf);
        const url = '/uploads/' + fname;
        const slot = String(body.slot || 'hero').slice(0, 40);
        const out = await mutate((s) => {
          if (kind === 'logo') s.config.branding.navLogo = url;
          else s.config.branding.images[slot] = url;
          return { ok: true, url };
        });
        return sendJson(res, 200, out);
      }
      if (p === '/admin/api/branding/set' && req.method === 'POST') {
        const body = await readBody(req);
        const okUrl = (u) => typeof u === 'string' && (u.startsWith('/assets/') || u.startsWith('/uploads/'));
        const out = await mutate((s) => {
          if (body.navLogo != null) { if (!okUrl(body.navLogo)) return { ok: false, error: 'Logo must come from the starter gallery or an upload.' }; s.config.branding.navLogo = body.navLogo; }
          if (body.images) for (const [slot, u] of Object.entries(body.images)) { if (!okUrl(u)) return { ok: false, error: 'Images must come from the starter gallery or an upload.' }; s.config.branding.images[String(slot).slice(0, 40)] = u; }
          return { ok: true };
        });
        return sendJson(res, out.ok ? 200 : 400, out);
      }
      if (p === '/admin/api/branding/reset' && req.method === 'POST') {
        const body = await readBody(req);
        const out = await mutate((s) => {
          if (body.target === 'logo') s.config.branding.navLogo = '';
          else if (body.target === 'hero') s.config.branding.images.hero = '/assets/hero-second-shore.webp';
          else if (body.slot) delete s.config.branding.images[String(body.slot).slice(0, 40)];
          return { ok: true };
        });
        return sendJson(res, 200, out);
      }
      // ---- Future Features / Dormant Roadmap (display only) ----
      // Agent-only read of content/future-features.json, which mirrors
      // docs/future-features.md. This endpoint builds, enables, or
      // activates NOTHING — it only lists dormant items, their blockers,
      // and their ready prompts, so the owner can see what the future
      // holds. A future build starts only when the owner says that
      // item's ready prompt verbatim. No secrets are in the JSON file.
      if (p === '/admin/api/future-features' && req.method === 'GET') {
        try {
          const raw = fs.readFileSync(path.join(__dirname, 'content', 'future-features.json'), 'utf8');
          const parsed = JSON.parse(raw);
          const items = Array.isArray(parsed.items) ? parsed.items : [];
          return sendJson(res, 200, { futureFeatures: items, count: items.length });
        } catch {
          return sendJson(res, 500, { ok: false, error: 'Future-features data not available.' });
        }
      }
      // ---- Future-Agent Onboarding (pre-built spin-off feature) ----
      // Dormant by default. This is a build brief for a FUTURE agent on a
      // FUTURE, separate instance — it NEVER applies to this instance and
      // NEVER merges into config/branding/socials/pages/communities or
      // overwrites live content. the owner's own onboarding happens in chat,
      // not here. The future agent's IDX token is NEVER stored in the
      // store, never returned by any endpoint, and never logged: it lives
      // only in the server .env as FUTURE_AGENT_SPARK_TOKEN, a key the
      // live feed never reads (the live feed uses SPARK_ACCESS_TOKEN).
      const foStr = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
      const foList = (v, maxItems, maxLen) => {
        const arr = Array.isArray(v) ? v : String(v || '').split(',');
        const out = [];
        for (const x of arr) { const t = String(x || '').trim().slice(0, maxLen); if (t && !out.includes(t)) out.push(t); if (out.length >= maxItems) break; }
        return out;
      };
      const foColor = (v) => { const t = foStr(v, 7); return /^#[0-9a-fA-F]{6}$/.test(t) ? t : ''; };
      const FO_FEATURES = ['portal', 'chat', 'savedSearchAlerts', 'twilioTexts', 'sellerFunnel', 'landingPages', 'openHouses', 'blog', 'marketReports', 'mcpWrites'];
      const foFeatures = (v) => { const o = {}; for (const k of FO_FEATURES) o[k] = !!(v && typeof v === 'object' && v[k]); return o; };
      const foSocials = (v) => { const o = {}; for (const k of ['facebook', 'instagram', 'x', 'youtube', 'linkedin', 'tiktok', 'pinterest', 'threads', 'google']) { const u = foStr(v && v[k], 600); if (u) o[k] = u; } return o; };
      const foProfile = (s) => {
        const q = (s.futureOnboarding && s.futureOnboarding.questionnaire) || {};
        return {
          forFutureAgents: true, dormant: true,
          note: 'Build brief for a future, separate spin-off instance. Does not change this site and never overwrites live content. Apply only by using it (via MCP, draft-first, one page at a time) to build that future instance.',
          identity: { name: q.name || '', brokerage: q.brokerage || '', license: q.license || '', phone: q.phone || '', email: q.email || '', domain: q.domain || '' },
          market: { county: q.county || '', cities: q.cities || [], idxTokenSet: !!(s.futureOnboarding && s.futureOnboarding.idxTokenSet) },
          branding: { primaryColor: q.primaryColor || '', secondaryColor: q.secondaryColor || '', heroChoice: q.heroChoice || '', logoNote: q.logoNote || '' },
          content: { citiesWanted: q.citiesWanted || [], subdivisionsWanted: q.subdivisionsWanted || [], businessCategories: q.businessCategories || [], blogCategories: q.blogCategories || [] },
          features: q.features || foFeatures({}),
          compliance: { idxDisclaimer: q.idxDisclaimer || '', socials: q.socials || {} },
          profileComplete: !!(s.futureOnboarding && s.futureOnboarding.profileComplete),
          updatedAt: (s.futureOnboarding && s.futureOnboarding.updatedAt) || null
        };
      };
      const foEnvPath = path.join(__dirname, '.env');
      const foSetEnvToken = (token) => {
        let raw = '';
        try { raw = fs.readFileSync(foEnvPath, 'utf8'); } catch { raw = ''; }
        const lines = raw.split(/\r?\n/).filter((l) => !/^FUTURE_AGENT_SPARK_TOKEN\s*=/.test(l));
        if (token) lines.push('FUTURE_AGENT_SPARK_TOKEN=' + token);
        fs.writeFileSync(foEnvPath, lines.join('\n') + (lines.length ? '\n' : ''), { mode: 0o600 });
      };
      if (p === '/admin/api/future-onboarding' && req.method === 'GET') {
        const fo = store.futureOnboarding || {};
        return sendJson(res, 200, { futureOnboarding: { questionnaire: fo.questionnaire || {}, profileComplete: !!fo.profileComplete, updatedAt: fo.updatedAt || null, idxTokenSet: !!fo.idxTokenSet }, profile: foProfile(store) });
      }
      if (p === '/admin/api/future-onboarding/questionnaire' && req.method === 'POST') {
        const body = await readBody(req);
        const q = body.questionnaire || body || {};
        const cleaned = {
          name: foStr(q.name, 160), brokerage: foStr(q.brokerage, 160), license: foStr(q.license, 80),
          phone: foStr(q.phone, 40), email: foStr(q.email, 160), domain: foStr(q.domain, 160),
          county: foStr(q.county, 120), cities: foList(q.cities, 40, 120),
          primaryColor: foColor(q.primaryColor), secondaryColor: foColor(q.secondaryColor),
          heroChoice: foStr(q.heroChoice, 120), logoNote: foStr(q.logoNote, 300),
          citiesWanted: foList(q.citiesWanted, 60, 120), subdivisionsWanted: foList(q.subdivisionsWanted, 100, 160),
          businessCategories: foList(q.businessCategories, 40, 120), blogCategories: foList(q.blogCategories, 20, 40),
          features: foFeatures(q.features), idxDisclaimer: foStr(q.idxDisclaimer, 2000), socials: foSocials(q.socials)
        };
        const out = await mutate((s) => {
          if (!s.futureOnboarding || typeof s.futureOnboarding !== 'object') s.futureOnboarding = { questionnaire: {}, profileComplete: false, updatedAt: null, idxTokenSet: false };
          s.futureOnboarding.questionnaire = cleaned;
          s.futureOnboarding.updatedAt = nowIso();
          return { ok: true, profile: foProfile(s) };
        });
        return sendJson(res, 200, out);
      }
      if (p === '/admin/api/future-onboarding/idx-token' && req.method === 'POST') {
        const body = await readBody(req);
        const token = String(body.token || '');
        if (token && (token.length < 8 || token.length > 300 || /[\s]/.test(token))) return sendJson(res, 400, { ok: false, error: 'IDX token looks invalid (8–300 characters, no spaces).' });
        foSetEnvToken(token || null);
        const out = await mutate((s) => {
          if (!s.futureOnboarding || typeof s.futureOnboarding !== 'object') s.futureOnboarding = { questionnaire: {}, profileComplete: false, updatedAt: null, idxTokenSet: false };
          s.futureOnboarding.idxTokenSet = !!token;
          s.futureOnboarding.updatedAt = nowIso();
          return { ok: true, idxTokenSet: !!token };
        });
        return sendJson(res, 200, out);
      }
      if (p === '/admin/api/future-onboarding/complete' && req.method === 'POST') {
        const body = await readBody(req);
        const out = await mutate((s) => {
          if (!s.futureOnboarding || typeof s.futureOnboarding !== 'object') s.futureOnboarding = { questionnaire: {}, profileComplete: false, updatedAt: null, idxTokenSet: false };
          s.futureOnboarding.profileComplete = !!body.complete;
          s.futureOnboarding.updatedAt = nowIso();
          return { ok: true, profileComplete: s.futureOnboarding.profileComplete };
        });
        return sendJson(res, 200, out);
      }
      // ---- Startup Onboarding (inside the Configuration area) ----
      if (p === '/admin/api/onboarding' && req.method === 'GET') {
        const ob = store.onboarding;
        const cfg = store.config;
        const checklist = [
          { key: 'login', label: 'Back-end login created', done: !!store.agentAuth },
          { key: 'logo', label: 'Navigation logo uploaded', done: !!cfg.branding.navLogo },
          { key: 'smtp', label: 'SMTP outbound email configured', done: smtpReady(cfg) },
          { key: 'ownerEmail', label: 'Owner alert email set', done: !!(cfg.email && cfg.email.ownerAlertEmail) },
          { key: 'twilio', label: 'Twilio texting configured', done: twilio.twilioState(cfg).configured },
          { key: 'ai', label: 'Meta Model API key saved (Marina AI)', done: ai.aiState(cfg).hasKey },
          { key: 'socials', label: 'Social links reviewed (placeholders replaced)', done: Object.values(cfg.social || {}).some((v) => v && !/example/.test(v)) && Object.values(cfg.social || {}).every((v) => v) },
          { key: 'disclaimer', label: 'IDX disclaimer reviewed', done: !!(cfg.site && cfg.site.idxDisclaimer) },
          { key: 'answers', label: 'Business answers filled in', done: Object.keys(ob.answers || {}).length > 0 }
        ];
        return sendJson(res, 200, { onboarding: { setupComplete: !!ob.setupComplete, answers: ob.answers || {}, attachments: (ob.attachments || []).map((a) => ({ id: a.id, name: a.name, size: a.size, at: a.at })), drafts: ob.drafts || {} }, checklist });
      }
      if (p === '/admin/api/onboarding/answers' && req.method === 'POST') {
        const body = await readBody(req);
        const out = await mutate((s) => { s.onboarding.answers = Object.assign({}, s.onboarding.answers, body.answers || {}); return { ok: true }; });
        return sendJson(res, 200, out);
      }
      if (p === '/admin/api/onboarding/complete' && req.method === 'POST') {
        const body = await readBody(req);
        const out = await mutate((s) => { s.onboarding.setupComplete = !!body.complete; return { ok: true, setupComplete: s.onboarding.setupComplete }; });
        return sendJson(res, 200, out);
      }
      if (p === '/admin/api/onboarding/attachment' && req.method === 'POST') {
        const body = await readBody(req);
        const name = String(body.name || 'attachment').replace(/[^\w.\- ]+/g, '').slice(0, 120) || 'attachment';
        const m = String(body.dataUrl || '').match(/^data:([^;,]+)?(;base64)?,([\s\S]*)$/);
        if (!m) return sendJson(res, 400, { ok: false, error: 'Attachment must be sent as a data URL.' });
        const buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
        if (buf.length > 6 * 1024 * 1024) return sendJson(res, 400, { ok: false, error: 'Attachment too large (6 MB max).' });
        const id = crypto.randomBytes(8).toString('hex');
        fs.mkdirSync(ONBOARDING_FILES, { recursive: true });
        fs.writeFileSync(path.join(ONBOARDING_FILES, id), buf);
        const meta = { id, name, size: buf.length, at: nowIso() };
        const out = await mutate((s) => { s.onboarding.attachments.push(meta); return { ok: true, attachment: meta }; });
        return sendJson(res, 200, out);
      }
      const obAtt = p.match(/^\/admin\/api\/onboarding\/attachment\/([a-f0-9]+)$/);
      if (obAtt && req.method === 'DELETE') {
        const id = obAtt[1];
        const out = await mutate((s) => {
          const i = s.onboarding.attachments.findIndex((a) => a.id === id);
          if (i < 0) return { ok: false };
          s.onboarding.attachments.splice(i, 1);
          return { ok: true };
        });
        if (out.ok) { try { fs.unlinkSync(path.join(ONBOARDING_FILES, id)); } catch { /* already gone */ } }
        return sendJson(res, out.ok ? 200 : 404, out);
      }
      if (obAtt && req.method === 'GET') {
        const id = obAtt[1];
        const meta = (store.onboarding.attachments || []).find((a) => a.id === id);
        const file = path.join(ONBOARDING_FILES, id);
        if (!meta || !fs.existsSync(file)) return sendJson(res, 404, { error: 'Attachment not found' });
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${meta.name.replace(/"/g, '')}"` });
        fs.createReadStream(file).pipe(res);
        return;
      }
      if (p === '/admin/api/onboarding/draft' && req.method === 'POST') {
        const body = await readBody(req);
        const pageKey = String(body.pageKey || '').slice(0, 120);
        if (!pageKey) return sendJson(res, 400, { ok: false, error: 'pageKey is required' });
        const out = await mutate((s) => {
          s.onboarding.drafts[pageKey] = { content: String(body.content || '').slice(0, 60000), status: 'draft', updatedAt: nowIso() };
          return { ok: true, draft: s.onboarding.drafts[pageKey] };
        });
        return sendJson(res, 200, out);
      }
      if (p === '/admin/api/onboarding/draft/ai' && req.method === 'POST') {
        const body = await readBody(req);
        const pageKey = String(body.pageKey || '').slice(0, 120);
        if (!pageKey) return sendJson(res, 400, { ok: false, error: 'pageKey is required' });
        const cfg = store.config || {};
        const st = ai.aiState(cfg);
        // Same notice rule: the "secret key is required" state surfaces
        // only when the feature is engaged with no key saved.
        if (!st.configured) return sendJson(res, 200, { ok: false, keyRequired: st.keyRequired, error: st.keyRequired ? 'Secret key is required — add the Meta Model API key in Configuration → Marina AI to use AI drafting.' : 'AI features are switched off in Configuration → Marina AI.' });
        try {
          const text = await ai.draftTextWithAi(cfg, `Draft website content for the page identified as "${pageKey}" for ${brand(cfg).brokerageName}, a brokerage that works only with 55+ communities in South Florida. Agent's notes: ${String(body.notes || '').slice(0, 800)}`);
          const out = await mutate((s) => { s.onboarding.drafts[pageKey] = { content: text, status: 'draft', updatedAt: nowIso(), via: 'ai' }; return { ok: true, draft: s.onboarding.drafts[pageKey] }; });
          return sendJson(res, 200, out);
        } catch (e) {
          return sendJson(res, 200, { ok: false, error: String(e.message || e) });
        }
      }
      if (p === '/admin/api/onboarding/draft/approve' && req.method === 'POST') {
        const body = await readBody(req);
        const pageKey = String(body.pageKey || '').slice(0, 120);
        const out = await mutate((s) => {
          const draft = s.onboarding.drafts[pageKey];
          if (!draft || draft.status === 'published') return { ok: false, error: 'No unpublished draft for that page.' };
          // Publish ONLY on this explicit Approve & publish action.
          const [kind, a, b] = pageKey.split(':');
          if (kind === 'page' && s.pages && s.pages[a]) { if (a === 'home') s.pages.home.heroSub = draft.content; else s.pages[a].bodyHtml = sanitizeCmsHtml(draft.content); }
          else if (kind === 'city') { const c = (s.communities || []).find((x) => x.slug === a); if (!c) return { ok: false, error: 'Unknown city in pageKey.' }; c.intro = draft.content; }
          else if (kind === 'sub') { const c = (s.communities || []).find((x) => x.slug === a); const sub = c && (c.subdivisions || []).find((x) => x.slug === b); if (!sub) return { ok: false, error: 'Unknown subdivision in pageKey.' }; sub.intro = draft.content; }
          else if (kind === 'pill') { const pg = (s.pillPages || []).find((x) => x.slug === a); if (!pg) return { ok: false, error: 'Unknown pill page in pageKey.' }; pg.overview = draft.content; }
          else return { ok: false, error: 'pageKey must look like page:buying, city:wellington, sub:wellington:olympia, or pill:boca-raton.' };
          draft.status = 'published';
          draft.publishedAt = nowIso();
          return { ok: true };
        });
        if (out.ok) rebuildStatic('draft-approve');
        return sendJson(res, out.ok ? 200 : 400, out);
      }
      return sendJson(res, 404, { error: 'Unknown admin endpoint' });
    }
    // ---- live chat (agent) ----
    if (p.startsWith('/api/admin/')) {
      if (!isAdmin) return sendJson(res, 401, { error: 'Agent sign-in required.' });
      const apiStore = readStore();
      const apiAcct = accountFor(apiStore, session.agent, session.v);
      if (!apiAcct) return sendJson(res, 401, { error: 'Sign-in is no longer valid — sign in again.' });
      if (!['GET', 'HEAD'].includes(req.method)) {
        const tok = String(req.headers['x-csrf-token'] || ''); const expect = String(session.csrf || '');
        if (!expect || tok.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(expect))) return sendJson(res, 403, { error: 'Security token missing or expired — reload the agent area and try again.' });
      }
      const apiIsOwner = apiAcct.role === 'owner';
      if ((p === '/api/admin/export/crm.json' || p === '/api/admin/export/crm.csv') && req.method === 'GET') {
        if (!apiIsOwner) return sendJson(res, 403, { error: 'Owner only — lead export is reserved for the brokerage owner.' });
        const onlyNew = u.searchParams.get('new') === '1';
        const onlyChanged = u.searchParams.get('changed') === '1';
        const withAnonymous = u.searchParams.get('anonymous') === '1';
        const idsParam = String(u.searchParams.get('ids') || '').slice(0, 20000);
        const idSet = idsParam ? new Set(idsParam.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 1000)) : null;
        const built = await mutate((store) => {
          const { records, stampedIds } = buildCrmExport(store, onlyNew, idSet, onlyChanged);
          const stamp = nowIso();
          for (const id of stampedIds) store.exports[id] = stamp;
          for (const r of records) if (!r.exportedAt) r.exportedAt = stamp;
          return { records, stamp, anonymous: withAnonymous ? buildAnonymousExport(store) : null };
        });
        if (p.endsWith('.json')) {
          return sendDownload(res, 'crm-export.json', 'application/json', JSON.stringify({ schemaVersion: 2, exportedAt: built.stamp, onlyNew, onlyChanged, count: built.records.length, leads: built.records, ...(built.anonymous ? { anonymousCount: built.anonymous.length, anonymousVisitors: built.anonymous } : {}) }, null, 1));
        }
        return sendDownload(res, 'crm-export.csv', 'text/csv', crmExportCsv(built.records));
      }
      if (p === '/api/admin/landing-pages' && req.method === 'GET') {
        const st = readStore();
        const pages = (st.landingPages || []).map((lp) => {
          let visits = 0, signups = 0;
          for (const v of Object.values(st.visitors)) for (const a of v.activity || []) {
            if (a.type === 'landing_visit' && a.detail && a.detail.slug === lp.slug) visits++;
            if (a.type === 'landing' && a.detail && a.detail.slug === lp.slug) signups++;
          }
          return Object.assign({}, lp, { visits, signups, url: '/lp/' + lp.slug });
        });
        return sendJson(res, 200, { landingPages: pages });
      }
      if (p === '/api/admin/landing-pages' && req.method === 'POST') {
        const body = await readBody(req);
        const out = await mutate((s) => {
          const slug = String(body.slug || '').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
          if (!slug || slug.length < 3) return { ok: false, error: 'A slug of at least 3 characters is required (letters, numbers, dashes)' };
          if (['admin','api','lp','blog','search','portal','agents','community','markets','open-houses','page','assets'].includes(slug)) return { ok: false, error: 'That slug is reserved — choose another' };
          if ((s.landingPages || []).some((x) => x.slug === slug)) return { ok: false, error: 'That slug is already in use' };
          const lp = { id: uid(), slug, headline: String(body.headline || '').slice(0, 200), subtext: String(body.subtext || '').slice(0, 500), criteria: { city: String((body.criteria || {}).city || '').slice(0, 80), zip: String((body.criteria || {}).zip || '').slice(0, 5), beds: (body.criteria || {}).beds || '', maxPrice: (body.criteria || {}).maxPrice || '', features: String((body.criteria || {}).features || '').slice(0, 200) }, createdAt: nowIso() };
          s.landingPages.push(lp);
          return { ok: true, landingPage: lp };
        });
        return sendJson(res, out.ok ? 200 : 400, out);
      }
      const lpDel = p.match(/^\/api\/admin\/landing-pages\/([^/]+)$/);
      if (lpDel && req.method === 'DELETE') {
        const id = decodeURIComponent(lpDel[1]);
        const out = await mutate((s) => {
          const i = (s.landingPages || []).findIndex((x) => x.id === id);
          if (i < 0) return { ok: false };
          s.landingPages.splice(i, 1);
          return { ok: true };
        });
        return sendJson(res, out.ok ? 200 : 404, out);
      }
      if (p === '/api/admin/open-houses' && req.method === 'GET') {
        const st = readStore();
        return sendJson(res, 200, { openHouses: (st.openHouses || []).map((o) => Object.assign({}, o, { rosterCount: openHouseRoster(st, o).length })) });
      }
      if (p === '/api/admin/open-houses' && req.method === 'POST') {
        const body = await readBody(req);
        const out = await mutate((s) => {
          const mls = String(body.mls || '').trim().slice(0, 30);
          const date = String(body.date || '').slice(0, 10);
          if (!mls || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'MLS# and a date (YYYY-MM-DD) are required' };
          const ohDate = new Date(date + 'T12:00:00Z');
          if (Number.isNaN(ohDate.getTime()) || ohDate.toISOString().slice(0, 10) !== date) return { ok: false, error: 'Enter a valid calendar date' };
          if (date < new Date().toISOString().slice(0, 10)) return { ok: false, error: 'Open house date cannot be in the past' };
          const parseOhTime = (v) => { const m = String(v || '').trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i); if (!m) return null; let h = Number(m[1]); const min = Number(m[2] || 0); if (min > 59 || h > 23 || (m[3] && (h < 1 || h > 12))) return null; if (m[3]) { if (/pm/i.test(m[3]) && h < 12) h += 12; if (/am/i.test(m[3]) && h === 12) h = 0; } return h * 60 + min; };
          const ohStart = body.start ? parseOhTime(body.start) : null;
          const ohEnd = body.end ? parseOhTime(body.end) : null;
          if ((body.start && ohStart == null) || (body.end && ohEnd == null)) return { ok: false, error: 'Start/end times must look like 11:00 AM or 14:00' };
          if (ohStart != null && ohEnd != null && ohEnd <= ohStart) return { ok: false, error: 'End time must be after start time' };
          const o = { id: uid(), mls, key: String(body.key || '').slice(0, 80), address: String(body.address || '').slice(0, 200), date, start: String(body.start || '').slice(0, 20), end: String(body.end || '').slice(0, 20), source: 'office', remindedTo: [], createdAt: nowIso() };
          s.openHouses.push(o);
          return { ok: true, openHouse: o };
        });
        return sendJson(res, out.ok ? 200 : 400, out);
      }
      const ohM = p.match(/^\/api\/admin\/open-houses\/([^/]+)(\/roster|\/remind)?$/);
      if (ohM) {
        const id = decodeURIComponent(ohM[1]);
        const sub = ohM[2] || '';
        if (req.method === 'DELETE' && !sub) {
          const out = await mutate((s) => {
            const i = (s.openHouses || []).findIndex((x) => x.id === id);
            if (i < 0) return { ok: false };
            s.openHouses.splice(i, 1);
            return { ok: true };
          });
          return sendJson(res, out.ok ? 200 : 404, out);
        }
        if (req.method === 'GET' && sub === '/roster') {
          const st = readStore();
          const o = (st.openHouses || []).find((x) => x.id === id);
          if (!o) return sendJson(res, 404, { error: 'Open house not found' });
          return sendJson(res, 200, { openHouse: o, roster: openHouseRoster(st, o) });
        }
        if (req.method === 'POST' && sub === '/remind') {
          const st = readStore();
          const o = (st.openHouses || []).find((x) => x.id === id);
          if (!o) return sendJson(res, 404, { error: 'Open house not found' });
          const cfg = st.config || {};
          if (!featureOn(st, 'emailNotifications')) return sendJson(res, 503, { ok: false, error: 'Email notifications are turned off', sent: 0, skipped: 0 });
          if (!smtpReady(cfg)) return sendJson(res, 200, { ok: false, error: 'SMTP is not configured — reminders cannot be sent yet. Fill in Configuration → SMTP first.', sent: 0, skipped: 0 });
          const roster = openHouseRoster(st, o).filter((r) => r.email && !r.reminded);
          let sent = 0, failed = 0;
          const sentIds = [];
          for (const r of roster) {
            const first = (r.name || '').split(' ')[0];
            const text = [
              `Hi ${first || 'there'} — a quick reminder from ${brand(cfg).shortName}:`,
              '',
              `🏠 Open house ${o.date}${o.start ? ' · ' + o.start : ''}${o.end ? '–' + o.end : ''}`,
              `${o.address || 'MLS# ' + o.mls}`,
              '',
              `We hope to see you there! Questions, or want a private showing instead? Call or text ${brand(cfg).phone}.`,
              '',
              '— ' + brand(cfg).brokerageName
            ].join('\n');
            try { await sendMail(cfg.smtp, { to: r.email, subject: `Reminder: open house ${o.date} — ${o.address || 'MLS# ' + o.mls}`, text }); sent++; sentIds.push(r.leadId); }
            catch (e) { failed++; console.error('open house reminder failed:', e.message); }
          }
          if (sentIds.length) {
            await mutate((s) => {
              const oo = (s.openHouses || []).find((x) => x.id === id);
              if (oo) { oo.remindedTo = Array.from(new Set([...(oo.remindedTo || []), ...sentIds])); oo.reminderSentAt = nowIso(); }
              for (const leadId of sentIds) {
                const lead = s.leads[leadId];
                if (lead) logActivity(s, lead.visitorId, 'open_house', { action: 'reminder', mls: o.mls, address: o.address, date: o.date });
              }
            });
          }
          return sendJson(res, 200, { ok: failed === 0, sent, failed, skipped: openHouseRoster(readStore(), o).filter((r) => !r.email).length });
        }
      }
      if (p === '/api/admin/chats' && req.method === 'GET') {
        await applyChatFallbacks();
        const store = readStore();
        const rank = { waiting: 0, open: 1, closed: 2 };
        const chats = (store.chats || []).map(chatSummary).sort((a, b) => (rank[a.status] - rank[b.status]) || (b.updatedAt || '').localeCompare(a.updatedAt || ''));
        return sendJson(res, 200, { chats });
      }
      const cm = p.match(/^\/api\/admin\/chats\/([^/]+)(?:\/(reply|close))?$/);
      if (cm) {
        const id = decodeURIComponent(cm[1]);
        const action = cm[2] || '';
        if (req.method === 'GET' && !action) {
          await applyChatFallbacks();
          const out = await mutate((store) => {
            const chat = (store.chats || []).find((c) => c.id === id);
            if (!chat) return { ok: false };
            chat.agentUnread = 0;
            return { ok: true, chat: Object.assign(chatSummary(chat), { messages: chat.messages.map(publicChatMessage) }) };
          });
          return sendJson(res, out.ok ? 200 : 404, out);
        }
        if (req.method === 'POST' && action === 'reply') {
          const body = await readBody(req);
          const out = await mutate((store) => {
            const chat = (store.chats || []).find((c) => c.id === id);
            if (!chat) return { ok: false, error: 'Chat not found' };
            if (chat.status === 'closed') return { ok: false, error: 'This chat is closed' };
            const text = String(body.text || '').trim().slice(0, 2000);
            if (!text) return { ok: false, error: 'Empty message' };
            chat.messages.push({ from: 'agent', text, at: nowIso() });
            if (chat.status === 'waiting') chat.status = 'open';
            chat.agentUnread = 0;
            chat.visitorUnread = (chat.visitorUnread || 0) + 1;
            chat.updatedAt = nowIso();
            return { ok: true, index: chat.messages.length - 1, status: chat.status };
          });
          return sendJson(res, out.ok ? 200 : 404, out);
        }
        if (req.method === 'POST' && action === 'close') {
          const out = await mutate((store) => {
            const chat = (store.chats || []).find((c) => c.id === id);
            if (!chat) return { ok: false };
            if (chat.status !== 'closed') {
              chat.status = 'closed';
              chat.messages.push({ from: 'system', text: `This chat was closed by the agent. Thanks for chatting with ${brand(store.config).shortName} — call or text ${brand(store.config).phone} anytime!`, at: nowIso() });
              chat.visitorUnread = (chat.visitorUnread || 0) + 1;
              chat.agentUnread = 0;
              chat.updatedAt = nowIso();
              logActivity(store, chat.visitorId, 'live_chat', { action: 'closed', chatId: chat.id });
            }
            return { ok: true, status: chat.status };
          });
          return sendJson(res, out.ok ? 200 : 404, out);
        }
      }
      return sendJson(res, 404, { error: 'Unknown admin endpoint' });
    }
    // /admin is the React agent area now that routes are real paths
    // (reload must not swap UIs); vanilla fallback moved, not deleted.
    if (p === '/admin/vanilla' || p === '/admin/vanilla/') {
      return serveStatic(req, res, '/admin.html') || sendHtml(res, 404, 'Not found');
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && (p === '/admin' || p === '/admin/')) {
      try { let shell = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8'); shell = shell.replace(/<link rel="canonical"[^>]*>/, '').replace('</head>', '<meta name="robots" content="noindex,nofollow" /></head>'); return sendBody(res, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }, shell); } catch { return sendHtml(res, 404, 'Not found'); }
    }

    // ---- robots.txt + sitemap.xml ----
    if ((req.method === 'GET' || req.method === 'HEAD') && p === '/robots.txt') {
      // App/data surfaces stay out; guides and content pages are open to
      // every crawler, AI search included. /api/site and the market
      // numbers are open because Google runs the page's JavaScript, and
      // without them it saw an error where the page should be (Dec 22,
      // 2026 audit). Training-crawler policy is
      // the owner's open decision, so no named blocks are added yet.
      return sendText(res, 200, 'text/plain; charset=utf-8',
        `User-agent: *\nAllow: /\nDisallow: /api/\nAllow: /api/site\nAllow: /api/market/\nAllow: /api/blog/\nDisallow: /admin\nDisallow: /portal\nDisallow: /share/\nDisallow: /lead-json\nDisallow: /listing/\nDisallow: /search\nDisallow: /sold\nDisallow: /unsubscribe/\n\n${DEMO ? '' : `Sitemap: ${SITE_URL}/sitemap.xml\n`}`);
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && p === '/sitemap.xml') {
      ensureStaticFresh();
      // The generator owns the sitemap now that the blog and Finance have
      // real files. The server used to merge 61 blog URLs
      // on top of the manifest, and every one of them served an empty
      // shell canonicalised to home. If a URL isn't in the manifest, it
      // doesn't get submitted.
      return sendText(res, 200, 'application/xml; charset=utf-8', staticPages.sitemapXml());
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && p === '/llms.txt') {
      ensureStaticFresh();
      return sendText(res, 200, 'text/plain; charset=utf-8', staticPages.llmsTxt(readStore()));
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && indexnow.key() && p === `/${indexnow.key()}.txt`) return sendText(res, 200, 'text/plain; charset=utf-8', indexnow.key());

    // ---- static HTML pages, then the app ----
    // One address per page: /directory/ is /directory.
    if ((req.method === 'GET' || req.method === 'HEAD') && p.length > 1 && p.endsWith('/') && !p.startsWith('/api/') && !p.startsWith('/admin')) {
      res.writeHead(301, Object.assign({}, securityHeaders(req), { Location: '/' + p.replace(/^\/+|\/+$/g, '') + u.search }));
      return res.end();
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (p.startsWith('/uploads/')) {
        const name = path.basename(decodeURIComponent(p.slice('/uploads/'.length)));
        const file = path.join(UPLOAD_DIR, name);
        if (name && fs.existsSync(file) && fs.statSync(file).isFile()) {
          const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
          return sendBody(res, 200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=3600' }, fs.readFileSync(file));
        }
      }
      // Generated content files first: the crawler and the person get the
      // same complete HTML; JavaScript then takes over live listings.
      ensureStaticFresh();
      const staticFile = staticPages.routeFile(p);
      if (staticFile) {
        return sendBody(res, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }, fs.readFileSync(staticFile));
      }
      // An article folded into a fuller one sends its readers, and its
      // search history, to the one that replaced it.
      if (p.startsWith('/blog/')) {
        const posts = readStore().blogPosts || [];
        const old = posts.find((x) => x.slug === p.slice(6) && x.published === false && x.redirectTo);
        if (old && staticPages.routeFile(`/blog/${old.redirectTo}`)) {
          res.writeHead(301, Object.assign({}, securityHeaders(req), { Location: `/blog/${old.redirectTo}` }));
          return res.end();
        }
      }
      // Real 404s for content shapes that don't exist (no soft 404s).
      if (/^\/(community|market|pill|page|blog)\//.test(p) || p === '/community' || p === '/market' || p === '/pill') {
        return sendHtml(res, 404, staticPages.notFoundHtml(readStore()));
      }
      if (serveStatic(req, res, p)) { setVid(); return; }
      if (!p.startsWith('/api') && !p.startsWith('/admin') && !p.startsWith('/unsubscribe')) {
        // Anything that isn't one of the app's own screens doesn't exist.
        // It used to answer 200 with the home page's canonical, which
        // search engines treat as an endless supply of duplicate homes.
        if (p !== '/' && !/^\/(search|sold|portal|share|lead-json|listing|seller|open-houses|agents|lp)(\/|$)/.test(p)) return sendHtml(res, 404, staticPages.notFoundHtml(readStore()));
        setVid();
        // App routes are not indexable content: search/sold/portal/share/
        // listing detail carry noindex in the shell we actually send.
        try {
          let shell = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
          if (p !== '/') {
            // Agents belong here for now: the feature ships
            // off and the roster has no photos or bios, so there's no
            // profile worth indexing and no static file to index. The
            // shell has to say so itself — seoHead.ts only fixes the head
            // after JavaScript runs, and a crawler that doesn't run it was
            // getting an indexable shell canonicalised to home.
            shell = shell.replace(/<link rel="canonical"[^>]*>/, '').replace('</head>', '<meta name="robots" content="noindex,follow" /></head>');
          }
          return sendBody(res, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }, shell);
        } catch { return sendHtml(res, 404, 'Not found'); }
      }
    }
    return sendJson(res, 404, { error: 'Not found' });
  } catch (e) {
    console.error(e);
    return sendJson(res, 500, { error: 'Something went wrong on our side — please try again shortly.' });
  }
}

function unsubscribePage(found, token, cfg) {
  const b = brand(cfg);
  const inner = found
    ? `<h1>You're unsubscribed</h1><p>You won't receive search-alert emails for that saved search anymore. This has been recorded on your ${b.shortName} profile.</p><p><button onclick="unsubAll()">Unsubscribe from ALL my search alerts</button></p><p id="msg"></p><p><a href="/">Back to ${b.shortName}</a></p>`
    : `<h1>Link not recognized</h1><p>This unsubscribe link is invalid or has already been used. <a href="/">Back to ${b.shortName}</a></p>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribe — ${b.shortName}</title><style>body{font-family:system-ui,sans-serif;background:#0c3a42;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}main{background:#fff;color:#123;max-width:520px;padding:36px;border-radius:14px;margin:16px}button{background:#c8102e;color:#fff;border:0;padding:12px 18px;border-radius:8px;cursor:pointer}a{color:#0b5cad}</style></head><body><main>${inner}</main><script>async function unsubAll(){const r=await fetch('/api/unsubscribe-all',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:${JSON.stringify(token)}})});document.getElementById('msg').textContent=r.ok?'Done — all your search alerts are off.':"That didn't work — please contact us at ${b.phone}.";}</script></body></html>`;
}

// Saved-search alerts scheduler: hourly in-process check;
// alerts.js itself enforces per-search cadence (Daily >=20h, Weekly,
// Bi-weekly, Monthly) and sends nothing without SMTP. The timer only
// invokes the runner when SMTP is configured in the store AND a Spark
// token is present, so an unconfigured site never sends or scans.
let alertsRunning = false;
async function maybeRunAlerts() {
  if (alertsRunning) return;
  try {
    const alertStore = readStore();
    if (!featureOn(alertStore, 'savedSearchAlerts') || !featureOn(alertStore, 'emailNotifications')) return;
    const cfg = (alertStore.config || {}).smtp || {};
    if (!cfg.host || !cfg.fromEmail) return;
    if (!process.env.SPARK_ACCESS_TOKEN) return;
    alertsRunning = true;
    await require('./alerts').runAlerts();
  } catch (e) {
    console.error('alerts scheduler:', e && e.message);
  } finally {
    alertsRunning = false;
  }
}
setTimeout(maybeRunAlerts, 5 * 60 * 1000).unref();
setInterval(maybeRunAlerts, 60 * 60 * 1000).unref();

// Boot: bring corrected seed text into a store saved by an earlier
// release, where nobody has edited it. A fresh store has nothing to do.
(async () => {
  try {
    if (!fs.existsSync(STORE_FILE_PATH)) return;
    if (require('./lib/seed-update').applySeedUpdates(readStore()).changed === 0) return;
    const r = await mutate((s) => require('./lib/seed-update').applySeedUpdates(s));
    if (r) console.log(`[content] updated ${r.changed} guide(s), page(s) and article(s) to version ${r.version}; ${r.kept || 0} edited field(s) left as they were`);
  } catch (e) { console.error('[content] seed update skipped:', e && e.message); }
})();
// Boot: rebuild static pages if the disk wiped them or the store moved.
try { const out = staticPages.ensure(readStore()); noteStoreMtime(); announce(out); console.log(`[static-pages] boot: ${out.rebuilt ? 'rebuilt' : 'current'} — ${out.pages} pages${out.ms ? ` in ${out.ms}ms` : ''}`); } catch (e) { console.error('[static-pages] boot ensure failed:', e); }
server.listen(PORT, () => console.log(`Second Shore IDX listening on port ${PORT}`));
