'use strict';
/*
 * Dec 20, 2026 audit batches 7 and friends: market math honesty, one CMS
 * source, privacy/terms from real data flows, /markets, titles and
 * descriptions, agent noindex.
 *
 * No network and no Spark call anywhere. The feed is a fixture that
 * answers $count, $skip, and $orderby the way OData does over a known
 * set, which is the only way to prove a median is the middle of the whole
 * city rather than the middle of the cheapest hundred. A second fixture
 * refuses DaysOnMarket filtering, because this feed only filters reliably
 * on a subset of fields and the labelled sample has to work when it does.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const spark = require(path.join(ROOT, 'lib/spark'));
const sp = require(path.join(ROOT, 'lib/static-pages'));
const cms = require(path.join(ROOT, 'lib/cms-render'));
const { marketMethodology, daysOnMarketLabel } = require(path.join(ROOT, 'lib/market-methodology'));
const { migrateUntouchedSeedPages, FEATURE_DEFAULTS } = require(path.join(ROOT, 'lib/store'));
const { sanitizeCmsDeep } = require(path.join(ROOT, 'lib/sanitize'));

let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ok — ${name}`); }
async function acheck(name, fn) { await fn(); passed++; console.log(`  ok — ${name}`); }

// 401 homes, $100k..$2.1M, plus records search excludes. The true median
// is home 201; the old fallback would have printed home 50.
function fixtureRows() {
  const rows = [];
  for (let i = 0; i < 401; i++) {
    rows.push({
      ListingId: `L${i}`, ListingKey: `K${String(i).padStart(4, '0')}`,
      ListPrice: 100000 + i * 5000, DaysOnMarket: i % 97,
      PropertyType: 'Residential', StandardStatus: 'Active', City: 'Boca Raton',
      ModificationTimestamp: new Date(Date.now() - i * 3600000).toISOString(),
      ListingContractDate: new Date(Date.now() - (i < 12 ? 2 : 40) * 864e5).toISOString(),
    });
  }
  rows.push({ ListingId: 'LAND', ListingKey: 'K9000', ListPrice: 50000, DaysOnMarket: 300, PropertyType: 'Land', StandardStatus: 'Active', City: 'Boca Raton', ModificationTimestamp: new Date().toISOString(), ListingContractDate: new Date().toISOString() });
  rows.push({ ListingId: 'LEASE', ListingKey: 'K9001', ListPrice: 3000, DaysOnMarket: 5, PropertyType: 'Residential Lease', StandardStatus: 'Active', City: 'Boca Raton', ModificationTimestamp: new Date().toISOString(), ListingContractDate: new Date().toISOString() });
  rows.push({ ListingId: 'NOMINAL', ListingKey: 'K9002', ListPrice: 27, DaysOnMarket: 5, PropertyType: 'Residential', StandardStatus: 'Active', City: 'Boca Raton', ModificationTimestamp: new Date().toISOString(), ListingContractDate: new Date().toISOString() });
  return rows;
}
function makeFeed(rows, opts = {}) {
  const calls = [];
  const get = async (resource, params) => {
    calls.push({ resource, ...params });
    const f = params.$filter || '';
    if (opts.rejectDom && /DaysOnMarket ge/.test(f)) { const e = new Error('Spark API 400'); e.statusCode = 400; throw e; }
    if (opts.noCount && params.$count) return { value: rows.slice(0, 1) };
    let out = rows.filter((r) => {
      for (const m of f.matchAll(/PropertyType ne '([^']+)'/g)) if (r.PropertyType === m[1]) return false;
      const floor = f.match(/ListPrice ge (\d+)/); if (floor && r.ListPrice < Number(floor[1])) return false;
      const city = f.match(/City eq '([^']+)'/); if (city && r.City !== city[1]) return false;
      if (/DaysOnMarket ge 0/.test(f) && !(r.DaysOnMarket >= 0)) return false;
      const since = f.match(/(ListingContractDate|OnMarketDate) ge ([^ ]+)/);
      if (since) { const v = r[since[1]]; if (!v || Date.parse(v) < Date.parse(since[2])) return false; }
      return r.StandardStatus === 'Active';
    });
    const total = out.length;
    const order = (params.$orderby || '').split(',')[0].trim();
    if (order) {
      const [field, dir] = order.split(/\s+/);
      out = out.slice().sort((a, b) => (a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : String(a.ListingKey).localeCompare(String(b.ListingKey))) * (dir === 'desc' ? -1 : 1));
    }
    const skip = Number(params.$skip || 0); const top = Number(params.$top || 100);
    const value = out.slice(skip, skip + top);
    return params.$count ? { '@odata.count': total, value } : { value };
  };
  return { get, calls };
}

(async () => {
  console.log('Market math — fixture feed, no network');
  const rows = fixtureRows();
  const feed = makeFeed(rows);
  const stats = await spark.marketStats('Boca Raton', feed.get);
  await acheck('count reconciles with search: land, lease and nominal records are out', async () => {
    assert.strictEqual(stats.activeCount, 401);
    const searchFilter = spark.buildFilters({ city: 'Boca Raton' }).join(' and ');
    assert.ok(feed.calls.every((c) => (c.$filter || '').startsWith(searchFilter)),
      'every market query starts from search\'s own filter');
  });
  await acheck('median price is the middle of the city, not of the cheapest hundred', async () => {
    assert.strictEqual(stats.medianPrice, 100000 + 200 * 5000);
    assert.notStrictEqual(stats.medianPrice, 100000 + 49 * 5000, 'the old fallback answer');
    assert.ok(feed.calls.every((c) => Number(c.$top || 0) <= 50), 'page-sized throughout');
    assert.ok(feed.calls.length <= 8, `${feed.calls.length} requests for a whole report`);
  });
  await acheck('days on market is an exact median when the feed allows it', async () => {
    const doms = rows.slice(0, 401).map((r) => r.DaysOnMarket).sort((a, b) => a - b);
    assert.strictEqual(stats.medianDaysOnMarket, doms[200]);
    assert.strictEqual(stats.daysOnMarketBasis, 'all');
    assert.strictEqual(stats.newLast7Days, 12);
    assert.ok(!('avgDaysOnMarket' in stats), 'the biased average is gone from the API');
  });
  await acheck('a feed that refuses DaysOnMarket gets a labelled sample', async () => {
    const f2 = makeFeed(rows, { rejectDom: true });
    const s2 = await spark.marketStats('Boca Raton', f2.get);
    assert.strictEqual(s2.daysOnMarketBasis, 'recent50');
    assert.strictEqual(s2.daysOnMarketSample, 50);
    assert.strictEqual(daysOnMarketLabel(s2.daysOnMarketBasis, s2.daysOnMarketSample),
      'Middle days on market (50 most recently updated homes)');
    assert.strictEqual(s2.medianPrice, 1100000, 'the price median is unaffected');
  });
  await acheck('no count means a dash, never a sample wearing a median label', async () => {
    const f3 = makeFeed(rows, { noCount: true });
    const s3 = await spark.marketStats('Boca Raton', f3.get);
    assert.strictEqual(s3.medianPrice, null);
    assert.strictEqual(s3.activeCount, null);
    assert.strictEqual(s3.medianDaysOnMarket, null);
    assert.ok(!f3.calls.some((c) => c.$top === '100'), 'no cheapest-hundred fetch exists anymore');
  });
  await acheck('even counts average both middle rows, and one row back is not a median', async () => {
    const even = makeFeed(rows.slice(0, 400));
    const s = await spark.marketStats('Boca Raton', even.get);
    assert.strictEqual(s.medianPrice, (100000 + 199 * 5000 + 100000 + 200 * 5000) / 2);
    assert.strictEqual(await spark.medianOf('x', 'ListPrice', 400, async () => ({ value: [{ ListPrice: 5 }] })), null);
  });
  check('methodology names the filter, the sample risk, and who did the math', () => {
    const m = marketMethodology('Example Realty LLC');
    assert.ok(m.filters.includes('55+') && m.filters.includes('Rentals, land and commercial property are never included'));
    assert.ok(m.stats.find((x) => x.key === 'daysOnMarket').method.includes('50 homes updated most recently'));
    assert.ok(m.attribution.includes('Example Realty LLC worked out these figures'));
    assert.ok(m.attribution.includes('BeachesMLS has not checked'));
    assert.ok(m.caveats.some((c) => c.includes('asking prices')));
    assert.strictEqual(FEATURE_DEFAULTS.marketDerivatives, true);
  });

  console.log('CMS — one copy, placeholders, migration');
  const pages = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/pages.json'), 'utf8'));
  const vars = cms.cmsVars({ branding: { shortName: 'Example Realty', brokerageName: 'Example Realty LLC', brokerName: 'A Broker', phone: '555-010-0100', licenceLine: 'FL Broker Lic. #BK0000000', yearsExperience: 0 } }, 'https://example.test');
  check('placeholders resolve from configuration and unknown ones stay visible', () => {
    assert.strictEqual(vars.siteHost, 'example.test');
    assert.strictEqual(vars.phoneTel, 'tel:+15550100100');
    assert.strictEqual(cms.fillPlaceholders('<p>{{phone}} {{phnoe}}</p>', vars), '<p>555-010-0100 {{phnoe}}</p>');
    assert.strictEqual(cms.fillPlaceholders('{{brokerageName}}', { brokerageName: 'A <b> Co' }), 'A &lt;b&gt; Co');
  });
  check('the seed carries no phone, licence, domain, stars, or second years claim', () => {
    const all = JSON.stringify(pages);
    for (const bad of ['561-555-0155', 'Second Shore', '★', 'testimonial', 'our clients say', 'award']) {
      assert.ok(!all.includes(bad), `seed still contains ${bad}`);
    }
    assert.ok(!/\d+\+? years (of )?(successful |sales )*experience|yearsExperience/i.test(all), 'a made-up firm claims no years in business');
    assert.ok(!('testimonials' in pages), 'and has no reviews');
    assert.ok(/demonstration site/i.test(pages.ourCompany.bodyHtml) && /demonstration/i.test(pages.terms.bodyHtml), 'the site says it is a demonstration');
  });
  check('privacy and terms describe the site that exists', () => {
    const priv = pages.privacy.bodyHtml; const terms = pages.terms.bodyHtml;
    for (const needle of ['sets a cookie', 'saved searches', 'scrambled form', 'unsubscribe', 'STOP', 'export records', 'automatic deletion date', '{{siteHost}}', 'Effective']) {
      assert.ok(priv.includes(needle), `privacy missing: ${needle}`);
    }
    for (const needle of ['BeachesMLS', 'appraisal', 'demonstration', 'fair housing', '{{siteHost}}', 'Effective']) {
      assert.ok(terms.includes(needle), `terms missing: ${needle}`);
    }
    assert.strictEqual(pages.terms.title, 'Terms of Use', 'title matches the footer');
    assert.ok(!priv.includes('demographic information about you from log files') || priv.includes("don't gather demographic"));
  });
  check('slots position widgets and a dropped slot still gets its form', () => {
    assert.deepStrictEqual(cms.slotNames(pages.selling.bodyHtml), ['seller-valuation']);
    assert.strictEqual(cms.fillSlots('<p>x</p>', { 'contact-form': '<form></form>' }, ['contact-form']), '<p>x</p><form></form>');
    assert.strictEqual(cms.fillSlots('<div data-cms-slot="nope"></div>', {}), '');
    const clean = sanitizeCmsDeep({ home: { welcomeHtml: '<p onclick="x()">Hi</p><script>bad()</script>' }, selling: { bodyHtml: pages.selling.bodyHtml } });
    assert.ok(!clean.home.welcomeHtml.includes('onclick') && !clean.home.welcomeHtml.includes('script'));
    assert.ok(clean.selling.bodyHtml.includes('data-cms-slot="seller-valuation"'), 'slots survive the sanitizer');
  });
  check('migration replaces untouched seed pages and keeps admin edits word for word', () => {
    const { OLD_SEED_PAGES: table } = require(path.join(ROOT, 'lib/store'));
    const keep = table.privacy;
    table.privacy = crypto.createHash('sha256').update('<p>old generator privacy</p>').digest('hex');
    const store = { pages: {
      buying: { title: 'Buying', bodyHtml: '<p>the owner edited this himself.</p>' },
      home: { heroHeadline: 'Homes', heroSub: 'the owner\'s own hero line.' },
      privacy: { title: 'Privacy Policy', bodyHtml: '<p>old generator privacy</p>' },
    } };
    migrateUntouchedSeedPages(store);
    assert.strictEqual(store.pages.buying.bodyHtml, '<p>the owner edited this himself.</p>');
    assert.strictEqual(store.pages.home.heroSub, 'the owner\'s own hero line.');
    assert.ok(store.pages.home.welcomeHtml.includes('only 55+ homes'), 'the new field is filled in');
    assert.ok(store.pages.privacy.bodyHtml.includes('sets a cookie'), 'an untouched seed page is replaced wholesale');
    assert.ok(store.pages.privacy.description, 'including its description');
    if (keep === undefined) delete table.privacy; else table.privacy = keep;
  });

  console.log('Static files — markets hub, CMS, titles, agents');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-cms-'));
  const store = {
    communities: JSON.parse(fs.readFileSync(path.join(ROOT, 'content/communities-seed.json'), 'utf8')),
    pillPages: JSON.parse(fs.readFileSync(path.join(ROOT, 'content/pills.json'), 'utf8')),
    pages, blogPosts: [],
    config: {
      branding: { navLogo: '', shortName: 'Second Shore', phone: '561-555-0155', brokerageName: 'Second Shore Realty', licenceLine: 'Demo site. Florida license numbers go here.', brokerName: '', yearsExperience: 0, images: { hero: '/assets/hero-second-shore.webp' } },
      social: {}, site: { idxDisclaimer: '', gateViews: 2 }, features: {},
      distribution: { agents: [{ name: 'A Agent', email: 'a@example.com', active: true }] },
    },
  };
  sp.configure({ siteUrl: 'https://example.test', demo: false, publicDir: path.join(ROOT, 'public'), dataDir: dir, markets: spark.MARKET_CITIES, defaultDisclaimer: 'IDX TEST.' });
  sp.rebuild(store, 'test');
  const read = (route) => fs.readFileSync(path.join(dir, 'static-pages', route === '/' ? 'index.html' : path.join(...route.split('/').filter(Boolean), 'index.html')), 'utf8');
  const files = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name === 'index.html') files.push([p, fs.readFileSync(p, 'utf8')]); } })(path.join(dir, 'static-pages'));

  check('/markets explains the eight cities and carries the whole method', () => {
    const h = read('/markets');
    assert.ok(h.includes('<h1>55+ Market Reports'));
    assert.ok(h.includes('Where these numbers come from') && h.includes('Which homes are counted'));
    assert.ok(h.includes('"@type":"ItemList"'));
    assert.ok(!h.includes('name="robots" content="noindex"'), 'substantive hub, so it stays indexed');
    const words = h.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
    assert.ok(words > 700, `${words} words, was 88`);
  });
  check('every market report shows the method and no baked number', () => {
    for (const m of spark.MARKET_CITIES) {
      const h = read(`/market/${m.slug}`);
      assert.ok(h.includes('Middle days on market') && !h.includes('Average days on market'), m.slug);
      assert.ok(h.includes('Listed in the past 7 days'), m.slug);
      assert.ok(h.includes('Second Shore Realty worked out these figures'), m.slug);
      assert.ok(!/\$\d{2,3},\d{3}/.test(h), `${m.slug} baked a price`);
    }
  });
  check('the derivatives switch takes calculated numbers off the static pages too', () => {
    store.config.features = { marketDerivatives: false };
    sp.rebuild(store, 'derivatives off');
    const h = read('/market/wellington');
    assert.ok(!h.includes('<strong>Middle asking price</strong>'));
    assert.ok(h.includes('are switched off for now'));
    assert.ok(h.includes('<strong>Active 55+ listings</strong>'), 'counts stay');
    store.config.features = {};
    sp.rebuild(store, 'derivatives on');
  });
  check('CMS pages carry the store copy, the forms, and one years number', () => {
    const buying = read('/page/buying'); const selling = read('/page/selling');
    const company = read('/page/ourCompany');
    const contact = read('/page/contact'); const home = read('/');
    assert.ok(buying.includes('The order that saves time') && buying.includes('Can I buy if my spouse is under 55?'));
    assert.ok(selling.includes('What the estimate on this page does') && selling.includes('action="/api/seller/submit"'));
    assert.ok(company.includes('How a community gets on the list'));
    assert.strictEqual(sp.routeFile('/page/testimonials'), null, 'no reviews page');
    assert.ok(contact.includes('/page/privacy'));
    assert.ok(home.includes('One search, only 55+ homes'));
    for (const [name, h] of [['buying', buying], ['selling', selling], ['company', company], ['home', home]]) {
      assert.ok(!/\d+\+? years (of )?experience/i.test(h), `${name} claims years in business`);
      assert.ok(!h.includes('{{'), `${name} leaked a placeholder`);
    }
  });
  check('privacy names the configured domain, and a cutover moves it', () => {
    assert.ok(read('/page/privacy').includes('example.test'));
    sp.configure({ siteUrl: 'https://new-domain.example', demo: false, publicDir: path.join(ROOT, 'public'), dataDir: dir, markets: spark.MARKET_CITIES, defaultDisclaimer: 'IDX TEST.' });
    sp.rebuild(store, 'cutover');
    assert.ok(read('/page/privacy').includes('new-domain.example'));
    sp.configure({ siteUrl: 'https://example.test', demo: false, publicDir: path.join(ROOT, 'public'), dataDir: dir, markets: spark.MARKET_CITIES, defaultDisclaimer: 'IDX TEST.' });
    sp.rebuild(store, 'back');
  });
  check('titles fit and descriptions are whole sentences', () => {
    const unesc = (x) => x.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    const titles = files.map(([, h]) => unesc(h.match(/<title>([\s\S]*?)<\/title>/)[1]));
    const descs = files.map(([, h]) => unesc(h.match(/name="description" content="([^"]*)"/)[1]));
    const long = titles.filter((t) => t.length > 65);
    const ell = descs.filter((d) => d.endsWith('…'));
    console.log(`    (${files.length} files: ${long.length} titles over 65, ${ell.length} descriptions ending in an ellipsis)`);
    assert.strictEqual(long.length, 0, long.slice(0, 3).join(' | '));
    assert.ok(ell.length <= 20, `${ell.length} ellipses, was 475`);
    assert.ok(descs.every((d) => d.length <= 160 && d.length >= 40));
    assert.strictEqual(new Set(titles).size, titles.length, 'titles stay unique');
    assert.ok(sp._metaDesc('X', 'Lakeside Landing is a D.R. Horton townhome community in Royal Palm Beach. It sits west of the village center.').includes('D.R. Horton townhome'));
  });
  check('agents have no static file and no sitemap entry', () => {
    assert.strictEqual(sp.routeFile('/agents'), null);
    assert.ok(!sp.sitemapXml().includes('/agents'));
    const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    assert.ok(server.includes('open-houses|agents'), 'the shell itself carries noindex for agents');
  });
  check('React holds no second copy of the five pages', () => {
    const client = ['App.tsx', 'Pages.tsx'].map((f) => fs.readFileSync(path.join(ROOT, 'client/src', f), 'utf8')).join('\n');
    for (const gone of ['The order that saves time', 'How a community gets on the list', 'One search, only 55+ homes', 'Is one of you under 55?']) {
      assert.ok(!client.includes(gone), `bundle still carries: ${gone}`);
    }
    assert.ok(client.includes('site.pages.buying') && client.includes('site.pages.home?.welcomeHtml'));
  });
  check('old seed fingerprints are the ones the live store seeded with', () => {
    const { OLD_SEED_PAGES } = require(path.join(ROOT, 'lib/store'));
    assert.strictEqual(Object.keys(OLD_SEED_PAGES).length, 0, 'a new site has no earlier page text');
    for (const [k, hash] of Object.entries(OLD_SEED_PAGES)) {
      assert.notStrictEqual(crypto.createHash('sha256').update(pages[k].bodyHtml).digest('hex'), hash, `${k} didn't actually change`);
    }
  });

  console.log(`\n${passed} checks passed. Throwaway output: ${dir}`);
})().catch((e) => { console.error(e); process.exit(1); });
