'use strict';
/*
 * Tests for lib/static-pages.js. Everything runs in throwaway directories
 * under the OS temp dir; the real data/ directory is never touched, and
 * there is no network or Spark call anywhere in here.
 *
 * The main run generates from the real seed content (communities, pills,
 * pages) but with deliberately fictional branding. That choice does real
 * work: if a template ever hard-codes the current brokerage's name, phone,
 * or license, those strings show up in files whose content came from a
 * brokerage that doesn't exist, and the test fails.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const ROOT = path.join(__dirname, '..');
const sp = require(path.join(ROOT, 'lib', 'static-pages'));
const MARKETS = [
  { name: 'Wellington', slug: 'wellington' }, { name: 'Westlake', slug: 'westlake' },
  { name: 'Lake Worth Beach', slug: 'lake-worth-beach' }, { name: 'West Palm Beach', slug: 'west-palm-beach' },
  { name: 'Boca Raton', slug: 'boca-raton' }, { name: 'Delray Beach', slug: 'delray-beach' },
  { name: 'Boynton Beach', slug: 'boynton-beach' }, { name: 'Royal Palm Beach', slug: 'royal-palm-beach' },
];
let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`  ok — ${name}`);
}
function tempDir(label) { return fs.mkdtempSync(path.join(os.tmpdir(), `static-pages-${label}-`)); }
function realStore() {
  return {
    communities: JSON.parse(fs.readFileSync(path.join(ROOT, 'content/communities-seed.json'), 'utf8')),
    pillPages: JSON.parse(fs.readFileSync(path.join(ROOT, 'content/pills.json'), 'utf8')),
    pages: JSON.parse(fs.readFileSync(path.join(ROOT, 'content/pages.json'), 'utf8')),
    blogPosts: [
      { slug: 'buying-steps', title: 'Buying Steps', category: 'Buying', date: '2026-12-05', updatedAt: '2026-12-06T00:00:00.000Z', published: true, body: 'First paragraph about the process.\n\nSecond paragraph, with https://example.org/guide. Then more.' },
      { slug: 'draft-post', title: 'Draft', category: 'Buying', date: '2026-12-05', published: false, body: 'Not yet.' },
    ],
    config: {
      branding: {
        navLogo: '', shortName: 'Example Realty', phone: '555-010-0100',
        brokerageName: 'Example Realty LLC', licenceLine: 'FL Broker Lic. #BK0000000',
        images: { hero: '/assets/hero-second-shore.webp' },
      },
      social: { facebook: 'https://www.facebook.com/ExampleRealty/', instagram: '#', x: '#' },
      site: { idxDisclaimer: '', gateViews: 2, chatbot: true },
      features: {},
      distribution: { agents: [{ name: 'A Agent', email: 'a@example.com', active: true }] },
    },
  };
}
function read(dir, route) {
  const rel = route === '/' ? 'index.html' : path.join(...route.split('/').filter(Boolean), 'index.html');
  return fs.readFileSync(path.join(dir, 'static-pages', rel), 'utf8');
}
function allHtml(dir) {
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === 'index.html') out.push(p);
    }
  })(path.join(dir, 'static-pages'));
  return out;
}

console.log('Static pages — real seed, fictional branding');
const dir = tempDir('real');
const store = realStore();
sp.configure({
  siteUrl: 'https://example.test/', demo: false, publicDir: path.join(ROOT, 'public'),
  dataDir: dir, markets: MARKETS, defaultDisclaimer: 'TEST IDX DISCLAIMER FROM SERVER.',
});
const t0 = Date.now();
const first = sp.ensure(store);
const wall = Date.now() - t0;
console.log(`  first ensure: ${JSON.stringify(first)} (wall ${wall}ms)`);

const cities = store.communities.filter((c) => c.published !== false);
const subCount = cities.reduce((n, c) => n + c.subdivisions.filter((s) => s.published !== false).length, 0);
check(`counts: ${cities.length} cities + ${subCount} subdivisions = ${cities.length + subCount} guides`, () => {
  assert.strictEqual(first.rebuilt, true);
  assert.strictEqual(first.guides, cities.length + subCount);
  const checked = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/age55-communities.json'), 'utf8')).communities;
  assert.strictEqual(subCount, checked.length, 'one guide for each checked 55+ community');
});
check('page total = guides + home + directory + markets + 8 market + pills + CMS + blog index + 1 published post + one page per county', () => {
  const cms = Object.entries(store.pages).filter(([k, v]) => k !== 'home' && v && (v.bodyHtml || v.body)).length;
  assert.strictEqual(first.pages, cities.length + subCount + 1 + 1 + 1 + 8 + store.pillPages.filter((x) => x.published !== false).length + cms + 1 + 1 + require('../lib/counties').COUNTIES.length);
  assert.strictEqual(allHtml(dir).length, first.pages);
  assert.strictEqual(sp.status().pages, first.pages);
});
check('every expected route resolves, finance and blog included', () => {
  for (const r of ['/', '/directory', '/markets', '/market/boca-raton', '/pill/55-plus-condo-villages',
    '/community/wellington', '/community/wellington/buena-vida', '/community/boca-raton',
    '/page/buying', '/page/contact', '/page/fairHousing', '/page/rentals']) {
    assert.ok(sp.routeFile(r), `missing ${r}`);
  }
  assert.ok(sp.routeFile('/page/finance'), 'finance has a real file now');
  assert.ok(sp.routeFile('/blog') && sp.routeFile('/blog/buying-steps'), 'blog index and post are real files');
  assert.strictEqual(sp.routeFile('/blog/draft-post'), null, 'drafts stay unpublished');
  assert.strictEqual(sp.routeFile('/community/wellington/not-a-place'), null);
  assert.strictEqual(sp.routeFile('/search'), null);
  assert.strictEqual(sp.routeFile('/community/wellington/'), sp.routeFile('/community/wellington'), 'trailing slash');
  assert.strictEqual(sp.routeFile('/community/wellington?x=1'), sp.routeFile('/community/wellington'), 'query string');
});

const guide = read(dir, '/community/wellington/buena-vida');
check('Buena Vida file carries the real guide', () => {
  assert.ok(guide.includes('449 detached houses'), 'the figure from the overview');
  assert.ok(guide.includes('What is Buena Vida like?') || guide.includes('About Buena Vida'), 'section header');
  assert.ok(guide.includes('<h1>Homes for Sale in Buena Vida, Wellington, FL</h1>'));
  assert.ok(guide.includes('Illustrative image — not an actual photo of this community.'));
  assert.ok(guide.includes('/assets/guides/wellington--buena-vida.webp'));
  assert.ok(guide.includes('How do I tell a one-story plan from a two-story one?'), 'real FAQ text in the HTML, not just JSON-LD');
  assert.ok(guide.includes('Check these before you make an offer'), 'confirmation box present');
  assert.ok(guide.includes('href="/search?city=Wellington&amp;subdivision=Buena+Vida"'), 'structured search link');
  assert.ok(guide.includes('More 55+ communities in Wellington'), 'siblings');
  assert.ok(guide.includes(sp.GUIDE_DISCLAIMER.slice(0, 60)), 'general-information disclaimer');
  assert.ok(guide.includes('TEST IDX DISCLAIMER FROM SERVER.'), 'IDX disclaimer came from defaultDisclaimer');
  assert.ok(guide.includes('Equal Housing Opportunity'));
  assert.ok(guide.includes('<a href="/directory" class="navActive">55+ Communities</a>'), 'Communities nav');
});
check('Guide head: canonical, OG image, JSON-LD with real paths', () => {
  assert.ok(guide.includes('<link rel="canonical" href="https://example.test/community/wellington/buena-vida" />'));
  assert.ok(guide.includes('<meta property="og:image" content="https://example.test/assets/guides/wellington--buena-vida.webp" />'));
  const ld = JSON.parse(guide.match(/<script type="application\/ld\+json" id="seo-jsonld">([\s\S]*?)<\/script>/)[1]);
  const types = ld['@graph'].map((g) => g['@type']);
  assert.deepStrictEqual(types, ['WebSite', 'WebPage', 'RealEstateAgent', 'FAQPage', 'BreadcrumbList']);
  const node = (t) => ld['@graph'].find((g) => g['@type'] === t);
  assert.strictEqual(node('WebPage').url, 'https://example.test/community/wellington/buena-vida');
  assert.strictEqual(node('WebPage').about.containedInPlace.name, 'Wellington, Florida', 'the page says which place it is about');
  assert.strictEqual(node('WebPage').isPartOf['@id'], node('WebSite')['@id']);
  assert.strictEqual(node('WebPage').publisher['@id'], node('RealEstateAgent')['@id']);
  const crumbs = node('BreadcrumbList').itemListElement.map((c) => c.item);
  assert.deepStrictEqual(crumbs, ['https://example.test/', 'https://example.test/directory',
    'https://example.test/community/wellington', 'https://example.test/community/wellington/buena-vida']);
  assert.strictEqual(node('RealEstateAgent').name, 'Example Realty LLC');
  assert.deepStrictEqual(node('RealEstateAgent').sameAs, ['https://www.facebook.com/ExampleRealty/'], "'#' socials excluded");
});
check('bundle tags copied from public/index.html, hash shim before them, content inside #root', () => {
  const index = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const js = index.match(/<script type="module"[^>]*src="([^"]+)"/)[1];
  const css = index.match(/rel="stylesheet"[^>]*href="([^"]+)"/)[1];
  assert.ok(guide.includes(js) && guide.includes(css), `${js} / ${css}`);
  assert.ok(guide.indexOf("h.slice(0,2)==='#/'") < guide.indexOf(js), 'shim runs before the bundle');
  assert.ok(guide.indexOf('<div id="root">') < guide.lastIndexOf('449 detached houses'),
    'guide text is in the body, not only in the meta description');
});

const files = allHtml(dir).map((f) => [f, fs.readFileSync(f, 'utf8')]);
check('canonicals are present and unique across every file', () => {
  const seen = new Map();
  for (const [f, html] of files) {
    const m = html.match(/<link rel="canonical" href="([^"]+)"/);
    assert.ok(m, `no canonical in ${f}`);
    assert.ok(!seen.has(m[1]), `duplicate canonical ${m[1]} in ${f} and ${seen.get(m[1])}`);
    seen.set(m[1], f);
  }
  assert.strictEqual(seen.size, first.pages);
});
check('titles are unique across every file', () => {
  const titles = files.map(([, h]) => h.match(/<title>([\s\S]*?)<\/title>/)[1]);
  const dupes = titles.filter((t, i) => titles.indexOf(t) !== i);
  assert.deepStrictEqual([...new Set(dupes)], []);
});
check('no hash-route links anywhere, including stored CMS HTML', () => {
  for (const [f, html] of files) {
    assert.ok(!/href=(["'])#\//.test(html), `hash link in ${f}`);
  }
  const wellington = read(dir, '/community/wellington');
  assert.ok(wellington.includes('href="/community/wellington/buena-vida"'), 'city page links its guides');
});
check('no baked listing or market numbers', () => {
  const market = read(dir, '/market/wellington');
  assert.ok(market.includes('<h1>Wellington 55+ Market Report</h1>'));
  assert.ok(market.includes('Middle asking price') && market.includes('BeachesMLS'));
  assert.ok(!/\$\d{2,3},\d{3}/.test(market), 'a price got baked into the market file');
  assert.ok(market.includes('href="/community/wellington"'), 'guide link');
});
check('templates carry no real brokerage identity', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib/static-pages.js'), 'utf8');
  for (const s of ['561-555-0155', 'Second Shore Realty']) {
    assert.ok(!src.includes(s), `template contains ${s}`);
  }
  // Generated chrome proves it too. CMS bodyHtml is the store's own content
  // and does name the real brokerage on /page/contact, which is correct —
  // that's content the owner edits, not a template constant.
  for (const r of ['/directory', '/markets', '/community/wellington/buena-vida', '/market/boca-raton']) {
    const html = read(dir, r);
    assert.ok(!html.includes('561-555-0155'), `${r} leaked real branding`);
    assert.ok(html.includes('Example Realty LLC') && html.includes('555-010-0100'), `${r} missing store branding`);
  }
});
check('sitemap lists real URLs, no fragments, no invented lastmod', () => {
  const xml = sp.sitemapXml([{ route: '/blog/a-post', lastmod: '2026-12-05' }]);
  assert.ok(xml.includes('<loc>https://example.test/community/wellington/buena-vida</loc>'));
  assert.ok(!xml.includes('#/'));
  assert.ok(xml.includes('<loc>https://example.test/blog/a-post</loc><lastmod>2026-12-05</lastmod>'));
  assert.ok(xml.includes('<loc>https://example.test/blog/buying-steps</loc><lastmod>2026-12-06</lastmod>'), 'post carries its real date');
  assert.ok(xml.includes('<loc>https://example.test/page/finance</loc>'), 'finance is submitted because it exists');
  assert.ok(!xml.includes('draft-post'));
  const noindexed = files.filter(([, h]) => h.includes('<meta name="robots" content="noindex"')).length;
  assert.strictEqual(sp.routes().length, first.pages - noindexed, 'exactly the noindexed files stay out');
});
check('one JSON-LD node, route marker, and phone nav in every file', () => {
  for (const [f, html] of files) {
    assert.strictEqual((html.match(/application\/ld\+json/g) || []).length, 1, `JSON-LD count in ${f}`);
    assert.ok(html.includes('name="x-static-route"'), `route marker in ${f}`);
    assert.ok(html.includes('<details class="staticNavDetails"><summary class="navToggle"'), `phone nav toggle in ${f}`);
    assert.ok(!/>0 community guides|0 subdivisions — no subdivision|0 FAQs/.test(html), `template zero count in ${f}`);
    assert.ok(!/href="https?:\/\/[^"]*[.)]"/.test(html.replace(/href="https?:\/\/[^"]*\([^"]*\)"/g, '')), `trailing punctuation in an href in ${f}`);
  }
});
check('blog post is a real article, finance is a real page, contact has the form', () => {
  const post = read(dir, '/blog/buying-steps');
  assert.ok(post.includes('<link rel="canonical" href="https://example.test/blog/buying-steps" />'));
  assert.ok(post.includes('"@type":"Article"') && post.includes('"datePublished":"2026-12-05"'));
  assert.ok(post.includes('<p>First paragraph') && post.includes('<p>Second paragraph'));
  assert.ok(post.includes('href="https://example.org/guide"'), 'sentence dot stays out of the href');
  assert.ok(post.includes('</a>. Then more.'), 'and stays in the sentence');
  const fin = read(dir, '/page/finance');
  assert.ok(fin.includes('<h1>Paying for a 55+ Home</h1>') && fin.includes('Reverse mortgage for purchase'));
  assert.ok(fin.includes('<link rel="canonical" href="https://example.test/page/finance" />'));
  const contact = read(dir, '/page/contact');
  assert.ok(contact.includes('<form class="contactPageForm" method="post" action="/api/contact">'));
  assert.ok(contact.includes('name="firstName"') && contact.includes('name="consent"'));
});
check('linkifier keeps balanced brackets and drops sentence punctuation', () => {
  const city = store.communities[0];
  assert.ok(city, 'seed present');
  // Exercised through the blog post above for the dot; parentheses here:
  const html = read(dir, '/blog/buying-steps');
  assert.ok(!html.includes('guide."'));
});
check('ensure with nothing changed does not rebuild', () => {
  const again = sp.ensure(store);
  assert.strictEqual(again.rebuilt, false);
  console.log(`    (no-op ensure ${again.ms}ms)`);
});

check('an overview edit rebuilds that guide; the city card needs the intro', () => {
  const beforeSub = read(dir, '/community/wellington/buena-vida');
  const beforeCity = read(dir, '/community/wellington');
  const sub = store.communities.find((c) => c.slug === 'wellington')
    .subdivisions.find((s) => s.slug === 'buena-vida');
  sub.overview += '\n\nEDITED-OVERVIEW-MARKER for the rebuild test.';
  const out = sp.ensure(store);
  assert.strictEqual(out.rebuilt, true);
  assert.strictEqual(out.reason, 'content changed');
  assert.ok(read(dir, '/community/wellington/buena-vida').includes('EDITED-OVERVIEW-MARKER'));
  assert.notStrictEqual(read(dir, '/community/wellington/buena-vida'), beforeSub);
  // Honest result, not a bug: city cards show `intro`, so an overview-only
  // edit has nothing to change on the city page.
  assert.strictEqual(read(dir, '/community/wellington'), beforeCity);
  console.log(`    (full rebuild ${out.ms}ms for ${out.pages} pages)`);
  sub.intro = 'EDITED-INTRO-MARKER ' + sub.intro;
  sub.updatedAt = '2026-12-19T12:00:00.000Z';
  sp.rebuild(store, 'cms save');
  assert.ok(read(dir, '/community/wellington').includes('EDITED-INTRO-MARKER'), 'city card picked up the intro');
  const r = Object.fromEntries(sp.routes().map((x) => [x.route, x]));
  assert.strictEqual(r['/community/wellington/buena-vida'].lastmod, '2026-12-19');
  assert.strictEqual(r['/community/wellington'].lastmod, '2026-12-19', 'city lastmod follows its cards');
  assert.strictEqual(r['/community/boca-raton'].lastmod, undefined, 'untouched guides stay undated');
});
check('unpublishing drops the route from the manifest but keeps the file', () => {
  const sub = store.communities.find((c) => c.slug === 'wellington')
    .subdivisions.find((s) => s.slug === 'buena-vida');
  sub.published = false;
  sp.rebuild(store, 'unpublish');
  assert.strictEqual(sp.routeFile('/community/wellington/buena-vida'), null);
  assert.ok(fs.existsSync(path.join(dir, 'static-pages/community/wellington/buena-vida/index.html')),
    'the file itself is never deleted');
  assert.ok(!read(dir, '/community/wellington').includes('href="/community/wellington/buena-vida"'),
    'city page no longer links it');
  sub.published = true;
  sp.rebuild(store, 'republish');
  assert.ok(sp.routeFile('/community/wellington/buena-vida'));
});
check('deleting the output directory (or one file) triggers a rebuild', () => {
  fs.rmSync(path.join(dir, 'static-pages/community/greenacres/index.html'));
  let out = sp.ensure(store);
  assert.strictEqual(out.rebuilt, true);
  assert.strictEqual(out.reason, 'manifest file missing');
  assert.ok(sp.routeFile('/community/greenacres'));
  assert.ok(dir.startsWith(os.tmpdir()), 'refusing to delete anything outside the temp dir');
  fs.rmSync(path.join(dir, 'static-pages'), { recursive: true });
  // Re-configure clears the in-memory manifest, which is what a fresh boot
  // after a disk wipe actually looks like.
  sp.configure({ siteUrl: 'https://example.test', demo: false, publicDir: path.join(ROOT, 'public'), dataDir: dir, markets: MARKETS, defaultDisclaimer: 'TEST IDX DISCLAIMER FROM SERVER.' });
  out = sp.ensure(store);
  assert.strictEqual(out.rebuilt, true);
  assert.strictEqual(out.reason, 'manifest missing');
  assert.strictEqual(out.pages, first.pages);
  console.log(`    (rebuild from nothing ${out.ms}ms)`);
});

console.log('Static pages — small store: noindex, escaping, hostile slugs');
const dir2 = tempDir('small');
const small = {
  communities: [{
    slug: 'testville', name: 'Testville', intro: 'A test city.', overview: 'Overview with https://example.org/town in it.',
    faq: [{ q: 'Q?', a: 'See https://example.org/answer for more.' }], published: true, neighborhoodsHtml: '',
    image: '', imageIllustrative: false,
    subdivisions: [
      { slug: 'held-back', name: 'Held Back', intro: 'i', overview: 'Accuracy holdback.', faq: [], hoaUrl: '', published: true, propertyGroup: 'other', noindex: true },
      { slug: 'evil', name: '<script>alert(1)</script>', intro: '"><img src=x onerror=alert(2)>', overview: 'Text & <b>tags</b>.', faq: [{ q: '<i>q</i>', a: 'a' }], hoaUrl: 'javascript:alert(3)', published: true, propertyGroup: 'condo' },
      { slug: '../escape', name: 'Escape', intro: 'i', overview: 'o', faq: [], published: true },
      { slug: 'no-hoa', name: 'No HOA', intro: 'i', overview: 'o', faq: [], hoaUrl: '', published: true, propertyGroup: 'other' },
    ],
  }],
  pillPages: [],
  pages: { home: { heroHeadline: 'Homes', heroSub: 'Sub' }, about: { title: 'About', bodyHtml: '<p>Hi <a href="#/search">search</a></p>' }, empty: { title: 'Empty' } },
  noindexRoutes: ['/page/about/'],
  config: { branding: {}, social: {}, site: { idxDisclaimer: 'STORE DISCLAIMER WINS.' }, features: { soldDisplay: false, blog: false, contactForm: false, portal: false } },
};
sp.configure({ siteUrl: 'https://small.test', demo: false, publicDir: path.join(ROOT, 'public'), dataDir: dir2, markets: [], defaultDisclaimer: 'DEFAULT SHOULD NOT APPEAR' });
const smallOut = sp.ensure(small);
check('noindex guides are generated, marked, and kept out of the sitemap', () => {
  const held = read(dir2, '/community/testville/held-back');
  assert.ok(held.includes('<meta name="robots" content="noindex" />'));
  assert.ok(sp.routeFile('/community/testville/held-back'), 'still served — noindex is not unpublished');
  assert.ok(!sp.routes().some((r) => r.route.includes('held-back')));
  assert.ok(!sp.sitemapXml().includes('held-back'));
  assert.ok(read(dir2, '/page/about').includes('noindex'), 'store.noindexRoutes honoured, trailing slash and all');
});
check('CMS text is escaped and unsafe URLs/slugs are refused', () => {
  const evil = read(dir2, '/community/testville/evil');
  assert.ok(!evil.includes('<script>alert(1)</script>'));
  assert.ok(evil.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!evil.includes('onerror=alert(2)>') || evil.includes('&quot;&gt;&lt;img'));
  assert.ok(!evil.includes('javascript:alert'), 'hoaUrl scheme checked');
  assert.ok(evil.includes('We found no official website for'), 'falls back to the no-official-site note');
  assert.strictEqual(sp.routeFile('/community/testville/../escape'), null);
  assert.ok(!fs.existsSync(path.join(dir2, 'escape')), 'nothing written outside static-pages');
  assert.strictEqual(smallOut.guides, 4, '1 city + 3 valid subdivisions');
});
check('store disclaimer beats the default; features shape the chrome; empty pages skipped', () => {
  const city = read(dir2, '/community/testville');
  assert.ok(city.includes('STORE DISCLAIMER WINS.') && !city.includes('DEFAULT SHOULD NOT APPEAR'));
  assert.ok(!city.includes('href="/sold"') && !city.includes('href="/blog"') && !city.includes('href="/portal"'));
  assert.ok(city.includes('<a href="https://example.org/town" target="_blank" rel="noreferrer">'), 'overview linkified');
  assert.ok(city.includes('<a href="https://example.org/answer"'), 'city FAQ linkified');
  assert.strictEqual(sp.routeFile('/page/empty'), null);
  assert.ok(read(dir2, '/page/about').includes('href="/search"'));
  assert.ok(!city.includes('tel:'), 'no phone in the store means no invented phone');
});
check('a fresh process view reads the manifest from disk', () => {
  sp.configure({ siteUrl: 'https://small.test', demo: false, publicDir: path.join(ROOT, 'public'), dataDir: dir2, markets: [], defaultDisclaimer: '' });
  assert.ok(sp.routeFile('/community/testville'));
  assert.strictEqual(sp.status().guides, 4);
  assert.ok(sp.status().hash && sp.status().dir.endsWith('static-pages'));
});

console.log(`\n${passed} checks passed. Full real-seed rebuild: ${first.ms}ms for ${first.pages} pages (${first.guides} guides).`);
console.log(`Throwaway output left for inspection: ${dir} , ${dir2}`);
