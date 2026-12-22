'use strict';
// Fixture tests: Dec 12, 2026 final-inspection bugs. No live feed calls.
// Usage: node scripts/test-final-inspection.js
const assert = require('node:assert');
const fs = require('node:fs'); const path = require('node:path');
const spark = require('../lib/spark');
const { excerpt } = require('../lib/text');

const raw = (over) => Object.assign({
  ListingKey: 'K1', ListingId: 'B26000001', UnparsedAddress: '505 Mansfield M',
  City: 'Boca Raton', PostalCode: '33434', ListPrice: 159000, SubdivisionName: 'Mansfield at Century Village',
  PropertyType: 'Residential', StandardStatus: 'Active', Media: [],
}, over);

(async () => {
  // 2. Pool: community-pool condo (PoolPrivateYN false) must match via
  // PoolFeatures and via remarks; "no pool" must not.
  const condo = spark.normalize(raw({ PoolPrivateYN: false, PoolFeatures: 'Community,Heated' }));
  assert.strictEqual(condo.pool, true, 'PoolFeatures community => pool');
  assert.deepStrictEqual(condo.poolFeatures, ['Community', 'Heated']);
  const condoArr = spark.normalize(raw({ PoolPrivateYN: false, PoolFeatures: ['Community'] }));
  assert.strictEqual(condoArr.pool, true, 'PoolFeatures array => pool');
  const none = spark.normalize(raw({ PoolPrivateYN: false, PoolFeatures: 'None', PublicRemarks: 'No pool. Quiet street.' }));
  assert.strictEqual(none.pool, false, 'PoolFeatures None => no pool');
  const remarksOnly = spark.normalize(raw({ PoolPrivateYN: false, PublicRemarks: 'Resort-style community pool and clubhouse.' }));
  const poolRows = spark.applyServerSide([condo, none, remarksOnly], { features: 'pool' });
  assert.strictEqual(poolRows.length, 2, 'pool filter matches features+remarks, excludes no-pool');
  const privatePool = spark.normalize(raw({ PoolPrivateYN: true }));
  assert.strictEqual(spark.applyServerSide([privatePool], { features: 'pool' }).length, 1, 'private pool still matches');

  // 3. Blank address fallback: city/ZIP/MLS#, never blank.
  const blank = spark.normalize(raw({ UnparsedAddress: '', City: 'Jupiter', PostalCode: '33458', ListingId: 'B26999999', SubdivisionName: '' }));
  assert.ok(blank.address.includes('Jupiter') && blank.address.includes('33458') && blank.address.includes('B26999999'),
    'blank address falls back to city/ZIP/MLS#: ' + blank.address);
  const blankSub = spark.normalize(raw({ UnparsedAddress: '  ', SubdivisionName: 'ABACOA' }));
  assert.ok(blankSub.address.length > 0 && /abacoa/i.test(blankSub.address), 'blank address uses subdivision');
  assert.strictEqual(spark.normalize(raw({})).address, '505 Mansfield M', 'real address untouched');

  // 4. Blog excerpt: word boundary + ellipsis, short text untouched.
  const body = 'word '.repeat(80).trim();
  const ex = excerpt(body, 220);
  assert.ok(ex.endsWith('…') && !ex.slice(0, -1).endsWith('wor'), 'excerpt word-boundary: ' + ex.slice(-12));
  assert.strictEqual(excerpt('short post', 220), 'short post');
  assert.ok(excerpt('a'.repeat(300), 220).endsWith('…'), 'single long word still ellipsized');

  // 1. Sold deep: parallel batches, deadline partial, 429 stop, dedupe.
  const mkPage = (skip, n, startDay) => Array.from({ length: n }, (_, i) => raw({
    ListingKey: 'S' + (skip + i), ListingId: 'B26' + (skip + i),
    ClosePrice: 100000 + i, CloseDate: new Date(Date.UTC(2026, 11, 12) - (startDay + i) * 864e5).toISOString().slice(0, 10),
    StandardStatus: 'Closed',
  }));
  // Coverage: window 90d, each page spans 100 days => first batch covers.
  let calls = 0; let maxConcurrent = 0; let inFlight = 0;
  const deep = await spark.searchSoldDeep({
    windowStart: Date.now() - 90 * 864e5, concurrency: 4,
    _fetchPage: async (skip, top) => {
      calls++; inFlight++; maxConcurrent = Math.max(maxConcurrent, inFlight);
      await new Promise((r) => setTimeout(r, 20)); inFlight--;
      return mkPage(skip, top, skip);
    },
  });
  assert.ok(maxConcurrent > 1, 'sold pages fetched in parallel, maxConcurrent=' + maxConcurrent);
  assert.strictEqual(deep.coverage.windowCovered, true, 'sold window covered');
  assert.ok(deep.rows.length >= 100, 'sold rows returned');
  // Mansfield correctness preserved through filterSoldRows on deep rows.
  const mansfield = spark.filterSoldRows([
    { subdivision: 'MANSFIELD AT CENTURY VILLAGE CONDO', soldDate: '2026-12-09', soldPrice: 68000, sqft: 800 },
    { subdivision: 'MANSFIELD AT CENTURY VILL', soldDate: '2026-11-30', soldPrice: 65000, sqft: 800 },
    { subdivision: 'MANSFIELD AT CENTURY VILLAGE CONDO', soldDate: '2026-10-13', soldPrice: 68000, sqft: 800 },
    { subdivision: 'MANSFIELD AT CENTURY VILLAGE CONDO', soldDate: '2026-09-28', soldPrice: 46000, sqft: 800 },
    { subdivision: 'MANSFIELD AT CENTURY VILLAGE CONDO', soldDate: '2026-09-25', soldPrice: 80000, sqft: 800 },
    { subdivision: 'DORSET AT CENTURY VILLAGE', soldDate: '2026-12-01', soldPrice: 85000, sqft: 800 },
  ], { subdivisions: ['Mansfield at Century Village'], days: 90, now: Date.parse('2026-12-12') });
  assert.strictEqual(mansfield.length, 5, 'Mansfield Boca 90d = 5');
  // Deadline: slow pages + tiny deadline => partial, capped, resolves.
  const slow = await spark.searchSoldDeep({
    windowStart: Date.now() - 365 * 864e5, concurrency: 2, deadlineMs: 1, maxPages: 20,
    _fetchPage: async (skip, top) => { await new Promise((r) => setTimeout(r, 30)); return mkPage(skip, top, 0); },
  });
  assert.ok(slow.rows.length > 0 && slow.capped, 'deadline returns partial capped rows');
  // 429: stop launching, return partial with error.
  let n429 = 0;
  const limited = await spark.searchSoldDeep({
    windowStart: Date.now() - 365 * 864e5, concurrency: 1, maxPages: 20,
    _fetchPage: async (skip, top) => {
      n429++;
      if (n429 > 1) { const e = new Error('Spark API 429'); e.statusCode = 429; throw e; }
      return mkPage(skip, top, 0);
    },
  });
  assert.strictEqual(n429, 2, '429 stops further page fetches');
  assert.ok(limited.rows.length === 100 && /429/.test(limited.error), '429 partial rows + error');
  // County-wide cap shape: maxPages respected.
  const cappedRun = await spark.searchSoldDeep({
    windowStart: Date.now() - 90 * 864e5, concurrency: 4, maxPages: 6,
    _fetchPage: async (skip, top) => mkPage(skip, top, 0),
  });
  assert.ok(cappedRun.pages <= 6, 'maxPages cap respected: ' + cappedRun.pages);

  // 5. Spacing: no JSX text/expression run-together patterns remain.
  for (const f of ['App.tsx', 'Pages.tsx', 'Joy.tsx']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'client', 'src', f), 'utf8');
    assert.ok(!/the \{BRAND\.shortName\} 24\/7/.test(src), f + ' CTA spacing');
    assert.ok(!/© ?2026 \{BRAND/.test(src), f + ' footer spacing');
    assert.ok(!/welcome to \{BRAND/.test(src), f + ' welcome spacing');
  }
  const app = fs.readFileSync(path.join(__dirname, '..', 'client', 'src', 'App.tsx'), 'utf8');
  assert.ok(app.includes('© ${new Date().getFullYear()} ${BRAND.brokerageName}'), 'footer template spacing');
  console.log('PASS final-inspection fixture (pool, blank address, excerpt, sold parallel/deadline/429/cap, Mansfield=5, spacing)');
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
