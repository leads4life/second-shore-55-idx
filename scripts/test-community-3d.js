'use strict';
/*
 * Community 3D tests. No Google key, no Spark token, no
 * network: everything here is the part of the feature that has to be
 * right before a key exists.
 *
 *   node scripts/test-community-3d.js
 *
 * The centre data is a fixture in a temp folder (COMMUNITY_3D_CENTERS_FILE),
 * so this never reads or writes content/community-3d-centers.json — the
 * real file belongs to the data pass and may not exist yet.
 *
 * What this can't prove, and doesn't pretend to: that Google's 3D
 * renders, that the camera feels right, that pins sit on the right
 * roofs, or what a phone actually does with it. Those need the owner's key.
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

let fails = 0;
let total = 0;
const check = (name, ok, extra = '') => {
  total++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) fails++;
};

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'idx-c3d-'));
const centersFile = path.join(tmp, 'centers.json');

// Fixture centres: two real-shaped Wellington entries, plus the junk a
// data pass could plausibly produce, so validation is tested rather
// than assumed.
fs.writeFileSync(centersFile, JSON.stringify({
  _note: 'fixture',
  'boynton-beach': {
    'valencia-cove': { lat: 26.6746, lng: -80.2914, rangeMeters: 1400, source: 'Palm Beach County subdivisions layer (fixture)', notes: 'internal, must not leak' },
    'valencia-isles': { lat: 26.658, lng: -80.215, rangeMeters: 700, source: 'fixture' },
    'palm-isles': { lat: 0, lng: 0, rangeMeters: 900 },
    'indian-spring': { lat: 'north', lng: -80.25 },
    'aberdeen': { lat: 26.67, lng: -80.24, rangeMeters: 999999 },
    'san-marco': { lat: 126.6, lng: -80.2 },
    'mirror-lakes': { lat: 26.65, lng: -80.25, rangeMeters: 800, verified: false },
  },
  'no-such-city': { whatever: { lat: 26.6, lng: -80.2 } },
}));

async function boot(port, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idx-c3d-data-'));
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: String(port), DATA_DIR: dir,
      STORE_FILE: path.join(dir, 'store.json'),
      SPARK_ACCESS_TOKEN: '', SESSION_SECRET: 'c3d-test-secret',
      COMMUNITY_3D_CENTERS_FILE: centersFile, GOOGLE_MAPS_3D_API_KEY: '',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; });
  srv.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + '/robots.txt'); if (r.ok) break; } catch { /* booting */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  return { srv, base, dir, log: () => log };
}

function jar() {
  const cookies = {};
  return async (base, p, opts = {}) => {
    const r = await fetch(base + p, {
      ...opts,
      headers: {
        'Content-Type': 'application/json',
        ...(Object.keys(cookies).length ? { Cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        ...(opts.headers || {}),
      },
    });
    for (const sc of (r.headers.getSetCookie ? r.headers.getSetCookie() : [])) {
      const [pair] = sc.split(';');
      const i = pair.indexOf('=');
      if (i > 0) cookies[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
    }
    let body = null;
    try { body = await r.json(); } catch { /* not JSON */ }
    return { status: r.status, body, cookies };
  };
}

(async () => {
  // ---------- the decisions that don't need a map ----------
  const logic = await import(pathToFileURL(path.join(ROOT, 'client/src/community3dLogic.ts')).href);
  const center = { lat: 26.6746, lng: -80.2914, rangeMeters: 1400 };
  check('a home in the community earns a pin',
    logic.pinVerdict({ lat: 26.678, lng: -80.288 }, center).pinned === true);
  check('a home with no coordinates stays unpinned, not dropped',
    logic.pinVerdict({ lat: null, lng: null }, center).reason === 'missing'
    && logic.pinVerdict({}, center).reason === 'missing'
    && logic.pinVerdict({ lat: 0, lng: 0 }, center).reason === 'missing');
  // Downtown West Palm Beach is roughly 16 km east: a plausible feed
  // geocode failure, and exactly what must not get a pin.
  check('coordinates in the wrong town stay unpinned',
    logic.pinVerdict({ lat: 26.7153, lng: -80.0534 }, center).reason === 'far');
  check('the unpinned notes explain themselves in plain words',
    /no map location/.test(logic.unpinnedNote('missing', 'Valencia Cove'))
    && /wrong roof/.test(logic.unpinnedNote('far', 'Valencia Cove')));
  check('pin radius has a floor for tightly framed communities',
    logic.pinRadiusMeters({ lat: 0, lng: 0, rangeMeters: 300 }) === 3000
    && logic.pinRadiusMeters({ lat: 0, lng: 0, rangeMeters: 2400 }) === 6000);

  const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/communities-seed.json'), 'utf8'));
  const subOf = (city, slug) => seed.find((c) => c.slug === city).subdivisions.find((s) => s.slug === slug);
  check('Buena Vida and Mayfair carry their 55+ designation',
    logic.ageRestrictionNote(subOf('wellington', 'buena-vida')) === '55+'
    && logic.ageRestrictionNote(subOf('wellington', 'mayfair-at-wellington')) === '55+');
  check('a guide with no age field gets no invented designation',
    logic.ageRestrictionNote({ intro: 'A golf community.', overview: 'Homes from the 1990s.', faq: [] }) === '');
  // The dangerous case: a guide that only says "ask the association"
  // must not harden into a designation here.
  check('"confirm with the association" never becomes a designation',
    logic.ageRestrictionNote({ intro: 'Condos by the lake.', overview: 'Confirm any age rule with the association.', faq: [{ q: 'Is there an age rule?', a: 'Ask the association.' }] }) === '');
  check('a structured age field wins over prose',
    logic.ageRestrictionNote({ ageRestriction: '55+ per recorded documents.', intro: '', overview: '', faq: [] })
    === '55+ per recorded documents.');
  const designated = seed.flatMap((c) => c.subdivisions.filter((s) => logic.ageRestrictionNote(s)));
  const guides = seed.reduce((n, c) => n + c.subdivisions.length, 0);
  check('every guide on this site carries the 55+ designation',
    designated.length === guides, designated.length + ' of ' + guides);

  // ---------- what the feature refuses to contain ----------
  const overlay = fs.readFileSync(path.join(ROOT, 'client/src/Community3D.tsx'), 'utf8');
  const logicSrc = fs.readFileSync(path.join(ROOT, 'client/src/community3dLogic.ts'), 'utf8');
  const codeOnly = (s) => s.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const shipped = codeOnly(overlay) + codeOnly(logicSrc);
  check('no Places, no tour, no bands, no boundaries in the shipped code',
    !/importLibrary\('places'\)|Polygon3D|priceBand|choropleth|tourStop|StreetView/i.test(shipped));
  check('Google attribution is not hidden', /defaultUIHidden: false/.test(overlay));
  check('only maps3d is requested from Google',
    /libraries=maps3d/.test(overlay) && !/libraries=[a-z,]*places/.test(overlay));
  check('listings are never re-sorted here', !/\.sort\(/.test(shipped));
  check('no hard-coded brokerage or demo colours',
    !/Second Shore|Polaris|#c8102e|#b7791f/i.test(shipped));
  check('the static generator knows nothing about 3D',
    !/community3d|community-3d|maps3d|googleapis/i.test(fs.readFileSync(path.join(ROOT, 'lib/static-pages.js'), 'utf8')));

  // ---------- the server gate ----------
  const a = await boot(3481, {});
  try {
    const req = jar();
    let r = await req(a.base, '/api/site');
    check('fresh store: feature reports off', r.body.features.community3d === false);
    check('fresh store: /api/site carries no key and no centres',
      !JSON.stringify(r.body).includes('maps3d') && !JSON.stringify(r.body).includes('rangeMeters'));
    r = await req(a.base, '/api/community-3d/boynton-beach/valencia-cove');
    check('fresh store: centre lookup 404s even though a centre exists', r.status === 404);

    const setup = await req(a.base, '/admin/setup', { method: 'POST', body: JSON.stringify({ username: 'c3downer', password: 'c3d-pass-123' }) });
    r = await req(a.base, '/admin/api/config');
    const csrf = setup.body.csrfToken || '';
    check('configuration reports centre coverage through the same validation',
      r.body.community3dCenters.centers === 3 && r.body.community3dCenters.cities === 1,
      JSON.stringify(r.body.community3dCenters));
    check('configuration starts with no key', r.body.maps3dKeySet === false && r.body.maps3dKeyFromEnv === false);

    // The admin POST needs the CSRF cookie echoed; find it the way the
    // client does, from the cookie jar.
    const post = (body) => req(a.base, '/admin/api/config', {
      method: 'POST', body: JSON.stringify(body),
      headers: csrf ? { 'X-CSRF-Token': csrf } : {},
    });

    r = await post({ features: { community3d: true } });
    check('switch saves', r.status === 200, 'status ' + r.status);
    r = await req(a.base, '/api/site');
    check('switch on, still no key: visitors still see nothing', r.body.features.community3d === false);
    r = await req(a.base, '/api/community-3d/boynton-beach/valencia-cove');
    check('switch on, still no key: lookup still 404s', r.status === 404);

    r = await post({ maps3d: { apiKey: 'DUMMY-TEST-KEY' } });
    check('key saves', r.status === 200, 'status ' + r.status);
    r = await req(a.base, '/api/site');
    check('switch plus key: feature reports on', r.body.features.community3d === true);
    check('/api/site still never carries the key', !JSON.stringify(r.body).includes('DUMMY-TEST-KEY'));

    r = await req(a.base, '/api/community-3d/boynton-beach/valencia-cove');
    check('a guide with a centre gets it, with the key',
      r.status === 200 && r.body.center.lat === 26.6746 && r.body.center.rangeMeters === 1400
      && r.body.apiKey === 'DUMMY-TEST-KEY');
    check('sourcing notes stay on the server', !JSON.stringify(r.body).includes('must not leak'));
    r = await req(a.base, '/api/community-3d/boynton-beach/aberdeen');
    check('an absurd camera range falls back instead of dropping the centre',
      r.status === 200 && r.body.center.rangeMeters === 1200);
    for (const slug of ['palm-isles', 'indian-spring', 'san-marco', 'the-cascades', 'mirror-lakes']) {
      r = await req(a.base, `/api/community-3d/boynton-beach/${slug}`);
      check(`no usable centre means no button (${slug})`, r.status === 404);
    }
    r = await req(a.base, '/api/community-3d/no-such-city/whatever');
    check('centre data alone cannot invent a guide', r.status === 404);
    r = await req(a.base, '/api/community-3d/wellington');
    check('a city guide has no 3D surface', r.status === 404);
    r = await req(a.base, '/api/community-3d/boynton-beach/valencia-cove/extra');
    check('malformed lookup 404s', r.status === 404);

    r = await req(a.base, '/admin/api/config');
    check('the stored key is masked in configuration',
      r.body.maps3dKeySet === true && !JSON.stringify(r.body).includes('DUMMY-TEST-KEY'));
    r = await req(a.base, '/admin/api/config/change-log');
    check('the key never reaches the change log', !JSON.stringify(r.body).includes('DUMMY-TEST-KEY'));

    // An ordinary save with a blank key field must not wipe the key.
    await post({ maps3d: { apiKey: '' }, features: { community3d: true } });
    r = await req(a.base, '/api/site');
    check('a blank key field keeps the stored key', r.body.features.community3d === true);
    await post({ maps3d: { apiKey: '', clear: true } });
    r = await req(a.base, '/api/site');
    check('clearing the key takes the button away again', r.body.features.community3d === false);
  } finally { a.srv.kill(); }

  // The environment wins, so a store wipe can't lose the key.
  const b = await boot(3482, { GOOGLE_MAPS_3D_API_KEY: 'DUMMY-ENV-KEY' });
  try {
    const req = jar();
    let r = await req(b.base, '/api/site');
    check('env key alone, switch off: still nothing', r.body.features.community3d === false);
    const setup = await req(b.base, '/admin/setup', { method: 'POST', body: JSON.stringify({ username: 'c3downer', password: 'c3d-pass-123' }) });
    r = await req(b.base, '/admin/api/config');
    const csrf = setup.body.csrfToken || '';
    check('configuration says the environment key is the one in use', r.body.maps3dKeyFromEnv === true);
    await req(b.base, '/admin/api/config', {
      method: 'POST', body: JSON.stringify({ features: { community3d: true }, maps3d: { apiKey: 'DUMMY-STORE-KEY' } }),
      headers: csrf ? { 'X-CSRF-Token': csrf } : {},
    });
    r = await req(b.base, '/api/community-3d/boynton-beach/valencia-isles');
    check('the environment key wins over the stored one', r.body.apiKey === 'DUMMY-ENV-KEY');
  } finally { b.srv.kill(); }

  console.log(`\n${total - fails}/${total} passed${fails ? ` — ${fails} FAILING` : ''}`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
