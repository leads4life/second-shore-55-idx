// "See [community] in 3D".
//
// One community, its live listings, pins that all look the same, and a
// camera. That's the whole feature, and the omissions are the design:
// no price bands, no tiers, no shading, no boundaries, no tour, no
// typical prices, no hand-tuned order. The analysis the owner approved
// (~/workspace/explore3d-review/ANALYSIS-2026-12-19.md) is blunt about
// why — a brokerage colouring neighbourhoods by price is characterizing
// areas rather than showing homes, and guessed community prices break
// his rule that MLS data owns those facts. A live listing shows its own
// price. Nothing else does.
//
// Loading is opt-in all the way down. This module is a lazy chunk that
// App imports only when the server says the switch is on AND a Google
// key exists; the button appears only after the server confirms this
// guide has a sourced centre; Google's script loads only when a visitor
// presses the button. A crawler, and a reader who came for the words,
// never pays for any of it, and the static guide files don't change at
// all. Listings are the guide's own page-sized search result, handed in
// by App, so opening 3D costs zero extra Spark calls.
//
// Phones get the real thing. The demo flat-lined everything under
// 900px, which would have made this a desktop feature for a mostly
// phone audience. A visitor who taps the button has asked for 3D, so
// if the browser has WebGL2 they get it full-screen with the homes in a
// panel below the map. Width isn't the honest test — capability is —
// so the only fallback is a browser that genuinely can't draw it, and
// that fallback is the full list plus a plain explanation, not a
// satellite postcard pretending to be the feature.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Listing, Subdivision } from './types';
import { BRAND, displayAddress } from './types';
import { ageRestrictionNote, pinVerdict, unpinnedNote } from './community3dLogic';
import type { CommunityCenter } from './community3dLogic';
import './Community3D.css';

interface Camera { center: { lat: number; lng: number; altitude: number }; range: number; tilt: number; heading: number }
interface Map3D extends HTMLElement {
  center: Camera['center']; range: number; tilt: number; heading: number;
  flyCameraTo: (o: { endCamera: Camera; durationMillis: number }) => void;
  stopCameraAnimation: () => void;
}
interface Maps3DLib {
  Map3DElement: new (o: Record<string, unknown>) => Map3D;
  Marker3DInteractiveElement: new (o: Record<string, unknown>) => HTMLElement;
}
type GoogleWindow = Window & {
  google?: { maps: { importLibrary: (n: string) => Promise<unknown> } };
  gm_authFailure?: () => void;
  __community3dReady?: () => void;
};

// Camera feel borrowed from the demo, which got this part right: a slow
// community orbit that eases up to speed, gentle flights, motion you
// can pause. The approach range is deliberately wider than the demo's
// rooftop fly-in. Feed coordinates are sometimes a few doors off even
// when they're broadly right, so the camera shows a home in its
// surroundings instead of claiming one exact roof.
const ORBIT = { tilt: 62, lapMillis: 150000, rampMillis: 1500 };
const HOME = { range: 340, tilt: 64, millis: 2200 };
const RETURN_MILLIS = 1800;
const RESUME_MILLIS = 4000;
const PIN_HEIGHT = 18;

let googlePromise: Promise<void> | null = null;
let authFailed: (() => void) | null = null;

function loadGoogle(apiKey: string): Promise<void> {
  const w = window as GoogleWindow;
  if (w.google?.maps) return Promise.resolve();
  if (googlePromise) return googlePromise;
  googlePromise = new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('timeout')), 20000);
    const settle = (fn: () => void) => { window.clearTimeout(timer); fn(); };
    w.__community3dReady = () => settle(resolve);
    // Google calls this for a rejected key — wrong key, billing off,
    // this website not on the key's restriction list. It's also how a
    // dummy key fails in tests, which is exactly the path we want to
    // know stays graceful.
    w.gm_authFailure = () => { if (authFailed) authFailed(); settle(() => reject(new Error('auth'))); };
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=beta&libraries=maps3d&loading=async&callback=__community3dReady`;
    s.async = true;
    s.onerror = () => settle(() => reject(new Error('network')));
    document.head.append(s);
  }).catch((e) => { googlePromise = null; throw e; });
  return googlePromise;
}

function hasWebGL2(): boolean {
  try { return Boolean(document.createElement('canvas').getContext('webgl2')); } catch { return false; }
}

export function Community3D({ citySlug, cityName, sub, listings, total, disclaimer, renderListing }: {
  citySlug: string; cityName: string; sub: Subdivision;
  listings: Listing[]; total: number; disclaimer: string;
  renderListing: (l: Listing) => ReactNode;
}) {
  const [data, setData] = useState<{ center: CommunityCenter; apiKey: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ready' | 'error' | 'nogl'>('idle');
  const [errorKind, setErrorKind] = useState('');
  const reducedMotion = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches, []);
  const [paused, setPaused] = useState(reducedMotion);
  const [selected, setSelected] = useState<string | null>(null);
  const [listCollapsed, setListCollapsed] = useState(false);

  const buttonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<Map3D | null>(null);
  const libRef = useRef<Maps3DLib | null>(null);
  const pinRef = useRef<HTMLElement[]>([]);
  const cardRefs = useRef(new Map<string, HTMLLIElement>());
  const flightRef = useRef(0);
  const modeRef = useRef<'orbit' | 'held' | 'home'>('orbit');
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const resumeTimer = useRef<number | undefined>(undefined);
  const listingsRef = useRef(listings);
  listingsRef.current = listings;

  // The button exists only where a centre does. Every non-200 — feature
  // off, no key, no centre, unpublished guide — means render nothing.
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/community-3d/${encodeURIComponent(citySlug)}/${encodeURIComponent(sub.slug)}`)
      .then(async (r) => { if (!r.ok) return null; return r.json(); })
      .then((d) => { if (!cancelled && d?.center && d?.apiKey) setData(d); })
      .catch(() => { /* no button is the safe failure */ });
    return () => { cancelled = true; };
  }, [citySlug, sub.slug]);

  const center = data?.center;
  const ageNote = useMemo(() => ageRestrictionNote(sub), [sub]);
  const verdicts = useMemo(
    () => new Map(center ? listings.map((l) => [l.key, pinVerdict(l, center)] as const) : []),
    [listings, center]);
  const pinnedCount = [...verdicts.values()].filter((v) => v.pinned).length;

  const homeCamera = useCallback((heading?: number): Camera | null => {
    if (!center) return null;
    const map = mapRef.current;
    return {
      center: { lat: center.lat, lng: center.lng, altitude: 0 },
      range: center.rangeMeters, tilt: ORBIT.tilt,
      heading: heading ?? (map && Number.isFinite(map.heading) ? map.heading : 20),
    };
  }, [center]);

  const orbit = useCallback(() => {
    const map = mapRef.current;
    if (!map || pausedRef.current || document.hidden || modeRef.current === 'home') return;
    modeRef.current = 'orbit';
    flightRef.current += 1;
    const mine = flightRef.current;
    map.stopCameraAnimation();
    let h = Number.isFinite(map.heading) ? map.heading : 20;
    const began = performance.now();
    let last = began;
    const step = (now: number) => {
      if (mine !== flightRef.current || modeRef.current !== 'orbit' || pausedRef.current) return;
      // Easing up to speed matters more than the speed itself; a camera
      // that jerks into motion reads as a bug.
      const speed = Math.min(1, (now - began) / ORBIT.rampMillis);
      h = (h + ((now - last) * 360 * speed * speed) / ORBIT.lapMillis) % 360;
      last = now;
      const cam = homeCamera(h);
      if (cam) { map.center = cam.center; map.range = cam.range; map.tilt = cam.tilt; map.heading = cam.heading; }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }, [homeCamera]);

  const flyTo = useCallback((camera: Camera, millis: number, then?: () => void) => {
    const map = mapRef.current;
    if (!map) { then?.(); return; }
    flightRef.current += 1;
    const mine = flightRef.current;
    // Reduced motion, or a visitor who pressed Pause, gets cuts rather
    // than flights. The destination is identical; only the travelling
    // goes away.
    const duration = reducedMotion || pausedRef.current ? 0 : millis;
    let done = false;
    const arrive = () => { if (done || mine !== flightRef.current) return; done = true; then?.(); };
    map.addEventListener('gmp-animationend', arrive, { once: true });
    window.setTimeout(arrive, duration + 400);
    map.flyCameraTo({ endCamera: camera, durationMillis: duration });
  }, [reducedMotion]);

  const backToCommunity = useCallback(() => {
    setSelected(null);
    modeRef.current = 'orbit';
    const cam = homeCamera();
    if (cam) flyTo(cam, RETURN_MILLIS, orbit);
  }, [flyTo, homeCamera, orbit]);

  const showHome = useCallback((listing: Listing, focusCard = false) => {
    if (!center) return;
    const verdict = pinVerdict(listing, center);
    setSelected(listing.key);
    if (focusCard) {
      cardRefs.current.get(listing.key)?.scrollIntoView({
        block: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth',
      });
    }
    if (!verdict.pinned) return;
    modeRef.current = 'home';
    window.clearTimeout(resumeTimer.current);
    const map = mapRef.current;
    flyTo({
      center: { lat: verdict.lat, lng: verdict.lng, altitude: 0 },
      range: HOME.range, tilt: HOME.tilt,
      heading: map && Number.isFinite(map.heading) ? map.heading : 20,
    }, HOME.millis);
  }, [center, flyTo, reducedMotion]);

  const buildPins = useCallback(() => {
    const map = mapRef.current;
    const lib = libRef.current;
    if (!map || !lib || !center) return;
    for (const pin of pinRef.current) pin.remove();
    pinRef.current = [];
    // One pin, one colour, one size, no price label. The colour comes
    // from the site's own CSS variable so a spin-off rebrands it with
    // the rest of the site instead of inheriting someone else's navy.
    const color = getComputedStyle(document.documentElement).getPropertyValue('--navy').trim() || '#33494c';
    const PinElement = (lib as Maps3DLib & { PinElement?: new (o: Record<string, unknown>) => HTMLElement }).PinElement;
    for (const listing of listingsRef.current) {
      const verdict = pinVerdict(listing, center);
      if (!verdict.pinned) continue;
      const marker = new lib.Marker3DInteractiveElement({
        position: { lat: verdict.lat, lng: verdict.lng, altitude: PIN_HEIGHT },
        altitudeMode: 'RELATIVE_TO_GROUND', extruded: true,
        drawsWhenOccluded: true, sizePreserved: true,
        title: displayAddress(listing),
      });
      if (PinElement) {
        try { marker.replaceChildren(new PinElement({ background: color, borderColor: '#ffffff', glyphColor: '#ffffff', scale: 1 })); }
        catch { /* Google's default pin is a fine pin */ }
      }
      marker.addEventListener('gmp-click', () => showHome(listing, true));
      map.append(marker);
      pinRef.current.push(marker);
    }
  }, [center, showHome]);

  // Pins follow the guide's current page of listings, including when a
  // visitor closes 3D, pages the guide, and opens it again.
  useEffect(() => { if (phase === 'ready') buildPins(); }, [phase, listings, buildPins]);

  const start = useCallback(async () => {
    if (!data || !center || mapRef.current) return;
    if (!hasWebGL2()) { setPhase('nogl'); return; }
    setPhase('loading');
    setErrorKind('');
    authFailed = () => { setPhase('error'); setErrorKind('auth'); };
    try {
      await loadGoogle(data.apiKey);
      const w = window as GoogleWindow;
      if (!w.google) throw new Error('network');
      const lib = await w.google.maps.importLibrary('maps3d') as Maps3DLib & Record<string, unknown>;
      try {
        const markerLib = await w.google.maps.importLibrary('marker') as Record<string, unknown>;
        lib.PinElement = markerLib.PinElement;
      } catch { /* default pins */ }
      libRef.current = lib;
      const cam = homeCamera(20);
      if (!cam || !stageRef.current) throw new Error('stage');
      const map = new lib.Map3DElement({
        center: cam.center, range: cam.range, tilt: cam.tilt, heading: cam.heading,
        mode: 'SATELLITE',
        // Attribution is not ours to hide. The demo turned the default
        // UI off; this keeps Google's logo, credits, and controls, and
        // the layout never puts a panel over the map, so nothing can
        // cover them on a phone either.
        defaultUIHidden: false,
      });
      map.addEventListener('gmp-error', () => { setPhase('error'); setErrorKind('tiles'); });
      mapRef.current = map;
      stageRef.current.append(map);
      setPhase('ready');
      // A visitor who grabs the map owns the camera. The orbit stops
      // immediately and only drifts back after a few idle seconds, and
      // never while they're looking at a particular home.
      map.addEventListener('pointerdown', () => {
        if (modeRef.current === 'home') return;
        modeRef.current = 'held';
        flightRef.current += 1;
        map.stopCameraAnimation();
        window.clearTimeout(resumeTimer.current);
        resumeTimer.current = window.setTimeout(() => { if (modeRef.current === 'held') orbit(); }, RESUME_MILLIS);
      });
      orbit();
    } catch (e) {
      setPhase('error');
      setErrorKind(e instanceof Error ? e.message : 'network');
    }
  }, [data, center, homeCamera, orbit]);

  const close = useCallback(() => {
    setOpen(false);
    flightRef.current += 1;
    mapRef.current?.stopCameraAnimation();
    document.body.style.overflow = '';
    // Focus goes back to the button that opened this, every time.
    buttonRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    if (phase === 'idle') void start();
    else if (phase === 'ready' && modeRef.current !== 'home') orbit();
    const onKey = (e: KeyboardEvent) => {
      // A listing, its gallery, or the registration modal can open on
      // top of this view. While one is up it owns Escape and Tab;
      // closing the 3D view out from under it would strand the visitor.
      if (document.querySelector('.listingOverlay, .lightboxOverlay, .regModalOverlay')) return;
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      // aria-modal is a promise; this keeps it. Tab cycles inside the
      // overlay instead of wandering into the guide behind it.
      const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
        .filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // start/orbit run on the open transition, not on every identity change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, close]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) { flightRef.current += 1; mapRef.current?.stopCameraAnimation(); }
      else if (open && modeRef.current === 'orbit') orbit();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [open, orbit]);

  if (!data || !center) return null;

  const errorText = errorKind === 'auth'
    ? 'Google turned down this site\'s Maps key, so the 3D view can\'t start. That\'s a setup problem on our side, not anything you did. Every home is in the list here, with the same details the pins would have shown.'
    : errorKind === 'tiles'
      ? 'The 3D imagery couldn\'t start. Every home is in the list here, with the same details the pins would have shown.'
      : 'The 3D view couldn\'t load — usually that\'s the connection. Every home is in the list here, with the same details the pins would have shown.';

  return (
    <>
      <div className="c3dInvite">
        <button
          ref={buttonRef} type="button" className="btn c3dButton"
          aria-haspopup="dialog"
          onClick={() => { setEverOpened(true); setOpen(true); }}
        >
          See {sub.name} in 3D
        </button>
        <p className="subNote c3dInviteNote">
          Opens Google&apos;s photorealistic 3D view of {sub.name} with this page&apos;s live listings pinned on it.
          Nothing loads from Google until you press the button, and the imagery is heavy enough to notice on mobile data.
        </p>
      </div>

      {everOpened && (
        <div
          ref={dialogRef} className="c3dOverlay" role="dialog" aria-modal="true"
          aria-label={`${sub.name} in 3D`} hidden={!open}
        >
          <header className="c3dHeader">
            <div className="c3dTitle">
              <strong>{sub.name}</strong>
              <span>{cityName}, FL{BRAND.shortName ? ` · ${BRAND.shortName}` : ''}</span>
            </div>
            <div className="c3dHeaderBtns">
              {selected && phase === 'ready' && (
                <button type="button" className="btn ghost" onClick={backToCommunity}>Whole community</button>
              )}
              {phase === 'ready' && (
                <button
                  type="button" className="btn ghost" aria-pressed={paused}
                  onClick={() => {
                    const next = !paused;
                    setPaused(next);
                    pausedRef.current = next;
                    if (next) { flightRef.current += 1; mapRef.current?.stopCameraAnimation(); }
                    else if (modeRef.current !== 'home') orbit();
                  }}
                >
                  {paused ? 'Play motion' : 'Pause motion'}
                </button>
              )}
              <button ref={closeRef} type="button" className="btn" onClick={close}>Close 3D</button>
            </div>
          </header>

          <div className={`c3dBody${listCollapsed ? ' c3dListCollapsed' : ''}${phase === 'nogl' || phase === 'error' ? ' c3dNoMap' : ''}`}>
            <div className="c3dStage" ref={stageRef}>
              {phase === 'loading' && <p className="c3dStatus" role="status">Loading the 3D view of {sub.name}…</p>}
              {phase === 'nogl' && (
                <div className="c3dFallback">
                  <h2>This browser can&apos;t draw 3D</h2>
                  <p>
                    Google&apos;s 3D view needs WebGL2, and this browser doesn&apos;t offer it — older hardware and
                    some locked-down browsers don&apos;t. You aren&apos;t missing any listings: every home on this
                    page is in the list here, in the same order, with the same MLS details.
                  </p>
                </div>
              )}
              {phase === 'error' && (
                <div className="c3dFallback" role="alert">
                  <h2>The 3D view isn&apos;t available right now</h2>
                  <p>{errorText}</p>
                  <button type="button" className="btn ghost" onClick={() => { mapRef.current?.remove(); mapRef.current = null; pinRef.current = []; setPhase('idle'); void start(); }}>
                    Try again
                  </button>
                </div>
              )}
            </div>

            <section className="c3dPanel" aria-label={`Homes for sale in ${sub.name}`}>
              <button
                type="button" className="c3dSheetToggle" aria-expanded={!listCollapsed}
                onClick={() => setListCollapsed((v) => !v)}
              >
                {listCollapsed ? `Show homes (${listings.length})` : 'Hide homes'}
              </button>
              <div className="c3dPanelScroll">
                <h2>Homes for sale in {sub.name}</h2>
                {ageNote && <p className="c3dAgeNote">{ageNote}</p>}
                <p className="subNote">
                  {listings.length === 0
                    ? `No homes are currently listed in ${sub.name} in the live feed, so the 3D view shows the community itself with no pins. That means none are for sale there right now — not that the community has no homes.`
                    : `${listings.length} home${listings.length === 1 ? '' : 's'} from this page of the guide${total > listings.length ? `, out of ${total.toLocaleString()} live listings in ${sub.name}` : ''}, in the same order the guide shows them. ${pinnedCount} ${pinnedCount === 1 ? 'has' : 'have'} a pin.`}
                </p>
                {listings.length > 0 && (
                  <ol className="c3dList">
                    {listings.map((listing) => {
                      const verdict = verdicts.get(listing.key);
                      const isSelected = selected === listing.key;
                      return (
                        <li
                          key={listing.key}
                          ref={(el) => { if (el) cardRefs.current.set(listing.key, el); else cardRefs.current.delete(listing.key); }}
                          className={isSelected ? 'c3dItem c3dSelected' : 'c3dItem'}
                          aria-current={isSelected ? 'true' : undefined}
                        >
                          {verdict?.pinned && phase === 'ready' ? (
                            <button type="button" className="btn ghost c3dShowBtn" onClick={() => showHome(listing)}>
                              Show {displayAddress(listing)} from above
                            </button>
                          ) : verdict && !verdict.pinned ? (
                            <p className="c3dUnpinned">{unpinnedNote(verdict.reason, sub.name)}</p>
                          ) : null}
                          {/* The site's own listing card, unchanged, so
                              the listing firm, MLS number, and photo
                              text stay exactly as BeachesMLS requires
                              them everywhere else. */}
                          {renderListing(listing)}
                        </li>
                      );
                    })}
                  </ol>
                )}
                <p className="subNote c3dFine">
                  Pins sit where the MLS feed puts each home, which can be a few doors off, and Google&apos;s
                  imagery has its own date — a roof, a pool, or a vacant lot may have changed since. Nothing here
                  draws a community boundary, because we don&apos;t have one we&apos;d stand behind.
                  {center.source ? ` The camera centres on the community as recorded in ${center.source}.` : ''}
                </p>
                <p className="subNote c3dFine">{disclaimer}</p>
              </div>
            </section>
          </div>
        </div>
      )}
    </>
  );
}
