// Sold subdivision dropdown deploy trigger
import { BlogBody, longDate } from './blogMarkup';
import { navigateTo } from './router';
import { useEffect, useRef, useState } from 'react';
import type { City, Listing, SearchParams, SoldFilters, SoldListing } from './types';
import { BRAND } from './types';
import { displayAddress, EMPTY_SEARCH, searchToQuery, soldFiltersToQuery } from './types';
import {
  cachedBlogPost, cachedReactionKind, clearRecentlyViewed, deleteSavedSearch, getBlogPost, getListing, getMarket, getPortal, getShared,
  money, patchSavedSearch, reactListing, recordSavedSearchRun, registerVisitor, renameSavedSearch, rsvpOpenHouse, saveSearch, sellerEstimate,
  seedReactionCache, sellerSubmit, sendContact, sendInquiry, shareListings, getSold, getSite, searchListings, type PortalData, type SoldResponse,
} from './api';
import { openListingOverlay } from './listingOverlay';
import { SubdivisionSelect } from './SubdivisionSelect';
import { PortalAccount } from './PortalAccount';
import { PlaceTypeahead } from './PlaceTypeahead';
import { monthlyPayment, hoaMonthly } from './mortgage';
import { ALERT_FREQUENCIES, criteriaChips, criteriaToParams, suggestedSearchName } from './savedSearch';
import { CmsBody, CtaBand, MissingCmsPage } from './cms';
import { areaName, t } from './copy';
import type { CmsPageData } from './cms';
import { MarketMethodologySection, daysOnMarketLabel } from './market';
import type { MarketMethodology } from './types';
export { openListingOverlay };

function bedsBathsText(l: Listing): string {
  const parts: string[] = [];
  if (l.beds != null) parts.push(`${l.beds} bd`);
  if (l.baths != null) parts.push(`${l.baths} ba`);
  return parts.length ? parts.join(' · ') : 'Beds/baths not listed';
}
function Card({ l, onReact }: { l: Listing; onReact?: () => void }) {
  const [msg, setMsg] = useState('');
  const [reacted, setReacted] = useState<Record<string, boolean>>(() => { const k = cachedReactionKind(l.key); return k ? { [k]: true } : {}; });
  const react = async (kind: string) => {
    try {
      const next = await reactListing(l.key, kind, l);
      setReacted(next ? { [next]: true } : {});
      setMsg(next === null ? 'Removed.' : kind === 'fav' ? 'Saved to favorites.' : kind === 'hide' ? 'Hidden.' : 'Noted.');
      onReact?.();
    } catch { setMsg('That could not be saved right now — please try again.'); }
  };
  // Dead-click fix, Oct 28, 2026 (same as App ListingCard): photo,
  // price and address all link to #/listing/<key>; the existing
  // "View details" link below is kept. Reaction buttons stay outside
  // any link, as before.
  const detail = `/listing/${encodeURIComponent(l.key)}`;
  const office = (l as Listing & { office?: string }).office || '';
  return (
    <article className="card">
      <a href={detail} aria-label={`View ${displayAddress(l)}`} onClick={(e) => openListingOverlay(e, l.key)}>{l.photo ? <img src={l.photo} alt={displayAddress(l)} loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : <div className="cardNoPhoto">No photo</div>}</a>
      <div className="cbody">
        <strong className="cardPrice"><a className="cardLink" href={detail} onClick={(e) => openListingOverlay(e, l.key)}>{money(l.price)}</a></strong>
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
          {msg && <p className="meta" role="status">{msg}</p>}
          <a className="viewBtn" href={`/listing/${encodeURIComponent(l.key)}`} onClick={(e) => openListingOverlay(e, l.key)}>View details →</a>
        </div>
      </div>
    </article>
  );
}


// openListingOverlay now lives in listingOverlay.ts (performance round 2)
// and is re-exported above; behavior is unchanged.


// Focus trap for aria-modal dialogs: Tab cycles inside the dialog.
export function trapTab(e: React.KeyboardEvent) {
  if (e.key !== 'Tab') return;
  const root = e.currentTarget as HTMLElement;
  const els = Array.from(root.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])')).filter((el) => el.offsetParent !== null);
  if (!els.length) return;
  const first = els[0], last = els[els.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

function RegistrationModal(props: {
  name: string; setName: (v: string) => void; email: string; setEmail: (v: string) => void;
  phone: string; setPhone: (v: string) => void; ownHome: string; setOwnHome: (v: string) => void; consent: boolean; setConsent: (v: boolean) => void;
  busy: boolean; err: string; onSubmit: (e: React.FormEvent) => void; onClose: () => void;
}) {
  const p = props;
  return (
    <div className="regModalOverlay" role="presentation">
      <div className="regModal" role="dialog" aria-modal="true" aria-label="Register to view this home" onKeyDown={trapTab}>
        <button type="button" className="regModalClose" aria-label="Close registration" onClick={p.onClose}>×</button>
        <h2>Registration required</h2>
        <p>{t('gateBody')}</p>
        <form className="contactForm" onSubmit={p.onSubmit}>
          <label>Name * <input required value={p.name} onChange={(e) => p.setName(e.target.value)} autoComplete="name" aria-describedby={p.err ? 'registrationError' : undefined} aria-invalid={p.err ? true : undefined} /></label>
          <label>Email * <input required type="email" value={p.email} onChange={(e) => p.setEmail(e.target.value)} autoComplete="email" inputMode="email" aria-describedby={p.err ? 'registrationError' : undefined} aria-invalid={p.err ? true : undefined} /></label>
          <label>Phone (optional) <input value={p.phone} onChange={(e) => p.setPhone(e.target.value)} autoComplete="tel" inputMode="tel" /></label>
          <label>Do you own a home? Address (optional) <input value={p.ownHome} onChange={(e) => p.setOwnHome(e.target.value)} autoComplete="street-address" placeholder="Your home address — for value updates" /></label>
          <label className="consentField"><input type="checkbox" required checked={p.consent} onChange={(e) => p.setConsent(e.target.checked)} aria-describedby={p.err ? 'registrationError' : undefined} /> I agree an agent may contact me about homes. *</label>
          <div className="fullField"><button className="btn" type="submit" disabled={p.busy}>{p.busy ? 'Registering…' : 'Register & view this home'}</button></div>
          {p.err && <p id="registrationError" className="fullField formError" role="alert">{p.err}</p>}
        </form>
        <p>Prefer not to register online? Call or text <a href={BRAND.tel}>{BRAND.phone}</a> and an agent can register you. Or <a href="/search">back to search</a>.</p>
        <p>Already have an account? <a href="/portal">Sign in</a>.</p>
      </div>
    </div>
  );
}

export function SaveSearchButton({ params, portalEnabled = true, alertsEnabled = false }: { params: SearchParams; portalEnabled?: boolean; alertsEnabled?: boolean }) {
  const [msg, setMsg] = useState('');
  const [freq, setFreq] = useState('Daily');
  const [busy, setBusy] = useState(false);
  const suggested = suggestedSearchName(params as unknown as Record<string, unknown>);
  const [name, setName] = useState(suggested);
  const [nameEdited, setNameEdited] = useState(false);
  // Auto-suggested name follows the criteria until the visitor edits it.
  useEffect(() => { if (!nameEdited) setName(suggested); }, [suggested, nameEdited]);
  if (!portalEnabled) return null;
  const chips = criteriaChips(params as unknown as Record<string, unknown>);
  const save = async () => {
    setBusy(true); setMsg('');
    try {
      const d = await saveSearch(params, freq, name.trim() || suggested);
      setMsg(d.duplicate
        ? 'Already saved — updated in My Portal.'
        : alertsEnabled && freq !== 'Off'
          ? 'Saved — alerts will follow this search. Find it in My Portal.'
          : 'Saved — find it in My Portal.');
    } catch { setMsg('Could not save this search right now — please try again.'); }
    setBusy(false);
  };
  return (
    <div className="saveSearchBar" role="region" aria-label="Save this search">
      <span className="alertsLabel">🔔 Save This Search</span>
      <span className="criteriaChips">{chips.map((c) => <span key={c} className="criteriaChip">{c}</span>)}</span>
      <label className="saveSearchNameLabel">Name
        <input className="saveSearchName" value={name} maxLength={80} onChange={(e) => { setName(e.target.value); setNameEdited(true); }} aria-label="Saved search name" />
      </label>
      <label className="saveSearchFreqLabel">Alerts
        <select className="alertFreqSelect" value={freq} onChange={(e) => setFreq(e.target.value)} aria-label="Alert frequency">
          {ALERT_FREQUENCIES.map((f) => <option key={f} value={f}>{f === 'Off' ? 'Off' : `${f} alerts`}</option>)}
        </select>
      </label>
      <button className="btn saveSearchBtn" type="button" disabled={busy} aria-describedby={msg ? 'saveSearchMsg' : undefined} onClick={save}>{busy ? 'Saving…' : 'Save This Search'}</button>
      {!alertsEnabled && <span className="meta saveSearchNote">Email alerts are off until email setup is complete — your frequency choice is saved, and nothing will send until alerts are turned on and you confirm in My Portal.</span>}
      {msg && <p id="saveSearchMsg" className="meta" role="status">{msg} <a href="/portal">Open My Portal</a></p>}
    </div>
  );
}

export function PortalPage({ alertsEnabled = false }: { alertsEnabled?: boolean }) {
  const [data, setData] = useState<PortalData | null>(null);
  const [err, setErr] = useState('');
  const [compare, setCompare] = useState<string[]>([]);
  const [shareUrl, setShareUrl] = useState('');
  const [msg, setMsg] = useState('');
  const [copyMsg, setCopyMsg] = useState('');
  const [renameId, setRenameId] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [renameMsg, setRenameMsg] = useState('');
  const load = () => getPortal().then((d) => { seedReactionCache(d.reactions as never); setData(d); }).catch(() => setErr('Portal data unavailable.'));
  useEffect(() => { load(); }, []);
  // Live counts per saved search (BoomTown pattern): ONE page-sized
  // /api/search query per saved search, run sequentially, cached in
  // sessionStorage for 10 minutes. Fresh totals are recorded server-side
  // (lastCount/lastCheckedAt) so "+N since last check" is honest.
  const [counts, setCounts] = useState<Record<string, { total: number; at: string; diff: number | null }>>({});
  const [countsBusy, setCountsBusy] = useState(false);
  useEffect(() => {
    if (!data || !data.savedSearches.length) return;
    let cancelled = false;
    (async () => {
      setCountsBusy(true);
      const CACHE_KEY = 'idx.savedSearchCounts.v1';
      let cache: Record<string, { total: number; at: number }> = {};
      try { cache = JSON.parse(sessionStorage.getItem(CACHE_KEY) || '{}') as typeof cache; } catch { cache = {}; }
      for (const sv of data.savedSearches) {
        if (cancelled) return;
        const params = criteriaToParams(sv.criteria);
        const q = searchToQuery(params);
        const hit = cache[q];
        if (hit && Date.now() - hit.at < 10 * 60 * 1000) {
          setCounts((c) => ({ ...c, [sv.id]: { total: hit.total, at: new Date(hit.at).toISOString(), diff: typeof sv.lastCount === 'number' && sv.lastCheckedAt && Date.now() - new Date(sv.lastCheckedAt).getTime() > 10 * 60 * 1000 ? hit.total - sv.lastCount : null } }));
          continue;
        }
        try {
          const d = await searchListings(params, 1);
          if (cancelled) return;
          cache[q] = { total: d.total, at: Date.now() };
          try { sessionStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch { /* ignore */ }
          setCounts((c) => ({ ...c, [sv.id]: { total: d.total, at: new Date().toISOString(), diff: typeof sv.lastCount === 'number' ? d.total - sv.lastCount : null } }));
          recordSavedSearchRun(sv.id, d.total).catch(() => {});
        } catch { /* count unavailable — list still works */ }
      }
      if (!cancelled) setCountsBusy(false);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.savedSearches.map((x) => x.id).join(',')]);
  if (err) return <section className="pageBody"><h1>My Portal</h1><p className="subNote" role="alert">{err}</p><button type="button" className="btn ghost" onClick={() => { setErr(''); load(); }}>Try again</button></section>;
  if (!data) return <section className="pageBody"><h1>My Portal</h1><p>Loading your portal…</p></section>;
  const entries = Object.entries(data.reactions);
  const favs = entries.filter(([, r]) => r.fav);
  const liked = entries.filter(([, r]) => r.like);
  const disliked = entries.filter(([, r]) => r.dislike);
  const hidden = entries.filter(([, r]) => r.hidden);
  const favListings = favs.map(([, r]) => r.listing).filter((l): l is Listing => !!l);
  const compared = favListings.filter((l) => compare.includes(l.key));
  const toggleCompare = (key: string) => setCompare((c) => c.includes(key) ? c.filter((k) => k !== key) : c.length >= 4 ? c : [...c, key]);
  return (
    <section className="pageBody"><h1>My Portal</h1>
      <PortalAccount onIdentityChange={load} />
      <p className="subNote">Favorites, likes, saved searches, and recently viewed homes, from your own activity on this site.</p>
      <h2>Favorites ({favs.length})</h2>
      {favs.length === 0 ? <p className="subNote">No favorites yet — tap ♡ Favorite on any listing.</p> : (
        <div className="grid">{favs.map(([key, r]) => r.listing ? <Card key={key} l={r.listing} onReact={load} /> : <article key={key} className="card"><div className="cbody"><strong>Listing {key}</strong><p className="meta">Saved by key — details load from the live feed when opened.</p></div></article>)}</div>
      )}
      {favListings.length > 0 && (
        <section><h3>Compare up to 4 favorites</h3>
          <p className="subNote">Select 2 to 4 favorites to compare side by side.{compare.length > 0 && <> {' '}<button type="button" className="btn ghost" onClick={() => setCompare([])}>Clear comparison</button></>}</p>
          {favListings.map((l) => <label key={l.key} style={{ display: 'block' }}><input type="checkbox" checked={compare.includes(l.key)} disabled={!compare.includes(l.key) && compare.length >= 4} onChange={() => toggleCompare(l.key)} /> {l.address} — {money(l.price)}</label>)}
          {compared.length > 1 && <div style={{ overflowX: 'auto' }}><table><thead><tr><th>Home</th><th>Price</th><th>Beds</th><th>Baths</th><th>Sq ft</th><th>$/sq ft</th><th>City</th></tr></thead><tbody>{compared.map((l) => <tr key={l.key}><td>{l.address}</td><td>{money(l.price)}</td><td>{l.beds ?? 'Not listed'}</td><td>{l.baths ?? 'Not listed'}</td><td>{l.sqft ?? 'Not listed'}</td><td>{l.price && l.sqft ? money(Math.round(l.price / l.sqft)) : 'Not listed'}</td><td>{l.city}</td></tr>)}</tbody></table></div>}
          <button type="button" className="btn ghost" onClick={async () => { try { const d = await shareListings(favListings); setShareUrl(d.url ? new URL(d.url, window.location.origin).href : ''); setCopyMsg(''); } catch { setShareUrl(''); setMsg('Share link could not be created right now — please try again.'); } }}>Share favorites link</button>
          {shareUrl && (<p role="status">Share link: <a href={shareUrl}>{shareUrl}</a>{' '}
            <button type="button" className="btn ghost" onClick={async () => {
              try {
                if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
                await navigator.clipboard.writeText(shareUrl);
                setCopyMsg('Copied to clipboard.');
              } catch { setCopyMsg('Copy failed — select the link text below and copy it manually.'); }
            }}>Copy link</button>{' '}
            <label className="srOnly" htmlFor="favShareUrlText">Favorites share link text</label>
            <input id="favShareUrlText" readOnly value={shareUrl} onFocus={(e) => e.currentTarget.select()} size={Math.min(60, shareUrl.length)} />
            {copyMsg && <span role="status"> {copyMsg}</span>}
          </p>)}
          {msg && <p role="status">{msg}</p>}
        </section>
      )}
      <div className="portalSections">
      <section className="portalSection"><h2>Liked ({liked.length})</h2>{liked.length === 0 ? <p className="subNote">None yet.</p> : liked.map(([k, r]) => <p key={k} className="meta"><a href={`/listing/${encodeURIComponent(k)}`}>{r.listing?.address || 'View listing'}</a></p>)}
      </section>
      <section className="portalSection"><h2>Not for me ({disliked.length})</h2>{disliked.length === 0 ? <p className="subNote">None yet.</p> : disliked.map(([k, r]) => <p key={k} className="meta"><a href={`/listing/${encodeURIComponent(k)}`}>{r.listing?.address || 'View listing'}</a></p>)}
      </section>
      <section className="portalSection"><h2>Hidden ({hidden.length})</h2>
      {hidden.length === 0 ? <p className="subNote">None yet.</p> : hidden.map(([key, r]) => <p key={key} className="meta">{r.listing?.address || `Listing ${key}`} <button type="button" className="reactBtn" onClick={async () => { await reactListing(key, 'unhide'); load(); }}>Unhide</button></p>)}
      </section>
      <section className="portalSection"><h2>Recently viewed ({data.viewed.length}){data.viewed.length > 0 && <> {' '}<button type="button" className="btn ghost" onClick={async () => { try { await clearRecentlyViewed(); load(); } catch { setMsg('Recently viewed could not be cleared right now.'); } }}>Clear recently viewed</button></>}</h2>
      {data.viewed.length === 0 ? <p className="subNote">None yet.</p> : data.viewed.map((v, i) => {
        const key = String(v.key || '');
        const label = `${String(v.address || key)} — ${money(Number(v.price) || undefined)}`;
        return key ? <p key={i} className="meta"><a href={`/listing/${encodeURIComponent(key)}`}>{label}</a></p> : <p key={i} className="meta">{label}</p>;
      })}
      </section>
      <section className="portalSection portalSectionWide"><h2>Saved searches ({data.savedSearches.length})</h2>
      {!alertsEnabled && <p className="subNote">Email alerts are off until email setup is complete — saved searches and live counts work here, your frequency choice is remembered, and nothing sends until alerts are turned on and you confirm each search.</p>}
      {data.savedSearches.length === 0 && <p className="subNote">No saved searches yet — use “Save This Search” on Precision Search and it will appear here.</p>}
      {countsBusy && data.savedSearches.length > 0 && <p className="meta" role="status">Checking live counts…</p>}
      {renameMsg && <p role="status">{renameMsg}</p>}
      {data.savedSearches.map((sv) => {
        const chips = criteriaChips(sv.criteria);
        const pref = sv.preferredFrequency || sv.frequency;
        const cnt = counts[sv.id];
        return (
        <div key={sv.id} className="savedSearchCard">
          <div className="savedSearchHead">
            <strong>{sv.name || suggestedSearchName(sv.criteria)}</strong>
            {cnt
              ? <span className="savedSearchCount">{cnt.total.toLocaleString()} homes now{cnt.diff !== null && cnt.diff > 0 ? ` · +${cnt.diff} since last check` : ''}</span>
              : typeof sv.lastCount === 'number' ? <span className="savedSearchCount">{sv.lastCount.toLocaleString()} homes at last check</span> : null}
          </div>
          <span className="criteriaChips">{chips.map((c) => <span key={c} className="criteriaChip">{c}</span>)}</span>
          <div className="savedSearchActions">
            <a className="btn" href={`/search?${searchToQuery(criteriaToParams(sv.criteria))}`}>Run search</a>
            {renameId === sv.id ? (<>
              <label className="srOnly" htmlFor={`rename-${sv.id}`}>Saved search name</label>
              <input id={`rename-${sv.id}`} value={renameDraft} maxLength={80} placeholder="Name (blank clears)" onChange={(e) => setRenameDraft(e.target.value)} />
              <button type="button" className="btn ghost" onClick={async () => { try { await renameSavedSearch(sv.id, renameDraft.trim()); setRenameId(''); setRenameMsg(renameDraft.trim() ? 'Saved search renamed.' : 'Saved search name cleared.'); load(); } catch { setRenameMsg('Rename could not be saved right now — please try again.'); } }}>Save name</button>
              <button type="button" className="btn ghost" onClick={() => setRenameId('')}>Cancel</button>
            </>) : (
              <button type="button" className="btn ghost" onClick={() => { setRenameId(sv.id); setRenameDraft(sv.name || suggestedSearchName(sv.criteria)); setRenameMsg(''); }}>{sv.name ? 'Rename' : 'Add name'}</button>
            )}
            <label>Alerts{' '}
              <select id={`freq-${sv.id}`} className="portalSelect" value={pref} aria-label={`Alert frequency for ${sv.name || 'saved search'}`} onChange={async (e) => { try { await patchSavedSearch(sv.id, e.target.value); setRenameMsg(alertsEnabled ? 'Alert frequency saved.' : 'Frequency preference saved — alerts stay off until email setup is complete.'); load(); } catch { setRenameMsg('Alert frequency could not be saved right now — please try again.'); } }}>
                {ALERT_FREQUENCIES.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </label>
            {alertsEnabled && sv.frequency === 'Off' && pref !== 'Off' && (
              <button type="button" className="btn ghost" onClick={async () => { try { await patchSavedSearch(sv.id, pref); setRenameMsg('Alerts turned on for this search.'); load(); } catch { setRenameMsg('Alerts could not be turned on right now — please try again.'); } }}>Turn alerts on</button>
            )}
            <button type="button" className="btn ghost" onClick={async () => { if (!window.confirm(`Delete saved search “${sv.name || suggestedSearchName(sv.criteria)}”?`)) return; try { await deleteSavedSearch(sv.id); load(); } catch { setRenameMsg('Delete could not be completed right now — please try again.'); } }}>Delete</button>
          </div>
          <p className="meta">
            {alertsEnabled
              ? (sv.frequency === 'Off' ? 'Alerts off for this search.' : `${sv.frequency} alerts on.`)
              : `Preference: ${pref} (alerts off site-wide).`}
            {cnt ? ` Last checked ${cnt.at.slice(0, 10)}.` : sv.lastCheckedAt ? ` Last checked ${sv.lastCheckedAt.slice(0, 10)}.` : ' Not checked yet.'}
            {sv.lastSentAt ? ` Last alert sent ${sv.lastSentAt.slice(0, 10)}.` : ' No alert sent yet.'}
          </p>
          <details><summary>Preview alert email</summary><p className="meta">Subject: New homes matching your search</p><p className="meta">Body would list new homes, price changes, and status changes for: {chips.join(' · ')} · Frequency: {pref} · Homes in last alert snapshot: {sv.snapshotCount ?? 0}. Preview only — nothing is sent{alertsEnabled ? '' : ' while alerts are off'}.</p></details>
        </div>
        );
      })}
      </section>
      </div>
    </section>
  );
}

// The contact form is code; the words around it are the store's. The old
// card promised "your info is never shared" while the site was creating
// lead records, assigning agents, and exporting to a CRM, so the card now
// says what happens and links the policy that explains it.
function ContactFormWidget() {
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [message, setMessage] = useState('');
  const [consent, setConsent] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(''); setMsg('');
    if (!firstName.trim() || !email.trim() || !message.trim()) { setErr('First name, email, and message are required.'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setErr('Please enter a valid email address.'); return; }
    if (!consent) { setErr('Please check the consent box so an agent may contact you about this inquiry.'); return; }
    setBusy(true);
    try {
      await sendContact({ firstName, lastName, email, phone, message, consent: true });
      setMsg('Thank you — your message was received. An agent will follow up.');
      setFirstName(''); setLastName(''); setEmail(''); setPhone(''); setMessage(''); setConsent(false);
    } catch { setErr('Your message could not be sent right now — please call or text ' + BRAND.phone + '.'); }
    setBusy(false);
  };
  const reset = () => { setFirstName(''); setLastName(''); setEmail(''); setPhone(''); setMessage(''); setConsent(false); setErr(''); setMsg(''); };
  return (
      <div className="contactPageGrid">
        <div className="contactPageSide">
          <div className="contactPageCard">
            <h2>Call or text</h2>
            <a href={BRAND.tel} className="contactPagePhone">{BRAND.phone}</a>
            <p>{BRAND.brokerName ? <>{BRAND.brokerName}, Broker<br /></> : null}{BRAND.brokerageName}<br />{areaName()}, Florida</p>
          </div>
          <div className="contactPageCard">
            <h2>{t('contactPrivacyTitle')}</h2>
            <p dangerouslySetInnerHTML={{ __html: t('contactPrivacy') }} />
            <a href="/page/ourCompany" className="contactPageOutlineBtn">About the firm</a>
          </div>
        </div>
        <div className="contactPageMain">
          <div className="contactPageCard" id="contactPageFormTop">
            <h2>Send a Message</h2>
            <form className="contactPageForm" onSubmit={submit}>
              <div className="contactPageFormRow">
                <label>First name * <input required value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="First name" autoComplete="given-name" aria-describedby={err ? 'contactFormError' : undefined} aria-invalid={err ? true : undefined} /></label>
                <label>Last name <input value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Last name" autoComplete="family-name" /></label>
                <label>Email * <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" aria-describedby={err ? 'contactFormError' : undefined} aria-invalid={err ? true : undefined} /></label>
                <label>Phone <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(561) 555-0123" autoComplete="tel" /></label>
              </div>
              <label className="contactPageMsgLabel">Message * <textarea required rows={5} value={message} onChange={(e) => setMessage(e.target.value)} placeholder={t('contactPlaceholder')} aria-describedby={err ? 'contactFormError' : undefined} aria-invalid={err ? true : undefined} /></label>
              <label className="consentField"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} aria-describedby={err ? 'contactFormError' : undefined} /><span>By submitting, you agree to be contacted about this inquiry by call, text, or email. Message and data rates may apply to texts; reply STOP to end them. See our <a href="/page/privacy">privacy policy</a> and <a href="/page/terms">terms of use</a>.</span></label>
              <div className="contactPageBtnRow">
                <button type="submit" className="contactPageSendBtn" disabled={busy}>{busy ? 'Sending…' : 'Send Message'}</button>
                <button type="button" className="contactPageResetBtn" onClick={reset}>Reset</button>
              </div>
              {err && <p id="contactFormError" className="formError" role="alert">{err}</p>}
              {msg && <p role="status">{msg}</p>}
            </form>
          </div>
        </div>
      </div>
  );
}

export function ContactPage({ page }: { page?: CmsPageData }) {
  if (!page?.bodyHtml) return <MissingCmsPage title="Contact Us" />;
  return (
    <section className="contactPage" aria-label={page.title || 'Contact Us'}>
      <h1 className="contactH2">{page.title || 'Contact Us'}</h1>
      <CmsBody html={page.bodyHtml} slots={{ 'contact-form': <ContactFormWidget /> }} required={['contact-form']} />
      <CtaBand />
    </section>
  );
}

export function SellerPage() {
  const [city, setCity] = useState(''); const [zip, setZip] = useState(''); const [beds, setBeds] = useState(''); const [sqft, setSqft] = useState('');
  const [est, setEst] = useState<Record<string, unknown> | null>(null);
  const [address, setAddress] = useState(''); const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [phone, setPhone] = useState('');
  const [msg, setMsg] = useState('');
  return (
    <section className="pageBody"><h1>What is my home worth?</h1>
      <p className="subNote">Rough estimate from current for-sale listings — not an appraisal.</p>
      <form className="inquiryForm" onSubmit={async (e) => { e.preventDefault(); setEst(await sellerEstimate({ city, zip, beds, sqft })); }}>
        <label>City <input value={city} onChange={(e) => setCity(e.target.value)} placeholder="Delray Beach" /></label>{' '}
        <label>ZIP <input value={zip} onChange={(e) => setZip(e.target.value)} placeholder="33446" /></label>{' '}
        <label>Beds <input value={beds} onChange={(e) => setBeds(e.target.value)} /></label>{' '}
        <label>Sq ft <input value={sqft} onChange={(e) => setSqft(e.target.value)} /></label>{' '}
        <button type="submit">Get estimate</button>
      </form>
      {est && (est.ok ? <p><strong>{money(Number(est.low))} – {money(Number(est.high))}</strong> · {String(est.compCount)} homes currently for sale · {est.basis === 'per-sqft' ? 'middle asking price per square foot' : 'middle asking price'}, shown as a range around it · {String(est.label || '')}</p> : <p className="subNote">{t('sellTooFew')}</p>)}
      <h2>Ask for a full seller review</h2>
      <form className="inquiryForm" onSubmit={async (e) => { e.preventDefault(); await sellerSubmit({ address, city, zip, beds, sqft, estimate: est || {}, capture: { name, email, phone } }); setMsg('Thank you — your request was sent to ' + BRAND.shortName + '.'); }}>
        <label>Address <input value={address} onChange={(e) => setAddress(e.target.value)} /></label>{' '}
        <label>Name <input value={name} onChange={(e) => setName(e.target.value)} /></label>{' '}
        <label>Email <input value={email} onChange={(e) => setEmail(e.target.value)} /></label>{' '}
        <label>Phone <input value={phone} onChange={(e) => setPhone(e.target.value)} /></label>{' '}
        <button type="submit">Send</button>
      </form>
      {msg && <p>{msg}</p>}
    </section>
  );
}

export function BuyingPage({ page }: { page?: CmsPageData }) {
  if (!page?.bodyHtml) return <MissingCmsPage title="Buying in a 55+ Community" />;
  return (
    <section className="buyingPage" aria-label={page.title || 'Buying a Home'}>
      <h1 className="buyingH2">{page.title || 'Buying a Home'}</h1>
      <CmsBody html={page.bodyHtml} />
      <CtaBand />
    </section>
  );
}

// The valuation tool is code; the page around it, including what the
// ballpark is and isn't, is the store's copy. The static file explains
// the same two steps and posts step 2 without JavaScript, because the
// instant range needs the live feed and a crawler shouldn't be shown a
// number nobody calculated for it.
function SellerValuationWidget({ estimateEnabled = true }: { estimateEnabled?: boolean }) {
  const [address, setAddress] = useState(''); const [city, setCity] = useState(''); const [zip, setZip] = useState('');
  const [beds, setBeds] = useState(''); const [baths, setBaths] = useState(''); const [sqft, setSqft] = useState(''); const [condition, setCondition] = useState('Good');
  const [est, setEst] = useState<Record<string, unknown> | null>(null);
  const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [phone, setPhone] = useState(''); const [msg, setMsg] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  return (<>
            {estimateEnabled
          ? <><p dangerouslySetInnerHTML={{ __html: t('sellIntroOn') }} /><p className="subNote">{t('sellFine')}</p></>
      : <p>{t('sellIntroOff')}</p>}
      {estimateEnabled && <form className="sellingForm" aria-label="Home details for instant ballpark estimate" onSubmit={async (e) => { e.preventDefault(); setErr(''); if (!city.trim() && !zip.trim()) { setErr('Enter a city or ZIP so we can find comparable listings.'); return; } setBusy(true); try { setEst(await sellerEstimate({ city, zip, beds, sqft, address, baths, condition })); } catch { setErr('The estimate could not be loaded right now — please try again, or call or text ' + BRAND.phone + '.'); } setBusy(false); }}>
              <label>Property address you are selling <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street address" autoComplete="street-address" /></label>
              <div className="sellingFormRow">
                <label>City <input value={city} onChange={(e) => setCity(e.target.value)} placeholder="e.g. Delray Beach" aria-describedby={err ? 'sellingFormError' : undefined} /></label>
                <label>ZIP <input value={zip} onChange={(e) => setZip(e.target.value)} placeholder="33446" inputMode="numeric" aria-describedby={err ? 'sellingFormError' : undefined} /></label>
                <label>Bedrooms <input value={beds} onChange={(e) => setBeds(e.target.value)} placeholder="3" type="number" min="0" max="12" /></label>
                <label>Bathrooms <input value={baths} onChange={(e) => setBaths(e.target.value)} placeholder="2" type="number" min="0" max="12" /></label>
                <label>Living area (sqft) <input value={sqft} onChange={(e) => setSqft(e.target.value)} placeholder="1,800" type="number" min="0" /></label>
                <label>Condition <select value={condition} onChange={(e) => setCondition(e.target.value)}><option>Excellent</option><option>Good</option><option>Fair</option><option>Needs work</option></select></label>
              </div>
              <button type="submit" className="sellingGoldBtn" disabled={busy}>{busy ? 'Working…' : '💲 See my instant ballpark'}</button>
            </form>}
            {estimateEnabled && est && (est.ok ? <p><strong>{money(Number(est.low))} – {money(Number(est.high))}</strong> · {String(est.compCount)} homes currently for sale · {est.basis === 'per-sqft' ? 'middle asking price per square foot' : 'middle asking price'}, shown as a range around it · {String(est.label || '')}</p> : <p className="subNote">{t('sellTooFew')}</p>)}
            {estimateEnabled && <p className="subNote">Rough estimate from current for-sale listings — not an appraisal.</p>}
            <form className="sellingForm" aria-label={t('sellStep2')} onSubmit={async (e) => { e.preventDefault(); setErr(''); setMsg(''); if (!name.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setErr('Please enter your name and a valid email so an agent can reply.'); return; } setBusy(true); try { await sellerSubmit({ address, city, zip, beds, baths, sqft, condition, estimate: est || {}, capture: { name, email, phone } }); setMsg('Thank you — your request was sent to ' + BRAND.shortName + '.'); } catch { setErr('Your request could not be sent right now — please call or text ' + BRAND.phone + '.'); } setBusy(false); }}>
              <div className="sellingStep2">{t('sellStep2')}</div>
              <label>Your name * <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Your full name" autoComplete="name" aria-describedby={err ? 'sellingFormError' : undefined} aria-invalid={err ? true : undefined} /></label>
              <label>Email address * <input required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" type="email" aria-describedby={err ? 'sellingFormError' : undefined} aria-invalid={err ? true : undefined} /></label>
              <label>Phone number <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(561) 555-0123" autoComplete="tel" type="tel" /></label>
              <button type="submit" className="sellingNavyBtn" disabled={busy}>{t('sellButton')}</button>
              <p className="sellingFine">If you prefer, you can always call or text <a href={BRAND.tel}>{BRAND.phone}</a> for assistance. Sending this creates a record in our customer system — see our <a href="/page/privacy">privacy policy</a>.</p>
            </form>
            {err && <p id="sellingFormError" className="formError" role="alert">{err}</p>}
            {msg && <p role="status">{msg}</p>}
  </>);
}

export function SellingPage({ estimateEnabled = true, page }: { estimateEnabled?: boolean; page?: CmsPageData }) {
  if (!page?.bodyHtml) return <MissingCmsPage title="Selling in a 55+ Community" />;
  return (
    <section className="sellingPage" aria-label={page.title || 'Selling Your Home'}>
      <h1 className="sellingH2">{page.title || 'Selling Your Home'}</h1>
      <CmsBody html={page.bodyHtml} slots={{ 'seller-valuation': <SellerValuationWidget estimateEnabled={estimateEnabled} /> }} required={['seller-valuation']} />
      <CtaBand />
    </section>
  );
}

export function OpenHousesPage() {
  const [key, setKey] = useState(''); const [address, setAddress] = useState(''); const [date, setDate] = useState(''); const [name, setName] = useState(''); const [phone, setPhone] = useState(''); const [email, setEmail] = useState(''); const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  return (
    <section className="dsPage"><h1>Open Houses</h1>
      <p className="dsIntro">{t('openHousesIntro')}</p>
      <div className="buyingCard"><h3>RSVP for an open house</h3>
      <form className="inquiryForm" onSubmit={async (e) => { e.preventDefault(); setErr(''); setMsg(''); if (!name.trim() || (!phone.trim() && !email.trim())) { setErr('Please enter your name and a phone number or email so we can reach you.'); return; } if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setErr('Please enter a valid email address.'); return; } try { await rsvpOpenHouse({ key, address, date, name, phone, email }); setMsg('RSVP recorded — thank you.'); } catch { setErr('Your RSVP could not be recorded right now — please call or text ' + BRAND.phone + '.'); } }}>
        <label>Listing key / MLS# <input value={key} onChange={(e) => setKey(e.target.value)} /></label>{' '}
        <label>Address <input value={address} onChange={(e) => setAddress(e.target.value)} /></label>{' '}
        <label>Date <input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>{' '}
        <label>Name * <input required value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" aria-describedby={err ? 'openHouseFormError' : undefined} aria-invalid={err ? true : undefined} /></label>{' '}
        <label>Phone <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" aria-describedby={err ? 'openHouseFormError' : undefined} /></label>{' '}
        <label>Email <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" aria-describedby={err ? 'openHouseFormError' : undefined} /></label>{' '}
        <button type="submit">RSVP</button>
      </form>
      {err && <p id="openHouseFormError" className="formError" role="alert">{err}</p>}
      {msg && <p role="status">{msg}</p>}
      </div>
      <CtaBand />
    </section>
  );
}

// Market report. Labels and methodology come from
// the server's one copy, the days-on-market card names its own basis when
// the feed forces a sample, and a number the feed couldn't support stays
// a dash with the reason underneath rather than becoming an estimate.
export function MarketDetailPage({ slug, soldEnabled = false }: { slug: string; soldEnabled?: boolean }) {
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [err, setErr] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => { let cancelled = false; setData(null); setErr(''); getMarket(slug).then((d) => { if (!cancelled) setData(d); }).catch(() => { if (!cancelled) setErr('Market data could not be loaded right now. Please try again in a moment.'); }); return () => { cancelled = true; }; }, [slug, reloadKey]);
  // The page keeps its city and its links while the feed is slow or down.
  const place = slug.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  if (err) return <section className="dsPage"><h1>{`${place} 55+ Market Report`}</h1><p className="dsNote" role="alert">{err}</p><button type="button" className="btn ghost" onClick={() => setReloadKey((k) => k + 1)}>Try again</button><p><a href={`/community/${slug}`}>{`${place} community guide`}</a> · <a href="/markets">All market reports</a></p></section>;
  if (!data) return (<section className="dsPage"><h1>{`${place} 55+ Market Report`}</h1><p className="dsNote">{t('marketLoading')}</p><div className="marketStats" aria-hidden="true">{['Active 55+ listings', 'Middle asking price', 'Listed in the past 7 days', 'Middle days on market'].map((label) => (<div key={label} className="card marketStatCard"><div className="cbody"><span className="marketStatValue">Live</span><strong>{label}</strong><p>Loading…</p></div></div>))}</div></section>);
  const methodology = (data.methodology || null) as MarketMethodology | null;
  const derivatives = data.derivatives !== false;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString() : '—');
  const noteFor = (key: string) => methodology?.stats.find((x) => x.key === key)?.note || '';
  const stats: Array<{ key: string; label: string; value: string; note: string }> = [
    { key: 'activeCount', label: 'Active 55+ listings', value: num(data.activeCount), note: noteFor('activeCount') },
    ...(derivatives ? [{ key: 'medianPrice', label: 'Middle asking price', value: typeof data.medianPrice === 'number' ? `$${Number(data.medianPrice).toLocaleString()}` : '—', note: typeof data.medianPrice === 'number' ? noteFor('medianPrice') : 'The feed did not return a middle price.' }] : []),
    { key: 'newLast7Days', label: 'Listed in the past 7 days', value: num(data.newLast7Days), note: noteFor('newLast7Days') },
    ...(derivatives ? [{ key: 'daysOnMarket', label: daysOnMarketLabel(data.daysOnMarketBasis, data.daysOnMarketSample), value: typeof data.medianDaysOnMarket === 'number' ? `${Number(data.medianDaysOnMarket).toLocaleString()} days` : '—', note: data.daysOnMarketBasis === 'recent50' ? 'The feed won’t sort by days on market, so this is a sample and it tends to run low.' : noteFor('daysOnMarket') }] : []),
  ];
  const asOf = typeof data.asOfAt === 'string'
    ? new Date(data.asOfAt).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET'
    : String(data.asOf || '');
  return (
    <section className="dsPage"><h1>{String(data.city || slug)} 55+ Market Report</h1><p className="dsIntro">{t('marketIntro', { city: String(data.city || slug) })} As of {asOf}, cached for up to {String(data.cacheHours || 4)} hours.</p>
      <div className="marketStats">{stats.map((x) => (
        <div key={x.key} className="card marketStatCard"><div className="cbody"><span className="marketStatValue">{x.value}</span><strong>{x.label}</strong>{x.note && <p>{x.note}</p>}</div></div>
      ))}</div>
      <p className="dsNote">{t('marketNote')}</p>
      <p style={{ marginTop: 20 }}><a className="btn" href={`/search?city=${encodeURIComponent(String(data.city || ''))}`}>Search homes in {String(data.city || '')}</a>{soldEnabled && <>{' '}<a className="btn ghost" href={`/sold?city=${encodeURIComponent(String(data.city || ''))}`}>Recently sold in {String(data.city || '')}</a></>}</p>
      <MarketMethodologySection methodology={methodology} derivatives={derivatives} />
      <p><a href="/markets">All market reports and the method behind them →</a></p>
      <CtaBand />
    </section>
  );
}

// Print flyer (queue round 5): browser print (Save as PDF) of the listing
// detail already on screen — existing listing data only, no new fetch.
// Print CSS isolates .printTarget and hides nav/Joy/modal chrome; the
// facts <details> is opened for the printout and restored after.
function printListingFlyer(e: React.MouseEvent<HTMLButtonElement>) {
  const host = e.currentTarget.closest('.listingModal, .pageBody');
  const el = host?.querySelector<HTMLElement>('.listingPrintTarget') || (host as HTMLElement | null);
  if (!el) return;
  const closed = Array.from(el.querySelectorAll<HTMLDetailsElement>('details:not([open])'));
  closed.forEach((d) => { d.open = true; });
  el.classList.add('printTarget');
  document.body.classList.add('printingListing');
  const cleanup = () => {
    el.classList.remove('printTarget');
    document.body.classList.remove('printingListing');
    closed.forEach((d) => { d.open = false; });
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  window.print();
}

export function ListingDetailPage({ listingKey, inModal, onClose, portalEnabled = true, soldEnabled = false }: { listingKey: string; inModal?: boolean; onClose?: () => void; portalEnabled?: boolean; soldEnabled?: boolean }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof getListing>> | null>(null);
  const [err, setErr] = useState('');
  const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [phone, setPhone] = useState(''); const [message, setMessage] = useState(''); const [msg, setMsg] = useState('');
  const [photoIdx, setPhotoIdx] = useState(0);
  const [reacted, setReacted] = useState<Record<string, boolean>>({});
  // Registration gate, Oct 29, 2026: the gated error previously
  // offered only "Back to search" — no way to register at all, even
  // though POST /api/register already existed server-side. A gated
  // visitor now gets a registration form right here; on success the
  // listing is retried (a registered lead passes the gate), so they
  // land on the home they were trying to view, not back at search.
  // This is name/email registration only — real Facebook/Google
  // sign-in is still a pre-launch item, not built here.
  const [regName, setRegName] = useState(''); const [regEmail, setRegEmail] = useState(''); const [regPhone, setRegPhone] = useState(''); const [regOwnHome, setRegOwnHome] = useState(''); const [regConsent, setRegConsent] = useState(false); const [regErr, setRegErr] = useState(''); const [regBusy, setRegBusy] = useState(false);
  const [gatedListing, setGatedListing] = useState<Listing | null>(null);
  useEffect(() => { setPhotoIdx(0); setReacted({}); setLightbox(false); getListing(listingKey).then(setData).catch((e: Error & { gatedListing?: Listing }) => { setErr(e.message); if (e.gatedListing) setGatedListing(e.gatedListing); }); if (portalEnabled) getPortal().then((d) => { seedReactionCache(d.reactions as never); const k = cachedReactionKind(listingKey); setReacted(k ? { [k]: true } : {}); }).catch(() => {}); }, [listingKey, portalEnabled]);
  // Zillow-pattern detail state, Oct 29, 2026: lightbox visibility, share
  // link, and the estimator's assumed inputs (price syncs from the feed
  // listing when it loads; the rest are user inputs, never feed facts).
  const [lightbox, setLightbox] = useState(false);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  // Overlay mode, Oct 30, 2026: Escape closes the modal (but not while the
  // full-screen gallery lightbox is open — its own Escape closes that first,
  // and it stops propagation so the modal does not close underneath it).
  useEffect(() => { if (!inModal || lightbox) return; const fn = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose?.(); }; window.addEventListener('keydown', fn); return () => window.removeEventListener('keydown', fn); }, [inModal, lightbox, onClose]);
  useEffect(() => { if (inModal) closeRef.current?.focus(); }, [inModal, data]);
  const [shareUrl, setShareUrl] = useState('');
  const [estPrice, setEstPrice] = useState(''); const [estDown, setEstDown] = useState('20'); const [estDownDollars, setEstDownDollars] = useState(''); const [estRate, setEstRate] = useState('6.5'); const [estTerm, setEstTerm] = useState('30');
  const [estTax, setEstTax] = useState(''); const [estIns, setEstIns] = useState(''); const [estHoa, setEstHoa] = useState(''); const [hoaAssumed, setHoaAssumed] = useState(false);
  // Similar homes + neighborhood guide links.
  const [similar, setSimilar] = useState<Listing[]>([]); const [similarTotal, setSimilarTotal] = useState<number | null>(null); const [similarScope, setSimilarScope] = useState('');
  const [guideLinks, setGuideLinks] = useState<{ label: string; href: string }[]>([]);
  useEffect(() => {
    const l = data?.listing; if (!l?.price) return;
    setEstPrice(String(l.price));
    setEstDownDollars(String(Math.round(l.price * 0.2)));
    // Tax/insurance are NOT in the feed SELECT: editable estimates only
    // (1.0% and 0.35% of price per year), labelled as estimates in UI.
    setEstTax(String(Math.round(l.price * 0.01 / 12)));
    setEstIns(String(Math.round(l.price * 0.0035 / 12)));
    const hoa = hoaMonthly(l.associationFee, l.associationFeeFrequency);
    setEstHoa(hoa.monthly ? String(Math.round(hoa.monthly)) : '0'); setHoaAssumed(hoa.assumedMonthly);
  }, [data]);
  useEffect(() => {
    const l = data?.listing; if (!l) return;
    let cancelled = false;
    // One page-sized /api/search call: same subdivision, else city +
    // price band. Exclude self, show up to 8. Total doubles as the
    // active-count snapshot. Failure just hides the section.
    const sub = String(l.subdivision || '').trim();
    const params = sub
      ? { ...EMPTY_SEARCH, subdivisions: [sub], city: l.city || '' }
      : { ...EMPTY_SEARCH, city: l.city || '', minPrice: l.price ? String(Math.round(l.price * 0.75)) : '', maxPrice: l.price ? String(Math.round(l.price * 1.25)) : '' };
    setSimilarScope(sub ? `in ${sub}` : `in ${l.city || areaName()} near this price`);
    searchListings(params, 1).then((d) => {
      if (cancelled) return;
      setSimilarTotal(d.total);
      setSimilar(d.results.filter((r) => r.key !== l.key).slice(0, 8));
    }).catch(() => { if (!cancelled) { setSimilar([]); setSimilarTotal(null); } });
    // Guide links from cached /api/site communities: subdivision guide
    // matched case-insensitively with feed CONDO suffix stripped (same
    // normalization lesson as Mansfield), city guide by name.
    getSite().then((site) => {
      if (cancelled) return;
      const norm = (v: string) => v.toLowerCase().replace(/\s+(condo|condominium)$/, '').trim();
      const links: { label: string; href: string }[] = [];
      const cityGuide = site.communities.find((c) => c.name.toLowerCase() === String(l.city || '').toLowerCase());
      if (sub) {
        const pools = cityGuide ? [cityGuide, ...site.communities.filter((c) => c !== cityGuide)] : site.communities;
        outer: for (const c of pools) for (const sd of c.subdivisions) {
          if (norm(sd.name) === norm(sub)) { links.push({ label: `${sd.name} community guide`, href: `/community/${c.slug}/${sd.slug}` }); break outer; }
        }
      }
      if (cityGuide) links.push({ label: `${cityGuide.name} guide`, href: `/community/${cityGuide.slug}` });
      setGuideLinks(links);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [data]);
  const submitRegistration = async (e: React.FormEvent) => {
    e.preventDefault(); setRegErr('');
    if (!regName.trim() || !regEmail.trim() || !regEmail.includes('@')) { setRegErr('Please enter your name and a valid email address.'); return; }
    if (!regConsent) { setRegErr('Please check the consent box so an agent may contact you about homes.'); return; }
    setRegBusy(true);
    try {
      await registerVisitor({ name: regName.trim(), email: regEmail.trim(), phone: regPhone.trim(), method: 'Manual', ref: 'gate', ownHomeAddress: regOwnHome.trim(), consent: regConsent });
      const d = await getListing(listingKey); setData(d); setErr('');
    } catch { setRegErr('Registration could not be completed right now — please call or text ' + BRAND.phone + ' and an agent can register you.'); }
    setRegBusy(false);
  };
  if (err) {
    if (err === 'Registration required after 2 free views.') {
    if (inModal) return (<>
      {/* Gated overlay: teaser shell at z 58, registration modal at z 60
          on top of it — the full gated home is never shown. The X closes
          the overlay and returns to the underlying page (scroll restored
          by the host), instead of navigating to search. */}
      <div className="listingOverlay" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
        <div className="listingModal" role="dialog" aria-modal="true" aria-label="Register to view this home">
          <div className="listingModalHeader">
            <div><h2 className="listingModalTitle">{gatedListing ? gatedListing.address : 'Listing'}</h2><p className="listingModalSub">{gatedListing ? `${money(gatedListing.price)} · ${gatedListing.city}` : ''}</p></div>
            <button ref={closeRef} type="button" className="listingModalClose" aria-label="Close listing" onClick={() => onClose?.()}>×</button>
          </div>
          <div className="listingModalBody">
            {gatedListing && (<><p><strong>{money(gatedListing.price)}</strong> · {gatedListing.city} · MLS# {gatedListing.mls || ''}</p>
              {gatedListing.photo && <img src={gatedListing.photo} alt={gatedListing.address} style={{ width: '100%', maxHeight: 320, objectFit: 'cover', borderRadius: 12 }} />}</>)}
          </div>
        </div>
      </div>
      <RegistrationModal name={regName} setName={setRegName} email={regEmail} setEmail={setRegEmail} phone={regPhone} setPhone={setRegPhone} ownHome={regOwnHome} setOwnHome={setRegOwnHome} consent={regConsent} setConsent={setRegConsent} busy={regBusy} err={regErr} onSubmit={submitRegistration} onClose={() => onClose?.()} />
    </>);
    return (
      <section className="pageBody">
        {/* Teaser behind the modal: the gated 403 still returns the home's
            address/price/photo, so the visitor sees what they're
            registering to view — not a blank page. */}
        {gatedListing && (<><h1>{gatedListing.address}</h1>
          <p><strong>{money(gatedListing.price)}</strong> · {gatedListing.city} · MLS# {gatedListing.mls || ''}</p>
          {gatedListing.photo && <img src={gatedListing.photo} alt={gatedListing.address} style={{ width: '100%', maxHeight: 320, objectFit: 'cover', borderRadius: 12 }} />}</>)}
        {/* Modal pop-over, Oct 29, 2026: registration as a modal,
            not a full page. It cannot be dismissed to bypass the gate —
            the X returns to search, same as Back to search. */}
        <RegistrationModal name={regName} setName={setRegName} email={regEmail} setEmail={setRegEmail} phone={regPhone} setPhone={setRegPhone} ownHome={regOwnHome} setOwnHome={setRegOwnHome} consent={regConsent} setConsent={setRegConsent} busy={regBusy} err={regErr} onSubmit={submitRegistration} onClose={() => { navigateTo('/search'); }} />
      </section>
    );
    }
    if (inModal) return (<div className="listingOverlay" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose?.(); }}><div className="listingModal" role="dialog" aria-modal="true" aria-label="Listing"><div className="listingModalHeader"><div><h2 className="listingModalTitle">Listing</h2></div><button ref={closeRef} type="button" className="listingModalClose" aria-label="Close listing" onClick={() => onClose?.()}>×</button></div><div className="listingModalBody"><p className="subNote">{err}</p></div></div></div>);
    return <section className="pageBody"><h1>Listing</h1><p className="subNote">{err}</p><p><a href="/search">Back to search</a></p></section>;
  }
  if (!data) {
    if (inModal) return (<div className="listingOverlay" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose?.(); }}><div className="listingModal" role="dialog" aria-modal="true" aria-label="Listing"><div className="listingModalHeader"><div><h2 className="listingModalTitle">Listing</h2></div><button ref={closeRef} type="button" className="listingModalClose" aria-label="Close listing" onClick={() => onClose?.()}>×</button></div><div className="listingModalBody"><p>Loading…</p></div></div></div>);
    return <section className="pageBody"><h1>Listing</h1><p>Loading…</p></section>;
  }
  const l = data.listing;
  const extra = l as Listing & Record<string, unknown>;
  const ppsf = l.price && l.sqft ? Math.round(l.price / l.sqft) : null;
  const factRows: [string, string][] = [
    ['Year built', extra.yearBuilt != null ? String(extra.yearBuilt) : ''],
    ['Property type', extra.type ? String(extra.type) : ''],
    ['Status', extra.status ? String(extra.status) : ''],
    ['Days on market', extra.daysOnMarket != null ? String(extra.daysOnMarket) : ''],
    ['Lot size (acres)', extra.lotAcres != null ? String(extra.lotAcres) : ''],
    [t('ageStatusLabel'), l.age55 === 'verified' ? t('statusVerified') : l.age55 === 'reported' ? t('statusReported') : l.age55 ? t('statusListed') : ''],
    ['Subdivision', extra.subdivision ? String(extra.subdivision) : ''],
    ['ZIP', extra.zip ? String(extra.zip) : ''],
    ['Garage spaces', extra.garageSpaces != null ? String(extra.garageSpaces) : ''],
    ['HOA fee', Number(extra.associationFee) > 0 ? `${money(Number(extra.associationFee))}${extra.associationFeeFrequency ? ` / ${String(extra.associationFeeFrequency)}` : ' (frequency not in feed)'}` : extra.associationYN === false ? 'No HOA' : ''],
    ['Original list price', extra.originalPrice && extra.originalPrice !== l.price ? money(Number(extra.originalPrice)) : ''],
    ['Listing office', extra.office ? String(extra.office) : ''],
    ['Listing agent', extra.agent ? String(extra.agent) : ''],
  ].filter(([, v]) => v !== '') as [string, string][];
  const modalPhotos = (Array.isArray(l.photos) && l.photos.length ? l.photos : l.photo ? [l.photo] : []) as string[];
  const detailInner = (<>
      {inModal ? null : (<><div className="detailTopBar">
        <a href="/search">← Back to search</a>
        <div className="detailTopActions" role="group" aria-label="Listing actions">
          <button type="button" className="reactBtn" data-kind="fav" aria-pressed={!!reacted.fav} onClick={async () => { const n = await reactListing(l.key, 'fav', l); setReacted(n ? { [n]: true } : {}); }}>{reacted.fav ? '♥ Favorite' : '♡ Favorite'}</button>
          <button type="button" className="reactBtn" data-kind="like" aria-pressed={!!reacted.like} onClick={async () => { const n = await reactListing(l.key, 'like', l); setReacted(n ? { [n]: true } : {}); }}>👍 Like</button>
          <button type="button" className="reactBtn" data-kind="dislike" aria-pressed={!!reacted.dislike} onClick={async () => { const n = await reactListing(l.key, 'dislike', l); setReacted(n ? { [n]: true } : {}); }}>👎 Not for me</button>
          <button type="button" className="reactBtn" data-kind="hide" aria-pressed={!!reacted.hide} onClick={async () => { const n = await reactListing(l.key, 'hide', l); setReacted(n ? { [n]: true } : {}); }}>👁 Hide</button>
          {portalEnabled && <button type="button" className="reactBtn" onClick={async () => { try { const d = await shareListings([l]); setShareUrl(d.url ? new URL(d.url, window.location.origin).href : ''); } catch { setShareUrl(''); setMsg('Share link could not be created right now — please try again.'); } }}>↗ Share</button>}
          <button type="button" className="reactBtn printBtn" onClick={printListingFlyer}>Print flyer</button>
        </div>
      </div></>)}
      {shareUrl && <p role="status">Share link: <a href={shareUrl}>{shareUrl}</a></p>}
      {inModal && <p className="modalPhotoHint">Tap photo for full-screen gallery</p>}
      {/* Photo mosaic: large main photo + 2x2 next photos (desktop); single
          main photo on phone. Clicking any photo opens the full gallery
          lightbox. No photos invented; 1 photo = just that photo. */}
      {(() => {
        const photos = (Array.isArray(l.photos) && l.photos.length ? l.photos : l.photo ? [l.photo] : []) as string[];
        if (photos.length === 0) return null;
        if (photos.length === 1) return <div className="mosaicSingle"><button type="button" className="mosaicBtn" aria-label="Open photo gallery, photo 1 of 1" onClick={() => { setPhotoIdx(0); setLightbox(true); }}><img src={photos[0]} alt={displayAddress(l)} decoding="async" /></button></div>;
        const side = photos.slice(1, 5);
        return (
          <div className={`mosaic mosaicCount${Math.min(photos.length, 5)}`}>
            <div className="mosaicMain">
              <button type="button" className="mosaicBtn" aria-label={`Open photo gallery, photo 1 of ${photos.length}`} onClick={() => { setPhotoIdx(0); setLightbox(true); }}><img src={photos[0]} alt={`${l.address} — photo 1`} loading="lazy" decoding="async" /></button>
              <button type="button" className="seeAllBtn" onClick={() => { setPhotoIdx(0); setLightbox(true); }}>▦ See all {photos.length} photos</button>
            </div>
            {side.map((ph, i) => (
              <div className="mosaicCell" key={`${ph}-${i}`}>
                <button type="button" className="mosaicBtn" aria-label={`Open photo gallery, photo ${i + 2} of ${photos.length}`} onClick={() => { setPhotoIdx(i + 1); setLightbox(true); }}><img src={ph} alt="" loading="lazy" /></button>
              </div>
            ))}
          </div>
        );
      })()}
      {/* Header stats in Zillow form: big price, address, big-number stats
          with labels underneath. Missing feed fields are omitted, never
          shown as invented values. */}
      {inModal ? null : <h1 className="detailH1">{displayAddress(l)}</h1>}
      {l.price ? <div className="detailPrice">{money(l.price)}</div> : null}
      <div className="detailStats">
        {l.beds != null && <div className="detailStat"><b>{l.beds}</b><span>beds</span></div>}
        {l.baths != null && <div className="detailStat"><b>{l.baths}</b><span>baths</span></div>}
        {l.sqft ? <div className="detailStat"><b>{l.sqft.toLocaleString()}</b><span>sq ft</span></div> : null}
        {ppsf !== null && <div className="detailStat"><b>${ppsf.toLocaleString()}</b><span>price / sq ft</span></div>}
      </div>
      <p className="meta">{[l.city, l.mls ? `MLS# ${l.mls}` : '', extra.status ? String(extra.status) : '', extra.type ? String(extra.type) : ''].filter(Boolean).join(' · ')}</p>
      {data.openHouse && <p><strong>Open house:</strong> {data.openHouse.date} {data.openHouse.start || ''}{data.openHouse.end ? `–${data.openHouse.end}` : ''}</p>}
      <div className="detailBody">
        <div className="detailMain">
          {extra.remarks ? <section><h2>About this home</h2><p>{String(extra.remarks)}</p></section> : null}
          {factRows.length > 0 && (
            <details className="factDetails"><summary>More facts</summary>
              <dl>{factRows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
            </details>
          )}
          {soldEnabled && data.sold && data.sold.length > 0 && <section className="soldNearby"><h2>Recently sold nearby</h2><div className="grid">{data.sold.map((s) => <Card key={s.key} l={s} />)}</div></section>}
          {(() => {
            // Schools only if the payload actually carries them — the
            // current feed SELECT has no school fields, so this stays
            // hidden rather than inventing names or ratings.
            const schools = [['Elementary school', extra.elementarySchool], ['Middle school', extra.middleSchool], ['High school', extra.highSchool]]
              .filter(([, v]) => typeof v === 'string' && v.trim()) as [string, string][];
            return schools.length ? <section className="detailSnapshot"><h2>Schools (from listing data)</h2><dl>{schools.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl><p className="meta">School assignments change — check with the county school district.</p></section> : null;
          })()}
          <section className="detailSnapshot" aria-label="Neighborhood snapshot">
            <h2>Neighborhood snapshot</h2>
            <dl>
              {extra.subdivision ? <div><dt>Subdivision</dt><dd>{String(extra.subdivision)}</dd></div> : null}
              {l.city ? <div><dt>City</dt><dd>{l.city}</dd></div> : null}
              {similarTotal != null && <div><dt>Homes for sale {similarScope}</dt><dd>{similarTotal.toLocaleString()}</dd></div>}
            </dl>
            <p className="snapshotLinks">
              {guideLinks.map((g) => <a key={g.href} href={g.href}>{g.label} →</a>)}
              {soldEnabled && <a href={`/sold?${new URLSearchParams({ ...(l.city ? { city: l.city } : {}), ...(extra.subdivision ? { subdivision: String(extra.subdivision) } : {}), days: '90' }).toString()}`}>Recently sold {extra.subdivision ? `in ${String(extra.subdivision)}` : 'nearby'} (90 days) →</a>}
              <a href={`/search?${searchToQuery({ ...EMPTY_SEARCH, city: l.city || '', subdivisions: extra.subdivision ? [String(extra.subdivision)] : [] })}`}>All homes for sale {similarScope} →</a>
            </p>
          </section>
          {similar.length > 0 && <section className="similarHomes"><h2>Similar homes for sale {similarScope}</h2><div className="grid">{similar.map((s) => <Card key={s.key} l={s} />)}</div></section>}
        </div>
        {/* Sticky action rail: tour/contact use the EXISTING inquiry form
            (same /api/inquiry submit) — tour pre-fills the message, contact
            focuses the name field. Estimator is principal + interest only,
            labelled as an estimate, never a quote. For-sale only: no rent
            price, no rent badge, no apply button, no rent calculator. */}
        <aside className="detailRail">
          <h2>Request a tour</h2>
          <button type="button" className="btn railFullBtn" onClick={() => { setMessage(`I'd like to request a tour of ${l.address}. Please let me know available times.`); document.getElementById('detailInquiryMsg')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); document.getElementById('detailInquiryMsg')?.focus(); }}>Request a tour</button>{' '}
          <button type="button" className="btn ghost railFullBtn" onClick={() => { document.getElementById('detailInquiryName')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); document.getElementById('detailInquiryName')?.focus(); }}>Contact agent</button>
          <p><a href={BRAND.tel}>{`Call/Text ${BRAND.phone}`}</a></p>
          <h3>Contact agent</h3>
          <form className="inquiryForm" onSubmit={async (e) => { e.preventDefault(); if (!name.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setMsg('Please enter your name and a valid email so an agent can reply.'); return; } try { await sendInquiry({ type: 'info', listingKey: l.key, address: l.address, city: l.city || '', mls: l.mls || '', name, email, phone, message }); setMsg('Your inquiry was sent to ' + BRAND.shortName + '.'); } catch { setMsg('Your inquiry could not be sent right now — please call or text ' + BRAND.phone + '.'); } }}>
            <label>Name * <input required id="detailInquiryName" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" aria-describedby={msg ? 'detailInquiryMsgStatus' : undefined} aria-invalid={msg.startsWith('Please enter') ? true : undefined} /></label>
            <label>Email * <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" aria-describedby={msg ? 'detailInquiryMsgStatus' : undefined} aria-invalid={msg.startsWith('Please enter') ? true : undefined} /></label>
            <label>Phone <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" /></label>
            <label className="msgField">Message <textarea id="detailInquiryMsg" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} /></label>
            <button type="submit" className="btn railFullBtn">Send inquiry</button>
          </form>
          {msg && <p id="detailInquiryMsgStatus" role={msg.startsWith('Please enter') || msg.includes('could not be sent') ? 'alert' : 'status'}>{msg}</p>}
          <h3>Mortgage calculator</h3>
          <p className="meta">Estimate only — not a loan quote. Price{Number(extra.associationFee) > 0 ? ' and HOA fee come' : ' comes'} from the listing; taxes and insurance are editable estimates (not in the feed).{hoaAssumed ? ' HOA frequency is not in the feed, so monthly is assumed — verify.' : ''}</p>
          <div className="estimator">
            <label>Home price <input inputMode="numeric" value={estPrice} onChange={(e) => { const v = e.target.value.replace(/[^0-9]/g, ''); setEstPrice(v); const price = Number(v); const pct = Number(estDown); if (price && pct >= 0) setEstDownDollars(String(Math.round(price * pct / 100))); }} /></label>
            <label>Down payment % <input inputMode="decimal" value={estDown} onChange={(e) => { setEstDown(e.target.value); const price = Number(estPrice); const pct = Number(e.target.value); if (price && pct >= 0) setEstDownDollars(String(Math.round(price * pct / 100))); }} /></label>
            <label>Down payment $ <input inputMode="numeric" value={estDownDollars} onChange={(e) => { const v = e.target.value.replace(/[^0-9]/g, ''); setEstDownDollars(v); const price = Number(estPrice); if (price) setEstDown((Number(v) / price * 100).toFixed(1)); }} /></label>
            <label>Interest rate % <input inputMode="decimal" value={estRate} onChange={(e) => setEstRate(e.target.value)} /></label>
            <label>Loan term <select value={estTerm} onChange={(e) => setEstTerm(e.target.value)}><option value="30">30 years</option><option value="20">20 years</option><option value="15">15 years</option></select></label>
            <label>Property taxes $/mo (estimate) <input inputMode="numeric" value={estTax} onChange={(e) => setEstTax(e.target.value.replace(/[^0-9]/g, ''))} /></label>
            <label>Home insurance $/mo (estimate) <input inputMode="numeric" value={estIns} onChange={(e) => setEstIns(e.target.value.replace(/[^0-9]/g, ''))} /></label>
            <label>HOA $/mo{Number(extra.associationFee) > 0 ? ' (from listing)' : ''} <input inputMode="numeric" value={estHoa} onChange={(e) => setEstHoa(e.target.value.replace(/[^0-9]/g, ''))} /></label>
            {(() => {
              const result = monthlyPayment({ price: Number(estPrice), downPayment: Number(estDownDollars), ratePct: Number(estRate), termYears: Number(estTerm), taxMonthly: Number(estTax || 0), insuranceMonthly: Number(estIns || 0), hoaMonthly: Number(estHoa || 0) });
              if (!result) return <p className="meta">Enter a price, a down payment under the price, a rate, and a term to see the estimate.</p>;
              return (<div className="mortgageBreakdown">
                <p><strong>Estimated total: {money(Math.round(result.totalMonthly))}/mo</strong></p>
                <dl>
                  <div><dt>Principal &amp; interest</dt><dd>{money(Math.round(result.principalInterest))}</dd></div>
                  <div><dt>Property taxes (est.)</dt><dd>{money(Math.round(result.taxMonthly))}</dd></div>
                  <div><dt>Insurance (est.)</dt><dd>{money(Math.round(result.insuranceMonthly))}</dd></div>
                  <div><dt>HOA</dt><dd>{money(Math.round(result.hoaMonthly))}</dd></div>
                  <div><dt>Loan amount</dt><dd>{money(Math.round(result.loanAmount))}</dd></div>
                </dl>
              </div>);
            })()}
          </div>
        </aside>
      </div>
      <div className="printFlyerFooter" aria-hidden="true">
        <p><strong>{BRAND.brokerageName}</strong> {`· Call/Text ${BRAND.phone}`}{l.mls ? ` · MLS# ${l.mls}` : ''}{extra.office ? ` · Listing courtesy of ${String(extra.office)}` : ''}</p>
        <p>{BRAND.licenceLine}</p>
      </div>
      {/* Full gallery lightbox (existing gallery behaviour: arrows, keyboard
          arrows, counter, clickable thumbnails). z-index 50, below the
          registration modal (60), which stays the top layer. */}
      {lightbox && (() => {
        const photos = (Array.isArray(l.photos) && l.photos.length ? l.photos : l.photo ? [l.photo] : []) as string[];
        const idx = Math.min(photoIdx, Math.max(0, photos.length - 1));
        const go = (d: number) => setPhotoIdx((i) => (i + d + photos.length) % photos.length);
        return (
          <div className="lightboxOverlay" role="dialog" aria-modal="true" tabIndex={0} ref={(el) => { if (el) el.focus(); }} onKeyDown={(e) => { if (photos.length > 1 && e.key === 'ArrowLeft') go(-1); if (photos.length > 1 && e.key === 'ArrowRight') go(1); if (e.key === 'Escape') setLightbox(false); }} aria-label={`Photos of ${l.address}`}>
            <button type="button" className="lightboxClose" aria-label="Close gallery" onClick={() => setLightbox(false)}>×</button>
            <div className="gallery">
              <div className="galleryMain">
                <img src={photos[idx]} alt={`${l.address} — photo ${idx + 1} of ${photos.length}`} />
                {photos.length > 1 && (<>
                  <button type="button" className="galleryNav prev" aria-label="Previous photo" onClick={() => go(-1)}>‹</button>
                  <button type="button" className="galleryNav next" aria-label="Next photo" onClick={() => go(1)}>›</button>
                  <span className="galleryCounter">{idx + 1} of {photos.length}</span>
                </>)}
              </div>
              {photos.length > 1 && (
                <div className="galleryThumbs" role="group" aria-label="Choose a photo">
                  {photos.map((ph, i) => (
                    <button key={`${ph}-${i}`} type="button" className="galleryThumb" aria-pressed={i === idx} aria-label={`Photo ${i + 1}`} onClick={() => setPhotoIdx(i)}><img src={ph} alt="" loading="lazy" /></button>
                  ))}
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </>);
  if (inModal) return (
    <div className="listingOverlay" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className="listingModal" role="dialog" aria-modal="true" aria-label={`Details for ${l.address}`} onKeyDown={trapTab}>
        <div className="listingModalHeader">
          <div><h2 className="listingModalTitle">{displayAddress(l)}</h2><p className="listingModalSub">{l.price ? `${money(l.price)} · ` : ''}{modalPhotos.length} photos</p></div>
          <div className="listingModalHeaderRight">
            <div className="listingModalActions" role="group" aria-label="Listing actions">
              <button type="button" className="reactBtn" data-kind="fav" aria-pressed={!!reacted.fav} onClick={async () => { const n = await reactListing(l.key, 'fav', l); setReacted(n ? { [n]: true } : {}); }}>{reacted.fav ? '♥ Favorite' : '♡ Favorite'}</button>
              <button type="button" className="reactBtn" data-kind="like" aria-pressed={!!reacted.like} onClick={async () => { const n = await reactListing(l.key, 'like', l); setReacted(n ? { [n]: true } : {}); }}>👍 Like</button>
              <button type="button" className="reactBtn" data-kind="dislike" aria-pressed={!!reacted.dislike} onClick={async () => { const n = await reactListing(l.key, 'dislike', l); setReacted(n ? { [n]: true } : {}); }}>👎 Not for me</button>
              <button type="button" className="reactBtn" data-kind="hide" aria-pressed={!!reacted.hide} onClick={async () => { const n = await reactListing(l.key, 'hide', l); setReacted(n ? { [n]: true } : {}); }}>👁 Hide</button>
              {portalEnabled && <button type="button" className="reactBtn" onClick={async () => { try { const d = await shareListings([l]); setShareUrl(d.url ? new URL(d.url, window.location.origin).href : ''); } catch { setShareUrl(''); setMsg('Share link could not be created right now — please try again.'); } }}>↗ Share</button>}
          <button type="button" className="reactBtn printBtn" onClick={printListingFlyer}>Print flyer</button>
            </div>
            <button ref={closeRef} type="button" className="listingModalClose" aria-label="Close listing" onClick={() => onClose?.()}>×</button>
          </div>
        </div>
        <div className="listingModalBody listingPrintTarget">{detailInner}</div>
      </div>
    </div>
  );
  return (<section className="pageBody listingPrintTarget">{detailInner}</section>);

}

export function BlogPostPage({ slug }: { slug: string }) {
  const [post, setPost] = useState(() => cachedBlogPost(slug));
  const [err, setErr] = useState('');
  useEffect(() => { setErr(''); setPost(cachedBlogPost(slug)); getBlogPost(slug).then((d) => setPost(d.post)).catch(() => setErr('Post not found.')); }, [slug]);
  if (err) return <section className="dsPage"><h1>Blog</h1><p className="subNote" role="alert">{err}</p><p><a href="/blog">Back to blog</a></p></section>;
  if (!post) return <section className="dsPage"><h1>Blog</h1><p className="dsNote">Loading the article…</p></section>;
  // Paragraphs, not one wall of text — and the same shape the static
  // file carries, so takeover doesn't reflow the article.
  return (<section className="dsPage blogPost"><p className="crumb"><a href="/blog">← All articles</a></p><h1>{post.title}</h1><p className="meta">{[post.category, longDate(post.date)].filter(Boolean).join(' · ')}</p><BlogBody body={post.body} />
    <CtaBand />
  </section>);
}

export function SharedPage({ token }: { token: string }) {
  const [listings, setListings] = useState<Listing[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { getShared(token).then((d) => setListings(d.listings)).catch(() => setErr('Shared list not found.')); }, [token]);
  if (err) return <section className="pageBody"><h1>Shared list</h1><p className="subNote" role="alert">{err}</p><p><a href="/search">Search homes for sale</a></p></section>;
  if (!listings) return <section className="pageBody"><h1>Shared list</h1><p>Loading…</p></section>;
  return <section className="pageBody"><h1>Shared homes</h1>{listings.length === 0 ? <p className="subNote">No homes are on this shared list. <a href="/search">Search homes for sale</a></p> : <div className="grid">{listings.map((l) => <Card key={l.key} l={l} />)}</div>}</section>;
}

// Recently Sold research page: check values
// in a specific subdivision. Structured labelled fields only — no
// free-text/AI parsing. Data: GET /api/sold, which
// pulls the most recent closings for the city/ZIP and post-filters.
export function SoldPage({ cities, initial }: { cities: City[]; initial: SoldFilters }) {
  const [f, setF] = useState<SoldFilters>(initial);
  const [data, setData] = useState<SoldResponse | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [soldNote, setSoldNote] = useState('');
  useEffect(() => { getSite().then((d) => setSoldNote(d.soldDisclaimer || '')).catch(() => {}); }, []);
  // Race fix (the owner, Dec 11, 2026: "changed subdivisions still returning
  // Mansfield"): deep sold searches can take a minute, so an earlier slow
  // request could resolve AFTER a newer one and overwrite its results.
  // Only the latest request may set state.
  const reqSeq = useRef(0);
  const lastRunQuery = useRef('');
  const run = (filters: SoldFilters) => {
    lastRunQuery.current = soldFiltersToQuery(filters);
    const seq = ++reqSeq.current;
    setLoading(true); setErr('');
    getSold(filters)
      .then((d) => { if (seq === reqSeq.current) setData(d); })
      .catch(() => { if (seq === reqSeq.current) setErr('Sold data could not be loaded right now. Please try again in a moment.'); })
      .finally(() => { if (seq === reqSeq.current) setLoading(false); });
  };
  useEffect(() => {
    setF(initial);
    if (soldFiltersToQuery(initial) !== lastRunQuery.current) run(initial);
    /* eslint-disable-next-line */
  }, [JSON.stringify(initial)]);
  const apply = (filters: SoldFilters) => {
    setF(filters);
    const q = soldFiltersToQuery(filters);
    // Run immediately (don't wait on hashchange) and keep the shareable
    // hash in sync; lastRunQuery stops the hash effect double-fetching.
    lastRunQuery.current = q;
    run(filters);
    navigateTo(`/sold?${q}`);
  };
  const submit = (e: React.FormEvent) => { e.preventDefault(); apply(f); };
  const set = (k: keyof SoldFilters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  // City-triggered cascade: subdivision listbox
  // loads only the selected city's subdivisions, exact-match OR.
  // Legacy keyword links (keyword=Mansfield) still filter by substring
  // until a subdivision is picked, which clears the keyword.
  const onCity = (e: React.ChangeEvent<HTMLSelectElement>) => apply({ ...f, city: e.target.value });
  const onSubdivisions = (next: string[]) => apply({ ...f, subdivisions: next, keyword: next.length ? '' : f.keyword });
  const rows: SoldListing[] = data?.results || [];
  const fmtDate = (d?: string | null) => d ? new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
  return (
    <section className="dsPage soldPage"><h1>Recently Sold</h1>
      <p className="dsIntro">{t('soldIntro')}</p>
      {soldNote && <p className="subNote">{soldNote}</p>}
      <form className="searchForm soldForm" onSubmit={submit}>
        <PlaceTypeahead
          cities={cities}
          value={{ city: f.city, zip: f.zip, subdivisions: f.subdivisions }}
          onChange={(next) => apply({ ...f, city: next.city, zip: next.zip, subdivisions: next.subdivisions, keyword: next.subdivisions.length ? '' : f.keyword })}
        />
        <label className="citySelect">City
          <select value={f.city} onChange={onCity}><option value="">All 55+ areas</option>
            {cities.map((c) => <option key={c.slug} value={c.name}>{c.name}</option>)}</select></label>
        <SubdivisionSelect cities={cities} city={f.city} value={f.subdivisions} onChange={onSubdivisions} />
        <label>ZIP<input value={f.zip} onChange={set('zip')} inputMode="numeric" maxLength={5} placeholder="e.g. 33434" /></label>
        <label>Beds (min)<select value={f.bedsMin} onChange={set('bedsMin')}><option value="">Any</option>{[1,2,3,4,5].map((n) => <option key={n} value={n}>{n}+</option>)}</select></label>
        <label>Baths (min)<select value={f.bathsMin} onChange={set('bathsMin')}><option value="">Any</option>{[1,2,3,4].map((n) => <option key={n} value={n}>{n}+</option>)}</select></label>
        <label>Sq ft (min)<input value={f.sqftMin} onChange={set('sqftMin')} inputMode="numeric" placeholder="Any" /></label>
        <label>Sq ft (max)<input value={f.sqftMax} onChange={set('sqftMax')} inputMode="numeric" placeholder="Any" /></label>
        <label>Sold price (min)<input value={f.priceMin} onChange={set('priceMin')} inputMode="numeric" placeholder="Any" /></label>
        <label>Sold price (max)<input value={f.priceMax} onChange={set('priceMax')} inputMode="numeric" placeholder="Any" /></label>
        <label>Closed within<select value={f.days} onChange={set('days')} disabled={!!(f.dateFrom || f.dateTo)}>
          <option value="30">Last 30 days</option><option value="60">Last 60 days</option>
          <option value="90">Last 90 days</option><option value="180">Last 180 days</option>
          <option value="365">Last 12 months</option><option value="">Any time</option></select></label>
        <label>Closed from<input type="date" value={f.dateFrom} onChange={set('dateFrom')} /></label>
        <label>Closed to<input type="date" value={f.dateTo} onChange={set('dateTo')} /></label>
        <label>Property type<select value={f.type} onChange={set('type')}>
          <option value="">Any type</option><option value="Condominium">Condo</option>
          <option value="Single Family">Single Family</option><option value="Townhouse">Townhome</option>
          <option value="Residential">Residential</option></select></label>
        <label className="sortField">Sort<select value={f.sort} onChange={set('sort')}>
          <option value="date-desc">Sold date: newest first</option>
          <option value="price-asc">Sold price: low to high</option>
          <option value="price-desc">Sold price: high to low</option></select></label>
        <button type="submit" className="btn">Search sold homes</button>
        <p className="dsNote">Pick a closed-within window (30, 60, 90 days…), or set exact Closed from / Closed to dates — a date range overrides the window; clear both dates to go back to it.</p>
      </form>
      {err && <p className="dsNote" role="alert">{err}</p>}
      {loading && <p className="dsNote" role="status">Loading sold homes…</p>}
      {data && !loading && (
        <>
          <div className="soldStats" role="status">
            <div className="card"><div className="cbody"><strong>{data.stats.count}</strong><p>closed sales found</p></div></div>
            <div className="card"><div className="cbody"><strong>{data.stats.medianSoldPrice ? money(data.stats.medianSoldPrice) : '—'}</strong><p>median sold price</p></div></div>
            <div className="card"><div className="cbody"><strong>{data.stats.medianPricePerSqft ? `$${data.stats.medianPricePerSqft}` : '—'}</strong><p>median $ / sq ft</p></div></div>
          </div>
          {rows.length === 0
            ? <p className="dsNote">No closed sales match those fields in the most recent closings scanned{data.scanned ? ` (${data.scanned} scanned)` : ''}. Try a wider closed-within window or date range, remove the keyword, or pick the city/ZIP the subdivision sits in.</p>
            : <div className="soldTableWrap"><table className="soldTable">
                <thead><tr><th>Address</th><th>Sold price</th><th>Sold date</th><th>List price</th><th>Beds</th><th>Baths</th><th>Sq ft</th><th>$/sq ft</th><th>Subdivision</th><th>Days on market</th><th>MLS#</th></tr></thead>
                <tbody>{rows.map((r) => (
                  <tr key={r.key}>
                    <td>{r.photo ? <img className="soldThumb" src={r.photo} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : null}{displayAddress(r)}</td>
                    <td><strong>{r.soldPrice ? money(r.soldPrice) : '—'}</strong></td>
                    <td>{fmtDate(r.soldDate)}</td>
                    <td>{r.price ? money(r.price) : '—'}</td>
                    <td>{r.beds ?? '—'}</td><td>{r.baths ?? '—'}</td>
                    <td>{r.sqft ? r.sqft.toLocaleString() : '—'}</td>
                    <td>{r.soldPrice && r.sqft ? `$${Math.round(r.soldPrice / r.sqft)}` : '—'}</td>
                    <td>{r.subdivision || '—'}</td>
                    <td>{r.daysOnMarket ?? '—'}</td>
                    <td>{r.mls || '—'}</td>
                  </tr>))}</tbody>
              </table></div>}
          <p className="dsNote">Research scanned {data.scanned} closings for the selected city/ZIP from the live feed{data.coverage?.oldestSoldDate ? `, covering closings back to ${fmtDate(data.coverage.oldestSoldDate)}` : ''}, filtered by the fields above.{data.coverage && !data.coverage.windowCovered ? ' That is as far back as this search reached, so older sales in the chosen window may not appear — try a ZIP or a narrower area.' : ''}{data.total > rows.length ? ` Showing the first ${rows.length} of ${data.total} matches.` : ''} Sold data is for research only and is not an appraisal.</p>
        </>
      )}
      <div className="pageCtaBand"><div><div className="pageCtaTitle">{t('soldCtaTitle')}</div><div className="pageCtaSub">{t('soldCtaSub')}</div></div><div className="pageCtaBtns"><a href={BRAND.tel} className="pageCtaCall">{BRAND.phone}</a><a href="/seller" className="pageCtaGhost">What&apos;s My Home Worth?</a><a href="/search" className="pageCtaGhost">Search Homes</a></div></div>
    </section>
  );
}
