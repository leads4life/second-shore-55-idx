'use strict';
// Run: node scripts/test-seed-update.js
// A new site has no earlier text, so content/seed-fingerprints.json does
// not exist until scripts/seed-fingerprints.js is run after a correction.
// The checks below hand the updater a pretend "earlier release".
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { execFileSync } = require('child_process');
const { applySeedUpdates, seedContent, fp } = require('../lib/seed-update');
const root = path.join(__dirname, '..');

// Nothing recorded yet: nothing changes.
assert.strictEqual(applySeedUpdates(seedContent(), undefined, null).changed, 0, 'no record, no change');

// Two guides used to say something else, and one article is new.
const now = seedContent();
const [a, b] = now.communities.find((c) => c.slug === 'boynton-beach').subdivisions;
const post = now.blogPosts[0];
const known = { version: 1, newPosts: [post.slug], items: {
  [`c:boynton-beach/${a.slug}`]: { overview: [fp('Old text one.')] },
  [`c:boynton-beach/${b.slug}`]: { overview: [fp('Old text two.')] },
} };
const saved = seedContent();
const subs = saved.communities.find((c) => c.slug === 'boynton-beach').subdivisions;
subs[0].overview = 'Old text one.'; // never edited by the owner
subs[1].overview = 'My own words.'; // edited
saved.blogPosts = saved.blogPosts.slice(1);
const r = applySeedUpdates(saved, undefined, known);
assert.strictEqual(subs[0].overview, a.overview, 'untouched text is brought up to date');
assert.strictEqual(subs[1].overview, 'My own words.', 'edited text is left alone');
assert(saved.blogPosts.some((x) => x.slug === post.slug), 'a new article is added');
assert.strictEqual(r.changed, 2); assert.strictEqual(saved.seedContentVersion, 1);
// Once per version: an article the owner then deletes stays deleted.
saved.blogPosts = saved.blogPosts.filter((x) => x.slug !== post.slug);
assert.strictEqual(applySeedUpdates(saved, undefined, known).changed, 0, 'runs once per version');

// Through the real store file, saved leads survive the update.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seedup-'));
try {
  const out = execFileSync(process.execPath, ['-e', `
    const { mutate, readStore } = require('./lib/store'); const { applySeedUpdates } = require('./lib/seed-update');
    (async () => { await mutate((s) => { s.leads['keep-me'] = { id: 'keep-me', name: 'Test' }; });
      await mutate((s) => { applySeedUpdates(s, undefined, { version: 3, items: {}, newPosts: [] }); }); const s = readStore();
      console.log(JSON.stringify({ lead: !!s.leads['keep-me'], v: s.seedContentVersion })); })();`],
  { cwd: root, env: { ...process.env, DATA_DIR: dir } }).toString();
  assert.deepStrictEqual(JSON.parse(out.trim().split('\n').pop()), { lead: true, v: 3 });
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log('seed update: all checks passed');
