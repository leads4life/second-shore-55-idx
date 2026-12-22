'use strict';
// A saved store keeps its own copy of every guide, page and article, so
// corrected seed text never reaches a site that already has data. This
// brings it across once per content version, and only where the saved
// text is still exactly what an earlier release shipped. Anything the
// owner has edited has a different fingerprint and is left alone.
//
// content/seed-fingerprints.json is written by
//   node scripts/seed-fingerprints.js <old git ref> [more refs]
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CONTENT = path.join(__dirname, '..', 'content');
const read = (f, fallback) => { try { return JSON.parse(fs.readFileSync(path.join(CONTENT, f), 'utf8')); } catch { return fallback; } };
const fp = (v) => crypto.createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v === undefined ? null : v)).digest('hex').slice(0, 16);

const FIELDS = {
  guide: ['intro', 'overview', 'faq', 'neighborhoodsHtml', 'hoaNote'],
  pill: ['title', 'intro', 'overview', 'faq'],
  page: ['title', 'description', 'bodyHtml', 'welcomeHtml', 'heroSub'],
  card: ['text'],
  blog: ['title', 'category', 'body'],
};
// One flat list of [key, kind, item] for a store-shaped object.
function items(s) {
  const out = [];
  for (const c of s.communities || []) {
    out.push([`c:${c.slug}`, 'guide', c]);
    for (const x of c.subdivisions || []) out.push([`c:${c.slug}/${x.slug}`, 'guide', x]);
  }
  for (const p of s.pillPages || []) out.push([`p:${p.slug}`, 'pill', p]);
  for (const [k, p] of Object.entries(s.pages || {})) if (p && typeof p === 'object') out.push([`g:${k}`, 'page', p]);
  for (const h of (s.pages && s.pages.home && s.pages.home.cards) || []) out.push([`h:${h.title}`, 'card', h]);
  for (const b of s.blogPosts || []) out.push([`b:${b.slug}`, 'blog', b]);
  return out;
}
function seedContent() {
  const pages = read('pages.json', {});
  if (pages.home) pages.home = { ...pages.home, cards: read('home-cards.json', []) };
  return { communities: read('communities-seed.json', []), pillPages: read('pills.json', []), pages, blogPosts: read('blog-posts.json', []) };
}

function applySeedUpdates(store, now = new Date().toISOString(), known = read('seed-fingerprints.json', null)) {
  if (!known || !(known.version > (Number(store.seedContentVersion) || 0))) return { changed: 0, version: store.seedContentVersion || 0 };
  const seed = seedContent();
  const fresh = new Map(items(seed).map(([k, , x]) => [k, x]));
  let changed = 0; let kept = 0;
  for (const [key, kind, item] of items(store)) {
    const olds = known.items[key]; const next = fresh.get(key);
    if (!olds || !next) continue;
    const moved = new Set();
    for (const f of FIELDS[kind]) {
      if (!olds[f]) continue;
      if (fp(item[f]) === fp(next[f])) continue;
      if (!olds[f].includes(fp(item[f]))) { kept++; continue; }
      if (next[f] === undefined) delete item[f]; else item[f] = structuredClone(next[f]);
      moved.add(f);
    }
    if (!moved.size) continue;
    changed++;
    if (kind === 'guide') {
      // Guides held back for thin text open up only when the fuller text
      // is the text they now carry.
      if (item.noindex === true && next.noindex !== true && fp(item.overview) === fp(next.overview)) delete item.noindex;
      if (moved.has('hoaNote') && !item.hoaKind && next.hoaKind) item.hoaKind = next.hoaKind;
    }
    if (kind === 'blog' && moved.has('body') && next.published === false && next.redirectTo) { item.published = false; item.redirectTo = next.redirectTo; }
    if (kind !== 'page' && kind !== 'card') item.updatedAt = now;
  }
  // Folded articles whose own text didn't change still need folding.
  const have = new Map((store.blogPosts || []).map((b) => [b.slug, b]));
  for (const b of seed.blogPosts) {
    const cur = have.get(b.slug);
    if (!cur) { if (!known.items[`b:${b.slug}`] && (known.newPosts || []).includes(b.slug)) { (store.blogPosts = store.blogPosts || []).push(structuredClone(b)); changed++; } continue; }
    if (b.redirectTo && b.published === false && cur.published !== false && !cur.redirectTo && fp(cur.body) === fp(b.body) && fp(cur.title) === fp(b.title)) { cur.published = false; cur.redirectTo = b.redirectTo; changed++; }
  }
  store.seedContentVersion = known.version;
  return { changed, kept, version: known.version };
}
module.exports = { applySeedUpdates, items, seedContent, fp, FIELDS };
