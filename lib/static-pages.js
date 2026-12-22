'use strict';
/*
 * Static HTML generator (Dec 19, 2026 — the owner: each content page as its own
 * real static HTML file on the server, editable in admin, rebuilding when
 * content changes).
 *
 * Every content route gets a complete HTML document under
 * DATA_DIR/static-pages/<route>/index.html, generated from the same store
 * the CMS writes. The static markup sits inside <div id="root"> and the
 * file carries the built JS/CSS bundle tags copied from public/index.html,
 * so a crawler (or a visitor without JavaScript) reads the full text, and
 * React replaces it with the live app — listings, Marina, portal — as soon as
 * the bundle runs. That takeover only lands on the right page once the
 * client routes on the pathname; with the old hash router React would
 * replace a guide with the home page. The path router is an integration
 * prerequisite, not an optional extra.
 *
 * Ground rules, from SEO-AEO-SCOPE-2026-12-19.md:
 *  - Same content for crawlers and people. Sections, CSS classes, and
 *    order mirror client/src/App.tsx; nothing is written here that React
 *    doesn't show, except the pieces noted in STATIC-PAGES-NOTES.md (the
 *    general-information disclaimer, market guide links, and the live
 *    listings placeholder link), which the client should mirror.
 *  - No listing data and no market stats are baked in. The Spark feed is
 *    never touched here; live numbers arrive through React, page-sized,
 *    exactly as today. A crawler walking the sitemap costs zero feed calls.
 *  - Branding comes from store.config (branding/social/site) only. This
 *    file contains no brokerage name, phone, or license number, so a
 *    spin-off can't ship the previous brokerage's identity. Fallbacks are
 *    empty or generic, never the current site's values. The store's own
 *    defaults in lib/store.js still seed the current brokerage on a fresh
 *    store — that's seed data the owner edits in Configuration, and it's
 *    the integrator's call whether to neutralize it for spin-offs.
 *  - Stale files are never deleted. The manifest governs serving, so an
 *    unpublished route drops out of the manifest and routeFile() stops
 *    returning it, while the file itself stays on disk.
 *
 * Zero npm dependencies. The one local require is normalizeFeatures from
 * lib/store.js, so feature defaults can't drift between the server and
 * these templates.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { normalizeFeatures } = require('./store');
const { excerpt } = require('./text');
const { blogHtml, plainBlog, blogFaq, longDate } = require('./blog-markup');
const { cmsVars, fillPlaceholders, fillPlaceholdersText, fillSlots } = require('./cms-render');
const { marketMethodology } = require('./market-methodology');
const { t, COPY } = require('./copy');
const { COUNTIES, areaName, regionName } = require('./counties');

// Bump when template output changes in a way the store hash can't see.
const GENERATOR_VERSION = 1;

// Plain general-information disclaimer for guide pages. Factual wording
// about where community details come from; deliberately not MLS legal text
// (the IDX disclaimer in the footer covers listing data separately, and it
// comes from the store or the server's default, never from here).
// Exported so the React guides can show the identical line.
const GUIDE_DISCLAIMER = COPY.guideDisclaimer;

let cfg = null;        // set by configure()
let manifest = null;   // in-memory copy; loaded lazily from disk if needed

function configure(opts) {
  const o = opts || {};
  if (!o.dataDir) throw new Error('static-pages.configure: dataDir is required');
  if (!o.publicDir) throw new Error('static-pages.configure: publicDir is required');
  cfg = {
    siteUrl: String(o.siteUrl || '').replace(/\/+$/, ''),
    publicDir: o.publicDir,
    dataDir: o.dataDir,
    dir: path.join(o.dataDir, 'static-pages'),
    markets: Array.isArray(o.markets) ? o.markets.filter((m) => m && safeSlug(m.slug) && m.name) : [],
    defaultDisclaimer: String(o.defaultDisclaimer || ''),
    demo: o.demo !== false,   // hidden from search engines and labeled until SITE_LIVE=1
  };
  manifest = null; // re-read from the (possibly new) dataDir on demand
  return { dir: cfg.dir };
}
function needCfg() {
  if (!cfg) throw new Error('static-pages: call configure({siteUrl, publicDir, dataDir, markets, defaultDisclaimer}) first');
  return cfg;
}

// ---------- small helpers ----------
function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
// Slugs and page keys come from the CMS, so they are treated as untrusted
// path segments. Anything outside this set (slashes, dots-only segments,
// spaces) is skipped rather than sanitized into a different route.
function safeSlug(s) {
  return typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._~-]*$/.test(s) && !s.includes('..');
}
function safeExternalUrl(u) {
  const s = String(u || '').trim();
  return /^https?:\/\/[^\s"'<>]+$/i.test(s) ? s : '';
}
function safeImage(u) {
  const s = String(u || '').trim();
  if (/^\/[^\s"'<>]*$/.test(s)) return s;                 // site-relative asset/upload
  return safeExternalUrl(s);
}
function cssUrl(u) {
  // Background images land inside url(...) in a style attribute.
  return String(u || '').replace(/[\s"'()\\<>]/g, '');
}
// Same split React uses (App.tsx linkify), so the same URLs become links.
// React linkifies overviews everywhere and subdivision/pill FAQs, but not
// city FAQs; here city FAQs linkify too. The visible text is identical
// either way — only clickability differs — and plain-text URLs in a city
// FAQ are the kind of thing answer engines follow.
// Trailing punctuation",
// three of them 404s). A URL in prose ends where the sentence does, so
// sentence punctuation and unmatched closing brackets come back out of
// the href and stay in the visible text. Balanced brackets stay in —
// Wikipedia-style paths really do end in ")".
function splitUrlTail(raw) {
  let url = raw; let tail = '';
  for (;;) {
    const last = url.slice(-1);
    if (!last) break;
    if ('.!?;:,\'"\u201d\u2019'.includes(last)) { tail = last + tail; url = url.slice(0, -1); continue; }
    const open = { ')': '(', ']': '[', '}': '{' }[last];
    if (open && url.split(open).length < url.split(last).length) { tail = last + tail; url = url.slice(0, -1); continue; }
    break;
  }
  // "https://example.com/." loses the dot above, leaving the real path.
  return [url, tail];
}
function linkify(text) {
  return String(text || '').split(/(https?:\/\/[^\s<>"]+)/g).map((part) => {
    if (!/^https?:\/\//.test(part)) return esc(part);
    const [url, tail] = splitUrlTail(part);
    return `<a href="${esc(url)}" target="_blank" rel="noreferrer">${esc(url)}</a>${esc(tail)}`;
  }).join('');
}
// neighborhoodsHtml and pages bodyHtml are CMS-sanitized on save
// (lib/sanitize.js) and go in as HTML, with one mechanical change: hash
// routes stored in the content (17 cities carry #/community/... links)
// become real paths. The store itself is not touched.
function cmsHtml(html, v) {
  const out = fillPlaceholders(String(html || ''), v && v.vars).replace(/href=(["'])#\//g, 'href=$1/');
  if (!v || !v.guideRoutes) return out;
  // Stored neighborhoods HTML hard-links subdivision guides, so unpublishing
  // a guide would otherwise leave a live link to a route the manifest no
  // longer serves. The anchor unwraps to its text; the store keeps the
  // original, and republishing restores the link on the next rebuild.
  return out.replace(/<a\b[^>]*href="\/(community\/[^"#?]+?)"[^>]*>([\s\S]*?)<\/a>/gi,
    (m, route, inner) => (v.guideRoutes.has('/' + route.replace(/\/+$/, '')) ? m : inner));
}
function stripHtml(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ').trim();
}
// Titles and descriptions (Dec 20, 2026 audit: 356 titles over 65
// characters, 475 descriptions ending in an ellipsis). The old formula
// prefixed the full name and a colon, then hard-truncated at 158
// characters, so "Boca Raton: Boca Raton is…" spent its budget saying the
// name twice and still cut the thought in half. Descriptions now carry
// whole sentences from the overview, which already names the place, and
// titles drop furniture before they drop the place.
const DESC_MAX = 155;
function sentencesOf(text) {
  const clean = String(text || '')
    .replace(/https?:\/\/[^\s]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  // Protect the abbreviations Palm Beach County prose actually uses, so
  // "St. Andrews" and "U.S. 1" don't end a sentence in the middle.
  const guarded = clean.replace(/\b(St|Mt|Ft|Dr|Mr|Mrs|Ms|No|U\.S|e\.g|i\.e|approx|Sq|Blvd|Ave|Rd)\./g, '$1\u0001').replace(/\b([A-Z])\.(?=\s*[A-Z])/g, '$1\u0001');
  const parts = guarded.match(/[^.!?]+[.!?]+["\u201d']?|[^.!?]+$/g) || [guarded];
  return parts.map((x) => x.replace(/\u0001/g, '.').trim()).filter(Boolean);
}
function descFromSentences(text, max = DESC_MAX) {
  const sentences = sentencesOf(text);
  if (!sentences.length) return '';
  let out = '';
  for (const sentence of sentences) {
    const next = out ? `${out} ${sentence}` : sentence;
    if (next.length > max) break;
    out = next;
    if (out.length >= 110) break;   // enough to be specific; more is padding
  }
  if (out) return out;
  // One opening sentence longer than the whole budget. Cut at a clause if
  // the sentence offers one late enough to still say something; otherwise
  // an ellipsis is the honest signal that the thought continues.
  const first = sentences[0];
  const window = first.slice(0, max);
  const clause = Math.max(window.lastIndexOf('; '), window.lastIndexOf(' — '), window.lastIndexOf(', '));
  if (clause >= 70) return window.slice(0, clause).replace(/[\s,;—-]+$/, '') + '.';
  return window.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
}
function metaDesc(name, text, tail) {
  const body = descFromSentences(text);
  if (!body) return `${name}: 55+ community guide and homes for sale.`;
  // A short overview leaves room to say what the page does. A full one
  // doesn't need a templated tail competing with its own specifics.
  return tail && body.length + tail.length + 1 <= DESC_MAX && body.length < 110 ? `${body} ${tail}` : body;
}
function truncDesc(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length <= DESC_MAX ? clean : descFromSentences(clean);
}
// First candidate that fits a search result, else the shortest. Callers
// order candidates from most descriptive to least, and the place name is
// never the part that gets cut — a few very long community names stay
// over 65 characters because truncating a name helps nobody.
const TITLE_MAX = 65;
function fitTitle(candidates) {
  const list = candidates.filter(Boolean);
  return list.find((t) => t.length <= TITLE_MAX)
    || list.slice().sort((a, b) => a.length - b.length)[0] || '';
}
function lastmodOf(v) {
  if (!v) return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}
function telHref(phone) {
  const digits = String(phone || '').replace(/\D/g, '').replace(/^1/, '');
  return digits ? 'tel:+1' + digits : '';
}
function absUrl(p) {
  if (!p) return '';
  if (/^https?:\/\//i.test(p)) return p;
  return cfg.siteUrl + (p.startsWith('/') ? p : '/' + p);
}
function jsonLd(graphs) {
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graphs }).replace(/</g, '\\u003c');
  return `<script type="application/ld+json" id="seo-jsonld">${json}</script>`;
}

// ---------- bundle tags ----------
// The built JS/CSS tags are parsed from public/index.html on every ensure/
// rebuild, so a client redeploy with new hashed filenames changes the
// content hash and triggers a regeneration. No filename is assumed.
function bundleTags() {
  let html = '';
  try { html = fs.readFileSync(path.join(cfg.publicDir, 'index.html'), 'utf8'); }
  catch { return { tags: '', warning: 'public/index.html not readable — static pages carry no JS/CSS bundle tags' }; }
  const head = (html.match(/<head[\s\S]*?<\/head>/i) || [html])[0];
  const tags = [];
  const re = /<script\b[^>]*\bsrc="[^"]+"[^>]*><\/script>|<link\b[^>]*\brel="(?:stylesheet|modulepreload)"[^>]*>/gi;
  let m;
  while ((m = re.exec(head))) tags.push(m[0]);
  return { tags: tags.join('\n    '), warning: tags.length ? '' : 'no bundle tags found in public/index.html' };
}

// Old hash links never reach the server, so only JavaScript can rescue
// them. This runs before the bundle and rewrites #/... to the real path,
// query and all. Harmless if the client ships the same shim: after the
// first rewrite there's no #/ left to find.
const HASH_SHIM = `<script>(function(){var h=window.location.hash;if(h&&h.slice(0,2)==='#/'){var p=h.slice(1)||'/';try{window.history.replaceState(null,'',p);}catch(e){window.location.replace(p);}}})();</script>`;

// ---------- store view ----------
// Mirrors what /api/site exposes (published only, propertyGroup coerced),
// plus updatedAt/noindex, which the client doesn't need but the sitemap
// does. If the two normalizations ever disagree, the static file and React
// will show different guides — keep them in step.
function siteView(store) {
  const s = store || {};
  const c = s.config || {};
  const b = c.branding || {};
  const socials = {};
  for (const [k, v] of Object.entries(c.social || {})) {
    const url = safeExternalUrl(v);
    if (url) socials[k] = url;   // '#' placeholders never render, same as React
  }
  const noindexRoutes = new Set([
    ...(Array.isArray(s.noindexRoutes) ? s.noindexRoutes : []),
    ...(Array.isArray(c.site && c.site.noindexRoutes) ? c.site.noindexRoutes : []),
  ].map((r) => normalizeRoute(String(r || ''))).filter(Boolean));
  const cities = (Array.isArray(s.communities) ? s.communities : [])
    .filter((x) => x && x.published !== false && safeSlug(x.slug) && x.name)
    .map((x) => ({
      slug: x.slug, name: String(x.name), county: x.county || COUNTIES[0].slug, intro: x.intro || '', overview: x.overview || '',
      faq: faqList(x.faq), neighborhoodsHtml: x.neighborhoodsHtml || '',
      image: safeImage(x.image), imageIllustrative: !!x.imageIllustrative,
      updatedAt: x.updatedAt || '', noindex: x.noindex === true,
      subdivisions: (Array.isArray(x.subdivisions) ? x.subdivisions : [])
        .filter((y) => y && y.published !== false && safeSlug(y.slug) && y.name)
        .map((y) => ({
          slug: y.slug, name: String(y.name), intro: y.intro || '', overview: y.overview || '',
          faq: faqList(y.faq), hoaUrl: safeExternalUrl(y.hoaUrl), hoaKind: y.hoaKind || '',
          hoaNote: y.hoaNote || '', hoaManager: y.hoaManager || '',
          hoaManagerPhone: y.hoaManagerPhone || '', hoaManagerUrl: safeExternalUrl(y.hoaManagerUrl),
          hoaManagerEmail: y.hoaManagerEmail || '', full: !!y.full, contentOnly: !!y.contentOnly,
          propertyGroup: ['condo', 'single-family'].includes(y.propertyGroup) ? y.propertyGroup : 'other',
          image: safeImage(y.image), imageIllustrative: !!y.imageIllustrative,
          updatedAt: y.updatedAt || '', noindex: y.noindex === true,
        })),
    }));
  const counties = COUNTIES.filter((k) => cities.some((x) => x.county === k.slug));
  return {
    store: s,
    counties, area: areaName(counties), region: regionName(counties),
    brand: {
      navLogo: safeImage(b.navLogo),
      shortName: String(b.shortName || '').trim(),
      phone: String(b.phone || '').trim(),
      brokerageName: String(b.brokerageName || '').trim(),
      licenceLine: String(b.licenceLine || '').trim(),
      brokerName: String(b.brokerName || '').trim(),
      yearsExperience: Number(b.yearsExperience) > 0 ? Math.round(Number(b.yearsExperience)) : 0,
      hero: safeImage(b.images && b.images.hero) || '/assets/hero-second-shore.webp',
    },
    socials,
    vars: cmsVars(c, cfg.siteUrl),
    features: normalizeFeatures(c.features),
    disclaimer: String((c.site && c.site.idxDisclaimer) || cfg.defaultDisclaimer || ''),
    cities,
    pills: (Array.isArray(s.pillPages) ? s.pillPages : [])
      .filter((x) => x && x.published !== false && safeSlug(x.slug))
      .map((x) => ({
        slug: x.slug, title: x.title || x.label || x.slug, city: x.city || '', zip: x.zip || '',
        label: x.label || x.title || x.slug, intro: x.intro || '', overview: x.overview || '',
        faq: faqList(x.faq), disclosure: x.disclosure || '', communities: Array.isArray(x.communities) ? x.communities.map(String) : [],
        updatedAt: x.updatedAt || '', noindex: x.noindex === true,
      })),
    pages: (s.pages && typeof s.pages === 'object') ? s.pages : {},
    blogPosts: (Array.isArray(s.blogPosts) ? s.blogPosts : [])
      .filter((x) => x && x.published !== false && safeSlug(x.slug) && x.title && x.body)
      .map((x) => ({ slug: x.slug, title: String(x.title), category: String(x.category || ''),
        date: String(x.date || ''), body: String(x.body), updatedAt: x.updatedAt || x.date || '',
        noindex: x.noindex === true }))
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.slug.localeCompare(b.slug)),
    markets: cfg.markets,
    noindexRoutes,
    guideRoutes: new Set(cities.flatMap((c) => [`/community/${c.slug}`,
      ...c.subdivisions.map((x) => `/community/${c.slug}/${x.slug}`)])),
    year: new Date().getFullYear(),
  };
}
function faqList(faq) {
  return (Array.isArray(faq) ? faq : []).filter((f) => f && (f.q || f.a))
    .map((f) => ({ q: String(f.q || ''), a: String(f.a || '') }));
}
function nameOf(v) { return v.brand.brokerageName || v.brand.shortName || 'Real Estate'; }
function shortOf(v) { return v.brand.shortName || v.brand.brokerageName || 'Real Estate'; }

// Wording variables every template can use.
function tv(v, extra) { return Object.assign({ brand: nameOf(v), short: shortOf(v), area: v.area, region: v.region }, extra); }
function countyOf(v, city) { return v.counties.find((k) => k.slug === city.county) || v.counties[0]; }
function countyCities(v, k) { return v.cities.filter((c) => c.county === k.slug); }

function siblingSubdivisions(city, sub) {
  const sorted = [...city.subdivisions].sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
  const idx = sorted.findIndex((s) => s.slug === sub.slug);
  if (idx < 0) return sorted.filter((s) => s.slug !== sub.slug).slice(0, 12);
  const out = [];
  for (let i = 1; i < sorted.length && out.length < 12; i++) out.push(sorted[(idx + i) % sorted.length]);
  return out;
}
// Other cities in the same county: the same part of the county first.
function regionNeighbors(v, city) {
  const k = countyOf(v, city);
  if (!k) return [];
  const mine = k.regions.find((x) => x.cities.includes(city.slug));
  const near = new Set(mine ? mine.cities : []);
  const all = countyCities(v, k).filter((c) => c.slug !== city.slug);
  return [...all.filter((c) => near.has(c.slug)), ...all.filter((c) => !near.has(c.slug))].slice(0, 12);
}
// One card per part of the county, naming only cities that have a guide.
function regionCards(v, k) {
  return `<div class="grid homeRegionGrid">${k.regions.map((x) => {
    const cities = x.cities.map((slug) => v.cities.find((c) => c.slug === slug)).filter(Boolean);
    return cities.length ? `<div class="card homeRegionCard"><div class="cbody"><h3>${esc(x.name)}</h3><p>${esc(x.text)}</p><p class="browseLinks">${cities.map((c) => `<a href="/community/${c.slug}">${esc(c.name)}</a>`).join('')}</p></div></div>` : '';
  }).join('')}</div>`;
}
function countySections(v) {
  return v.counties.map((k) => `<h4 class="countyName"><a href="/county/${k.slug}">${esc(k.name)}</a></h4><p class="homeSubIntro">${esc(k.intro)}</p>${regionCards(v, k)}`).join('');
}

// ---------- shared chrome ----------
function ctaBand(v) {
  const tel = telHref(v.brand.phone);
  return `<div class="pageCtaBand"><div><div class="pageCtaTitle">${esc(t('ctaTitle', tv(v)))}</div><div class="pageCtaSub">${esc(t('ctaSub', tv(v)))}</div></div><div class="pageCtaBtns">${tel ? `<a href="${esc(tel)}" class="pageCtaCall">${esc(v.brand.phone)}</a>` : ''}<a href="/page/contact" class="pageCtaGhost">Contact Us</a><a href="/search" class="pageCtaGhost">Search Homes</a></div></div>`;
}
function demoBar(v) {
  return cfg.demo ? `<aside id="demoBar" aria-label="Demo notice">${esc(t('demoNotice', tv(v)))}</aside>` : '';
}
function header(v, route) {
  const f = v.features;
  const active = (cond) => (cond ? ' class="navActive"' : '');
  // Phone navigation without JavaScript (Dec 20 audit: below 700px the
  // CSS hid #mainNav and no toggle existed in any static file). A
  // <details> summary is the toggle; index.css reveals the nav through
  // #topbar:has(.staticNavDetails[open]). React renders its own button
  // with the same label and panel, so takeover doesn't change the deal.
  return `<a class="skipLink" href="#app">Skip to content</a>${demoBar(v)}<div id="liveTopBar" role="region" aria-label="Office"><div class="topBarInner"><span>${esc(t('topBar', tv(v)))}</span>${v.brand.brokerName ? `<span>${esc(v.brand.brokerName)}, Broker</span>` : ''}<a class="topBarPhone" href="${esc(telHref(v.brand.phone))}">Call/Text ${esc(v.brand.phone || '')}</a></div></div>
      <header id="topbar">
        <a class="brand" href="/"><img id="navLogo" src="${esc(v.brand.navLogo || '/assets/logo-small.png')}" width="171" height="43" alt="${esc(nameOf(v))}" /></a>
        <details class="staticNavDetails"><summary class="navToggle" aria-controls="mainNav">☰ Menu</summary></details>
        <nav id="mainNav" aria-label="Main">
          <a href="/"${active(route === '/')}>Home</a><a href="/search"${active(route === '/search')}>Search Homes</a><a href="/directory"${active(route === '/directory' || route.startsWith('/community') || route.startsWith('/county'))}>55+ Communities</a>${f.soldDisplay ? `<a href="/sold">Recently Sold</a>` : ''}<a href="/page/ourCompany"${active(route === '/page/ourCompany')}>Our Company</a>
          <a href="/page/buying"${active(route === '/page/buying')}>Buying</a><a href="/page/selling"${active(route === '/page/selling')}>Selling</a><a href="/page/ageRules"${active(route === '/page/ageRules')}>55+ Rules</a>
          ${f.contactForm ? `<a href="/page/contact"${active(route === '/page/contact')}>Contact</a>` : ''}
          ${f.portal ? `<a href="/portal" class="portalNavLink">❤ My Portal</a>` : ''}
        </nav>
        ${f.portal ? `<div class="topActions"><a class="btn ghost portalBtn" href="/portal">❤ My Portal</a></div>` : ''}
      </header>`;
}
function footer(v) {
  const f = v.features;
  const tel = telHref(v.brand.phone);
  const agents = ((v.store.config || {}).distribution || {}).agents;
  const showAgents = f.agentPages && Array.isArray(agents) && agents.some((a) => a && a.active !== false);
  // Social buttons carry the network name as text rather than React's
  // inline SVG paths: same links, readable without JS, and no icon path
  // data to keep in sync.
  const social = Object.entries(v.socials).map(([k, url]) =>
    `<a class="socialBtn" href="${esc(url)}" target="_blank" rel="noreferrer" aria-label="${esc(k)}">${esc(k.charAt(0).toUpperCase() + k.slice(1))}</a>`).join('');
  return `<footer id="siteFooter">
        <div class="footCols">
          <div class="footCol"><h2>55+ Areas</h2>${v.counties.map((k) => `<a href="/county/${k.slug}">${esc(k.name)}</a>`).join('')}<a href="/page/ageRules">How 55+ Rules Work</a><a class="footGold" href="/directory">All Communities ›</a></div>
          <div class="footCol"><h2>Company</h2><a href="/page/ourCompany">About the Firm</a>${showAgents ? '<a href="/agents">Our Agents</a>' : ''}<a href="/markets">Market Reports</a>${f.contactForm ? '<a href="/page/contact">Contact Us</a>' : ''}</div>
          <div class="footCol"><h2>Resources</h2><a href="/page/buying">Buy a Home</a><a href="/page/selling">Sell Your Home</a><a href="/page/finance">Finance</a>${v.pages.rentals ? '<a href="/page/rentals">Rentals</a>' : ''}${f.soldDisplay ? '<a href="/sold">Recently Sold</a>' : ''}${f.blog ? '<a href="/blog">55+ Guides</a>' : ''}${f.openHouses ? '<a href="/open-houses">Open Houses</a>' : ''}</div>
          <div class="footCol"><h2>Get Social</h2><div class="socialRow">${social}</div></div>
          <div class="footCol brandCol"><span class="logoChip"><img src="/assets/logo-full.png" width="500" height="332" loading="lazy" alt="${esc(nameOf(v))}" /></span>
            <p>${esc(t('footerBlurb', tv(v)))}</p>
            <p>${esc(nameOf(v))}${v.brand.brokerName ? `<br />${esc(v.brand.brokerName)}, Broker` : ''}</p>
            ${tel ? `<p><a href="${esc(tel)}">Call/Text ${esc(v.brand.phone)}</a></p>` : ''}
            ${v.brand.licenceLine ? `<p class="fine">${esc(v.brand.licenceLine)}</p>` : ''}</div>
        </div>
        <p class="idxDisclaimer"><img src="/assets/equal-housing.png" alt="Equal Housing Opportunity" width="28" height="28" style="vertical-align:middle;margin-right:8px" />${esc(v.disclaimer)}</p>
        <div class="footBar"><span>© ${v.year} ${esc(nameOf(v))}</span><a href="/page/terms">Terms of Use</a><a href="/page/privacy">Privacy Policy</a><a href="/page/accessibility">Accessibility</a><a href="/page/fairHousing">Fair Housing</a><a href="/admin">Agent Log In</a></div>
      </footer>`;
}
function agentGraph(v) {
  const g = {
    '@type': 'RealEstateAgent',
    '@id': (cfg.siteUrl || '') + '/#brokerage',
    name: nameOf(v),
    url: cfg.siteUrl || '/',
    logo: absUrl('/assets/logo-full.png'),
    image: absUrl('/assets/logo-full.png'),
    areaServed: v.counties.map((k) => ({ '@type': 'AdministrativeArea', name: `${k.name}, Florida` })),
  };
  if (v.brand.phone) g.telephone = '+1-' + v.brand.phone;
  if (v.brand.licenceLine) g.identifier = v.brand.licenceLine;
  const sameAs = Object.values(v.socials);
  if (sameAs.length) g.sameAs = sameAs;   // React sends Facebook only; every real profile belongs here
  return g;
}
// One graph that hangs together: the site, the page,
// who publishes it, and the place it's about, tied by @id. Answer engines
// use it to decide what a page covers and who stands behind it. Every
// value comes from the page itself; nothing is claimed here that a
// visitor can't read on it.
function siteNode(v) {
  return { '@type': 'WebSite', '@id': (cfg.siteUrl || '') + '/#website', url: (cfg.siteUrl || '') + '/', name: nameOf(v), alternateName: shortOf(v), inLanguage: 'en-US', publisher: { '@id': (cfg.siteUrl || '') + '/#brokerage' } };
}
function pageNode(v, { type, route, title, description, image, about, lastmod }) {
  const n = { '@type': type || 'WebPage', '@id': absUrl(route) + '#page', url: absUrl(route), name: title, description, inLanguage: 'en-US', isPartOf: { '@id': (cfg.siteUrl || '') + '/#website' }, publisher: { '@id': (cfg.siteUrl || '') + '/#brokerage' } };
  if (image) n.primaryImageOfPage = { '@type': 'ImageObject', url: absUrl(image) };
  if (about) n.about = about;
  if (lastmod) n.dateModified = lastmod;
  return n;
}
function cityPlace(v, name) {
  const city = v.cities.find((c) => c.name === name);
  const k = city ? countyOf(v, city) : v.counties[0];
  return { '@type': 'City', name: `${name}, Florida`, containedInPlace: { '@type': 'AdministrativeArea', name: `${k.name}, Florida` } };
}
function subPlace(v, sub, city) {
  return { '@type': 'Place', name: sub.name, containedInPlace: cityPlace(v, city.name) };
}
function withPageGraph(v, page) {
  return [siteNode(v), pageNode(v, { type: page.schemaType, route: page.route, title: page.title, description: page.description, image: page.guide ? page.image : '', about: page.about, lastmod: page.lastmod }), ...(page.graphs || [])];
}
function breadcrumb(items) {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map(([name, p], i) => ({
      '@type': 'ListItem', position: i + 1, name, item: absUrl(p),
    })),
  };
}
// Pointer FAQs (Dec 19 accuracy pass: "the association sets them, check
// the live listing") were deleted from the content Dec 20, 2026. This filter stays as a
// backstop for admin edits, so schema keeps only
// substantive answers.
const POINTER_FAQ = /This guide doesn't quote|association sets them|Whether an association applies|Shared facilities and access in .* association|confirm the current|recorded documents (?:own|govern|say)/i;
function faqGraph(faq) {
  const real = (faq || []).filter((f) => !POINTER_FAQ.test(f.a || ''));
  return real.length ? [{
    '@type': 'FAQPage',
    mainEntity: real.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  }] : [];
}
// Search Console and Bing Webmaster ownership codes, from the
// environment so verifying the site never needs a code change.
function verificationTags() {
  const tag = (name, value) => (value ? `\n    <meta name="${name}" content="${esc(value)}" />` : '');
  return tag('google-site-verification', String(process.env.GOOGLE_SITE_VERIFICATION || '').trim()) + tag('msvalidate.01', String(process.env.BING_SITE_VERIFICATION || '').trim());
}
function document_(v, bundle, page) {
  const canonical = absUrl(page.route);
  const image = absUrl(page.image || '/assets/logo-full.png');
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <link rel="icon" href="/assets/logo-small.png" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <meta name="theme-color" content="#14505c" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${esc(page.title)}</title>
    <meta name="description" content="${esc(page.description)}" />
    ${page.notFound ? '<meta name="robots" content="noindex" />' : `<meta name="x-static-route" content="${esc(page.route)}" />
    <meta name="robots" content="${page.noindex || cfg.demo ? 'noindex' : 'index,follow,max-image-preview:large,max-snippet:-1'}" />
    <link rel="canonical" href="${esc(canonical)}" />`}${page.route === '/' ? verificationTags() : ''}
    <meta property="og:type" content="${esc(page.ogType || 'website')}" />
    <meta property="og:site_name" content="${esc(nameOf(v))}" />
    <meta property="og:title" content="${esc(page.title)}" />
    <meta property="og:description" content="${esc(page.description)}" />
    <meta property="og:url" content="${esc(canonical)}" />
    <meta property="og:image" content="${esc(image)}" />
    <meta name="twitter:card" content="${page.image ? 'summary_large_image' : 'summary'}" />
    <meta name="twitter:title" content="${esc(page.title)}" />
    <meta name="twitter:description" content="${esc(page.description)}" />
    <meta name="twitter:image" content="${esc(image)}" />
    ${jsonLd(page.notFound ? [] : withPageGraph(v, page))}
    ${HASH_SHIM}
    ${bundle}
  </head>
  <body>
    <div id="root">${header(v, page.route)}
      <main id="app" tabindex="-1">
${page.body}
      </main>
      ${footer(v)}</div>
  </body>
</html>
`;
}

// ---------- guide pieces (App.tsx order and classes) ----------
// Hero/card meta says only what's actually on the page (Dec 20 audit:
// "0 community guides" on 22 home cards, heroes promising FAQs that
// don't exist). Zero counts are omitted, never advertised.
function countMeta(parts) {
  const real = parts.filter(Boolean);
  return real.length ? real.join(' · ') : '';
}
function guideCount(n) { return n ? `${n} confirmed 55+ ${n === 1 ? 'community' : 'communities'}` : ''; }
function faqCount(n) { return n ? `${n} question${n === 1 ? '' : 's'} answered` : ''; }
function cityCardMeta(c) {
  return countMeta([c.subdivisions.length ? guideCount(c.subdivisions.length) : 'City guide', faqCount(c.faq.length)]);
}
function guideHero(v, { image, illustrative, title, meta }) {
  if (!image) return `<div class="guideHero" style="background-image:linear-gradient(rgba(12,58,66,.6),rgba(12,58,66,.6)),url(${esc(cssUrl(v.brand.hero))})"><div class="guideHeroInner"><h1>${esc(title)}</h1>${meta ? `<p class="cityGuideHeroMeta">${esc(meta)}</p>` : ''}</div></div>`;
  return `<figure class="guideFigure"><img src="${esc(image)}" width="1600" height="1000" fetchpriority="high" alt="${esc(title.replace(/^55\+ Homes for Sale in |^Homes for Sale in /, ''))} title card" />${illustrative ? '<figcaption>Illustrative image — not an actual photo of this community.</figcaption>' : ''}</figure>
    <div class="guideTitleBar"><div class="guideHeroInner"><h1>${esc(title)}</h1>${meta ? `<p class="cityGuideHeroMeta">${esc(meta)}</p>` : ''}</div></div>`;
}
function guideAnswer(name, overview) {
  if (!overview) return '';
  const paras = String(overview).split(/\n\n+/).filter((p) => p.trim())
    .map((p) => `<p class="cityGuideSectionBody">${linkify(p)}</p>`).join('');
  return `<section class="cityGuideSection"><h2 class="cityGuideSectionH">${esc(t('aboutHeading', { name }))}</h2>${paras}</section>`;
}
// Live listings stay live. The heading and sub-line are React's; in place
// of the cards, which need the feed, the static file links into the real
// search with the same structured criteria SearchResults would run.
function listingsSection(v, label, searchHref) {
  return `<section class="cityGuideSection" aria-label="55+ homes for sale in ${esc(label)}"><h2 class="cityGuideSectionH">Homes for Sale in ${esc(label)}</h2><div class="listingsInvite"><div><strong>${esc(t('listingsInviteTitle'))}</strong><p>${esc(t('listingsInviteBody'))}</p></div><a class="btn" href="${esc(searchHref)}">See ${esc(label)} homes</a></div></section>`;
}
function searchHref(params) {
  const q = new URLSearchParams();
  for (const [k, val] of Object.entries(params)) if (val) q.append(k, val);
  const s = q.toString();
  return s ? `/search?${s}` : '/search';
}
function subGroups(city) {
  if (!city.subdivisions.length) return '';
  const groups = [
    ['Condos and villas', city.subdivisions.filter((s) => s.propertyGroup === 'condo')],
    ['Detached homes', city.subdivisions.filter((s) => s.propertyGroup === 'single-family')],
    ['More than one home type', city.subdivisions.filter((s) => s.propertyGroup === 'other')],
  ].filter(([, g]) => g.length);
  return `<section class="cityGuideSection" aria-label="Communities in ${esc(city.name)}"><h2 class="cityGuideSectionH">55+ communities in ${esc(city.name)}</h2><p class="cityGuideSectionSub">${esc(t('groupsSub', { n: city.subdivisions.length, communities: city.subdivisions.length === 1 ? 'community' : 'communities' }))}</p>${groups.map(([label, g]) =>
    `<div><h3 class="cityGuideSubGroupH">${esc(label)} (${g.length})</h3><div class="grid">${g.map((s) =>
      `<a class="card subCard" href="/community/${city.slug}/${s.slug}"><div class="cbody"><strong>${esc(s.name)}</strong><p>${esc(s.intro)}</p>${s.contentOnly ? '<span class="meta">Information page — not a listing</span>' : ''}<span class="viewBtn subViewBtn">Open guide →</span></div></a>`).join('')}</div></div>`).join('')}</section>`;
}
function cityMarketLinks(v, city) {
  if (!v.markets.some((m) => m.slug === city.slug)) return '';
  return `<section class="cityGuideSection" aria-label="${esc(city.name)} 55+ market report"><div class="cityGuideMarket"><h3>${esc(city.name)} 55+ market report</h3><p>${esc(t('marketBox', { city: city.name }))}</p><a class="cityGuideMarketBtn" href="/market/${city.slug}">Open the ${esc(city.name)} report →</a></div></section>`;
}
function cityNeighborLinks(v, city) {
  const found = regionNeighbors(v, city);
  if (!found.length) return '';
  const k = countyOf(v, city);
  return `<section class="cityGuideSection" aria-label="${esc(t('neighborsTitle'))}">
      <h2 class="cityGuideSectionH">${esc(t('neighborsTitle'))}</h2>
      <p class="browseLinks">${found.map((c) => `<a href="/community/${c.slug}">${esc(c.name)}</a>`).join('')}<a href="/county/${k.slug}">All of ${esc(k.name)}</a></p>
    </section>`;
}
function faqSection(faq) {
  if (!faq.length) return '';
  return `<section class="cityGuideSection" aria-label="Frequently asked questions"><h2 class="cityGuideSectionH">Frequently asked questions</h2><div class="cityGuideFaqList">${faq.map((f) => `<div class="cityGuideFaqItem"><h3>${esc(f.q)}</h3><p>${linkify(f.a)}</p></div>`).join('')}</div></section>`;
}
// Confirmation box (Dec 20, 2026 — the owner approved deleting the templated
// pointer FAQs; this is what replaces them). It's built from data, not
// prose: the labels repeat the way labels on any site repeat, but the
// links, manager names, and searches differ because the facts differ.
// A row we have nothing for is omitted rather than filled with a
// sentence. It isn't an FAQ and it never enters schema. App.tsx renders
// the identical box, so people see what crawlers see.
function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}
function confirmationBox(rows) {
  const real = rows.filter(Boolean);
  if (!real.length) return '';
  return `<section class="cityGuideSection" aria-label="${esc(t('confirmTitle'))}"><h2 class="cityGuideSectionH">${esc(t('confirmTitle'))}</h2><div class="confirmBox"><dl>${real.map(([label, html]) => `<div class="confirmRow"><dt>${esc(label)}</dt><dd>${html}</dd></div>`).join('')}</dl></div></section>`;
}
function listingsConfirmRow(label, href) {
  return ['Fees', `<a href="${esc(href)}">Homes for sale in ${esc(label)}</a> <span class="confirmNote">${esc(t('feesRow'))}</span>`];
}
function ageConfirmRow() {
  return ['Age rule', `<a href="/page/ageRules">How 55+ rules work</a> <span class="confirmNote">${esc(t('ageRow'))}</span>`];
}
// Link kinds. Content captioned 23 country-club sites and
// 21 voluntary neighborhood associations, but the template only knew
// manager/builder/portal, so all 44 still said "HOA website" above a
// caption explaining that they weren't. An explicit hoaKind wins; until
// content sets "club" / "neighborhood" on those guides, the caption the
// content track already wrote identifies them exactly.
function hoaKindOf(sub) {
  if (sub.hoaKind) return sub.hoaKind;
  const note = String(sub.hoaNote || '');
  if (/^Voluntary neighborhood association/i.test(note)) return 'neighborhood';
  if (/club's own site|club and community site/i.test(note)) return 'club';
  return '';
}
const HOA_LABELS = {
  manager: 'Management company page', builder: 'Builder page',
  portal: 'Resident portal', club: 'Club website',
  neighborhood: 'Neighborhood association', official: 'Association website',
};
function subConfirmationBox(city, sub) {
  const kind = hoaKindOf(sub);
  const hoaLabel = HOA_LABELS[kind] || HOA_LABELS.official;
  const rowLabel = kind === 'club' ? 'Club' : kind === 'neighborhood' ? 'Neighborhood' : 'Association';
  const rows = [];
  if (sub.hoaUrl) {
    rows.push([rowLabel, `<a href="${esc(sub.hoaUrl)}" target="_blank" rel="noreferrer">${hoaLabel}${hostOf(sub.hoaUrl) ? ` — ${esc(hostOf(sub.hoaUrl))}` : ''}</a>${sub.hoaNote ? ` <span class="confirmNote">${esc(sub.hoaNote)}</span>` : ''}`]);
  } else if (!sub.hoaManager && !sub.contentOnly) {
    // No official site means say so.
    rows.push(['Association', `<span class="confirmNote">${esc(t('noSiteRow', { name: sub.name }))}</span>`]);
  }
  if (sub.hoaManager) {
    const name = sub.hoaManagerUrl
      ? `<a href="${esc(sub.hoaManagerUrl)}" target="_blank" rel="noreferrer">${esc(sub.hoaManager)}</a>`
      : esc(sub.hoaManager);
    const contact = [sub.hoaManagerPhone, sub.hoaManagerEmail].filter(Boolean).map(esc).join(' · ');
    rows.push(['Manager on record', `${name}${contact ? ` <span class="confirmNote">${contact}</span>` : ''}`]);
  }
  // Content-only guides claim no prices or availability, so they don't
  // get a listings row that would contradict the page itself.
  if (!sub.contentOnly) rows.push(listingsConfirmRow(sub.name, searchHref({ city: city.name, subdivision: sub.name })));
  rows.unshift(ageConfirmRow());
  return confirmationBox(rows);
}
function guideDisclaimer() {
  return `<p class="subNote guideDisclaimer">${esc(GUIDE_DISCLAIMER)}</p>`;
}

// ---------- pages ----------
function cityPage(v, city) {
  // Boca Raton has a dedicated React component, but it renders the same
  // sections in the same order with the same classes (its only real
  // differences are hard-coded aria labels, a hard-coded market box that
  // resolves identically, and no contentOnly badge — and Boca has no
  // contentOnly subdivisions). One template covers it honestly.
  const route = `/community/${city.slug}`;
  const body = `        <section class="cityGuidePage">${guideHero(v, { image: city.image, illustrative: city.imageIllustrative, title: `55+ Homes for Sale in ${city.name}, FL`, meta: countMeta([guideCount(city.subdivisions.length), faqCount(city.faq.length)]) || 'City guide' })}<div class="cityGuideBody">${guideAnswer(city.name, city.overview || city.intro)}
            ${cityAreaLinks(v, city)}
            ${listingsSection(v, city.name, searchHref({ city: city.name }))}
            ${subGroups(city)}
            ${city.neighborhoodsHtml ? `<section class="cityGuideSection" aria-label="Neighborhoods in ${esc(city.name)}"><h2 class="cityGuideSectionH">Neighborhoods in ${esc(city.name)}</h2><div class="cityGuideSectionBody">${cmsHtml(city.neighborhoodsHtml, v)}</div></section>` : ''}
            ${cityMarketLinks(v, city)}
            ${cityNeighborLinks(v, city)}
            ${faqSection(city.faq)}
            ${confirmationBox([listingsConfirmRow(city.name, searchHref({ city: city.name })), ageConfirmRow()])}
            ${guideDisclaimer()}
            ${ctaBand(v)}
          </div></section>`;
  // The city file embeds every subdivision intro card, so a subdivision
  // edit genuinely changes this page too. Its lastmod is therefore the
  // newest real stamp among the city and its subdivisions.
  const stamps = [city.updatedAt, ...city.subdivisions.map((s) => s.updatedAt)].map(lastmodOf).filter(Boolean).sort();
  return {
    route, body, image: city.image, guide: true, about: cityPlace(v, city.name), schemaType: 'CollectionPage',
    title: fitTitle([`55+ Communities in ${city.name}, FL | ${shortOf(v)}`, `55+ Communities in ${city.name}, FL`, `55+ in ${city.name}`]),
    description: metaDesc(city.name, city.overview || city.intro, 'See each community and its homes for sale.'),
    noindex: city.noindex || v.noindexRoutes.has(route),
    lastmod: stamps[stamps.length - 1] || '',
    graphs: [agentGraph(v), ...faqGraph(city.faq),
      breadcrumb([['Home', '/'], ['55+ Communities', '/directory'], [city.name, route]])],
  };
}
function subPage(v, city, sub) {
  const route = `/community/${city.slug}/${sub.slug}`;
  const siblings = siblingSubdivisions(city, sub);
  const body = `        <section class="cityGuidePage">${guideHero(v, { image: sub.image, illustrative: sub.imageIllustrative, title: sub.contentOnly ? `${sub.name}, ${city.name}, FL` : `Homes for Sale in ${sub.name}, ${city.name}, FL`, meta: countMeta([faqCount(sub.faq.length)]) || 'Community guide' })}<div class="cityGuideBody">
            <p class="crumb"><a href="/community/${city.slug}">← 55+ communities in ${esc(city.name)}</a></p>
            ${sub.contentOnly ? '<p class="subNote">Information page — not a listing. No prices or availability are claimed beyond the sources quoted.</p>' : ''}
            ${guideAnswer(sub.name, sub.overview || sub.intro)}
            ${sub.contentOnly ? '' : listingsSection(v, sub.name, searchHref({ city: city.name, subdivision: sub.name }))}
            ${faqSection(sub.faq)}
            ${subConfirmationBox(city, sub)}
            ${siblings.length ? `<section class="cityGuideSection" aria-label="More 55+ communities in ${esc(city.name)}"><h2 class="cityGuideSectionH">More 55+ communities in ${esc(city.name)}</h2>${siblings.length === 1 ? `<div class="grid">${siblings.map((s) => `<a class="card subCard" href="/community/${city.slug}/${s.slug}"><div class="cbody"><strong>${esc(s.name)}</strong><p>${esc(s.intro)}</p><span class="viewBtn subViewBtn">Open guide →</span></div></a>`).join('')}</div>` : `<p class="browseLinks">${siblings.map((s) => `<a href="/community/${city.slug}/${s.slug}">${esc(s.name)}</a>`).join('')}</p>`}<p><a href="/community/${city.slug}">Everything in ${esc(city.name)} →</a></p></section>` : ''}
            ${cityMarketLinks(v, city)}
            ${guideDisclaimer()}
            ${ctaBand(v)}
          </div></section>`;
  const name = `${sub.name}, ${city.name}`;
  return {
    route, body, image: sub.image, guide: true, about: subPlace(v, sub, city),
    title: sub.contentOnly
      ? fitTitle([`${name} — Community Information | ${shortOf(v)}`, `${name} Community Guide | ${shortOf(v)}`, `${name} Guide`, name])
      : fitTitle([`${sub.name} 55+ Community, ${city.name} | ${shortOf(v)}`, `${sub.name} 55+ Community, ${city.name}`, `${sub.name}, a 55+ Community`, name]),
    description: metaDesc(name, sub.overview || sub.intro, sub.contentOnly ? '' : 'Homes for sale and what to check first.'),
    noindex: sub.noindex || v.noindexRoutes.has(route),   // per guide only: holding a city doesn't hold its subdivisions
    lastmod: lastmodOf(sub.updatedAt),
    graphs: [agentGraph(v), ...faqGraph(sub.faq),
      breadcrumb([['Home', '/'], ['55+ Communities', '/directory'], [city.name, `/community/${city.slug}`], [sub.name, route]])],
  };
}
function cityCards(v, cities) {
  return `<div class="grid browseGrid">${cities.map((c) => `<a class="card browseCard" href="/community/${c.slug}"><img class="browseImg" src="${esc(c.image || v.brand.hero)}" alt="" loading="lazy" style="filter:hue-rotate(${[...c.slug].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 4 * 18 - 27}deg)" /><div class="cbody"><strong>${esc(c.name)}</strong><p class="meta">${esc(cityCardMeta(c))}</p><span class="exploreBtn">See communities</span></div></a>`).join('')}</div>`;
}
function directoryPage(v) {
  const total = v.cities.reduce((n, c) => n + c.subdivisions.length, 0);
  return {
    route: '/directory',
    title: fitTitle([`${t('directoryTitle')} | ${shortOf(v)}`, t('directoryTitle')]),
    description: truncDesc(t('directoryMeta', tv(v, { n: total }))),
    noindex: v.noindexRoutes.has('/directory'),
    body: `        <section class="dsPage"><h1>${esc(t('directoryTitle'))}</h1><p class="dsIntro">${esc(t('directoryIntro'))}</p>${v.counties.map((k) => `<section class="countySection" id="${k.slug}" aria-label="${esc(k.name)}"><h2>${esc(k.name)}</h2><p>${esc(k.intro)} <a href="/county/${k.slug}">Read the ${esc(k.name)} overview</a></p>${cityCards(v, countyCities(v, k))}</section>`).join('')}
          ${areaPages(v)}
          ${ctaBand(v)}</section>`,
    schemaType: 'CollectionPage',
    graphs: [agentGraph(v), breadcrumb([['Home', '/'], ['55+ Communities', '/directory']]),
      { '@type': 'ItemList', name: t('directoryTitle'), numberOfItems: v.cities.length,
        itemListElement: v.cities.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, url: absUrl(`/community/${c.slug}`) })) }],
  };
}
// Each county is its own section of the site, with every community in it.
function countyPage(v, k) {
  const route = `/county/${k.slug}`;
  const cities = countyCities(v, k);
  const markets = v.markets.filter((m) => cities.some((c) => c.slug === m.slug));
  return {
    route, schemaType: 'CollectionPage', about: { '@type': 'AdministrativeArea', name: `${k.name}, Florida` },
    title: fitTitle([`55+ Communities in ${k.name}, Florida | ${shortOf(v)}`, `55+ Communities in ${k.name}`]),
    description: metaDesc(k.name, `${k.intro} ${k.overview}`),
    noindex: v.noindexRoutes.has(route),
    body: `        <section class="dsPage countyPage"><p class="crumb"><a href="/directory">← All counties</a></p><h1>55+ Communities in ${esc(k.name)}</h1><p class="dsIntro">${esc(k.intro)}</p>
          ${k.overview.split(/\n\n+/).map((x) => `<p class="cityGuideSectionBody">${linkify(x)}</p>`).join('')}
          <section class="cityGuideSection" aria-label="Parts of ${esc(k.name)}"><h2 class="cityGuideSectionH">Parts of the county</h2>${regionCards(v, k)}</section>
          <section class="cityGuideSection" aria-label="Every community by city"><h2 class="cityGuideSectionH">Every community by city</h2>${cities.map((c) => `<h3><a href="/community/${c.slug}">${esc(c.name)}</a></h3><p class="browseLinks">${c.subdivisions.map((x) => `<a href="/community/${c.slug}/${x.slug}">${esc(x.name)}</a>`).join('')}</p>`).join('')}</section>
          ${markets.length ? `<section class="cityGuideSection" aria-label="Market reports"><h2 class="cityGuideSectionH">Market reports</h2><p class="browseLinks">${markets.map((m) => `<a href="/market/${m.slug}">${esc(m.name)}</a>`).join('')}</p></section>` : ''}
          ${faqSection(k.faq)}
          ${ctaBand(v)}</section>`,
    graphs: [agentGraph(v), ...faqGraph(k.faq), breadcrumb([['Home', '/'], ['55+ Communities', '/directory'], [k.name, route]])],
  };
}
// Area pages ("Living in Jupiter") were in the sitemap with no link to
// them anywhere. The directory and the matching
// city guide both link them now. App.tsx renders the same two blocks.
function areaPages(v) {
  if (!v.pills.length) return '';
  return `<section class="cityGuideSection" aria-label="${esc(t('topicsTitle'))}"><h2 class="cityGuideSectionH">${esc(t('topicsTitle'))}</h2><p class="browseLinks">${v.pills.map((p) => `<a href="/pill/${p.slug}">${esc(p.title)}</a>`).join('')}</p></section>`;
}
function cityAreaLinks(v, city) {
  const mine = v.pills.filter((p) => String(p.city || '').toLowerCase() === city.name.toLowerCase());
  return mine.length ? `<p class="browseLinks areaLinks">${mine.map((p) => `<a href="/pill/${p.slug}">${esc(p.title)}</a>`).join('')}</p>` : '';
}
// Market reports. The numbers still load
// live and never get baked in, because a baked median goes stale between
// rebuilds. What changed is everything around them: the methodology is
// on the page, in the same words the API and React use
// (lib/market-methodology.js), /markets explains why these eight cities
// instead of listing them without a reason, and calculated statistics
// disappear entirely when the marketDerivatives switch is off.
function marketStatsShown(v) {
  const m = marketMethodology(nameOf(v));
  return { m, stats: m.stats.filter((x) => v.features.marketDerivatives || !x.derived) };
}
function methodologyHtml(v) {
  const { m, stats } = marketStatsShown(v);
  return `<section class="cityGuideSection marketMethod" aria-label="${esc(m.heading)}"><h2 class="cityGuideSectionH">${esc(m.heading)}</h2>
      <p class="cityGuideSectionBody">${esc(m.intro)}</p>
      ${v.features.marketDerivatives ? '' : `<p class="cityGuideSectionBody"><strong>${esc(m.derivativesOff)}</strong></p>`}
      <h3>${esc(m.filtersHeading)}</h3><p class="cityGuideSectionBody">${esc(m.filters)}</p>
      ${stats.map((x) => `<h3>${esc(x.label)}</h3><p class="cityGuideSectionBody">${esc(x.method)}</p>`).join('')}
      <h3>${esc(m.caveatsHeading)}</h3>
      ${m.caveats.map((c) => `<p class="cityGuideSectionBody">${esc(c)}</p>`).join('')}
      <p class="subNote">${esc(m.attribution)}</p></section>`;
}
function marketsPage(v) {
  const cards = v.markets.map((m) => {
    const city = v.cities.find((c) => c.slug === m.slug);
    return `<div class="card marketIndexCard"><div class="cbody"><strong>${esc(m.name)}</strong><p>${esc(t('marketBox', { city: m.name }))}</p><p><a class="exploreBtn" href="/market/${m.slug}">Open the report →</a></p>${city ? `<p><a href="/community/${city.slug}">${esc(guideCount(city.subdivisions.length))}</a> · <a href="${esc(searchHref({ city: m.name }))}">Homes for sale</a></p>` : ''}</div></div>`;
  }).join('');
  return {
    route: '/markets',
    title: fitTitle([`${t('marketsTitle')}: ${v.region} | ${shortOf(v)}`, `${t('marketsTitle')} | ${shortOf(v)}`]),
    description: truncDesc(t('marketsIntro')),
    noindex: v.noindexRoutes.has('/markets'),
    body: `        <section class="dsPage"><h1>${esc(t('marketsTitle'))}</h1><p class="dsIntro">${esc(t('marketsIntro'))}</p>
      ${t('marketsBody').split(/\n\n+/).map((x) => `<p class="cityGuideSectionBody">${esc(x)}</p>`).join('')}
      <div class="marketIndexGrid">${cards}</div>
      ${methodologyHtml(v)}
      <p class="cityGuideSectionBody">${esc(t('marketsMissing'))}</p>
          ${ctaBand(v)}</section>`,
    graphs: [agentGraph(v), breadcrumb([['Home', '/'], ['Market Reports', '/markets']]),
      { '@type': 'ItemList', name: t('marketsTitle'),
        itemListElement: v.markets.map((m, i) => ({ '@type': 'ListItem', position: i + 1, name: `${m.name} 55+ market report`, url: absUrl(`/market/${m.slug}`) })) }],
  };
}
function marketPage(v, m) {
  const route = `/market/${m.slug}`;
  const city = v.cities.find((c) => c.slug === m.slug);
  const { stats } = marketStatsShown(v);
  return {
    route,
    title: fitTitle([`${m.name} 55+ Market Report | ${shortOf(v)}`, `${m.name} 55+ Market Report`]),
    description: truncDesc(t('marketBox', { city: m.name }) + ' The page explains how each number is worked out.'),
    noindex: v.noindexRoutes.has(route),
    body: `        <section class="dsPage"><h1>${esc(m.name)} 55+ Market Report</h1><p class="dsIntro">${esc(t('marketIntro', { city: m.name }))}</p>
      <p class="dsNote">${esc(t('marketNote'))}</p><div class="marketStats">${stats.map((x) => `<div class="card marketStatCard"><div class="cbody"><span class="marketStatValue" aria-hidden="true">Live</span><strong>${esc(x.label)}</strong><p>${esc(x.note)}</p></div></div>`).join('')}</div>
      <p style="margin-top:20px"><a class="btn" href="${esc(searchHref({ city: m.name }))}">See 55+ homes in ${esc(m.name)}</a>${v.features.soldDisplay ? ` <a class="btn ghost" href="/sold?city=${encodeURIComponent(m.name)}">Recently sold in ${esc(m.name)}</a>` : ''}</p>
      ${methodologyHtml(v)}
      ${city ? `<section class="cityGuideSection" aria-label="55+ communities in ${esc(city.name)}"><h2 class="cityGuideSectionH">55+ communities in ${esc(city.name)}</h2><p class="cityGuideSectionBody">${esc(city.intro)}</p><p><a href="/community/${city.slug}">Open the ${esc(city.name)} guide →</a></p></section>` : ''}
      <section class="cityGuideSection" aria-label="More market reports"><h2 class="cityGuideSectionH">More market reports</h2><p class="browseLinks">${v.markets.filter((x) => x.slug !== m.slug).map((x) => `<a href="/market/${x.slug}">${esc(x.name)}</a>`).join('')}</p><p><a href="/markets">All 55+ market reports →</a></p></section>
      ${ctaBand(v)}</section>`,
    graphs: [agentGraph(v), breadcrumb([['Home', '/'], ['Market Reports', '/markets'], [m.name, route]])],
  };
}
// The communities a topic page compares, as "city/community" slugs. One
// that is no longer published drops out.
function pillCommunities(v, pill) {
  const found = pill.communities.map((ref) => {
    const [a, b] = ref.split('/');
    const c = v.cities.find((x) => x.slug === a); const sub = c && c.subdivisions.find((x) => x.slug === b);
    return sub ? { c, sub } : null;
  }).filter(Boolean);
  if (!found.length) return '';
  return `<section class="cityGuideSection" aria-label="Communities on this page"><h2 class="cityGuideSectionH">Communities to compare</h2><div class="grid">${found.map(({ c, sub }) => `<a class="card subCard" href="/community/${c.slug}/${sub.slug}"><div class="cbody"><strong>${esc(sub.name)}</strong><span class="meta">${esc(c.name)}</span><p>${esc(sub.intro)}</p><span class="viewBtn subViewBtn">Open guide →</span></div></a>`).join('')}</div></section>`;
}
function pillPage(v, pill) {
  const route = `/pill/${pill.slug}`;
  const parent = v.cities.find((c) => c.name.toLowerCase() === String(pill.city || '').toLowerCase());
  // pill.disclosure exists in the store but React never renders it, so the
  // static file doesn't either. The shared guide disclaimer covers the
  // same ground; rendering stored copy only crawlers see would be worse.
  return {
    route, image: v.brand.hero, guide: true,
    title: fitTitle([`${pill.title} | ${shortOf(v)}`, pill.title]),
    description: metaDesc(pill.label, pill.overview || pill.intro),
    noindex: pill.noindex || v.noindexRoutes.has(route),
    lastmod: lastmodOf(pill.updatedAt),
    body: `        <section class="cityGuidePage"><div class="guideHero" style="background-image:linear-gradient(rgba(12,58,66,.6),rgba(12,58,66,.6)),url(${esc(cssUrl(v.brand.hero))})"><div class="guideHeroInner"><h1>${esc(pill.title)}</h1>${pill.faq.length ? `<p class="cityGuideHeroMeta">${esc(faqCount(pill.faq.length))}</p>` : ''}</div></div><div class="cityGuideBody">
            ${parent ? `<p class="crumb"><a href="/community/${parent.slug}">55+ communities in ${esc(parent.name)} →</a></p>` : ''}
            ${guideAnswer('these communities', pill.overview || pill.intro)}
            ${pillCommunities(v, pill)}
            ${listingsSection(v, pill.city || v.region, searchHref({ city: pill.city, zip: pill.zip }))}
            ${faqSection(pill.faq)}
            ${confirmationBox([listingsConfirmRow(pill.city || v.region, searchHref({ city: pill.city, zip: pill.zip })), ageConfirmRow()])}
            ${guideDisclaimer()}
            ${ctaBand(v)}
          </div></section>`,
    about: pill.city ? cityPlace(v, pill.city) : undefined,
    graphs: [agentGraph(v), ...faqGraph(pill.faq), breadcrumb([['Home', '/'], ['55+ Communities', '/directory'], ...(parent ? [[parent.name, `/community/${parent.slug}`]] : []), [pill.title, route]])],
  };
}
// The static Contact page used to say "use the form below" above a footer
//, because the form was React-only. This is a real HTML
// form posting to the same /api/contact endpoint React uses; the server
// accepts the form encoding and answers with a plain thank-you page, so
// it works with JavaScript off, on a slow connection, and for anyone the
// bundle failed. React still replaces it with the richer version.
function contactFormHtml(v) {
  if (!v.features.contactForm) return '';
  const tel = telHref(v.brand.phone);
  return `<div class="contactPageGrid"><div class="contactPageSide"><div class="contactPageCard"><h2>Call or text</h2>${tel ? `<a href="${esc(tel)}" class="contactPagePhone">${esc(v.brand.phone)}</a>` : ''}<p>${v.brand.brokerName ? `${esc(v.brand.brokerName)}, Broker<br />` : ''}${esc(nameOf(v))}<br />${esc(v.area)}, Florida</p>${v.brand.licenceLine ? `<p>${esc(v.brand.licenceLine)}</p>` : ''}</div><div class="contactPageCard"><h2>${esc(t('contactPrivacyTitle'))}</h2><p>${t('contactPrivacy')}</p><a href="/page/ourCompany" class="contactPageOutlineBtn">About the firm</a></div></div>
      <div class="contactPageMain"><div class="contactPageCard"><h2>Send a Message</h2>
      <form class="contactPageForm" method="post" action="/api/contact">
        <div class="contactPageFormRow">
          <label>First name * <input name="firstName" required placeholder="First name" autocomplete="given-name" /></label>
          <label>Last name <input name="lastName" placeholder="Last name" autocomplete="family-name" /></label>
          <label>Email * <input name="email" required type="email" placeholder="you@example.com" autocomplete="email" /></label>
          <label>Phone <input name="phone" type="tel" placeholder="(561) 555-0123" autocomplete="tel" /></label>
        </div>
        <label class="contactPageMsgLabel">Message * <textarea name="message" required rows="5" placeholder="${esc(t('contactPlaceholder'))}"></textarea></label>
        <label class="consentField"><input name="consent" type="checkbox" value="true" required /><span>By submitting, you agree to be contacted about this inquiry by call, text, or email. Message and data rates may apply to texts; reply STOP to end them. See our <a href="/page/privacy">privacy policy</a> and <a href="/page/terms">terms of use</a>.</span></label>
        <div class="contactPageBtnRow"><button type="submit" class="contactPageSendBtn">Send Message</button></div>
      </form></div></div></div>`;
}
// The valuation widget without JavaScript. The instant ballpark needs
// the live feed, so this file doesn't fake one: it explains the two
// steps in the same words React uses and posts step 2, the agent
// verification request, to the same endpoint. Someone whose bundle
// failed still reaches an agent, and a crawler reads what the tool does
// instead of an empty card.
function sellerValuationHtml(v) {
  const tel = telHref(v.brand.phone);
  const call = tel ? `<a href="${esc(tel)}">${esc(v.brand.phone)}</a>` : esc(v.brand.phone);
  const ballpark = v.features.sellerEstimate
    ? `<p>${t('sellIntroOn')}</p><p class="subNote">${esc(t('sellNoJs'))} ${esc(t('sellFine'))}</p>`
    : `<p>${esc(t('sellIntroOff'))}</p>`;
  return `${ballpark}
      <form class="sellingForm" method="post" action="/api/seller/submit" aria-label="${esc(t('sellStep2'))}">
        <div class="sellingStep2">${esc(t('sellStep2'))}</div>
        <label>Property address you are selling <input name="address" placeholder="Street address" autocomplete="street-address" /></label>
        <div class="sellingFormRow">
          <label>City <input name="city" placeholder="e.g. Delray Beach" /></label>
          <label>ZIP <input name="zip" placeholder="33446" inputmode="numeric" /></label>
          <label>Bedrooms <input name="beds" placeholder="2" type="number" min="0" max="12" /></label>
          <label>Bathrooms <input name="baths" placeholder="2" type="number" min="0" max="12" /></label>
          <label>Living area (sqft) <input name="sqft" placeholder="1,100" type="number" min="0" /></label>
          <label>Condition <select name="condition"><option>Excellent</option><option selected>Good</option><option>Fair</option><option>Needs work</option></select></label>
        </div>
        <label>Your name * <input name="name" required placeholder="Your full name" autocomplete="name" /></label>
        <label>Email address * <input name="email" required type="email" placeholder="you@example.com" autocomplete="email" /></label>
        <label>Phone number <input name="phone" placeholder="(561) 555-0123" autocomplete="tel" type="tel" /></label>
        <button type="submit" class="sellingNavyBtn">${esc(t('sellButton'))}</button>
        <p class="sellingFine">You can also call or text ${call}. Your request is saved in the firm's client list, as the <a href="/page/privacy">privacy policy</a> explains.</p>
      </form>`;
}
function communitiesWeServeHtml(v) {
  return `<h2 class="ourCompanyCommunitiesH">${esc(t('aboutAreasTitle'))}</h2>
      <p class="ourCompanyCommunitiesIntro">${esc(t('aboutAreasSub'))}</p>
      ${v.counties.map((k) => `<h3 class="countyName"><a href="/county/${k.slug}">${esc(k.name)}</a></h3>${regionCards(v, k)}`).join('')}`;
}
// Every CMS page renders the store's copy, with code supplying only the
// working pieces the copy positions by slot (lib/cms-render.js). React
// renders the identical bodyHtml and swaps in the live widgets, so an
// admin edit reaches a person and Google in the same rebuild.
const CMS_SECTION_CLASS = { contact: 'contactPage', buying: 'buyingPage', selling: 'sellingPage', ourCompany: 'ourCompanyPage' };
const CMS_H1_CLASS = { contact: 'contactH2', buying: 'buyingH2', selling: 'sellingH2', ourCompany: 'ourCompanyH2' };
function cmsSlots(v) {
  return {
    'contact-form': contactFormHtml(v),
    'seller-valuation': sellerValuationHtml(v),
    'communities-we-serve': communitiesWeServeHtml(v),
  };
}
const CMS_SCHEMA_TYPE = { contact: 'ContactPage', ourCompany: 'AboutPage' };
function cmsPage(v, key, page) {
  const route = `/page/${key}`;
  const title = fillPlaceholdersText(String(page.title || key), v.vars);
  const slots = cmsSlots(v);
  // A form a page promises shouldn't vanish because an edit dropped its
  // slot, so the working piece for these keys is appended when the copy
  // doesn't position it.
  const required = { contact: ['contact-form'], selling: ['seller-valuation'] }[key] || [];
  const inner = page.bodyHtml
    ? fillSlots(cmsHtml(page.bodyHtml, v), slots, required)
    : `<p class="dsBodyText">${esc(fillPlaceholdersText(page.body || '', v.vars))}</p>`;
  // Legal and policy pages stay plain. The rest get the same call band
  // React carries, so a short page ends with somewhere to go.
  const plain = ['privacy', 'terms', 'accessibility', 'fairHousing'].includes(key);
  const described = page.description
    ? fillPlaceholdersText(String(page.description), v.vars)
    : stripHtml(fillPlaceholders(page.bodyHtml || page.body || title, v.vars));
  return {
    route, schemaType: CMS_SCHEMA_TYPE[key],
    title: fitTitle([`${title} | ${shortOf(v)}`, title]),
    description: truncDesc(described),
    noindex: page.noindex === true || v.noindexRoutes.has(route),
    lastmod: lastmodOf(page.updatedAt),
    body: `        <section class="${CMS_SECTION_CLASS[key] || 'dsPage'}"><h1${CMS_H1_CLASS[key] ? ` class="${CMS_H1_CLASS[key]}"` : ''}>${esc(title)}</h1>${plain || !CMS_SECTION_CLASS[key] ? `<div class="dsBodyText">${inner}</div>` : inner}${plain ? '' : ctaBand(v)}</section>`,
    graphs: [agentGraph(v), breadcrumb([['Home', '/'], [title, route]])],
  };
}
// Blog (Dec 20 audit: 61 sitemap URLs with no file, each an empty shell
// canonicalised to home). Posts are plain text in the store, so they go
// through this generator like everything else — own title, description,
// canonical, Article schema with the post's real date, and paragraphs a
// crawler that doesn't run JavaScript can actually read.
function blogIndexPage(v) {
  const cats = [...new Set(v.blogPosts.map((p) => p.category).filter(Boolean))];
  return {
    route: '/blog',
    title: `${t('blogTitle')} | ${shortOf(v)}`,
    description: truncDesc(t('blogIntro')),
    noindex: v.noindexRoutes.has('/blog'),
    body: `        <section class="dsPage"><h1>${esc(t('blogTitle'))}</h1><p class="dsIntro">${esc(t('blogIntro'))}</p>${v.blogPosts.length === 0 ? '<p class="dsIntro">No posts yet — check back soon.</p>' : v.blogPosts.map((post) => `<article><h2><a href="/blog/${esc(post.slug)}">${esc(post.title)}</a></h2><p class="meta">${esc([post.category, longDate(post.date)].filter(Boolean).join(' · '))}</p><p>${esc(excerpt(plainBlog(post.body), 220))}</p></article>`).join('')}
            ${cats.length ? `<p class="dsNote">Categories: ${esc(cats.join(', '))}</p>` : ''}
          ${ctaBand(v)}</section>`,
    graphs: [agentGraph(v), breadcrumb([['Home', '/'], ['55+ Guides', '/blog']])],
  };
}
function blogPostPage(v, post) {
  const route = `/blog/${post.slug}`;
  const paras = blogHtml(post.body, esc, linkify);
  const plain = plainBlog(post.body);
  const article = {
    '@type': 'Article',
    headline: post.title,
    description: truncDesc(excerpt(plain, 220)),
    wordCount: plain.split(/\s+/).length,
    url: absUrl(route),
    mainEntityOfPage: absUrl(route),
    author: { '@type': 'Organization', name: nameOf(v), url: cfg.siteUrl || '/' },
    publisher: { '@type': 'Organization', name: nameOf(v), url: cfg.siteUrl || '/', logo: { '@type': 'ImageObject', url: absUrl('/assets/logo-full.png') } },
    image: absUrl('/assets/logo-full.png'), inLanguage: 'en-US',
  };
  if (lastmodOf(post.date)) article.datePublished = lastmodOf(post.date);
  if (lastmodOf(post.updatedAt)) article.dateModified = lastmodOf(post.updatedAt);
  if (post.category) article.articleSection = post.category;
  // The next four in the category, wrapping round, so every article is
  // linked from others rather than the same four from all of them.
  const peers = v.blogPosts.filter((x) => x.category === post.category);
  const at = peers.findIndex((x) => x.slug === post.slug);
  const more = [...peers.slice(at + 1), ...peers.slice(0, at)].slice(0, 4);
  return {
    route, ogType: 'article',
    title: fitTitle([`${post.title} | ${shortOf(v)}`, post.title]),
    description: truncDesc(excerpt(plain, 220)),
    noindex: post.noindex || v.noindexRoutes.has(route),
    lastmod: lastmodOf(post.updatedAt || post.date),
    body: `        <section class="dsPage blogPost"><p class="crumb"><a href="/blog">← All articles</a></p><h1>${esc(post.title)}</h1><p class="meta">${esc([post.category, longDate(post.date)].filter(Boolean).join(' · '))}</p><div class="blogBody">${paras}</div>${more.length ? `<section class="cityGuideSection" aria-label="More articles"><h2 class="cityGuideSectionH">More${post.category ? ` on ${esc(post.category.toLowerCase())}` : ' articles'}</h2><p class="browseLinks">${more.map((x) => `<a href="/blog/${esc(x.slug)}">${esc(x.title)}</a>`).join('')}</p></section>` : ''}${ctaBand(v)}</section>`,
    graphs: [agentGraph(v), article, ...faqGraph(blogFaq(post.body)), breadcrumb([['Home', '/'], ['55+ Guides', '/blog'], [post.title, route]])],
  };
}
function homePage(v) {
  // A subset of what React shows: the search form and the live homes need
  // JavaScript, everything else is here.
  const home = (v.pages && v.pages.home) || {};
  const headline = fillPlaceholdersText(String(home.heroHeadline || t('homeTitle', tv(v))), v.vars);
  const sub = fillPlaceholdersText(String(home.heroSub || ''), v.vars);
  const welcome = home.welcomeHtml ? cmsHtml(home.welcomeHtml, v) : '';
  const tel = telHref(v.brand.phone);
  return {
    route: '/',
    title: fitTitle([`${t('homeTitle', tv(v))} | ${shortOf(v)}`, t('homeTitle', tv(v)), `55+ Homes for Sale | ${nameOf(v)}`]),
    description: truncDesc(t('homeDescription', tv(v))),
    noindex: v.noindexRoutes.has('/'),
    body: `        <div class="homePage">
            <section class="hero heroLive" style="background-image:linear-gradient(rgba(9,45,52,.45),rgba(9,45,52,.72)),url(${esc(cssUrl(v.brand.hero))})">
              <h1>${esc(headline)}</h1>
              ${sub ? `<p class="heroSub">${esc(sub)}</p>` : ''}
              <p class="homeCtaRow"><a class="btn homeCtaPrimary" href="/search">Search 55+ Homes</a> <a class="btn homeCtaGhost" href="/directory">${esc(t('homeBrowseBtn'))}</a></p>
              ${tel ? `<p class="heroCall">${esc(t('heroCall'))} <a href="${esc(tel)}">${esc(v.brand.phone)}</a></p>` : ''}
            </section>
            <section class="homeWelcomeBand"><div class="homeInner">${welcome}
            <h3 class="homeSub">${esc(t('homeAreasTitle'))}</h3>
              <p class="homeSubIntro">${esc(t('homeAreasSub'))}</p>
              ${countySections(v)}
            <h3 class="homeSub">${esc(t('homeGuidesTitle'))}</h3>
              <p class="homeSubIntro homeGuidesIntro">${esc(t('homeGuidesSub'))}</p>
              <div class="grid homeGuideGrid">${v.cities.map((c) =>
                `<a class="card homeGuideCard" href="/community/${c.slug}"><div class="cbody"><strong>${esc(c.name)}</strong><p class="meta">${esc(cityCardMeta(c))}</p><span class="exploreBtn">See communities</span></div></a>`).join('')}</div>
            <h3 class="homeSub">${esc(t('homeMarketsTitle'))}</h3>
              <p class="homeSubIntro">${esc(t('homeMarketsSub'))}</p>
              <p class="browseLinks homeMarketPills">${v.markets.map((m) => `<a href="/market/${m.slug}">${esc(m.name)}</a>`).join('')}</p>
            </div></section>
            <section class="homeBrowseSection"><div class="homeInner"><h2>${esc(t('homeBrowseTitle'))}</h2>
              <p>${esc(t('homeBrowseSub'))}</p>
              <p class="homeCtaRow"><a class="btn homeCtaPrimary" href="/directory">${esc(t('homeBrowseBtn'))}</a> <a class="btn homeCtaGhost" href="/markets">Market Reports</a></p>
            </div></section>
          </div>`,
    graphs: [agentGraph(v)],
  };
}
function allPages(v) {
  const pages = [homePage(v), directoryPage(v), marketsPage(v), ...v.counties.map((k) => countyPage(v, k))];
  for (const m of v.markets) pages.push(marketPage(v, m));
  for (const city of v.cities) {
    pages.push(cityPage(v, city));
    for (const sub of city.subdivisions) pages.push(subPage(v, city, sub));
  }
  for (const pill of v.pills) pages.push(pillPage(v, pill));
  for (const [key, page] of Object.entries(v.pages)) {
    if (key === 'home' || !safeSlug(key) || !page || typeof page !== 'object') continue;
    if (!page.bodyHtml && !page.body) continue;   // nothing editable to publish
    pages.push(cmsPage(v, key, page));
  }
  if (v.features.blog) {
    pages.push(blogIndexPage(v));
    for (const post of v.blogPosts) pages.push(blogPostPage(v, post));
  }
  // First route wins; a CMS page key can't shadow a guide.
  const seen = new Set();
  return pages.filter((p) => (seen.has(p.route) ? false : seen.add(p.route)));
}

// ---------- manifest, hash, build ----------
function normalizeRoute(p) {
  let s = String(p || '').split('?')[0].split('#')[0];
  try { s = decodeURIComponent(s); } catch { /* keep the raw path */ }
  if (!s.startsWith('/')) s = '/' + s;
  s = s.replace(/\/{2,}/g, '/');
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s || '/';
}
function contentHash(store, bundle) {
  const s = store || {}; const c = s.config || {};
  const input = JSON.stringify({
    v: GENERATOR_VERSION,
    siteUrl: cfg.siteUrl, demo: cfg.demo, copy: COPY, counties: COUNTIES,
    markets: cfg.markets,
    defaultDisclaimer: cfg.defaultDisclaimer,
    bundle,
    year: new Date().getFullYear(),
    communities: s.communities || null,
    pillPages: s.pillPages || null,
    pages: s.pages || null,
    blogPosts: s.blogPosts || null,
    noindexRoutes: s.noindexRoutes || null,
    branding: c.branding || null,
    social: c.social || null,
    site: c.site || null,
    features: c.features || null,
    // Footer agent link depends on whether any agent is active.
    agentsActive: Array.isArray((c.distribution || {}).agents)
      ? c.distribution.agents.some((a) => a && a.active !== false) : false,
  });
  return crypto.createHash('sha256').update(input).digest('hex');
}
function manifestPath() { return path.join(cfg.dir, 'manifest.json'); }
function loadManifest() {
  if (manifest) return manifest;
  try {
    const m = JSON.parse(fs.readFileSync(manifestPath(), 'utf8'));
    if (m && typeof m === 'object' && m.routes && typeof m.routes === 'object') manifest = m;
  } catch { /* missing or unreadable manifest means rebuild */ }
  return manifest;
}
function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}
function relFile(route) {
  return route === '/' ? 'index.html' : path.join(...route.split('/').filter(Boolean), 'index.html');
}
function rebuild(store, reason) {
  needCfg();
  const started = Date.now();
  const { tags: bundle, warning } = bundleTags();
  const v = siteView(store);
  const pages = allPages(v);
  const routes = {};
  const before = (loadManifest() || {}).routes || null;
  // Render everything before writing anything, so a template error can't
  // leave half the site on the new content and half on the old.
  const rendered = pages.map((p) => ({ p, html: document_(v, bundle, p) }));
  for (const { p, html } of rendered) {
    const rel = relFile(p.route);
    writeAtomic(path.join(cfg.dir, rel), html);
    const entry = { file: rel };
    if (p.lastmod) entry.lastmod = p.lastmod;
    if (p.noindex) entry.noindex = true;
    entry.sum = crypto.createHash('sha256').update([p.title, p.description, p.body].join('\n')).digest('hex').slice(0, 16);
    routes[p.route] = entry;
  }
  const ms = Date.now() - started;
  manifest = {
    hash: contentHash(store, bundle),
    generatedAt: new Date().toISOString(),
    ms,
    guides: pages.filter((p) => p.guide && p.route.startsWith('/community/')).length,
    routes,
  };
  writeAtomic(manifestPath(), JSON.stringify(manifest, null, 2) + '\n');   // manifest last, always
  const out = { rebuilt: true, pages: pages.length, guides: manifest.guides, ms, generatedAt: manifest.generatedAt, reason: reason || 'rebuild' };
  // What actually reads differently, for IndexNow. No earlier manifest
  // means a fresh disk, not a changed site.
  out.changed = before ? Object.entries(routes).filter(([r, e]) => !e.noindex && (before[r] || {}).sum !== e.sum && (before[r] || {}).sum !== undefined || !e.noindex && !before[r]).map(([r]) => r) : [];
  if (warning) out.warning = warning;
  return out;
}
function ensure(store) {
  needCfg();
  const started = Date.now();
  const m = loadManifest();
  if (!m) return rebuild(store, 'manifest missing');
  const { tags: bundle } = bundleTags();
  if (m.hash !== contentHash(store, bundle)) return rebuild(store, 'content changed');
  for (const entry of Object.values(m.routes)) {
    if (!entry || !entry.file || !fs.existsSync(path.join(cfg.dir, entry.file))) {
      return rebuild(store, 'manifest file missing');
    }
  }
  return { rebuilt: false, pages: Object.keys(m.routes).length, guides: m.guides || 0, ms: Date.now() - started, generatedAt: m.generatedAt };
}
function status() {
  needCfg();
  const m = loadManifest();
  if (!m) return { pages: 0, guides: 0, generatedAt: null, ms: null, dir: cfg.dir, hash: null };
  return { pages: Object.keys(m.routes).length, guides: m.guides || 0, generatedAt: m.generatedAt, ms: m.ms, dir: cfg.dir, hash: m.hash };
}
function routeFile(urlPath) {
  needCfg();
  const m = loadManifest();
  if (!m) return null;
  const entry = m.routes[normalizeRoute(urlPath)];
  if (!entry || !entry.file) return null;
  const file = path.resolve(cfg.dir, entry.file);
  if (!file.startsWith(path.resolve(cfg.dir) + path.sep)) return null;   // manifest is data, not instructions
  return fs.existsSync(file) ? file : null;
}
function routes() {
  needCfg();
  const m = loadManifest();
  if (!m) return [];
  return Object.entries(m.routes)
    .filter(([, e]) => e && !e.noindex)
    .map(([route, e]) => (e.lastmod ? { route, lastmod: e.lastmod } : { route }));
}
// A missing page is still our page: same header, footer and phone number,
// a 404 status, and somewhere useful to go. No app script, because the
// app would replace it and there's nothing for it to add.
function notFoundHtml(store) {
  needCfg();
  const v = siteView(store);
  const css = bundleTags().tags.split('\n').filter((t) => /rel="stylesheet"/.test(t)).join('\n    ');
  return document_(v, css, { notFound: true, route: '/404', title: `Page not found | ${shortOf(v)}`, description: 'That page does not exist on this site.', graphs: [],
    body: `        <section class="dsPage"><h1>Page not found</h1><p class="dsIntro">${esc(t('notFound'))}</p><p class="browseLinks"><a href="/">Home</a><a href="/search">Search 55+ homes</a><a href="/directory">55+ communities</a><a href="/markets">Market reports</a><a href="/page/contact">Contact us</a></p>${ctaBand(v)}</section>` });
}
// llms.txt: a plain index for assistants that look for one. Nobody has
// shown it moves rankings; it costs one route and says where things are.
function llmsTxt(store) {
  needCfg();
  const v = siteView(store);
  const live = new Set(routes().map((r) => r.route));
  const line = (name, route, note) => (live.has(route) ? `- [${name}](${absUrl(route)})${note ? `: ${note}` : ''}` : '');
  const oneLine = (t) => stripHtml(String(t || '')).replace(/\s+/g, ' ').trim();
  return [
    `# ${nameOf(v)}`, '',
    `> ${cfg.demo ? 'Demonstration site for a made-up brokerage. ' : ''}Homes for sale in 55+ communities in ${v.area}, Florida, with a guide to each community and how age rules work.${v.brand.phone ? ` Call or text ${v.brand.phone}.` : ''}`, '',
    'Listing prices and availability change constantly and are shown live on the site; please link to the page rather than quoting a listing price.', '',
    '## Start here', line('55+ communities', '/directory'), ...v.counties.map((k) => line(k.name, `/county/${k.slug}`, k.intro)), line('How 55+ rules work', '/page/ageRules'), line('Market reports', '/markets'), line('Buying a home', '/page/buying'), line('Selling a home', '/page/selling'), line('Financing', '/page/finance'), line('Our company', '/page/ourCompany'), line('Contact', '/page/contact'), line('Articles', '/blog'), '',
    '## City guides', ...v.cities.map((c) => line(c.name, `/community/${c.slug}`, oneLine(c.intro))), '',
    ...(v.features.blog ? ['## Articles', ...v.blogPosts.map((p) => line(p.title, `/blog/${p.slug}`))] : []), '',
  ].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
}
// Agent pages deliberately have no static file. The
// feature ships off and the roster has no photos or bios yet, so a
// generated profile would be a name and a phone number pretending to be
// a page. /agents and /agents/<slug> stay app routes that the server
// serves with noindex,follow and the sitemap never lists. When the owner
// supplies real photos and bios and turns the switch on, this generator
// is where they belong — a profile with substance deserves a real file,
// and a name alone doesn't.
//
// Sitemap XML lives here so escaping and lastmod handling stay in one
// place. Extra routes merge in through the argument, as strings or
// {route, lastmod}. robots.txt stays with the server: which crawlers get
// named and which paths get disallowed is a site policy decision, not a
// template one.
function sitemapXml(extraRoutes) {
  needCfg();
  const byRoute = new Map(routes().map((r) => [r.route, r]));
  for (const e of Array.isArray(extraRoutes) ? extraRoutes : []) {
    const r = typeof e === 'string' ? { route: e } : e;
    if (r && r.route && !r.noindex && !byRoute.has(r.route)) byRoute.set(r.route, r);
  }
  const urls = [...byRoute.values()].map((r) =>
    `  <url><loc>${esc(absUrl(r.route))}</loc>${r.lastmod ? `<lastmod>${esc(r.lastmod)}</lastmod>` : ''}</url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

module.exports = { configure, ensure, rebuild, status, routeFile, routes, sitemapXml, notFoundHtml, llmsTxt, GUIDE_DISCLAIMER, GENERATOR_VERSION, _metaDesc: metaDesc, _fitTitle: fitTitle, _truncDesc: truncDesc };
