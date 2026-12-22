'use strict';
/* New-client journey and prospect export.
 *
 * Follows real people through the running server: browse, favorite, save
 * a search, open an account, sign out, sign in on a second device, forget
 * the password, and then checks that the owner's JSON export holds all of
 * it once. Every check here failed, or had no test, before the audit.
 *
 * Offline: temp DATA_DIR, no Spark token, example.com identities only,
 * and it refuses to run beside a live .env.
 * Usage: node scripts/test-client-journey.js   (exit 0 = pass) */
const { spawn } = require('node:child_process');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const ROOT = path.join(__dirname, '..');
if (fs.existsSync(path.join(ROOT, '.env'))) { console.error('Refusing: .env present — this test must not risk live credentials.'); process.exit(2); }
const PORT = 3479, BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'idx-journey-'));
let fails = 0, total = 0;
const check = (name, ok, extra = '') => { total++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && extra ? ' — ' + extra : ''}`); if (!ok) fails++; };
let ipSeq = 10;
const jar = () => ({ map: {}, ip: `203.0.113.${ipSeq++}` });
async function req(j, method, p, body, headers = {}) {
  const r = await fetch(BASE + p, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': j.ip, ...(Object.keys(j.map).length ? { Cookie: Object.entries(j.map).map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const sc of r.headers.getSetCookie()) { const [pair] = sc.split(';'); const i = pair.indexOf('='); if (i > 0) { const k = pair.slice(0, i).trim(), v = pair.slice(i + 1).trim(); if (v) j.map[k] = v; else delete j.map[k]; } }
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, body: json, text, headers: r.headers };
}
const listing = (key) => ({ key, mls: 'TEST-' + key, address: key + ' Example St', city: 'Wellington', price: 500000, beds: 3, baths: 2, sqft: 1800, type: 'Single Family', status: 'Active' });
fs.writeFileSync(path.join(tmp, 'store.json'), JSON.stringify({ visitors: {}, leads: {}, inquiries: [], savedSearches: [], config: { site: { gateViews: 2, chatbot: true, sampleMode: true } }, sampleSnapshot: { at: new Date().toISOString(), listings: ['T1', 'T2', 'T3'].map(listing) } }));

(async () => {
  const env = { ...process.env, PORT: String(PORT), DATA_DIR: tmp, STORE_FILE: path.join(tmp, 'store.json'), SPARK_ACCESS_TOKEN: '', ADMIN_PASSWORD: '', MCP_SECRET: '', MCP_READ_SECRET: '', SESSION_SECRET: 'journey-test-only', INDEXNOW_KEY: '', SITE_URL: 'https://example.test' };
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  try {
    for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/robots.txt')).ok) break; } catch { /* booting */ } await new Promise((r) => setTimeout(r, 200)); }
    const owner = jar();
    let r = await req(owner, 'POST', '/admin/setup', { username: 'OwnerTest', password: 'owner-test-pass-1' });
    const csrf = { 'X-CSRF-Token': r.body.csrfToken };
    const crm = async (q = '') => (await req(owner, 'GET', '/api/admin/export/crm.json' + q)).body;

    // ---- first device ----
    const phone = jar();
    await req(phone, 'POST', '/api/reaction', { key: 'T1', kind: 'fav', listing: listing('T1') });
    r = await req(phone, 'POST', '/api/saved-search', { name: 'Three beds', criteria: { city: 'Wellington', beds: '3' }, frequency: 'Weekly' });
    check('saves a search before registering', r.status === 200);
    r = await req(phone, 'POST', '/api/auth/signup', { name: 'TEST Client', email: 'client@example.com', phone: '561-555-0101', password: 'client-pass-1', consent: true });
    check('new client opens an account', r.status === 200 && r.body.account.email === 'client@example.com', r.text);
    r = await req(phone, 'GET', '/api/portal');
    check('earlier favorite and saved search are in the new account', r.body.reactions.T1.fav === true && r.body.savedSearches.length === 1);
    r = await req(phone, 'POST', '/api/auth/signup', { name: 'TEST Someone Else', email: 'else@example.com', password: 'client-pass-2', consent: true });
    check('second sign-up while signed in is refused', r.status === 409, String(r.status));
    check('and leaves the first account alone', (await req(phone, 'GET', '/api/auth/me')).body.account.email === 'client@example.com');

    // ---- signing out means signed out ----
    const oldVid = phone.map.vid;
    await req(phone, 'POST', '/api/auth/signout', {});
    r = await req({ map: { vid: oldVid }, ip: '203.0.113.200' }, 'GET', '/api/portal');
    check('old visitor cookie alone opens nothing', !r.body.profile && !Object.keys(r.body.reactions || {}).length && !(r.body.savedSearches || []).length, r.text.slice(0, 200));

    // ---- second device ----
    const laptop = jar();
    await req(laptop, 'POST', '/api/reaction', { key: 'T2', kind: 'fav', listing: listing('T2') });
    r = await req(laptop, 'POST', '/api/chat/start', { name: 'TEST Client', phone: '561-555-0199', text: 'Is T2 still for sale?', message: 'Is T2 still for sale?' });
    const chatOk = r.status === 200;
    r = await req(laptop, 'POST', '/api/auth/signin', { email: 'CLIENT@example.com', password: 'client-pass-1' });
    check('signs in on a second device', r.status === 200, r.text);
    r = await req(laptop, 'GET', '/api/portal');
    check('both devices\' favorites are together', r.body.reactions.T1.fav && r.body.reactions.T2.fav);
    delete laptop.map.vid;
    r = await req(laptop, 'GET', '/api/portal');
    check('clearing the visitor cookie doesn\'t lose the account', !!(r.body.reactions.T1 || {}).fav);

    // ---- later forms fill blanks and keep differences ----
    const caller = jar();
    await req(caller, 'POST', '/api/contact', { firstName: 'TEST', lastName: 'Caller', email: 'caller@example.com', message: '=HYPERLINK("http://example.com","x")', consent: true });
    await req(caller, 'POST', '/api/register', { name: 'TEST Caller', email: 'caller-work@example.com', phone: '561-555-0177', consent: true });
    // ---- same person, two browsers, only the email in common ----
    const p1 = jar(), p2 = jar();
    await req(p1, 'POST', '/api/register', { name: 'TEST Pair', email: 'pair@example.com', phone: '561-555-0122', consent: true });
    await req(p2, 'POST', '/api/register', { name: 'TEST Pair', email: 'pair@example.com', consent: true });
    // ---- someone who never says who they are ----
    const anon = jar();
    await req(anon, 'POST', '/api/reaction', { key: 'T3', kind: 'fav', listing: listing('T3') });

    let out = await crm();
    const rec = (email) => out.leads.filter((l) => l.contact.allEmails.includes(email));
    const client = rec('client@example.com')[0];
    check('client is one record', rec('client@example.com').length === 1);
    check('with both favorites and the search', client.favorites.length === 2 && client.savedSearches.length === 1, JSON.stringify([client.favorites.length, client.savedSearches.length]));
    check('with both phone numbers', client.contact.allPhones.length === (chatOk ? 2 : 1), JSON.stringify(client.contact));
    check('with the chat held before signing in', !chatOk || client.chatTranscripts.length === 1);
    const ids = client.timeline.map((t) => t.ts + t.type + JSON.stringify(t.detail));
    check('with no activity counted twice', new Set(ids).size === ids.length);
    check('caller\'s later phone fills the blank', rec('caller@example.com')[0].phone === '561-555-0177');
    check('caller\'s second email is kept', rec('caller@example.com')[0].contact.allEmails.includes('caller-work@example.com'));
    check('one person in two browsers is one record', rec('pair@example.com').length === 1 && rec('pair@example.com')[0].mergedSiteLeadIds.length === 2);
    check('anonymous visitors stay out unless asked for', !('anonymousVisitors' in out));
    out = await crm('?anonymous=1');
    check('and come through when asked for', out.anonymousVisitors.some((v) => v.favorites.some((f) => f.listingKey === 'T3')));
    check('nothing new right after an export', (await crm('?changed=1')).count === 0);
    await new Promise((res) => setTimeout(res, 1100));
    await req(laptop, 'POST', '/api/reaction', { key: 'T3', kind: 'fav', listing: listing('T3') });
    out = await crm('?changed=1');
    check('a returning client shows up as changed', out.count === 1 && out.leads[0].contact.email === 'client@example.com' && out.leads[0].changedSinceLastExport === true, String(out.count));
    r = await req(owner, 'GET', '/api/admin/export/crm.csv');
    check('spreadsheet formulas arrive as text', !/(^|,)"[=@]/m.test(r.text));
    check('export is owner-only', (await req(jar(), 'GET', '/api/admin/export/crm.json')).status === 401);

    // ---- forgotten password, through the office ----
    r = await req(owner, 'POST', `/admin/api/leads/${client.siteLeadId}/portal-reset`, {}, csrf);
    check('owner can make a reset link', r.status === 200 && /^https:\/\/example\.test\/portal\?reset=/.test(r.body.url), r.text);
    const token = new URL(r.body.url).searchParams.get('reset');
    check('the link isn\'t kept anywhere readable', !fs.readFileSync(path.join(tmp, 'store.json'), 'utf8').includes(token));
    check('no reset link without the CSRF token', (await req(owner, 'POST', `/admin/api/leads/${client.siteLeadId}/portal-reset`, {})).status === 403);
    const fresh = jar();
    r = await req(fresh, 'POST', '/api/auth/reset', { token, newPassword: 'client-pass-9' });
    check('client sets a new password with it', r.status === 200, r.text);
    check('once only', (await req(jar(), 'POST', '/api/auth/reset', { token, newPassword: 'client-pass-8' })).status >= 400);
    check('old password stops working', (await req(jar(), 'POST', '/api/auth/signin', { email: 'client@example.com', password: 'client-pass-1' })).status === 401);
    check('other devices are signed out', (await req(laptop, 'GET', '/api/auth/me')).body.signedIn === false);
    check('and can\'t still read the portal', !(await req(laptop, 'GET', '/api/portal')).body.profile);
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await req(jar(), 'POST', '/api/auth/signin', { email: 'client@example.com', password: 'wrong-' + i })).status;
    check('password guessing is slowed even from many addresses', last === 429, String(last));

    // ---- hostile visitor ids ----
    r = await req({ map: { vid: '__proto__' }, ip: '203.0.113.201' }, 'POST', '/api/reaction', { key: '__proto__', kind: 'fav' });
    check('object-key tricks are refused', r.status === 400);
    check('server is still well', (await req(jar(), 'GET', '/api/portal')).status === 200);

    // ---- pages and crawlers ----
    const v = jar();
    for (const p of ['/nope', '/page/nope', '/community/nope', '/blog/nope', '/community/wellington/nope']) {
      r = await req(v, 'GET', p);
      check(`${p} is a real 404 with a way out`, r.status === 404 && r.text.includes('noindex') && r.text.includes('href="/directory"') && !r.text.includes('rel="canonical"'), String(r.status));
    }
    r = await req(v, 'GET', '/directory/');
    check('trailing slash goes to the one address', r.status === 301 && r.headers.get('location') === '/directory');
    r = await req(v, 'GET', '/robots.txt');
    { const t = typeof r.body === 'string' ? r.body : r.text || JSON.stringify(r.body || r.data || ''); check('search engines may read articles, markets and site data', ['/api/site', '/api/market/', '/api/blog/'].every((x) => t.includes('Allow: ' + x))); }
    check('crawlers may load the data pages need', /^Allow: \/api\/site$/m.test(r.text));
    r = await req(v, 'GET', '/llms.txt');
    check('llms.txt lists the guides', r.status === 200 && r.text.includes('https://example.test/community/wellington'));
    r = await req(v, 'GET', '/api/site');
    check('no fragment links reach the browser', !/href=\\?"\/?#\//.test(r.text));
    const again = await req(v, 'GET', '/api/site', undefined, { 'If-None-Match': r.headers.get('etag') });
    check('unchanged site data isn\'t sent twice', again.status === 304);
    r = await req(v, 'GET', '/assets/hero-second-shore.webp');
    check('webp images are served as images', r.headers.get('content-type') === 'image/webp');
    const xml = (await req(v, 'GET', '/sitemap.xml')).text;
    const areas = [...xml.matchAll(/<loc>https:\/\/example\.test(\/pill\/[^<]+)</g)].map((m) => m[1]);
    const dir = (await req(v, 'GET', '/directory')).text;
    check('every area page is linked from the directory', areas.length > 0 && areas.every((a) => dir.includes(`href="${a}"`)));
  } catch (e) { console.error(e); fails++; } finally {
    srv.kill(); await new Promise((res) => setTimeout(res, 300)); fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (fails) console.log(log.slice(-1500));
  console.log(fails ? `\n${fails} of ${total} FAILED` : `\nALL ${total} PASS`);
  process.exit(fails ? 1 : 0);
})();
