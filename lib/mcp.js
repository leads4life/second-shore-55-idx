'use strict';
/* Second Shore IDX — MCP server for the AWS Lightsail edition.
   Streamable-HTTP style JSON-RPC at POST /mcp (see server.js wiring).

   Purpose: let Muse write content pages on a
   schedule, a few at a time, while the site is live — no bulk dump, no
   rebuild. Content pages are data records in the store, so an MCP write
   lands live as soon as the store is saved.

   Auth — read this before enabling anything:
   - MCP_SECRET (in .env on the server, NEVER in the repo, never printed)
     grants read + content-write.
   - MCP_READ_SECRET (optional, in .env) grants read-only.
   - OR a key generated in the agent Configuration area (Configuration →
     MCP Keys): a random 32-byte base64url Bearer token, shown ONCE to
     the signed-in agent, of which only its SHA-256 hash is stored in
     the store (store.mcp.writeHash / readHash). The plaintext is never
     stored, logged, or returned by any endpoint afterwards. Generated
     keys work alongside .env secrets; revoking a generated key removes
     its hash only — an .env secret, if set, still works until it is
     removed from .env and the server restarts.
   - If neither an .env secret nor a generated key is set, /mcp answers
     401 and does nothing.
   - Bearer tokens are compared in constant time. A read token can never
     call a write tool, and a write token can never call an admin tool
     unless MCP_ALLOW_ADMIN=1 is also set on the server.
   - Deliberately NOT exposed via bearer token, ever: agent back-end
     setup, agent password changes, and sending email/SMS. Those stay
     behind the browser agent session (username + password) or are not
     offered at all. A bearer secret must never become a master password.
   - Admin tools (masked config read, lead summary) are gated behind
     MCP_ALLOW_ADMIN=1 + the write secret, and are off by default.

   Standing rules enforced here, not left to the caller:
   - 55+ communities in the served counties only, for-sale only. Listing search through MCP
     is page-sized (24, the site's page size) and uses the site's own
     for-sale + county filters; it never bulk-scans.
   - Rentals stay paused: save_page on the rentals page is refused
     unless the body still carries the paused note.
   - Say "55+ community" only for one on the checked list
     (content/age55-communities.json); add it there first, with a source.
   - The compiled city guides are frozen: update_city on one of them is
     refused unless confirmCityGuideRewrite=true.
   - New cities, communities and topic pages default to published=false.
   - Association links are stored only when supplied; nothing invents one.
     hoaUrl must be a plain http(s) URL or the call is refused.
   - Blog posts are general information, never a listing. New posts
     default to draft, and the slug never changes on update. Categories
     live in the store, so nothing here lists them.
*/
const crypto = require('node:crypto');
const { readStore, mutate, BLOG_CATEGORIES, storeBlogCategories } = require('./store');
const spark = require('./spark');
const sample = require('./sample');
const { sanitizeCmsHtml } = require('./sanitize');

const PROTOCOL_VERSION = '2025-06-18';
const FROZEN_CITY_SLUGS = require('../content/communities-seed.json').map((c) => c.slug);

function slugify(v) {
  return String(v || '').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
}
function str(v, max) {
  if (v === undefined || v === null) return '';
  return String(v).slice(0, max);
}
function err(message) { const e = new Error(message); e.isToolError = true; throw e; }
function need(cond, message) { if (!cond) err(message); }
function cleanFaq(faq) {
  if (faq === undefined) return undefined;
  need(Array.isArray(faq), 'faq must be an array of {q, a}');
  need(faq.length <= 30, 'faq is capped at 30 items');
  return faq.map((f) => {
    need(f && typeof f.q === 'string' && f.q.trim() && typeof f.a === 'string' && f.a.trim(), 'each faq needs a non-empty q and a');
    return { q: f.q.slice(0, 600), a: f.a.slice(0, 6000) };
  });
}
function cleanHoaUrl(v) {
  if (v === undefined || v === null || v === '') return '';
  const u = String(v).trim().slice(0, 600);
  need(/^https?:\/\//.test(u), 'hoaUrl must be a plain http(s) URL');
  return u;
}
function publicCity(c, includeContent) {
  const base = { slug: c.slug, name: c.name, published: c.published !== false, subdivisionCount: (c.subdivisions || []).length };
  if (!includeContent) return base;
  return Object.assign(base, {
    intro: c.intro || '', overview: c.overview || '', faq: c.faq || [],
    subdivisions: (c.subdivisions || []).map((s) => ({
      slug: s.slug, name: s.name, published: s.published !== false, full: !!s.full,
      intro: s.intro || '', overview: s.overview || '', faq: s.faq || [], hoaUrl: s.hoaUrl || '',
      propertyGroup: ['condo', 'single-family'].includes(s.propertyGroup) ? s.propertyGroup : 'other'
    }))
  });
}
function findCity(store, citySlug) {
  const c = (store.communities || []).find((x) => x.slug === slugify(citySlug));
  need(!!c, 'Unknown city slug: ' + str(citySlug, 80));
  return c;
}
function findSub(city, subSlug) {
  const s = (city.subdivisions || []).find((x) => x.slug === slugify(subSlug));
  need(!!s, 'Unknown subdivision slug: ' + str(subSlug, 80) + ' in ' + city.slug);
  return s;
}
function cleanBlogCategory(v, cats) {
  // Universal rule: categories come from the store (storeBlogCategories),
  // never from a hard-coded list in code. BLOG_CATEGORIES is only the
  // fresh-store seed; the store list governs validation at runtime.
  const list = Array.isArray(cats) && cats.length ? cats : storeBlogCategories(readStore());
  const cat = String(v || '').trim();
  need(list.includes(cat), 'category must be one of the store\'s configured blog categories: ' + list.join(', ') + ' (see list_blog_posts)');
  return cat;
}
function cleanBlogDate(v) {
  if (v === undefined || v === null || v === '') return new Date().toISOString().slice(0, 10);
  const d = String(v).trim().slice(0, 10);
  need(/^\d{4}-\d{2}-\d{2}$/.test(d), 'date must be YYYY-MM-DD');
  return d;
}
function publicBlogPost(p) {
  return { id: p.id, slug: p.slug, title: p.title || '', category: p.category || 'General', date: p.date || '', body: p.body || '', published: p.published !== false, createdAt: p.createdAt || '', updatedAt: p.updatedAt || '' };
}
function findBlog(store, slug) {
  const p = (store.blogPosts || []).find((x) => x.slug === slugify(slug));
  need(!!p, 'Unknown blog post slug: ' + str(slug, 80));
  return p;
}

/* ---------------- tool handlers ---------------- */
const handlers = {
  // -- reads --
  async list_communities(args) {
    const store = readStore();
    return { communities: (store.communities || []).map((c) => publicCity(c, !!args.includeContent)) };
  },
  async get_community(args) {
    need(args.citySlug, 'citySlug is required');
    return { community: publicCity(findCity(readStore(), args.citySlug), true) };
  },
  async get_subdivision(args) {
    need(args.citySlug && args.subdivisionSlug, 'citySlug and subdivisionSlug are required');
    const city = findCity(readStore(), args.citySlug);
    const s = findSub(city, args.subdivisionSlug);
    return { citySlug: city.slug, subdivision: { slug: s.slug, name: s.name, published: s.published !== false, full: !!s.full, intro: s.intro || '', overview: s.overview || '', faq: s.faq || [], hoaUrl: s.hoaUrl || '' } };
  },
  async list_pages() {
    const store = readStore();
    return { pages: Object.entries(store.pages || {}).map(([key, p]) => ({ key, title: p.title || '', heroHeadline: p.heroHeadline || '', heroSub: p.heroSub || '' })) };
  },
  async get_page(args) {
    need(args.pageKey, 'pageKey is required');
    const store = readStore();
    const p = (store.pages || {})[args.pageKey];
    need(!!p, 'Unknown page key: ' + str(args.pageKey, 80));
    return { key: args.pageKey, page: p };
  },
  async list_pill_pages() {
    const store = readStore();
    return { pillPages: (store.pillPages || []).map((x) => ({ slug: x.slug, label: x.label || x.title, title: x.title, city: x.city || '', zip: x.zip || '', published: x.published !== false })) };
  },
  async get_future_onboarding_profile() {
    // Masked by construction, following the get_site_settings /
    // get_config_masked pattern: the future agent's IDX token is never
    // stored in the store (it lives only in the server .env as
    // FUTURE_AGENT_SPARK_TOKEN), so this profile can only ever report
    // idxTokenSet: true/false. This profile is a build brief for a
    // future, separate spin-off instance — it never changes this site.
    const store = readStore();
    const q = (store.futureOnboarding && store.futureOnboarding.questionnaire) || {};
    return {
      profile: {
        forFutureAgents: true, dormant: true,
        note: 'Build brief for a future, separate spin-off instance. Does not change this site and never overwrites live content. Apply only by using it (via MCP, draft-first, one page at a time) to build that future instance.',
        identity: { name: q.name || '', brokerage: q.brokerage || '', license: q.license || '', phone: q.phone || '', email: q.email || '', domain: q.domain || '' },
        market: { county: q.county || '', cities: q.cities || [], idxTokenSet: !!(store.futureOnboarding && store.futureOnboarding.idxTokenSet) },
        branding: { primaryColor: q.primaryColor || '', secondaryColor: q.secondaryColor || '', heroChoice: q.heroChoice || '', logoNote: q.logoNote || '' },
        content: { citiesWanted: q.citiesWanted || [], subdivisionsWanted: q.subdivisionsWanted || [], businessCategories: q.businessCategories || [], blogCategories: q.blogCategories || [] },
        features: q.features || {},
        compliance: { idxDisclaimer: q.idxDisclaimer || '', socials: q.socials || {} },
        profileComplete: !!(store.futureOnboarding && store.futureOnboarding.profileComplete),
        updatedAt: (store.futureOnboarding && store.futureOnboarding.updatedAt) || null
      }
    };
  },
  async get_site_settings() {
    // Masked by construction: smtp/twilio/ai secrets are never copied out.
    const store = readStore();
    const cfg = store.config || {};
    return {
      settings: {
        gateViews: cfg.site ? cfg.site.gateViews : null,
        chatbot: cfg.site ? !!cfg.site.chatbot : null,
        sampleMode: cfg.site ? !!cfg.site.sampleMode : null,
        social: cfg.social || {},
        branding: { navLogo: (cfg.branding && cfg.branding.navLogo) || '', images: (cfg.branding && cfg.branding.images) || {} },
        emailFrequency: cfg.email ? cfg.email.defaultFrequency : null
      }
    };
  },
  async search_listings(args) {
    // Page-sized only, for-sale homes in 55+ communities only — the same
    // filters the public site search already enforces. No bulk scan.
    const store = readStore();
    const opts = {
      city: str(args.city, 80), zip: str(args.zip, 10), subdivision: str(args.subdivision, 120),
      minPrice: args.minPrice, maxPrice: args.maxPrice, beds: args.beds,
      sort: args.sort || spark.DEFAULT_SORT, page: Math.max(1, parseInt(args.page || '1', 10) || 1)
    };
    if (store.config && store.config.site && store.config.site.sampleMode) {
      const out = sample.querySnapshot(store.sampleSnapshot.listings || [], opts);
      return { source: 'sample', total: out.total, pageSize: spark.FEED_PAGE_SIZE, results: out.rows };
    }
    const out = await spark.searchListingsPaged(opts);
    return { source: 'live', total: out.total, pageSize: spark.FEED_PAGE_SIZE, results: out.rows };
  },
  async list_campaigns() {
    const store = readStore();
    return { landingPages: (store.landingPages || []).map((lp) => Object.assign({}, lp, { url: '/lp/' + lp.slug })) };
  },
  async list_open_houses() {
    const store = readStore();
    return { openHouses: (store.openHouses || []).map((o) => ({ id: o.id, slug: o.slug || '', mls: o.mls, address: o.address, date: o.date, start: o.start, end: o.end })) };
  },
  // -- blog reads (general information only, never listings, never a feed) --
  async list_blog_posts(args) {
    const store = readStore();
    const cats = storeBlogCategories(store);
    let posts = (store.blogPosts || []).map(publicBlogPost);
    if (args.category) posts = posts.filter((p) => p.category === cleanBlogCategory(args.category, cats));
    if (args.publishedOnly !== false) posts = posts.filter((p) => p.published);
    posts.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
    return { categories: cats, posts };
  },
  async get_blog_post(args) {
    need(args.slug, 'slug is required');
    return { post: publicBlogPost(findBlog(readStore(), args.slug)) };
  },
  // -- content writes (write secret) --
  async add_city(args) {
    need(args.name && String(args.name).trim(), 'name is required');
    const slug = slugify(args.name);
    need(slug, 'name must contain letters or numbers');
    const faq = cleanFaq(args.faq);
    return mutate((s) => {
      s.communities = s.communities || [];
      need(!s.communities.some((c) => c.slug === slug), 'A city with that slug already exists: ' + slug);
      const city = { slug, name: str(args.name, 200), intro: str(args.intro, 20000), overview: str(args.overview, 20000), faq: faq || [], published: args.published === true, subdivisions: [] };
      s.communities.push(city);
      return { ok: true, city: publicCity(city, true) };
    });
  },
  async update_city(args) {
    need(args.citySlug, 'citySlug is required');
    const faq = cleanFaq(args.faq);
    return mutate((s) => {
      const city = findCity(s, args.citySlug);
      const changingText = args.intro !== undefined || args.faq !== undefined || args.overview !== undefined;
      if (changingText && FROZEN_CITY_SLUGS.includes(city.slug) && args.confirmCityGuideRewrite !== true) {
        err('That city guide is frozen — pass confirmCityGuideRewrite:true only on the owner\'s explicit direction for that guide.');
      }
      if (args.name !== undefined) city.name = str(args.name, 200);
      if (args.intro !== undefined) city.intro = str(args.intro, 20000);
      if (args.overview !== undefined) city.overview = str(args.overview, 20000);
      if (faq !== undefined) city.faq = faq;
      if (args.published !== undefined) city.published = !!args.published;
      return { ok: true, city: publicCity(city, true) };
    });
  },
  async add_subdivision(args) {
    need(args.citySlug && args.name && String(args.name).trim(), 'citySlug and name are required');
    const slug = slugify(args.name);
    need(slug, 'name must contain letters or numbers');
    const faq = cleanFaq(args.faq);
    const hoaUrl = cleanHoaUrl(args.hoaUrl);
    return mutate((s) => {
      const city = findCity(s, args.citySlug);
      city.subdivisions = city.subdivisions || [];
      need(!city.subdivisions.some((x) => x.slug === slug), 'A subdivision with that slug already exists in ' + city.slug + ': ' + slug);
      // Property grouping: only a dossier-stated type counts. Anything else
      // defaults to 'other' — never guessed from a name alone, so a future
      // writer cannot force a subdivision into condos or single-family.
      const propertyGroup = ['condo', 'single-family'].includes(args.propertyGroup) ? args.propertyGroup : 'other';
      const sub = { slug, name: str(args.name, 200), intro: str(args.intro, 20000), overview: str(args.overview, 20000), faq: faq || [], hoaUrl, published: args.published === true, full: !!args.full, propertyGroup };
      city.subdivisions.push(sub);
      return { ok: true, citySlug: city.slug, subdivision: sub };
    });
  },
  async update_subdivision(args) {
    need(args.citySlug && args.subdivisionSlug, 'citySlug and subdivisionSlug are required');
    const faq = cleanFaq(args.faq);
    const hoaUrl = args.hoaUrl === undefined ? undefined : cleanHoaUrl(args.hoaUrl);
    return mutate((s) => {
      const city = findCity(s, args.citySlug);
      const sub = findSub(city, args.subdivisionSlug);
      if (args.name !== undefined) sub.name = str(args.name, 200); // slug stays stable so links do not break
      if (args.intro !== undefined) sub.intro = str(args.intro, 20000);
      if (args.overview !== undefined) sub.overview = str(args.overview, 20000);
      if (faq !== undefined) sub.faq = faq;
      if (hoaUrl !== undefined) sub.hoaUrl = hoaUrl;
      if (args.published !== undefined) sub.published = !!args.published;
      if (args.full !== undefined) sub.full = !!args.full;
      if (args.propertyGroup !== undefined) sub.propertyGroup = ['condo', 'single-family'].includes(args.propertyGroup) ? args.propertyGroup : 'other';
      return { ok: true, citySlug: city.slug, subdivision: sub };
    });
  },
  async save_page(args) {
    need(args.pageKey, 'pageKey is required');
    return mutate((s) => {
      const p = (s.pages || {})[args.pageKey];
      need(!!p, 'Unknown page key: ' + str(args.pageKey, 80));
      if (args.pageKey === 'home') {
        if (args.heroHeadline !== undefined) p.heroHeadline = str(args.heroHeadline, 300);
        if (args.heroSub !== undefined) p.heroSub = str(args.heroSub, 600);
      } else {
        if (args.title !== undefined) p.title = str(args.title, 300);
        if (args.bodyHtml !== undefined) {
          const body = str(args.bodyHtml, 40000);
          if (args.pageKey === 'rentals' && !/Rentals are paused/.test(body)) err('Rentals stay paused — the rentals page must keep the paused note.');
          p.bodyHtml = sanitizeCmsHtml(body); // same stored-XSS boundary as the CMS editor
        }
      }
      return { ok: true, key: args.pageKey, page: p };
    });
  },
  async add_pill_page(args) {
    need(args.slug && args.title, 'slug and title are required');
    const slug = slugify(args.slug);
    const faq = cleanFaq(args.faq);
    return mutate((s) => {
      s.pillPages = s.pillPages || [];
      need(!s.pillPages.some((x) => x.slug === slug), 'A pill page with that slug already exists: ' + slug);
      const pill = { slug, label: str(args.label || args.title, 200), title: str(args.title, 200), city: str(args.city, 80), zip: str(args.zip, 10), intro: str(args.intro, 20000), overview: str(args.overview, 20000), faq: faq || [], disclosure: str(args.disclosure, 2000), published: args.published === true };
      s.pillPages.push(pill);
      return { ok: true, pillPage: pill };
    });
  },
  async update_pill_page(args) {
    need(args.slug, 'slug is required');
    const faq = cleanFaq(args.faq);
    return mutate((s) => {
      const pill = (s.pillPages || []).find((x) => x.slug === slugify(args.slug));
      need(!!pill, 'Unknown pill page slug: ' + str(args.slug, 80));
      if (args.label !== undefined) pill.label = str(args.label, 200);
      if (args.title !== undefined) pill.title = str(args.title, 200);
      if (args.city !== undefined) pill.city = str(args.city, 80);
      if (args.zip !== undefined) pill.zip = str(args.zip, 10);
      if (args.intro !== undefined) pill.intro = str(args.intro, 20000);
      if (args.overview !== undefined) pill.overview = str(args.overview, 20000);
      if (faq !== undefined) pill.faq = faq;
      if (args.disclosure !== undefined) pill.disclosure = str(args.disclosure, 2000);
      if (args.published !== undefined) pill.published = !!args.published;
      return { ok: true, pillPage: pill };
    });
  },
  // -- blog writes (write secret; draft by default, publish one at a time) --
  async add_blog_post(args) {
    need(args.title && String(args.title).trim(), 'title is required');
    const slug = slugify(args.slug || args.title);
    need(slug, 'title must contain letters or numbers');
    const category = cleanBlogCategory(args.category || 'General', storeBlogCategories(readStore()));
    const date = cleanBlogDate(args.date);
    const body = str(args.body, 40000);
    return mutate((s) => {
      s.blogPosts = s.blogPosts || [];
      need(!s.blogPosts.some((x) => x.slug === slug), 'A blog post with that slug already exists: ' + slug);
      const now = new Date().toISOString();
      const post = { id: crypto.randomUUID(), slug, title: str(args.title, 300), category, date, body, published: args.published === true, createdAt: now, updatedAt: now };
      s.blogPosts.push(post);
      return { ok: true, post: publicBlogPost(post) };
    });
  },
  async update_blog_post(args) {
    need(args.slug, 'slug is required');
    const date = args.date === undefined ? undefined : cleanBlogDate(args.date);
    return mutate((s) => {
      const category = args.category === undefined ? undefined : cleanBlogCategory(args.category, storeBlogCategories(s));
      const post = findBlog(s, args.slug);
      if (args.title !== undefined) post.title = str(args.title, 300); // slug stays stable so links do not break
      if (category !== undefined) post.category = category;
      if (date !== undefined) post.date = date;
      if (args.body !== undefined) post.body = str(args.body, 40000);
      if (args.published !== undefined) post.published = !!args.published;
      post.updatedAt = new Date().toISOString();
      return { ok: true, post: publicBlogPost(post) };
    });
  },
  async create_campaign(args) {
    need(args.slug && args.headline, 'slug and headline are required');
    const slug = slugify(args.slug);
    return mutate((s) => {
      s.landingPages = s.landingPages || [];
      need(!s.landingPages.some((x) => x.slug === slug), 'That campaign slug is already in use: ' + slug);
      const lp = { id: crypto.randomUUID(), slug, headline: str(args.headline, 200), subtext: str(args.subtext, 500), criteria: { city: str((args.criteria || {}).city, 80), zip: str((args.criteria || {}).zip, 5), beds: (args.criteria || {}).beds || '', maxPrice: (args.criteria || {}).maxPrice || '', features: str((args.criteria || {}).features, 200) }, createdAt: new Date().toISOString() };
      s.landingPages.push(lp);
      return { ok: true, landingPage: Object.assign({}, lp, { url: '/lp/' + slug }) };
    });
  },
  // -- admin-gated (write secret + MCP_ALLOW_ADMIN=1) --
  async get_config_masked() {
    const store = readStore();
    const c = JSON.parse(JSON.stringify(store.config || {}));
    if (c.smtp) c.smtp.password = '';
    if (c.twilio) c.twilio.authToken = '';
    if (c.ai) c.ai.apiKey = '';
    return { config: c, smtpPasswordSet: !!(store.config && store.config.smtp && store.config.smtp.password), twilioTokenSet: !!(store.config && store.config.twilio && store.config.twilio.authToken), aiKeySet: !!(store.config && store.config.ai && store.config.ai.apiKey) };
  },
  async list_leads_summary() {
    const store = readStore();
    const leads = Object.values(store.leads || {});
    return { count: leads.length, leads: leads.map((l) => ({ id: l.id, name: l.name || '', method: l.method || '', registeredAt: l.registeredAt || '', hot: !!l.hot, propertyOfInterest: l.propertyOfInterest || '' })).sort((a, b) => (b.registeredAt || '').localeCompare(a.registeredAt || '')) };
  }
};

const READ_TOOLS = ['list_communities', 'get_community', 'get_subdivision', 'list_pages', 'get_page', 'list_pill_pages', 'get_site_settings', 'get_future_onboarding_profile', 'search_listings', 'list_campaigns', 'list_open_houses', 'list_blog_posts', 'get_blog_post'];
const CONTENT_WRITE_TOOLS = ['add_city', 'update_city', 'add_subdivision', 'update_subdivision', 'save_page', 'add_pill_page', 'update_pill_page', 'create_campaign', 'add_blog_post', 'update_blog_post'];
const ADMIN_TOOLS = ['get_config_masked', 'list_leads_summary'];

function toolDef(name, description, properties, required) {
  return { name, description, inputSchema: { type: 'object', properties, required: required || [] } };
}
function faqSchema() { return { type: 'array', maxItems: 30, items: { type: 'object', properties: { q: { type: 'string', maxLength: 600 }, a: { type: 'string', maxLength: 6000 } }, required: ['q', 'a'] } }; }
const TOOLS = [
  toolDef('list_communities', 'List city guides and their 55+ communities. Pass includeContent=true for full intro/FAQ text.', { includeContent: { type: 'boolean' } }),
  toolDef('get_community', 'Get one city guide with all its subdivisions.', { citySlug: { type: 'string' } }, ['citySlug']),
  toolDef('get_subdivision', 'Get one subdivision guide.', { citySlug: { type: 'string' }, subdivisionSlug: { type: 'string' } }, ['citySlug', 'subdivisionSlug']),
  toolDef('list_pages', 'List CMS page keys and titles.', {}),
  toolDef('get_page', 'Get one CMS page.', { pageKey: { type: 'string' } }, ['pageKey']),
  toolDef('list_pill_pages', 'List topic pages that compare 55+ communities.', {}),
  toolDef('get_site_settings', 'Masked site settings only — no SMTP, Twilio, or AI secrets are ever returned.', {}),
  toolDef('get_future_onboarding_profile', 'Future-agent onboarding build brief (masked). A profile for a future, separate spin-off instance — never changes this site. Reports idxTokenSet only; the IDX token itself is never stored in the store and never returned.', {}),
  toolDef('search_listings', 'Homes for sale in 55+ communities, 24 at a time.', { city: { type: 'string' }, zip: { type: 'string' }, subdivision: { type: 'string' }, minPrice: { type: 'number' }, maxPrice: { type: 'number' }, beds: { type: 'number' }, sort: { type: 'string' }, page: { type: 'number' } }),
  toolDef('list_campaigns', 'List campaign landing pages.', {}),
  toolDef('list_open_houses', 'List office open houses.', {}),
  toolDef('list_blog_posts', 'List blog posts (general information only — never listings, never an IDX feed). Filter by category; publishedOnly defaults to true. Categories are configured in the store — this call returns the current list; do not assume a hard-coded list.', { category: { type: 'string' }, publishedOnly: { type: 'boolean' } }),
  toolDef('get_blog_post', 'Get one blog post by slug.', { slug: { type: 'string' } }, ['slug']),
  toolDef('add_city', 'Add a new city guide as a DRAFT (published=false unless published=true). Duplicate slugs are refused.', { name: { type: 'string' }, intro: { type: 'string' }, overview: { type: 'string' }, faq: faqSchema(), published: { type: 'boolean' } }, ['name']),
  toolDef('update_city', 'Update a city guide. The compiled city guides are frozen unless confirmCityGuideRewrite=true on the owner\'s explicit direction.', { citySlug: { type: 'string' }, name: { type: 'string' }, intro: { type: 'string' }, overview: { type: 'string' }, faq: faqSchema(), published: { type: 'boolean' }, confirmCityGuideRewrite: { type: 'boolean' } }, ['citySlug']),
  toolDef('add_subdivision', 'Add a subdivision guide to a city as a DRAFT unless published=true. Content must come from HOA/external public sources, never mined from listings. hoaUrl only if the dossier has one. propertyGroup is condo, single-family, or other (default other) — only a dossier-stated type counts, never a guess from the name.', { citySlug: { type: 'string' }, name: { type: 'string' }, intro: { type: 'string' }, overview: { type: 'string' }, faq: faqSchema(), hoaUrl: { type: 'string' }, published: { type: 'boolean' }, full: { type: 'boolean' }, propertyGroup: { type: 'string', enum: ['condo', 'single-family', 'other'] } }, ['citySlug', 'name']),
  toolDef('update_subdivision', 'Update a subdivision guide. The slug never changes, so links do not break. propertyGroup is condo, single-family, or other — only a dossier-stated type counts.', { citySlug: { type: 'string' }, subdivisionSlug: { type: 'string' }, name: { type: 'string' }, intro: { type: 'string' }, overview: { type: 'string' }, faq: faqSchema(), hoaUrl: { type: 'string' }, published: { type: 'boolean' }, full: { type: 'boolean' }, propertyGroup: { type: 'string', enum: ['condo', 'single-family', 'other'] } }, ['citySlug', 'subdivisionSlug']),
  toolDef('save_page', 'Save one CMS page. Home takes heroHeadline/heroSub only; other pages take title/bodyHtml. Rentals must keep the paused note.', { pageKey: { type: 'string' }, title: { type: 'string' }, bodyHtml: { type: 'string' }, heroHeadline: { type: 'string' }, heroSub: { type: 'string' } }, ['pageKey']),
  toolDef('add_pill_page', 'Add a pill landing page as a DRAFT unless published=true.', { slug: { type: 'string' }, label: { type: 'string' }, title: { type: 'string' }, city: { type: 'string' }, zip: { type: 'string' }, intro: { type: 'string' }, overview: { type: 'string' }, faq: faqSchema(), disclosure: { type: 'string' }, published: { type: 'boolean' } }, ['slug', 'title']),
  toolDef('update_pill_page', 'Update a pill landing page.', { slug: { type: 'string' }, label: { type: 'string' }, title: { type: 'string' }, city: { type: 'string' }, zip: { type: 'string' }, intro: { type: 'string' }, overview: { type: 'string' }, faq: faqSchema(), disclosure: { type: 'string' }, published: { type: 'boolean' } }, ['slug']),
  toolDef('create_campaign', 'Create a campaign landing page.', { slug: { type: 'string' }, headline: { type: 'string' }, subtext: { type: 'string' }, criteria: { type: 'object', properties: { city: { type: 'string' }, zip: { type: 'string' }, beds: {}, maxPrice: {}, features: { type: 'string' } } } }, ['slug', 'headline']),
  toolDef('add_blog_post', 'Add a blog post as a DRAFT (published=false unless published=true). General information only — category must match one of the store\'s configured blog categories (see list_blog_posts; defaults are Buying, Selling, Renting, Landlords, Financing, Moving, General, but the store list governs). Never a listing, never an IDX feed; factual claims must come from verified sources.', { slug: { type: 'string' }, title: { type: 'string' }, category: { type: 'string' }, date: { type: 'string' }, body: { type: 'string' }, published: { type: 'boolean' } }, ['title']),
  toolDef('update_blog_post', 'Update a blog post. The slug never changes, so links do not break. Category must match one of the store\'s configured blog categories.', { slug: { type: 'string' }, title: { type: 'string' }, category: { type: 'string' }, date: { type: 'string' }, body: { type: 'string' }, published: { type: 'boolean' } }, ['slug']),
  toolDef('get_config_masked', 'ADMIN-GATED: masked site config. Secrets are returned as empty strings with *_set flags only.', {}),
  toolDef('list_leads_summary', 'ADMIN-GATED: lead summary (no activity timelines, no contact details beyond the summary fields).', {})
];
function toolsForScope(scope) {
  if (scope === 'read') return TOOLS.filter((t) => READ_TOOLS.includes(t.name));
  if (scope === 'write') return TOOLS.filter((t) => READ_TOOLS.includes(t.name) || CONTENT_WRITE_TOOLS.includes(t.name));
  if (scope === 'admin') return TOOLS;
  return [];
}
function scopeForTool(name) {
  if (READ_TOOLS.includes(name)) return 'read';
  if (CONTENT_WRITE_TOOLS.includes(name)) return 'write';
  if (ADMIN_TOOLS.includes(name)) return 'admin';
  return null;
}
function timingEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ba = Buffer.from(a), bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}
// Hash-only key storage: the plaintext key is never persisted, so a
// stored hash alone cannot be used as a Bearer token.
function hashMcpKey(token) { return crypto.createHash('sha256').update(String(token)).digest('hex'); }
function storedMcpHashes() {
  try {
    const store = readStore();
    const m = store.mcp || {};
    return { writeHash: typeof m.writeHash === 'string' ? m.writeHash : '', readHash: typeof m.readHash === 'string' ? m.readHash : '' };
  } catch { return { writeHash: '', readHash: '' }; }
}
// Booleans only — never a key, a hash, or any secret material.
function mcpKeyStatus() {
  const stored = storedMcpHashes();
  return {
    envWriteSet: !!(process.env.MCP_SECRET || ''),
    envReadSet: !!(process.env.MCP_READ_SECRET || ''),
    storedWriteSet: !!stored.writeHash,
    storedReadSet: !!stored.readHash,
    writeSet: !!(process.env.MCP_SECRET || '') || !!stored.writeHash,
    readSet: !!(process.env.MCP_READ_SECRET || '') || !!stored.readHash,
    adminAllowed: process.env.MCP_ALLOW_ADMIN === '1'
  };
}
// Generate a key for one scope. The caller (an admin-session endpoint in
// server.js) shows the returned key ONCE to the signed-in agent; only the
// hash is written to the store. Generating replaces that scope's key —
// the previous key for that scope stops working immediately.
async function generateStoredMcpKey(scope) {
  if (scope !== 'write' && scope !== 'read') throw new Error('scope must be write or read');
  const key = crypto.randomBytes(32).toString('base64url');
  const hash = hashMcpKey(key);
  await mutate((s) => {
    if (!s.mcp || typeof s.mcp !== 'object') s.mcp = { writeHash: '', readHash: '' };
    s.mcp[scope === 'write' ? 'writeHash' : 'readHash'] = hash;
    return { ok: true };
  });
  return key;
}
// Revoke a generated key: removes its stored hash. .env secrets are
// untouched and keep working if set (see the header comment).
async function revokeStoredMcpKey(scope) {
  if (scope !== 'write' && scope !== 'read') throw new Error('scope must be write or read');
  await mutate((s) => {
    if (!s.mcp || typeof s.mcp !== 'object') s.mcp = { writeHash: '', readHash: '' };
    s.mcp[scope === 'write' ? 'writeHash' : 'readHash'] = '';
    return { ok: true };
  });
  return true;
}
function authenticate(authHeader) {
  const writeSecret = process.env.MCP_SECRET || '';
  const readSecret = process.env.MCP_READ_SECRET || '';
  const stored = storedMcpHashes();
  if (!writeSecret && !readSecret && !stored.writeHash && !stored.readHash) return { scope: null, error: 'MCP is not configured — generate a key in Configuration → MCP Keys, or set MCP_SECRET in .env on the server.' };
  const m = /^Bearer\s+(.+)$/.exec(String(authHeader || '').trim());
  if (!m) return { scope: null, error: 'Missing Bearer token.' };
  const token = m[1].trim();
  if (writeSecret && timingEqual(token, writeSecret)) {
    return { scope: process.env.MCP_ALLOW_ADMIN === '1' ? 'admin' : 'write', error: null };
  }
  if (readSecret && timingEqual(token, readSecret)) return { scope: 'read', error: null };
  if (stored.writeHash && timingEqual(hashMcpKey(token), stored.writeHash)) {
    return { scope: process.env.MCP_ALLOW_ADMIN === '1' ? 'admin' : 'write', error: null };
  }
  if (stored.readHash && timingEqual(hashMcpKey(token), stored.readHash)) return { scope: 'read', error: null };
  return { scope: null, error: 'Invalid MCP token.' };
}

async function handleMcp(body, authHeader) {
  const auth = authenticate(authHeader);
  if (!auth.scope) return { status: 401, json: { error: auth.error } };
  if (!body || typeof body !== 'object') return { status: 400, json: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } } };
  const id = body.id === undefined ? null : body.id;
  const isNotification = String(body.method || '').startsWith('notifications/');
  if (isNotification) return { status: 202, json: null };
  const rpcError = (code, message) => ({ status: 200, json: { jsonrpc: '2.0', id, error: { code, message } } });
  const rpcOk = (result) => ({ status: 200, json: { jsonrpc: '2.0', id, result } });
  try {
    if (body.method === 'initialize') {
      return rpcOk({ protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'second-shore-idx-mcp', version: '1.0.0' } });
    }
    if (body.method === 'ping') return rpcOk({});
    if (body.method === 'tools/list') {
      const tools = toolsForScope(auth.scope);
      return rpcOk({ tools, nextCursor: null });
    }
    if (body.method === 'tools/call') {
      const name = body.params && body.params.name;
      const args = (body.params && body.params.arguments) || {};
      const needed = scopeForTool(name);
      if (!needed) return rpcError(-32602, 'Unknown tool: ' + String(name));
      if (needed === 'write' && auth.scope === 'read') return rpcError(-32602, 'That tool needs the write secret.');
      if (needed === 'admin' && auth.scope !== 'admin') return rpcError(-32602, 'That tool is admin-gated — set MCP_ALLOW_ADMIN=1 on the server and use the write secret.');
      const out = await handlers[name](args);
      return rpcOk({ content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out, isError: false });
    }
    return rpcError(-32601, 'Method not found: ' + String(body.method));
  } catch (e) {
    if (e && e.isToolError) return rpcOk({ content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true });
    return rpcError(-32603, String((e && e.message) || e));
  }
}

module.exports = { handleMcp, authenticate, toolsForScope, mcpKeyStatus, generateStoredMcpKey, revokeStoredMcpKey, hashMcpKey, PROTOCOL_VERSION, TOOL_NAMES: TOOLS.map((t) => t.name) };
