'use strict';
/*
 * One CMS source for people and Google.
 *
 * Five pages used to exist twice: the store seed the static generator
 * published, and hard-coded React copy visitors actually saw. Admin edits
 * changed what Google read and nothing a human saw, which is how the site
 * ended up indexing "over 30 years" while every screen said 20+. The
 * store now owns all the editorial copy, layout classes included, and
 * both renderers show the same bodyHtml. Code owns only the working
 * pieces — forms and the dynamic communities list — and those arrive
 * through slots the copy positions:
 *
 *   <div data-cms-slot="contact-form"></div>
 *   <div data-cms-slot="seller-valuation"></div>
 *   <div data-cms-slot="communities-we-serve"></div>
 *
 * React swaps in the live widget, the static generator swaps in a real
 * HTML form or the same region links, and a page whose copy lost its
 * slot in an edit still gets the widget appended rather than losing the
 * form altogether.
 *
 * Identity doesn't belong in copy either. Placeholders resolve from
 * Configuration at render time, so the phone, brokerage, licence line,
 * years of experience, and the site's own domain each have one home:
 *
 *   {{shortName}} {{brokerageName}} {{brokerName}} {{phone}} {{phoneTel}}
 *   {{licenceLine}} {{yearsExperience}} {{siteUrl}} {{siteHost}}
 *
 * That last pair is why the privacy policy can't name the wrong domain
 * again: it doesn't name a domain at all, SITE_URL does. Admin reads and
 * writes the raw placeholders; only the public API and the static files
 * see them filled in. Unknown placeholders stay visible on purpose — a
 * typo'd {{phnoe}} should look broken in review, not silently vanish.
 */

const SLOT_RE = /<div\b[^>]*\bdata-cms-slot=(["'])([a-z0-9-]+)\1[^>]*>\s*<\/div>/gi;

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function cmsVars(config, siteUrl) {
  const c = config || {};
  const b = c.branding || c || {};
  const url = String(siteUrl || '').replace(/\/+$/, '');
  let host = url.replace(/^https?:\/\//i, '');
  try { if (url) host = new URL(url).host; } catch { /* keep the stripped form */ }
  const phone = String(b.phone || '').trim();
  const digits = phone.replace(/\D/g, '').replace(/^1/, '');
  const years = Number(b.yearsExperience);
  return {
    shortName: String(b.shortName || '').trim(),
    brokerageName: String(b.brokerageName || '').trim(),
    brokerName: String(b.brokerName || '').trim(),
    phone,
    phoneTel: digits ? 'tel:+1' + digits : '',
    licenceLine: String(b.licenceLine || '').trim(),
    // No fallback number here. Configuration seeds it, the owner settles what
    // it counts, and a blank is more honest than a template guessing.
    yearsExperience: Number.isFinite(years) && years > 0 ? String(Math.round(years)) : '',
    siteUrl: url,
    siteHost: host,
  };
}

// Values land inside HTML the CMS already sanitized, so they get escaped
// here. A brokerage name with an ampersand is ordinary; a brokerage name
// that closes a tag shouldn't be possible.
function fillPlaceholders(text, vars) {
  const v = vars || {};
  return String(text == null ? '' : text).replace(/\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g,
    (m, key) => (Object.prototype.hasOwnProperty.call(v, key) ? esc(v[key]) : m));
}

// Plain-text fields (hero lines, titles) get the same placeholders without
// HTML escaping, because the renderer escapes them on the way out and
// double-escaping shows visitors "&amp;".
function fillPlaceholdersText(text, vars) {
  const v = vars || {};
  return String(text == null ? '' : text).replace(/\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g,
    (m, key) => (Object.prototype.hasOwnProperty.call(v, key) ? String(v[key]) : m));
}

function slotNames(html) {
  const out = [];
  String(html || '').replace(SLOT_RE, (m, q, name) => { out.push(name); return m; });
  return out;
}

// Replace each slot with the renderer's HTML for it. Slots this renderer
// doesn't know become nothing rather than an empty labelled div, and
// `append` covers widgets the copy no longer positions.
function fillSlots(html, slots, append) {
  const known = slots || {};
  const seen = new Set();
  let out = String(html || '').replace(SLOT_RE, (m, q, name) => {
    seen.add(name);
    return typeof known[name] === 'string' ? known[name] : '';
  });
  for (const name of append || []) {
    if (!seen.has(name) && typeof known[name] === 'string' && known[name]) out += known[name];
  }
  return out;
}

// Stored copy still carries #/community/... links. A fragment link means
// nothing to a search engine, so everything the public sees gets the real
// path. The store keeps what was typed.
function realLinks(html) {
  return String(html == null ? '' : html).replace(/(\bhref=["'])\/?#\//gi, '$1/');
}

// The public copy of store.pages: placeholders filled, everything else
// untouched. Slots stay in, because React positions its widgets with them.
function publicPages(pages, vars) {
  const out = {};
  for (const [key, page] of Object.entries(pages || {})) {
    if (!page || typeof page !== 'object') { out[key] = page; continue; }
    const next = { ...page };
    if (typeof next.bodyHtml === 'string') next.bodyHtml = realLinks(fillPlaceholders(next.bodyHtml, vars));
    if (typeof next.welcomeHtml === 'string') next.welcomeHtml = realLinks(fillPlaceholders(next.welcomeHtml, vars));
    for (const f of ['title', 'heroHeadline', 'heroSub', 'description']) {
      if (typeof next[f] === 'string') next[f] = fillPlaceholdersText(next[f], vars);
    }
    out[key] = next;
  }
  return out;
}

module.exports = { SLOT_RE, cmsVars, fillPlaceholders, fillPlaceholdersText, slotNames, fillSlots, realLinks, publicPages };
