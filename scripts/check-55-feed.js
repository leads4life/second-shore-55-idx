#!/usr/bin/env node
'use strict';
/* Run this once with the live feed token, before anyone trusts the site:
     SPARK_ACCESS_TOKEN=... node scripts/check-55-feed.js
   It shows which 55+ field the feed offers, how listings are marked, how
   many homes the site will show, and a sample to check by eye. It reads
   a handful of small pages and changes nothing. */
const fs = require('node:fs');
const path = require('node:path');
try {
  for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* .env is optional */ }
if (!process.env.SPARK_ACCESS_TOKEN) { console.error('Set SPARK_ACCESS_TOKEN first.'); process.exit(1); }
const spark = require('../lib/spark');
const age55 = require('../lib/age55');
const { COUNTIES } = require('../lib/counties');
(async () => {
  const all = await spark.searchListingsPaged({ top: 24 });
  const mode = age55.describeMode();
  console.log('55+ field in the feed:', mode.field || '(none found)');
  console.log('How listings are filtered:', { text: 'by the HOPA field, plus our checked list for unverified ones', bool: 'by the senior community field', list: 'by our checked community list only' }[mode.kind]);
  if (mode.note) console.log('Note:', mode.note);
  console.log('\nHomes the site shows, all areas:', all.total);
  console.log('\nBy county. A zero means the feed spells the county another way (fix feedName in content/counties.json) or does not cover it:');
  for (const k of COUNTIES) {
    const count = await spark.countListings(`StandardStatus eq 'Active' and CountyOrParish eq '${k.feedName}' and PropertyType ne 'Residential Lease'`);
    console.log('  ' + k.name.padEnd(22), count === null ? '(no answer)' : count);
  }
  console.log('\nBy city:');
  for (const c of spark.MARKET_CITIES) {
    const r = await spark.searchListingsPaged({ city: c.name, top: 1 });
    console.log('  ' + c.name.padEnd(22), r.total);
  }
  console.log('\nFirst page. Check that every one is really in a 55+ community:');
  for (const r of all.rows) console.log(`  ${r.age55.padEnd(9)} ${String(r.mls).padEnd(14)} ${r.subdivision} | ${r.city}`);
  const odd = all.rows.filter((r) => r.age55 === 'verified' && !age55.onCheckedList(r.subdivision, r.city));
  if (odd.length) console.log('\nMarked verified in the MLS but not on our list (fine, but look them up):\n  ' + [...new Set(odd.map((r) => `${r.subdivision}, ${r.city}`))].join('\n  '));
})().catch((e) => { console.error('Feed check failed:', e.message); process.exit(1); });
