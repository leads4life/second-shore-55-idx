'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { regionName } = require('./counties');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const STORE_FILE = process.env.STORE_FILE || path.join(DATA_DIR, 'store.json');
const SEED_PAGES = path.join(__dirname, '..', 'content', 'pages.json');
const SEED_COMMUNITIES = path.join(__dirname, '..', 'content', 'communities-seed.json');
const SEED_PILLS = path.join(__dirname, '..', 'content', 'pills.json');
const SEED_BLOG = path.join(__dirname, '..', 'content', 'blog-posts.json');
const SEED_HOME_CARDS = path.join(__dirname, '..', 'content', 'home-cards.json');

// Social links as delivered: the
// firm has no social pages yet, so every network is '#' (no guessed URL)
// until the owner replaces them with real addresses in Configuration → Social links.
// Nine glyphs render: Facebook, Instagram, X, YouTube, LinkedIn, TikTok,
// Pinterest, Threads, Google.
function defaultSocial() {
  return {
    facebook: '#',
    instagram: '#',
    x: '#',
    youtube: '#',
    linkedin: '#',
    tiktok: '#',
    pinterest: '#',
    threads: '#',
    google: '#'
  };
}

// Blog categories — UNIVERSAL RULE: the site must
// spin off for anyone, so categories, branding, brokerage name, phone,
// and content live in Configuration/store, never hard-coded into
// code/templates. BLOG_CATEGORIES below is ONLY the seed default for a
// fresh store. The source of truth at runtime is store.blogCategories
// (see storeBlogCategories); an agent changes categories in the agent
// area, and the same blog structure then works for a different agent or
// a different business with only config/store changes. Blog posts are
// general information about buying and selling homes, renting, and
// related topics — NOT listings, NOT guide pages, NO IDX feed.
const BLOG_CATEGORIES = ['Age Rules', 'Choosing a Community', 'Condos and Associations', 'Buying', 'Selling', 'Money and Taxes', 'Downsizing', 'Florida Living'];
function storeBlogCategories(store) {
  const c = store && store.blogCategories;
  if (Array.isArray(c) && c.length && c.every((x) => typeof x === 'string' && x.trim())) return c.map((x) => x.trim().slice(0, 40));
  return BLOG_CATEGORIES.slice();
}
function cleanBlogCategories(v) {
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const x of v) { const t = String(x || '').trim().slice(0, 40); if (t && !out.includes(t)) out.push(t); }
  return out.length ? out.slice(0, 20) : null;
}

// Feature switches: anything broken or unconfigured
// ships OFF until it is solved and tested; working features ship ON and
// can be switched off in an emergency. Missing/invalid values in an old
// store fall back to these defaults. Marina AI is deliberately NOT a switch
// here — the owner's no-AI rule keeps it dormant regardless of these flags.
const FEATURE_DEFAULTS = Object.freeze({
  emailNotifications: false,
  savedSearchAlerts: false,
  campaigns: false,
  smsAlerts: false,
  mcp: false,
  socialSignIn: false,
  blog: true,
  openHouses: false,
  leadDistribution: false,
  crmWebhook: false,
  retargeting: false,
  behavioralTriggers: false,
  agentPages: false,
  registrationGate: true,
  portal: true,
  liveChat: true,
  joyChat: true,
  contactForm: true,
  sellerEstimate: true,
  // Recently Sold: OFF by
  // default until BeachesMLS confirms sold display in writing. This seed
  // default is what a wiped Render Free store falls back to, so a restart
  // can never turn sold back on. Off hides every sold surface (page, API,
  // nav, footer, market and listing-detail links, sold strip). The admin
  // switch still turns it on later without a redeploy.
  soldDisplay: false,
  // Market statistics calculated from listing data.
  // On, with honest math and a visible methodology, while the owner's question
  // to BeachesMLS is open: an IDX agreement that allows displaying
  // listings doesn't automatically allow publishing medians derived from
  // them. Turning this off leaves the counts, which are the same listings
  // search shows, and takes the calculated numbers down with no redeploy.
  marketDerivatives: true,
  // Community 3D: opt-in Google photorealistic view on
  // subdivision guides that have a sourced centre. Off until the owner
  // has a restricted Google browser key and has seen it work; the
  // switch alone shows nothing, because the public flag also requires
  // a key (server.js publicFeatures).
  community3d: false
});
function normalizeFeatures(input) {
  const out = { ...FEATURE_DEFAULTS };
  if (input && typeof input === 'object') {
    for (const key of Object.keys(FEATURE_DEFAULTS)) {
      if (typeof input[key] === 'boolean') out[key] = input[key];
    }
  }
  return out;
}

// Round-robin lead distribution roster. Empty until real licensed agents
// are added in Configuration; no invented names.
// leadDistribution switch stays OFF until the owner enables it.
// `pointer` is the next index into the active-agent list and advances
// only on round-robin picks (never on area matches or manual reassigns).
function normalizeLeadDistribution(input) {
  const src = input && typeof input === 'object' ? input : {};
  const agents = [];
  if (Array.isArray(src.agents)) {
    for (const raw of src.agents.slice(0, 100)) {
      if (!raw || typeof raw !== 'object') continue;
      const name = String(raw.name || '').trim().slice(0, 120);
      const email = String(raw.email || '').trim().slice(0, 160);
      if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
      if (agents.some((a) => a.email.toLowerCase() === email.toLowerCase())) continue;
      const areas = [];
      const rawAreas = Array.isArray(raw.areas) ? raw.areas : String(raw.areas || '').split(',');
      for (const area of rawAreas) {
        const t = String(area || '').trim().slice(0, 80);
        if (t && !areas.some((x) => x.toLowerCase() === t.toLowerCase())) areas.push(t);
        if (areas.length >= 30) break;
      }
      const sources = [];
      const rawSources = Array.isArray(raw.sources) ? raw.sources : String(raw.sources || '').split(',');
      for (const s of rawSources) { const t = String(s || '').trim().slice(0, 60); if (t && !sources.some((x) => x.toLowerCase() === t.toLowerCase())) sources.push(t); if (sources.length >= 20) break; }
      const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : 0; };
      agents.push({ name, email, active: raw.active !== false, areas, sources, minPrice: num(raw.minPrice), maxPrice: num(raw.maxPrice), dailyCap: num(raw.dailyCap), photoUrl: String(raw.photoUrl || '').trim().slice(0, 500), bio: String(raw.bio || '').trim().slice(0, 2000) });
    }
  }
  const pointer = Number.isInteger(src.pointer) && src.pointer >= 0 ? src.pointer : 0;
  const idle = Number(src.idleReassignHours);
  return { agents, pointer, idleReassignHours: Number.isFinite(idle) && idle > 0 ? Math.min(720, idle) : 0 };
}

// Parsed once, cloned per call: defaultStore() runs on every readStore().
let seedBlogText = null;
function seedBlogPosts() {
  if (seedBlogText === null) {
    try { seedBlogText = fs.readFileSync(SEED_BLOG, 'utf8'); JSON.parse(seedBlogText); }
    catch { seedBlogText = '[]'; }
  }
  return JSON.parse(seedBlogText);
}

function defaultStore() {
  return {
    visitors: {},
    leads: {},
    inquiries: [],
    chats: [],
    exports: {},
    savedSearches: [],
    landingPages: [],
    openHouses: [],
    shares: [],
    // Back-end login (username + salted PBKDF2 hash, created by the one-time
    // first-run setup). null until the owner claims the back end. The setup
    // account is the OWNER (role: 'owner'); additional agent accounts live
    // in agentAccounts below. An agentAuth record without a role (created
    // before the owner/agent split) is treated as the owner.
    agentAuth: null,
    // Additional agent accounts, created by the owner only. Same shape as
    // agentAuth (username + salt + PBKDF2 hash, never a plain-text
    // password), role always 'agent'. Agents see the lead list and work
    // chats, but lead detail, lead export, Configuration and MCP Admin
    // are owner-only (enforced server-side, not just hidden in the UI).
    agentAccounts: [],
    // Visitor portal accounts: email login + salted PBKDF2
    // hash only, linked to a lead + primary visitorId. Optional: the
    // registration gate still works with name/email alone; an account
    // adds sign-in from another browser/device and session revocation
    // via tokenVersion. See lib/portal-auth.js.
    userAccounts: [],
    // Outreach campaigns (distinct from campaign landing pages in
    // landingPages, which are MCP's "campaigns"). Draft by default; one
    // active at a time; send/schedule is recorded as pending and never
    // actually sends until SMTP is configured AND the owner approves the exact
    // text in Gmail. Fields: id, name, subject, message,
    // city, type, minPrice, maxPrice, beds, landingPageSlug, status
    // (draft|active|archived), sendState ('pending'), scheduledAt,
    // audienceCountSnapshot, createdBy, createdAt, activatedAt.
    campaigns: [],
    // Append-only Configuration/switch change log (owner-only view).
    // Secret values are never recorded, only that a secret changed.
    configChangeLog: [],
    // MCP keys generated in Configuration → MCP Keys: SHA-256 hashes ONLY.
    // The plaintext key is shown to the signed-in agent once at generation
    // and is never stored, logged, or returned by any endpoint afterwards.
    // Empty strings mean no generated key for that scope (.env secrets,
    // when set, still work alongside these).
    mcp: { writeHash: '', readHash: '' },
    // Startup Onboarding (inside the Configuration area): answers, private
    // attachment metadata, and per-page content drafts that publish ONLY on
    // an explicit Approve & publish — never over existing compiled content
    // on their own.
    onboarding: { setupComplete: false, answers: {}, attachments: [], drafts: {} },
    // Future-Agent Onboarding:
    // a questionnaire for a FUTURE agent on a FUTURE, separate instance.
    // It is dormant by default and NEVER applies to this instance: answers
    // here are a build brief only and are never merged into config,
    // branding, socials, pages, or communities, and never overwrite live
    // content. The IDX token is NEVER stored here — it lives only in the
    // server .env as FUTURE_AGENT_SPARK_TOKEN (see server.js), and the
    // masked profile below reports only idxTokenSet: true/false.
    // Universal rule: brokerage, branding, phone, domain, and content live
    // in Configuration/store/.env only, never hard-coded in code/templates.
    futureOnboarding: { questionnaire: {}, profileComplete: false, updatedAt: null, idxTokenSet: false },
    // Sample-listings snapshot for sample mode (dashboard switch).
    sampleSnapshot: { at: null, listings: [] },
    config: {
      smtp: { host: '', port: 587, encryption: 'starttls', username: '', password: '', fromName: 'Second Shore Realty', fromEmail: '', replyTo: '' },
      email: { defaultFrequency: 'Daily', footer: 'Second Shore Realty · 55+ communities in ' + regionName() + ' · 561-555-0155 (demo number)', ownerAlertEmail: '', smsGatewayEmail: '' },
      site: { gateViews: 2, chatbot: true, idxDisclaimer: '', soldDisclaimer: '', sampleMode: false },
      social: defaultSocial(),
      twilio: { enabled: false, accountSid: '', authToken: '', fromNumber: '', alertPhone: '' },
      features: { ...FEATURE_DEFAULTS },
      distribution: { agents: [], pointer: 0, idleReassignHours: 0 },
      crmWebhook: { url: '', secret: '' },
      analytics: { metaPixelId: '', googleTagId: '' },
      ai: { enabled: false, apiKey: '', model: '', baseUrl: '' },
      // Google Maps browser key for Community 3D. A browser key is
      // visible in page source by design; website/API restrictions and
      // quota caps in Google Cloud are what protect it. It's still
      // treated like the other keys here: masked in Configuration,
      // never written to the change log, never in the repo. The
      // GOOGLE_MAPS_3D_API_KEY environment variable, when set, wins
      // over this value so a store wipe can't lose it.
      maps3d: { apiKey: '' },
      branding: { navLogo: '', shortName: 'Second Shore', phone: '561-555-0155', brokerageName: 'Second Shore Realty', licenceLine: 'Demo site. Florida license numbers go here.', brokerName: '', yearsExperience: 0, images: { hero: '/assets/hero-second-shore.webp' } }  // starter: hero-second-shore, set via Configuration (Hero Image picker)
    },
    pages: null,
    communities: null,
    pillPages: null,
    // Seed text lives in content/blog-posts.json.
    // Blog posts: {id, slug, title, category, date, body, published,
    // createdAt, updatedAt}. Body is plain text (rendered paragraph by
    // paragraph, escaped) — never a listing, never an IDX feed.
    blogPosts: seedBlogPosts(),
    // Blog categories, configurable in the agent area (CMS). This is the
    // runtime source of truth; BLOG_CATEGORIES is only the fresh-store seed.
    blogCategories: BLOG_CATEGORIES.slice()
  };
}


// Untouched-seed page migration. Updating
// content/pages.json alone changes nothing on a store that already
// seeded, and overwriting store.pages would destroy admin edits, so the
// migration recognizes the old seed by fingerprint and replaces only
// pages nobody has touched. An edited page keeps its words exactly; it
// still gains the single-source rendering, because React and the static
// generator now read the same bodyHtml either way. A missing welcomeHtml
// is filled in for the same reason the home cards were: the field is new,
// so its absence can't be an edit.
// New site: no earlier seed text exists yet. After a wording change in
// content/, scripts/seed-fingerprints.js records the old versions.
const OLD_SEED_PAGES = {};
const OLD_SEED_HERO_SUB = '';
function fingerprint(v) { return crypto.createHash('sha256').update(String(v || '')).digest('hex'); }
function migrateUntouchedSeedPages(store) {
  if (!store.pages || typeof store.pages !== 'object') return store;
  let seed = null;
  const loadSeed = () => {
    if (seed === null) { try { seed = JSON.parse(fs.readFileSync(SEED_PAGES, 'utf8')); } catch { seed = {}; } }
    return seed;
  };
  for (const [key, hash] of Object.entries(OLD_SEED_PAGES)) {
    const page = store.pages[key];
    if (page && typeof page.bodyHtml === 'string' && fingerprint(page.bodyHtml) === hash && loadSeed()[key]) {
      // The whole page, title and description included, and the duplicate
      // testimonials quotes array goes with it. Nothing is deleted from
      // disk: the previous store is in the rotating backups.
      store.pages[key] = { ...loadSeed()[key] };
    }
  }
  const home = store.pages.home;
  if (home && typeof home === 'object') {
    if (typeof home.heroSub === 'string' && fingerprint(home.heroSub) === OLD_SEED_HERO_SUB && loadSeed().home) {
      home.heroSub = loadSeed().home.heroSub;
    }
    if (typeof home.welcomeHtml !== 'string' && loadSeed().home) home.welcomeHtml = loadSeed().home.welcomeHtml || '';
  }
  return store;
}

function seedIfNeeded(store) {
  if (!store.pages) {
    try { store.pages = JSON.parse(fs.readFileSync(SEED_PAGES, 'utf8')); }
    catch { store.pages = {}; }
  }
  if (!store.communities) {
    try { store.communities = JSON.parse(fs.readFileSync(SEED_COMMUNITIES, 'utf8')); }
    catch { store.communities = []; }
  }
  if (!store.pillPages) {
    try { store.pillPages = JSON.parse(fs.readFileSync(SEED_PILLS, 'utf8')); }
    catch { store.pillPages = []; }
  }
  // Home-page Communities cards (with inner links) seed into pages.home.
  if (store.pages && store.pages.home && !Array.isArray(store.pages.home.cards)) {
    try { store.pages.home.cards = JSON.parse(fs.readFileSync(SEED_HOME_CARDS, 'utf8')); }
    catch { store.pages.home.cards = []; }
  }
  return migrateUntouchedSeedPages(store);
}

function mergeConfig(parsed) {
  const dc = defaultStore().config;
  const pc = (parsed && parsed.config) || {};
  return {
    smtp: Object.assign({}, dc.smtp, pc.smtp || {}),
    email: Object.assign({}, dc.email, pc.email || {}),
    site: Object.assign({}, dc.site, pc.site || {}),
    social: Object.assign({}, dc.social, pc.social || {}),
    twilio: Object.assign({}, dc.twilio, pc.twilio || {}),
    features: normalizeFeatures(pc.features),
    distribution: normalizeLeadDistribution(pc.distribution),
    crmWebhook: { url: String((pc.crmWebhook || {}).url || '').trim().slice(0, 500), secret: String((pc.crmWebhook || {}).secret || '').slice(0, 200) },
    analytics: { metaPixelId: String((pc.analytics || {}).metaPixelId || '').trim().slice(0, 60), googleTagId: String((pc.analytics || {}).googleTagId || '').trim().slice(0, 60) },
    ai: Object.assign({}, dc.ai, pc.ai || {}),
    maps3d: { apiKey: String((pc.maps3d || {}).apiKey || '').trim().slice(0, 200) },
    branding: {
      navLogo: (pc.branding && pc.branding.navLogo) || '',
      shortName: String((pc.branding && pc.branding.shortName) || dc.branding.shortName).slice(0, 80),
      phone: String((pc.branding && pc.branding.phone) || dc.branding.phone).slice(0, 40),
      brokerageName: String((pc.branding && pc.branding.brokerageName) || dc.branding.brokerageName).slice(0, 120),
      licenceLine: String((pc.branding && pc.branding.licenceLine) || dc.branding.licenceLine).slice(0, 160),
      brokerName: String((pc.branding && pc.branding.brokerName) || dc.branding.brokerName).slice(0, 80),
      // One number for every years-of-experience claim (Dec 20 audit: the
      // indexed seed said over 30, every screen said 20+). 20 is the
      // conservative figure the home seed and the whole visitor site
      // already used; what it counts — the owner licensed since when, or the
      // team combined — is the owner's to settle, and he settles it here once.
      yearsExperience: (() => { const n = Number(pc.branding && pc.branding.yearsExperience); return Number.isFinite(n) && n > 0 ? Math.min(80, Math.round(n)) : dc.branding.yearsExperience; })(),
      images: Object.assign({}, dc.branding.images, (pc.branding && pc.branding.images) || {})
    }
  };
}

function readStore() {
  // Fail closed on corruption: the old catch-all silently
  // reset a corrupt store to defaults, which would lose every lead on
  // the next write. A missing file still means first run; anything else
  // throws so requests 500 and nothing overwrites the damaged file.
  // Recover with scripts/store-backup.js (backups live in DATA_DIR/backups).
  let raw;
  try { raw = fs.readFileSync(STORE_FILE, 'utf8'); }
  catch (e) {
    if (e && e.code === 'ENOENT') return seedIfNeeded(defaultStore());
    throw e;
  }
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch (e) {
    throw new Error('Store file is corrupt (' + STORE_FILE + '): ' + e.message + '. Refusing to reset it. Restore a backup from ' + BACKUP_DIR + ' with scripts/store-backup.js.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Store file is not a JSON object (' + STORE_FILE + '). Refusing to reset it; restore a backup with scripts/store-backup.js.');
  {

    const store = Object.assign(defaultStore(), parsed);
    store.config = mergeConfig(parsed);
    if (!Array.isArray(store.chats)) store.chats = [];
    if (!Array.isArray(store.landingPages)) store.landingPages = [];
    if (!Array.isArray(store.openHouses)) store.openHouses = [];
    if (!Array.isArray(store.shares)) store.shares = [];
    if (!store.exports || typeof store.exports !== 'object') store.exports = {};
    if (!('agentAuth' in store)) store.agentAuth = null;
    if (!Array.isArray(store.agentAccounts)) store.agentAccounts = [];
    if (!Array.isArray(store.userAccounts)) store.userAccounts = [];
    if (!Array.isArray(store.campaigns)) store.campaigns = [];
    if (!Array.isArray(store.configChangeLog)) store.configChangeLog = [];
    if (!store.mcp || typeof store.mcp !== 'object') store.mcp = { writeHash: '', readHash: '' };
    if (typeof store.mcp.writeHash !== 'string') store.mcp.writeHash = '';
    if (typeof store.mcp.readHash !== 'string') store.mcp.readHash = '';
    if (!store.onboarding || typeof store.onboarding !== 'object') store.onboarding = defaultStore().onboarding;
    if (!Array.isArray(store.onboarding.attachments)) store.onboarding.attachments = [];
    if (!store.onboarding.drafts || typeof store.onboarding.drafts !== 'object') store.onboarding.drafts = {};
    if (!store.onboarding.answers || typeof store.onboarding.answers !== 'object') store.onboarding.answers = {};
    if (!store.futureOnboarding || typeof store.futureOnboarding !== 'object') store.futureOnboarding = defaultStore().futureOnboarding;
    if (!store.futureOnboarding.questionnaire || typeof store.futureOnboarding.questionnaire !== 'object') store.futureOnboarding.questionnaire = {};
    if (typeof store.futureOnboarding.idxTokenSet !== 'boolean') store.futureOnboarding.idxTokenSet = false;
    if (!store.sampleSnapshot || typeof store.sampleSnapshot !== 'object') store.sampleSnapshot = { at: null, listings: [] };
    if (!Array.isArray(store.sampleSnapshot.listings)) store.sampleSnapshot.listings = [];
    if (!Array.isArray(store.blogPosts)) store.blogPosts = [];
    store.blogCategories = storeBlogCategories(store);
    return seedIfNeeded(store);
  }
}

// ---- persistent storage: rotating backups + durable atomic writes ----
// DATA_DIR is the persistence boundary: point it at a
// Render persistent disk (or any durable volume) and the store, backups,
// session secret, uploads, onboarding files and roster cache all survive
// redeploys. Without DATA_DIR everything stays in ./data as before, so
// local and current deployments are unchanged. See
// BACKEND-FINISH-2026-12-19.md and render.persistent.yaml.
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const BACKUP_INTERVAL_MS = Math.max(0, Number(process.env.STORE_BACKUP_INTERVAL_MS || 15 * 60 * 1000) || 0);
const BACKUP_KEEP = Math.max(1, Number(process.env.STORE_BACKUP_KEEP || 20) || 20);
function listBackups() {
  try {
    return fs.readdirSync(BACKUP_DIR).filter((f) => /^store-.*\.json$/.test(f)).sort()
      .map((name) => { const st = fs.statSync(path.join(BACKUP_DIR, name)); return { name, bytes: st.size, mtime: st.mtime.toISOString() }; });
  } catch { return []; }
}
function backupStore(reason) {
  if (!fs.existsSync(STORE_FILE)) return null;
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const tag = String(reason || 'auto').replace(/[^a-z0-9-]/gi, '').slice(0, 24) || 'auto';
  const name = 'store-' + stamp + '-' + tag + '.json';
  fs.copyFileSync(STORE_FILE, path.join(BACKUP_DIR, name));
  const all = listBackups();
  for (const b of all.slice(0, Math.max(0, all.length - BACKUP_KEEP))) {
    try { fs.unlinkSync(path.join(BACKUP_DIR, b.name)); } catch { /* keep going */ }
  }
  return name;
}
function maybeBackup() {
  try {
    if (!fs.existsSync(STORE_FILE)) return;
    const all = listBackups();
    const newest = all.length ? Date.parse(all[all.length - 1].mtime) : 0;
    if (!newest || Date.now() - newest >= BACKUP_INTERVAL_MS) backupStore('auto');
  } catch (e) { console.error('store backup skipped:', e && e.message); }
}
function validateStore(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return 'not a JSON object';
  for (const k of ['visitors', 'leads', 'config']) if (!obj[k] || typeof obj[k] !== 'object') return 'missing object field: ' + k;
  for (const k of ['inquiries', 'savedSearches']) if (!Array.isArray(obj[k])) return 'missing array field: ' + k;
  return '';
}
function writeStore(store) {
  fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
  maybeBackup();
  const tmp = STORE_FILE + '.tmp-' + process.pid;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(store, null, 1)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(tmp, STORE_FILE);
}

// Serialized read-modify-write helper to avoid interleaved mutations.
let queue = Promise.resolve();
function mutate(fn) {
  const run = queue.then(() => {
    const store = readStore();
    const result = fn(store);
    writeStore(store);
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

module.exports = { readStore, writeStore, mutate, DATA_DIR, STORE_FILE, BACKUP_DIR, listBackups, backupStore, validateStore, defaultSocial, BLOG_CATEGORIES, storeBlogCategories, cleanBlogCategories, FEATURE_DEFAULTS, normalizeFeatures, normalizeLeadDistribution, migrateUntouchedSeedPages, OLD_SEED_PAGES };
