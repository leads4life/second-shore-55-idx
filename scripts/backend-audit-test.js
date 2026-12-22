// Offline back-end audit test (2026-12-12): boots server.js on a scratch
// port with an isolated temp store, sample listings only, no Spark token,
// no SMTP/Twilio/MCP secrets, example.com agents only. Zero live calls:
// refuses to run if a local .env exists (it could refill a real token).
// Usage: node scripts/backend-audit-test.js   (exit 0 = pass)
const { spawn } = require('node:child_process');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = path.join(__dirname, '..');
if (fs.existsSync(path.join(ROOT, '.env'))) { console.error('Refusing: .env present — offline audit must not risk live credentials.'); process.exit(2); }
const PORT = 3461, BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'idx-backend-audit-'));
let fails = 0, total = 0;
const check = (name, ok, extra = '') => { total++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) fails++; };
let ipSeq = 10;
const jar = () => ({ map: {}, ip: `198.51.100.${ipSeq++}` });
async function req(j, method, p, body, headers = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': j.ip, ...(Object.keys(j.map).length ? { Cookie: Object.entries(j.map).map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const scs = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')].filter(Boolean);
  for (const sc of scs) { const [pair] = sc.split(';'); const i = pair.indexOf('='); if (i > 0) { const k = pair.slice(0, i).trim(), v = pair.slice(i + 1).trim(); if (v) j.map[k] = v; else delete j.map[k]; } }
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, body: json, text, headers: r.headers, setCookie: scs.join(' | ') };
}
const COMMUNITY = { Wellington: 'Buena Vida', 'Boca Raton': 'Century Village', Westlake: 'Cresswind Palm Beach' };
const listing = (key, city, price) => ({ key, mls: 'B' + key, address: key + ' Example St', city, zip: '33414', price, beds: 3, baths: 2, sqft: 1800, type: 'Single Family', status: 'Active', county: 'Palm Beach', photo: '', subdivision: COMMUNITY[city] });
const old = new Date(Date.now() - 3 * 864e5).toISOString();
const seed = {
  visitors: {
    'idle-visitor': { id: 'idle-visitor', createdAt: old, lastActiveAt: old, viewCount: 0, viewedKeys: [], reactions: {}, activity: [{ ts: old, type: 'assigned', detail: { agentName: 'Agent One' } }] },
    'acted-visitor': { id: 'acted-visitor', createdAt: old, lastActiveAt: new Date().toISOString(), viewCount: 1, viewedKeys: ['L1'], reactions: {}, activity: [{ ts: old, type: 'assigned', detail: { agentName: 'Agent One' } }, { ts: new Date().toISOString(), type: 'view', detail: { key: 'L1' } }] },
    'pond-visitor': { id: 'pond-visitor', createdAt: old, lastActiveAt: old, viewCount: 0, viewedKeys: [], reactions: {}, activity: [] }
  },
  leads: {
    'idle-lead': { id: 'idle-lead', visitorId: 'idle-visitor', name: 'Idle Example', email: 'idle@example.com', phone: '', method: 'Manual', registeredAt: old, assignedAgent: { name: 'Agent One', email: 'one@example.com', at: old, method: 'round-robin' } },
    'acted-lead': { id: 'acted-lead', visitorId: 'acted-visitor', name: 'Acted Example', email: 'acted@example.com', phone: '', method: 'Manual', registeredAt: old, assignedAgent: { name: 'Agent One', email: 'one@example.com', at: old, method: 'round-robin' } },
    'pond-lead': { id: 'pond-lead', visitorId: 'pond-visitor', name: 'Pond Example', email: 'pond@example.com', phone: '', method: 'Manual', registeredAt: old }
  },
  config: { site: { gateViews: 2, chatbot: true, sampleMode: true }, analytics: { metaPixelId: '1234567890', googleTagId: 'G-EXAMPLE' }, crmWebhook: { url: 'http://127.0.0.1:9/hook', secret: '' } },
  sampleSnapshot: { at: old, listings: [listing('L1', 'Wellington', 500000), listing('L2', 'Wellington', 600000), listing('L3', 'Boca Raton', 700000), listing('L4', 'Boca Raton', 800000)] }
};
fs.writeFileSync(path.join(tmp, 'store.json'), JSON.stringify(seed));

(async () => {
  const env = { ...process.env, PORT: String(PORT), DATA_DIR: tmp, STORE_FILE: path.join(tmp, 'store.json'), SPARK_ACCESS_TOKEN: '', ADMIN_PASSWORD: '', MCP_SECRET: '', MCP_READ_SECRET: '', MCP_ALLOW_ADMIN: '0', SESSION_SECRET: 'backend-audit-test-secret', SITE_URL: 'https://example.com' };
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
  const owner = jar(), agent = jar();
  let ownerCsrf = '', agentCsrf = '';
  const cfg = async (body) => { const r = await req(owner, 'POST', '/admin/api/config', body, { 'X-CSRF-Token': ownerCsrf }); if (r.status !== 200) throw new Error('config failed ' + r.status + ' ' + r.text); return r; };
  const ownerLeads = async () => (await req(owner, 'GET', '/admin/api/leads')).body.leads;
  const byEmail = async (email) => (await ownerLeads()).find(l => l.email === email);
  const register = async (email, extra = {}) => { const j = jar(); const r = await req(j, 'POST', '/api/register', { name: 'Example Person', email, consent: true, ...extra }); return { j, r }; };
  try {
    for (let i = 0; i < 50; i++) { try { const r = await fetch(BASE + '/robots.txt'); if (r.ok) break; } catch {} await new Promise(r => setTimeout(r, 200)); }

    // ---- owner setup / login rules ----
    let r = await req(owner, 'GET', '/admin/api/auth-state');
    check('auth-state: setup required, signed out', r.body.setupRequired === true && r.body.signedIn === false);
    check('setup: username <3 rejected', (await req(jar(), 'POST', '/admin/setup', { username: 'ab', password: 'long-enough-1' })).status === 400);
    check('setup: password <8 rejected', (await req(jar(), 'POST', '/admin/setup', { username: 'owner1', password: 'short' })).status === 400);
    r = await req(owner, 'POST', '/admin/setup', { username: 'Owner1', password: 'owner-pass-123' });
    ownerCsrf = r.body.csrfToken || '';
    check('setup: first account is owner + CSRF + HttpOnly/SameSite cookie', r.status === 200 && !!ownerCsrf && /HttpOnly/.test(r.setCookie) && /SameSite=Lax/.test(r.setCookie));
    check('setup: second setup refused 409', (await req(jar(), 'POST', '/admin/setup', { username: 'second', password: 'second-pass-123' })).status === 409);
    check('login: wrong password 401', (await req(jar(), 'POST', '/admin/login', { username: 'Owner1', password: 'wrong-pass-123' })).status === 401);
    const owner2 = jar(); r = await req(owner2, 'POST', '/admin/login', { username: 'owner1', password: 'owner-pass-123' });
    check('login: owner username case-insensitive, role owner', r.status === 200 && r.body.role === 'owner');
    check('accounts: agent password <8 rejected', (await req(owner, 'POST', '/admin/api/accounts', { username: 'agent1', password: 'short' }, { 'X-CSRF-Token': ownerCsrf })).status === 400);
    check('accounts: owner creates agent', (await req(owner, 'POST', '/admin/api/accounts', { username: 'agent1', password: 'agent-pass-123' }, { 'X-CSRF-Token': ownerCsrf })).status === 200);
    check('accounts: duplicate agent username rejected', (await req(owner, 'POST', '/admin/api/accounts', { username: 'AGENT1', password: 'agent-pass-456' }, { 'X-CSRF-Token': ownerCsrf })).status === 400);
    check('accounts: agent cannot reuse owner username', (await req(owner, 'POST', '/admin/api/accounts', { username: 'OWNER1', password: 'agent-pass-456' }, { 'X-CSRF-Token': ownerCsrf })).status === 400);
    r = await req(agent, 'POST', '/admin/login', { username: 'agent1', password: 'agent-pass-123' });
    agentCsrf = r.body.csrfToken || '';
    check('login: agent role', r.status === 200 && r.body.role === 'agent' && !!agentCsrf);

    // ---- agent vs owner permissions ----
    const ownerOnlyCalls = [
      ['GET', '/admin/api/config'], ['POST', '/admin/api/config', {}], ['GET', '/admin/api/accounts'],
      ['GET', '/admin/api/best-fit?city=Wellington'], ['GET', '/api/admin/export/crm.json'],
      ['POST', '/admin/api/leads/pond-lead/assign', { agentEmail: 'one@example.com' }],
      ['POST', '/admin/api/leads/pond-lead/notes', { text: 'x' }], ['GET', '/admin/api/mcp/status'],
      ['POST', '/admin/api/branding/reset', { target: 'logo' }], ['POST', '/admin/api/sample/refresh', {}],
      ['POST', '/admin/api/future-onboarding/idx-token', { token: 'example-token-123' }],
      ['GET', '/admin/api/config/change-log']
    ];
    for (const [m, p, b] of ownerOnlyCalls) {
      const rr = await req(agent, m, p, b, { 'X-CSRF-Token': agentCsrf });
      check(`agent blocked 403: ${m} ${p.split('?')[0]}`, rr.status === 403, 'status ' + rr.status);
    }
    r = await req(agent, 'GET', '/admin/api/leads');
    check('agent lead list is summary-only (no activity/notes/inquiries)', r.status === 200 && r.body.leads.length >= 3 && r.body.leads.every(l => !('activity' in l) && !('notes' in l) && !('inquiries' in l) && !('savedSearches' in l)));
    r = await req(owner, 'GET', '/admin/api/leads');
    check('owner lead list has detail', r.status === 200 && r.body.leads.some(l => Array.isArray(l.activity)));
    check('unauthenticated admin 401', (await req(jar(), 'GET', '/admin/api/leads')).status === 401);
    check('owner config POST without CSRF 403', (await req(owner, 'POST', '/admin/api/config', {})).status === 403);
    check('agent CMS POST with wrong CSRF 403', (await req(agent, 'POST', '/admin/api/pages', {}, { 'X-CSRF-Token': 'wrong-token-value-123456' })).status === 403);
    check('agent CMS POST with owner CSRF 403', (await req(agent, 'POST', '/admin/api/pages', {}, { 'X-CSRF-Token': ownerCsrf })).status === 403);
    // forged sessions: role in payload is not trusted; unknown/expired refused
    const forge = (payload) => { const p = Buffer.from(JSON.stringify(payload)).toString('base64url'); return p + '.' + crypto.createHmac('sha256', 'backend-audit-test-secret').update(p).digest('base64url'); };
    const forged = jar(); forged.map.session = forge({ admin: true, agent: 'agent1', role: 'owner', csrf: 'forged-csrf-token-value', exp: Date.now() + 60000 });
    check('forged role=owner for agent account still 403 on config', (await req(forged, 'GET', '/admin/api/config')).status === 403);
    const unknown = jar(); unknown.map.session = forge({ admin: true, agent: 'ghost', role: 'owner', csrf: 'x'.repeat(24), exp: Date.now() + 60000 });
    check('session for unknown account 401', (await req(unknown, 'GET', '/admin/api/leads')).status === 401);
    const expired = jar(); expired.map.session = forge({ admin: true, agent: 'Owner1', role: 'owner', csrf: 'x'.repeat(24), exp: Date.now() - 1000 });
    check('expired session 401', (await req(expired, 'GET', '/admin/api/leads')).status === 401);
    const tampered = jar(); tampered.map.session = (owner.map.session || 'a.b').slice(0, -2) + 'zz';
    check('tampered session signature 401', (await req(tampered, 'GET', '/admin/api/leads')).status === 401);
    // change password (agent, own only)
    check('change-password: wrong current 400', (await req(agent, 'POST', '/admin/api/change-password', { currentPassword: 'nope-nope', newPassword: 'agent-pass-999' }, { 'X-CSRF-Token': agentCsrf })).status === 400);
    check('change-password: short new 400', (await req(agent, 'POST', '/admin/api/change-password', { currentPassword: 'agent-pass-123', newPassword: 'short' }, { 'X-CSRF-Token': agentCsrf })).status === 400);
    check('change-password: valid', (await req(agent, 'POST', '/admin/api/change-password', { currentPassword: 'agent-pass-123', newPassword: 'agent-pass-999' }, { 'X-CSRF-Token': agentCsrf })).status === 200);
    check('change-password: old password no longer logs in', (await req(jar(), 'POST', '/admin/login', { username: 'agent1', password: 'agent-pass-123' })).status === 401);
    const agent2 = jar(); r = await req(agent2, 'POST', '/admin/login', { username: 'agent1', password: 'agent-pass-999' });
    check('change-password: new password logs in', r.status === 200); agent.map = agent2.map; agentCsrf = r.body.csrfToken;

    // ---- lead capture validation ----
    check('register: empty rejected 400', (await req(jar(), 'POST', '/api/register', {})).status === 400);
    check('register: bad email rejected 400', (await req(jar(), 'POST', '/api/register', { name: 'Ex', email: 'not-an-email', consent: true })).status === 400);
    check('register: missing name rejected 400', (await req(jar(), 'POST', '/api/register', { email: 'noname@example.com', consent: true })).status === 400);
    check('register: no consent rejected 400', (await req(jar(), 'POST', '/api/register', { name: 'Ex', email: 'noconsent@example.com' })).status === 400);
    const reg1 = await register('reg1@example.com');
    check('register: valid 200 + consent timestamp recorded', reg1.r.status === 200 && !!(await byEmail('reg1@example.com'))?.consentAt);
    const regAgain = await req(reg1.j, 'POST', '/api/register', { name: 'Other Name', email: 'other@example.com', consent: true });
    const me = await req(reg1.j, 'GET', '/api/me');
    check('register: repeat keeps original lead, no duplicate', regAgain.status === 200 && me.body.lead.email === 'reg1@example.com' && (await ownerLeads()).filter(l => l.email === 'other@example.com').length === 0);
    check('register: social method blocked while socialSignIn off (503)', (await req(jar(), 'POST', '/api/register', { name: 'Ex', email: 'soc@example.com', method: 'Google', consent: true })).status === 503);
    check('contact: missing fields 400', (await req(jar(), 'POST', '/api/contact', { firstName: 'Ex' })).status === 400);
    check('contact: bad email 400', (await req(jar(), 'POST', '/api/contact', { firstName: 'Ex', email: 'bad', message: 'hi', consent: true })).status === 400);
    check('contact: no consent 400', (await req(jar(), 'POST', '/api/contact', { firstName: 'Ex', email: 'c@example.com', message: 'hi' })).status === 400);
    check('contact: valid 200', (await req(jar(), 'POST', '/api/contact', { firstName: 'Ex', lastName: 'Ample', email: 'contact1@example.com', message: 'Hello', consent: true })).status === 200);
    check('inquiry: empty rejected 400', (await req(jar(), 'POST', '/api/inquiry', {})).status === 400);
    check('inquiry: bad email rejected 400', (await req(jar(), 'POST', '/api/inquiry', { name: 'Ex', email: 'bad' })).status === 400);
    check('inquiry: valid 200', (await req(jar(), 'POST', '/api/inquiry', { type: 'info', name: 'Ex', email: 'inq1@example.com', city: 'Wellington', address: 'L1 Example St', message: 'Interested' })).status === 200);
    check('seller estimate: no city/ZIP 400', (await req(jar(), 'POST', '/api/seller/estimate', {})).status === 400);
    check('seller estimate: bad ZIP only 400', (await req(jar(), 'POST', '/api/seller/estimate', { zip: 'abc' })).status === 400);
    check('seller submit: empty rejected 400', (await req(jar(), 'POST', '/api/seller/submit', {})).status === 400);
    check('seller submit: bad capture email 400', (await req(jar(), 'POST', '/api/seller/submit', { address: '1 Example St', capture: { name: 'Ex', email: 'bad' } })).status === 400);
    check('seller submit: valid 200 + seller tag', (await req(jar(), 'POST', '/api/seller/submit', { address: '1 Example St', city: 'Wellington', capture: { name: 'Ex', email: 'seller1@example.com' } })).status === 200 && ((await byEmail('seller1@example.com'))?.tags || []).includes('seller'));
    check('qualify: unregistered 400', (await req(jar(), 'POST', '/api/register/qualify', { intent: 'Buy' })).status === 400);
    check('qualify: registered 200', (await req(reg1.j, 'POST', '/api/register/qualify', { intent: 'Buy', timeline: '3 months' })).status === 200);
    check('open-house RSVP: blocked while off 503', (await req(jar(), 'POST', '/api/open-house/rsvp', { name: 'Ex', phone: '555-0100' })).status === 503);

    // ---- distribution routing / pond / claim / idle ----
    const roster = [
      { name: 'Agent One', email: 'one@example.com', active: true, areas: [] },
      { name: 'Agent Two', email: 'two@example.com', active: true, areas: [] },
      { name: 'Area Agent', email: 'area@example.com', active: true, areas: ['Wellington'] },
      { name: 'Inactive Agent', email: 'inactive@example.com', active: false, areas: ['Wellington'] },
      { name: 'Bad Email', email: 'not-an-email', active: true, areas: [] },
      { name: 'Dupe', email: 'ONE@example.com', active: true, areas: [] }
    ];
    await cfg({ features: { leadDistribution: true }, distribution: { agents: roster, pointer: 0, idleReassignHours: 0 } });
    r = await req(owner, 'GET', '/admin/api/config');
    check('roster normalize: invalid + duplicate emails dropped', r.body.config.distribution.agents.length === 4, 'agents ' + r.body.config.distribution.agents.length);
    await register('area-lead@example.com', { city: 'Wellington' });
    check('distribution: area match wins over round-robin', (await byEmail('area-lead@example.com'))?.assignedAgent?.email === 'area@example.com');
    await register('rr1@example.com', { city: 'Delray Beach' });
    check('distribution: round-robin pointer untouched by area match', (await byEmail('rr1@example.com'))?.assignedAgent?.email === 'one@example.com');
    await register('rr2@example.com', { city: 'Delray Beach' });
    check('distribution: round-robin advances', (await byEmail('rr2@example.com'))?.assignedAgent?.email === 'two@example.com');
    const rr1 = await byEmail('rr1@example.com');
    check('distribution: email-off assignment notification pending (no send)', (rr1.activity || []).some(a => a.type === 'assignment_notification' && a.detail.status === 'pending'));
    check('crm webhook off: no webhook attempt logged', !(rr1.activity || []).some(a => a.type === 'crm_webhook'));
    // price/source/cap eligibility -> pond
    await cfg({ distribution: { agents: [
      { name: 'Capped Agent', email: 'capped@example.com', active: true, areas: [], dailyCap: 1 },
      { name: 'Backup Agent', email: 'backup@example.com', active: true, areas: [] }
    ], pointer: 0, idleReassignHours: 0 } });
    await register('cap1@example.com'); await register('cap2@example.com');
    check('distribution: daily cap diverts to next eligible', (await byEmail('cap1@example.com'))?.assignedAgent?.email === 'capped@example.com' && (await byEmail('cap2@example.com'))?.assignedAgent?.email === 'backup@example.com');
    await cfg({ distribution: { agents: [{ name: 'Only Agent', email: 'only@example.com', active: true, areas: [], dailyCap: 1 }], pointer: 0, idleReassignHours: 0 } });
    await register('pond1@example.com'); await register('pond2@example.com');
    const pond2 = await byEmail('pond2@example.com');
    check('distribution: all capped -> pond (unassigned)', (await byEmail('pond1@example.com'))?.assignedAgent?.email === 'only@example.com' && !pond2.assignedAgent);
    check('claim: unknown roster agent 400', (await req(agent, 'POST', `/admin/api/leads/${pond2.id}/claim`, { agentEmail: 'ghost@example.com' }, { 'X-CSRF-Token': agentCsrf })).status === 400);
    r = await req(agent, 'POST', `/admin/api/leads/${pond2.id}/claim`, { agentEmail: 'only@example.com' }, { 'X-CSRF-Token': agentCsrf });
    check('claim: pond lead claimed, method=claim', r.status === 200 && r.body.assignedAgent.method === 'claim');
    check('claim: already-assigned lead 400', (await req(agent, 'POST', `/admin/api/leads/${pond2.id}/claim`, { agentEmail: 'only@example.com' }, { 'X-CSRF-Token': agentCsrf })).status === 400);
    // idle reassignment (seeded untouched vs acted)
    await cfg({ distribution: { agents: [
      { name: 'Agent One', email: 'one@example.com', active: true, areas: [] },
      { name: 'Agent Two', email: 'two@example.com', active: true, areas: [] }
    ], pointer: 0, idleReassignHours: 1 } });
    await ownerLeads(); // GET triggers idle sweep
    check('idle: untouched assigned lead reassigned to other agent', (await byEmail('idle@example.com'))?.assignedAgent?.email === 'two@example.com' && (await byEmail('idle@example.com'))?.assignedAgent?.method === 'idle-reassign');
    check('idle: lead with post-assignment activity stays', (await byEmail('acted@example.com'))?.assignedAgent?.email === 'one@example.com');
    // price-range + source eligibility rules
    await cfg({ distribution: { agents: [
      { name: 'Price Agent', email: 'price@example.com', active: true, areas: [], minPrice: 1000000 },
      { name: 'Fallback Agent', email: 'fallback@example.com', active: true, areas: [] }
    ], pointer: 0, idleReassignHours: 0 } });
    await req(jar(), 'POST', '/api/inquiry', { type: 'info', name: 'Ex', email: 'price-low@example.com', city: 'Wellington', price: 500000, message: 'hi' });
    await req(jar(), 'POST', '/api/inquiry', { type: 'info', name: 'Ex', email: 'price-high@example.com', city: 'Wellington', price: 2000000, message: 'hi' });
    check('distribution: price rule filters eligibility', (await byEmail('price-low@example.com'))?.assignedAgent?.email === 'fallback@example.com' && (await byEmail('price-high@example.com'))?.assignedAgent?.email === 'price@example.com');
    await cfg({ distribution: { agents: [
      { name: 'Source Agent', email: 'source@example.com', active: true, areas: [], sources: ['Contact form'] },
      { name: 'Fallback Agent', email: 'fallback@example.com', active: true, areas: [] }
    ], pointer: 0, idleReassignHours: 0 } });
    await register('source-reg@example.com');
    await req(jar(), 'POST', '/api/contact', { firstName: 'Ex', email: 'source-contact@example.com', message: 'hi', consent: true });
    check('distribution: source rule filters eligibility', (await byEmail('source-reg@example.com'))?.assignedAgent?.email === 'fallback@example.com' && (await byEmail('source-contact@example.com'))?.assignedAgent?.email === 'source@example.com');
    await cfg({ features: { leadDistribution: false } });
    await register('dist-off@example.com');
    const distOff = await byEmail('dist-off@example.com');
    check('distribution off: new lead unassigned', !distOff.assignedAgent);
    check('distribution off: claim blocked 503', (await req(agent, 'POST', `/admin/api/leads/${distOff.id}/claim`, { agentEmail: 'one@example.com' }, { 'X-CSRF-Token': agentCsrf })).status === 503);

    // ---- feature switches ----
    let site = (await req(jar(), 'GET', '/api/site')).body;
    check('features default: openHouses/social off, blog/portal/joy/contact/seller/gate on', site.features.blog === true && site.features.openHouses === false && site.features.socialSignIn === false && site.features.portal === true && site.features.joyChat === true && site.features.contactForm === true && site.features.sellerEstimate === true && site.features.registrationGate === true);
    check('blog on by default: posts/categories listed in /api/site', site.blogPosts.length > 0 && site.blogCategories.length > 0);
    check('blog on: unknown post endpoint 404', (await req(jar(), 'GET', '/api/blog/anything')).status === 404);
    check('agentPages off: agents hidden', site.agents.length === 0);
    check('retargeting off: analytics IDs blanked despite config', site.analytics.metaPixelId === '' && site.analytics.googleTagId === '');
    check('mcp off: endpoint 503', (await req(jar(), 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status === 503);
    check('mcp off: key generation 503 (owner)', (await req(owner, 'POST', '/admin/api/mcp/generate', { scope: 'write' }, { 'X-CSRF-Token': ownerCsrf })).status === 503);
    const camp = await req(agent, 'POST', '/admin/api/campaigns', { name: 'Audit campaign' }, { 'X-CSRF-Token': agentCsrf });
    check('campaigns off: draft can be prepared', camp.status === 200 && camp.body.campaign.status === 'draft');
    check('campaigns off: activate blocked 503', (await req(agent, 'POST', `/admin/api/campaigns/${camp.body.campaign.id}/activate`, {}, { 'X-CSRF-Token': agentCsrf })).status === 503);
    check('campaigns off: schedule blocked 503', (await req(agent, 'POST', `/admin/api/campaigns/${camp.body.campaign.id}/schedule`, { scheduledAt: '2027-01-01T10:00:00Z' }, { 'X-CSRF-Token': agentCsrf })).status === 503);
    await cfg({ features: { blog: true, agentPages: true, retargeting: true, openHouses: true } });
    site = (await req(jar(), 'GET', '/api/site')).body;
    check('blog on: posts listed', site.blogPosts.length > 0);
    const slug = site.blogPosts[0].slug;
    check('blog on: post endpoint 200', (await req(jar(), 'GET', '/api/blog/' + slug)).status === 200);
    check('agentPages on: active roster listed without emails', site.agents.length === 2 && site.agents.every(a => !('email' in a)));
    check('retargeting on: analytics IDs exposed', site.analytics.metaPixelId === '1234567890');
    check('openHouses on: RSVP empty rejected 400', (await req(jar(), 'POST', '/api/open-house/rsvp', {})).status === 400);
    check('openHouses on: RSVP valid 200', (await req(jar(), 'POST', '/api/open-house/rsvp', { name: 'Ex', phone: '555-0100', address: 'L1 Example St' })).status === 200);
    const sm = await (await fetch(BASE + '/sitemap.xml')).text();
    check('sitemap: real blog paths while on, agent pages never listed (Dec 20)', sm.includes('/blog') && !sm.includes('#/') && !sm.includes('/agents'));
    await cfg({ features: { blog: false, agentPages: false, retargeting: false, openHouses: false, contactForm: false, joyChat: false, liveChat: false, sellerEstimate: false, portal: false, socialSignIn: true } });
    check('contactForm off: endpoint 503', (await req(jar(), 'POST', '/api/contact', { firstName: 'Ex', email: 'x@example.com', message: 'hi', consent: true })).status === 503);
    check('joyChat off: chat/ask/joy-search/request 503', (await req(jar(), 'POST', '/api/chat', {})).status === 503 && (await req(jar(), 'POST', '/api/assistant/ask', { text: 'hi' })).status === 503 && (await req(jar(), 'POST', '/api/assistant/joy-search', { criteria: { city: 'Wellington' } })).status === 503 && (await req(jar(), 'POST', '/api/assistant/request', {})).status === 503);
    check('liveChat off: start/thread 503', (await req(jar(), 'POST', '/api/chat/start', { name: 'Ex' })).status === 503 && (await req(jar(), 'GET', '/api/chat/thread?id=x')).status === 503);
    check('sellerEstimate off: estimate 503', (await req(jar(), 'POST', '/api/seller/estimate', { city: 'Wellington' })).status === 503);
    check('sellerEstimate off: agent-verification submit still works (claimed)', (await req(jar(), 'POST', '/api/seller/submit', { address: '2 Example St', capture: { name: 'Ex', email: 'seller2@example.com' } })).status === 200);
    check('portal off: portal/saved-search/share/reaction 503', (await req(jar(), 'GET', '/api/portal')).status === 503 && (await req(jar(), 'POST', '/api/saved-search', { criteria: { city: 'Wellington' } })).status === 503 && (await req(jar(), 'POST', '/api/share', { listings: [{ key: 'L1' }] })).status === 503 && (await req(jar(), 'POST', '/api/reaction', { key: 'L1', kind: 'fav' })).status === 503);
    const soc = await req(jar(), 'POST', '/api/register', { name: 'Ex', email: 'soc2@example.com', method: 'Facebook', consent: true });
    check('socialSignIn on but not built: still 503, no fake lead', soc.status === 503 && !(await byEmail('soc2@example.com')));
    const sm2 = await (await fetch(BASE + '/sitemap.xml')).text();
    check('sitemap: blog routes hidden while off, agents/open-houses never listed', !sm2.includes('/blog') && !sm2.includes('/agents') && !sm2.includes('/open-houses') && !sm2.includes('#/'));
    await cfg({ features: { contactForm: true, joyChat: true, liveChat: true, sellerEstimate: true, portal: true, socialSignIn: false } });

    // ---- registration gate after 2 views (sample listings) ----
    const gateJar = jar();
    check('gate: view 1 free', (await req(gateJar, 'GET', '/api/listing/L1')).status === 200);
    check('gate: view 2 free', (await req(gateJar, 'GET', '/api/listing/L2')).status === 200);
    r = await req(gateJar, 'GET', '/api/listing/L3');
    check('gate: 3rd distinct view gated 403 with teaser only', r.status === 403 && r.body.gated === true && r.body.views === 3 && !('description' in (r.body.listing || {})));
    check('gate: repeat view does not increment', (await req(gateJar, 'GET', '/api/listing/L3')).body.views === 3);
    await req(gateJar, 'POST', '/api/register', { name: 'Gate Example', email: 'gate@example.com', consent: true });
    check('gate: registered visitor passes', (await req(gateJar, 'GET', '/api/listing/L3')).status === 200);
    await cfg({ features: { registrationGate: false } });
    const noGate = jar();
    const views = [await req(noGate, 'GET', '/api/listing/L1'), await req(noGate, 'GET', '/api/listing/L2'), await req(noGate, 'GET', '/api/listing/L3')];
    check('gate off: 3rd view free', views.every(v => v.status === 200));
    await cfg({ features: { registrationGate: true } });

    // ---- saved search / favorites portal ----
    const portalJar = jar();
    check('saved-search: missing criteria 400 (not 500)', (await req(portalJar, 'POST', '/api/saved-search', {})).status === 400);
    r = await req(portalJar, 'POST', '/api/saved-search', { criteria: { city: 'Wellington', beds: '3', subdivisions: ['Example'] }, frequency: 'Daily' });
    const savedId = r.body.id;
    check('saved-search: created, alerts off forces frequency Off, preference + auto name kept', r.status === 200 && r.body.frequency === 'Off' && r.body.preferredFrequency === 'Daily' && /Example/.test(r.body.name), 'freq ' + r.body.frequency + ' name ' + r.body.name);
    const dup = await req(portalJar, 'POST', '/api/saved-search', { criteria: { city: 'Wellington', beds: '3', subdivisions: ['Example'] }, frequency: 'Weekly' });
    check('saved-search: identical criteria dedupes, updates preference', dup.status === 200 && dup.body.id === savedId && dup.body.duplicate === true && dup.body.preferredFrequency === 'Weekly' && dup.body.frequency === 'Off');
    r = await req(portalJar, 'POST', '/api/saved-search/' + savedId + '/run', { count: 42 });
    check('saved-search: run records lastCount/lastCheckedAt', r.status === 200 && r.body.savedSearch.lastCount === 42 && !!r.body.savedSearch.lastCheckedAt);
    r = await req(portalJar, 'POST', '/api/saved-search/' + savedId + '/run', { count: 45 });
    check('saved-search: second run keeps previousCount for +N diff', r.body.savedSearch.lastCount === 45 && r.body.savedSearch.previousCount === 42);
    check('saved-search: run bad count 400', (await req(portalJar, 'POST', '/api/saved-search/' + savedId + '/run', { count: -1 })).status === 400);
    r = await req(portalJar, 'PATCH', '/api/saved-search/' + savedId, { frequency: 'Weekly', name: 'Wellington 3bd' });
    check('saved-search: rename ok, alerts off keeps frequency Off, preference Weekly', r.status === 200 && r.body.savedSearch.name === 'Wellington 3bd' && r.body.savedSearch.frequency === 'Off' && r.body.savedSearch.preferredFrequency === 'Weekly');
    r = await req(portalJar, 'POST', '/api/saved-search/' + savedId + '/resume', {});
    check('saved-search: resume while alerts off stays Off', r.status === 200 && r.body.savedSearch.frequency === 'Off');
    check('saved-search: other visitor cannot patch/delete (404)', (await req(jar(), 'PATCH', '/api/saved-search/' + savedId, { name: 'Hijack' })).status === 404 && (await req(jar(), 'DELETE', '/api/saved-search/' + savedId)).status === 404);
    await cfg({ features: { savedSearchAlerts: true } });
    r = await req(portalJar, 'PATCH', '/api/saved-search/' + savedId, { frequency: 'Weekly' });
    check('saved-search: alerts on allows Weekly', r.status === 200 && r.body.savedSearch.frequency === 'Weekly');
    await cfg({ features: { savedSearchAlerts: false } });
    check('reaction: invalid kind 400', (await req(portalJar, 'POST', '/api/reaction', { key: 'L1', kind: 'bogus' })).status === 400);
    check('reaction: missing key 400', (await req(portalJar, 'POST', '/api/reaction', { kind: 'fav' })).status === 400);
    r = await req(portalJar, 'POST', '/api/reaction', { key: 'L1', kind: 'fav', listing: { ...listing('L1', 'Wellington', 500000), evil: 'x'.repeat(5000) } });
    check('reaction: favorite stored, listing payload trimmed', r.status === 200 && r.body.state.fav === true && !JSON.stringify(r.body.state).includes('evil'));
    r = await req(portalJar, 'POST', '/api/reaction', { key: 'L1', kind: 'like' });
    check('reaction: single-select (like clears fav)', r.body.state.like === true && r.body.state.fav === false);
    r = await req(portalJar, 'POST', '/api/reaction', { key: 'L1', kind: 'like' });
    check('reaction: toggle off', r.body.state.like === false);
    await req(portalJar, 'GET', '/api/listing/L1');
    r = await req(portalJar, 'GET', '/api/portal');
    check('portal: saved search + viewed + reactions present', r.status === 200 && r.body.savedSearches.length === 1 && r.body.viewed.some(v => v.key === 'L1'));
    const otherPortal = await req(jar(), 'GET', '/api/portal');
    check('portal: isolation between visitors', otherPortal.body.savedSearches.length === 0 && Object.keys(otherPortal.body.reactions).length === 0);
    await req(portalJar, 'POST', '/api/portal/clear-viewed', {});
    check('portal: clear-viewed empties viewed', (await req(portalJar, 'GET', '/api/portal')).body.viewed.length === 0);
    check('share: empty 400', (await req(portalJar, 'POST', '/api/share', { listings: [] })).status === 400);
    r = await req(portalJar, 'POST', '/api/share', { listings: [listing('L1', 'Wellington', 500000)] });
    check('share: create + public read', r.status === 200 && (await req(jar(), 'GET', '/api/share/' + r.body.token)).status === 200);
    check('saved-search: delete own', (await req(portalJar, 'DELETE', '/api/saved-search/' + savedId)).status === 200);

    // ---- CMS sanitizer (agent-writable HTML) ----
    const payload = '<p onclick="alert(1)">Safe <strong>text</strong> <a href="https://example.com">link</a></p>'
      + '<script>alert(1)</script><svg/onload=alert(1)><svg><animate onbegin=alert(1)></animate></svg>'
      + '<a href=javascript:alert(1)>a</a><a href="&#106;avascript:alert(1)">b</a><a href="java\tscript:alert(1)">c</a>'
      + '<a href="vbscript:msgbox">d</a><form><button formaction="javascript:alert(1)">e</button></form>'
      + '<iframe srcdoc="<script>alert(1)</script>"></iframe><img src=x onerror=alert(1)>'
      + '<details open ontoggle=alert(1)>f</details><math><mtext><script>alert(1)</script></mtext></math>'
      + '<object data="data:text/html,<script>alert(1)</script>"></object><embed src="data:text/html,x">'
      + '<base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example"><link rel=stylesheet href="https://evil.example/x.css">'
      + '<a href="data:text/html,<script>alert(1)</script>">g</a><isindex formaction="javascript:alert(1)">'
      + '<body background="javascript:alert(1)"><video><source onerror=alert(1)></video>';
    r = await req(agent, 'POST', '/admin/api/pages', {
      pages: { buying: { title: 'Buying', bodyHtml: payload } },
      communities: [{ slug: 'wellington', name: 'Wellington', intro: 'Intro', neighborhoodsHtml: payload, subdivisions: [{ slug: 'example', name: 'Example', intro: 'Intro', hoaUrl: 'javascript:alert(1)' }] }],
      pillPages: [{ slug: 'example-pill', title: 'Pill', intro: payload, overview: payload, published: true }],
      blogPosts: [{ id: 'audit-post', slug: 'audit-post', title: payload, category: 'General', date: '2026-12-12', body: payload, published: true }]
    }, { 'X-CSRF-Token': agentCsrf });
    check('CMS: agent save accepted', r.status === 200);
    site = (await req(jar(), 'GET', '/api/site')).body;
    const htmlOut = (site.pages.buying.bodyHtml || '') + (site.communities[0].neighborhoodsHtml || '');
    const bad = ['<script', 'onload', 'onclick', 'onerror', 'ontoggle', 'onbegin', 'javascript:', 'vbscript:', 'formaction', 'srcdoc', '<svg', '<math', '<iframe', '<object', '<embed', '<form', '<base', '<meta', '<link', '&#106;', 'data:text/html', '<isindex', '<video', '<details'];
    check('CMS sanitizer: no XSS vectors survive bodyHtml/neighborhoodsHtml', bad.every(b => !htmlOut.toLowerCase().includes(b)), bad.filter(b => htmlOut.toLowerCase().includes(b)).join(','));
    check('CMS sanitizer: legit p/strong/https link preserved', htmlOut.includes('<strong>text</strong>') && htmlOut.includes('href="https://example.com"'));
    check('CMS: javascript: hoaUrl dropped', !site.communities[0].subdivisions[0].hoaUrl);
    // onboarding draft approve must sanitize bodyHtml too
    await req(agent, 'POST', '/admin/api/onboarding/draft', { pageKey: 'page:buying', content: payload }, { 'X-CSRF-Token': agentCsrf });
    await req(agent, 'POST', '/admin/api/onboarding/draft/approve', { pageKey: 'page:buying' }, { 'X-CSRF-Token': agentCsrf });
    site = (await req(jar(), 'GET', '/api/site')).body;
    check('CMS sanitizer: onboarding-approved bodyHtml sanitized', bad.every(b => !(site.pages.buying.bodyHtml || '').toLowerCase().includes(b)));
    // MCP save_page must sanitize too
    await cfg({ features: { mcp: true } });
    r = await req(owner, 'POST', '/admin/api/mcp/generate', { scope: 'write' }, { 'X-CSRF-Token': ownerCsrf });
    const mcpKey = r.body.key;
    check('mcp on: owner generates write key', r.status === 200 && !!mcpKey);
    r = await req(jar(), 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'save_page', arguments: { pageKey: 'buying', bodyHtml: payload } } }, { Authorization: 'Bearer ' + mcpKey });
    site = (await req(jar(), 'GET', '/api/site')).body;
    check('CMS sanitizer: MCP save_page bodyHtml sanitized', r.status === 200 && bad.every(b => !(site.pages.buying.bodyHtml || '').toLowerCase().includes(b)));
    await cfg({ features: { mcp: false } });

    // ---- session lifecycle / login throttle ----
    const outJar = jar();
    await req(outJar, 'POST', '/admin/login', { username: 'agent1', password: 'agent-pass-999' });
    await req(outJar, 'POST', '/admin/logout', {});
    check('logout: session cleared', (await req(outJar, 'GET', '/admin/api/auth-state')).body.signedIn === false);
    const throttleJar = jar(); throttleJar.ip = '203.0.113.9';
    for (let i = 0; i < 5; i++) await req(throttleJar, 'POST', '/admin/login', { username: 'agent1', password: 'wrong-' + i });
    check('login throttle: 6th attempt 429 even with correct password (same IP)', (await req(throttleJar, 'POST', '/admin/login', { username: 'agent1', password: 'agent-pass-999' })).status === 429);
    // malformed cookie must not crash the server
    const badCookie = await fetch(BASE + '/api/site', { headers: { Cookie: 'vid=%E0%A4%A; session=%' } });
    check('malformed cookie: handled, server alive', badCookie.status === 200 && (await fetch(BASE + '/robots.txt')).ok);
    check('security headers present', !!(await fetch(BASE + '/')).headers.get('x-content-type-options'));
  } finally {
    srv.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
    if (fails) console.log('\nserver log tail:\n' + log.slice(-2000));
  }
  console.log(`\n${total - fails}/${total} passed${fails ? ` — ${fails} FAILURES` : ' — ALL PASS'}`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
