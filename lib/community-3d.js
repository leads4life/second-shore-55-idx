'use strict';
/*
 * Community 3D centres (Dec 19, 2026 — opt-in "See [community] in 3D"
 * pilot, Wellington first).
 *
 * The data file is content/community-3d-centers.json, keyed by city slug
 * and then subdivision slug:
 *   { "wellington": { "binks-forest": { "lat": 26.67, "lng": -80.29,
 *       "rangeMeters": 1400, "source": "…", … } } }
 * A wrapper key ("centers" or "communities") and sibling metadata keys
 * are tolerated so the data pass and this code don't have to land in a
 * particular order. Presence in this file is the entire gate: a guide
 * with a centre can offer the button, a guide without one never does,
 * so going county-wide later is a data change, not a code change.
 *
 * Nothing here guesses. A missing file, bad JSON, or an entry whose
 * coordinates don't validate all mean "no centre", never a fallback
 * point — flying a visitor to an invented spot under a brokerage's
 * name is worse than showing no button. The file is re-read only when
 * its mtime changes, so dropping in new centres doesn't need a restart.
 *
 * COMMUNITY_3D_CENTERS_FILE exists for tests and fixtures; production
 * uses the content/ default.
 */
const fs = require('node:fs');
const path = require('node:path');

const CENTERS_FILE = process.env.COMMUNITY_3D_CENTERS_FILE
  || path.join(__dirname, '..', 'content', 'community-3d-centers.json');

// Camera range bounds. Below ~250 m a community is a rooftop; above
// ~9 km it isn't a community view any more. Entries outside the band
// keep their centre but get the default framing rather than being
// dropped — a framing typo shouldn't remove a verified centre.
const DEFAULT_RANGE_METERS = 1200;
const MIN_RANGE_METERS = 250;
const MAX_RANGE_METERS = 9000;

let cache = { mtimeMs: null, data: {} };

function unwrap(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  for (const key of ['centers', 'communities']) {
    if (parsed[key] && typeof parsed[key] === 'object' && !Array.isArray(parsed[key])) return parsed[key];
  }
  return parsed;
}

function loadCenters() {
  let stat;
  try { stat = fs.statSync(CENTERS_FILE); }
  catch { cache = { mtimeMs: null, data: {} }; return cache.data; }
  if (cache.mtimeMs === stat.mtimeMs) return cache.data;
  let data = {};
  try { data = unwrap(JSON.parse(fs.readFileSync(CENTERS_FILE, 'utf8'))); }
  catch (e) {
    // Fail soft on the public site, loud in the log: bad centre data
    // hides every 3D button, which is safe, but it shouldn't be silent.
    console.error('community-3d: could not read ' + CENTERS_FILE + ' — ' + e.message);
    data = {};
  }
  cache = { mtimeMs: stat.mtimeMs, data };
  return data;
}

// One validated centre, or null. Only the fields the browser needs
// leave the server; sourcing notes and anything else in the entry stay
// in the data file. `source` rides along because the overlay credits
// where the centre came from in plain text.
function centerFor(citySlug, subdivisionSlug) {
  if (!citySlug || !subdivisionSlug) return null;
  const city = loadCenters()[citySlug];
  if (!city || typeof city !== 'object') return null;
  const raw = city[subdivisionSlug];
  if (!raw || typeof raw !== 'object') return null;
  // The data pass marks anything it couldn't corroborate
  // verified:false. That flag has to mean something here, or it's
  // decoration: an unverified centre shows no button.
  if (raw.verified === false) return null;
  const lat = Number(raw.lat);
  const lng = Number(raw.lng);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || lat === 0) return null;
  if (!Number.isFinite(lng) || lng < -180 || lng > 180 || lng === 0) return null;
  const range = Number(raw.rangeMeters);
  return {
    lat,
    lng,
    rangeMeters: Number.isFinite(range) && range >= MIN_RANGE_METERS && range <= MAX_RANGE_METERS
      ? Math.round(range) : DEFAULT_RANGE_METERS,
    source: sourceLabel(raw.source),
  };
}

// The data file uses short source codes; visitors get words. Unknown
// codes pass through as written, so a new sourcing method doesn't
// need a code change to be credited honestly.
const SOURCE_LABELS = {
  'county-plat': 'the county\'s recorded subdivision plats',
  openstreetmap: 'OpenStreetMap, checked against the county tax roll',
};
function sourceLabel(raw) {
  if (typeof raw !== 'string') return '';
  const code = raw.trim().slice(0, 200);
  return SOURCE_LABELS[code] || code;
}

// How many usable centres exist, for the admin configuration card. It
// counts through the same validation as the public path, so the number
// the owner sees is the number of buttons the site can actually show.
function centerCount(communities) {
  // Only published guides count, because only they can show a button.
  // Stray or future centre data shouldn't inflate the number the owner uses
  // to judge coverage.
  const guides = Array.isArray(communities) ? communities : null;
  if (!guides) return { cities: 0, centers: 0, file: path.basename(CENTERS_FILE) };
  let cities = 0;
  let centers = 0;
  for (const city of guides) {
    if (!city || city.published === false) continue;
    let inCity = 0;
    for (const sub of city.subdivisions || []) {
      if (sub && sub.published !== false && centerFor(city.slug, sub.slug)) inCity++;
    }
    if (inCity) { cities++; centers += inCity; }
  }
  return { cities, centers, file: path.basename(CENTERS_FILE) };
}
module.exports = { centerFor, centerCount, CENTERS_FILE, DEFAULT_RANGE_METERS };
