'use strict';
/* Rules-based chat assistant: parses free text into search criteria / intents
   and builds constructed deep links into the site's own search. No AI model —
   deterministic keyword + pattern matching, same approach as the hosted site. */

// Only cities with a 55+ guide, from the content itself, so a new county
// section teaches the chat helper its cities too.
const CITIES = require('../content/communities-seed.json').map((c) => c.name);
const CITY_ALIASES = Object.fromEntries(Object.entries({ wpb: 'West Palm Beach', 'royal palm': 'Royal Palm Beach', pbg: 'Palm Beach Gardens', gardens: 'Palm Beach Gardens', delray: 'Delray Beach', boca: 'Boca Raton', boynton: 'Boynton Beach', deerfield: 'Deerfield Beach', pompano: 'Pompano Beach', 'fort lauderdale': 'Fort Lauderdale', 'pembroke pines': 'Pembroke Pines', psl: 'Port St. Lucie', 'port saint lucie': 'Port St. Lucie' }).filter(([, name]) => CITIES.includes(name)));

const FEATURE_PATTERNS = [
  ['pool', /\bpool\b/],
  ['waterfront', /\b(waterfront|ocean ?front|intracoastal|on the water|lake ?front|canal ?front)\b/],
  ['garage', /\bgarage\b/],
  ['nohoa', /\bno\s+(hoa|association)\b/],
  ['newconstruction', /\b(new construction|newly built|new build|brand new home)\b/],
  ['gated', /\bgated\b/],
  ['golf', /\bgolf\b/]
];
const FEATURE_LABELS = { pool: 'pool', waterfront: 'waterfront', garage: 'garage', nohoa: 'no HOA', newconstruction: 'new construction', gated: 'gated community', golf: 'golf' };

function parsePrice(numStr, suffix) {
  let n = Number(String(numStr).replace(/[$,]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return null;
  const s = String(suffix || '').toLowerCase();
  if (s === 'k') n *= 1000;
  else if (s === 'm' || s === 'mm') n *= 1000000;
  else if (n < 1000) n *= 1000; // "under 600" means $600k in this market
  return Math.round(n);
}

function parseCriteria(text) {
  const t = ' ' + String(text || '').toLowerCase().replace(/\s+/g, ' ') + ' ';
  const c = {};
  const zipM = t.match(/\b(\d{5})\b/);
  if (zipM) c.zip = zipM[1];
  // city: longest alias/name match wins
  let cityFound = '';
  for (const [alias, canon] of Object.entries(CITY_ALIASES)) if (t.includes(' ' + alias) || t.includes(alias + ' ') || t.includes(' ' + alias + ' ')) { if (canon.length > cityFound.length) cityFound = canon; }
  for (const name of CITIES) if (t.toLowerCase().includes(name.toLowerCase()) && name.length > cityFound.length) cityFound = name;
  if (cityFound) c.city = cityFound;
  const bedsM = t.match(/(\d+)\s*\+?\s*(bed|bd|br|bedroom)/) || t.match(/\b(bed|bedroom)s?\s*(of|:)??\s*(\d+)/);
  if (bedsM) c.beds = Number(bedsM[1] || bedsM[3]);
  const bathsM = t.match(/(\d+(?:\.\d+)?)\s*\+?\s*(bath|ba|bathroom)/);
  if (bathsM) c.baths = Number(bathsM[1]);
  // price: range first, then under/max, then over/min
  const rangeM = t.match(/(\$?)\s*(\d[\d,.]*)\s*(k|m|mm)?\s*(?:-|to|and|–|—)\s*\$?\s*(\d[\d,.]*)\s*(k|m|mm)?/);
  if (rangeM && (rangeM[1] === '$' || rangeM[3] || rangeM[5])) { const a = parsePrice(rangeM[2], rangeM[3] || rangeM[5]); const b = parsePrice(rangeM[4], rangeM[5] || rangeM[3]); if (a) c.minPrice = a; if (b) c.maxPrice = b; }
  if (!c.maxPrice) { const m = t.match(/(under|below|max|max\.? price|up to|less than|no more than)\s*\$?\s*(\d[\d,.]*)\s*(k|m|mm)?/); if (m) c.maxPrice = parsePrice(m[2], m[3]); }
  if (!c.minPrice) { const m = t.match(/(over|above|min|min\.? price|at least|starting at|from)\s*\$?\s*(\d[\d,.]*)\s*(k|m|mm)?/); if (m) c.minPrice = parsePrice(m[2], m[3]); }
  const feats = [];
  for (const [key, re] of FEATURE_PATTERNS) if (re.test(t)) feats.push(key);
  if (feats.length) c.features = feats;
  // Property type — rules only, same values the feed/search page use.
  // (No AI decipher is used by the Marina pill-tree workflow.)
  if (/\bcondo(minium)?\b/.test(t)) c.type = 'Condo';
  else if (/\b(single[- ]family|single family home)\b/.test(t)) c.type = 'SingleFamily';
  else if (/\btownh(ouse|ome)\b/.test(t)) c.type = 'Townhouse';
  // "New" pill meaning: listed within 7 days (DaysOnMarket <= 7),
  // reconciled to the live-verified window Oct 27, 2026 (was 14).
  if (/\b(new listings?|just listed|newly listed)\b/.test(t)) c.maxDom = 7;
  return c;
}

function hasCriteria(c) { return !!(c.city || c.zip || c.beds || c.baths || c.minPrice || c.maxPrice || c.type || c.maxDom || (c.features && c.features.length)); }

function criteriaLabel(c) {
  const parts = [];
  if (c.type === 'Condo') parts.push('condos');
  else if (c.type === 'SingleFamily') parts.push('single-family homes');
  else if (c.type === 'Townhouse') parts.push('townhomes');
  if (c.beds) parts.push(c.beds + '+ bed');
  if (c.baths) parts.push(c.baths + '+ bath');
  parts.push('homes');
  if (c.city) parts.push('in ' + c.city);
  if (c.zip) parts.push('in ZIP ' + c.zip);
  if (c.features && c.features.length) parts.push('with ' + c.features.map((f) => FEATURE_LABELS[f] || f).join(', '));
  if (c.minPrice) parts.push('from $' + Number(c.minPrice).toLocaleString('en-US'));
  if (c.maxPrice) parts.push('up to $' + Number(c.maxPrice).toLocaleString('en-US'));
  if (c.maxDom) parts.push('listed within ' + c.maxDom + ' days');
  return parts.join(' ');
}

function searchUrl(c) {
  const p = new URLSearchParams();
  if (c.city) p.set('city', c.city);
  if (c.zip) p.set('zip', c.zip);
  if (c.minPrice) p.set('minPrice', String(c.minPrice));
  if (c.maxPrice) p.set('maxPrice', String(c.maxPrice));
  if (c.beds) p.set('beds', String(c.beds));
  if (c.baths) p.set('baths', String(c.baths));
  if (c.type) p.set('type', String(c.type));
  if (c.maxDom) p.set('maxDom', String(c.maxDom));
  if (c.features && c.features.length) p.set('features', c.features.join(','));
  return '/?' + p.toString();
}

/* Precision Search page URL carrying the exact same criteria — the final
   step of the Marina pill tree navigates here, so the homes show on the page
   itself (not results kept only inside chat). Sort is the site default. */
function precisionSearchUrl(c) {
  const p = new URLSearchParams();
  if (c.city) p.set('city', c.city);
  if (c.zip) p.set('zip', c.zip);
  if (c.subdivision) p.set('subdivision', c.subdivision);
  if (c.type) p.set('type', String(c.type));
  if (c.minPrice) p.set('minPrice', String(c.minPrice));
  if (c.maxPrice) p.set('maxPrice', String(c.maxPrice));
  if (c.beds) p.set('beds', String(c.beds));
  if (c.baths) p.set('baths', String(c.baths));
  if (c.maxDom) p.set('maxDom', String(c.maxDom));
  if (c.features && c.features.length) p.set('features', c.features.join(','));
  if (c.keywords) p.set('keywords', String(c.keywords));
  if (c.minSqft) p.set('minSqft', String(c.minSqft));
  if (c.minYearBuilt) p.set('minYearBuilt', String(c.minYearBuilt));
  p.set('sort', 'price-asc');
  return '/search?' + p.toString();
}

// Curated pill set for Marina chat — the SAME 8 pills as the Precision Search
// page (no pill wall): type pills map to feed PropertyType values, feature
// pills to the feed's FEATURE_FILTERS, New to DaysOnMarket <= 7.
const JOY_PILLS = [
  { label: 'Condo', kind: 'type', value: 'Condo' },
  { label: 'Single Family', kind: 'type', value: 'SingleFamily' },
  { label: 'Townhome', kind: 'type', value: 'Townhouse' },
  { label: 'Golf', kind: 'feature', value: 'golf' },
  { label: 'Waterfront', kind: 'feature', value: 'waterfront' },
  { label: 'Pool', kind: 'feature', value: 'pool' },
  { label: 'Gated', kind: 'feature', value: 'gated' },
  { label: 'New', kind: 'new', value: '7', title: 'Listed within 7 days' }
];
// Pill-tree branches, in order: one branch at a time, each tap narrowing
// the next choices. Features is multi-select; the final tap is See homes.
const JOY_TREE_BRANCHES = ['type', 'city', 'price', 'beds', 'features'];

/* Parse one visitor message into an intent. Pure + synchronous; the MLS#
   lookup and community content are resolved by the caller. */
function parseIntent(text) {
  const raw = String(text || '');
  const t = ' ' + raw.toLowerCase().replace(/\s+/g, ' ') + ' ';
  const criteria = parseCriteria(raw);
  const mlsM = raw.match(/\b([A-Z]{1,3}\d{5,})\b/i) || raw.match(/mls#?\s*([A-Z0-9-]{5,})/i);
  const mlsCode = mlsM ? (mlsM[1] || '').toUpperCase() : '';
  if (mlsCode && /^[A-Z]{1,3}\d{5,}$/.test(mlsCode)) {
    return { intent: 'mls', mls: mlsCode, criteria };
  }
  if (/\b(what('?s| is) my home worth|home worth|home value|sell (my|our)|selling my|valuation|what can i sell|price my home|cma)\b/.test(t)) {
    return { intent: 'valuation', criteria };
  }
  if (/\b(alert|alerts|notify|notification|email me|let me know|new listings|just listed|watch for)\b/.test(t)) {
    return { intent: 'alerts', criteria };
  }
  if (/\b(showing|schedule a (tour|visit|showing)|book a (tour|showing)|tour (this|the|that)|see (this|that|the) (home|house|property)|visit (this|the))\b/.test(t)) {
    return { intent: 'showing', criteria };
  }
  if (/\b(contact|phone number|your number|call you|email you|office|where are you|hours|speak|talk to|real person|human|agent)\b/.test(t) && !hasCriteria(criteria)) {
    return { intent: 'contact', criteria };
  }
  const commM = raw.match(/(?:tell me about|about|living in|moving to|what('?s| is) .* like in|info(?:rmation)? (?:on|about))\s+([A-Za-z ]{3,30})/i);
  if (commM || (/\b(community|communities|neighborhood|area)\b/.test(t) && criteria.city)) {
    return { intent: 'community', city: criteria.city || (commM ? commM[2].trim() : ''), criteria };
  }
  if (hasCriteria(criteria) || /\b(show|find|search|looking for|homes|houses|properties|condos|listings|for sale|for rent)\b/.test(t)) {
    return { intent: 'search', criteria };
  }
  return { intent: 'none', criteria };
}

module.exports = { parseIntent, parseCriteria, hasCriteria, criteriaLabel, searchUrl, precisionSearchUrl, JOY_PILLS, JOY_TREE_BRANCHES, FEATURE_LABELS, CITIES };
