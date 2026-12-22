'use strict';
/* 55+ filter test. A pretend MLS feed holds 55+ and all-ages homes and
   answers the site's real queries; nothing outside a 55+ community may
   come back through any door. Runs offline. */
const https = require('node:https');
const { EventEmitter } = require('node:events');
const assert = require('node:assert');
process.env.SPARK_ACCESS_TOKEN = 'test';
delete process.env.AGE55_FIELD;

let n = 0;
const ago = (d) => new Date(Date.now() - d * 864e5).toISOString();
const row = (sub, city, hopa, o = {}) => ({ ListingId: 'RX-' + (10000 + ++n), ListingKey: 'K' + n, UnparsedAddress: n + ' Test Way', City: city, StateOrProvince: 'FL', PostalCode: o.zip || '33446', CountyOrParish: o.county || 'Palm Beach', ListPrice: o.price || 200000 + n * 1000, BedroomsTotal: 2, BathroomsTotalInteger: 2, LivingArea: 1200, PropertyType: o.type || 'Residential', StandardStatus: o.status || 'Active', SubdivisionName: sub, ModificationTimestamp: ago(n % 50), DaysOnMarket: n % 90, ListingContractDate: ago(n % 30), ClosePrice: o.status === 'Closed' ? 250000 : undefined, CloseDate: o.status === 'Closed' ? ago(20).slice(0, 10) : undefined, hopa });
const DB = [];
for (let i = 0; i < 40; i++) DB.push(row('Kings Point', 'Delray Beach', 'Yes-Verified'));
for (let i = 0; i < 30; i++) DB.push(row('Valencia Cove', 'Boynton Beach', 'Yes-Verified', { zip: '33473' }));
for (let i = 0; i < 6; i++) DB.push(row('Valencia Falls', 'Delray Beach', 'Yes-Unverified'));
DB.push(row('KINGS POINT BRITTANY CONDO', 'Delray Beach', 'Yes-Unverified'));
DB.push(row('New Verified Place', 'Delray Beach', 'Yes-Verified'));
DB.push(row('Kings Isle', 'Port Saint Lucie', 'Yes-Verified', { zip: '34986', county: 'St. Lucie', price: 260000 }));
const bad = [
  row('Somewhere Unknown', 'Delray Beach', 'Yes-Unverified'), // claims 55+, nobody has checked
  row('Kings Point', 'Delray Beach', 'No Hopa'), // name matches, MLS says no
  row('Boca West', 'Boca Raton', 'No Hopa', { price: 2500000 }),
  row('Mizner Park', 'Boca Raton', '', { price: 100000 }),
  row('Century Village', 'Delray Beach', ''), // right name, wrong city
  row('High Point of Delray Sec 1', 'Delray Beach', ''), // section not confirmed
  row('Kings Point', 'Delray Beach', 'Yes-Verified', { type: 'Residential Lease', price: 2000 }),
  row('Kings Point', 'Delray Beach', 'Yes-Verified', { county: 'Orange' }),
];
for (let i = 0; i < 120; i++) bad.push(row('All Ages Estates', 'Delray Beach', 'No Hopa', { price: 90000 + i }));
DB.push(...bad);
const soldGood = row('Kings Point', 'Delray Beach', 'Yes-Verified', { status: 'Closed' }), soldBad = row('All Ages Estates', 'Delray Beach', 'No Hopa', { status: 'Closed' });
DB.push(soldGood, soldBad);
const badKeys = new Set([...bad, soldBad].map((r) => r.ListingKey));

// ---- a small $filter reader: and / or / parentheses, eq ne ge le ----
function parse(src) {
  const tok = src.match(/contains\(\w+,'(?:[^']|'')*'\)|'(?:[^']|'')*'|[()]|[^\s()]+/g); let i = 0;
  const or = () => { let a = and(); while (tok[i] === 'or') { i++; const l = a, r = and(); a = (x) => l(x) || r(x); } return a; };
  const and = () => { let a = atom(); while (tok[i] === 'and') { i++; const l = a, r = atom(); a = (x) => l(x) && r(x); } return a; };
  const atom = () => {
    if (tok[i] === '(') { i++; const a = or(); assert.equal(tok[i++], ')'); return a; }
    const has = /^contains\((\w+),'(.*)'\)$/.exec(tok[i]);
    if (has) { i++; const want = has[2].replace(/''/g, "'"); return (x) => String(x[has[1]] || '').includes(want); }
    const f = tok[i++], op = tok[i++], raw = tok[i++];
    const v = raw[0] === "'" ? raw.slice(1, -1).replace(/''/g, "'") : raw === 'true' ? true : raw === 'false' ? false : /^\d{4}-/.test(raw) ? raw : Number(raw);
    return (x) => { const a = x[f]; return op === 'eq' ? a === v : op === 'ne' ? a !== v : op === 'ge' ? a >= v : a <= v; };
  };
  const out = or(); assert.equal(i, tok.length, 'filter not fully read: ' + src); return out;
}
// How this pretend feed behaves: field name, whether it can be filtered on.
let feed = {}; let requests = [];
const ENC = 'Community_co_HOPA';
https.get = (url, opts, cb) => {
  const u = new URL(String(url)); const req = new EventEmitter(); req.setTimeout = () => req; req.destroy = () => {};
  const send = (code, body) => setImmediate(() => { const res = new EventEmitter(); res.statusCode = code; cb(res); res.emit('data', Buffer.from(body)); res.emit('end'); });
  assert(u.href.length < 9000, 'request address too long: ' + u.href.length);
  if (u.pathname.endsWith('$metadata')) {
    if (feed.metaDown) send(503, 'down');
    else send(200, `<EntityType Name="Property"><Property Name="ListPrice" Type="Edm.Decimal"/>${feed.kind === 'none' ? '' : feed.kind === 'bool' ? '<Property Name="SeniorCommunityYN" Type="Edm.Boolean"/>' : `<Property Name="${ENC}" Type="Edm.String"><Annotation Term="LocalName" String="HOPA"/></Property>`}</EntityType><EntityType Name="Media"></EntityType>`);
    return req;
  }
  const q = Object.fromEntries(u.searchParams); requests.push(q);
  const field = feed.kind === 'bool' ? 'SeniorCommunityYN' : ENC;
  if (feed.kind === 'none' && (q.$select || '').includes(ENC)) { send(400, 'no such field'); return req; }
  if (feed.noContains && q.$filter.includes('contains(')) { send(400, 'no contains'); return req; }
  if (feed.noFilter && q.$filter.includes(field)) { send(400, 'cannot filter'); return req; }
  const view = DB.map((r) => { const x = { ...r }; if (feed.kind === 'text') x[ENC] = r.hopa; if (feed.kind === 'bool') x.SeniorCommunityYN = r.hopa === 'Yes-Verified'; delete x.hopa; return x; });
  let rows = view.filter(feed.ignoresClause ? parse(q.$filter.split(' and (' + field)[0].split(' and ' + field)[0]) : parse(q.$filter));
  const count = rows.length;
  if (q.$orderby) { const t = q.$orderby.split(',').map((s) => s.trim().split(' ')); rows.sort((a, b) => { for (const [f, d] of t) { if (a[f] < b[f]) return d === 'desc' ? 1 : -1; if (a[f] > b[f]) return d === 'desc' ? -1 : 1; } return 0; }); }
  rows = rows.slice(Number(q.$skip) || 0, (Number(q.$skip) || 0) + (Number(q.$top) || 10));
  if (q.$select) { const keep = q.$select.split(','); rows = rows.map((r) => Object.fromEntries(keep.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]))); }
  send(200, JSON.stringify({ value: rows, ...(q.$count ? { '@odata.count': count } : {}) }));
  return req;
};

const spark = require('../lib/spark');
const sample = require('../lib/sample');
const age55 = require('../lib/age55');
const alerts = require('../alerts');
let checks = 0;
const ok = (cond, what) => { checks++; assert(cond, what); };
const clean = (rows, where) => ok(rows.every((r) => !badKeys.has(r.key || r.ListingKey)), 'a home outside a 55+ community came through ' + where);

async function everyDoor(label, expect) {
  age55.resetMode(); requests = [];
  const seen = new Set(); let total = 0;
  for (let skip = 0; skip < 200; skip += 24) {
    const p = await spark.searchListingsPaged({ skip }); if (!skip) total = p.total; clean(p.rows, label + ' search');
    p.rows.forEach((r) => { ok(!seen.has(r.key), label + ' same home on two pages'); seen.add(r.key); }); if (!p.rows.length) break;
  }
  ok(seen.size === expect.all, `${label} all homes: ${seen.size}, expected ${expect.all}`);
  ok(total === expect.count, `${label} count: ${total}, expected ${expect.count}`);
  const city = await spark.searchListingsPaged({ city: 'Boynton Beach' }); ok(city.total === 30, label + ' city total ' + city.total);
  clean((await spark.searchListingsPaged({ city: 'Boca Raton' })).rows, label + ' Boca search');
  ok((await spark.searchListingsPaged({ city: 'Boca Raton' })).rows.length === 0, label + ' Boca has none');
  clean((await spark.searchListingsPaged({ city: 'Delray Beach', features: 'pool', beds: 1 })).rows, label + ' feature search');
  clean((await spark.searchListingsPaged({ subdivision: 'All Ages Estates', city: 'Delray Beach' })).rows, label + ' subdivision search');
  const feat = await spark.searchFeatured(); ok(feat.length > 0, label + ' home row'); clean(feat, label + ' home row');
  for (const k of badKeys) ok(await spark.getListing(k) === null, label + ' direct link to ' + k);
  ok((await spark.getListing('K1')).age55, label + ' good direct link');
  ok(await spark.getByMls(bad[2].ListingId) === null, label + ' MLS number lookup');
  clean(await spark.searchSaleComps({ city: 'Delray Beach' }), label + ' comps');
  const sold = await spark.searchSold({ city: 'Delray Beach' }); clean(sold, label + ' sold'); ok(sold.length === 1, label + ' sold count');
  clean((await spark.searchSoldDeep({ city: 'Delray Beach', windowStart: Date.now() - 9e9 })).rows, label + ' sold research');
  const roster = await spark.fetchSubdivisionRosterPage(0); ok(!roster.names.some((x) => /All Ages|Boca West|Unknown/.test(x)), label + ' community picker');
  const stats = await spark.marketStats('Boynton Beach');
  ok(stats.activeCount === 30, label + ' market count ' + stats.activeCount);
  const prices = DB.filter((r) => r.SubdivisionName === 'Valencia Cove').map((r) => r.ListPrice).sort((a, b) => a - b);
  ok(stats.medianPrice === (prices[14] + prices[15]) / 2, label + ' market median');
  clean(await alerts.queryByCriteria({ city: 'Delray Beach' }), label + ' email alerts');
  clean(await alerts.queryByIds(DB.slice(0, 5).concat(bad).map((r) => r.ListingId)), label + ' alert status check');
  ok((await alerts.queryByIds([DB[0].ListingId])).length === 1, label + ' alert keeps a good home');
  // The MLS spells some cities two ways. Either spelling finds the home, and
  // the site shows one of them.
  for (const c of ['Port St. Lucie', 'Port Saint Lucie']) {
    const p = await spark.searchListingsPaged({ city: c }); ok(p.total === 1 && p.rows[0].city === 'Port St. Lucie', label + ' search for ' + c + ' found ' + p.total);
    ok((await alerts.queryByCriteria({ city: c })).length === 1, label + ' alert for ' + c);
  }
  // A saved search for two communities alerts on both and nothing else.
  const two = await alerts.queryByCriteria({ city: '', subdivision: 'Kings Isle, Valencia Cove', subdivisions: ['Kings Isle', 'Valencia Cove'] });
  ok(two.length === 31 && two.every((r) => /Kings Isle|Valencia Cove/i.test(r.SubdivisionName)), label + ' alert for two communities found ' + two.length);
}

(async () => {
  // 40 + 30 + 6 + 1 checked by name + 1 verified in the MLS only + 1 in St. Lucie County, less any the feed can't confirm
  feed = { kind: 'text' }; await everyDoor('HOPA field', { all: 78, count: 78 });
  ok(age55.describeMode().field === ENC, 'found the encoded field by its label');
  ok((await spark.getListing(DB[76].ListingKey)).age55 === 'reported', 'a feed name variant opens by direct link');
  feed = { kind: 'bool' }; await everyDoor('senior true/false field', { all: 72, count: 72 });
  // No field at all: only our own list. Kings Point marked "No Hopa" can't be told apart here.
  badKeys.delete(bad[1].ListingKey);
  feed = { kind: 'none' }; await everyDoor('list only', { all: 78, count: 78 });
  badKeys.add(bad[1].ListingKey);
  feed = { kind: 'text', noFilter: true }; await everyDoor('field shown but not filterable', { all: 77, count: 78 });
  ok(age55.describeMode().kind === 'list' && age55.describeMode().field === ENC, 'reads the field even when it cannot filter on it');
  badKeys.delete(bad[1].ListingKey);
  feed = { kind: 'none', metaDown: true }; await everyDoor('field lookup down', { all: 78, count: 78 });
  badKeys.add(bad[1].ListingKey);
  // A feed that accepts the clause and ignores it: rows are still checked.
  feed = { kind: 'text' }; age55.resetMode(); await age55.currentMode((res, p) => new Promise((r) => r({ value: [{}], '@odata.count': 5 })));
  feed = { kind: 'text', ignoresClause: true };
  clean((await spark.searchListingsPaged({ city: 'Delray Beach' })).rows, 'a feed that ignores the filter');

  // a community page asks for every MLS spelling and mailing city
  const extra = [row('LAKE CLARKE GARDENS CONDO 12', 'Lake Worth', 'Yes-Verified'), row('Lake Clarke Gardens Condo', 'Greenacres', 'Yes-Verified'), row('Lake Clarke Gardens', 'Boca Raton', 'No Hopa'), row('Lake Clarke Gardens Condo', 'Lake Worth', 'Yes-Verified', { status: 'Closed' })];
  DB.push(...extra);
  for (const [kind, want] of [[{ kind: 'text' }, 2], [{ kind: 'text', noContains: true }, 1]]) {
    feed = kind; age55.resetMode();
    const r = await spark.searchListingsPaged({ city: 'Palm Springs', subdivision: 'Lake Clarke Gardens' });
    ok(r.rows.length === want && r.total === want, `Lake Clarke Gardens page: ${r.rows.length} of ${want}`);
  }
  const lcg = await spark.searchSoldDeep({ city: age55.pickedCommunities(['Lake Clarke Gardens'], 'Palm Springs')[0].cityNames.join('|'), windowStart: Date.now() - 9e9 });
  ok(spark.filterSoldRows(lcg.rows, { subdivisions: ['Lake Clarke Gardens'], city: 'Palm Springs' }).length === 1, 'sold homes under another mailing city');
  ok(age55.pickedCommunities(['Boca West'], 'Boca Raton') === null, 'an unlisted name is not a pick');
  DB.splice(-extra.length);

  // stored sample listings
  feed = { kind: 'text' }; age55.resetMode(); await spark.searchListingsPaged({});
  const snap = DB.filter((r) => r.StandardStatus === 'Active').map((r) => spark.normalize({ ...r, [ENC]: r.hopa }));
  clean(sample.querySnapshot(snap, { top: 500 }).rows, 'sample search'); clean(sample.featuredFromSnapshot(snap), 'sample home row');
  ok(sample.listingFromSnapshot(snap, bad[2].ListingKey) === null, 'sample direct link');
  const old = snap.map(({ age55: _, ...r }) => r); clean(sample.querySnapshot(old, { top: 500 }).rows.filter((r) => r.key !== bad[1].ListingKey), 'old sample rows without a stamp');

  // values and names
  for (const [v, want] of [['Yes-Verified', 'verified'], ['YesVerified', 'verified'], ['Yes-Unverified', 'unverified'], ['No Hopa', 'no'], ['No', 'no'], ['', ''], [null, ''], [true, 'verified'], [false, 'no'], ['Unknown', '']]) ok(age55.readStatus(v) === want, 'reads ' + v);
  for (const [s, c, want] of [['VALENCIA PALMS 3', 'Delray Beach', 1], ['MANSFIELD AT CENTURY VILL', 'Boca Raton', 1], ['CENTURY VILLAGE', 'Delray Beach', 0], ['HIGH POINT OF DELRAY SEC 2 CONDO', 'Delray Beach', 1], ['HIGH POINT OF DELRAY SEC 1', 'Delray Beach', 0], ['COVES AT ABERDEEN PH 2', 'Boynton Beach', 1], ['ABERDEEN GOLF', 'Boynton Beach', 0], ['SUN VALLEY', 'Boynton Beach', 0], ['SUN VALLEY EAST CONDO', 'Boynton Beach', 1], ['DELRAY VILLAS PL 3', 'Delray Beach', 0], ['DELRAY VILLAS PL 4', 'Delray Beach', 1], ['PALM ISLES WEST', 'Boynton Beach', 0], ['Kings Point', '', 0]]) ok(age55.onCheckedList(s, c) === !!want, 'name check: ' + s + ', ' + c);
  const guides = new Set(require('../content/communities-seed.json').flatMap((c) => c.subdivisions.map((s) => s.slug)));
  for (const c of age55.loadCommunities()) ok(guides.has(c.slug), 'no guide for ' + c.slug);
  for (const g of guides) ok(age55.loadCommunities().some((c) => c.slug === g), 'guide not on the checked list: ' + g);
  console.log(`test-age55: ${checks} checks passed`);
})().catch((e) => { console.error('test-age55 FAILED:', e.message, '\n', (e.stack || '').split('\n').slice(1, 5).join('\n')); process.exit(1); });
