'use strict';
/* Sample-listings mode: when the dashboard switch is ON, the public feeds
   serve from a stored snapshot (captured by ONE manual dashboard action —
   "Refresh snapshot") instead of the live Spark feed. Builds and audits run
   in this mode so verification never hammers the feed. The delivered site
   ships with the switch OFF (live feed). */
const spark = require('./spark');
const subdivisionsLib = require('./subdivisions');
const age55 = require('./age55');
const { cityKey } = require('./counties');

/* Filter + sort + paginate normalized snapshot rows with the same semantics
   as the live search in lib/spark.js. */
function querySnapshot(rows, opts = {}) {
  const sort = opts.sort || spark.DEFAULT_SORT;
  let out = (rows || []).slice();
  out = out.filter((r) => (r.status || 'Active') === 'Active');
  out = out.filter((r) => !spark.isLease(r)); // for-sale only, even in a stale snapshot
  out = out.filter((r) => spark.servedCounty(r.county)); // served counties only
  out = out.filter(spark.is55); // 55+ communities only, even in a stale snapshot
  const selSubs = Array.isArray(opts.subdivisions) && opts.subdivisions.length ? opts.subdivisions : (opts.subdivision ? [opts.subdivision] : []);
  const picked = selSubs.length ? age55.pickedCommunities(selSubs, opts.city) : null;
  if (opts.zip && /^\d{5}$/.test(opts.zip)) out = out.filter((r) => r.zip === opts.zip);
  else if (opts.city && !picked) out = out.filter((r) => cityKey(r.city) === cityKey(opts.city));
  if (picked) out = out.filter((r) => picked.includes(age55.communityFor(r.subdivision, r.city)));
  else if (selSubs.length) {
    // Exact-match OR (Standard); legacy guide-name containment
    // kept only for a single selection, as before.
    out = out.filter((r) => subdivisionsLib.matchesSubdivisions(r.subdivision, selSubs)
      || (selSubs.length === 1 && (r.subdivision || '').toLowerCase().includes(String(selSubs[0]).toLowerCase())));
  }
  if (opts.type) out = out.filter((r) => (r.type || '') === opts.type);
  if (opts.minPrice) out = out.filter((r) => r.price >= Number(opts.minPrice));
  if (opts.maxPrice) out = out.filter((r) => r.price <= Number(opts.maxPrice));
  if (opts.beds) out = out.filter((r) => (r.beds || 0) >= Number(opts.beds));
  out = spark.applyServerSide(out, opts);
  spark.sortRowsInMemory(out, sort);
  const top = Math.max(1, Math.min(Number(opts.top) || spark.FEED_PAGE_SIZE, 500));
  const skip = Math.max(0, Number(opts.skip) || 0);
  return { rows: out.slice(skip, skip + top), total: out.length };
}

function featuredFromSnapshot(rows) {
  const out = (rows || []).filter((r) => !spark.isLease(r) && spark.servedCounty(r.county) && spark.is55(r));
  spark.sortRowsInMemory(out, 'newest');
  return out.slice(0, spark.FEED_PAGE_SIZE);
}

function listingFromSnapshot(rows, key) {
  const r = (rows || []).find((x) => x.key === key) || null;
  return r && !spark.isLease(r) && spark.is55(r) ? r : null; // no rentals, 55+ only
}

module.exports = { querySnapshot, featuredFromSnapshot, listingFromSnapshot };
