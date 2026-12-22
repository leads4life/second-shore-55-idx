'use strict';
// Fixture tests: subdivision roster/multi-select + city cascade.
// No live feed calls. Usage: node scripts/test-subdivisions.js
const assert = require('node:assert');
const fs = require('node:fs'); const path = require('node:path');
const subs = require('../lib/subdivisions');
const spark = require('../lib/spark');

(async () => {
  const seedData = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'content', 'communities-seed.json'), 'utf8'));
  const guideCount = seedData.reduce((n, c) => n + (c.subdivisions || []).length, 0);
  const roster = subs.seedRoster(seedData);
  const checked = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'content', 'age55-communities.json'), 'utf8')).communities;
  assert.strictEqual(guideCount, checked.length, 'one guide for each checked community');
  assert.ok(seedData.every((c) => c.subdivisions.length), 'no city without a 55+ community');
  assert.ok(roster.length >= guideCount - 5, 'seed roster >= guide count: ' + roster.length);
  for (const s of subs.CV_SECTIONS) assert.ok(roster.includes(subs.cvFeedName(s)), 'CV section ' + s);
  // Case-variant duplicates kept, caps block first per letter.
  const merged = subs.mergeRoster(['Abbott', 'Boca West'], ['ABBOTT', 'Abbott', 'Zebra']);
  assert.deepStrictEqual(merged, ['ABBOTT', 'Abbott', 'Boca West', 'Zebra']);
  // Exact-match OR: two selections, neither pulls the other's neighbours.
  const rows = [
    { subdivision: 'Mansfield at Century Village', soldDate: '2026-12-09', soldPrice: 68000, sqft: 800 },
    { subdivision: 'Dorset at Century Village', soldDate: '2026-12-10', soldPrice: 85000, sqft: 900 },
    { subdivision: 'Preston at Century Village', soldDate: '2026-12-09', soldPrice: 70000, sqft: 850 },
    { subdivision: 'Mansfield at Century Village North', soldDate: '2026-12-08', soldPrice: 60000, sqft: 700 },
  ];
  const two = spark.filterSoldRows(rows, { subdivisions: ['Mansfield at Century Village', 'Dorset at Century Village'] });
  assert.strictEqual(two.length, 2, 'OR of 2 exact subdivisions');
  // Live feed variants: ALL-CAPS + CONDO suffix and
  // truncation must match the roster name; a distinct longer name not.
  const feedRows = [
    { subdivision: 'MANSFIELD AT CENTURY VILLAGE CONDO', soldDate: '2026-12-09', soldPrice: 68000, sqft: 800 },
    { subdivision: 'MANSFIELD AT CENTURY VILL', soldDate: '2026-11-30', soldPrice: 65000, sqft: 800 },
    { subdivision: 'MANSFIELD AT CENTURY VILLAGE NORTH', soldDate: '2026-12-08', soldPrice: 60000, sqft: 700 },
    { subdivision: 'ABERDEEN', soldDate: '2026-12-01', soldPrice: 355000, sqft: 1500 },
  ];
  assert.strictEqual(spark.filterSoldRows(feedRows, { subdivisions: ['Mansfield at Century Village'] }).length, 2, 'feed caps/condo/truncation variants');
  assert.strictEqual(spark.filterSoldRows(feedRows, { subdivisions: ['Aberdeen'] }).length, 1, 'case-insensitive guide name');
  // Legacy keyword link still substring-matches.
  const legacy = spark.filterSoldRows(rows, { keyword: 'Mansfield' });
  assert.strictEqual(legacy.length, 2, 'legacy keyword Mansfield substring');
  // Roster page fetch: one page, distinct names, exhausted flag.
  const page = await spark.fetchSubdivisionRosterPage(0, async () => [
    { SubdivisionName: 'VALENCIA COVE', City: 'Boynton Beach' }, { SubdivisionName: 'Valencia Cove', City: 'Boynton Beach' }, { SubdivisionName: '', City: 'Boynton Beach' }, { SubdivisionName: 'Century Village', City: 'Boca Raton' }, { SubdivisionName: 'Boca West', City: 'Boca Raton' },
  ]);
  assert.deepStrictEqual(page.names, ['VALENCIA COVE', 'Valencia Cove', 'Century Village']);
  assert.strictEqual(page.exhausted, true);
  // 429 propagates so caller stops/back off.
  await assert.rejects(() => spark.fetchSubdivisionRosterPage(0, async () => { const e = new Error('Spark API 429'); e.statusCode = 429; throw e; }), /429/);
  // City-triggered cascade: listbox populates
  // only from the selected city. Pure logic imported from the client
  // module (Node type-stripping; no JSX in that file).
  const cascade = await import('../client/src/subdivisionCascade.ts');
  assert.deepStrictEqual(cascade.citySubdivisions(seedData, ''), [], 'no city = empty listbox');
  const boynton = cascade.citySubdivisions(seedData, 'Boynton Beach');
  assert.strictEqual(boynton.length, seedData.find((c) => c.slug === 'boynton-beach').subdivisions.length, 'Boynton Beach list = its guides');
  assert.ok(boynton.includes('Valencia Cove') && !boynton.includes('Mansfield at Century Village'), 'Boynton list is its own, no Boca leak');
  assert.deepStrictEqual(cascade.citySubdivisions(seedData, 'Jupiter'), [], 'a city with no checked community = empty list');
  // Topic pages and guides live on different routes. Both
  // lookups are route-scoped in App.tsx, so neither shadows the other.
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'client', 'src', 'App.tsx'), 'utf8');
  assert.ok(appSrc.includes("parts[0] === 'pill'") && appSrc.includes('(site.pillPages || []).find((p) => p.slug === parts[1])'), 'pill route resolves pillPages only');
  assert.ok(/parts\[0\] === 'community'/.test(appSrc), 'community route exists separately');
  const pills = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'content', 'pills.json'), 'utf8'));
  assert.strictEqual(new Set(pills.map((x) => x.slug)).size, pills.length, 'topic page addresses are unique');
  const boca = cascade.citySubdivisions(seedData, 'Boca Raton');
  const bocaGuide = seedData.find((c) => c.name === 'Boca Raton').subdivisions.length;
  assert.strictEqual(boca.length, bocaGuide + 16, 'Boca = guide + 16 CV sections: ' + boca.length);
  for (const s of subs.CV_SECTIONS) assert.ok(boca.includes(subs.cvFeedName(s)), 'Boca CV section ' + s);
  assert.ok(boca.includes('Century Village'), 'guide Century Village entry kept, deduped');
  assert.deepStrictEqual([...boca].sort((a, b) => a.localeCompare(b)), boca, 'Boca list sorted');
  assert.strictEqual(new Set(boca).size, boca.length, 'Boca list deduped');
  const wellington = cascade.citySubdivisions(seedData, 'wellington');
  assert.ok(wellington.length > 0 && !wellington.includes('Mansfield at Century Village'), 'city match case-insensitive, no CV leak');
  // Prune on city change: keep in-city, drop others; no city keeps all
  // (old links / hero typeahead picks stay removable).
  assert.deepStrictEqual(
    cascade.pruneSubdivisions(seedData, 'Boca Raton', ['Mansfield at Century Village', wellington[0]]),
    ['Mansfield at Century Village'], 'prune drops other-city selection');
  assert.deepStrictEqual(
    cascade.pruneSubdivisions(seedData, '', ['Mansfield at Century Village']),
    ['Mansfield at Century Village'], 'no city keeps selection');
  console.log(`PASS subdivisions fixture (guide ${guideCount}, seed roster ${roster.length}, OR exact, legacy keyword, roster page, 429 stop, city cascade Boca ${boca.length}, Boynton ${boynton.length})`);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
