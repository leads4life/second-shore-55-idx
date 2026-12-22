'use strict';

/**
 * Saved-search alert runner. 55+ communities only, like the site.
 *
 * Usage: node alerts.js [--dry-run]
 *
 * For every due saved search it queries the Spark RESO OData Property
 * resource (page-sized, $top <= 100), diffs the results against the
 * search's stored snapshot, and emails the lead about new listings,
 * price changes and status changes via lib/smtp.js.
 *
 * --dry-run prints a per-search summary and guarantees: no email is sent
 * and the store is never written.
 *
 * Zero dependencies: Node standard library only.
 */

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { sendMail } = require('./lib/smtp');
const { readStore, writeStore, normalizeFeatures } = require('./lib/store');
const age55 = require('./lib/age55');
const { COUNTY_CLAUSE, servedCounty, cityClause, areaName } = require('./lib/counties');
const { matchesSubdivisions } = require('./lib/subdivisions');

// ---------------------------------------------------------------------------
// Environment (.env fallback: process.env always wins)
// ---------------------------------------------------------------------------

function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  let raw;
  try {
    raw = fs.readFileSync(envPath, 'utf8');
  } catch (_) {
    return; // no .env file is fine
  }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length).trim()
      : trimmed;
    const eq = withoutExport.indexOf('=');
    if (eq <= 0) continue;
    const key = withoutExport.slice(0, eq).trim();
    let value = withoutExport.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

loadDotEnv();

const SPARK_ACCESS_TOKEN = process.env.SPARK_ACCESS_TOKEN || '';
const SITE_URL = (process.env.SITE_URL || 'https://www.secondshorerealty.example').replace(/\/+$/, '');
const DRY_RUN = process.argv.slice(2).includes('--dry-run');

const SPARK_BASE = 'https://replication.sparkapi.com/Version/3/Reso/OData/Property';
const SELECT_FIELDS =
  'ListingId,ListPrice,StandardStatus,UnparsedAddress,City,CountyOrParish,PropertyType,BedroomsTotal,BathroomsTotalInteger,LivingArea,YearBuilt,DaysOnMarket,PoolPrivateYN,WaterfrontYN,GarageSpaces,PublicRemarks,SubdivisionName,AssociationYN,AssociationFee,NewConstructionYN,LotSizeAcres,OriginalListPrice';
const DAY_MS = 24 * 60 * 60 * 1000;

// Spin-off branding for alert templates: config.branding values with
// current Second Shore defaults (output unchanged until rebranded).
function brand(cfg) {
  const b = (cfg && cfg.branding) || (cfg && cfg.config && cfg.config.branding) || {};
  return {
    shortName: b.shortName || 'Second Shore',
    brokerageName: b.brokerageName || 'Second Shore Realty',
    phone: b.phone || '561-555-0155'
  };
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatPrice(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return '$' + Math.round(n).toLocaleString('en-US');
}

function odataEscape(value) {
  return String(value).replace(/'/g, "''");
}

function listingIdOf(listing) {
  if (!listing) return '';
  const id = listing.ListingId != null ? listing.ListingId : listing.ListingKey;
  return id == null ? '' : String(id);
}

function bedsBathsText(listing) {
  const parts = [];
  if (listing.BedroomsTotal != null && listing.BedroomsTotal !== '') {
    parts.push(String(listing.BedroomsTotal) + ' bd');
  }
  if (listing.BathroomsTotalInteger != null && listing.BathroomsTotalInteger !== '') {
    parts.push(String(listing.BathroomsTotalInteger) + ' ba');
  }
  if (listing.LivingArea != null && listing.LivingArea !== '') {
    const area = Number(listing.LivingArea);
    if (Number.isFinite(area)) parts.push(area.toLocaleString('en-US') + ' sqft');
  }
  return parts.join(' / ');
}

function listingLink(listing, criteria) {
  const city = (listing && listing.City) || (criteria && criteria.city) || '';
  if (city) return SITE_URL + '/?city=' + encodeURIComponent(city);
  return SITE_URL + '/';
}

// ---------------------------------------------------------------------------
// Spark RESO OData access
// ---------------------------------------------------------------------------

// Same 55+ gate as the site's own feed code (lib/age55.js).
function sparkGet(params) {
  return age55.guardedGet('Property', params, (resource, p) => sparkGetRaw(p));
}
function sparkGetRaw(params) {
  return new Promise((resolve, reject) => {
    const url = new URL(SPARK_BASE);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, String(value));
    }
    const req = https.get(
      url,
      {
        headers: {
          Authorization: 'Bearer ' + SPARK_ACCESS_TOKEN,
          Accept: 'application/json',
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode < 200 || res.statusCode >= 300) {
            const err = new Error(
              'Spark API request failed with HTTP ' + res.statusCode +
              (body ? ': ' + body.slice(0, 300) : '')
            );
            err.statusCode = res.statusCode;
            reject(err);
            return;
          }
          if (!body) {
            resolve({ value: [] });
            return;
          }
          try {
            resolve(JSON.parse(body));
          } catch (parseErr) {
            reject(new Error('Spark API returned invalid JSON: ' + parseErr.message));
          }
        });
      }
    );
    req.setTimeout(20000, () => {
      req.destroy(new Error('Spark API request timed out'));
    });
    req.on('error', (err) => reject(new Error('Spark API request failed: ' + err.message)));
  });
}

function resultListings(data) {
  if (!data) return [];
  const rows = Array.isArray(data.value) ? data.value : (Array.isArray(data) ? data : []);
  // Never alert on an out-of-county listing, a rental, or a home outside a
  // 55+ community, whatever the query returned.
  return rows.filter((r) => servedCounty(r.CountyOrParish) && !/lease|rental/i.test(r.PropertyType || '') && age55.is55(r));
}

// The communities a saved search names. New searches keep them as a list;
// older ones have a single name in `subdivision`.
function namesFor(criteria) {
  const list = Array.isArray(criteria.subdivisions) ? criteria.subdivisions.filter(Boolean) : [];
  return list.length ? list : (criteria.subdivision ? [String(criteria.subdivision)] : []);
}
function pickedFor(criteria) {
  const names = namesFor(criteria);
  return names.length ? age55.pickedCommunities(names, criteria.city) : null;
}

function buildFilter(criteria, withContains = true) {
  // Served counties and for-sale only, alerts included. The 55+ clause is
  // added by sparkGet.
  const clauses = ["StandardStatus eq 'Active'", COUNTY_CLAUSE, "PropertyType ne 'Residential Lease'"];
  // A saved search for named communities asks for every spelling and mailing
  // city on the checked list, as the search page does.
  const picked = pickedFor(criteria);
  if (picked) clauses.push(age55.pickedClause(picked, { withCity: !criteria.zip, withContains }));
  else if (criteria.city && !criteria.zip) clauses.push(cityClause(criteria.city));
  if (criteria.zip) {
    clauses.push("PostalCode eq '" + odataEscape(criteria.zip) + "'");
  }
  const minPrice = Number(criteria.minPrice);
  if (criteria.minPrice != null && criteria.minPrice !== '' && Number.isFinite(minPrice)) {
    clauses.push('ListPrice ge ' + minPrice);
  }
  const maxPrice = Number(criteria.maxPrice);
  if (criteria.maxPrice != null && criteria.maxPrice !== '' && Number.isFinite(maxPrice)) {
    clauses.push('ListPrice le ' + maxPrice);
  }
  const beds = Number(criteria.beds);
  if (criteria.beds != null && criteria.beds !== '' && Number.isFinite(beds)) {
    clauses.push('BedroomsTotal ge ' + beds);
  }
  return clauses.join(' and ');
}

// Post-filter alert candidates on the saved search's full criteria —
// the OData filter above narrows only by city/ZIP/price/beds, so without
// this step an emailed alert for an advanced search would be broader than
// the search page itself. All fields here are ones SELECT_FIELDS returns:
// LivingArea, YearBuilt, DaysOnMarket, PoolPrivateYN, WaterfrontYN,
// GarageSpaces, PublicRemarks, SubdivisionName, AssociationYN/Fee.
// Golf/gated have no dedicated feed field and are PublicRemarks text
// matches, exactly as in lib/spark.js FEATURE_FILTERS.
function applyAdvancedCriteria(rows, criteria) {
  let out = rows || [];
  const c = criteria || {};
  const names = namesFor(c), picked = pickedFor(c);
  if (picked) out = out.filter((r) => picked.includes(age55.communityFor(r.SubdivisionName, r.City)));
  else if (names.length) out = out.filter((r) => matchesSubdivisions(r.SubdivisionName, names) || (names.length === 1 && (r.SubdivisionName || '').toLowerCase().includes(names[0].toLowerCase())));
  if (c.type) out = out.filter((r) => (r.PropertyType || '') === c.type);
  if (c.baths && Number(c.baths) > 0) out = out.filter((r) => (r.BathroomsTotalInteger || 0) >= Number(c.baths));
  if (c.minSqft && Number(c.minSqft) > 0) out = out.filter((r) => (r.LivingArea || 0) >= Number(c.minSqft));
  if (c.minYearBuilt && Number(c.minYearBuilt) > 0) out = out.filter((r) => (r.YearBuilt || 0) >= Number(c.minYearBuilt));
  if (c.maxDom && Number(c.maxDom) > 0) out = out.filter((r) => r.DaysOnMarket != null && Number(r.DaysOnMarket) <= Number(c.maxDom));
  if (c.minLotAcres && Number(c.minLotAcres) > 0) out = out.filter((r) => r.LotSizeAcres != null && Number(r.LotSizeAcres) >= Number(c.minLotAcres));
  if (c.priceReduced === true || c.priceReduced === '1' || c.priceReduced === 'true') out = out.filter((r) => r.OriginalListPrice != null && Number(r.OriginalListPrice) > Number(r.ListPrice));
  const feats = String(c.features || '').split(',').map((f) => f.trim().toLowerCase().replace(/\s+/g, '')).filter(Boolean);
  for (const f of feats) {
    if (f === 'pool') out = out.filter((r) => r.PoolPrivateYN === true);
    else if (f === 'waterfront') out = out.filter((r) => r.WaterfrontYN === true);
    else if (f === 'garage') out = out.filter((r) => (r.GarageSpaces || 0) >= 1);
    else if (f === 'gated') out = out.filter((r) => /gated/i.test((r.PublicRemarks || '') + ' ' + (r.SubdivisionName || '')));
    else if (f === 'golf') out = out.filter((r) => /golf/i.test((r.PublicRemarks || '') + ' ' + (r.SubdivisionName || '')));
    else if (f === 'nohoa') out = out.filter((r) => r.AssociationYN === false || !(Number(r.AssociationFee) > 0));
    else if (f === 'hoa') out = out.filter((r) => r.AssociationYN === true || Number(r.AssociationFee) > 0);
    else if (f === 'newconstruction') out = out.filter((r) => r.NewConstructionYN === true || (r.YearBuilt && r.YearBuilt >= new Date().getFullYear() - 1));
  }
  const kw = String(c.keywords || '').trim().toLowerCase();
  if (kw) out = out.filter((r) => ((r.PublicRemarks || '') + ' ' + (r.SubdivisionName || '') + ' ' + (r.UnparsedAddress || '')).toLowerCase().includes(kw));
  return out;
}

async function queryByCriteria(criteria) {
  const baseParams = {
    $top: 100,
    $select: SELECT_FIELDS,
    $filter: buildFilter(criteria || {}),
  };
  try {
    const data = await sparkGet({ ...baseParams, $orderby: 'ModificationTimestamp desc' });
    return applyAdvancedCriteria(resultListings(data), criteria);
  } catch (err) {
    if (err && err.statusCode === 400) {
      // $orderby or contains() not accepted: retry with neither.
      const data = await sparkGet({ ...baseParams, $filter: buildFilter(criteria || {}, false) });
      return applyAdvancedCriteria(resultListings(data), criteria);
    }
    throw err;
  }
}

async function queryByIds(ids) {
  const listings = [];
  // Chunk the OR-filter so each request stays page-sized ($top <= 100).
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const filter = chunk
      .map((id) => "ListingId eq '" + odataEscape(id) + "'")
      .join(' or ');
    const data = await sparkGet({ $top: 100, $select: SELECT_FIELDS, $filter: filter });
    listings.push(...resultListings(data));
  }
  return listings;
}

// ---------------------------------------------------------------------------
// Due-date logic
// ---------------------------------------------------------------------------

// Alert sunsetting, in CINC's original ladder form, adapted honestly to
// what this site can observe: the site does not track email opens, so the
// engagement signal is the lead's own site activity (lastActiveAt / latest
// activity timestamp), not opens. A lead who returns to the site restores
// their chosen frequency automatically (CINC's auto-restore, on activity
// instead of on open). Ladder, by days since last site activity:
// Daily: <14d Daily, <60d Weekly, <120d Bi-weekly, <270d Monthly, else Off.
// Weekly: <60d Weekly, <120d Bi-weekly, <270d Monthly, else Off.
// Bi-weekly: <120d Bi-weekly, <270d Monthly, else Off.
// Monthly: <270d Monthly, else Off. Off stays Off. The portal still shows
// the lead's chosen frequency; the runner throttles it only while inactive.
function lastActivityMs(search, store) {
  const v = (store && store.visitors && search.visitorId) ? store.visitors[search.visitorId] : null;
  if (!v) return null;
  let t = 0;
  for (const cand of [v.lastActiveAt, v.createdAt]) {
    const ms = Date.parse(cand || '');
    if (Number.isFinite(ms)) t = Math.max(t, ms);
  }
  for (const a of (v.activity || [])) {
    const ms = Date.parse((a && a.ts) || '');
    if (Number.isFinite(ms)) t = Math.max(t, ms);
  }
  return t || null;
}

function sunsetFrequency(base, inactiveDays) {
  if (base === 'Off') return 'Off';
  if (inactiveDays == null) return base;
  if (base === 'Daily') {
    if (inactiveDays < 14) return 'Daily';
    if (inactiveDays < 60) return 'Weekly';
    if (inactiveDays < 120) return 'Bi-weekly';
    if (inactiveDays < 270) return 'Monthly';
    return 'Off';
  }
  if (base === 'Weekly') {
    if (inactiveDays < 60) return 'Weekly';
    if (inactiveDays < 120) return 'Bi-weekly';
    if (inactiveDays < 270) return 'Monthly';
    return 'Off';
  }
  if (base === 'Bi-weekly') {
    if (inactiveDays < 120) return 'Bi-weekly';
    if (inactiveDays < 270) return 'Monthly';
    return 'Off';
  }
  if (base === 'Monthly') return inactiveDays < 270 ? 'Monthly' : 'Off';
  return base;
}

function effectiveFrequency(search, store) {
  const base = search.frequency || (((store && store.config) || {}).email || {}).defaultFrequency || 'Daily';
  const last = lastActivityMs(search, store);
  if (last == null) return base;
  return sunsetFrequency(base, (Date.now() - last) / DAY_MS);
}

function isDue(search, store, now) {
  const frequency = effectiveFrequency(search, store);
  if (!search.lastSentAt) return true;
  const last = Date.parse(search.lastSentAt);
  if (!Number.isFinite(last)) return true;
  const age = now - last;
  if (frequency === 'Weekly') return age > 6.5 * DAY_MS;
  if (frequency === 'Bi-weekly') return age > 13.5 * DAY_MS;
  if (frequency === 'Monthly') return age > 29 * DAY_MS;
  // 'Daily' (and any other value) uses the daily cadence.
  return age > 20 * 60 * 60 * 1000;
}

function resolveLead(search, store) {
  const leads = (store && store.leads) || {};
  let lead = null;
  if (search.leadId && leads[search.leadId]) lead = leads[search.leadId];
  if (!lead && search.visitorId) {
    lead = Object.values(leads).find((l) => l && l.visitorId === search.visitorId) || null;
  }
  if (!lead || !lead.email) return null;
  return lead;
}

// ---------------------------------------------------------------------------
// Snapshot / diffing
// ---------------------------------------------------------------------------

function snapshotFromListings(listings) {
  const snapshot = {};
  for (const listing of listings) {
    const id = listingIdOf(listing);
    if (!id) continue;
    snapshot[id] = {
      price: Number(listing.ListPrice),
      status: listing.StandardStatus != null ? String(listing.StandardStatus) : '',
    };
  }
  return snapshot;
}

async function diffSearch(search, currentListings) {
  const oldSnapshot =
    search.snapshot && typeof search.snapshot === 'object' ? search.snapshot : {};
  const currentById = new Map();
  for (const listing of currentListings) {
    const id = listingIdOf(listing);
    if (id) currentById.set(id, listing);
  }

  const newListings = [];
  const priceChanges = [];
  for (const [id, listing] of currentById) {
    const old = oldSnapshot[id];
    if (!old) {
      newListings.push(listing);
    } else if (Number(old.price) !== Number(listing.ListPrice)) {
      priceChanges.push({
        listing,
        previousPrice: Number(old.price),
        price: Number(listing.ListPrice),
      });
    }
  }

  // Snapshot IDs that fell out of the current result set may have changed
  // status (or left the market entirely) — ask Spark about them directly.
  const missingIds = Object.keys(oldSnapshot).filter((id) => !currentById.has(id));
  const statusListings = missingIds.length ? await queryByIds(missingIds) : [];
  const statusById = new Map();
  for (const listing of statusListings) {
    const id = listingIdOf(listing);
    if (id) statusById.set(id, listing);
  }

  const statusChanges = [];
  for (const id of missingIds) {
    const old = oldSnapshot[id];
    const listing = statusById.get(id) || null;
    if (!listing) {
      statusChanges.push({
        id,
        listing: null,
        previousStatus: old.status != null ? String(old.status) : '',
        status: 'Off Market',
        previousPrice: Number(old.price),
      });
    } else {
      const status = listing.StandardStatus != null ? String(listing.StandardStatus) : '';
      if (status !== String(old.status != null ? old.status : '')) {
        statusChanges.push({
          id,
          listing,
          previousStatus: old.status != null ? String(old.status) : '',
          status,
          previousPrice: Number(old.price),
        });
      }
    }
  }

  const fullSnapshot = snapshotFromListings([...currentListings, ...statusListings]);
  return { newListings, priceChanges, statusChanges, fullSnapshot };
}

// ---------------------------------------------------------------------------
// Email rendering
// ---------------------------------------------------------------------------

function buildSubject(diff, cfg) {
  const parts = [];
  if (diff.newListings.length) {
    parts.push(diff.newListings.length + ' new');
  }
  if (diff.priceChanges.length) {
    parts.push(
      diff.priceChanges.length +
      ' price change' + (diff.priceChanges.length === 1 ? '' : 's')
    );
  }
  if (diff.statusChanges.length) {
    parts.push(
      diff.statusChanges.length +
      ' status change' + (diff.statusChanges.length === 1 ? '' : 's')
    );
  }
  return 'Your ' + brand(cfg).shortName + ' search alert: ' + parts.join(', ');
}

function rowData(listing, criteria, extra) {
  const address = (listing && listing.UnparsedAddress) || ('Listing ' + listingIdOf(listing));
  const city = (listing && listing.City) || (criteria && criteria.city) || '';
  const price = listing ? formatPrice(listing.ListPrice) : '';
  return {
    address,
    city,
    price,
    extra: extra || '',
    bedsBaths: listing ? bedsBathsText(listing) : '',
    link: listingLink(listing, criteria),
  };
}

function buildEmail(search, diff, store) {
  const criteria = search.criteria || {};
  const config = (store && store.config) || {};
  const footerText = (config.email && config.email.footer) || '';
  const unsubUrl = search.unsubToken
    ? SITE_URL + '/unsubscribe/' + encodeURIComponent(search.unsubToken)
    : '';

  const sections = [];
  if (diff.newListings.length) {
    sections.push({
      title: 'New homes matching your search',
      rows: diff.newListings.map((l) => rowData(l, criteria)),
    });
  }
  if (diff.priceChanges.length) {
    sections.push({
      title: 'Price changes',
      rows: diff.priceChanges.map((change) =>
        rowData(change.listing, criteria,
          'was ' + formatPrice(change.previousPrice) + ', now ' + formatPrice(change.price))
      ),
    });
  }
  if (diff.statusChanges.length) {
    sections.push({
      title: 'Status changes',
      rows: diff.statusChanges.map((change) => {
        const listing = change.listing || {
          ListingId: change.id,
          ListPrice: change.previousPrice,
        };
        return rowData(listing, criteria,
          'status: ' + (change.previousStatus || 'unknown') + ' -> ' + change.status);
      }),
    });
  }

  // --- HTML ---
  const htmlSections = sections.map((section) => {
    const rows = section.rows.map((row) => {
      const bits = [row.address];
      if (row.city) bits.push(row.city);
      if (row.price) bits.push(row.price);
      if (row.bedsBaths) bits.push(row.bedsBaths);
      if (row.extra) bits.push(row.extra);
      return (
        '<li style="margin:0 0 10px;">' +
        '<a href="' + escapeHtml(row.link) + '" style="color:#14505c;">' +
        escapeHtml(bits[0]) + '</a>' +
        (bits.length > 1 ? ' &mdash; ' + escapeHtml(bits.slice(1).join(' &middot; ')) : '') +
        '</li>'
      );
    }).join('\n');
    return (
      '<h2 style="font-size:17px;margin:22px 0 8px;">' + escapeHtml(section.title) + '</h2>' +
      '<ul style="padding-left:20px;margin:0;">' + rows + '</ul>'
    );
  }).join('\n');

  const html = [
    '<!DOCTYPE html>',
    '<html><body style="font-family:Arial,Helvetica,sans-serif;color:#222;max-width:640px;margin:0 auto;padding:16px;">',
    '<div style="border-bottom:3px solid #14505c;padding-bottom:10px;margin-bottom:6px;">',
    '<div style="font-size:22px;font-weight:bold;color:#14505c;">' + escapeHtml(brand(config).shortName) + ' Real Estate</div>',
    '<div style="font-size:13px;color:#555;">Your saved-search alert</div>',
    '</div>',
    htmlSections,
    '<hr style="border:none;border-top:1px solid #ddd;margin:26px 0 12px;">',
    footerText
      ? '<p style="font-size:13px;color:#444;">' +
        escapeHtml(footerText).replace(/\n/g, '<br>') + '</p>'
      : '',
    unsubUrl
      ? '<p style="font-size:12px;color:#777;">Don\'t want these alerts? ' +
        '<a href="' + escapeHtml(unsubUrl) + '" style="color:#14505c;">Unsubscribe</a></p>'
      : '',
    '</body></html>',
  ].filter(Boolean).join('\n');

  // --- Plain text ---
  const textSections = sections.map((section) => {
    const rows = section.rows.map((row) => {
      const bits = [row.address];
      if (row.city) bits.push(row.city);
      if (row.price) bits.push(row.price);
      if (row.bedsBaths) bits.push(row.bedsBaths);
      if (row.extra) bits.push(row.extra);
      return '- ' + bits.join(' - ') + '\n  ' + row.link;
    }).join('\n');
    return section.title + '\n' + rows;
  }).join('\n\n');

  const text = [
    brand(config).brokerageName,
    'Your saved-search alert',
    '',
    textSections,
    '',
    footerText || '',
    unsubUrl ? 'Unsubscribe: ' + unsubUrl : '',
  ].filter((line, i, arr) => line !== '' || (i > 0 && arr[i - 1] !== '')).join('\n');

  return { html, text };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  // Feature switches: saved-search alerts are OFF by
  // default. Check before the token/feed/SMTP so a turned-off runner
  // makes zero external calls. Email notifications are the master
  // email switch; both must be on before alerts can send. This also
  // pauses the monthly seller nurture below while alerts are off.
  const store = readStore() || {};
  const features = normalizeFeatures(((store.config || {}).features));
  if (!features.savedSearchAlerts || !features.emailNotifications) {
    return { checked: 0, sent: 0, sellerChecked: 0, sellerSent: 0, errors: 0, skipped: 'feature-off' };
  }
  if (!SPARK_ACCESS_TOKEN) {
    console.error('Error: SPARK_ACCESS_TOKEN is not set (environment or .env). Aborting.');
    if (require.main === module) process.exit(1);
    return { checked: 0, sent: 0, errors: 1, skipped: 'no-spark-token' };
  }

  const searches = Array.isArray(store.savedSearches) ? store.savedSearches : [];
  const config = store.config || {};
  const now = Date.now();

  let checked = 0;
  let sent = 0;
  let errors = 0;

  for (const search of searches) {
    checked++;
    try {
      if (!search || typeof search !== 'object') continue;
      if (search.unsubscribedAt) continue;
      if (effectiveFrequency(search, store) === 'Off') continue;

      const lead = resolveLead(search, store);
      if (!lead) continue; // no resolvable lead/email
      // Portal alert preference: the visitor's own
      // emailAlerts switch beats every per-search frequency.
      if (lead.alertPrefs && lead.alertPrefs.emailAlerts === false) continue;

      if (!isDue(search, store, now)) continue;

      const currentListings = await queryByCriteria(search.criteria || {});
      const diff = await diffSearch(search, currentListings);
      const changeCount =
        diff.newListings.length + diff.priceChanges.length + diff.statusChanges.length;

      if (changeCount === 0) {
        // Nothing to report: refresh the snapshot silently (real run only).
        if (!DRY_RUN) {
          search.snapshot = diff.fullSnapshot;
          writeStore(store);
        }
        continue;
      }

      const subject = buildSubject(diff, config);
      const counts =
        diff.newListings.length + ' new, ' +
        diff.priceChanges.length + ' price changes, ' +
        diff.statusChanges.length + ' status changes';

      if (DRY_RUN) {
        console.log(
          '[dry-run] Would send to ' + lead.email + ': "' + subject + '" (' + counts + ')'
        );
        continue;
      }

      const smtpCfg = config.smtp || {};
      if (!smtpCfg.host || !smtpCfg.fromEmail) {
        throw new Error('SMTP is not configured (config.smtp.host / fromEmail missing)');
      }
      const { html, text } = buildEmail(search, diff, store);
      await sendMail(smtpCfg, { to: lead.email, subject, html, text });

      search.snapshot = diff.fullSnapshot;
      search.lastSentAt = new Date().toISOString();
      writeStore(store);
      sent++;
      console.log('Sent alert to ' + lead.email + ': "' + subject + '" (' + counts + ')');
    } catch (err) {
      errors++;
      const id = search && search.id ? search.id : '(unknown)';
      console.error('Error processing saved search ' + id + ': ' + err.message);
    }
  }

  // ---- Monthly seller nurture (Standard monthly valuation / CINC
  // HomePulse monthly update, in this site's honest form) ----
  // For every seller-tagged lead with an email and a home-value inquiry,
  // at most once every 30 days: a short market-update email built ONLY
  // from that lead's last estimate, labelled as the last estimate with
  // its date — never presented as a fresh valuation — inviting a reply
  // for an updated valuation. No Spark comp fetch is invented here, and
  // no email is sent without SMTP configured.
  let sellerChecked = 0;
  let sellerSent = 0;
  try {
    const leads = Object.values(store.leads || {});
    for (const lead of leads) {
      if (!lead || !lead.email || !(lead.tags || []).includes('seller')) continue;
      const inq = (store.inquiries || []).filter((x) => x && x.type === 'home_value' && x.leadId === lead.id).sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || '')))[0];
      if (!inq) continue;
      sellerChecked++;
      if (lead.lastSellerReportAt && (now - Date.parse(lead.lastSellerReportAt)) < 30 * DAY_MS) continue;
      const first = (lead.name || '').split(' ')[0];
      const est = (inq.estimateLow && inq.estimateHigh) ? ('$' + Math.round(inq.estimateLow).toLocaleString('en-US') + ' – $' + Math.round(inq.estimateHigh).toLocaleString('en-US')) : 'your last estimate';
      const subject = 'Your home value update — ' + (inq.address || areaName());
      const text = [
        `Hi ${first || 'there'} — your monthly home-value update from ${brand(config).shortName}.`,
        '',
        `For ${inq.address || 'your home'}${inq.city ? ', ' + inq.city : ''}, your last estimate was ${est} (from ${String(inq.ts || '').slice(0, 10) || 'your earlier request'}).`,
        '',
        'This repeats the last estimate we have on file. It is not an appraisal or a new valuation. Reply if you want an agent to work up a current one from sales in your community.',
        '',
        `You can also call or text ${brand(config).phone}.`,
        '',
        '— ' + brand(config).brokerageName
      ].join('\n');
      if (DRY_RUN) { console.log('[dry-run] Would send seller monthly update to ' + lead.email + ': "' + subject + '"'); continue; }
      const smtpCfg = config.smtp || {};
      if (!smtpCfg.host || !smtpCfg.fromEmail) { console.error('Seller monthly update skipped for ' + lead.email + ': SMTP is not configured (config.smtp.host / fromEmail missing)'); errors++; continue; }
      await sendMail(smtpCfg, { to: lead.email, subject, text });
      lead.lastSellerReportAt = new Date().toISOString();
      writeStore(store);
      sellerSent++;
      console.log('Sent seller monthly update to ' + lead.email + ': "' + subject + '"');
    }
  } catch (err) {
    errors++;
    console.error('Error processing seller monthly updates: ' + err.message);
  }

  console.log(
    'Summary: ' + checked + ' searches checked, ' + sent + ' emails sent, ' +
    sellerChecked + ' seller leads checked, ' + sellerSent + ' seller monthly updates sent, ' +
    errors + ' errors' + (DRY_RUN ? ' (dry-run: no emails sent, store not modified)' : '') + '.'
  );
  if (errors > 0 && require.main === module) process.exitCode = 1;
  return { checked, sent, sellerChecked, sellerSent, errors };
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Fatal error: ' + err.message);
    process.exit(1);
  });
}

// In-process entry for the server.js hourly scheduler.
// Send logic unchanged; the scheduler only calls this when SMTP is
// configured, and isDue() enforces each search's cadence.
module.exports = { runAlerts: main, queryByCriteria, queryByIds };
