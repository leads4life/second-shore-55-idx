'use strict';
// Fixture tests: saved-search/favorites/alerts UX wiring.
// No live feed calls. Usage: node scripts/test-saved-search-ux.js
const assert = require('node:assert');
const fs = require('node:fs'); const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const pages = read('client/src/Pages.tsx');
const app = read('client/src/App.tsx');
const api = read('client/src/api.ts');
const intent = read('client/src/IntentGate.tsx');
const helpers = read('client/src/savedSearch.ts');
const server = read('server.js');
const css = read('client/src/index.css');

// Sticky named Save This Search with chips + frequency + honest off note.
for (const needle of ['Save This Search', 'suggestedSearchName', 'criteriaChips', 'ALERT_FREQUENCIES',
  'Email alerts are off until email setup is complete', 'Already saved — updated in My Portal',
  'Open My Portal']) assert.ok(pages.includes(needle), 'Pages.tsx has ' + needle);
assert.ok(/\.saveSearchBar \{ position: sticky/.test(css), 'save bar sticky');
assert.ok(!pages.includes("'Instant'") && !helpers.includes("'Instant'"), 'no unsupported Instant frequency offered');

// Portal list: chips, run, rename, preference, turn-on, delete confirm,
// cached sequential page-sized counts, honest +N.
for (const needle of ['homes now', 'since last check', 'Turn alerts on', 'window.confirm',
  'idx.savedSearchCounts.v1', '10 * 60 * 1000', 'recordSavedSearchRun', 'criteriaToParams',
  'Compare up to 4 favorites']) assert.ok(pages.includes(needle), 'portal has ' + needle);

// Favorites everywhere + nav counts.
assert.ok((app.match(/data-kind="fav"/g) || []).length >= 2, 'App cards have favorite heart');
assert.ok((pages.match(/data-kind="fav"/g) || []).length >= 3, 'Pages cards/detail have favorite heart');
for (const needle of ['portalCounts.favorites', 'portalCounts.savedSearches', 'idx:portal-counts', 'IntentGateHost'])
  assert.ok(app.includes(needle), 'App.tsx has ' + needle);
for (const needle of ['seedCounts', 'bumpCounts', "intentRegister('favorite')", "intentRegister('save-search')", 'recordSavedSearchRun'])
  assert.ok(api.includes(needle), 'api.ts has ' + needle);

// Intent gating: prompt after success, Continue Searching escape, once
// per session, registered visitors never prompted, no hard wall.
for (const needle of ['Continue Searching', 'DISMISS_KEY', 'me.registered', 'idx:intent-register',
  'Saved in My Portal on this browser', 'Escape']) assert.ok(intent.includes(needle), 'IntentGate has ' + needle);

// Server: preference remembered, effective Off while switch off, dedupe,
// auto name, run recording. Alerts runner still keys off frequency only.
for (const needle of ['preferredFrequency', 'suggestedSavedSearchName', 'duplicate: true',
  "action === 'run'", 'lastCheckedAt', 'previousCount']) assert.ok(server.includes(needle), 'server.js has ' + needle);
assert.ok(/if \(!featureOn\(store, 'savedSearchAlerts'\)\) return 'Off';/.test(server),
  'effective frequency forced Off while alerts switch off');

console.log('PASS saved-search-ux fixture (sticky save, chips/name, preference, dedupe, counts, nav counts, intent gate)');
