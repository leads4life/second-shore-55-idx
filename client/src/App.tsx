import { Component, Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import type { ReactNode } from 'react';

// Error boundary: a crash in one section (e.g. featured listings) must NEVER
// blank the whole page. Fixed Oct 28, 2026 after React error #310 blanked home.
class SectionBoundary extends Component<{ children: ReactNode; label: string }, { crashed: boolean }> {
  state = { crashed: false };
  static getDerivedStateFromError() { return { crashed: true }; }
  componentDidCatch(err: unknown) { console.error('SectionBoundary caught:', this.props.label, err); }
  render() {
    if (this.state.crashed) return <section className="pageBody"><p className="subNote">{this.props.label} is unavailable right now — the rest of the site still works.</p></section>;
    return this.props.children;
  }
}
import type { City, County, FeatureFlags, Listing, SearchParams, SiteData, Subdivision } from './types';
import { BRAND, setBrand } from './types';
import { SubdivisionSelect } from './SubdivisionSelect';
import { PlaceTypeahead } from './PlaceTypeahead';
import { MapSearch, hasCoords, pointInPolygon } from './MapSearch';
import type { LatLng } from './MapSearch';
import { displayAddress, EMPTY_SEARCH, PILLS, normalizeFeatures, pillActive, pillToParams, queryToSearch, queryToSoldFilters, searchToQuery } from './types';
import { cachedReactionKind, cachedSite, currentPortalCounts, featuredListings, getPortal, getSite, money, reactListing, registerVisitor, searchListings, trackActivity, type PortalCounts } from './api';
import { IntentGateHost } from './IntentGate';
import Joy from './Joy';
import { openListingOverlay } from './listingOverlay';
import { currentRoute, installRouter, navigateTo } from './router';
import { syncHead } from './seoHead';
import { CmsBody, CtaBand, MissingCmsPage } from './cms';
import { regionName, setArea, t } from './copy';
import { AgeBadge, CityCards, CityNeighborLinks, CountyPage, CountySections, PillCommunities, RegionCards, cityCardMeta, countMeta, countyCities, faqCount, guideCount } from './Areas';
import { MarketMethodologySection } from './market';
import { longDate } from './blogMarkup';
// Performance round 2: Pages.tsx (route pages + listing detail + portal)
// is lazy-loaded as one chunk so home/search/guide first paint does not
// carry it. Marina stays static: its greeting pop-in/fade timers start on
// mount, and lazy-loading it would shift that timing. Admin was already
// lazy. openListingOverlay lives in its own tiny module so card clicks
// do not pull Pages back into the main bundle.
// A page served as HTML is redrawn in one step when the chunk is already
// here (main.tsx waits for it). React.lazy always shows its fallback for
// a frame, even for loaded code, and that emptied the page: the footer
// jumped up and back (layout shift 0.5 to 0.9 on desktop). The choice is
// pinned per mount so a page never remounts and loses what was typed.
type PagesModule = typeof import('./Pages');
let pagesModule: PagesModule | null = null;
export const preloadPages = () => import('./Pages').then((m) => { pagesModule = m; });
function pageOf<K extends keyof PagesModule>(name: K): PagesModule[K] {
  const load = lazy(() => import('./Pages').then((m) => ({ default: m[name] as ComponentType<object> })));
  return function LoadedPage(props: object) {
    const [Page] = useState<ComponentType<object>>(() => (pagesModule ? pagesModule[name] as ComponentType<object> : load));
    return <Page {...props} />;
  } as unknown as PagesModule[K];
}
const BlogPostPage = pageOf('BlogPostPage');
const BuyingPage = pageOf('BuyingPage');
const ContactPage = pageOf('ContactPage');
const ListingDetailPage = pageOf('ListingDetailPage');
const MarketDetailPage = pageOf('MarketDetailPage');
const OpenHousesPage = pageOf('OpenHousesPage');
const PortalPage = pageOf('PortalPage');
const SaveSearchButton = pageOf('SaveSearchButton');
const SellingPage = pageOf('SellingPage');
const SharedPage = pageOf('SharedPage');
const SoldPage = pageOf('SoldPage');
const pageFallback = <p className="subNote" role="status">Loading…</p>;
const AdminPage = lazy(() => import('./Admin').then((m) => ({ default: m.AdminPage })));
const LeadJsonPage = lazy(() => import('./LeadJson').then((m) => ({ default: m.LeadJsonPage })));
// Community 3D is lazy for a stronger reason than the
// pages above: the server only reports the feature when the switch is
// on and a Google key exists, so until the owner sets one up this chunk —
// and its stylesheet — is never requested at all. The static guides
// carry no trace of it either way.
const Community3D = lazy(() => import('./Community3D').then((m) => ({ default: m.Community3D })));

// Dec 19, 2026: real paths, not hash routes. Static guide files load at
// /community/... and this router renders the same page over them (live
// listings, Marina, portal); old #/ links are shimmed in router.ts. The
// returned "#/route" shape is internal only.
function useHash(): string {
  const [h, setH] = useState(() => { installRouter(); return currentRoute(); });
  useEffect(() => {
    const fn = () => { setH(currentRoute()); window.scrollTo(0, 0); };
    window.addEventListener('popstate', fn);
    window.addEventListener('idx:route', fn);
    return () => { window.removeEventListener('popstate', fn); window.removeEventListener('idx:route', fn); };
  }, []);
  return h;
}
// Beds/baths display: never render "?bd · 0ba".
// Missing feed fields are omitted; if both are missing, say so in plain text.
export function bedsBathsText(l: Listing): string {
  const parts: string[] = [];
  if (l.beds != null) parts.push(`${l.beds} bd`);
  if (l.baths != null) parts.push(`${l.baths} ba`);
  return parts.length ? parts.join(' · ') : 'Beds/baths not listed';
}
// Linkify guide text for display only: stored intro/FAQ text is unchanged,
// URLs in it just become clickable links (repair, Oct 28, 2026 — Palm Beach
// Polo body URLs were plain text with a space before the punctuation).
// Trailing punctuation stays in the sentence, not the href (Dec 20 audit:
// 17 URLs ended in "." or ")", three of them 404s). Identical rule to
// lib/static-pages.js splitUrlTail, balanced brackets included, so the
// link a person clicks is the link a crawler follows.
function splitUrlTail(raw: string): [string, string] {
  let url = raw; let tail = '';
  for (;;) {
    const last = url.slice(-1);
    if (!last) break;
    if ('.!?;:,\'"\u201d\u2019'.includes(last)) { tail = last + tail; url = url.slice(0, -1); continue; }
    const open = ({ ')': '(', ']': '[', '}': '{' } as Record<string, string>)[last];
    if (open && url.split(open).length < url.split(last).length) { tail = last + tail; url = url.slice(0, -1); continue; }
    break;
  }
  return [url, tail];
}
function linkify(text: string): ReactNode[] {
  return text.split(/(https?:\/\/[^\s<>"]+)/g).map((part, i) => {
    if (!/^https?:\/\//.test(part)) return <span key={i}>{part}</span>;
    const [url, tail] = splitUrlTail(part);
    return <span key={i}><a href={url} target="_blank" rel="noreferrer">{url}</a>{tail}</span>;
  });
}
// Real social icons (Oct 29, 2026, the owner: "just plain" two-letter marks are
// not good enough). Inline SVGs, one per network, rendered in the footer
// Connect row. Unknown networks fall back to the two-letter mark, so a
// new network never breaks the footer. URLs are unchanged — only the
// Facebook URL is real; the rest are still '#' placeholders per the
// never-guess-a-URL rule, until the owner supplies real handles.
function SocialIcon({ k }: { k: string }): ReactNode {
  const p: Record<string, string> = {
    facebook: 'M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z',
    x: 'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z',
    twitter: 'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z',
    youtube: 'M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z',
    linkedin: 'M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z',
    tiktok: 'M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z',
    pinterest: 'M12.017 0C5.396 0 .029 5.367.029 11.987c0 5.079 3.158 9.417 7.618 11.162-.105-.949-.199-2.403.041-3.439.219-.937 1.406-5.957 1.406-5.957s-.359-.72-.359-1.781c0-1.663.967-2.911 2.168-2.911 1.024 0 1.518.769 1.518 1.688 0 1.029-.653 2.567-.992 3.992-.285 1.193.6 2.165 1.775 2.165 2.128 0 3.768-2.245 3.768-5.487 0-2.861-2.063-4.869-5.008-4.869-3.41 0-5.409 2.562-5.409 5.199 0 1.033.394 2.143.889 2.741.099.12.112.225.085.345-.09.375-.293 1.199-.334 1.363-.053.225-.172.271-.401.165-1.495-.69-2.433-2.878-2.433-4.646 0-3.776 2.748-7.252 7.92-7.252 4.158 0 7.392 2.967 7.392 6.923 0 4.135-2.607 7.462-6.233 7.462-1.214 0-2.354-.629-2.758-1.379l-.749 2.848c-.269 1.045-1.004 2.352-1.498 3.146 1.123.345 2.306.535 3.55.535 6.607 0 11.985-5.365 11.985-11.987C23.97 5.39 18.592.026 11.985.026L12.017 0z',
    google: 'M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.28 19.27 5 16.05 5 12S8.28 4.73 12.3 4.73c1.85 0 3.48.68 4.76 1.81l1.6-1.6C17.02 3.4 14.85 2.5 12.3 2.5 7.04 2.5 2.8 6.79 2.8 12s4.24 9.5 9.5 9.5c5.08 0 8.75-3.57 8.75-8.72 0-.6-.06-1.18-.2-1.68z',
  };
  if (k === 'instagram') return <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" /></svg>;
  if (k === 'threads') return <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><text x="12" y="18" textAnchor="middle" fontSize="19" fontWeight="700" fill="currentColor">@</text></svg>;
  const d = p[k];
  if (!d) return <span>{k.slice(0, 2).toUpperCase()}</span>;
  return <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d={d} /></svg>;
}
// Guide internal linking (queue 4, existing data only): sibling
// subdivisions are the same city's other guides, taken as a deterministic
// alphabetical window starting after the current guide (wrapping, cap 12),
// so large cities do not all link the same first 12. City "neighbors" come
// ONLY from the geographic REGIONS serving lists above (North County,
// Central & West, Coastal & Beach, South County — the Golf/55+ cards are
// community types, not geography, and are excluded); a city absent from
// those lists (e.g. the western cities) gets no neighbor links rather
// than invented geography.
function siblingSubdivisions(city: City, sub: Subdivision): Subdivision[] {
  const sorted = [...city.subdivisions].sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
  const idx = sorted.findIndex((s) => s.slug === sub.slug);
  if (idx < 0) return sorted.filter((s) => s.slug !== sub.slug).slice(0, 12);
  const out: Subdivision[] = [];
  for (let i = 1; i < sorted.length && out.length < 12; i++) out.push(sorted[(idx + i) % sorted.length]);
  return out;
}
// Market link on every city guide (queue round 5): only the eight market
// cities (site.markets, from MARKET_CITIES) link to their own report.
// Every other guide links to the Markets index, worded so it never
// claims a report exists for that city.
function CityAreaLinks({ city, pills }: { city: City; pills: SiteData['pillPages'] }) {
  const mine = pills.filter((p) => (p.city || '').toLowerCase() === city.name.toLowerCase());
  return mine.length ? <p className="browseLinks areaLinks">{mine.map((p) => <a key={p.slug} href={`/pill/${p.slug}`}>{p.title}</a>)}</p> : null;
}
function CityMarketLinks({ city, markets }: { city: City; markets: { name: string; slug: string }[] }) {
  if (!markets.some((m) => m.slug === city.slug)) return null;
  return (<section className="cityGuideSection" aria-label={`${city.name} 55+ market report`}><div className="cityGuideMarket"><h3>{city.name} 55+ market report</h3><p>{t('marketBox', { city: city.name })}</p><a className="cityGuideMarketBtn" href={`/market/${city.slug}`}>Open the {city.name} report →</a></div></section>);
}
function ListingCard({ l, showView }: { l: Listing; showView?: boolean }) {
  // Dead-click fix, Oct 28, 2026: search and guide cards were plain
  // articles with no link, so photo/price clicks did nothing. Every
  // listing card now navigates to #/listing/<key> exactly like Featured:
  // photo link, clickable price + address, and a View details link.
  // (showView is kept for callers but the link is now always shown.)
  void showView;
  const detail = `/listing/${encodeURIComponent(l.key)}`;
  const office = (l as Listing & { office?: string }).office || '';
  const [reacted, setReacted] = useState<Record<string, boolean>>(() => { const k = cachedReactionKind(l.key); return k ? { [k]: true } : {}; });
  const react = async (kind: string) => { const n = await reactListing(l.key, kind, l).catch(() => null); setReacted(n ? { [n]: true } : {}); };
  const hideImg = (e: React.SyntheticEvent<HTMLImageElement>) => { e.currentTarget.style.display = 'none'; };
  return (
    <article className="card">
      <a href={detail} aria-label={`View ${displayAddress(l)}`} onClick={(e) => openListingOverlay(e, l.key)}>{l.photo ? <img src={l.photo} alt={displayAddress(l)} loading="lazy" onError={hideImg} /> : <div className="cardNoPhoto">No photo</div>}</a>
      <div className="cbody">
        <strong className="cardPrice"><a className="cardLink" href={detail} onClick={(e) => openListingOverlay(e, l.key)}>{money(l.price)}</a></strong>
        <AgeBadge status={l.age55} />
        <div className="cardMetaLine">{bedsBathsText(l)}{l.sqft ? ` · ${l.sqft.toLocaleString()} sq ft` : ''}</div>
        <div className="cardAddress"><a className="cardLink" href={detail} onClick={(e) => openListingOverlay(e, l.key)}>{displayAddress(l)}</a></div>
        <div className="cardMeta">
          <div className="courtesy">{office ? `Listing courtesy of ${office} · ` : ''}{l.mls ? `MLS# ${l.mls}` : ''}</div>
          <div className="reactRow" role="group" aria-label="Listing reactions">
            <button type="button" className="reactBtn" data-kind="fav" aria-pressed={!!reacted.fav} onClick={() => react('fav')}>{reacted.fav ? '♥ Favorite' : '♡ Favorite'}</button>
            <button type="button" className="reactBtn" data-kind="like" aria-pressed={!!reacted.like} onClick={() => react('like')}>👍 Like</button>
            <button type="button" className="reactBtn" data-kind="dislike" aria-pressed={!!reacted.dislike} onClick={() => react('dislike')}>👎 Not for me</button>
            <button type="button" className="reactBtn" data-kind="hide" aria-pressed={!!reacted.hide} onClick={() => react('hide')}>👁 Hide</button>
          </div>
          <a className="viewBtn" href={detail} onClick={(e) => openListingOverlay(e, l.key)}>View details →</a>
        </div>
      </div>
    </article>
  );
}
// Featured card, artifact home order: photo;
// price (large bold navy); "X bd · Y ba · Z sqft"; full address with NO
// redundant city line; courtesy line; then two button rows — Favorite /
// Like / Not for me, then Hide. Buttons call the existing reaction API
// (same as detail-page reactions); the card is tappable via its photo and
// "View details" link, not by wrapping buttons inside a link.
function FeaturedCard({ l }: { l: Listing }) {
  const [reacted, setReacted] = useState<Record<string, boolean>>(() => { const k = cachedReactionKind(l.key); return k ? { [k]: true } : {}; });
  const office = (l as Listing & { office?: string }).office || '';
  const metaParts = [bedsBathsText(l)];
  if (l.sqft) metaParts.push(`${l.sqft.toLocaleString()} sqft`);
  const react = async (kind: string) => { const n = await reactListing(l.key, kind, l).catch(() => null); setReacted(n ? { [n]: true } : {}); };;
  return (
    <article className="card featuredCard">
      <a href={`/listing/${encodeURIComponent(l.key)}`} aria-label={`View ${displayAddress(l)}`} onClick={(e) => openListingOverlay(e, l.key)}>{l.photo ? <img src={l.photo} alt={displayAddress(l)} loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : <div className="cardNoPhoto">No photo</div>}</a>
      <div className="cbody">
        <strong className="featPrice"><a className="cardLink" href={`/listing/${encodeURIComponent(l.key)}`} onClick={(e) => openListingOverlay(e, l.key)}>{money(l.price)}</a></strong>
        <AgeBadge status={l.age55} />
        <div className="featMeta">{metaParts.join(' · ')}</div>
        <div className="featAddress"><a className="cardLink" href={`/listing/${encodeURIComponent(l.key)}`} onClick={(e) => openListingOverlay(e, l.key)}>{displayAddress(l)}</a></div>
        <div className="courtesy">{office ? `Listing courtesy of ${office} · ` : ''}{l.mls ? `MLS# ${l.mls}` : ''}</div>
        <div className="reactRow" role="group" aria-label="Listing reactions">
          <button type="button" className="reactBtn" data-kind="fav" aria-pressed={!!reacted.fav} onClick={() => react('fav')}>{reacted.fav ? '♥ Favorite' : '♡ Favorite'}</button>
          <button type="button" className="reactBtn" data-kind="like" aria-pressed={!!reacted.like} onClick={() => react('like')}>👍 Like</button>
          <button type="button" className="reactBtn" data-kind="dislike" aria-pressed={!!reacted.dislike} onClick={() => react('dislike')}>👎 Not for me</button>
          <button type="button" className="reactBtn" data-kind="hide" aria-pressed={!!reacted.hide} onClick={() => react('hide')}>👁 Hide</button>
        </div>
      </div>
    </article>
  );
}

function RecentlyViewedStrip() {
  const [viewed, setViewed] = useState<Array<Record<string, unknown>>>([]);
  useEffect(() => { getPortal().then((d) => setViewed((d.viewed || []).slice(0, 8))).catch(() => {}); }, []);
  if (!viewed.length) return null;
  return (<section aria-label="Recently viewed"><h2 className="cityGuideSectionH">Recently viewed</h2><div className="grid">{viewed.map((v, i) => {
    const key = String(v.key || ''); const price = typeof v.price === 'number' ? money(v.price) : '';
    return (<article key={key || i} className="card"><div className="cbody">{v.photo ? <img className="cardImg" src={String(v.photo)} alt="" loading="lazy" decoding="async" /> : null}<strong>{price}</strong><div className="featAddress">{key ? <a className="cardLink" href={`/listing/${encodeURIComponent(key)}`} onClick={(e) => openListingOverlay(e, key)}>{String(v.address || 'Viewed home')}</a> : String(v.address || 'Viewed home')}</div><div className="meta">{String(v.city || '')}{v.mls ? ` · MLS# ${String(v.mls)}` : ''}</div></div></article>);
  })}</div></section>);
}
function SearchResults({ params, city, subdivision, onResults }: { params: SearchParams; city?: string; subdivision?: string; onResults?: (rows: Listing[], total: number) => void }) {
  const [rows, setRows] = useState<Listing[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [view, setView] = useState<'list' | 'map' | 'split'>('list');
  const [polygon, setPolygon] = useState<LatLng[]>([]);
  const onResultsRef = useRef(onResults);
  onResultsRef.current = onResults;
  const eff = useMemo(() => ({ ...params, city: city || params.city, subdivisions: subdivision ? [subdivision] : params.subdivisions }), [params, city, subdivision]);
  const effQ = searchToQuery(eff);
  useEffect(() => { setPage(1); setPolygon([]); }, [effQ]);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    searchListings(eff, page).then((d) => { if (!cancelled) { setRows(d.results); setTotal(d.total); setErr('');
      // Live-count CTA (BoldTrail style): publish this total for the
      // search form button — no extra feed query, it reuses this result.
      window.dispatchEvent(new CustomEvent('idx:search-total', { detail: { query: effQ, total: d.total } }));
      // Community 3D pins this exact result. Sharing it is the point:
      // the overlay can't disagree with the guide, and opening 3D
      // costs no extra Spark call.
      onResultsRef.current?.(d.results, d.total); } })
      .catch(() => { if (!cancelled) setErr('Listings could not be loaded right now. Please try again in a moment, or call or text ' + BRAND.phone + '.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [effQ, page, reloadKey]);
  const pages = Math.max(1, Math.ceil(total / 24));
  // Numbered pager: Prev / first / neighbours / last / Next, so a visitor
  // can jump without paging one by one through hundreds of pages.
  const pageNums: number[] = [];
  if (pages <= 7) { for (let i = 1; i <= pages; i++) pageNums.push(i); }
  else {
    const set = new Set([1, 2, pages - 1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
    pageNums.push(...[...set].sort((a, b) => a - b));
  }
  const goPage = (n: number) => { setPage(n); window.scrollTo(0, 0); };
  // Draw-area filter is client-side over the loaded page only (labelled
  // as such in the map toolbar) — no extra feed scan.
  const visibleRows = polygon.length >= 3
    ? rows.filter((l) => hasCoords(l) && pointInPolygon(l, polygon))
    : rows;
  return (
    <section>
      {loading && <div className="listingsInvite" role="status"><div><strong>{t('loadingListings')}</strong></div></div>}
      {err && <div className="listingsInvite" role="alert"><div><strong>Listings didn't load</strong><p>{err}</p></div><button type="button" className="btn ghost" onClick={() => setReloadKey((k) => k + 1)}>Try again</button></div>}
      {!loading && !err && total > 0 && <p className="liveCount">{total.toLocaleString()} 55+ home{total === 1 ? '' : 's'} from BeachesMLS{total > rows.length ? ` — showing ${rows.length} on this page` : ''}:</p>}
      {!loading && !err && rows.length === 0 && (
        <div className="listingsInvite"><div>
          <strong>{subdivision ? `Nothing is listed in ${subdivision} right now` : 'No homes match right now'}</strong>
          <p>{subdivision
            ? t('noneInCommunity')
            : t('noneInSearch')}</p>
        </div><div className="listingsInviteBtns">
          {subdivision && city && <a className="btn" href={`/search?city=${encodeURIComponent(city)}`}>See homes in {city}</a>}
          <a className="btn ghost" href="/page/contact">Ask an agent about it</a>
        </div></div>
      )}
      {rows.length > 0 && (
        <div className="viewToggle" role="group" aria-label="Results view">
          {(['list', 'map', 'split'] as const).map((v) => (
            <button key={v} type="button" className={`btn ghost${view === v ? ' viewOn' : ''}`}
              aria-pressed={view === v} onClick={() => setView(v)}>
              {v === 'list' ? 'List' : v === 'map' ? 'Map' : 'Split'}
            </button>
          ))}
          {polygon.length >= 3 && <span className="meta" role="status">Drawn area filters this page: {visibleRows.length} of {rows.length} homes</span>}
        </div>
      )}
      <div className={view === 'split' ? 'splitView' : ''}>
        {view !== 'list' && rows.length > 0 && (
          <MapSearch rows={rows} polygon={polygon} onPolygon={setPolygon} />
        )}
        {view !== 'map' && <div className="grid">{visibleRows.map((l) => <ListingCard key={l.key} l={l} />)}</div>}
      </div>
      {polygon.length >= 3 && visibleRows.length === 0 && rows.length > 0 && (
        <p className="subNote">No homes on this page fall inside your drawn area. Clear the area on the map to see all {rows.length}.</p>
      )}
      {pages > 1 && (
        <nav className="pager" aria-label="Pages">
          <button type="button" className="pagerBtn" disabled={page <= 1} onClick={() => goPage(page - 1)}>Prev</button>
          {pageNums.map((n, i) => (
            <span key={n}>
              {i > 0 && pageNums[i - 1] < n - 1 && <span aria-hidden="true"> … </span>}
              <button type="button" className={`pagerBtn${n === page ? ' pagerCurrent' : ''}`} disabled={n === page} aria-current={n === page ? 'page' : undefined} onClick={() => goPage(n)}>{n}</button>
            </span>
          ))}
          <button type="button" className="pagerBtn" disabled={page >= pages} onClick={() => goPage(page + 1)}>Next</button>
          <span className="pagerText">Page {page} of {pages} · {total} homes</span>
        </nav>
      )}
    </section>
  );
}
// Saved filter presets (queue round 5): named filter sets kept ONLY in
// this browser's localStorage — no server record, no tracking, distinct
// from portal saved searches/alerts. Deleting removes only the visitor's
// own preset from their own browser.
const PRESETS_KEY = 'secondshore.searchPresets.v1';
interface SearchPreset { name: string; params: SearchParams }
function loadPresets(): SearchPreset[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PRESETS_KEY) || '[]') as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((x): x is SearchPreset => !!x && typeof x === 'object' && typeof (x as SearchPreset).name === 'string' && !!(x as SearchPreset).params)
      .map((x) => ({ name: x.name.slice(0, 60), params: { ...EMPTY_SEARCH, ...Object.fromEntries(Object.entries(x.params).filter(([k, v]) => k in EMPTY_SEARCH && (typeof v === 'string' || typeof v === 'boolean'))), subdivisions: Array.isArray((x.params as SearchParams).subdivisions) ? (x.params as SearchParams).subdivisions.filter((n) => typeof n === 'string') : (((x.params as unknown as Record<string, unknown>).subdivision as string) ? [String((x.params as unknown as Record<string, unknown>).subdivision)] : []) } as SearchParams }))
      .slice(0, 20);
  } catch { return []; }
}
function SearchForm({ params, onChange, cities, counties }: { params: SearchParams; onChange: (p: SearchParams) => void; cities: City[]; counties: County[] }) {
  const set = (k: keyof SearchParams, v: string | boolean) => onChange({ ...params, [k]: v });
  const [presets, setPresets] = useState<SearchPreset[]>(loadPresets);
  const [presetName, setPresetName] = useState('');
  const [presetPick, setPresetPick] = useState('');
  const [presetMsg, setPresetMsg] = useState('');
  const [presetErr, setPresetErr] = useState('');
  const persistPresets = (next: SearchPreset[]) => {
    setPresets(next);
    try { localStorage.setItem(PRESETS_KEY, JSON.stringify(next)); return true; } catch { return false; }
  };
  const savePreset = () => {
    const name = presetName.trim().slice(0, 60);
    setPresetMsg('');
    if (!name) { setPresetErr('Enter a name for this filter preset first.'); return; }
    const existing = presets.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
    if (existing < 0 && presets.length >= 20) { setPresetErr('You have 20 presets saved in this browser — delete one before saving another.'); return; }
    const next = existing >= 0 ? presets.map((x, i) => (i === existing ? { name, params: { ...params } } : x)) : [...presets, { name, params: { ...params } }];
    if (!persistPresets(next)) { setPresetErr('This browser could not save the preset (storage unavailable).'); return; }
    setPresetErr(''); setPresetPick(name); setPresetName('');
    setPresetMsg(existing >= 0 ? `Preset “${name}” updated in this browser.` : `Preset “${name}” saved in this browser.`);
  };
  const recallPreset = () => {
    const found = presets.find((x) => x.name === presetPick);
    setPresetMsg('');
    if (!found) { setPresetErr('Choose a saved preset to recall first.'); return; }
    setPresetErr(''); setPresetMsg(`Preset “${found.name}” applied.`);
    onChange({ ...found.params });
  };
  const deletePreset = () => {
    const found = presets.find((x) => x.name === presetPick);
    setPresetMsg('');
    if (!found) { setPresetErr('Choose a saved preset to delete first.'); return; }
    if (!persistPresets(presets.filter((x) => x.name !== found.name))) { setPresetErr('This browser could not delete the preset (storage unavailable).'); return; }
    setPresetErr(''); setPresetPick(''); setPresetMsg(`Preset “${found.name}” deleted from this browser.`);
  };
  // Layout follows the artifact Precision Search screenshot:
  // row 1 City / ZIP / Subdivision / Property Type / Min / Max / Min Beds;
  // row 2 Min Baths / Keywords (wide) / Sort / Search / Refresh; QUICK pills;
  // collapsed Advanced filters; alerts bar below. Subdivision, Min Baths and
  // Keywords were already in SearchParams/server API — they were just not
  // shown in this form. Field names/labels match the screenshot; no guide
  // content is touched here.
  const submit = () => { navigateTo(`/search?${searchToQuery(params)}`); };
  // Live-count CTA: total published by SearchResults for the identical
  // query (filters already apply live via hash). Unknown/stale = Search.
  const [liveTotal, setLiveTotal] = useState<number | null>(null);
  const paramsQ = searchToQuery(params);
  useEffect(() => {
    setLiveTotal(null);
    const onTotal = (e: Event) => {
      const d = (e as CustomEvent).detail as { query: string; total: number };
      if (d && d.query === paramsQ) setLiveTotal(d.total);
    };
    window.addEventListener('idx:search-total', onTotal);
    return () => window.removeEventListener('idx:search-total', onTotal);
  }, [paramsQ]);
  const activeFilters = [params.city, params.zip, params.subdivisions.length ? 'sub' : '', params.type, params.minPrice, params.maxPrice, params.beds, params.baths, params.keywords, params.minSqft, params.minLotAcres, params.minYearBuilt, params.maxDom, params.features].filter(Boolean).length + (params.priceReduced ? 1 : 0);
  return (
    <form className="searchForm searchFormArtifact" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <PlaceTypeahead
        cities={cities}
        value={{ city: params.city, zip: params.zip, subdivisions: params.subdivisions }}
        onChange={(next) => onChange({ ...params, city: next.city, zip: next.zip, subdivisions: next.subdivisions })}
      />
      <label className="citySelect">CITY <select value={params.city} onChange={(e) => set('city', e.target.value)}><option value="">All 55+ areas</option>{counties.length > 1 ? counties.map((k) => <optgroup key={k.slug} label={k.name}>{countyCities(k, cities).map((c) => <option key={c.slug} value={c.name}>{c.name}</option>)}</optgroup>) : cities.map((c) => <option key={c.slug} value={c.name}>{c.name}</option>)}</select></label>
      <label>ZIP CODE <input inputMode="numeric" autoComplete="postal-code" value={params.zip} onChange={(e) => set('zip', e.target.value)} placeholder="e.g. 33437" /></label>
      <SubdivisionSelect cities={cities} city={params.city} label="55+ COMMUNITY" value={params.subdivisions} onChange={(next) => onChange({ ...params, subdivisions: next })} />
      <label>PROPERTY TYPE <select value={params.type} onChange={(e) => set('type', e.target.value)}><option value="">Any type</option><option value="Condo">Condominium</option><option value="SingleFamily">Single-family</option><option value="Townhouse">Townhome</option></select></label>
      <label>MIN PRICE <input type="number" min="0" inputMode="numeric" value={params.minPrice} onChange={(e) => set('minPrice', e.target.value)} placeholder="No min" /></label>
      <label>MAX PRICE <input type="number" min="0" inputMode="numeric" value={params.maxPrice} onChange={(e) => set('maxPrice', e.target.value)} placeholder="No max" /></label>
      <label>MIN BEDS <select value={params.beds} onChange={(e) => set('beds', e.target.value)}><option value="">Any</option><option value="1">1+</option><option value="2">2+</option><option value="3">3+</option><option value="4">4+</option><option value="5">5+</option><option value="6">6+</option></select></label>
      <label>MIN BATHS <select value={params.baths} onChange={(e) => set('baths', e.target.value)}><option value="">Any</option><option value="1">1+</option><option value="2">2+</option><option value="3">3+</option><option value="4">4+</option><option value="5">5+</option></select></label>
      <label className="keywordsField">KEYWORDS <input value={params.keywords} onChange={(e) => set('keywords', e.target.value)} placeholder="Words from the listing, e.g. first floor, lake view" /></label>
      <label className="sortField">Sort: <select value={params.sort} onChange={(e) => set('sort', e.target.value)}><option value="price-asc">Price: Low to High</option><option value="price-desc">Price: High to Low</option></select></label>
      <button className="btn searchBtn" type="submit">{liveTotal !== null ? `Show ${liveTotal.toLocaleString()} home${liveTotal === 1 ? '' : 's'}` : 'Search'}</button>
      <button className="btn ghost refreshBtn" type="button" onClick={() => window.location.reload()}>Refresh</button>{activeFilters > 0 && <span className="meta" role="status">{activeFilters} filter{activeFilters === 1 ? '' : 's'} active</span>}{activeFilters > 0 && <button className="btn ghost" type="button" onClick={() => onChange({ ...EMPTY_SEARCH })}>Clear search</button>}
      <div className="pillRow" role="group" aria-label="Quick filters">
        <span className="quickLabel">QUICK:</span>
        {PILLS.map((p) => <button key={p} type="button" className={`quickPill ${pillActive(p, params) ? 'active' : ''}`} aria-pressed={pillActive(p, params)} onClick={() => onChange(pillToParams(p, params))}>{p}</button>)}
      </div>
      <div className="presetRow" role="group" aria-label="Saved filter presets in this browser">
        <label>Preset name <input value={presetName} maxLength={60} onChange={(e) => setPresetName(e.target.value)} placeholder="e.g. Delray 2 bed villas" aria-describedby={presetErr ? 'presetError' : undefined} aria-invalid={presetErr ? true : undefined} /></label>
        <button className="btn ghost" type="button" onClick={savePreset}>Save preset</button>
        <label>Saved presets <select value={presetPick} onChange={(e) => setPresetPick(e.target.value)} aria-describedby={presetErr ? 'presetError' : undefined}>
          <option value="">{presets.length ? 'Choose a preset…' : 'No presets saved yet'}</option>
          {presets.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
        </select></label>
        <button className="btn ghost" type="button" onClick={recallPreset}>Recall preset</button>
        <button className="btn ghost" type="button" onClick={deletePreset}>Delete preset</button>
        {presetErr && <span id="presetError" className="formError" role="alert">{presetErr}</span>}
        {presetMsg && <span className="meta" role="status">{presetMsg}</span>}
      </div>
      <details className="advDetails"><summary>▸ Advanced filters</summary>
        <div className="advGrid">
          <label>Min sq ft <input type="number" value={params.minSqft} onChange={(e) => set('minSqft', e.target.value)} placeholder="e.g. 1500" /></label>
          <label>Min lot acres <input type="number" step="0.01" value={params.minLotAcres} onChange={(e) => set('minLotAcres', e.target.value)} placeholder="e.g. 0.25" /></label>
          <label>Built after <input type="number" value={params.minYearBuilt} onChange={(e) => set('minYearBuilt', e.target.value)} placeholder="e.g. 2000" /></label>
          <label>Days on market <select value={params.maxDom} onChange={(e) => set('maxDom', e.target.value)}><option value="">Any</option><option value="7">7</option><option value="14">14</option><option value="30">30</option><option value="90">90</option></select></label>
          <label className="advCheck"><input type="checkbox" checked={params.priceReduced} onChange={(e) => set('priceReduced', e.target.checked)} /> Price reduced</label>
        </div>
      </details>
    </form>
  );
}
// A subdivision guide's listings, plus the opt-in 3D button when the
// site offers one. The button sits above the homes because it shows
// those homes; the guide's words, hero, and question header are
// untouched, and a reader who ignores it gets exactly today's page.
function SubdivisionListings({ city, sub, community3d, disclaimer }: { city: City; sub: Subdivision; community3d: boolean; disclaimer: string }) {
  const [rows, setRows] = useState<Listing[]>([]);
  const [total, setTotal] = useState(0);
  return (
    <>
      {community3d && (
        <Suspense fallback={null}>
          <Community3D
            citySlug={city.slug} cityName={city.name} sub={sub}
            listings={rows} total={total} disclaimer={disclaimer}
            renderListing={(l) => <ListingCard l={l} />}
          />
        </Suspense>
      )}
      <SearchResults
        params={EMPTY_SEARCH} city={city.name} subdivision={sub.name}
        onResults={community3d ? (r, t) => { setRows(r); setTotal(t); } : undefined}
      />
    </>
  );
}
function SubGroups({ city }: { city: City }) {
  if (!city.subdivisions.length) return null;
  const groups: [string, Subdivision[]][] = [
    ['Condos and villas', city.subdivisions.filter((s) => s.propertyGroup === 'condo')],
    ['Detached homes', city.subdivisions.filter((s) => s.propertyGroup === 'single-family')],
    ['More than one home type', city.subdivisions.filter((s) => s.propertyGroup === 'other')],
  ];
  return (<section className="cityGuideSection" aria-label={`Communities in ${city.name}`}><h2 className="cityGuideSectionH">55+ communities in {city.name}</h2><p className="cityGuideSectionSub">{t('groupsSub', { n: city.subdivisions.length, communities: city.subdivisions.length === 1 ? 'community' : 'communities' })}</p>{groups.filter(([, g]) => g.length).map(([label, g]) => (
    <div key={label}><h3 className="cityGuideSubGroupH">{label} ({g.length})</h3><div className="grid">{g.map((s) => (
      <a key={s.slug} className="card subCard" href={`/community/${city.slug}/${s.slug}`}><div className="cbody"><strong>{s.name}</strong><p>{s.intro}</p>{s.contentOnly && <span className="meta">Information page — not a listing</span>}<span className="viewBtn subViewBtn">Open guide →</span></div></a>
    ))}</div></div>
  ))}</section>);
}

// Guide images carry the community name on an entrance sign in the lower
// half of the frame. As a short cover-cropped hero background the sign is
// cropped out on desktop, so illustrative guide images render as a full
// figure with the disclosure directly under it, title bar below that.
function GuideHero({ image, illustrative, title, meta, hero }: { image?: string; illustrative?: boolean; title: string; meta: string; hero: string }) {
  if (!image) return <div className="guideHero" style={{ backgroundImage: `linear-gradient(rgba(12,58,66,.6),rgba(12,58,66,.6)),url(${hero})` }}><div className="guideHeroInner"><h1>{title}</h1>{meta ? <p className="cityGuideHeroMeta">{meta}</p> : null}</div></div>;
  return <>
    <figure className="guideFigure"><img src={image} width={1600} height={1000} fetchPriority="high" alt={`${title.replace(/^55\+ Homes for Sale in |^Homes for Sale in /, '')} title card`} />{illustrative && <figcaption>Illustrative image — not an actual photo of this community.</figcaption>}</figure>
    <div className="guideTitleBar"><div className="guideHeroInner"><h1>{title}</h1>{meta ? <p className="cityGuideHeroMeta">{meta}</p> : null}</div></div>
  </>;
}
// Dec 19, 2026 (the owner: "remove the top duplicate and keep the questions as
// header"): the intro field is now a card/directory/Joy summary only. Guide
// pages open with one complete answer under a question H2, so the reader
// never gets the same facts in a loose paragraph and then again below it.
function GuideAnswer({ name, overview }: { name: string; overview: string }) {
  if (!overview) return null;
  return (<section className="cityGuideSection"><h2 className="cityGuideSectionH">{t('aboutHeading', { name })}</h2>{overview.split(/\n\n+/).map((para, i) => <p key={i} className="cityGuideSectionBody">{linkify(para)}</p>)}</section>);
}
function GuideDisclaimer() {
  return <p className="subNote guideDisclaimer">{t('guideDisclaimer')}</p>;
}
// Confirmation box (Dec 20, 2026 — the owner approved deleting the templated
// pointer FAQs; this replaces them). Built from data, not prose: labels
// repeat the way labels do, but the links, manager names, and searches
// differ because the facts differ. A row we have nothing for is omitted
// rather than filled with a sentence. lib/static-pages.js renders the
// identical box, so people see what crawlers see.
function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}
function ConfirmationBox({ rows }: { rows: ([string, ReactNode] | null)[] }) {
  const real = rows.filter(Boolean) as [string, ReactNode][];
  if (!real.length) return null;
  return (
    <section className="cityGuideSection" aria-label={t('confirmTitle')}>
      <h2 className="cityGuideSectionH">{t('confirmTitle')}</h2>
      <div className="confirmBox"><dl>{real.map(([label, node]) => (
        <div className="confirmRow" key={label}><dt>{label}</dt><dd>{node}</dd></div>
      ))}</dl></div>
    </section>
  );
}
function listingsConfirmRow(label: string, params: SearchParams): [string, ReactNode] {
  return ['Fees', <><a href={`/search?${searchToQuery(params)}`}>Homes for sale in {label}</a>{' '}<span className="confirmNote">{t('feesRow')}</span></>];
}
function ageConfirmRow(): [string, ReactNode] {
  return ['Age rule', <><a href="/page/ageRules">How 55+ rules work</a>{' '}<span className="confirmNote">{t('ageRow')}</span></>];
}
function SubConfirmationBox({ city, sub }: { city: City; sub: Subdivision }) {
  // Same kinds and same caption fallback as lib/static-pages.js, so a
  // country-club or voluntary neighborhood link never says "HOA website"
  // in one layer and something else in the other.
  const kind = sub.hoaKind
    || (/^Voluntary neighborhood association/i.test(sub.hoaNote || '') ? 'neighborhood'
      : /club's own site|club and community site/i.test(sub.hoaNote || '') ? 'club' : '');
  const hoaLabel = ({ manager: 'Management company page', builder: 'Builder page', portal: 'Resident portal', club: 'Club website', neighborhood: 'Neighborhood association', official: 'Association website' } as Record<string, string>)[kind] || 'Association website';
  const rowLabel = kind === 'club' ? 'Club' : kind === 'neighborhood' ? 'Neighborhood' : 'Association';
  const rows: ([string, ReactNode] | null)[] = [];
  if (sub.hoaUrl) {
    rows.push([rowLabel, <><a href={sub.hoaUrl} target="_blank" rel="noreferrer">{hoaLabel}{hostOf(sub.hoaUrl) ? ` — ${hostOf(sub.hoaUrl)}` : ''}</a>{sub.hoaNote ? <>{' '}<span className="confirmNote">{sub.hoaNote}</span></> : null}</>]);
  } else if (!sub.hoaManager && !sub.contentOnly) {
    // No official site means say so.
    rows.push(['Association', <span className="confirmNote">{t('noSiteRow', { name: sub.name })}</span>]);
  }
  if (sub.hoaManager) {
    const contact = [sub.hoaManagerPhone, sub.hoaManagerEmail].filter(Boolean).join(' · ');
    rows.push(['Manager on record', <>{sub.hoaManagerUrl ? <a href={sub.hoaManagerUrl} target="_blank" rel="noreferrer">{sub.hoaManager}</a> : sub.hoaManager}{contact ? <>{' '}<span className="confirmNote">{contact}</span></> : null}</>]);
  }
  // Content-only guides claim no prices or availability, so they don't
  // get a listings row that would contradict the page itself.
  if (!sub.contentOnly) rows.push(listingsConfirmRow(sub.name, { ...EMPTY_SEARCH, city: city.name, subdivisions: [sub.name] }));
  rows.unshift(ageConfirmRow());
  return <ConfirmationBox rows={rows} />;
}
// Listing overlay host, Oct 30, 2026 (artifact modal): card clicks dispatch
// 'secondshore:open-listing' instead of navigating. The host renders the SAME
// ListingDetailPage in modal mode over the current page — no hash change,
// so Back/forward history is untouched. Close restores body scroll and the
// exact saved scroll position.
function ListingOverlayHost({ portalEnabled, soldEnabled }: { portalEnabled: boolean; soldEnabled: boolean }) {
  const [overlayKey, setOverlayKey] = useState<string | null>(null);
  const savedScroll = useRef(0);
  useEffect(() => {
    const fn = (e: Event) => {
      const k = (e as CustomEvent<{ key?: string }>).detail?.key;
      if (!k) return;
      savedScroll.current = window.scrollY;
      document.body.style.overflow = 'hidden';
      setOverlayKey(k);
    };
    window.addEventListener('secondshore:open-listing', fn);
    return () => window.removeEventListener('secondshore:open-listing', fn);
  }, []);
  if (!overlayKey) return null;
  const close = () => { setOverlayKey(null); document.body.style.overflow = ''; window.scrollTo(0, savedScroll.current); };
  return <Suspense fallback={<p className="subNote" role="status">Loading listing…</p>}><ListingDetailPage listingKey={overlayKey} inModal onClose={close} portalEnabled={portalEnabled} soldEnabled={soldEnabled} /></Suspense>;
}

// Our Company. The words live in the store now,
// layout classes included, because the old component's own comment said
// the seed "no longer drives this route" — which meant admin edits
// changed what Google read and nothing a visitor saw, and the two copies
// had already drifted on years of experience and on rentals. Code still
// supplies the communities list, since those links derive from the guides
// that actually exist.
function OurCompanyPage({ cities, counties, page }: { cities: City[]; counties: County[]; page?: SiteData['pages'][string] }) {
  if (!page?.bodyHtml) return <MissingCmsPage title="About the Firm" />;
  const communities = (
    <>
      <h2 className="ourCompanyCommunitiesH">{t('aboutAreasTitle')}</h2>
      <p className="ourCompanyCommunitiesIntro">{t('aboutAreasSub')}</p>
      {counties.map((k) => <div key={k.slug}><h3 className="countyName"><a href={`/county/${k.slug}`}>{k.name}</a></h3><RegionCards county={k} cities={cities} /></div>)}
    </>
  );
  return (
    <section className="ourCompanyPage" aria-label={page.title || 'About the Firm'}>
      <h1 className="ourCompanyH2">{page.title || 'About the Firm'}</h1>
      <CmsBody html={page.bodyHtml} slots={{ 'communities-we-serve': communities }} required={['communities-we-serve']} />
      <CtaBand />
    </section>
  );
}

function TurnedOffPage({ title }: { title: string }) {
  return (
    <section className="dsPage">
      <h1>{title}</h1>
      <p className="dsIntro">This feature is turned off right now. Search homes for sale, or call or text <a href={BRAND.tel}>{BRAND.phone}</a> and an agent will help.</p>
      <p><a className="btn" href="/search">Search Homes</a></p>
    </section>
  );
}

// Behavioral triggers (switch OFF default): exit-intent / 90s on site /
 // repeat guide views prompt to save a search or contact. Frequency-
 // capped (once per session, dismiss remembered 7 days), z-index below
 // Marina (50) and the registration modal (60) so it never covers them.
function BehavioralPrompt({ enabled }: { enabled: boolean }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    try {
      if (sessionStorage.getItem('behavioralShown')) return;
      const dismissed = Number(localStorage.getItem('behavioralDismissed') || 0);
      if (dismissed && Date.now() - dismissed < 7 * 864e5) return;
    } catch { /* storage unavailable */ }
    let done = false;
    const fire = () => { if (done) return; done = true; try { sessionStorage.setItem('behavioralShown', '1'); } catch { /* ignore */ } setShow(true); };
    const timer = window.setTimeout(fire, 90000);
    const onLeave = (e: MouseEvent) => { if (e.clientY <= 0) fire(); };
    document.addEventListener('mouseout', onLeave);
    return () => { window.clearTimeout(timer); document.removeEventListener('mouseout', onLeave); };
  }, [enabled]);
  if (!enabled || !show) return null;
  const dismiss = () => { try { localStorage.setItem('behavioralDismissed', String(Date.now())); } catch { /* ignore */ } setShow(false); };
  return (
    <div className="behavioralPrompt" role="dialog" aria-label="Save your search">
      <button type="button" className="behavioralClose" aria-label="Dismiss" onClick={dismiss}>×</button>
      <strong>{t('promptTitle')}</strong>
      <p>{t('promptBody')}</p>
      <div className="behavioralBtns"><a className="btn" href="/search" onClick={dismiss}>Save a search</a><a className="btn ghost" href="/page/contact" onClick={dismiss}>Contact us</a></div>
    </div>
  );
}
function AgentsPage({ agents }: { agents: NonNullable<SiteData['agents']> }) {
  return (
    <section className="dsPage"><h1>Our Agents</h1>
      {agents.length === 0 ? <p className="dsIntro">No agent profiles have been added yet. Call or text <a href={BRAND.tel}>{BRAND.phone}</a>.</p>
      : <div className="agentGrid">{agents.map((a) => (
        <article key={a.slug} className="card"><div className="cbody">
          {a.photoUrl && <img src={a.photoUrl} alt={a.name} className="agentPhoto" loading="lazy" />}
          <h2>{a.name}</h2>
          {a.areas.length > 0 && <p className="meta">Areas: {a.areas.join(', ')}</p>}
          {a.bio && <p>{a.bio}</p>}
          <p><a href={`/agents/${a.slug}`}>View profile →</a></p>
        </div></article>))}
      </div>}
    </section>
  );
}
function AgentProfilePage({ agent }: { agent?: NonNullable<SiteData['agents']>[number] }) {
  if (!agent) return <section className="dsPage"><h1>Agent not found</h1><p className="dsIntro"><a href="/agents">Meet the team</a></p></section>;
  return (
    <section className="dsPage">
      {agent.photoUrl && <img src={agent.photoUrl} alt={agent.name} className="agentPhoto" />}
      <h1>{agent.name}</h1>
      {agent.areas.length > 0 && <p className="meta">Areas: {agent.areas.join(', ')}</p>}
      {agent.bio && <p className="dsBodyText">{agent.bio}</p>}
      <p><a className="btn" href="/search">Search homes</a>{' '}<a className="btn ghost" href="/page/contact">Contact us</a></p>
    </section>
  );
}

// Campaign landing pages. Admin could create /lp/
// addresses and count their visits, but nothing on the site drew them:
// anyone who clicked an ad got "Page not found".
interface LandingData { slug: string; headline: string; subtext: string; criteria: Partial<SearchParams> }
function LandingPage({ slug }: { slug: string }) {
  const [data, setData] = useState<LandingData | null>(null);
  const [missing, setMissing] = useState(false);
  const [f, setF] = useState({ name: '', email: '', phone: '', consent: false });
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [formErr, setFormErr] = useState('');
  useEffect(() => {
    let off = false;
    setData(null); setMissing(false); setState('idle');
    fetch(`/api/lp/${encodeURIComponent(slug)}`).then(async (r) => { if (!r.ok) throw new Error('missing'); const d = await r.json() as LandingData; if (!off) setData(d); }).catch(() => { if (!off) setMissing(true); });
    return () => { off = true; };
  }, [slug]);
  if (missing) return <section className="dsPage"><h1>Page not found</h1><p className="dsIntro">That page isn't available. <a href="/search">Search homes for sale</a> or <a href="/directory">browse 55+ communities</a>.</p></section>;
  if (!data) return <section className="dsPage"><p>Loading…</p></section>;
  const c = data.criteria || {};
  const params: SearchParams = { ...EMPTY_SEARCH, city: String(c.city || ''), zip: String(c.zip || ''), beds: String(c.beds || ''), maxPrice: String(c.maxPrice || ''), features: String(c.features || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean).join(',') };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setFormErr('');
    if (!f.name.trim() || !f.email.includes('@')) { setFormErr('Please enter your name and a valid email address.'); return; }
    if (!f.consent) { setFormErr(`Please check the consent box so ${BRAND.shortName} may contact you about homes.`); return; }
    setState('busy');
    try { await registerVisitor({ name: f.name.trim(), email: f.email.trim(), phone: f.phone.trim(), method: 'Landing Page', ref: `lp:${data.slug}`, consent: true }); setState('done'); }
    catch { setState('idle'); setFormErr(`That didn't go through. Please try again, or call or text ${BRAND.phone}.`); }
  };
  return (
    <section className="dsPage"><h1>{data.headline || 'Homes in 55+ communities'}</h1>
      {data.subtext && <p className="dsIntro">{data.subtext}</p>}
      <div className="card"><div className="cbody">
        {state === 'done' ? <p role="status"><strong>Thank you.</strong> An agent will be in touch. Your favorites and saved searches are in <a href="/portal">My Portal</a>.</p> : (
          <form className="contactForm" onSubmit={submit}>
            <label>Name * <input required autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
            <label>Email * <input required type="email" autoComplete="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
            <label>Phone (optional) <input type="tel" autoComplete="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
            <label className="consentField"><input type="checkbox" required checked={f.consent} onChange={(e) => setF({ ...f, consent: e.target.checked })} /> I agree {BRAND.shortName} may contact me about homes. *</label>
            <div className="fullField"><button className="btn" type="submit" disabled={state === 'busy'}>{state === 'busy' ? 'Sending…' : 'Get in touch'}</button></div>
            {formErr && <p className="fullField formError" role="alert">{formErr}</p>}
          </form>)}
      </div></div>
      <SearchResults params={params} />
    </section>
  );
}

function Notice() {
  const [text, setText] = useState('');
  useEffect(() => {
    let t = 0;
    const on = (e: Event) => { setText(String((e as CustomEvent).detail || '')); window.clearTimeout(t); t = window.setTimeout(() => setText(''), 6000); };
    window.addEventListener('idx:notice', on);
    return () => { window.removeEventListener('idx:notice', on); window.clearTimeout(t); };
  }, []);
  return <div className="siteNotice" role="alert" hidden={!text}>{text}</div>;
}

export default function App() {
  const hash = useHash();
  const [site, setSite] = useState<SiteData | null>(() => { const s = cachedSite(); if (s) { setBrand(s.branding); setArea(s.counties); } return s; });
  const [err, setErr] = useState('');
  const [featured, setFeatured] = useState<Listing[]>([]);
  const [featuredLoading, setFeaturedLoading] = useState(true);
  // Hooks MUST all run before any early return (Rules of Hooks). heroQuery
  // used to be declared after `if (!site) return ...`, so the first render
  // (loading) ran fewer hooks than later renders and React threw error #310
  // ("Rendered more hooks than during the previous render"), blanking home.
  const [heroPlace, setHeroPlace] = useState<{ city: string; zip: string; subdivisions: string[] }>({ city: '', zip: '', subdivisions: [] });
  const [mobileNav, setMobileNav] = useState(false);
  const [refine, setRefine] = useState<SearchParams>(EMPTY_SEARCH);
  const [portalCounts, setPortalCounts] = useState<PortalCounts | null>(currentPortalCounts());
  useEffect(() => {
    const onCounts = (e: Event) => setPortalCounts((e as CustomEvent).detail as PortalCounts | null);
    window.addEventListener('idx:portal-counts', onCounts);
    return () => window.removeEventListener('idx:portal-counts', onCounts);
  }, []);
  // Seed nav counts once site/features known (one portal fetch; counts
  // then stay current via idx:portal-counts from api.ts).
  useEffect(() => {
    if (!site || !normalizeFeatures(site.features).portal || portalCounts) return;
    getPortal().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [site]);
  useEffect(() => { getSite().then((s) => { setBrand(s.branding); setArea(s.counties); setSite(s); }).catch(() => setErr('Site data failed to load. Please refresh, or call or text ' + BRAND.phone + '.')); featuredListings().then(setFeatured).catch(() => setFeatured([])).finally(() => setFeaturedLoading(false)); }, []);
  useEffect(() => { setMobileNav(false); }, [hash]);
  // Visitor trail: guide_view / page_view into the admin
  // activity timeline; server dedupes same page within 30 minutes and
  // captures first-touch UTM/referrer. Admin route is never tracked.
  useEffect(() => {
    if (!site) return;
    const pth = hash.replace(/^#/, '') || '/';
    const seg = pth.split('?')[0].split('/').filter(Boolean);
    if (seg[0] === 'admin' || seg[0] === 'lead-json') return;
    if (seg[0] === 'community' && seg[1]) {
      const c = site.communities.find((x) => x.slug === seg[1]);
      const s = c && seg[2] ? c.subdivisions.find((x) => x.slug === seg[2]) : undefined;
      trackActivity('guide_view', { page: 'guide', path: pth.split('?')[0], city: c ? c.name : seg[1], subdivision: s ? s.name : '' });
    } else {
      const names: Record<string, string> = { '/': 'home', '/search': 'search', '/directory': 'directory', '/markets': 'markets', '/portal': 'portal', '/seller': 'selling', '/blog': 'blog', '/open-houses': 'open-houses' };
      const page = names[pth.split('?')[0]] || (seg[0] === 'page' ? seg[1] : seg[0] || 'home');
      trackActivity('page_view', { page, path: pth.split('?')[0] });
    }
  }, [hash, site]);
  // Retargeting/analytics (switch OFF default): pixel/tag scripts load
  // only when the switch is on AND IDs are configured in Configuration.
  useEffect(() => {
    if (!site || !normalizeFeatures(site.features).retargeting) return;
    const a = site.analytics || { metaPixelId: '', googleTagId: '' };
    const w = window as unknown as Record<string, unknown>;
    if (a.metaPixelId && !w.fbq) {
      const s = document.createElement('script');
      s.textContent = `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${a.metaPixelId.replace(/[^A-Za-z0-9]/g, '')}');fbq('track','PageView');`;
      document.head.appendChild(s);
    }
    if (a.googleTagId && !w.gtag) {
      const id = a.googleTagId.replace(/[^A-Za-z0-9-]/g, '');
      const s = document.createElement('script'); s.async = true; s.src = `https://www.googletagmanager.com/gtag/js?id=${id}`; document.head.appendChild(s);
      const s2 = document.createElement('script');
      s2.textContent = `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','${id}');`;
      document.head.appendChild(s2);
    }
  }, [site]);
  // The static generator owns the head. React used to
  // append a second JSON-LD graph and reset non-guide titles to the home
  // page's; now first load touches nothing, and in-app navigation copies
  // the destination file's own head. See seoHead.ts.
  useEffect(() => {
    if (!site) return;
    void syncHead((hash.replace(/^#/, '') || '/').split('?')[0], BRAND.shortName);
  }, [hash, site]);
  const features: FeatureFlags = normalizeFeatures(site?.features);
  useEffect(() => {
    if (!site) return;
    document.body.classList.toggle('feature-contact-off', !features.contactForm);
    document.body.classList.toggle('feature-portal-off', !features.portal);
    return () => { document.body.classList.remove('feature-contact-off', 'feature-portal-off'); };
  }, [site, features.contactForm, features.portal]);
  const path = hash.replace(/^#/, '') || '/';
  const parts = path.split('?')[0].split('/').filter(Boolean);
  const searchParams = useMemo(() => queryToSearch(hash), [hash]);
  // Loading state: render a navy hero skeleton
  // instead of a blank white page while site data loads.
  if (!site) return <main><section className="hero heroLive" style={{ background: '#14505c' }}><h1>55+ Homes for Sale</h1><p className="heroSub" role={err ? 'alert' : undefined}>{err || 'Loading ' + BRAND.shortName + '…'}</p>{err && <p><button type="button" className="btn" onClick={() => window.location.reload()}>Try again</button>{' '}<a className="btn ghost" href={BRAND.tel}>{`Call/Text ${BRAND.phone}`}</a></p>}</section></main>;
  const cities = site.communities;
  const counties = site.counties || [];
  const city = parts[0] === 'community' ? cities.find((c) => c.slug === parts[1]) : undefined;
  const sub = city && parts[2] ? city.subdivisions.find((s) => s.slug === parts[2]) : undefined;
  const hero = site.branding.images?.hero || '/assets/hero-second-shore.webp';
  const route = '/' + parts.join('/');
  // Live-site home search: ONE pill
  // input + Search, Popular pills below, call line below the search.
  // The full Precision Search form lives ONLY on #/search, never on home.
  const heroSearch = (e: React.FormEvent) => {
    e.preventDefault();
    // Structured chips only: city / ZIP / subdivisions
    // picked from the list; unmatched typed text never becomes a search.
    if (!heroPlace.city && !heroPlace.zip && !heroPlace.subdivisions.length) { navigateTo('/search'); return; }
    navigateTo(`/search?${searchToQuery({ ...EMPTY_SEARCH, ...heroPlace })}`);
  };
  // The five cities with the most 55+ guides.
  const popular = [...cities].sort((a, b) => b.subdivisions.length - a.subdivisions.length).slice(0, 5).map((c) => c.name);
  return (
    <>
      <a className="skipLink" href="#app" onClick={(e) => { e.preventDefault(); document.getElementById('app')?.focus(); }}>Skip to content</a>{site.demo && <aside id="demoBar" aria-label="Demo notice">{t('demoNotice')}</aside>}<div id="liveTopBar" role="region" aria-label="Office"><div className="topBarInner"><span>{t('topBar')}</span>{BRAND.brokerName ? <span>{BRAND.brokerName}, Broker</span> : null}<a className="topBarPhone" href={BRAND.tel}>{`Call/Text ${BRAND.phone}`}</a></div></div>
      <header id="topbar">
        <a className="brand" href="/"><img id="navLogo" src="/assets/logo-small.png" width={171} height={43} alt={BRAND.brokerageName} /></a>
        <button type="button" className="navToggle" aria-expanded={mobileNav} aria-controls="mainNav" onClick={() => setMobileNav((v) => !v)}>☰ Menu</button>
        <nav id="mainNav" aria-label="Main" className={mobileNav ? 'navOpen' : ''}>
          <a href="/" className={route === '/' ? 'navActive' : ''}>Home</a><a href="/search" className={route === '/search' ? 'navActive' : ''}>Search Homes</a><a href="/directory" className={route === '/directory' || route.startsWith('/community') || route.startsWith('/county') ? 'navActive' : ''}>55+ Communities</a>{features.soldDisplay && <a href="/sold" className={route === '/sold' ? 'navActive' : ''}>Recently Sold</a>}<a href="/page/ourCompany" className={route === '/page/ourCompany' ? 'navActive' : ''}>Our Company</a>
          <a href="/page/buying" className={route === '/page/buying' ? 'navActive' : ''}>Buying</a><a href="/page/selling" className={route === '/page/selling' || route === '/seller' ? 'navActive' : ''}>Selling</a><a href="/page/ageRules" className={route === '/page/ageRules' ? 'navActive' : ''}>55+ Rules</a>
          {features.contactForm && <a href="/page/contact" className={route === '/page/contact' ? 'navActive' : ''}>Contact</a>}
          {features.portal && <a href="/portal" className="portalNavLink" aria-label={portalCounts ? `My Portal, ${portalCounts.favorites} favorites, ${portalCounts.savedSearches} saved searches` : 'My Portal'}>{`❤ My Portal${portalCounts && portalCounts.favorites + portalCounts.savedSearches > 0 ? ` (${portalCounts.favorites} ♥ · ${portalCounts.savedSearches} saved)` : ''}`}</a>}
        </nav>
        {features.portal && <div className="topActions"><a className="btn ghost portalBtn" href="/portal" aria-label={portalCounts ? `My Portal, ${portalCounts.favorites} favorites, ${portalCounts.savedSearches} saved searches` : 'My Portal'}>{`❤ My Portal${portalCounts && portalCounts.favorites + portalCounts.savedSearches > 0 ? ` (${portalCounts.favorites} ♥ · ${portalCounts.savedSearches} saved)` : ''}`}</a></div>}
      </header>
      <main id="app" tabIndex={-1}>
        {route === '/' && (
          <div className="homePage">
            <section className="hero heroLive" style={{ backgroundImage: `linear-gradient(rgba(9,45,52,.45),rgba(9,45,52,.72)),url(${hero})` }}>
              <h1>{site.pages.home?.heroHeadline || t('homeTitle')}</h1>
              {site.pages.home?.heroSub && <p className="heroSub">{site.pages.home.heroSub}</p>}
              <form className="heroSearch" onSubmit={heroSearch}>
                <PlaceTypeahead
                  cities={cities}
                            value={heroPlace}
                  onChange={setHeroPlace}
                  label={t('homeSearchLabel')}
                  placeholder={t('homeSearchPlaceholder')}
                  variant="hero"
                />
                <button className="btn heroSearchBtn" type="submit">Search</button>
              </form>
              <p className="heroPopular">Most communities:{' '}
                {popular.map((p) => <a key={p} className="popularPill" href={`/search?city=${encodeURIComponent(p)}`}>{p}</a>)}
              </p>
              <p className="heroCall">{t('heroCall')} <a href={BRAND.tel}>{BRAND.phone}</a></p>
            </section>
            <RecentlyViewedStrip /><SectionBoundary label="Recently updated homes"><section className="pageBody featuredSection homeFeatured"><h2>{t('homeFeaturedTitle')}</h2>
              <p className="featuredSub">{t('homeFeaturedSub')}</p>
              {featuredLoading
                ? <p className="featuredCount" role="status">{t('homeFeaturedLoading')}</p>
                : (featured || []).length > 0
                ? <p className="featuredCount">{t('homeFeaturedCount', { n: Math.min(24, featured.length) })}</p>
                : <p className="subNote">{t('homeFeaturedEmpty')} <a href="/search">Open the full search</a></p>}
              <div className="grid featuredGrid">{(featured || []).slice(0, 24).map((l) => (
                <FeaturedCard key={l.key} l={l} />
              ))}</div></section></SectionBoundary>
            <section className="homeWelcomeBand"><div className="homeInner">
            {site.pages.home?.welcomeHtml && <CmsBody html={site.pages.home.welcomeHtml} />}
            <h3 className="homeSub">{t('homeAreasTitle')}</h3>
              <p className="homeSubIntro">{t('homeAreasSub')}</p>
              <CountySections counties={counties} cities={cities} />
            <h3 className="homeSub">{t('homeGuidesTitle')}</h3>
              <p className="homeSubIntro homeGuidesIntro">{t('homeGuidesSub')}</p>
              <div className="grid homeGuideGrid">{cities.map((c) => (
                <a key={c.slug} className="card homeGuideCard" href={`/community/${c.slug}`}><div className="cbody"><strong>{c.name}</strong><p className="meta">{cityCardMeta(c)}</p><span className="exploreBtn">See communities</span></div></a>
              ))}</div>
            <h3 className="homeSub">{t('homeMarketsTitle')}</h3>
              <p className="homeSubIntro">{t('homeMarketsSub')}</p>
              <p className="browseLinks homeMarketPills">{site.markets.map((m) => <a key={m.slug} href={`/market/${m.slug}`}>{m.name}</a>)}</p>
            </div></section>
            <section className="homeRefineSection"><div className="homeRefineCard"><h2>{t('homeRefineTitle')}</h2>
              <p>{t('homeRefineSub')}</p>
              <form className="homeRefineForm" onSubmit={(e) => { e.preventDefault(); navigateTo(`/search?${searchToQuery(refine)}`); }}>
                <label className="homeRefineCity">City or ZIP code <input value={refine.city || refine.zip} onChange={(e) => { const v = e.target.value; setRefine(/^\d{5}$/.test(v.trim()) ? { ...refine, zip: v.trim(), city: '' } : { ...refine, city: v, zip: '' }); }} placeholder="e.g. Boynton Beach or 33437" /></label>
                <label>Property type <select value={refine.type} onChange={(e) => setRefine({ ...refine, type: e.target.value })}><option value="">Any type</option><option value="SingleFamily">Single Family</option><option value="Condo">Condo</option><option value="Townhouse">Townhome</option></select></label>
                <label>Beds <select value={refine.beds} onChange={(e) => setRefine({ ...refine, beds: e.target.value })}><option value="">Any</option><option value="1">1+</option><option value="2">2+</option><option value="3">3+</option><option value="4">4+</option><option value="5">5+</option></select></label>
                <label>Baths <select value={refine.baths} onChange={(e) => setRefine({ ...refine, baths: e.target.value })}><option value="">Any</option><option value="1">1+</option><option value="2">2+</option><option value="3">3+</option><option value="4">4+</option></select></label>
                <label>Min price <select value={refine.minPrice} onChange={(e) => setRefine({ ...refine, minPrice: e.target.value })}><option value="">No min</option><option value="100000">$100k</option><option value="200000">$200k</option><option value="300000">$300k</option><option value="400000">$400k</option><option value="500000">$500k</option><option value="650000">$650k</option><option value="750000">$750k</option><option value="1000000">$1M</option><option value="1500000">$1.5M</option><option value="2000000">$2M</option><option value="3000000">$3M</option><option value="5000000">$5M</option></select></label>
                <label>Max price <select value={refine.maxPrice} onChange={(e) => setRefine({ ...refine, maxPrice: e.target.value })}><option value="">No max</option><option value="100000">$100k</option><option value="200000">$200k</option><option value="300000">$300k</option><option value="400000">$400k</option><option value="500000">$500k</option><option value="650000">$650k</option><option value="750000">$750k</option><option value="1000000">$1M</option><option value="1500000">$1.5M</option><option value="2000000">$2M</option><option value="3000000">$3M</option><option value="5000000">$5M</option></select></label>
                <div className="homeRefineBtnRow"><button className="btn homeRefineBtn" type="submit">Search 55+ Homes</button></div>
              </form>
            </div></section>
            <section className="homeBrowseSection"><div className="homeInner"><h2>{t('homeBrowseTitle')}</h2>
              <p>{t('homeBrowseSub')}</p>
              <p className="homeCtaRow"><a className="btn homeCtaPrimary" href="/directory">{t('homeBrowseBtn')}</a>{' '}<a className="btn homeCtaGhost" href="/markets">Market Reports</a></p>
            </div></section>
          </div>
        )}
        {route === '/search' && (
          <section className="searchPage dsPage"><h1>Search 55+ Homes</h1><p className="dsIntro">{t('searchIntro')}</p><p className="dsNote">{t('listingsNote')}{features.registrationGate ? ' Registration after 2 free views.' : ''}</p>
            <SearchForm params={searchParams} onChange={(p) => { navigateTo(`/search?${searchToQuery(p)}`); }} cities={cities} counties={counties} />
            <RecentlyViewedStrip /><Suspense fallback={null}><SaveSearchButton params={searchParams} portalEnabled={features.portal} alertsEnabled={features.savedSearchAlerts} /></Suspense>
            <SearchResults params={searchParams} />
          </section>
        )}
        {route === '/sold' && (features.soldDisplay ? <Suspense fallback={pageFallback}><SoldPage cities={cities} initial={queryToSoldFilters(hash)} /></Suspense> : <TurnedOffPage title="Recently Sold" />)}
        {route === '/directory' && (
          <section className="dsPage"><h1>{t('directoryTitle')}</h1><p className="dsIntro">{t('directoryIntro')}</p>{counties.map((k) => (
            <section key={k.slug} className="countySection" id={k.slug} aria-label={k.name}><h2>{k.name}</h2><p>{k.intro} <a href={`/county/${k.slug}`}>Read the {k.name} overview</a></p><CityCards cities={countyCities(k, cities)} hero={hero} /></section>
          ))}
          {(site.pillPages || []).length > 0 && <section className="cityGuideSection" aria-label={t('topicsTitle')}><h2 className="cityGuideSectionH">{t('topicsTitle')}</h2><p className="browseLinks">{(site.pillPages || []).map((p) => <a key={p.slug} href={`/pill/${p.slug}`}>{p.title}</a>)}</p></section>}
          <CtaBand /></section>
        )}
        {route === '/markets' && (
          <section className="dsPage"><h1>{t('marketsTitle')}</h1><p className="dsIntro">{t('marketsIntro')}</p>
            {t('marketsBody').split(/\n\n+/).map((x, i) => <p key={i} className="cityGuideSectionBody">{x}</p>)}
            <div className="marketIndexGrid">{site.markets.map((m) => { const c = cities.find((x) => x.slug === m.slug); return (
              <div key={m.slug} className="card marketIndexCard"><div className="cbody"><strong>{m.name}</strong><p>{t('marketBox', { city: m.name })}</p><p><a className="exploreBtn" href={`/market/${m.slug}`}>Open the report →</a></p>{c && <p><a href={`/community/${c.slug}`}>{guideCount(c.subdivisions.length)}</a> · <a href={`/search?city=${encodeURIComponent(m.name)}`}>Homes for sale</a></p>}</div></div>); })}</div>
            <MarketMethodologySection methodology={site.marketMethodology} derivatives={features.marketDerivatives} />
            <p className="cityGuideSectionBody">{t('marketsMissing')}</p>
            <CtaBand /></section>
        )}
        {parts[0] === 'county' && (() => { const k = counties.find((x) => x.slug === parts[1]); return k ? <CountyPage county={k} cities={cities} markets={site.markets} /> : <section className="dsPage"><h1>County not found</h1><p className="dsNote"><a href="/directory">See the counties we cover</a></p></section>; })()}
        {parts[0] === 'community' && city && parts[2] && !sub && <section className="dsPage"><h1>Community guide not found</h1><p className="dsNote">That community guide does not exist. <a href={`/community/${city.slug}`}>Back to the {city.name} guide</a></p></section>}
        {parts[0] === 'community' && city && !parts[2] && (
          <section className="cityGuidePage"><GuideHero image={city.image} illustrative={city.imageIllustrative} title={`55+ Homes for Sale in ${city.name}, FL`} meta={countMeta([guideCount(city.subdivisions.length), faqCount(city.faq.length)]) || 'City guide'} hero={hero} /><div className="cityGuideBody"><GuideAnswer name={city.name} overview={city.overview || city.intro} />
            <CityAreaLinks city={city} pills={site.pillPages || []} />
            <section className="cityGuideSection" aria-label={`Homes for sale in ${city.name}`}><h2 className="cityGuideSectionH">Homes for Sale in {city.name}</h2><p className="cityGuideSectionSub">{t('listingsNote')}{features.registrationGate ? ' Registration after 2 free views.' : ''}</p><SearchResults params={EMPTY_SEARCH} city={city.name} /></section>
            <SubGroups city={city} />
            {city.neighborhoodsHtml && (<section className="cityGuideSection" aria-label={`Neighborhoods in ${city.name}`}><h2 className="cityGuideSectionH">Neighborhoods in {city.name}</h2><div className="cityGuideSectionBody" dangerouslySetInnerHTML={{ __html: city.neighborhoodsHtml }} /></section>)}
            <CityMarketLinks city={city} markets={site.markets} />
            <CityNeighborLinks city={city} cities={cities} counties={counties} />
            {city.faq.length > 0 && (<section className="cityGuideSection" aria-label="Frequently asked questions"><h2 className="cityGuideSectionH">Frequently asked questions</h2><div className="cityGuideFaqList">{city.faq.map((f, i) => <div className="cityGuideFaqItem" key={i}><h3>{f.q}</h3><p>{linkify(f.a)}</p></div>)}</div></section>)}
            <ConfirmationBox rows={[listingsConfirmRow(city.name, { ...EMPTY_SEARCH, city: city.name }), ageConfirmRow()]} />
            <GuideDisclaimer />
            <CtaBand />
          </div></section>
        )}
        {parts[0] === 'community' && city && sub && (
          <section className="cityGuidePage"><GuideHero image={sub.image} illustrative={sub.imageIllustrative} title={sub.contentOnly ? `${sub.name}, ${city.name}, FL` : `Homes for Sale in ${sub.name}, ${city.name}, FL`} meta={faqCount(sub.faq.length) || 'Community guide'} hero={hero} /><div className="cityGuideBody">
            <p className="crumb"><a href={`/community/${city.slug}`}>← 55+ communities in {city.name}</a></p>
            {sub.contentOnly && <p className="subNote">Information page — not a listing. No prices or availability are claimed beyond the sources quoted.</p>}
            <GuideAnswer name={sub.name} overview={sub.overview || sub.intro} />
            {!sub.contentOnly && (<section className="cityGuideSection" aria-label={`Homes for sale in ${sub.name}`}><h2 className="cityGuideSectionH">Homes for Sale in {sub.name}</h2><p className="cityGuideSectionSub">{t('listingsNote')}{features.registrationGate ? ' Registration after 2 free views.' : ''}</p><SubdivisionListings city={city} sub={sub} community3d={features.community3d} disclaimer={site.disclaimer} /></section>)}
            {sub.faq.length > 0 && (<section className="cityGuideSection" aria-label="Frequently asked questions"><h2 className="cityGuideSectionH">Frequently asked questions</h2><div className="cityGuideFaqList">{sub.faq.map((f, i) => <div className="cityGuideFaqItem" key={i}><h3>{f.q}</h3><p>{linkify(f.a)}</p></div>)}</div></section>)}
            <SubConfirmationBox city={city} sub={sub} />
            {siblingSubdivisions(city, sub).length > 0 && (<section className="cityGuideSection" aria-label={`More 55+ communities in ${city.name}`}><h2 className="cityGuideSectionH">More 55+ communities in {city.name}</h2>{siblingSubdivisions(city, sub).length === 1 ? <div className="grid">{siblingSubdivisions(city, sub).map((s) => <a key={s.slug} className="card subCard" href={`/community/${city.slug}/${s.slug}`}><div className="cbody"><strong>{s.name}</strong><p>{s.intro}</p><span className="viewBtn subViewBtn">Open guide →</span></div></a>)}</div> : <p className="browseLinks">{siblingSubdivisions(city, sub).map((s) => <a key={s.slug} href={`/community/${city.slug}/${s.slug}`}>{s.name}</a>)}</p>}<p><a href={`/community/${city.slug}`}>Everything in {city.name} →</a></p></section>)}
            <CityMarketLinks city={city} markets={site.markets} />
            <GuideDisclaimer />
            <CtaBand />
          </div></section>
        )}
        {parts[0] === 'community' && !city && <section className="dsPage"><h1>Guide not found</h1><p className="dsNote">That guide does not exist. <a href="/directory">Browse 55+ communities</a></p></section>}
        {route === '/blog' && !features.blog && <TurnedOffPage title="Blog" />}
        {route === '/blog' && features.blog && (
          <section className="dsPage"><h1>{t('blogTitle')}</h1>{site.blogPosts.length > 0 && <p className="dsIntro">{t('blogIntro')}</p>}{site.blogPosts.length === 0 ? <p className="dsIntro">No posts yet — check back soon.</p> : site.blogPosts.map((p) => <article key={p.slug}><h2><a href={`/blog/${encodeURIComponent(p.slug)}`}>{p.title}</a></h2><p className="meta">{[p.category, longDate(p.date)].filter(Boolean).join(' · ')}</p><p>{p.excerpt}</p></article>)}
            <p className="dsNote">Categories: {site.blogCategories.join(', ')}</p>
          <CtaBand /></section>
        )}
        {route === '/portal' && (features.portal ? <Suspense fallback={pageFallback}><PortalPage alertsEnabled={features.savedSearchAlerts} /></Suspense> : <TurnedOffPage title="My Portal" />)}
        {route === '/agents' && (features.agentPages ? <AgentsPage agents={site.agents || []} /> : <TurnedOffPage title="Our Agents" />)}
        {parts[0] === 'lp' && parts[1] && <LandingPage slug={decodeURIComponent(parts[1])} />}
        {parts[0] === 'agents' && parts[1] && (features.agentPages ? <AgentProfilePage agent={(site.agents || []).find((a) => a.slug === parts[1])} /> : <TurnedOffPage title="Our Agents" />)}
        {(route === '/lead-json' || parts[0] === 'lead-json') && <Suspense fallback={pageFallback}><LeadJsonPage leadId={parts[1]} /></Suspense>}
        {route === '/admin' && <Suspense fallback={<p className="subNote">Loading admin…</p>}><AdminPage /></Suspense>}
        {route === '/seller' && <Suspense fallback={pageFallback}><SellingPage estimateEnabled={features.sellerEstimate} page={site.pages.selling} /></Suspense>}
        {route === '/page/selling' && <Suspense fallback={pageFallback}><SellingPage estimateEnabled={features.sellerEstimate} page={site.pages.selling} /></Suspense>}
        {route === '/page/buying' && <Suspense fallback={pageFallback}><BuyingPage page={site.pages.buying} /></Suspense>}
        {route === '/open-houses' && (features.openHouses ? <Suspense fallback={pageFallback}><OpenHousesPage /></Suspense> : <TurnedOffPage title="Open Houses" />)}
        {parts[0] === 'market' && parts[1] && <Suspense fallback={pageFallback}><MarketDetailPage slug={parts[1]} soldEnabled={features.soldDisplay} /></Suspense>}
        {parts[0] === 'listing' && parts[1] && <Suspense fallback={pageFallback}><ListingDetailPage listingKey={decodeURIComponent(parts[1])} portalEnabled={features.portal} soldEnabled={features.soldDisplay} /></Suspense>}
        {parts[0] === 'blog' && parts[1] && (features.blog ? <Suspense fallback={pageFallback}><BlogPostPage slug={parts[1]} /></Suspense> : <TurnedOffPage title="Blog" />)}
        {parts[0] === 'share' && parts[1] && (features.portal ? <Suspense fallback={pageFallback}><SharedPage token={parts[1]} /></Suspense> : <TurnedOffPage title="Shared homes" />)}
        {parts[0] === 'pill' && parts[1] && (() => { const pill = (site.pillPages || []).find((p) => p.slug === parts[1]); return pill ? (
          <section className="cityGuidePage"><div className="guideHero" style={{ backgroundImage: `linear-gradient(rgba(12,58,66,.6),rgba(12,58,66,.6)),url(${hero})` }}><div className="guideHeroInner"><h1>{pill.title}</h1>{pill.faq.length ? <p className="cityGuideHeroMeta">{faqCount(pill.faq.length)}</p> : null}</div></div><div className="cityGuideBody">
            {(() => { const c = cities.find((x) => x.name.toLowerCase() === (pill.city || '').toLowerCase()); return c ? <p className="crumb"><a href={`/community/${c.slug}`}>55+ communities in {c.name} →</a></p> : null; })()}
            <GuideAnswer name="these communities" overview={pill.overview || pill.intro} />
            <PillCommunities refs={pill.communities} cities={cities} />
            <section className="cityGuideSection" aria-label={`55+ homes for sale in ${pill.city || regionName()}`}><h2 className="cityGuideSectionH">Homes for Sale in {pill.city || regionName()}</h2><p className="cityGuideSectionSub">{t('listingsNote')}{features.registrationGate ? ' Registration after 2 free views.' : ''}</p><SearchResults params={EMPTY_SEARCH} city={pill.city} /></section>
            {pill.faq.length > 0 && <section className="cityGuideSection" aria-label="Frequently asked questions"><h2 className="cityGuideSectionH">Frequently asked questions</h2><div className="cityGuideFaqList">{pill.faq.map((f, i) => <div className="cityGuideFaqItem" key={i}><h3>{f.q}</h3><p>{linkify(f.a)}</p></div>)}</div></section>}
            <ConfirmationBox rows={[listingsConfirmRow(pill.city || regionName(), { ...EMPTY_SEARCH, city: pill.city || '' }), ageConfirmRow()]} />
            <GuideDisclaimer />
            <CtaBand />
          </div></section>
        ) : <section className="dsPage"><h1>Guide not found</h1><p className="dsNote">That guide does not exist. <a href="/directory">Browse 55+ communities</a></p></section>; })()}
        {route === '/page/contact' && (features.contactForm ? <Suspense fallback={pageFallback}><ContactPage page={site.pages.contact} /></Suspense> : <TurnedOffPage title="Contact Us" />)}
        {route === '/page/ourCompany' && <OurCompanyPage cities={cities} counties={counties} page={site.pages.ourCompany} />}
        {route.startsWith('/page/') && route !== '/page/contact' && route !== '/page/ourCompany' && route !== '/page/selling' && route !== '/page/buying' && (site.pages[parts[1]]
          ? <section className="dsPage"><h1>{site.pages[parts[1]].title || parts[1]}</h1>{site.pages[parts[1]].bodyHtml ? <div className="dsBodyText" dangerouslySetInnerHTML={{ __html: site.pages[parts[1]].bodyHtml! }} /> : <p className="dsBodyText">{site.pages[parts[1]].body || ''}</p>}{!['privacy', 'terms', 'accessibility', 'fairHousing'].includes(parts[1]) && <CtaBand />}</section>
          : <section className="dsPage"><h1>Page not found</h1><p className="dsIntro">That page does not exist. Try the <a href="/">home page</a>, <a href="/search">home search</a>, or the <a href="/directory">55+ communities</a>.</p></section>
        )}
        {!['/', '/search', '/sold', '/directory', '/markets', '/blog', '/portal', '/admin', '/lead-json', '/seller', '/open-houses', '/agents'].includes(route)
          && !route.startsWith('/page/') && !['community', 'county', 'market', 'listing', 'blog', 'share', 'agents', 'pill', 'lead-json', 'lp'].includes(parts[0]) && (
          <section className="dsPage"><h1>Page not found</h1><p className="dsIntro">That page does not exist. Try the <a href="/">home page</a>, <a href="/search">home search</a>, or the <a href="/directory">55+ communities</a>.</p></section>
        )}
      </main>
      <Notice />
      <footer id="siteFooter">
        <div className="footCols">
          <div className="footCol"><h2>55+ Areas</h2>{counties.map((k) => <a key={k.slug} href={`/county/${k.slug}`}>{k.name}</a>)}<a href="/page/ageRules">How 55+ Rules Work</a><a className="footGold" href="/directory">All Communities ›</a></div>
          <div className="footCol"><h2>Company</h2><a href="/page/ourCompany">About the Firm</a>{features.agentPages && (site.agents || []).length > 0 && <a href="/agents">Our Agents</a>}<a href="/markets">Market Reports</a>{features.contactForm && <a href="/page/contact">Contact Us</a>}</div>
          <div className="footCol"><h2>Resources</h2><a href="/page/buying">Buy a Home</a><a href="/page/selling">Sell Your Home</a><a href="/page/finance">Finance</a>{site.pages.rentals && <a href="/page/rentals">Rentals</a>}{features.soldDisplay && <a href="/sold">Recently Sold</a>}{features.blog && <a href="/blog">55+ Guides</a>}{features.openHouses && <a href="/open-houses">Open Houses</a>}</div>
          <div className="footCol"><h2>Get Social</h2><div className="socialRow">{Object.entries(site.socials).filter(([, v]) => v && v !== '#').map(([k, v]) => {
            return <a key={k} className="socialBtn" href={v} target="_blank" rel="noreferrer" aria-label={k}><SocialIcon k={k.toLowerCase()} /></a>;
          })}</div></div>
          <div className="footCol brandCol"><span className="logoChip"><img src="/assets/logo-full.png" width={500} height={332} loading="lazy" alt={BRAND.brokerageName} /></span>
            <p>{t('footerBlurb')}</p>
            <p>{BRAND.brokerageName}{BRAND.brokerName ? <><br />{BRAND.brokerName}, Broker</> : null}</p>
            <p><a href={BRAND.tel}>{`Call/Text ${BRAND.phone}`}</a></p>
            <p className="fine">{BRAND.licenceLine}</p></div>
        </div>
        <p className="idxDisclaimer"><img src="/assets/equal-housing.png" alt="Equal Housing Opportunity" width="28" height="28" style={{ verticalAlign: 'middle', marginRight: 8 }} />{site.disclaimer}</p>
        <div className="footBar"><span>{`© ${new Date().getFullYear()} ${BRAND.brokerageName}`}</span><a href="/page/terms">Terms of Use</a><a href="/page/privacy">Privacy Policy</a><a href="/page/accessibility">Accessibility</a><a href="/page/fairHousing">Fair Housing</a><a href="/admin">Agent Log In</a></div>
      </footer>
      <ListingOverlayHost portalEnabled={features.portal} soldEnabled={features.soldDisplay} />
      <BehavioralPrompt enabled={features.behavioralTriggers} />
      {features.portal && <IntentGateHost />}
      {site.config.chatbot && features.joyChat && <Joy cities={cities} liveChat={features.liveChat} contactForm={features.contactForm} portalEnabled={features.portal} alertsEnabled={features.savedSearchAlerts} />}
    </>
  );
}
