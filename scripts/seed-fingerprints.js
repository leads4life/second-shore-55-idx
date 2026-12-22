#!/usr/bin/env node
'use strict';
// Run after correcting files in content/: records what the text used to
// be, so sites with saved data can tell "never edited" from "edited".
//   node scripts/seed-fingerprints.js 19242ae
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { items, seedContent, fp, FIELDS } = require('../lib/seed-update');
const { sanitizeCmsDeep } = require('../lib/sanitize');
const root = path.join(__dirname, '..');
const out = path.join(root, 'content', 'seed-fingerprints.json');
const refs = process.argv.slice(2);
if (!refs.length) { console.error('usage: node scripts/seed-fingerprints.js <old git ref> [more refs]'); process.exit(1); }
const git = (ref, f) => execFileSync('git', ['show', `${ref}:${f}`], { cwd: root, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
const tryJson = (ref, f, fallback) => { try { return JSON.parse(git(ref, f)); } catch { return fallback; } };
function blogAt(ref) {
  const j = tryJson(ref, 'content/blog-posts.json', null);
  if (j) return j;
  // Before Dec 22, 2026 the posts were written inside lib/store.js.
  const src = git(ref, 'lib/store.js');
  const a = src.indexOf('blogPosts: [') + 'blogPosts: '.length;
  return JSON.parse(src.slice(a, src.indexOf('\n    ],', a)) + ']');
}
let prev = null;
try { prev = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { /* first run */ }
const known = prev || { version: 0, items: {}, newPosts: [] };
const now = seedContent();
const fresh = new Map(items(now).map(([k, , x]) => [k, x]));
for (const ref of refs) {
  const pages = tryJson(ref, 'content/pages.json', {});
  if (pages.home) pages.home.cards = tryJson(ref, 'content/home-cards.json', []);
  const old = { communities: tryJson(ref, 'content/communities-seed.json', []), pillPages: tryJson(ref, 'content/pills.json', []), pages, blogPosts: blogAt(ref) };
  // Saving anything in the back end runs every field through the
  // sanitizer, so remember that spelling of the old text as well.
  for (const variant of [old, sanitizeCmsDeep(structuredClone(old))]) {
    for (const [key, kind, x] of items(variant)) {
      const next = fresh.get(key); if (!next) continue;
      for (const f of FIELDS[kind]) {
        if (x[f] === undefined && next[f] === undefined) continue;
        const h = fp(x[f]); if (h === fp(next[f])) continue;
        const slot = ((known.items[key] = known.items[key] || {})[f] = known.items[key][f] || []);
        if (!slot.includes(h)) slot.push(h);
      }
    }
  }
  const had = new Set(old.blogPosts.map((b) => b.slug));
  for (const b of now.blogPosts) if (!had.has(b.slug) && !known.newPosts.includes(b.slug)) known.newPosts.push(b.slug);
}
known.version += 1;
fs.writeFileSync(out, JSON.stringify(known) + '\n');
console.log(`version ${known.version}: ${Object.keys(known.items).length} changed items, ${known.newPosts.length} new articles`);
