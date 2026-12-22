import type { SiteData, Listing, SearchParams } from './types';
import { searchToQuery } from './types';

let siteCache: SiteData | null = null;
export function cachedSite(): SiteData | null { return siteCache; }
export async function getSite(): Promise<SiteData> {
  if (siteCache) return siteCache;
  const r = await fetch('/api/site');
  if (!r.ok) throw new Error('Site data unavailable');
  siteCache = (await r.json()) as SiteData;
  return siteCache;
}
export async function searchListings(p: SearchParams, page = 1): Promise<{ results: Listing[]; total: number; page: number; pageSize: number }> {
  const r = await fetch(`/api/search?${searchToQuery(p)}&page=${page}`);
  if (!r.ok) throw new Error('Search unavailable');
  return r.json();
}
export async function featuredListings(): Promise<Listing[]> {
  try {
    const r = await fetch('/api/featured');
    if (!r.ok) return [];
    const d = await r.json();
    return Array.isArray(d.results) ? (d.results as Listing[]) : [];
  } catch { return []; }
}
export async function joySearch(criteria: Record<string, string>): Promise<{ total: number; seeAllUrl?: string }> {
  const r = await fetch('/api/assistant/joy-search', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ criteria }),
  });
  if (!r.ok) throw new Error('Marina search unavailable');
  return r.json();
}
export async function joyAiStatus(): Promise<{ dormant: boolean }> {
  try {
    const r = await fetch('/api/assistant/joy-ai-status');
    return r.json();
  } catch { return { dormant: true }; }
}
export interface Reaction { fav?: boolean; like?: boolean; dislike?: boolean; hidden?: boolean; listing?: Listing | null }
export interface SavedSearchRecord { id: string; name?: string; criteria: Record<string, unknown>; frequency: string; preferredFrequency?: string | null; unsubscribed?: boolean; createdAt?: string; lastSentAt?: string | null; snapshotCount?: number; lastCheckedAt?: string | null; lastCount?: number | null; previousCount?: number | null; duplicate?: boolean }
export interface PortalData { reactions: Record<string, Reaction>; viewed: Array<Record<string, unknown>>; savedSearches: SavedSearchRecord[] }
// Nav counts (BoomTown pattern): favorites + saved searches, seeded by
// /api/portal and kept current by reaction/save/delete calls below.
export interface PortalCounts { favorites: number; savedSearches: number }
let portalCounts: PortalCounts | null = null;
function publishCounts() {
  try { window.dispatchEvent(new CustomEvent('idx:portal-counts', { detail: portalCounts })); } catch { /* ignore */ }
}
export function currentPortalCounts(): PortalCounts | null { return portalCounts; }
function seedCounts(d: PortalData) {
  portalCounts = {
    favorites: Object.values(d.reactions || {}).filter((r) => r.fav).length,
    savedSearches: (d.savedSearches || []).length,
  };
  publishCounts();
}
function bumpCounts(dfav: number, dsaved: number) {
  if (!portalCounts) return;
  portalCounts = { favorites: Math.max(0, portalCounts.favorites + dfav), savedSearches: Math.max(0, portalCounts.savedSearches + dsaved) };
  publishCounts();
}
// Intent registration prompt (BoldTrail pattern): fired AFTER a favorite
// or saved search already succeeded; IntentGateHost decides whether to
// show it (unregistered, once per session, always dismissible).
function intentRegister(action: 'favorite' | 'save-search') {
  try { window.dispatchEvent(new CustomEvent('idx:intent-register', { detail: { action } })); } catch { /* ignore */ }
}
export async function getMe(): Promise<{ registered: boolean }> {
  const r = await fetch('/api/me');
  if (!r.ok) throw new Error('Registration state unavailable');
  return r.json();
}
export async function getPortal(): Promise<PortalData> {
  const r = await fetch('/api/portal');
  if (!r.ok) throw new Error('Portal unavailable');
  const d = (await r.json()) as PortalData;
  seedCounts(d);
  return d;
}
export async function clearRecentlyViewed(): Promise<void> {
  const r = await fetch('/api/portal/clear-viewed', { method: 'POST' });
  if (!r.ok) throw new Error('Could not clear recently viewed');
}
// Single-select reaction cache, Oct 29, 2026: the server enforces one active
// reaction per listing; this module mirrors it so buttons stay consistent
// across views in the same session (detail -> back to search, etc.) without
// a per-card portal fetch. Detail page + Portal also seed it from /api/portal.
type ReactionState = { fav?: boolean; like?: boolean; dislike?: boolean; hidden?: boolean };
const reactionCache: Record<string, ReactionState> = {};
export function cachedReactionKind(key: string): string | null {
  const r = reactionCache[key]; if (!r) return null;
  return r.fav ? 'fav' : r.like ? 'like' : r.dislike ? 'dislike' : r.hidden ? 'hide' : null;
}
export function seedReactionCache(reactions: Record<string, ReactionState>): void {
  for (const [k, v] of Object.entries(reactions || {})) reactionCache[k] = v;
}
export async function reactListing(key: string, kind: string, listing?: Listing): Promise<string | null> {
  const wasFav = !!(reactionCache[key] && reactionCache[key].fav);
  // A save that didn't save says so. Failures used to
  // clear the button and nothing else, so people lost homes they thought
  // they'd kept. The button now goes back to what the server still holds.
  const r = await fetch('/api/reaction', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, kind, listing }) }).catch(() => null);
  const d = r ? await r.json().catch(() => null) as { state?: ReactionState } | null : null;
  if (!r || !r.ok || !d || !d.state) {
    window.dispatchEvent(new CustomEvent('idx:notice', { detail: "That didn't save. Please check your connection and try again." }));
    return cachedReactionKind(key);
  }
  if (d && d.state) reactionCache[key] = d.state;
  const isFav = !!(d && d.state && d.state.fav);
  if (r.ok && d && d.state && wasFav !== isFav) bumpCounts(isFav ? 1 : -1, 0);
  if (r.ok && kind === 'fav' && isFav && !wasFav) intentRegister('favorite');
  return cachedReactionKind(key);
}
export async function saveSearch(criteria: SearchParams, frequency = 'Daily', name?: string, opts?: { intentPrompt?: boolean }): Promise<SavedSearchRecord> {
  const r = await fetch('/api/saved-search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ criteria: { ...criteria, features: criteria.features }, frequency, name: name || '' }) });
  if (!r.ok) throw new Error('Save failed');
  const d = (await r.json().catch(() => ({}))) as SavedSearchRecord;
  if (!d.duplicate) bumpCounts(0, 1);
  if (!opts || opts.intentPrompt !== false) intentRegister('save-search');
  return d;
}
export async function recordSavedSearchRun(id: string, count: number): Promise<void> {
  const r = await fetch(`/api/saved-search/${encodeURIComponent(id)}/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ count }) });
  if (!r.ok) throw new Error('Saved search run record failed');
}
export async function patchSavedSearch(id: string, frequency: string): Promise<void> {
  const r = await fetch(`/api/saved-search/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ frequency }) });
  if (!r.ok) throw new Error('Saved search update failed');
}
export async function renameSavedSearch(id: string, name: string): Promise<void> {
  const r = await fetch(`/api/saved-search/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
  if (!r.ok) throw new Error('Saved search rename failed');
}
export async function deleteSavedSearch(id: string): Promise<void> {
  const r = await fetch(`/api/saved-search/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!r.ok) throw new Error('Saved search delete failed');
  bumpCounts(0, -1);
}
export async function sellerEstimate(body: Record<string, string>): Promise<Record<string, unknown>> {
  const r = await fetch('/api/seller/estimate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}
export async function sellerSubmit(body: Record<string, unknown>): Promise<void> {
  const r = await fetch('/api/seller/submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('Seller submission failed');
}
export async function getMarket(slug: string): Promise<Record<string, unknown>> {
  const r = await fetch(`/api/market/${encodeURIComponent(slug)}`);
  if (!r.ok) throw new Error('Market unavailable');
  return r.json();
}
export async function rsvpOpenHouse(body: Record<string, string>): Promise<void> {
  const r = await fetch('/api/open-house/rsvp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('RSVP failed');
}
export async function shareListings(listings: Listing[]): Promise<{ url?: string }> {
  const r = await fetch('/api/share', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ listings }) });
  if (!r.ok) throw new Error('Share failed');
  return r.json();
}
export async function getListing(key: string): Promise<{ listing: Listing & Record<string, unknown>; openHouse?: { date: string; start?: string; end?: string } | null; sold?: Listing[]; gated?: boolean }> {
  const r = await fetch(`/api/listing/${encodeURIComponent(key)}`);
  const d = await r.json();
  if (!r.ok) {
    // Gated 403s still carry a listing summary (address/city/price/photo)
    // from the server — attach it so the registration modal can show the
    // home behind the form instead of a blank error page.
    const e = new Error(d.gated ? 'Registration required after 2 free views.' : 'Listing unavailable') as Error & { gatedListing?: Listing };
    if (d.gated && d.listing) e.gatedListing = d.listing as Listing;
    throw e;
  }
  return d;
}
export async function trackActivity(type: string, detail: Record<string, unknown>): Promise<void> {
  try {
    const q = new URLSearchParams(window.location.search);
    const attribution: Record<string, string> = {};
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) { const v = q.get(k); if (v) attribution[k] = v.slice(0, 120); }
    if (document.referrer) attribution.referrer = document.referrer.slice(0, 300);
    await fetch('/api/activity', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type, detail, attribution }), keepalive: true });
  } catch { /* tracking must never break the page */ }
}
export async function registerVisitor(body: { name: string; email: string; phone: string; method: string; ref: string; ownHomeAddress?: string; consent: boolean }): Promise<void> {
  const r = await fetch('/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('Registration failed');
  // Conversion events fire only if retargeting scripts were loaded
  // (switch on + IDs configured); otherwise these are no-ops.
  const w = window as unknown as { fbq?: (...a: unknown[]) => void; gtag?: (...a: unknown[]) => void };
  try { w.fbq?.('track', 'Lead'); w.gtag?.('event', 'generate_lead'); } catch { /* ignore */ }
}
export async function sendInquiry(body: Record<string, string>): Promise<void> {
  const r = await fetch('/api/inquiry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('Inquiry failed');
}
export async function sendContact(body: { firstName: string; lastName: string; email: string; phone: string; message: string; consent: boolean }): Promise<void> {
  const r = await fetch('/api/contact', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('Contact submission failed');
}
export type BlogPost = { slug: string; title: string; category: string; date: string; body: string };
// Kept after the first read, so an article opened as a full page is drawn
// complete the moment the app takes over.
const blogPosts = new Map<string, BlogPost>();
export const cachedBlogPost = (slug: string) => blogPosts.get(slug) || null;
export async function getBlogPost(slug: string): Promise<{ post: BlogPost }> {
  const r = await fetch(`/api/blog/${encodeURIComponent(slug)}`);
  if (!r.ok) throw new Error('Post not found');
  const d = await r.json() as { post: BlogPost };
  blogPosts.set(slug, d.post);
  return d;
}
export async function getShared(token: string): Promise<{ listings: Listing[] }> {
  const r = await fetch(`/api/share/${encodeURIComponent(token)}`);
  if (!r.ok) throw new Error('Shared list not found');
  return r.json();
}
export function money(n?: number): string {
  if (n === undefined || n === null) return '';
  return '$' + Math.round(n).toLocaleString('en-US');
}

import type { SoldFilters, SoldListing } from './types';
import { soldFiltersToQuery } from './types';
export interface SoldResponse { results: SoldListing[]; total: number; scanned: number; stats: { count: number; medianSoldPrice: number | null; medianPricePerSqft: number | null }; coverage?: { oldestSoldDate: string | null; newestSoldDate: string | null; windowCovered: boolean; capped: boolean } }
export async function getSold(f: SoldFilters): Promise<SoldResponse> {
  const r = await fetch(`/api/sold?${soldFiltersToQuery(f)}`);
  if (!r.ok) throw new Error('Sold data unavailable');
  return r.json();
}

export async function getSubdivisions(): Promise<{ subdivisions: string[]; count: number; seedCount: number; feedCount: number; source: string; updatedAt: string | null }> {
  const r = await fetch('/api/subdivisions');
  if (!r.ok) throw new Error('Subdivision roster unavailable');
  return r.json();
}
