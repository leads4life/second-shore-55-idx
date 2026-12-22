'use strict';
/* 55+ ONLY. Every listing this site shows, counts, emails or averages has
   to be in a 55+ community. This file is the one place that rule lives.

   How a listing qualifies
   -----------------------
   1. The BeachesMLS "HOPA" field (Housing for Older Persons Act), when the
      feed carries it: Yes-Verified, Yes-Unverified, or No.
        Yes-Verified   -> shown.
        Yes-Unverified -> shown only if the community is also on our own
                          checked list (content/age55-communities.json).
        No             -> never shown, even if the name is on our list.
   2. A standard SeniorCommunityYN true/false field, if that is what the
      feed offers instead. True is shown, false is not.
   3. No usable field: shown only when the subdivision AND the city match
      the checked list.
   Anything unclear is left out. A missed listing costs a phone call; a
   wrong one tells a buyer something untrue about the age rules.

   How it is enforced
   ------------------
   guardedGet() adds the 55+ clause to every Property query on its way to
   the feed, so counts, paging and medians are right. Then normalize()
   stamps each row with age55 and is55() is checked again on the way out,
   so a feed that ignores a clause still can't leak a listing through.

   Settings (all optional, the defaults look the field up by themselves):
     AGE55_FIELD             exact feed field name, skips the lookup
     AGE55_VERIFIED_VALUE    default Yes-Verified
     AGE55_UNVERIFIED_VALUE  default Yes-Unverified                       */

const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const { COUNTY_CLAUSE, citySpellings, cityKey } = require('./counties');

const METADATA_URL = 'https://replication.sparkapi.com/Version/3/Reso/OData/$metadata';
const LIST_FILE = path.join(__dirname, '..', 'content', 'age55-communities.json');
const COUNTY_ACTIVE = `StandardStatus eq 'Active' and ${COUNTY_CLAUSE}`;
const GOOD_FOR_MS = 24 * 3600 * 1000; // field lookup reused for a day
const RETRY_AFTER_MS = 10 * 60 * 1000; // after a failed lookup, use the list and try again
const MAX_LIST_CLAUSE = 3000; // characters of names per request, so the URL stays under server limits
const MAX_MERGE_ROWS = 1000; // the most rows one merged request asks for

const esc = (s) => String(s).replace(/'/g, "''");

// ---------- the checked list ----------
// Feed subdivision names vary: "VALENCIA PALMS 3", "KINGS POINT BRITTANY
// CONDO", "HIGH POINT OF DELRAY SEC 2". Compare on a plain form with the
// trailing condo/section/phase words removed.
function plain(s) {
  return String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').replace(/\bcondominiums?\b/g, 'condo').trim();
}
function core(s) {
  let out = plain(s);
  for (let i = 0; i < 6; i++) {
    const next = out
      .replace(/\s+(condo|hoa|poa|pud|homes|villas?)$/, '')
      .replace(/\s+(sec|section|ph|phase|plat|pl|unit|par|parcel|pod|tr|tract|no|bldg)(\s+[a-z0-9]{1,3})?$/, '')
      .replace(/\s+([0-9]{1,2}[a-z]?|[ivx]{1,4})$/, '')
      .trim();
    if (next === out || !next) break;
    out = next;
  }
  return out;
}

// For communities where only some sections are 55+, the section number has
// to survive: only the spelling of "section" and a trailing phase go.
function sectionForm(s) {
  return plain(s).replace(/\bsec\b/g, 'section').replace(/\bpl\b/g, 'plat')
    .replace(/\s+condo$/, '').replace(/\s+(ph|phase)\s+[a-z0-9]{1,3}$/, '').replace(/\s+condo$/, '').trim();
}

let communities = null;
function loadCommunities() {
  if (communities) return communities;
  const raw = JSON.parse(fs.readFileSync(LIST_FILE, 'utf8'));
  communities = raw.communities.map((c) => ({
    slug: c.slug,
    city: c.city,
    title: plain(String(c.name || '').replace(/\s*\([^)]*\)\s*$/, '')),
    guideCity: cityKey(plain(String(c.city || '').replace(/-/g, ' '))),
    names: c.names,
    cityNames: [...new Set(c.feedCities.flatMap(citySpellings))],
    feedCities: [...new Set(c.feedCities.map(cityKey))],
    exact: new Set(c.names.flatMap((n) => (c.sectionsOnly ? [plain(n), sectionForm(n)] : [plain(n), core(n)]))),
    condo: c.condo === true,
    contains: (c.contains || []).map(plain),
    exclude: (c.exclude || []).map(plain),
    sectionsOnly: c.sectionsOnly === true,
  }));
  return communities;
}
const hasWords = (hay, needle) => (' ' + hay + ' ').includes(' ' + needle + ' ');

/* Which checked community a feed row belongs to, or null. City is
   required: several names (High Point, Pine Ridge, Century Village) exist
   in more than one city and only some of them are 55+. */
function communityFor(subdivision, city) {
  const sub = plain(subdivision), c = cityKey(city);
  if (!sub || !c) return null;
  const short = core(subdivision);
  for (const com of loadCommunities()) {
    if (!com.feedCities.includes(c)) continue;
    if (com.exclude.some((x) => hasWords(sub, x))) continue;
    if (com.exact.has(sub)) return com;
    if (com.exact.has(com.sectionsOnly ? sectionForm(subdivision) : short)) return com;
    if (com.contains.some((x) => hasWords(sub, x))) return com;
    // The feed cuts long names off ("MANSFIELD AT CENTURY VILL").
    if (com.contains.some((x) => x.length > 12 && [...Array(6).keys()].some((n) => n > 0 && sub.endsWith(' ' + x.slice(0, -n)) && x.slice(0, -n).length >= 10))) return com;
  }
  return null;
}
/* The checked communities a visitor picked by guide name, or null when any
   pick is something else (a section name, a feed name). A city narrows
   names that exist twice, such as Century Village. */
function pickedCommunities(names, city) {
  const c = cityKey(city);
  const out = [];
  for (const name of names || []) {
    const want = plain(String(name || '').replace(/\s*\([^)]*\)\s*$/, ''));
    const hits = loadCommunities().filter((com) => com.title === want && (!c || com.guideCity === c || com.feedCities.includes(c)));
    // Prefer the guide's own city when a name exists in two of them.
    const own = hits.filter((com) => c && com.guideCity === c);
    if (!hits.length) return null;
    out.push(...(own.length ? own : hits));
  }
  return out.length ? [...new Set(out)] : null;
}
/* One feed clause for those communities. The MLS files a home under its
   mailing city, which is not always the guide's city, and adds section
   words to the name, so this asks for every spelling on the list. */
function pickedClause(picked, { withCity = true, withContains = true } = {}) {
  const parts = picked.map((com) => {
    const names = [...new Set(com.names.flatMap((n) => (com.condo ? [n, n + ' Condo'] : [n])))].map((n) => `SubdivisionName eq '${esc(n)}'`);
    if (withContains && !com.sectionsOnly && !com.exclude.length) {
      for (const n of com.names) for (const v of new Set([n, n.toUpperCase()])) names.push(`contains(SubdivisionName,'${esc(v)}')`);
    }
    const where = com.cityNames.map((x) => `City eq '${esc(x)}'`).join(' or ');
    return withCity ? `((${where}) and (${names.join(' or ')}))` : `(${names.join(' or ')})`;
  });
  return parts.length === 1 ? parts[0] : `(${parts.join(' or ')})`;
}
const onCheckedList = (subdivision, city) => !!communityFor(subdivision, city);

// ---------- reading the field ----------
/* 'verified' | 'unverified' | 'no' | '' (absent or unreadable) */
function readStatus(value) {
  if (value === true) return 'verified';
  if (value === false) return 'no';
  const v = (Array.isArray(value) ? value.join(' ') : String(value == null ? '' : value)).toLowerCase().replace(/[^a-z]/g, '');
  if (!v) return '';
  if (/^(no|false|none|n$)/.test(v)) return 'no';
  if (/^(yes|true|y$)/.test(v)) return /unverif|notverif/.test(v) ? 'unverified' : 'verified';
  return '';
}

/* The stamp a listing carries:
     'verified' the MLS field says yes and verified
     'reported' the MLS field says yes, not verified, and our list agrees
     'listed'   no field on the row, our checked list has the community
     ''         does not qualify */
function stamp(value, subdivision, city) {
  const status = readStatus(value);
  if (status === 'verified') return 'verified';
  if (status === 'no') return '';
  if (!onCheckedList(subdivision, city)) return '';
  return status === 'unverified' ? 'reported' : 'listed';
}
const STAMPS = new Set(['verified', 'reported', 'listed']);
/* Works on a normalized row (has age55) and on a raw feed row or an old
   snapshot row (doesn't): those are judged from what they carry. */
function is55(row) {
  if (!row) return false;
  if (typeof row.age55 === 'string') return STAMPS.has(row.age55);
  return !!stampRaw(row);
}
function stampRaw(row) {
  const field = mode.field;
  const value = field && row[field] !== undefined ? row[field] : row.SeniorCommunityYN;
  return stamp(value, row.SubdivisionName !== undefined ? row.SubdivisionName : row.subdivision, row.City !== undefined ? row.City : row.city);
}

// ---------- finding the field ----------
/* mode.kind: 'text' (HOPA values), 'bool' (SeniorCommunityYN) or 'list'
   (no field can be filtered on, so the checked list does the work).
   mode.field may be set in 'list' mode too: readable but not filterable. */
const LIST_MODE = { kind: 'list', field: '', verified: '', unverified: '', combine: false, note: 'field not looked up yet' };
let mode = LIST_MODE;
let modeUntil = 0;
let looking = null;

function fetchMetadata() {
  return new Promise((resolve, reject) => {
    const req = https.get(METADATA_URL, { headers: { Authorization: 'Bearer ' + (process.env.SPARK_ACCESS_TOKEN || ''), Accept: 'application/xml' } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; if (body.length > 30e6) req.destroy(new Error('metadata too large')); });
      res.on('end', () => (res.statusCode >= 400 ? reject(new Error('metadata HTTP ' + res.statusCode)) : resolve(body)));
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('metadata timeout')));
  });
}

/* Custom MLS fields come through under encoded names with the readable
   label in an annotation, so look at both. HOPA beats SeniorCommunityYN:
   it separates verified from unverified. */
function findField(xml) {
  const start = xml.search(/<EntityType\s[^>]*Name="Property"/);
  const block = start < 0 ? xml : xml.slice(start, xml.indexOf('</EntityType>', start) + 1 || undefined);
  const found = [];
  const re = /<Property\s+([^>]*?)(\/>|>([\s\S]*?)<\/Property>)/g;
  let m;
  while ((m = re.exec(block))) {
    const name = (m[1].match(/\bName="([^"]+)"/) || [])[1] || '';
    const type = (m[1].match(/\bType="([^"]+)"/) || [])[1] || '';
    const labels = [name, ...[...String(m[3] || '').matchAll(/String="([^"]*)"/g)].map((x) => x[1])].join(' | ');
    const bool = type === 'Edm.Boolean';
    let rank = 0;
    if (/\bhopa\b|hopa/i.test(labels)) rank = 5;
    else if (/housing.{0,4}for.{0,4}older/i.test(labels)) rank = 4;
    else if (name === 'SeniorCommunityYN') rank = 3;
    else if (/senior.{0,3}community|age.{0,3}restrict|55.{0,3}(plus|over|\+)/i.test(labels)) rank = 2;
    if (rank) found.push({ name, bool, rank });
  }
  found.sort((a, b) => b.rank - a.rank);
  return found;
}

async function lookUp(get) {
  let candidates;
  if (process.env.AGE55_FIELD) candidates = [{ name: process.env.AGE55_FIELD, bool: /YN$/.test(process.env.AGE55_FIELD) }];
  else candidates = findField(await fetchMetadata()).slice(0, 4);
  const count = async (filter, select) => {
    try {
      const d = await get('Property', { $filter: `${COUNTY_ACTIVE} and ${filter}`, $select: select, $top: '1', $count: 'true' });
      return typeof d['@odata.count'] === 'number' ? d['@odata.count'] : (d.value || []).length;
    } catch (e) {
      if (e.statusCode && e.statusCode < 500) return -1; // the feed said no to this filter
      throw e;
    }
  };
  let readable = '';
  for (const f of candidates) {
    const select = 'ListingId,' + f.name;
    if (f.bool) {
      if (await count(`${f.name} eq true`, select) > 0) return { kind: 'bool', field: f.name, verified: '', unverified: '', combine: false, note: '' };
    } else {
      const values = [...new Set([process.env.AGE55_VERIFIED_VALUE || 'Yes-Verified', 'Yes-Verified', 'YesVerified', 'Yes - Verified'])];
      for (const v of values) {
        // A zero is as useless as a refusal: a misspelled value answers 200
        // with nothing in it, and that would quietly empty the whole site.
        if (await count(`${f.name} eq '${esc(v)}'`, select) > 0) {
          const unverified = process.env.AGE55_UNVERIFIED_VALUE || v.replace('Verified', 'Unverified');
          const combined = `(${f.name} eq '${esc(v)}' or (${f.name} eq '${esc(unverified)}' and (SubdivisionName eq 'Kings Point' or SubdivisionName eq 'Valencia Falls')))`;
          return { kind: 'text', field: f.name, verified: v, unverified, combine: await count(combined, select) > 0, note: '' };
        }
      }
    }
    if (!readable && await count("ListPrice ge 1000", select) >= 0) readable = f.name;
  }
  return { kind: 'list', field: readable, verified: '', unverified: '', combine: false, note: candidates.length ? 'the feed would not filter on the 55+ field' : 'the feed lists no 55+ field' };
}

/* The mode to use now. A lookup problem never blocks a page: the checked
   list takes over and the lookup is tried again later. */
async function currentMode(get) {
  if (Date.now() < modeUntil) return mode;
  if (!looking) {
    looking = lookUp(get)
      .then((m) => { mode = m; modeUntil = Date.now() + (m.kind === 'list' && !process.env.AGE55_FIELD ? 3600 * 1000 : GOOD_FOR_MS); })
      .catch((e) => { mode = Object.assign({}, mode.kind === 'list' ? LIST_MODE : mode, { note: 'lookup failed: ' + e.message }); modeUntil = Date.now() + RETRY_AFTER_MS; })
      .then(() => { looking = null; });
  }
  await looking;
  return mode;
}

// ---------- the clause ----------
/* The checked names as "SubdivisionName eq" lists, split so no single
   request gets too long. A city search needs only that city's names. A
   wider search ties each name to its cities, because the same name can
   belong to an all-ages community somewhere else. */
function listClauses(city) {
  const wanted = [...new Set((Array.isArray(city) ? city : [city]).map(cityKey))].filter(Boolean);
  const c = wanted.length === 1 ? wanted[0] : '';
  const groups = new Map(); // city condition -> names
  for (const com of loadCommunities()) {
    if (wanted.length && !com.feedCities.some((x) => wanted.includes(x))) continue;
    const key = c ? '' : com.cityNames.map((x) => `City eq '${esc(x)}'`).join(' or ');
    if (!groups.has(key)) groups.set(key, new Set());
    for (const n of com.names) { groups.get(key).add(n); if (com.condo) groups.get(key).add(n + ' Condo'); }
  }
  const out = []; // each entry: list of "(cities and (names))" pieces
  let pieces = [], size = 0;
  const flush = () => { if (pieces.length) out.push(pieces); pieces = []; size = 0; };
  for (const [key, names] of groups) {
    let part = [];
    const close = () => { if (part.length) pieces.push(key ? `((${key}) and (${part.join(' or ')}))` : `(${part.join(' or ')})`); part = []; };
    if (size + key.length > MAX_LIST_CLAUSE) flush();
    size += key.length;
    for (const n of names) {
      const term = `SubdivisionName eq '${esc(n)}'`;
      if (size > key.length && size + term.length > MAX_LIST_CLAUSE) { close(); flush(); size = key.length; }
      part.push(term); size += term.length + 4;
    }
    close();
  }
  flush();
  if (!out.length) return ["SubdivisionName eq 'No 55+ community on file'"];
  return out.map((p) => (p.length === 1 ? p[0] : '(' + p.join(' or ') + ')'));
}
/* One or more clauses that never overlap, so results can be added up. */
function clausesFor(m, city) {
  if (m.kind === 'bool') return [`${m.field} eq true`];
  const lists = listClauses(city);
  if (m.kind === 'list') return lists;
  const verified = `${m.field} eq '${esc(m.verified)}'`;
  const unverified = `${m.field} eq '${esc(m.unverified)}'`;
  if (m.combine && lists.length === 1) return [`(${verified} or (${unverified} and ${lists[0]}))`];
  return [verified, ...lists.map((l) => `${unverified} and ${l}`)];
}

function orderTerms(orderby) {
  return String(orderby || '').split(',').map((t) => t.trim()).filter(Boolean)
    .map((t) => { const [field, dir] = t.split(/\s+/); return { field, desc: /^desc$/i.test(dir || '') }; });
}
function compareBy(terms) {
  return (a, b) => {
    for (const t of terms) {
      const x = a[t.field], y = b[t.field];
      if (x === y) continue;
      if (x == null) return 1;
      if (y == null) return -1;
      const d = typeof x === 'number' && typeof y === 'number' ? x - y : (String(x) < String(y) ? -1 : 1);
      if (d) return t.desc ? -d : d;
    }
    return 0;
  };
}

/* Every Property query goes through here. `get(resource, params)` is the
   plain request. Single-listing lookups get the field but no clause: the
   row check decides those, and it reads name variants an exact match
   can't. When the names need more than one request, the parts are asked
   for together, merged in the requested order and cut to the page. */
async function guardedGet(resource, params, get) {
  if (resource !== 'Property') return get(resource, params);
  const m = await currentMode(get);
  const out = Object.assign({}, params);
  const addSelect = (f) => { if (f && out.$select && !out.$select.split(',').includes(f)) out.$select += ',' + f; };
  addSelect(m.field);
  const filter = String(out.$filter || '');
  if (/\bListing(Key|Id) eq '/.test(filter)) {
    addSelect('SubdivisionName'); addSelect('City');
    return get(resource, out);
  }
  const cities = [...new Set([...filter.matchAll(/\bCity eq '((?:[^']|'')+)'/g)].map((x) => x[1].replace(/''/g, "'")))];
  const clauses = clausesFor(m, cities);
  const filterWith = (clause) => (filter ? `${filter} and ${clause}` : clause);
  if (clauses.length === 1) return get(resource, Object.assign(out, { $filter: filterWith(clauses[0]) }));

  const top = Number(out.$top) || 100, skip = Number(out.$skip) || 0;
  const terms = orderTerms(out.$orderby);
  terms.forEach((t) => addSelect(t.field));
  const need = Math.min(skip + top, MAX_MERGE_ROWS);
  const parts = await Promise.all(clauses.map((clause) => get(resource, Object.assign({}, out, { $filter: filterWith(clause), $top: String(need), $skip: '0' }))));
  const rows = parts.flatMap((p) => p.value || []);
  if (terms.length) rows.sort(compareBy(terms));
  const merged = { value: rows.slice(skip, skip + top) };
  if (parts.every((p) => typeof p['@odata.count'] === 'number')) merged['@odata.count'] = parts.reduce((n, p) => n + p['@odata.count'], 0);
  return merged;
}

// For tests and for scripts/check-55-feed.js.
function resetMode() { mode = LIST_MODE; modeUntil = 0; looking = null; }
function describeMode() { return Object.assign({}, mode); }

const STATUS_TEXT = {
  verified: 'The MLS record marks this 55+ community as verified.',
  reported: 'The MLS record says 55+, not yet verified. The community is on our checked 55+ list.',
  listed: 'This community is on our checked 55+ list. The MLS record does not state its status.',
};

module.exports = { guardedGet, stamp, stampRaw, is55, readStatus, communityFor, pickedCommunities, pickedClause, onCheckedList, loadCommunities, findField, currentMode, clausesFor, listClauses, resetMode, describeMode, STATUS_TEXT, plain, core, sectionForm };
