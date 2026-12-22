'use strict';
/*
 * Refresh the committed static-pages/ snapshot (Dec 19, 2026 — the owner wants
 * the pages born in GitHub where he can see them).
 *
 * The model, so the two copies can't quietly disagree in front of a visitor:
 * the server is always the authority. It regenerates DATA_DIR/static-pages
 * from the store on boot and on every admin save, and that's the only copy
 * it ever serves. The files this script writes into the repo are a labeled
 * snapshot for browsing, review, and backup. Nothing serves them, so a
 * stale snapshot can never show a visitor old guide copy.
 *
 * Run `npm run build` first, then this script, then commit static-pages/.
 * It generates from a fresh seeded store in a temp directory, which means
 * repo content and default configuration only — no local admin account,
 * leads, or secrets can leak into the snapshot. Admin edits made on the
 * live site reach visitors immediately through the server's own rebuild;
 * they reach this snapshot only when the underlying content is committed
 * and this script runs again.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'static-snapshot-store-'));

const { readStore } = require(path.join(ROOT, 'lib/store'));
const staticPages = require(path.join(ROOT, 'lib/static-pages'));
const spark = require(path.join(ROOT, 'lib/spark'));

// Read the disclaimer from server.js so the snapshot can't drift from what
// the server actually serves.
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const m = serverSrc.match(/const DEFAULT_DISCLAIMER = ("(?:[^"\\]|\\.)*");/);
if (!m) throw new Error('DEFAULT_DISCLAIMER not found in server.js');
const defaultDisclaimer = JSON.parse(m[1]);

staticPages.configure({
  siteUrl: (process.env.SITE_URL || 'https://www.secondshorerealty.example').replace(/\/+$/, ''),
  publicDir: path.join(ROOT, 'public'),
  dataDir: ROOT, // writes ROOT/static-pages
  markets: spark.MARKET_CITIES,
  defaultDisclaimer,
});
const out = staticPages.rebuild(readStore(), 'repo snapshot');
console.log(`static-pages snapshot: ${out.pages} pages (${out.guides} guides) in ${out.ms}ms -> ${path.join(ROOT, 'static-pages')}`);
