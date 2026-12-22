'use strict';
// Fixture tests: map search coordinates + draw-area logic presence.
// No live feed calls. Usage: node scripts/test-map-search.js
const assert = require('node:assert');
const fs = require('node:fs'); const path = require('node:path');
const spark = require('../lib/spark');
const sample = require('../lib/sample');

// normalize: RESO Latitude/Longitude -> lat/lng, null-safe.
const base = { ListingKey: 'K1', ListPrice: 500000 };
assert.deepStrictEqual(
  (({ lat, lng }) => ({ lat, lng }))(spark.normalize({ ...base, Latitude: 26.7153, Longitude: -80.0534 })),
  { lat: 26.7153, lng: -80.0534 });
for (const bad of [{}, { Latitude: 0, Longitude: 0 }, { Latitude: 'x', Longitude: null },
  { Latitude: 51.5, Longitude: -0.12 }, { Latitude: 26.7, Longitude: 80 }]) {
  const n = spark.normalize({ ...base, ...bad });
  assert.ok(n.lat === null || n.lng === null, 'bad coords null: ' + JSON.stringify(bad));
}
// SELECT asks the feed for coordinates.
const sparkSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'spark.js'), 'utf8');
assert.ok(/Latitude,Longitude/.test(sparkSrc), 'SELECT includes Latitude,Longitude');
// Sample mode passthrough: snapshot rows keep lat/lng.
const snap = [{ key: 'S1', city: 'Boca Raton', county: 'Palm Beach', status: 'Active', subdivision: 'Century Village', price: 400000, lat: 26.35, lng: -80.08 }];
const out = sample.querySnapshot(snap, {});
assert.strictEqual(out.rows[0].lat, 26.35); assert.strictEqual(out.rows[0].lng, -80.08);
// Point-in-polygon: same ray-casting algorithm as client MapSearch.tsx,
// exercised here on Palm Beach County coordinates.
function pointInPolygon(p, poly) {
  if (poly.length < 3) return true;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.lat > p.lat) !== (b.lat > p.lat)
      && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) inside = !inside;
  }
  return inside;
}
const bocaBox = [{ lat: 26.3, lng: -80.15 }, { lat: 26.3, lng: -80.0 }, { lat: 26.45, lng: -80.0 }, { lat: 26.45, lng: -80.15 }];
assert.strictEqual(pointInPolygon({ lat: 26.35, lng: -80.08 }, bocaBox), true, 'Boca point inside');
assert.strictEqual(pointInPolygon({ lat: 26.72, lng: -80.05 }, bocaBox), false, 'WPB point outside');
// Client wiring present: toggle, pins, draw, honest labels, live count.
const app = fs.readFileSync(path.join(__dirname, '..', 'client', 'src', 'App.tsx'), 'utf8');
const map = fs.readFileSync(path.join(__dirname, '..', 'client', 'src', 'MapSearch.tsx'), 'utf8');
for (const needle of ['MapSearch', 'idx:search-total', 'Show ${liveTotal', "'split'"]) {
  assert.ok(app.includes(needle), 'App.tsx has ' + needle);
}
for (const needle of ['Draw area', 'shown on map', 'without coordinates', 'draw filters this page only', 'pointInPolygon',
  'tile.openstreetmap.org', '© OpenStreetMap contributors', 'latLngToWorld', 'worldToLatLng',
  'Street tiles unavailable', 'onPointerMove', 'passive: false']) {
  assert.ok(map.includes(needle), 'MapSearch.tsx has ' + needle);
}
assert.ok(!/from 'leaflet'|require\(.leaflet|unpkg\.com|cdn\.[a-z]+\//i.test(map + app), 'no CDN map library (own slippy-map code)');
// Web Mercator projection: same formulas as client MapSearch.tsx.
const TILE = 256;
function latLngToWorld(p, zoom) {
  const scale = TILE * Math.pow(2, zoom);
  const lat = Math.max(-85.0511, Math.min(85.0511, p.lat));
  const s = Math.sin((lat * Math.PI) / 180);
  return { x: ((p.lng + 180) / 360) * scale, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale };
}
function worldToLatLng(w, zoom) {
  const scale = TILE * Math.pow(2, zoom);
  const n = Math.PI - (2 * Math.PI * w.y) / scale;
  return { lng: (w.x / scale) * 360 - 180, lat: (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))) };
}
for (const zoom of [10, 13, 16]) {
  for (const p of [{ lat: 26.35, lng: -80.08 }, { lat: 26.72, lng: -80.05 }, { lat: 26.67, lng: -80.35 }]) {
    const rt = worldToLatLng(latLngToWorld(p, zoom), zoom);
    assert.ok(Math.abs(rt.lat - p.lat) < 1e-9 && Math.abs(rt.lng - p.lng) < 1e-9,
      `projection round-trip z${zoom} ${JSON.stringify(p)}`);
  }
}
// Known tile: Boca Raton (26.35,-80.08) at z13 -> tile x/y from formulas.
{
  const w = latLngToWorld({ lat: 26.35, lng: -80.08 }, 13);
  const tx = Math.floor(w.x / TILE), ty = Math.floor(w.y / TILE);
  assert.strictEqual(tx, 2273, 'Boca z13 tile x'); assert.strictEqual(ty, 3474, 'Boca z13 tile y');
  const url = `https://tile.openstreetmap.org/13/${tx}/${ty}.png`;
  assert.ok(/^https:\/\/tile\.openstreetmap\.org\/13\/\d+\/\d+\.png$/.test(url), 'tile URL shape');
}
// Polygon stays lat/lng: projecting at two zooms keeps relative order.
{
  const poly = bocaBox;
  const at = (z) => poly.map((p) => latLngToWorld(p, z));
  const a = at(11), b = at(15);
  assert.ok(a[2].x > a[0].x && b[2].x > b[0].x && a[2].y < a[0].y && b[2].y < b[0].y, 'polygon orientation stable across zoom');
}
console.log('PASS map-search fixture (coords null-safe, SELECT, sample passthrough, polygon, wiring, OSM tiles+attribution, projection round-trip)');
