// Offline smoke test: boots server.js on a scratch port with a temp
// store (no Spark token, no feed calls) and checks core behavior.
// Usage: node scripts/smoke-test.js   (exit 0 = pass)
const { spawn } = require('node:child_process');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const PORT = 3457, BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'idx-smoke-'));
let fails = 0;
const check = (name, ok, extra='') => { console.log(`${ok?'PASS':'FAIL'} ${name}${extra?' — '+extra:''}`); if(!ok) fails++; };
async function req(p, opts={}, jar={}) {
  const r = await fetch(BASE+p, { ...opts, headers: { 'Content-Type':'application/json', ...(jar.cookie?{Cookie:jar.cookie}:{}), ...(opts.headers||{}) } });
  const scs = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')].filter(Boolean);
  jar.map = jar.map || {};
  for (const sc of scs) { const [pair] = sc.split(';'); const i = pair.indexOf('='); if (i>0) jar.map[pair.slice(0,i).trim()] = pair.slice(i+1).trim(); }
  jar.cookie = Object.entries(jar.map).map(([k,v])=>`${k}=${v}`).join('; ');
  let body=null; try { body = await r.json(); } catch {}
  return { status:r.status, body, headers:r.headers };
}
(async () => {
  const env = { ...process.env, PORT:String(PORT), STORE_FILE:path.join(tmp,'store.json'), DATA_DIR:tmp, SPARK_ACCESS_TOKEN:'', SESSION_SECRET:'smoke-test-secret', SITE_LIVE:'1' };
  const srv = spawn(process.execPath, ['server.js'], { cwd:path.join(__dirname,'..'), env, stdio:['ignore','pipe','pipe'] });
  let log=''; srv.stdout.on('data',d=>log+=d); srv.stderr.on('data',d=>log+=d);
  try {
    for (let i=0;i<50;i++){ try{ const r=await fetch(BASE+'/robots.txt'); if(r.ok) break; }catch{} await new Promise(r=>setTimeout(r,200)); }
    const jar={};
    const site = await req('/api/site',{},jar);
    check('site 200', site.status===200);
    const checkedList = JSON.parse(fs.readFileSync(path.join(__dirname,'..','content/age55-communities.json'),'utf8')).communities;
    check('every checked 55+ community has a guide on the site', site.body.communities?.reduce((n,c)=>n+c.subdivisions.length,0)===checkedList.length && site.body.communities.every(c=>c.subdivisions.length>0));
    check('gate 2 / pageSize 24', site.body.config?.gateViews===2 && site.body.pageSize===24);
    const roster = await req('/api/subdivisions',{},jar);
    check('subdivision roster seed', roster.status===200 && roster.body.count>=checkedList.length && roster.body.subdivisions.includes('Mansfield at Century Village') && roster.body.subdivisions.includes('Dorset at Century Village'), 'count '+(roster.body.count));
    const f = site.body.features||{};
    check('blog on, openHouses/socialSignIn off', f.blog===true && f.openHouses===false && f.socialSignIn===false);
    check('portal/joy/contact on', f.portal!==false && f.joyChat!==false && f.contactForm!==false);
    check('blog posts listed while on', (site.body.blogPosts||[]).length>0);
    const reg = await req('/api/register',{method:'POST',body:JSON.stringify({name:'Smoke Test',email:'smoke@example.com',consent:true})},jar);
    check('register 200', reg.status===200, 'status '+reg.status);
    const saved = await req('/api/saved-search',{method:'POST',body:JSON.stringify({criteria:{city:'Boca Raton',beds:'3'},frequency:'Weekly'})},jar);
    check('saved search created', [200,201].includes(saved.status), 'status '+saved.status);
    const portal = await req('/api/portal',{},jar);
    check('portal 200 with saved search', portal.status===200 && JSON.stringify(portal.body).includes('Boca Raton'));
    const renamed = await req('/api/saved-search/'+saved.body.id,{method:'PATCH',body:JSON.stringify({name:'Smoke Boca 3bd'})},jar);
    const portal2 = await req('/api/portal',{},jar);
    check('saved search rename', renamed.status===200 && renamed.body.savedSearch?.name==='Smoke Boca 3bd' && JSON.stringify(portal2.body).includes('Smoke Boca 3bd'));
    const sm = await (await fetch(BASE+'/sitemap.xml')).text();
    const subUrls = (sm.match(/\/community\/[a-z0-9-]+\/[a-z0-9-]+<\/loc>/g)||[]).length;
    // Expected count comes from the seed's own noindex flags, so a content
    // holdback decision doesn't break the smoke test that guards the code.
    const seed = JSON.parse(fs.readFileSync(path.join(__dirname,'..','content/communities-seed.json'),'utf8'));
    const expectSubs = seed.reduce((n,c)=>n+(c.subdivisions||[]).filter(x=>x.published!==false && !x.noindex).length,0);
    // Published articles plus the index; folded ones redirect instead.
    const expectBlog = 1 + JSON.parse(fs.readFileSync(path.join(__dirname,'..','content/blog-posts.json'),'utf8')).filter((p)=>p.published!==false).length;
    const blogUrls = (sm.match(/\/blog(\/[a-z0-9-]+)?<\/loc>/g)||[]).length;
    check('sitemap = generated files only (guides minus holdbacks, real blog + finance, no agents)', subUrls===expectSubs && !sm.includes('#/') && blogUrls===expectBlog && sm.includes('/page/finance</loc>') && !sm.includes('/agents'), 'subdivision urls '+subUrls+'/'+expectSubs+', blog '+blogUrls);
    const robots = await (await fetch(BASE+'/robots.txt')).text();
    check('robots allows + sitemap line', robots.includes('Allow: /') && robots.includes('/sitemap.xml'));
    const mcp = await req('/mcp',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})},jar);
    check('mcp off (503/401)', [401,403,503].includes(mcp.status), 'status '+mcp.status);
    // Distribution off: lead above unassigned. Then owner setup +
    // roster + switch on: next lead assigned round-robin.
    const admin={};
    const setup = await req('/admin/setup',{method:'POST',body:JSON.stringify({username:'smokeowner',password:'smoke-pass-123'})},admin);
    check('owner setup', setup.status===200, 'status '+setup.status);
    const leads1 = await req('/admin/api/leads',{},admin);
    check('distribution off = unassigned', JSON.stringify(leads1.body).includes('smoke@example.com') && !JSON.stringify(leads1.body).includes('Agent One'));
    const noCsrf = await req('/admin/api/config',{method:'POST',body:JSON.stringify({})},admin);
    check('admin POST without CSRF 403', noCsrf.status===403, 'status '+noCsrf.status);
    await req('/admin/api/config',{method:'POST',headers:{'X-CSRF-Token':setup.body.csrfToken||''},body:JSON.stringify({features:{leadDistribution:true},distribution:{agents:[{name:'Agent One',email:'one@example.com',active:true,areas:[]},{name:'Agent Two',email:'two@example.com',active:true,areas:[]}]}})},admin);
    await req('/admin/api/config',{method:'POST',headers:{'X-CSRF-Token':setup.body.csrfToken||''},body:JSON.stringify({smtp:{password:'smoke-secret-value'}})},admin);
    const clog = await req('/admin/api/config/change-log',{},admin);
    check('config change log owner + secret redacted', clog.status===200 && JSON.stringify(clog.body).includes('features.leadDistribution') && JSON.stringify(clog.body).includes('secretChanged') && !JSON.stringify(clog.body).includes('smoke-secret-value'));
    const jar2={};
    await req('/api/register',{method:'POST',body:JSON.stringify({name:'Smoke Two',email:'smoke2@example.com',consent:true})},jar2);
    const leads2 = await req('/admin/api/leads',{},admin);
    check('distribution on = assigned', JSON.stringify(leads2.body).includes('Agent One'));
    const smokeLead = (leads2.body.leads||[]).find(l=>l.email==='smoke@example.com');
    const noteNoCsrf = await req(`/admin/api/leads/${smokeLead.id}/notes`,{method:'POST',body:JSON.stringify({text:'x'})},admin);
    check('lead note without CSRF 403', noteNoCsrf.status===403, 'status '+noteNoCsrf.status);
    const noteEmpty = await req(`/admin/api/leads/${smokeLead.id}/notes`,{method:'POST',headers:{'X-CSRF-Token':setup.body.csrfToken||''},body:JSON.stringify({text:'  '})},admin);
    check('lead note empty 400', noteEmpty.status===400, 'status '+noteEmpty.status);
    const noteAdd = await req(`/admin/api/leads/${smokeLead.id}/notes`,{method:'POST',headers:{'X-CSRF-Token':setup.body.csrfToken||''},body:JSON.stringify({text:'Smoke note: called, wants Wellington.'})},admin);
    const leads3 = await req('/admin/api/leads',{},admin);
    const noted = (leads3.body.leads||[]).find(l=>l.id===smokeLead.id);
    check('lead note saved + timeline', noteAdd.status===200 && noted.notes?.length===1 && noted.notes[0].actor==='smokeowner' && noted.notes[0].role==='owner' && (noted.activity||[]).some(a=>a.type==='note'));
    const exp = await req('/api/admin/export/crm.json',{},admin);
    check('lead note in export', exp.status===200 && JSON.stringify(exp.body).includes('Smoke note: called'));
    const home = await fetch(BASE+'/'); const html = await home.text();
    check('home shell + bundle ref', home.status===200 && /assets\/index-[\w-]+\.js/.test(html));
    check('security headers', !!home.headers.get('x-content-type-options'));
  } finally { srv.kill(); fs.rmSync(tmp,{recursive:true,force:true}); }
  console.log(fails?`\n${fails} FAILURES`:'\nALL PASS'); process.exit(fails?1:0);
})().catch(e=>{ console.error(e); process.exit(1); });
