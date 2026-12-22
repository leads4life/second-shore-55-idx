'use strict';
const https = require('node:https');
const subdivisionsLib = require('./subdivisions');
const age55 = require('./age55');
const { COUNTY_CLAUSE, servedCounty, cityClause, shownCity } = require('./counties');

const API_BASE = 'https://replication.sparkapi.com/Version/3/Reso/OData/';

// Served counties only (lib/counties.js) and 55+ communities only
// (lib/age55.js). Both are applied to every feed query and checked again on
// every row, so a search outside either one finds nothing.
// STANDING RULE: every feed on the site is FOR-SALE
// ONLY — no rental listings anywhere (search, guides, pill pages,
// subdivision feeds, campaigns, Similar Homes, saved-search alerts) until
// lifted. Recently Sold is unaffected (completed sales).
const FOR_SALE_CLAUSE = "PropertyType ne 'Residential Lease'";
const isLease = (n) => /lease|rental/i.test((n && n.type) || '');
// "Homes for Sale" feed filter: the live audit found
// $0-$27 listings and commercial photos (sushi restaurant, warehouses) at
// the top of the Low-to-High search. Those are not homes: they are nominal-
// priced / non-residential feed records. This filter is applied in the
// query AND server-side on normalized rows, so it cannot be bypassed by a
// $filter the feed ignores. It is NOT a blanket high price floor: the floor
// is $1,000 (below any plausible Palm Beach County home price) and the type
// exclusions are commercial/land/business only — legitimate low-priced
// residential homes (condos, townhomes, single-family) still pass.
const NON_HOME_TYPE = /commercial|land|business|industrial/i;
function isHomeForSaleRow(r) {
  if (!r) return false;
  if (isLease(r)) return false;
  if (!(Number(r.price) >= 1000)) return false;
  if (NON_HOME_TYPE.test(r.type || '')) return false;
  if (!age55.is55(r)) return false; // 55+ communities only, always
  return true;
}

// One global page size for every paginating feed on the site (search results,
// city guide feeds, pill landing pages, subdivision feeds, Recently Sold).
const FEED_PAGE_SIZE = 24;

function token() {
  const t = process.env.SPARK_ACCESS_TOKEN;
  if (!t) throw new Error('SPARK_ACCESS_TOKEN is not set (see .env)');
  return t;
}

function sparkGetOnce(resource, params, timeoutMs = 30000) {
  const qs = new URLSearchParams(params).toString();
  const url = API_BASE + resource + '?' + qs;
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { Authorization: 'Bearer ' + token(), Accept: 'application/json' } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        if (res.statusCode >= 400) {
          const err = new Error('Spark API ' + res.statusCode + ': ' + body.slice(0, 300));
          err.statusCode = res.statusCode;
          return reject(err);
        }
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('Spark API timeout')); });
  });
}

// The replication feed intermittently resets connections — retry network
// errors and 5xx up to 2 extra times (never 4xx: those are real answers,
// e.g. the 400s the feature-filter fallbacks depend on).
async function sparkGetRaw(resource, params, opts = {}) {
  const maxAttempts = Math.max(1, Math.min(3, Number(opts.retries) || 3));
  let lastErr;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try { return await sparkGetOnce(resource, params, Number(opts.timeoutMs) || 30000); }
    catch (e) {
      lastErr = e;
      const retryable = !e.statusCode || e.statusCode >= 500;
      if (!retryable || attempt === maxAttempts - 1) throw e;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr;
}
// The only door to the feed: 55+ clause and field added on the way out.
function sparkGet(resource, params, opts = {}) {
  return age55.guardedGet(resource, params, (res, p) => sparkGetRaw(res, p, opts));
}

const SELECT = 'ListingId,ListingKey,UnparsedAddress,City,StateOrProvince,PostalCode,CountyOrParish,ListPrice,BedroomsTotal,BathroomsTotalInteger,LivingArea,YearBuilt,PropertyType,PropertySubType,StandardStatus,PublicRemarks,ListOfficeName,ListAgentFullName,SubdivisionName,ModificationTimestamp,DaysOnMarket,PoolPrivateYN,PoolFeatures,WaterfrontYN,NewConstructionYN,AssociationYN,AssociationFee,AssociationFeeFrequency,GarageSpaces,LotSizeAcres,OriginalListPrice,Latitude,Longitude';
const esc = (s) => String(s).replace(/'/g, "''");
// PoolFeatures (RESO multi-value, e.g. "Community,Heated") added Dec 12,
// 2026: PoolPrivateYN alone misses every community-pool condo, so the
// Pool quick-filter returned 0 in Boca Raton. If a feed rejects the
// field in $select (400), strip it and retry once — search must never
// break over an optional feature field.
async function sparkGetSelect(resource, params, opts) {
  try { return await sparkGet(resource, params, opts); }
  catch (e) {
    if (e.statusCode === 400 && params.$select && params.$select.includes('PoolFeatures')) {
      const lean = Object.assign({}, params, { $select: params.$select.replace(',PoolFeatures', '').replace('PoolFeatures,', '') });
      return sparkGet(resource, lean, opts);
    }
    throw e;
  }
}

// Sort orders. DEFAULT is price low → high everywhere results show (the
// hosted site's standing rule). Every price sort carries a ListingKey
// tiebreaker so listings tied on price can never repeat across page seams.
// 'surprise' is a client-side shuffle of the fetched set — the server serves
// it in the default order and the browser shuffles (with a shuffle-again
// button), exactly like the hosted build.
const ORDERBY = {
  'price-asc': 'ListPrice asc,ListingKey asc',
  'price-desc': 'ListPrice desc,ListingKey asc',
  'newest': 'ModificationTimestamp desc,ListingKey asc',
  'beds-desc': 'BedroomsTotal desc,ListingKey asc',
  'sqft-desc': 'LivingArea desc,ListingKey asc'
};
const DEFAULT_SORT = 'price-asc';
function orderbyFor(sort) { return ORDERBY[sort] || ORDERBY[DEFAULT_SORT]; }
function sortRowsInMemory(rows, sort) {
  if (sort === 'price-desc') rows.sort((a, b) => (b.price - a.price) || String(a.key).localeCompare(String(b.key)));
  else if (sort === 'newest') rows.sort((a, b) => String(b.modified || '').localeCompare(String(a.modified || '')) || String(a.key).localeCompare(String(b.key)));
  else if (sort === 'beds-desc') rows.sort((a, b) => ((b.beds || 0) - (a.beds || 0)) || String(a.key).localeCompare(String(b.key)));
  else if (sort === 'sqft-desc') rows.sort((a, b) => ((b.sqft || 0) - (a.sqft || 0)) || String(a.key).localeCompare(String(b.key)));
  else rows.sort((a, b) => (a.price - b.price) || String(a.key).localeCompare(String(b.key)));
  return rows;
}

// Server-side feature predicates on normalized rows. The Spark replication API
// rejects PoolPrivateYN / BathroomsTotalInteger inside $filter (HTTP 400), so
// baths + all feature filters are applied here on the feed's own fields.
const FEATURE_FILTERS = {
  // Pool = private pool OR PoolFeatures (community/heated/…) OR a pool
  // mention in remarks/subdivision (same text pattern as golf/gated).
  // Private-only returned 0 for Boca: the cheapest candidates are
  // condos whose pool is the community pool, PoolPrivateYN=false.
  pool: (r) => r.pool === true || (Array.isArray(r.poolFeatures) && r.poolFeatures.length > 0)
    || (/\bpool\b/i.test((r.remarks || '') + ' ' + (r.subdivision || ''))
      && !/\b(no|without) (a )?pool\b|pool table/i.test(r.remarks || '')),
  waterfront: (r) => r.waterfront === true,
  garage: (r) => (r.garageSpaces || 0) >= 1,
  nohoa: (r) => r.associationYN === false || !(Number(r.associationFee) > 0),
  hoa: (r) => r.associationYN === true || Number(r.associationFee) > 0,
  newconstruction: (r) => r.newConstruction === true || (r.yearBuilt && r.yearBuilt >= new Date().getFullYear() - 1),
  gated: (r) => /gated/i.test((r.remarks || '') + ' ' + (r.subdivision || '')),
  // No dedicated GolfYN field exists in the feed SELECT: golf is a
  // PublicRemarks/SubdivisionName text match on the feed's own fields,
  // in the same established pattern as 'gated' above — never an invented field.
  golf: (r) => /golf/i.test((r.remarks || '') + ' ' + (r.subdivision || ''))
};
const KNOWN_FEATURES = Object.keys(FEATURE_FILTERS);

let containsWorks = true; // turned off if the feed refuses contains()
function buildFilters({ city, zip, subdivision, subdivisions, type, minPrice, maxPrice, beds, status }) {
  const filters = [`StandardStatus eq '${status || 'Active'}'`, COUNTY_CLAUSE, FOR_SALE_CLAUSE, 'ListPrice ge 1000', "PropertyType ne 'Commercial'", "PropertyType ne 'Land'", "PropertyType ne 'Business Opportunity'"];
  const selSubs = subdivisionsLib.normalizeSelection(subdivisions && subdivisions.length ? subdivisions : subdivision);
  const picked = selSubs.length ? age55.pickedCommunities(selSubs, city) : null;
  const byZip = !!zip && /^\d{5}$/.test(zip);
  if (byZip) filters.push(`PostalCode eq '${esc(zip)}'`);
  else if (city && !picked) filters.push(cityClause(city));
  // Standard: multiple subdivisions OR'd.
  // Legacy single `subdivision` still works. Feed variants included:
  // roster "Mansfield at Century Village" is recorded in the feed as
  // "MANSFIELD AT CENTURY VILLAGE CONDO" (verified live Dec 12), so
  // each selection also queries its CONDO/CONDOMINIUM-suffixed forms.
  // A community picked by its guide name uses every spelling and mailing
  // city on the checked list instead.
  if (picked) filters.push(age55.pickedClause(picked, { withCity: !byZip, withContains: containsWorks }));
  else if (selSubs.length) {
    const variants = [...new Set(selSubs.flatMap((n) => [n, `${n} CONDO`, `${n} Condominium`]))];
    filters.push('(' + variants.map((n) => `SubdivisionName eq '${esc(n)}'`).join(' or ') + ')');
  }
  // A type filter may narrow within for-sale types; asking for rentals
  // returns nothing while the for-sale-only rule stands (both clauses apply).
  if (type) filters.push(`PropertyType eq '${esc(type)}'`);
  if (minPrice) filters.push(`ListPrice ge ${Number(minPrice)}`);
  if (maxPrice) filters.push(`ListPrice le ${Number(maxPrice)}`);
  if (beds) filters.push(`BedroomsTotal ge ${Number(beds)}`);
  return filters;
}

function parseFeatures(features) {
  return (Array.isArray(features) ? features : String(features || '').split(',')).map((f) => String(f).trim().toLowerCase().replace(/\s+/g, '')).filter((f) => KNOWN_FEATURES.includes(f));
}

function applyServerSide(rows, { baths, features, keywords, minSqft, minYearBuilt, maxDom, minLotAcres, priceReduced }) {
  let out = rows;
  if (baths && Number(baths) > 0) out = out.filter((r) => (r.baths || 0) >= Number(baths));
  // Advanced filters, all on fields the feed SELECT actually returns and
  // normalize() carries: LivingArea (sqft), YearBuilt, DaysOnMarket.
  // Applied server-side (like baths/features) so a Spark $filter 400 on
  // these fields can never break the search; the candidate set is the
  // first 200 API-filtered rows, as with every other server-side filter.
  if (minSqft && Number(minSqft) > 0) out = out.filter((r) => (r.sqft || 0) >= Number(minSqft));
  if (minYearBuilt && Number(minYearBuilt) > 0) out = out.filter((r) => (r.yearBuilt || 0) >= Number(minYearBuilt));
  if (maxDom && Number(maxDom) > 0) out = out.filter((r) => r.daysOnMarket != null && Number(r.daysOnMarket) <= Number(maxDom));
  // Lot size + price-reduced, reconciled to the live-verified feed fields
  //: LotSizeAcres and OriginalListPrice ARE returned per
  // listing. Price-reduced cannot be a field-to-field OData comparison
  // (the feed returns HTTP 400 for it), so it is computed server-side
  // from those two returned fields, the same post-filter pattern as pool/baths.
  if (minLotAcres && Number(minLotAcres) > 0) out = out.filter((r) => r.lotAcres != null && Number(r.lotAcres) >= Number(minLotAcres));
  if (priceReduced === true || priceReduced === '1' || priceReduced === 'true') out = out.filter((r) => r.originalPrice != null && Number(r.originalPrice) > Number(r.price));
  for (const f of parseFeatures(features)) out = out.filter(FEATURE_FILTERS[f]);
  const kw = String(keywords || '').trim().toLowerCase();
  if (kw) out = out.filter((r) => ((r.remarks || '') + ' ' + (r.subdivision || '') + ' ' + (r.address || '')).toLowerCase().includes(kw));
  return out;
}
function needsServerSide({ baths, features, keywords, minSqft, minYearBuilt, maxDom, minLotAcres, priceReduced }) {
  return !!((baths && Number(baths) > 0) || parseFeatures(features).length || String(keywords || '').trim() || (minSqft && Number(minSqft) > 0) || (minYearBuilt && Number(minYearBuilt) > 0) || (maxDom && Number(maxDom) > 0) || (minLotAcres && Number(minLotAcres) > 0) || priceReduced === true || priceReduced === '1' || priceReduced === 'true');
}

/* Core listing search. Returns { rows, total } where total is the exact
   $count of the API-filtered set when no server-side filtering is needed, or
   the filtered candidate count otherwise. */
async function searchListingsPaged(opts = {}) {
  const sort = opts.sort || DEFAULT_SORT;
  const top = Math.max(1, Math.min(Number(opts.top) || FEED_PAGE_SIZE, 100));
  const skip = Math.max(0, Number(opts.skip) || 0);
  const serverSide = needsServerSide(opts);
  const filters = buildFilters(opts);
  const fetchTop = serverSide ? 200 : top;
  const fetchSkip = serverSide ? 0 : skip;
  const params = { $filter: filters.join(' and '), $select: SELECT, $top: String(fetchTop), $skip: String(fetchSkip), $orderby: orderbyFor(sort), $expand: 'Media', $count: 'true' };
  let data;
  try {
    data = await sparkGetSelect('Property', params);
  } catch (e) {
    // $expand/orderby combos can 400 on some feeds — retry leaner.
    delete params.$orderby;
    try {
      data = await sparkGetSelect('Property', params);
    } catch (e2) {
      if (!containsWorks || !params.$filter.includes('contains(') || (e2.statusCode && e2.statusCode !== 400)) throw e2;
      containsWorks = false; // this feed can't do it: exact names from here on
      params.$orderby = orderbyFor(sort);
      params.$filter = buildFilters(opts).join(' and ');
      data = await sparkGetSelect('Property', params);
    }
  }
  let rows = (data.value || []).map(normalize).filter(isHomeForSaleRow);
  if (!params.$orderby) sortRowsInMemory(rows, sort);
  // SubdivisionName fallback: guide pages pass the
  // guide name ("Palm Beach Polo") but the feed's SubdivisionName is often
  // longer ("Palm Beach Polo & Country Club"), so the exact $filter returns
  // zero rows and the old code returned that empty set as the guide's
  // answer. When the exact match is empty, re-fetch city-scoped candidates
  // (page-sized, 200 max) and match by containment in either direction.
  // This never invents a subdivision: it only matches feed rows whose own
  // SubdivisionName contains (or is contained by) the guide name.
  let subdivisionFallback = false;
  const selSubs = subdivisionsLib.normalizeSelection(opts.subdivisions && opts.subdivisions.length ? opts.subdivisions : opts.subdivision);
  if (selSubs.length) {
    const wants = selSubs.map((n) => n.toLowerCase().trim());
    const picked = age55.pickedCommunities(selSubs, opts.city);
    const matched = rows.filter((r) => (picked ? picked.includes(age55.communityFor(r.subdivision, r.city)) : subdivisionsLib.matchesSubdivisions(r.subdivision, selSubs)));
    if (matched.length) {
      rows = matched;
    } else if (opts.city && !picked) {
      // Iterative city scan: the first
      // version of this fallback only scanned the cheapest 200 city
      // candidates, so a pricier subdivision (e.g. Palm Beach Polo) could
      // still read as zero homes. Scan the whole city in $top-100 pages
      // (sequential pagination, never a bulk scan) until matches are
      // found across all pages or the city is exhausted — only then is
      // zero an honest answer.
      try {
        const fbFilters = buildFilters(Object.assign({}, opts, { subdivision: '', subdivisions: [] }));
        const contains = [];
        let fbSkip = 0;
        for (let guard = 0; guard < 20; guard++) {
          const fb = await sparkGetSelect('Property', { $filter: fbFilters.join(' and '), $select: SELECT, $top: '100', $skip: String(fbSkip), $orderby: orderbyFor(sort), $expand: 'Media', $count: 'true' });
          const vals = fb.value || [];
          for (const r of vals.map(normalize).filter(isHomeForSaleRow)) {
            const s = (r.subdivision || '').toLowerCase();
            if (s && wants.some((want) => s.includes(want) || want.includes(s))) contains.push(r);
          }
          fbSkip += vals.length;
          if (vals.length < 100) break;
        }
        rows = contains;
        subdivisionFallback = contains.length > 0;
        if (!subdivisionFallback) rows = [];
      } catch { rows = []; }
    } else {
      rows = [];
    }
  }
  const apiTotal = typeof data['@odata.count'] === 'number' ? data['@odata.count'] : null;
  if (serverSide) {
    let filtered = applyServerSide(rows, opts);
    // Feature/baths/keyword filters post-filter the cheapest candidates
    // (price-asc default): in Boca the first 200 are condos, so Pool
    // matched 0 even though pool homes exist deeper. Page forward in
    // 100-row page-sized fetches (sequential, stop on error/429) until
    // the requested page fills or 600 candidates scanned. Subdivision
    // searches already resolved their set above and skip this.
    let scanned = (data.value || []).length;
    let guard = 0;
    while (!selSubs.length && filtered.length < skip + top && scanned < 600
        && (apiTotal == null || scanned < apiTotal) && guard < 4) {
      guard++;
      let page;
      try {
        page = await sparkGetSelect('Property', Object.assign({}, params, { $top: '100', $skip: String(scanned) }));
      } catch { break; }
      const vals = page.value || [];
      if (!vals.length) break;
      scanned += vals.length;
      rows = rows.concat(vals.map(normalize).filter(isHomeForSaleRow));
      filtered = applyServerSide(rows, opts);
      if (vals.length < 100) break;
    }
    return { rows: filtered.slice(skip, skip + top), total: filtered.length };
  }
  if (subdivisionFallback) return { rows: rows.slice(skip, skip + top), total: rows.length };
  // Fill-the-page: the homes-only filter
  // drops records the $filter ne clauses miss (e.g. "Vacant Land" vs ne
  // 'Land'), and those cluster at the bottom of the Low-to-High sort — the
  // first 24 API rows county-wide were ALL dropped, returning an empty
  // page 1 with a nonzero total. So page forward in page-sized fetches
  // ($top 100) until the requested page is filled or the feed is
  // exhausted (max 20 fetches, sequential pagination, never a bulk scan).
  if (!selSubs.length) {
    let collected = rows;
    let nextSkip = fetchSkip + (data.value || []).length;
    let exhausted = (data.value || []).length < fetchTop;
    let guard = 0;
    while (collected.length < top && !exhausted && guard < 20) {
      guard++;
      let page;
      try {
        page = await sparkGetSelect('Property', Object.assign({}, params, { $top: '100', $skip: String(nextSkip) }));
      } catch { break; }
      const vals = page.value || [];
      collected = collected.concat(vals.map(normalize).filter(isHomeForSaleRow));
      nextSkip += vals.length;
      if (vals.length < 100) exhausted = true;
    }
    if (!params.$orderby) sortRowsInMemory(collected, sort);
    if (exhausted) return { rows: collected.slice(0, top), total: skip + collected.length };
    // Non-subdivision, non-serverSide path: initial fetch already skipped
    // to `skip`, so collected starts at the requested page.
    return { rows: collected.slice(0, top), total: apiTotal != null ? apiTotal : collected.length };
  }
  return { rows, total: apiTotal != null ? apiTotal : rows.length };
}

/* Back-compatible array form (similar homes, landing pages, alerts). */
async function searchListings(opts = {}) {
  const top = Math.max(1, Math.min(Number(opts.top) || 60, 100));
  const { rows } = await searchListingsPaged(Object.assign({}, opts, { top, skip: opts.skip || 0 }));
  return rows;
}

// Home page row: the 55+ homes for sale whose MLS records changed most
// recently, whatever they cost. One larger page-sized batch, so rows the
// homes-only check drops don't leave gaps; no paging.
async function searchFeatured() {
  const d = await sparkGetSelect('Property', { $filter: buildFilters({}).join(' and '), $select: SELECT, $top: String(FEED_PAGE_SIZE * 2), $orderby: orderbyFor('newest'), $expand: 'Media' });
  return (d.value || []).map(normalize).filter(isHomeForSaleRow).slice(0, FEED_PAGE_SIZE);
}

async function getByMls(mls) {
  const d = await sparkGetSelect('Property', { $filter: `ListingId eq '${esc(mls)}'`, $select: SELECT, $expand: 'Media', $top: '1' });
  const row = (d.value || [])[0];
  if (!row) return null;
  const n = normalize(row);
  if (!isHomeForSaleRow(n)) return null; // rentals / nominal / commercial off site-wide
  return servedCounty(n.county) ? n : null;
}

async function getListing(listingKey) {
  const d = await sparkGetSelect('Property', { $filter: `ListingKey eq '${esc(listingKey)}'`, $select: SELECT, $expand: 'Media', $top: '1' });
  const row = (d.value || [])[0];
  if (!row) return null;
  const n = normalize(row);
  if (!isHomeForSaleRow(n)) return null; // rentals / nominal / commercial off site-wide
  // Detail pages are county-scoped too: an out-of-county key reads as missing.
  return servedCounty(n.county) ? n : null;
}

// ---------- market reports / comps / sold / open houses ----------
// All queries stay page-sized ($top <= 100). Every helper is defensive: a
// field or resource the feed doesn't support resolves to null/[] instead of
// breaking the page that asked for it.

// Market reports cover the cities that have 55+ community guides.
const MARKET_CITIES = require('../content/communities-seed.json')
  .filter((c) => c.published !== false && (c.subdivisions || []).length)
  .map((c) => ({ name: c.name, slug: c.slug, county: c.county || 'palm-beach' }));

async function countListings(filterStr, get = sparkGet) {
  try {
    const d = await get('Property', { $filter: filterStr, $count: 'true', $top: '1', $select: 'ListingId' });
    const c = d['@odata.count'];
    return typeof c === 'number' ? c : null;
  } catch { return null; }
}

// True median of one numeric field over a filtered set, page-sized: the
// feed counts the set, then hands back only the middle row or two in
// field order. Two small requests however large the city is, and no bulk
// scan ever. Returns null rather than an approximation whenever either
// answer is missing or unusable — the Dec 20 audit found the old price
// fallback taking the middle of the 100 cheapest listings and printing
// it as "Median list price" with no flag, and a wrong number under a
// confident label is worse than a dash.
async function medianOf(filterStr, field, knownCount, get = sparkGet) {
  const count = typeof knownCount === 'number' ? knownCount : await countListings(filterStr, get);
  if (typeof count !== 'number' || count <= 0) return null;
  let rows;
  try {
    const skip = Math.max(0, Math.floor((count - 1) / 2));
    const d = await get('Property', { $filter: filterStr, $select: field, $orderby: `${field} asc,ListingKey asc`, $top: '2', $skip: String(skip) });
    rows = d.value || [];
  } catch { return null; }
  const values = rows.map((r) => Number(r && r[field])).filter((n) => Number.isFinite(n));
  if (!values.length) return null;
  // An even count needs both middle rows. One row back means the set moved
  // under us or the feed trimmed the page, and half a median isn't one.
  if (count % 2 === 0 && values.length < 2) return null;
  return count % 2 === 1 ? values[0] : (values[0] + values[1]) / 2;
}

/* Market report numbers for one city.
   Three of the four old numbers weren't what their labels said, so:
   - The filter is buildFilters({ city }), search's own filter, reused
     rather than copied. Land, commercial, business opportunity and
     nominal-price records are out of both, and the count reconciles
     with the search a visitor clicks through to. Search still drops a
     few records after the feed returns them (isHomeForSaleRow catches
     "Vacant Land", which `ne 'Land'` misses), so a small difference can
     remain; the methodology says so instead of hiding it. Adding
     untested type values to the shared filter could 400 the whole
     search, and there's no token locally to probe with.
   - The median price is exact or null. No sample fallback exists.
   - Days on market tries the same exact median over listings that
     report the field. This feed only filters reliably on a subset of
     fields, so that query may 400; the fallback is then the median of
     the 50 most recently updated listings, returned with
     daysOnMarketBasis 'recent50' so the card labels the sample in its
     own heading. The old code averaged that biased sample and called
     it "Average days on market".
   - New in 7 days counts currently Active listings only, which the
     label now says.
   The city is exact and unverified for Lake Worth Beach and Westlake
   (mailing-city leak both ways). One page-sized probe each settles it,
   but that needs the live token, so the methodology discloses it and
   the query stays identical to search until someone runs the probe.
   `get` is injectable for fixture tests; production always uses
   sparkGet, and every request here is page-sized ($top <= 50). */
async function marketStats(city, get = sparkGet) {
  const filter = buildFilters({ city }).join(' and ');
  const activeCount = await countListings(filter, get);
  const medianPrice = await medianOf(filter, 'ListPrice', activeCount, get);

  let newLast7Days = null;
  const since = new Date(Date.now() - 7 * 864e5).toISOString().replace(/\.\d+Z$/, 'Z');
  for (const field of ['ListingContractDate', 'OnMarketDate']) {
    newLast7Days = await countListings(`${filter} and ${field} ge ${since}`, get);
    if (newLast7Days != null) break;
  }

  let medianDaysOnMarket = await medianOf(`${filter} and DaysOnMarket ge 0`, 'DaysOnMarket', null, get);
  let daysOnMarketBasis = medianDaysOnMarket != null ? 'all' : null;
  let daysOnMarketSample = null;
  if (medianDaysOnMarket == null && typeof activeCount === 'number' && activeCount > 0) {
    try {
      const d = await get('Property', { $filter: filter, $select: 'DaysOnMarket', $orderby: 'ModificationTimestamp desc,ListingKey asc', $top: '50' });
      const doms = (d.value || []).map((r) => r.DaysOnMarket)
        .filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
        .sort((a, b) => a - b);
      if (doms.length) {
        const mid = Math.floor((doms.length - 1) / 2);
        medianDaysOnMarket = doms.length % 2 === 1 ? doms[mid] : (doms[mid] + doms[mid + 1]) / 2;
        daysOnMarketBasis = 'recent50';
        daysOnMarketSample = doms.length;
      }
    } catch { /* a dash is the honest answer */ }
  }
  if (typeof medianDaysOnMarket === 'number') medianDaysOnMarket = Math.round(medianDaysOnMarket);

  return { activeCount, medianPrice, newLast7Days, medianDaysOnMarket, daysOnMarketBasis, daysOnMarketSample };
}

// SALE comps for the seller funnel: Active, same city (or ZIP), never leases.
// PropertyType is enforced server-side as well as in the filter — the hosted
// build's rental-leak bug cannot recur here.
async function searchSaleComps({ city, zip, beds }) {
  const filters = ["StandardStatus eq 'Active'", "PropertyType ne 'Residential Lease'", COUNTY_CLAUSE];
  if (zip && /^\d{5}$/.test(zip)) filters.push(`PostalCode eq '${esc(zip)}'`);
  else if (city) filters.push(cityClause(city));
  const d = await sparkGetSelect('Property', { $filter: filters.join(' and '), $select: SELECT, $top: '100', $orderby: 'ModificationTimestamp desc,ListingKey asc', $expand: 'Media' });
  let rows = (d.value || []).map(normalize);
  rows = rows.filter((r) => !/lease|rental/i.test(r.type || '') && age55.is55(r));
  if (beds) rows = rows.filter((r) => r.beds != null && Math.abs(r.beds - Number(beds)) <= 1);
  return rows;
}

const SOLD_SELECT = SELECT + ',ClosePrice,CloseDate';

// Structured post-filters for the Recently Sold research page.
// The feed only filters reliably on StandardStatus/City/PostalCode/
// ListPrice/BedroomsTotal, so subdivision/keyword and the rest are applied
// here, server-side, over one page-sized CloseDate-desc pull (top<=100).
// No free-text parsing: keyword is a plain substring match on the
// address + subdivision fields the visitor typed into a labelled field.
function filterSoldRows(rows, f = {}) {
  const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));
  const selSubs = subdivisionsLib.normalizeSelection(f.subdivisions && f.subdivisions.length ? f.subdivisions : f.subdivision);
  const picked = selSubs.length ? age55.pickedCommunities(selSubs, f.city) : null;
  const kw = selSubs.length ? '' : String(f.keyword || '').trim().toLowerCase();
  const bedsMin = num(f.bedsMin), bathsMin = num(f.bathsMin);
  const sqftMin = num(f.sqftMin), sqftMax = num(f.sqftMax);
  const priceMin = num(f.priceMin), priceMax = num(f.priceMax);
  const days = num(f.days);
  const type = String(f.type || '').trim().toLowerCase();
  // Closed-date field: sold-within preset
  // (30/60/90/180/365 days) OR an explicit Closed-from/Closed-to range.
  // A custom range, when either end is set, takes precedence over the
  // preset; clearing both dates returns to the preset. Inclusive bounds.
  const validDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && Number.isFinite(Date.parse(v)) ? String(v) : '');
  const dateFrom = validDate(f.dateFrom), dateTo = validDate(f.dateTo);
  const hasRange = !!(dateFrom || dateTo);
  const now = f.now != null && Number.isFinite(Number(f.now)) ? Number(f.now) : Date.now();
  const cutoff = !hasRange && days ? now - days * 86400000 : null;
  let out = (rows || []).filter((r) => {
    if (selSubs.length && !(picked && r.city ? picked.includes(age55.communityFor(r.subdivision, r.city)) : subdivisionsLib.matchesSubdivisions(r.subdivision, selSubs))) return false;
    if (kw && !(`${r.address || ''} ${r.subdivision || ''}`.toLowerCase().includes(kw))) return false;
    if (bedsMin != null && !(r.beds != null && r.beds >= bedsMin)) return false;
    if (bathsMin != null && !(r.baths != null && r.baths >= bathsMin)) return false;
    if (sqftMin != null && !(r.sqft != null && r.sqft >= sqftMin)) return false;
    if (sqftMax != null && !(r.sqft != null && r.sqft <= sqftMax)) return false;
    if (priceMin != null && !(r.soldPrice != null && r.soldPrice >= priceMin)) return false;
    if (priceMax != null && !(r.soldPrice != null && r.soldPrice <= priceMax)) return false;
    if (hasRange) {
      const d = String(r.soldDate || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
      if (dateFrom && d < dateFrom) return false;
      if (dateTo && d > dateTo) return false;
    } else if (cutoff != null) {
      const t = r.soldDate ? Date.parse(r.soldDate) : NaN;
      if (!Number.isFinite(t) || t < cutoff) return false;
    }
    if (type && !`${r.type || ''} ${r.subtype || ''}`.toLowerCase().includes(type)) return false;
    return true;
  });
  const sort = String(f.sort || 'date-desc');
  if (sort === 'price-asc') out = out.slice().sort((a, b) => (a.soldPrice ?? Infinity) - (b.soldPrice ?? Infinity));
  else if (sort === 'price-desc') out = out.slice().sort((a, b) => (b.soldPrice ?? -Infinity) - (a.soldPrice ?? -Infinity));
  else out = out.slice().sort((a, b) => String(b.soldDate || '').localeCompare(String(a.soldDate || '')));
  return out;
}

function soldStats(rows) {
  const median = (xs) => {
    if (!xs.length) return null;
    const s = xs.slice().sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
  };
  const prices = rows.map((r) => r.soldPrice).filter((n) => typeof n === 'number' && n > 0);
  const ppsf = rows.filter((r) => r.soldPrice > 0 && r.sqft > 0).map((r) => Math.round(r.soldPrice / r.sqft));
  return { count: rows.length, medianSoldPrice: median(prices), medianPricePerSqft: median(ppsf) };
}

// Window start (epoch ms) a sold-research request needs coverage back to:
// explicit Closed-from date wins, else the sold-within preset, else a
// sensible 365-day cap for "any time" / keyword-only research (Dec 11, 2026
// depth fix — paging stops once coverage reaches this date).
function soldWindowStart(f = {}, now = Date.now()) {
  const validDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && Number.isFinite(Date.parse(v)) ? String(v) : '');
  const dateFrom = validDate(f.dateFrom), dateTo = validDate(f.dateTo);
  if (dateFrom) return Date.parse(dateFrom);
  if (dateTo) return Date.parse(dateTo) - 365 * 86400000;
  const days = Number(f.days);
  if (Number.isFinite(days) && days > 0) return now - Math.min(days, 365) * 86400000;
  return now - 365 * 86400000;
}

function normalizeSoldRows(rawRows) {
  const maxYear = new Date().getFullYear() + 1;
  return (rawRows || []).map((r) => {
    const n = normalize(r);
    n.soldPrice = r.ClosePrice ?? null;
    n.soldDate = r.CloseDate || null;
    return n;
  }).filter((n) => {
    if (/lease|rental/i.test(n.type || '')) return false;
    if (!age55.is55(n)) return false;
    // The feed carries occasional corrupt CloseDates (e.g. year 4499) —
    // drop rows whose sold date is implausible instead of displaying them.
    if (!n.soldDate) return true;
    const y = Number(String(n.soldDate).slice(0, 4));
    return Number.isFinite(y) && y >= 1990 && y <= maxYear;
  });
}

function soldFilters(city, zip) {
  // Closed LEASES also carry a ClosePrice (deposit/fees) — they are not home
  // sales and must never appear under "Recently Sold". Sale closings only.
  const filters = ["StandardStatus eq 'Closed'", "PropertyType ne 'Residential Lease'", COUNTY_CLAUSE];
  // Several cities may arrive joined by "|": one community's mailing cities.
  const cities = String(city || '').split('|').map((x) => x.trim()).filter(Boolean);
  if (zip && /^\d{5}$/.test(zip)) filters.push(`PostalCode eq '${esc(zip)}'`);
  else if (cities.length) filters.push(cityClause(cities));
  return filters;
}

async function searchSold({ city, zip, top = 24, fetchTop }) {
  const pull = Math.min(Math.max(fetchTop || top, top), 100);
  try {
    const d = await sparkGetSelect('Property', { $filter: soldFilters(city, zip).join(' and '), $select: SOLD_SELECT, $orderby: 'CloseDate desc,ListingKey asc', $top: String(pull), $expand: 'Media' });
    return normalizeSoldRows(d.value).slice(0, pull);
  } catch { return []; }
}

// Deep sold research: one 100-row page of a busy
// city (Boca Raton) spans only ~11 days, so 30/60/90-day windows returned
// identical results. Page sequentially with $skip (100/page, the existing
// searchListingsPaged pattern) until the oldest fetched soldDate is before
// windowStart, the feed is exhausted, or the hard cap (20 pages / 2000 rows)
// is hit. Stop on first error/429 and return what was collected.
// _fetchPage(skip, top) is injectable for fixture tests (no live feed).
const SOLD_DEEP_MAX_PAGES = 20;
// Bounded parallelism + deadline: the
// sequential 100/page scan to 2000 rows with Media expansion left the
// county-wide default Sold page on "Loading…" for 60s+. Pages now fetch
// in batches of `concurrency` (default 4, still page-sized $top=100,
// stop launching new batches on first error/429), each request has a
// 10s timeout with one retry, and a deadline returns partial rows with
// capped coverage instead of hanging. Cache (server, 1h) unchanged.
async function searchSoldDeep({ city, zip, windowStart, maxPages = SOLD_DEEP_MAX_PAGES, pageSize = 100, concurrency = 4, deadlineMs = 25000, _fetchPage } = {}) {
  const fetchPage = _fetchPage || (async (skip, top) => {
    const d = await sparkGetSelect('Property', { $filter: soldFilters(city, zip).join(' and '), $select: SOLD_SELECT, $orderby: 'CloseDate desc,ListingKey asc', $top: String(top), $skip: String(skip), $expand: 'Media' }, { timeoutMs: 10000, retries: 2 });
    return d.value || [];
  });
  const started = Date.now();
  const seen = new Set();
  const rows = [];
  let pages = 0, exhausted = false, error = null, timedOut = false;
  const oldestOf = () => rows.reduce((m, r) => {
    const t = r.soldDate ? Date.parse(r.soldDate) : NaN;
    return Number.isFinite(t) && (m == null || t < m) ? t : m;
  }, null);
  const covered = () => exhausted || (windowStart != null && oldestOf() != null && oldestOf() < windowStart);
  while (pages < maxPages && !covered()) {
    if (pages > 0 && Date.now() - started > deadlineMs) { timedOut = true; break; }
    const batchSize = Math.min(Math.max(1, concurrency), maxPages - pages);
    const skips = Array.from({ length: batchSize }, (_, i) => (pages + i) * pageSize);
    const settled = await Promise.allSettled(skips.map((skip) => fetchPage(skip, pageSize)));
    let batchExhausted = false;
    for (const res of settled) {
      if (res.status === 'rejected') { if (!error) error = res.reason; continue; }
      pages++;
      const vals = res.value || [];
      if (vals.length < pageSize) batchExhausted = true;
      for (const n of normalizeSoldRows(vals)) {
        const k = n.key || n.mls;
        if (k && seen.has(k)) continue;
        if (k) seen.add(k);
        rows.push(n);
      }
    }
    if (batchExhausted) exhausted = true;
    if (error) break; // 429/error: stop, return partial (never hammer)
  }
  rows.sort((a, b) => String(b.soldDate || '').localeCompare(String(a.soldDate || '')));
  const capped = !covered();
  const dates = rows.map((r) => String(r.soldDate || '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  return {
    rows, pages, exhausted, capped, timedOut,
    error: error ? String(error.message || error) : null,
    coverage: {
      oldestSoldDate: dates[0] || null,
      newestSoldDate: dates[dates.length - 1] || null,
      windowCovered: covered(),
      capped,
    },
  };
}

// Auto-detected open house from the feed's OpenHouse resource, when present.
async function getOpenHouse(listingKey) {
  try {
    const d = await sparkGet('OpenHouse', { $filter: `ListingKey eq '${esc(listingKey)}'`, $select: 'OpenHouseDate,OpenHouseStartTime,OpenHouseEndTime', $top: '1', $orderby: 'OpenHouseDate desc' });
    const row = (d.value || [])[0];
    if (!row || !row.OpenHouseDate) return null;
    return { date: String(row.OpenHouseDate).slice(0, 10), start: row.OpenHouseStartTime || '', end: row.OpenHouseEndTime || '', source: 'feed' };
  } catch { return null; }
}

// Display title-casing for feed addresses: the feed
// mixes "331 TEQUESTA Drive" with Title Case. Normalize for display only;
// the raw feed value is never rewritten in storage. Short all-caps tokens
// (US in "US-1") are kept uppercase; numeric tokens are untouched.
function titleCaseAddress(s) {
  return String(s || '').split(' ').map((w) => w.split('-').map((p) => {
    if (/^\d/.test(p) || p.length === 0) return p;
    if (p.length <= 2 && p === p.toUpperCase()) return p;
    return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
  }).join('-')).join(' ');
}

function coord(v, lo, hi) {
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null;
}
function normalize(r) {
  const media = (r.Media || []).slice().sort((a, b) => (a.Order || 0) - (b.Order || 0)).map((m) => m.MediaURL).filter(Boolean);
  // PoolFeatures arrives as array or comma string; "None" means no pool.
  const poolFeatures = (Array.isArray(r.PoolFeatures) ? r.PoolFeatures : String(r.PoolFeatures || '').split(','))
    .map((x) => String(x).trim()).filter((x) => x && !/^none$/i.test(x));
  // Blank street address (live Dec 12: Jupiter $258k card with empty
  // link text): never emit a blank address — fall back to
  // subdivision/city/ZIP/MLS# so every card/detail/sold row is labelled.
  const street = titleCaseAddress(String(r.UnparsedAddress || '').trim());
  const address = street || [r.SubdivisionName ? titleCaseAddress(r.SubdivisionName) : '', r.City || '', r.PostalCode || '']
    .filter(Boolean).join(', ') + (r.ListingId ? ` · MLS# ${r.ListingId}` : '') || (r.ListingId ? `MLS# ${r.ListingId}` : 'Address not listed');
  return {
    key: r.ListingKey,
    mls: r.ListingId,
    address,
    city: shownCity(r.City),
    state: r.StateOrProvince || 'FL',
    zip: r.PostalCode || '',
    county: r.CountyOrParish || '',
    price: r.ListPrice || 0,
    beds: r.BedroomsTotal ?? null,
    baths: r.BathroomsTotalInteger ?? null,
    sqft: r.LivingArea ?? null,
    yearBuilt: r.YearBuilt ?? null,
    type: r.PropertyType || '',
    subtype: r.PropertySubType || '',
    status: r.StandardStatus || '',
    remarks: r.PublicRemarks || '',
    office: r.ListOfficeName || '',
    agent: r.ListAgentFullName || '',
    subdivision: r.SubdivisionName || '',
    age55: age55.stampRaw(r),
    modified: r.ModificationTimestamp || '',
    pool: r.PoolPrivateYN === true || poolFeatures.length > 0,
    poolFeatures,
    waterfront: r.WaterfrontYN === true,
    newConstruction: r.NewConstructionYN === true,
    associationYN: typeof r.AssociationYN === 'boolean' ? r.AssociationYN : null,
    associationFee: r.AssociationFee ?? null,
    associationFeeFrequency: r.AssociationFeeFrequency || '',
    garageSpaces: r.GarageSpaces ?? null,
    lotAcres: r.LotSizeAcres ?? null,
    originalPrice: r.OriginalListPrice ?? null,
    daysOnMarket: r.DaysOnMarket ?? null,
    // RESO Latitude/Longitude. Null-safe:
    // missing/zero/out-of-Florida values become null so the map can
    // honestly count listings it cannot plot. Live field presence
    // unverified locally (token invalid); names are standard RESO.
    lat: coord(r.Latitude, 24, 31.5),
    lng: coord(r.Longitude, -88, -79),
    photos: media,
    photo: media[0] || null
  };
}

// One page-sized roster refresh pull: distinct raw
// SubdivisionName values accumulate over time in the cached roster.
// Ordered by SubdivisionName so each rotating page surfaces new names;
// $top 100 only, sequential, caller stops on 429. _fetchPage injectable
// for fixture tests (no live feed).
async function fetchSubdivisionRosterPage(skip = 0, _fetchPage) {
  const fetchPage = _fetchPage || (async (sk, top) => {
    const d = await sparkGet('Property', {
      $filter: [COUNTY_CLAUSE, FOR_SALE_CLAUSE, "StandardStatus eq 'Active'"].join(' and '),
      $select: 'SubdivisionName,City', $orderby: 'SubdivisionName asc,ListingKey asc',
      $top: String(top), $skip: String(sk),
    });
    return d.value || [];
  });
  const vals = await fetchPage(Math.max(0, Number(skip) || 0), 100);
  const names = (vals || []).filter((r) => age55.is55(r)).map((r) => String(r.SubdivisionName || '').trim()).filter(Boolean);
  return { names, fetched: (vals || []).length, exhausted: (vals || []).length < 100 };
}

module.exports = { buildFilters, countListings, medianOf, fetchSubdivisionRosterPage, searchListings, searchListingsPaged, searchFeatured, getListing, getByMls, KNOWN_FEATURES, MARKET_CITIES, marketStats, searchSaleComps, searchSold, searchSoldDeep, soldWindowStart, filterSoldRows, soldStats, getOpenHouse, FEED_PAGE_SIZE, DEFAULT_SORT, servedCounty, is55: age55.is55, FOR_SALE_CLAUSE, isLease, isHomeForSaleRow, titleCaseAddress, normalize, sortRowsInMemory, applyServerSide, parseFeatures };
