import { useEffect, useMemo, useRef, useState } from 'react';
import { displayAddress, type Listing } from './types';
import { money } from './api';

// Map search (Dec 12, 2026, modeled on BoomTown/CINC/BoldTrail split
// map/list + price pins + draw-area). Real street basemap: OpenStreetMap
// raster tiles rendered by our own slippy-map code (Web Mercator, tile
// grid, pan/zoom/pinch) — no Leaflet/CDN script, no new package. Tiles
// load as ordinary browser images (browser-cached, no prefetch); if the
// tile service fails, the graticule + pins still work. Attribution is
// always visible. Honest limits, labelled in the UI: only the loaded
// page (24) is plotted/filtered, listings without coordinates are
// counted, not guessed, and the drawn polygon is stored in lat/lng so
// it stays aligned through pan/zoom.
export interface LatLng { lat: number; lng: number }
interface View { center: LatLng; zoom: number }
interface Size { w: number; h: number }
// Default view: the five counties, Homestead to Fort Pierce.
const AREA_VIEW: View = { center: { lat: 26.5, lng: -80.4 }, zoom: 8 };
const MIN_ZOOM = 8, MAX_ZOOM = 18, TILE = 256;
export const tileUrl = (z: number, x: number, y: number) =>
  `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;

// Web Mercator world pixels at a zoom level (world = TILE * 2^zoom px).
export function latLngToWorld(p: LatLng, zoom: number): { x: number; y: number } {
  const scale = TILE * Math.pow(2, zoom);
  const lat = Math.max(-85.0511, Math.min(85.0511, p.lat));
  const s = Math.sin((lat * Math.PI) / 180);
  return {
    x: ((p.lng + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale,
  };
}
export function worldToLatLng(w: { x: number; y: number }, zoom: number): LatLng {
  const scale = TILE * Math.pow(2, zoom);
  const n = Math.PI - (2 * Math.PI * w.y) / scale;
  return {
    lng: (w.x / scale) * 360 - 180,
    lat: (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))),
  };
}

export function hasCoords(l: Listing): l is Listing & { lat: number; lng: number } {
  return typeof l.lat === 'number' && typeof l.lng === 'number';
}
// Ray-casting point-in-polygon on lat/lng (small areas; planar approx).
export function pointInPolygon(p: LatLng, poly: LatLng[]): boolean {
  if (poly.length < 3) return true;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.lat > p.lat) !== (b.lat > p.lat)
      && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) inside = !inside;
  }
  return inside;
}
function fitView(rows: Listing[], size: Size): View {
  const pts = rows.filter(hasCoords);
  if (!pts.length) return AREA_VIEW;
  let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
  for (const r of pts) {
    minLat = Math.min(minLat, r.lat); maxLat = Math.max(maxLat, r.lat);
    minLng = Math.min(minLng, r.lng); maxLng = Math.max(maxLng, r.lng);
  }
  const center = { lat: (minLat + maxLat) / 2, lng: (minLng + maxLng) / 2 };
  // Fraction of world width/height the pin span occupies at zoom 0.
  const xFrac = Math.max(0.0005, (maxLng - minLng) / 360);
  const yTop = latLngToWorld({ lat: maxLat, lng: 0 }, 0).y / TILE;
  const yBot = latLngToWorld({ lat: minLat, lng: 0 }, 0).y / TILE;
  const yFrac = Math.max(0.0005, yBot - yTop);
  const zoom = Math.min(
    Math.log2((size.w * 0.82) / (TILE * xFrac)),
    Math.log2((size.h * 0.82) / (TILE * yFrac)),
  );
  return { center, zoom: Math.max(MIN_ZOOM, Math.min(16, zoom)) };
}
const shortPrice = (n: number) => n >= 1000000 ? `$${(n / 1000000).toFixed(n % 1000000 ? 2 : 0)}M` : `$${Math.round(n / 1000)}k`;
const clampZoom = (z: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));

export function MapSearch({ rows, polygon, onPolygon }: {
  rows: Listing[]; polygon: LatLng[]; onPolygon: (p: LatLng[]) => void;
}) {
  const plotted = useMemo(() => rows.filter(hasCoords), [rows]);
  const [size, setSize] = useState<Size>({ w: 800, h: 496 });
  const [view, setView] = useState<View>(() => fitView(rows, size));
  const [fitKey, setFitKey] = useState('');
  const rowsKey = rows.map((r) => r.key).join(',');
  if (rowsKey !== fitKey) { setFitKey(rowsKey); setView(fitView(rows, size)); }
  const [selected, setSelected] = useState<Listing | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState<LatLng[]>([]);
  const [tilesFailed, setTilesFailed] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const dragMoved = useRef(false);

  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setSize({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const centerWorld = latLngToWorld(view.center, view.zoom);
  const project = (p: LatLng) => {
    const w = latLngToWorld(p, view.zoom);
    return { x: w.x - centerWorld.x + size.w / 2, y: w.y - centerWorld.y + size.h / 2 };
  };
  const unproject = (x: number, y: number, v: View = view): LatLng => {
    const c = latLngToWorld(v.center, v.zoom);
    return worldToLatLng({ x: c.x + x - size.w / 2, y: c.y + y - size.h / 2 }, v.zoom);
  };
  // Zoom keeping the lat/lng under (x,y) fixed on screen.
  const zoomAt = (x: number, y: number, nextZoom: number) => {
    const z = clampZoom(nextZoom);
    setView((v) => {
      const anchor = unproject(x, y, v);
      const aw = latLngToWorld(anchor, z);
      const center = worldToLatLng(
        { x: aw.x - (x - size.w / 2), y: aw.y - (y - size.h / 2) }, z);
      return { center, zoom: z };
    });
  };

  // Wheel zoom (non-passive so the page doesn't scroll under the map).
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top,
        view.zoom + (e.deltaY < 0 ? 0.6 : -0.6));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const localXY = (e: React.PointerEvent) => {
    const r = boxRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, localXY(e));
    dragMoved.current = false;
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const cur = localXY(e);
    pointers.current.set(e.pointerId, cur);
    if (pointers.current.size === 2) {
      // Pinch: zoom by finger-distance ratio around the midpoint.
      const [a, b] = [...pointers.current.values()];
      const other = a === cur ? b : a;
      const prevDist = Math.hypot(prev.x - other.x, prev.y - other.y);
      const dist = Math.hypot(cur.x - other.x, cur.y - other.y);
      if (prevDist > 0 && dist > 0) {
        dragMoved.current = true;
        zoomAt((cur.x + other.x) / 2, (cur.y + other.y) / 2,
          view.zoom + Math.log2(dist / prevDist));
      }
      return;
    }
    if (drawing) return;
    const dx = cur.x - prev.x, dy = cur.y - prev.y;
    if (Math.abs(dx) + Math.abs(dy) > 2) dragMoved.current = true;
    if (dragMoved.current) {
      setView((v) => {
        const c = latLngToWorld(v.center, v.zoom);
        return { ...v, center: worldToLatLng({ x: c.x - dx, y: c.y - dy }, v.zoom) };
      });
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const wasDrag = dragMoved.current;
    pointers.current.delete(e.pointerId);
    if (drawing && !wasDrag && boxRef.current) {
      const { x, y } = localXY(e);
      setDraft((d) => [...d, unproject(x, y)]);
    }
  };

  // Tile grid covering the viewport at integer tile zoom.
  const tz = Math.max(3, Math.min(19, Math.floor(view.zoom)));
  const sf = Math.pow(2, view.zoom - tz); // screen px per tile-zoom px
  const topLeft = { x: centerWorld.x - size.w / 2, y: centerWorld.y - size.h / 2 };
  const tiles: Array<{ key: string; url: string; left: number; top: number; dim: number }> = [];
  {
    const n = Math.pow(2, tz);
    const tx0 = Math.floor(topLeft.x / sf / TILE), tx1 = Math.floor((topLeft.x + size.w) / sf / TILE);
    const ty0 = Math.floor(topLeft.y / sf / TILE), ty1 = Math.floor((topLeft.y + size.h) / sf / TILE);
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let ty = ty0; ty <= ty1; ty++) {
        if (ty < 0 || ty >= n) continue;
        const wx = ((tx % n) + n) % n;
        tiles.push({
          key: `${tz}/${tx}/${ty}`, url: tileUrl(tz, wx, ty),
          left: tx * TILE * sf - topLeft.x, top: ty * TILE * sf - topLeft.y,
          dim: TILE * sf,
        });
      }
    }
  }
  // Graticule under the tiles (fallback if tiles fail).
  const gratStep = view.zoom >= 13 ? 0.02 : view.zoom >= 11 ? 0.05 : 0.1;
  const nw = unproject(0, 0), se = unproject(size.w, size.h);
  const gratLng: number[] = [], gratLat: number[] = [];
  for (let v = Math.ceil(nw.lng / gratStep) * gratStep; v <= se.lng; v += gratStep) gratLng.push(v);
  for (let v = Math.ceil(se.lat / gratStep) * gratStep; v <= nw.lat; v += gratStep) gratLat.push(v);

  const shownPoly = drawing ? draft : polygon;
  const inArea = polygon.length >= 3 ? plotted.filter((r) => pointInPolygon(r, polygon)).length : null;

  return (
    <div className="mapSearch">
      <div className="mapToolbar" role="group" aria-label="Map tools">
        <span className="meta" role="status">
          {plotted.length} of {rows.length} homes on this page shown on map
          {rows.length - plotted.length > 0 ? ` (${rows.length - plotted.length} without coordinates)` : ''}
          {inArea !== null ? ` · ${inArea} inside your drawn area` : ''}
        </span>
        <button type="button" className="btn ghost" onClick={() => zoomAt(size.w / 2, size.h / 2, view.zoom + 1)} aria-label="Zoom in">+</button>
        <button type="button" className="btn ghost" onClick={() => zoomAt(size.w / 2, size.h / 2, view.zoom - 1)} aria-label="Zoom out">−</button>
        <button type="button" className="btn ghost" onClick={() => setView(fitView(rows, size))}>Fit homes</button>
        {!drawing && polygon.length < 3 && (
          <button type="button" className="btn ghost" onClick={() => { setDraft([]); setDrawing(true); }}>Draw area</button>
        )}
        {drawing && (
          <>
            <span className="meta">Click the map to add points ({draft.length} placed)</span>
            <button type="button" className="btn" disabled={draft.length < 3}
              onClick={() => { onPolygon(draft); setDrawing(false); }}>Finish area</button>
            <button type="button" className="btn ghost" onClick={() => { setDraft([]); setDrawing(false); }}>Cancel</button>
          </>
        )}
        {!drawing && polygon.length >= 3 && (
          <button type="button" className="btn ghost" onClick={() => onPolygon([])}>Clear area</button>
        )}
      </div>
      <div ref={boxRef} className={`mapBox${drawing ? ' mapDrawing' : ''}`}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        role="application" aria-label="Street map of homes on this page, plotted by coordinates. Drag to pan, scroll or pinch to zoom.">
        <svg className="mapSvg" viewBox={`0 0 ${size.w} ${size.h}`} preserveAspectRatio="none" aria-hidden="true">
          {gratLng.map((lng) => { const p = project({ lat: view.center.lat, lng }); return <line key={`v${lng}`} x1={p.x} y1={0} x2={p.x} y2={size.h} className="mapGrat" />; })}
          {gratLat.map((lat) => { const p = project({ lat, lng: view.center.lng }); return <line key={`h${lat}`} x1={0} y1={p.y} x2={size.w} y2={p.y} className="mapGrat" />; })}
        </svg>
        {tiles.map((t) => (
          <img key={t.key} className="mapTile" src={t.url} alt="" draggable={false}
            style={{ left: t.left, top: t.top, width: t.dim, height: t.dim }}
            onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; setTilesFailed(true); }} />
        ))}
        <svg className="mapSvg mapOverlay" viewBox={`0 0 ${size.w} ${size.h}`} preserveAspectRatio="none" aria-hidden="true">
          {shownPoly.length >= 2 && (
            <polygon className="mapPoly"
              points={shownPoly.map((p) => { const s = project(p); return `${s.x},${s.y}`; }).join(' ')} />
          )}
          {shownPoly.map((p, i) => { const s = project(p); return <circle key={i} cx={s.x} cy={s.y} r={4} className="mapPolyPt" />; })}
        </svg>
        <span className="mapCompass" aria-hidden="true">N ↑</span>
        <span className="mapNote">
          {tilesFailed ? 'Street tiles unavailable — pins by listing coordinates' : 'Pins by listing coordinates'} · draw filters this page only
        </span>
        <a className="mapAttrib" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
          © OpenStreetMap contributors
        </a>
        {plotted.map((l) => {
          const s = project(l);
          if (s.x < -60 || s.x > size.w + 60 || s.y < -40 || s.y > size.h + 40) return null;
          return (
            <button key={l.key} type="button"
              className={`mapPin${selected?.key === l.key ? ' mapPinOn' : ''}${polygon.length >= 3 && !pointInPolygon(l, polygon) ? ' mapPinOut' : ''}`}
              style={{ left: s.x, top: s.y }}
              aria-label={`${displayAddress(l)}, ${money(l.price)}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); if (!drawing) setSelected(l); }}>
              {shortPrice(l.price)}
            </button>
          );
        })}
        {selected && (
          <div className="mapPopup" role="dialog" aria-label={displayAddress(selected)}
            onPointerDown={(e) => e.stopPropagation()}>
            <button type="button" className="mapPopupClose" aria-label="Close" onClick={() => setSelected(null)}>×</button>
            <strong>{money(selected.price)}</strong>
            <div>{displayAddress(selected)}{selected.address && selected.city ? `, ${selected.city}` : ''}</div>
            <div className="meta">
              {[selected.beds != null ? `${selected.beds} bd` : '', selected.baths != null ? `${selected.baths} ba` : '',
                selected.sqft ? `${selected.sqft.toLocaleString()} sq ft` : ''].filter(Boolean).join(' · ')}
            </div>
            <a className="viewBtn" href={`/listing/${encodeURIComponent(selected.key)}`}>View details →</a>
          </div>
        )}
        {!plotted.length && <p className="mapEmpty">No coordinates in the feed for these homes yet — list view has them all.</p>}
      </div>
    </div>
  );
}
