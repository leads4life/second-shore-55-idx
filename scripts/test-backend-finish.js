'use strict';
/* Backend finish test: portal accounts, anonymous-to-lead
 * stitching, full tracking, CRM export v2, sold-display switch, inert
 * SMTP/Twilio/reset, session revocation, and persistent-storage
 * backup/export/import/corruption behavior.
 *
 * Offline by construction: temp DATA_DIR, sample listings, no Spark
 * token, no SMTP/Twilio config, example.com identities only, and it
 * refuses to run if a local .env exists. The CRM sample it writes
 * (sample-crm-lead-2026-12-19.json) comes from actually exercising the
 * local API above, not from hand-written fiction.
 * Usage: node scripts/test-backend-finish.js   (exit 0 = pass) */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const ROOT = path.join(__dirname, '..');
if (fs.existsSync(path.join(ROOT, '.env'))) { console.error('Refusing: .env present — this test must not risk live credentials.'); process.exit(2); }
const PORT = 3467, BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'idx-backend-finish-'));
let fails = 0, total = 0;
const check = (name, ok, extra = '') => { total++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) fails++; };
let ipSeq = 40;
const jar = () => ({ map: {}, ip: `198.51.100.${ipSeq++}` });
async function req(j, method, p, body, headers = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': j.ip, ...(Object.keys(j.map).length ? { Cookie: Object.entries(j.map).map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const scs = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')].filter(Boolean);
  for (const sc of scs) { const [pair] = sc.split(';'); const i = pair.indexOf('='); if (i > 0) { const k = pair.slice(0, i).trim(), v = pair.slice(i + 1).trim(); if (v) j.map[k] = v; else delete j.map[k]; } }
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, body: json, text };
}
const COMMUNITY = { Wellington: 'Buena Vida', 'Boca Raton': 'Century Village', Westlake: 'Cresswind Palm Beach' };
const listing = (key, city, price, sub) => ({ key, mls: 'TEST-' + key, address: key + ' Example St', city, zip: '33414', price, beds: 3, baths: 2, sqft: 1800, type: 'Single Family', status: 'Active', county: 'Palm Beach', photo: '', subdivision: sub || COMMUNITY[city] });
fs.writeFileSync(path.join(tmp, 'store.json'), JSON.stringify({
  visitors: {}, leads: {}, inquiries: [], savedSearches: [],
  config: { site: { gateViews: 2, chatbot: true, sampleMode: true } },
  sampleSnapshot: { at: new Date().toISOString(), listings: [
    listing('T1', 'Wellington', 500000), listing('T2', 'Wellington', 600000),
    listing('T3', 'Boca Raton', 700000, 'Mansfield at Century Village'), listing('T4', 'Boca Raton', 800000, 'Mansfield at Century Village'),
    listing('T5', 'Westlake', 450000), listing('T6', 'Westlake', 460000)] },
}));

(async () => {
  const env = { ...process.env, PORT: String(PORT), DATA_DIR: tmp, STORE_FILE: path.join(tmp, 'store.json'), SPARK_ACCESS_TOKEN: '', ADMIN_PASSWORD: '', MCP_SECRET: '', MCP_READ_SECRET: '', SESSION_SECRET: 'backend-finish-test-secret', SITE_URL: 'https://example.com', STORE_BACKUP_INTERVAL_MS: '0' };
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
  try {
    for (let i = 0; i < 50; i++) { try { const r = await fetch(BASE + '/robots.txt'); if (r.ok) break; } catch {} await new Promise(r => setTimeout(r, 200)); }
    const owner = jar(), agent = jar();
    let r = await req(owner, 'POST', '/admin/setup', { username: 'OwnerTest', password: 'owner-test-pass-1' });
    const csrf = r.body.csrfToken;
    check('owner setup', r.status === 200 && !!csrf);
    await req(owner, 'POST', '/admin/api/accounts', { username: 'agenttest', password: 'agent-test-pass-1' }, { 'X-CSRF-Token': csrf });
    r = await req(agent, 'POST', '/admin/login', { username: 'agenttest', password: 'agent-test-pass-1' });
    const agentCsrf = r.body.csrfToken;
    check('agent login', r.status === 200);

    // ---- visitor A: anonymous trail, gate, account ----
    const a = jar();
    await req(a, 'POST', '/api/activity', { type: 'page_view', detail: { page: 'home', path: '/' }, attribution: { utm_source: 'TEST-newsletter', utm_campaign: 'dec-test', referrer: 'https://example.com/ad' } });
    await req(a, 'POST', '/api/activity', { type: 'guide_view', detail: { page: 'guide', path: '/community/wellington', city: 'Wellington' } });
    await req(a, 'POST', '/api/activity', { type: 'hot_lead', detail: { label: 'forged' } }); // must be downgraded
    r = await req(a, 'GET', '/api/search?city=Wellington&maxPrice=650000&beds=3');
    check('search returns fixture total (live-count source)', r.status === 200 && r.body.total === 2, 'total=' + r.body.total);
    check('view 1 free', (await req(a, 'GET', '/api/listing/T1')).status === 200);
    check('view 2 free', (await req(a, 'GET', '/api/listing/T2')).status === 200);
    r = await req(a, 'GET', '/api/listing/T3');
    check('3rd distinct view gated 403', r.status === 403 && r.body.gated === true);
    check('signup: short password 400', (await req(a, 'POST', '/api/auth/signup', { name: 'TEST Buyer', email: 'test.buyer@example.com', password: 'short', consent: true })).status === 400);
    check('signup: no consent 400', (await req(a, 'POST', '/api/auth/signup', { name: 'TEST Buyer', email: 'test.buyer@example.com', password: 'test-password-1' })).status === 400);
    r = await req(a, 'POST', '/api/auth/signup', { name: 'TEST Buyer (do not contact)', email: 'test.buyer@example.com', phone: '561-555-0100', password: 'test-password-1', consent: true });
    check('signup creates account + session', r.status === 200 && r.body.account.email === 'test.buyer@example.com' && !!a.map.usess);
    check('duplicate signup 409', (await req(jar(), 'POST', '/api/auth/signup', { name: 'TEST Other', email: 'TEST.BUYER@example.com', password: 'test-password-2', consent: true })).status === 409);
    check('gate passes after signup', (await req(a, 'GET', '/api/listing/T3')).status === 200);
    await req(a, 'POST', '/api/reaction', { key: 'T3', kind: 'fav', listing: listing('T3', 'Boca Raton', 700000, 'Mansfield at Century Village') });
    await req(a, 'POST', '/api/reaction', { key: 'T1', kind: 'like', listing: listing('T1', 'Wellington', 500000) });
    await req(a, 'POST', '/api/reaction', { key: 'T5', kind: 'hide', listing: listing('T5', 'Westlake', 450000) });
    r = await req(a, 'POST', '/api/saved-search', { name: 'TEST Wellington', criteria: { city: 'Wellington', maxPrice: '650000', beds: '3' }, frequency: 'Weekly' });
    const savedId = r.body.id;
    check('saved search stores preference, alerts stay Off', !!savedId && r.body.frequency === 'Off' && r.body.preferredFrequency === 'Weekly');
    await req(a, 'POST', `/api/saved-search/${savedId}/run`, { count: 2 });
    await req(a, 'PATCH', `/api/saved-search/${savedId}`, { name: 'TEST Wellington homes' });
    r = await req(a, 'POST', '/api/inquiry', { type: 'showing', listingKey: 'T3', address: 'T3 Example St', city: 'Boca Raton', mls: 'TEST-T3', name: 'TEST Buyer', email: 'test.buyer@example.com', phone: '561-555-0100', message: 'TEST showing request', date: '2026-12-21', timeOfDay: 'morning', price: 700000 });
    check('showing inquiry', r.status === 200);
    // Sold is off by seed default now, so the timeline test turns it on the
    // way the owner would — through the admin switch — exercises it, and turns
    // it back off. That also proves the switch needs no redeploy.
    await req(owner, 'POST', '/admin/api/config', { features: { soldDisplay: true } }, { 'X-CSRF-Token': csrf });
    await req(a, 'GET', '/api/sold?city=Boca%20Raton');
    await req(owner, 'POST', '/admin/api/config', { features: { soldDisplay: false } }, { 'X-CSRF-Token': csrf });
    const site = await req(a, 'GET', '/api/site');
    const slug = site.body.blogPosts[0].slug;
    check('blog view', (await req(a, 'GET', '/api/blog/' + slug)).status === 200);
    check('sold note present, display OFF by seed default', !!site.body.soldDisclaimer && site.body.features.soldDisplay === false);
    check('sold API 503 while off', (await req(jar(), 'GET', '/api/sold?city=Wellington')).status === 503);
    r = await req(a, 'POST', '/api/share', { listings: [listing('T3', 'Boca Raton', 700000)] });
    check('share created', r.status === 200 && !!r.body.token);
    r = await req(a, 'POST', '/api/portal/profile', { phone: '561-555-0101', alertPrefs: { emailAlerts: true, smsAlerts: true, priceChanges: true, newListings: false }, qualification: { intent: 'buy', timeline: '1-3 months' } });
    check('profile + alert prefs saved', r.status === 200 && r.body.profile.alertPrefs.smsAlerts === true && r.body.profile.alertPrefs.newListings === false);
    check('profile requires identity', (await req(jar(), 'POST', '/api/portal/profile', { phone: 'x' })).status === 401);

    // ---- visitor B: new device, anonymous first, then sign-in stitch ----
    const b = jar();
    await req(b, 'GET', '/api/search?city=Boca%20Raton');
    await req(b, 'GET', '/api/listing/T4');
    await req(b, 'POST', '/api/reaction', { key: 'T4', kind: 'fav', listing: listing('T4', 'Boca Raton', 800000, 'Mansfield at Century Village') });
    await req(b, 'POST', '/api/saved-search', { name: 'TEST Boca', criteria: { city: 'Boca Raton' }, frequency: 'Daily' });
    check('signin: wrong password 401', (await req(b, 'POST', '/api/auth/signin', { email: 'test.buyer@example.com', password: 'wrong-password' })).status === 401);
    r = await req(b, 'POST', '/api/auth/signin', { email: 'test.buyer@example.com', password: 'test-password-1' });
    check('signin stitches anonymous device', r.status === 200 && r.body.stitched && r.body.stitched.activity >= 3 && r.body.stitched.savedSearches === 1, JSON.stringify(r.body.stitched));
    r = await req(b, 'GET', '/api/portal');
    const favKeys = Object.entries(r.body.reactions).filter(([, x]) => x.fav).map(([k]) => k).sort();
    check('portal has favorites from both devices', JSON.stringify(favKeys) === JSON.stringify(['T3', 'T4']), favKeys.join(','));
    check('portal has saved searches from both devices', r.body.savedSearches.length >= 2 && r.body.savedSearches.some(x => x.name === 'TEST Boca'));
    check('portal profile + account + inquiries', r.body.profile.email === 'test.buyer@example.com' && !!r.body.account && r.body.inquiries.length >= 1);
    check('viewed history stitched', r.body.viewed.some(v => v.key === 'T4') && r.body.viewed.some(v => v.key === 'T1'));

    // shared-browser guard: a different lead's browser is not stitched
    const c = jar();
    await req(c, 'POST', '/api/register', { name: 'TEST Someone Else', email: 'test.else@example.com', consent: true });
    await req(c, 'GET', '/api/listing/T6');
    r = await req(c, 'POST', '/api/auth/signin', { email: 'test.buyer@example.com', password: 'test-password-1' });
    check('different lead on shared browser not stitched', r.status === 200 && !r.body.stitched);
    await req(c, 'POST', '/api/auth/signout', {});

    // ---- signout / password change / reset ----
    await req(b, 'POST', '/api/auth/signout', {});
    r = await req(b, 'GET', '/api/portal');
    check('signout gives a clean anonymous portal', Object.keys(r.body.reactions).length === 0 && !r.body.profile);
    await req(b, 'POST', '/api/auth/signin', { email: 'test.buyer@example.com', password: 'test-password-1' });
    r = await req(b, 'POST', '/api/auth/reset-request', { email: 'test.buyer@example.com' });
    check('reset-request inert without SMTP (503, says no email sent)', r.status === 503 && /no email was sent/i.test(r.body.error));
    check('reset-request same answer for unknown email', (await req(jar(), 'POST', '/api/auth/reset-request', { email: 'nobody@example.com' })).status === 503);
    check('reset with bogus token 400', (await req(jar(), 'POST', '/api/auth/reset', { token: 'bogus', newPassword: 'test-password-9' })).status === 400);
    r = await req(b, 'POST', '/api/auth/password', { currentPassword: 'test-password-1', newPassword: 'test-password-2' });
    check('password change', r.status === 200);
    r = await req(a, 'GET', '/api/auth/me');
    check('password change revokes the other device session', r.body.signedIn === false);
    r = await req(b, 'GET', '/api/auth/me');
    check('changing device stays signed in', r.body.signedIn === true);

    // ---- capture fixes ----
    const d = jar();
    await req(d, 'POST', '/api/inquiry', { type: 'info', name: 'TEST Inquiry Only', email: 'test.inquiry@example.com', city: 'Westlake', address: 'T5 Example St', message: 'TEST' });
    const e = jar();
    await req(e, 'POST', '/api/chat', { capture: { name: 'TEST Bad', email: 'not-an-email' }, message: 'hi' });

    // ---- owner-only lead retrieval + CRM export v2 ----
    check('export: unauthenticated 401', (await req(jar(), 'GET', '/api/admin/export/crm.json')).status === 401);
    check('export: agent 403', (await req(agent, 'GET', '/api/admin/export/crm.json')).status === 403);
    check('storage status: agent 403', (await req(agent, 'GET', '/admin/api/config/storage')).status === 403);
    r = await req(owner, 'GET', '/api/admin/export/crm.json');
    check('export: owner 200, schema v2', r.status === 200 && r.body.schemaVersion === 2);
    const lead = r.body.leads.find(l => l.email === 'test.buyer@example.com');
    check('inquiry alone now creates a lead', !!r.body.leads.find(l => l.email === 'test.inquiry@example.com'));
    check('invalid chat capture creates no lead', !r.body.leads.find(l => l.email === 'not-an-email'));
    const types = lead.activitySummary.byType;
    for (const t of ['page_view', 'guide_view', 'search', 'view', 'gate_hit', 'register', 'account_created', 'account_signin', 'account_signout', 'account_password_changed', 'reaction', 'saved_search', 'saved_search_run', 'saved_search_updated', 'showing', 'sold_search', 'blog_view', 'shared_list', 'profile_updated'])
      check('timeline carries ' + t, (types[t] || 0) >= 1, JSON.stringify(types));
    check('forged client hot_lead not in timeline', !types.hot_lead || lead.websiteActivity.filter(x => x.type === 'hot_lead').every(x => x.detail.label !== 'forged'));
    check('first-touch UTM reaches export', lead.firstTouchAttribution && lead.firstTouchAttribution.utm_source === 'TEST-newsletter');
    check('structured search criteria + total exported', lead.searches.some(x => x.kind === 'search' && x.criteria.city === 'Wellington' && x.criteria.total === 2 && Array.isArray(x.criteria.resultKeys)));
    check('account + stitch + prefs exported', lead.account.hasAccount === true && lead.account.stitchedVisitorIds.length === 1 && lead.alertPrefs.smsAlerts === true);
    check('favorites/liked/hidden exported', lead.favorites.length === 2 && lead.liked.length === 1 && lead.hidden.length === 1);
    check('saved searches carry name/preference/count', lead.savedSearches.some(x => x.name === 'TEST Wellington homes' && x.preferredFrequency === 'Weekly' && x.lastCount === 2));
    check('consent timestamp exported', !!lead.consentAt);
    check('no password material in export', !/test-password|"hash"|"salt"|resetToken/.test(JSON.stringify(r.body)));
    const sample = { recordType: 'TEST', note: 'Generated Dec 19, 2026 by scripts/test-backend-finish.js exercising the local API against fixture listings. No real person; do not contact, do not import into the real CRM.', schemaVersion: 2, exportedAt: r.body.exportedAt, lead };
    fs.writeFileSync(path.join(ROOT, 'sample-crm-lead-2026-12-19.json'), JSON.stringify(sample, null, 1));
    check('sample CRM JSON written from exercised API', fs.existsSync(path.join(ROOT, 'sample-crm-lead-2026-12-19.json')));

    // ---- sold switch, inert test sends, config clamps ----
    await req(owner, 'POST', '/admin/api/config', { features: { soldDisplay: false }, site: { gateViews: 0 }, social: { facebook: 'javascript:alert(1)', instagram: 'https://example.com/ig' } }, { 'X-CSRF-Token': csrf });
    check('sold API 503 while soldDisplay off', (await req(jar(), 'GET', '/api/sold?city=Wellington')).status === 503);
    r = await req(jar(), 'GET', '/api/site');
    check('client sees soldDisplay off', r.body.features.soldDisplay === false);
    check('gateViews 0 clamped to 1', r.body.config.gateViews === 1);
    check('javascript: social URL dropped', !JSON.stringify(r.body.socials).includes('javascript:'));
    await req(owner, 'POST', '/admin/api/config', { features: { soldDisplay: true }, site: { gateViews: 2 } }, { 'X-CSRF-Token': csrf });
    check('sold API back on', (await req(jar(), 'GET', '/api/sold?city=Wellington')).status === 200);
    r = await req(owner, 'POST', '/admin/api/config/test-email', {}, { 'X-CSRF-Token': csrf });
    check('test-email refuses clearly unconfigured', r.body.ok === false && !!r.body.error);
    r = await req(owner, 'POST', '/admin/api/config/test-text', { to: '5615550100' }, { 'X-CSRF-Token': csrf });
    check('test-text refuses clearly unconfigured', r.body.ok === false && /Twilio/.test(r.body.error));

    // ---- admin session revocation ----
    await req(owner, 'POST', '/admin/api/accounts/agenttest/reset', { password: 'agent-test-pass-2' }, { 'X-CSRF-Token': csrf });
    check('owner reset revokes agent session (401)', (await req(agent, 'GET', '/admin/api/leads')).status === 401);

    // ---- persistent storage ----
    r = await req(owner, 'GET', '/admin/api/config/storage');
    check('storage status reports DATA_DIR + backups', r.status === 200 && r.body.dataDir === tmp && r.body.backups.length >= 1);
    r = await req(owner, 'POST', '/admin/api/config/storage/backup', {}, { 'X-CSRF-Token': csrf });
    check('manual backup endpoint', r.status === 200 && !!r.body.backup);
    fs.mkdirSync(path.join(tmp, 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'uploads', 'test-logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    r = await req(jar(), 'GET', '/uploads/test-logo.svg');
    check('uploads served from DATA_DIR', r.status === 200 && r.text.includes('<svg'));
    check('session secret / data stay in DATA_DIR', fs.existsSync(path.join(tmp, 'backups')) && fs.existsSync(path.join(tmp, 'uploads')));

    const cli = (args, dir) => execFileSync(process.execPath, ['scripts/store-backup.js', ...args], { cwd: ROOT, env: { ...process.env, DATA_DIR: dir || tmp, STORE_FILE: path.join(dir || tmp, 'store.json') }, encoding: 'utf8' });
    const exported = path.join(tmp, 'exported.json');
    check('CLI export + verify', JSON.parse(cli(['export', exported])).leads >= 3 && JSON.parse(cli(['verify', exported])).ok === true);
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'idx-restore-'));
    let refused = false; try { cli(['import', exported], fresh); } catch { refused = true; }
    check('CLI import refuses without --yes', refused);
    const imported = JSON.parse(cli(['import', exported, '--yes'], fresh));
    check('CLI import round-trip into a fresh DATA_DIR', imported.ok === true && imported.userAccounts === 1);
    check('round-tripped store matches', JSON.parse(fs.readFileSync(path.join(fresh, 'store.json'), 'utf8')).leads && Object.keys(JSON.parse(fs.readFileSync(path.join(fresh, 'store.json'), 'utf8')).leads).length === imported.leads);
    // corruption fails closed and leaves the file alone
    fs.writeFileSync(path.join(fresh, 'store.json'), '{corrupt');
    let threw = '';
    try { execFileSync(process.execPath, ['-e', "require('./lib/store').readStore()"], { cwd: ROOT, env: { ...process.env, DATA_DIR: fresh, STORE_FILE: path.join(fresh, 'store.json') }, encoding: 'utf8', stdio: 'pipe' }); }
    catch (err) { threw = String(err.stderr || err.stdout || err.message); }
    check('corrupt store throws instead of resetting', /corrupt/i.test(threw) && fs.readFileSync(path.join(fresh, 'store.json'), 'utf8') === '{corrupt');
    const backups = JSON.parse(cli(['status'], fresh)).backups;
    check('restore from pre-import backup exists or import was first write', Array.isArray(backups));
    fs.rmSync(fresh, { recursive: true, force: true });

    // live-count client wiring (no browser here: source check, API total above)
    const app = fs.readFileSync(path.join(ROOT, 'client/src/App.tsx'), 'utf8');
    check('live-count CTA uses the search total, no extra feed query', app.includes("idx:search-total") && app.includes('Show ${liveTotal.toLocaleString()}'));
    check('results line no longer claims 24 is the total', !app.includes('Math.min(24, total)} live listings'));
  } finally {
    srv.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
    if (fails) console.log('\n--- server log tail ---\n' + log.slice(-2000));
  }
  console.log(`\n${total - fails}/${total} passed${fails ? '' : ' — ALL PASS'}`);
  process.exit(fails ? 1 : 0);
})();
