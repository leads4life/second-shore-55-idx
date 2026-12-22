import { useEffect, useState } from 'react';
import { BRAND, DEFAULT_FEATURES, normalizeFeatures, type FeatureFlags } from './types';

// React re-skin of the vanilla package agent area (/admin.html, untouched as a
// fallback). Same backend APIs, same session cookie, same agent-only gates:
// signed-out calls are refused 401 by the server. Owner/agent split
//: the first account created at setup is the owner; agents
// see the lead list and work chats, but lead detail, lead export,
// Configuration and MCP Admin are owner-only — enforced by the server
// (403), and hidden here too. No secrets are ever echoed back by these
// endpoints — password/token/key fields are blank-to-keep.
// Marina is finished separately in Joy.tsx; its
// AI layer stays dormant here too: Configuration's AI section is status-only
// for search, per the owner's no-AI rule.

let csrfToken = '';
async function aj<T>(path: string, opts?: RequestInit): Promise<{ status: number; data: T }> {
  const method = (opts?.method || 'GET').toUpperCase();
  if (method !== 'GET' && !csrfToken) {
    try { const s = await fetch('/admin/api/auth-state'); const d = await s.json(); csrfToken = d.csrfToken || ''; } catch { /* server will 403 honestly */ }
  }
  const r = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}), ...((opts?.headers as Record<string, string>) || {}) } });
  let data: T = {} as T;
  try { data = await r.json(); const ct = (data as { csrfToken?: string })?.csrfToken; if (ct) csrfToken = ct; } catch { /* empty / non-JSON body */ }
  return { status: r.status, data };
}
const post = <T,>(path: string, body: unknown) => aj<T>(path, { method: 'POST', body: JSON.stringify(body ?? {}) });
const esc = (s: unknown) => String(s ?? '');

export interface Lead {
  id: string; name?: string; email?: string; phone?: string; method?: string;
  registeredAt?: string; hot?: boolean; hotReasons?: string[]; hotNew?: boolean;
  tags?: string[]; qualification?: { intent?: string; timeline?: string } | null;
  firstTouch?: { status?: string; at?: string } | null;
  assignedAgent?: { name: string; email: string; at?: string; method?: string } | null;
  ownHomeAddress?: string;
  firstTouchAttribution?: Record<string, string> | null;
  activity?: Array<{ ts: string; type: string; detail?: Record<string, unknown> }>;
  reactions?: Record<string, { fav?: boolean; hide?: boolean; listing?: { city?: string } | null }>;
  chats?: Array<{ id: string; status: string; createdAt: string; messages?: Array<{ from: string; text: string; at: string }> }>;
  savedSearches?: Array<{ id: string; name?: string; criteria: Record<string, string>; frequency: string; unsubscribed?: boolean }>;
  inquiries?: Array<{ type?: string; subject?: string; message?: string; at?: string; ts?: string; address?: string; date?: string; timeOfDay?: string }>;
  otherContacts?: Array<{ name?: string; email?: string; phone?: string; via?: string; at?: string }>;
  portalAccount?: { email: string; createdAt?: string; lastSignInAt?: string | null } | null;
  notes?: Array<{ at: string; actor: string; role: string; text: string }>;
}
interface ActivityItem { ts: string; type: string; detail?: Record<string, unknown> }
function inquiryLine(q: NonNullable<Lead['inquiries']>[number]): string {
  const kind = (q.type || q.subject || 'inquiry').replace(/_/g, ' ');
  const when = (q.ts || q.at || '').slice(0, 16).replace('T', ' ');
  return [kind.charAt(0).toUpperCase() + kind.slice(1), q.address, [q.date, q.timeOfDay].filter(Boolean).join(' '), q.message, when].filter(Boolean).join(' · ');
}
function describeActivity(a: ActivityItem): string {
  const d = (a.detail || {}) as Record<string, unknown>;
  if (a.type === 'guide_view') return `Guide viewed: ${esc(d.city)}${d.subdivision ? ' / ' + esc(d.subdivision) : ''}`;
  if (a.type === 'page_view') return `Page viewed: ${esc(d.page || d.path || '')}`;
  if (a.type === 'seller_signals') return `Owns a home: ${esc(d.address || '')}`;
  if (a.type === 'crm_webhook') return `CRM webhook ${esc(d.event || '')} — ${esc(d.status || '')}`;
  if (a.type === 'claimed') return `Claimed from pond by ${esc(d.agentName || '')}`;
  if (a.type === 'idle_reassign') return `Idle reassignment after ${esc(d.hours || '')}h to ${esc(d.agentName || '')}`;
  if (a.type === 'search') return [esc(d.city || d.zip), d.minPrice ? `$${d.minPrice}+` : '', d.beds ? `${d.beds}+ bd` : ''].filter(Boolean).join(' · ');
  if (a.type === 'live_chat') return `Live chat ${esc(d.action || '')}`;
  if (a.type === 'hot_lead') return `Hot lead ${esc(d.state || '')} — alert ${esc(d.alert || '')}`;
  if (a.type === 'first_touch') return `First touch ${esc(d.status || '')}`;
  if (a.type === 'welcome_email') return `Welcome email ${esc(d.status || '')}`;
  if (a.type === 'assigned') return `Assigned to ${esc(d.agentName || '')} (${esc(d.method || '')})${d.city ? ' · ' + esc(d.city) : ''}`;
  if (a.type === 'assignment_notification') return `Assignment notification ${esc(d.status || '')} — ${esc(d.agentName || '')}`;
  if (a.type === 'home_value') return `Home value request: ${esc(d.address || '')}`;
  if (a.type === 'open_house') return `Open house ${esc(d.action || '')}: ${esc(d.address || d.mls || '')}`;
  if (a.type === 'note') return `Note by ${esc(d.actor || '')}: ${esc(d.text || '')}`;
  if (a.type === 'landing') return `Landing page signup: /lp/${esc(d.slug || '')}`;
  if (a.type === 'view' || a.type === 'reaction' || a.type === 'similar') return esc(d.address || '');
  return '';
}
function needsPulse(l: Lead): string {
  const cities: Record<string, number> = {}; const prices: number[] = []; const beds: Record<string, number> = {};
  let fav = 0; let hid = 0;
  for (const a of l.activity || []) {
    const d = (a.detail || {}) as Record<string, unknown>;
    if (d.city) cities[esc(d.city)] = (cities[esc(d.city)] || 0) + 1;
    if (typeof d.price === 'number') prices.push(d.price);
    if (d.beds) beds[esc(d.beds)] = (beds[esc(d.beds)] || 0) + 1;
  }
  const likes: string[] = []; const dislikes: string[] = [];
  for (const [k, r] of Object.entries(l.reactions || {})) { if (r.fav) { fav++; likes.push(k); } if (r.hide) { hid++; dislikes.push(k); } }
  const topCity = Object.entries(cities).sort((a, b) => b[1] - a[1])[0];
  const bed = Object.entries(beds).sort((a, b) => b[1] - a[1])[0];
  return `Needs Pulse (computed fresh from this visitor's own activity, agent-only): top area ${topCity ? `${topCity[0]} (${topCity[1]} views)` : '—'} · viewed price range ${prices.length ? `$${Math.min(...prices).toLocaleString()} – $${Math.max(...prices).toLocaleString()}` : '—'} · beds ${bed ? bed[0] + '+' : '—'} · favorites ${fav} · hidden ${hid} · Likes (listing key only — live MLS details fetched when opened): ${likes.length ? likes.join(', ') : 'none'} · Dislikes (listing key only): ${dislikes.length ? dislikes.join(', ') : 'none'}`;
}

function OwnerOnlyNote({ label }: { label: string }) {
  return (
    <section>
      <h2>{label}</h2>
      <p className="subNote">Owner only — you are signed in as an agent. This area is reserved for the brokerage owner (the first account created at back-end setup). Lead detail, lead export, Configuration and MCP Admin are owner-only; agents keep the lead list, chats, CMS, landing pages, open houses, onboarding and campaigns.</p>
    </section>
  );
}

// Reporting dashboard (queue round 5): read-only counts computed in the
// browser from the leads payload CrmTab already loaded — no new endpoint,
// no new tracking. Owner payloads carry savedSearches/chats/attribution
// per lead; the agent payload strips those fields server-side (lead
// detail is owner-only), so those counts say so instead of showing a
// misleading zero.
function countBy(leads: Lead[], key: (l: Lead) => string): Array<[string, number]> {
  const m = new Map<string, number>();
  for (const l of leads) { const k = key(l) || '(not recorded)'; m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
function weekStartLabel(iso?: string): string {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '(no date)';
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
  return `Week of ${monday.toISOString().slice(0, 10)}`;
}
function CountList({ title, rows }: { title: string; rows: Array<[string, number]> }) {
  return (
    <div className="reportBlock">
      <h4>{title}</h4>
      {rows.length === 0 ? <p className="subNote">None yet.</p> : (
        <ul className="reportCounts">{rows.map(([k, n]) => <li key={k}><span>{k}</span><strong>{n}</strong></li>)}</ul>
      )}
    </div>
  );
}
function ReportingDashboard({ leads, isOwner }: { leads: Lead[]; isOwner: boolean }) {
  const weeks = countBy(leads, (l) => weekStartLabel(l.registeredAt))
    .sort((a, b) => b[0].localeCompare(a[0]));
  const savedCount = leads.reduce((n, l) => n + (l.savedSearches || []).length, 0);
  const chatCount = leads.reduce((n, l) => n + (l.chats || []).length, 0);
  return (
    <div className="card"><div className="cbody">
      <h3>Reporting</h3>
      <p className="subNote">Counts from the {leads.length} lead{leads.length === 1 ? '' : 's'} already loaded below — read-only, computed in your browser.</p>
      <div className="reportGrid">
        <CountList title="Leads by source (first-touch UTM source)" rows={isOwner ? countBy(leads, (l) => l.firstTouchAttribution?.utm_source || 'Direct / not recorded') : []} />
        <CountList title="Leads by method" rows={countBy(leads, (l) => l.method || '')} />
        <CountList title="Leads by assigned agent" rows={countBy(leads, (l) => l.assignedAgent ? l.assignedAgent.name : 'Unassigned')} />
        <CountList title="Hot leads" rows={[['Hot', leads.filter((l) => l.hot).length], ['Hot & unreviewed', leads.filter((l) => l.hotNew).length], ['Not hot', leads.filter((l) => !l.hot).length]]} />
        <CountList title="Registrations by week (latest 12)" rows={weeks.slice(0, 12)} />
        <div className="reportBlock">
          <h4>Saved searches &amp; chats</h4>
          {isOwner ? (
            <ul className="reportCounts">
              <li><span>Saved searches (all leads)</span><strong>{savedCount}</strong></li>
              <li><span>Live chats (all leads)</span><strong>{chatCount}</strong></li>
            </ul>
          ) : <p className="subNote">Owner-only — saved searches and chats are not included in the agent lead list.</p>}
          {!isOwner && <p className="subNote">Source counts are likewise owner-only (first-touch attribution is lead detail).</p>}
          {weeks.length > 12 && <p className="subNote">Showing the latest 12 of {weeks.length} registration weeks.</p>}
        </div>
      </div>
    </div></div>
  );
}
// Single-lead print/export (queue round 5): browser print (Save as PDF)
// of just this lead card. Print CSS isolates .printTarget; closed
// timeline/chat <details> are opened for the printout and restored after.
function printLead(id: string) {
  const el = document.querySelector<HTMLElement>(`[data-print-lead="${CSS.escape(id)}"]`);
  if (!el) return;
  const closed = Array.from(el.querySelectorAll<HTMLDetailsElement>('details:not([open])'));
  closed.forEach((d) => { d.open = true; });
  el.classList.add('printTarget');
  document.body.classList.add('printingLead');
  const cleanup = () => {
    el.classList.remove('printTarget');
    document.body.classList.remove('printingLead');
    closed.forEach((d) => { d.open = false; });
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  window.print();
}

function CrmTab({ isOwner }: { isOwner: boolean }) {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [err, setErr] = useState('');
  const [hotOnly, setHotOnly] = useState(false);
  const [leadQuery, setLeadQuery] = useState('');
  const [agentFilter, setAgentFilter] = useState('');
  const [methodFilter, setMethodFilter] = useState('');
  const [timelineType, setTimelineType] = useState<Record<string, string>>({});
  const [noteDraft, setNoteDraft] = useState<Record<string, string>>({});
  const [bf, setBf] = useState({ city: '', price: '', beds: '', baths: '' });
  const [bfOut, setBfOut] = useState('');
  const [msg, setMsg] = useState('');
  const [roster, setRoster] = useState<Array<{ name: string; email: string; areas?: string[] }>>([]);
  const load = async () => {
    const { status, data } = await aj<{ leads: Lead[]; distributionRoster?: Array<{ name: string; email: string; areas?: string[] }> }>('/admin/api/leads');
    if (status !== 200) { setErr('Leads unavailable — sign in again.'); return; }
    setLeads(data.leads || []);
    setRoster(data.distributionRoster || []);
  };
  const claim = async (leadId: string, agentEmail: string) => {
    if (!agentEmail) return;
    const { status, data } = await post<{ ok: boolean; error?: string }>(`/admin/api/leads/${encodeURIComponent(leadId)}/claim`, { agentEmail });
    setMsg(status === 200 && data.ok ? 'Lead claimed from the pond.' : `✗ ${data.error || 'Claim failed.'}`);
    if (status === 200) load();
  };
  const reassign = async (leadId: string, agentEmail: string) => {
    if (!agentEmail) return;
    const { status, data } = await post<{ ok: boolean; error?: string; notificationPending?: boolean }>(`/admin/api/leads/${encodeURIComponent(leadId)}/assign`, { agentEmail });
    setMsg(status === 200 && data.ok
      ? `Lead reassigned.${data.notificationPending ? ' Assignment notification pending (email off or SMTP not configured).' : ''}`
      : `✗ ${data.error || 'Reassignment failed.'}`);
    if (status === 200) load();
  };
  const addNote = async (leadId: string) => {
    const text = (noteDraft[leadId] || '').trim();
    if (!text) return;
    const { status, data } = await post<{ ok: boolean; error?: string }>(`/admin/api/leads/${encodeURIComponent(leadId)}/notes`, { text });
    if (status === 200 && data.ok) { setNoteDraft((m) => ({ ...m, [leadId]: '' })); setMsg('Note added.'); load(); }
    else setMsg(`✗ ${data.error || 'Could not add the note.'}`);
  };
  useEffect(() => { load(); }, []);
  const hot = leads.filter((l) => l.hot);
  // Client-side CRM search/filter (queue 4): text matches name/email/phone
  // (phone also digit-only, so 5615550155 finds 561-555-0155); agent filter
  // covers assigned agents seen on leads plus the roster, plus Unassigned;
  // source/method options come from the leads themselves. No server call.
  const agentOptions = Array.from(new Map([
    ...roster.map((a) => [a.email, a.name] as const),
    ...leads.filter((l) => l.assignedAgent).map((l) => [l.assignedAgent!.email, l.assignedAgent!.name] as const),
  ]).entries()).sort((a, b) => a[1].localeCompare(b[1]));
  const methodOptions = Array.from(new Set(leads.map((l) => (l.method || '').trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b));
  const q = leadQuery.trim().toLowerCase();
  const qDigits = q.replace(/\D/g, '');
  const shown = leads.filter((l) => {
    if (hotOnly && !l.hot) return false;
    if (agentFilter === '__unassigned' && l.assignedAgent) return false;
    if (agentFilter && agentFilter !== '__unassigned' && l.assignedAgent?.email !== agentFilter) return false;
    if (methodFilter && (l.method || '') !== methodFilter) return false;
    if (!q) return true;
    const hay = `${l.name || ''} ${l.email || ''} ${l.phone || ''}`.toLowerCase();
    return hay.includes(q) || (!!qDigits && (l.phone || '').replace(/\D/g, '').includes(qDigits));
  });
  const filtersActive = !!(q || agentFilter || methodFilter || hotOnly);
  const runBestFit = async () => {
    setBfOut('Searching…');
    const q = new URLSearchParams({ city: bf.city, price: bf.price, beds: bf.beds, baths: bf.baths });
    const { status, data } = await aj<{ matches: Array<{ name: string; email: string; phone: string; hot: boolean; score: number; reasons: string[] }> }>(`/admin/api/best-fit?${q}`);
    if (status === 403) { setBfOut('Best-Fit lead detail is owner-only.'); return; }
    if (status !== 200 || !data.matches) { setBfOut('Could not run Best-Fit — sign in again and retry.'); return; }
    setBfOut(data.matches.length ? data.matches.map((m) => `${m.name || '(no name)'} — fit ${m.score} · ${m.email} ${m.phone}${m.hot ? ' 🔥' : ''} — ${m.reasons.join(' · ')}`).join('\n') : 'No database leads match that property yet.');
  };
  const [resetLinks, setResetLinks] = useState<Record<string, string>>({});
  const issueReset = async (id: string) => {
    const { status, data } = await post<{ url?: string; error?: string }>(`/admin/api/leads/${encodeURIComponent(id)}/portal-reset`, {});
    if (status === 200 && data.url) setResetLinks((m) => ({ ...m, [id]: data.url || '' }));
    else setMsg(data.error || 'The reset link could not be created. Please sign in again and retry.');
  };
  const markSeen = async (id: string) => {
    const { status } = await post(`/admin/api/leads/${encodeURIComponent(id)}/seen`, {});
    if (status === 200) { setLeads((xs) => xs.map((l) => (l.id === id ? { ...l, hotNew: false } : l))); setMsg('Marked reviewed.'); }
  };
  return (
    <section>
      <h2>Leads CRM {hot.length > 0 && <span>🔥 {hot.length} hot lead{hot.length === 1 ? '' : 's'}</span>}</h2>
      {!isOwner && <p className="subNote">Signed in as an agent: this is the lead list only. Full lead detail (activity timeline, chats, saved searches, inquiries) and lead export are owner-only.</p>}
      <ReportingDashboard leads={leads} isOwner={isOwner} />
      <div>
        <label>Search leads <input type="search" value={leadQuery} onChange={(e) => setLeadQuery(e.target.value)} placeholder="Name, email, or phone" /></label>{' '}
        <label>Assigned agent <select value={agentFilter} onChange={(e) => setAgentFilter(e.target.value)}>
          <option value="">All agents</option>
          <option value="__unassigned">Unassigned</option>
          {agentOptions.map(([email, name]) => <option key={email} value={email}>{name} — {email}</option>)}
        </select></label>{' '}
        <label>Source / method <select value={methodFilter} onChange={(e) => setMethodFilter(e.target.value)}>
          <option value="">All sources</option>
          {methodOptions.map((m) => <option key={m} value={m}>{m}</option>)}
        </select></label>{' '}
        <label><input type="checkbox" checked={hotOnly} onChange={(e) => setHotOnly(e.target.checked)} /> 🔥 Hot leads only</label>{' '}
        {filtersActive && <button className="btn ghost" type="button" onClick={() => { setLeadQuery(''); setAgentFilter(''); setMethodFilter(''); setHotOnly(false); }}>Clear filters</button>}
        <p className="subNote" role="status">Showing {shown.length} of {leads.length} lead{leads.length === 1 ? '' : 's'}{filtersActive ? ' (filters active)' : ''}.</p>
      </div>
      {isOwner
        ? <p><a href={`/api/admin/export/crm.json${filtersActive ? `?ids=${encodeURIComponent(shown.map((l) => l.id).join(','))}` : ''}`}>Export {filtersActive ? 'filtered leads' : 'CRM'} (JSON)</a> · <a href={`/api/admin/export/crm.csv${filtersActive ? `?ids=${encodeURIComponent(shown.map((l) => l.id).join(','))}` : ''}`}>Export {filtersActive ? 'filtered leads' : 'CRM'} (CSV)</a> · <a href="/api/admin/export/crm.json?new=1">New leads only (JSON)</a> · <a href="/api/admin/export/crm.json?changed=1">New or active since last export (JSON)</a> · <a href="/api/admin/export/crm.json?anonymous=1">Everything, including visitors who haven't registered (JSON)</a> — agent sign-in required; exports stamp the exported leads.</p>
        : <p className="subNote">Lead export is owner-only.</p>}
      {isOwner && (() => { const groups = new Map<string, Lead[]>(); for (const l of leads) { const digits = (l.phone || '').replace(/\D/g, ''); const key = digits.length >= 7 ? 'phone ' + digits.slice(-10) : l.email ? 'email ' + l.email.trim().toLowerCase() : ''; if (!key) continue; groups.set(key, [...(groups.get(key) || []), l]); } const dupes = Array.from(groups.entries()).filter(([, g]) => g.length > 1); return <details><summary>Duplicate-lead report ({dupes.length} group{dupes.length === 1 ? '' : 's'}, read-only)</summary>{dupes.length === 0 ? <p className="subNote">No leads share a phone number or email address.</p> : dupes.map(([key, g]) => <p key={key} className="subNote">{key}: {g.map((l) => `${l.name || '(no name)'} (${(l.registeredAt || '').slice(0, 10)})`).join(' · ')}</p>)}</details>; })()}
      {isOwner ? (
      <div className="card"><div className="cbody">
        <h3>Best-Fit Leads</h3>
        <p className="subNote">Type a property and get the database leads searching for that type — fit score from saved searches, favorites, and hot-lead status. A ranking of recorded intent, never a prediction.</p>
        <label>City <input value={bf.city} onChange={(e) => setBf({ ...bf, city: e.target.value })} placeholder="Delray Beach" /></label>{' '}
        <label>Price <input type="number" value={bf.price} onChange={(e) => setBf({ ...bf, price: e.target.value })} placeholder="500000" /></label>{' '}
        <label>Beds <input type="number" value={bf.beds} onChange={(e) => setBf({ ...bf, beds: e.target.value })} placeholder="3" /></label>{' '}
        <label>Baths <input type="number" value={bf.baths} onChange={(e) => setBf({ ...bf, baths: e.target.value })} placeholder="2" /></label>{' '}
        <button className="btn" type="button" onClick={runBestFit}>Find best-fit leads</button>
        {bfOut && <pre style={{ whiteSpace: 'pre-wrap' }}>{bfOut}</pre>}
      </div></div>
      ) : <p className="subNote">Best-Fit lead detail is owner-only.</p>}
      {err && <p className="subNote">{err}</p>}
      {msg && <p className="subNote">{msg}</p>}
      {shown.length === 0 ? <p className="subNote">{leads.length === 0 ? 'No leads yet.' : 'No leads match the current search/filters.'}</p> : shown.map((l) => (
        <article key={l.id} className="card" data-print-lead={l.id}><div className="cbody">
          <div><strong>{l.name || '(no name)'}</strong>{l.hot && ' 🔥 HOT'}{l.hotNew && ' NEW'}{(l.tags || []).map((t) => ` [${t}]`)} · {l.method || ''} · {(l.registeredAt || '').slice(0, 10)}
            {l.hotNew && <button className="btn ghost" type="button" onClick={() => markSeen(l.id)}>✓ Mark reviewed</button>}
            {isOwner && <button className="btn ghost printBtn" type="button" onClick={() => printLead(l.id)}>Print / save PDF</button>}</div>
          <div>{l.email || ''}{l.phone ? ` · ${l.phone}` : ''}</div>
          <div>Assigned agent: <strong>{l.assignedAgent ? `${l.assignedAgent.name} (${l.assignedAgent.method || 'assigned'})` : 'Unassigned'}</strong>
            {isOwner && roster.length > 0 && (
              <> {' '}<label>Reassign <select aria-label={`Reassign ${l.name || 'lead'}`} value={l.assignedAgent?.email || ''} onChange={(e) => reassign(l.id, e.target.value)}>
                <option value="">Choose agent…</option>
                {l.assignedAgent && !roster.some((a) => a.email === l.assignedAgent?.email) && <option value={l.assignedAgent.email}>{l.assignedAgent.name} (not in active roster)</option>}
                {roster.map((a) => <option key={a.email} value={a.email}>{a.name} — {a.email}</option>)}
              </select></label></>
            )}
            {isOwner && roster.length === 0 && <span className="meta"> (add agents in Configuration → Lead distribution roster to reassign)</span>}
            {!l.assignedAgent && roster.length > 0 && (
              <> {' '}<span className="meta">Pond — unassigned.</span> <label>Claim for <select aria-label={`Claim ${l.name || 'lead'}`} defaultValue="" onChange={(e) => claim(l.id, e.target.value)}>
                <option value="">Choose agent…</option>
                {roster.map((a) => <option key={a.email} value={a.email}>{a.name} — {a.email}</option>)}
              </select></label></>
            )}
          </div>
          {l.ownHomeAddress && <div>🏠 Owns a home: {l.ownHomeAddress}</div>}
          {l.firstTouchAttribution && <div className="meta">First touch: {Object.entries(l.firstTouchAttribution).filter(([k]) => k !== 'at').map(([k, v]) => `${k}=${v}`).join(' · ')}</div>}
          {l.qualification && <div>📋 Qualified: <strong>{l.qualification.intent || '—'}</strong>{l.qualification.timeline ? ` · ${l.qualification.timeline}` : ''}</div>}
          {l.firstTouch && <div className="meta">First touch: {l.firstTouch.status}{l.firstTouch.at ? ` · ${l.firstTouch.at.slice(0, 16).replace('T', ' ')}` : ''}</div>}
          {l.hot && <div style={{ color: '#c8102e', fontWeight: 600 }}>{(l.hotReasons || []).join(' · ')}</div>}
          {(l.savedSearches || []).length > 0 && <div className="meta">Saved searches ({(l.savedSearches || []).length})</div>}
          {(l.savedSearches || []).map((s) => <div key={s.id}>🔔 Saved search{s.name ? ` “${s.name}”` : ''}: {[s.criteria.city || s.criteria.zip || 'Anywhere', s.criteria.subdivision, s.criteria.minPrice ? `$${Number(s.criteria.minPrice).toLocaleString()}+` : '', s.criteria.maxPrice ? `up to $${Number(s.criteria.maxPrice).toLocaleString()}` : '', s.criteria.beds ? `${s.criteria.beds}+ bd` : '', s.criteria.baths ? `${s.criteria.baths}+ ba` : ''].filter(Boolean).join(' · ')} — alerts {s.unsubscribed ? 'UNSUBSCRIBED' : s.frequency}</div>)}
          <div className="meta">{needsPulse(l)}</div>
          <div className="meta">Visitor Path: searches, guide views, listings viewed, similar-home clicks, saved searches, inquiries and chat requests, in timestamp order — see timeline below.</div>
          <details><summary>Activity timeline ({(l.activity || []).length})</summary>
            {(l.activity || []).length > 0 && <label>Show <select aria-label={`Filter timeline for ${l.name || 'lead'}`} value={timelineType[l.id] || ''} onChange={(e) => setTimelineType((m) => ({ ...m, [l.id]: e.target.value }))}><option value="">All activity types</option>{Array.from(new Set((l.activity || []).map((a) => a.type))).sort().map((t) => <option key={t} value={t}>{t} ({(l.activity || []).filter((a) => a.type === t).length})</option>)}</select></label>}
            {(l.activity || []).filter((a) => !timelineType[l.id] || a.type === timelineType[l.id]).map((a, i) => <div key={i}><span className="meta">{a.ts.slice(0, 16).replace('T', ' ')}</span> · <strong>{a.type}</strong> {describeActivity(a)}</div>)}
            {(l.activity || []).length === 0 && <div>No activity yet.</div>}
            {(l.activity || []).length > 0 && timelineType[l.id] && (l.activity || []).filter((a) => a.type === timelineType[l.id]).length === 0 && <div>No activity of this type.</div>}
          </details>
          {(l.chats || []).map((c) => (
            <details key={c.id}><summary>💬 Live chat — {c.status} · {(c.createdAt || '').slice(0, 16).replace('T', ' ')} ({(c.messages || []).length} messages)</summary>
              {(c.messages || []).map((m, i) => <div key={i}><strong>{m.from === 'agent' ? 'Agent' : m.from === 'assistant' ? '🤖 Marina' : m.from === 'visitor' ? (l.name || 'Visitor') : 'System'}</strong>: {m.text}</div>)}
            </details>
          ))}
          {(l.inquiries || []).map((q, i) => <div key={i}>✉ {inquiryLine(q)}</div>)}
          {(l.otherContacts || []).length > 0 && <div className="meta">Also gave: {(l.otherContacts || []).map((o) => [o.name, o.email, o.phone].filter(Boolean).join(' · ') + (o.via ? ` (${o.via})` : '')).join('; ')}</div>}
          {isOwner && l.portalAccount && <div className="meta">Portal account: {l.portalAccount.email}{l.portalAccount.lastSignInAt ? ` · last sign-in ${l.portalAccount.lastSignInAt.slice(0, 10)}` : ''}{' '}
            <button className="btn ghost" type="button" onClick={() => issueReset(l.id)}>Create password reset link</button>
            {resetLinks[l.id] && <div role="status">Good for 24 hours, one use. Confirm who you're talking to before you send it: <input readOnly aria-label="Password reset link" value={resetLinks[l.id]} onFocus={(e) => e.currentTarget.select()} size={60} /></div>}</div>}
          {isOwner && (
            <details><summary>📝 Notes ({(l.notes || []).length})</summary>
              {(l.notes || []).length === 0 && <div className="subNote">No notes yet.</div>}
              {(l.notes || []).map((n, i) => <div key={i}><span className="meta">{String(n.at).slice(0, 16).replace('T', ' ')} · {n.actor} ({n.role})</span><div style={{ whiteSpace: 'pre-wrap' }}>{n.text}</div></div>)}
              <div>
                <label>Add a note <textarea rows={2} maxLength={2000} value={noteDraft[l.id] || ''} onChange={(e) => setNoteDraft((m) => ({ ...m, [l.id]: e.target.value }))} placeholder="Call outcome, preferences, next step…" /></label>{' '}
                <button className="btn" type="button" disabled={!(noteDraft[l.id] || '').trim()} onClick={() => addNote(l.id)}>Add note</button>
                <span className="meta"> {(noteDraft[l.id] || '').length}/2000 · owner-only, append-only</span>
              </div>
            </details>
          )}
        </div></article>
      ))}
    </section>
  );
}

interface ChatSummary { id: string; name?: string; phone?: string; status: string; agentUnread?: number; messageCount: number; ageMinutes?: number; lastMessage?: { from: string; text: string; at: string } | null }
interface ChatThread extends ChatSummary { messages: Array<{ from: string; text: string; at: string }> }
function ChatTab() {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [open, setOpen] = useState<ChatThread | null>(null);
  const [reply, setReply] = useState('');
  const [note, setNote] = useState('');
  const load = async () => {
    const { status, data } = await aj<{ chats: ChatSummary[] }>('/api/admin/chats');
    if (status === 200) setChats(data.chats || []);
  };
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, []);
  const openChat = async (id: string) => {
    const { status, data } = await aj<{ chat: ChatThread }>(`/api/admin/chats/${encodeURIComponent(id)}`);
    if (status === 200) setOpen(data.chat);
  };
  const sendReply = async () => {
    if (!reply.trim() || !open) return;
    const { status } = await post(`/api/admin/chats/${encodeURIComponent(open.id)}/reply`, { text: reply.trim() });
    if (status === 200) { setReply(''); openChat(open.id); } else setNote('Reply failed — the chat may be closed.');
  };
  const closeChat = async () => {
    if (!open) return;
    const { status } = await post(`/api/admin/chats/${encodeURIComponent(open.id)}/close`, {});
    if (status === 200) { setNote('Chat closed.'); openChat(open.id); load(); }
  };
  const unread = chats.filter((c) => c.status !== 'closed').reduce((n, c) => n + (c.agentUnread || 0), 0);
  if (open) {
    const closed = open.status === 'closed';
    return (
      <section>
        <button className="btn ghost" type="button" onClick={() => { setOpen(null); load(); }}>← All conversations</button>
        <h2>{open.name || 'Website visitor'}{open.phone ? ` · ${open.phone}` : ''} — {open.status}</h2>
        <div>{open.messages.map((m, i) => <div key={i}><strong>{m.from === 'agent' ? 'You' : m.from === 'assistant' ? '🤖 Marina' : m.from === 'visitor' ? (open.name || 'Visitor') : 'System'}</strong>: {m.text} <span className="meta">{(m.at || '').slice(11, 16)}</span></div>)}</div>
        <label>Reply <input value={reply} disabled={closed} onChange={(e) => setReply(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') sendReply(); }} placeholder="Type your reply…" /></label>{' '}
        <button className="btn" type="button" disabled={closed} onClick={sendReply}>Send</button>{' '}
        <button className="btn ghost" type="button" disabled={closed} onClick={closeChat}>Close chat</button>
        {note && <p className="subNote">{note}</p>}
        {closed && <p className="subNote">This chat is closed.</p>}
      </section>
    );
  }
  return (
    <section>
      <h2>Live Chat{unread > 0 && ` (${unread} new)`}</h2>
      {chats.length === 0 ? <p className="subNote">No live chats yet. When a visitor picks “Chat with an agent now”, the conversation appears here.</p> : chats.map((c) => (
        <button key={c.id} type="button" className="card" style={{ textAlign: 'left', cursor: 'pointer', width: '100%' }} onClick={() => openChat(c.id)}>
          <div className="cbody">
            <div><strong>{c.name || 'Website visitor'}</strong> · {c.status}{c.agentUnread ? ` · ${c.agentUnread} new` : ''}</div>
            <div className="meta">{c.phone || ''} · {(c.ageMinutes ?? 0) < 1 ? 'just now' : (c.ageMinutes ?? 0) < 60 ? `${c.ageMinutes}m ago` : `${Math.floor((c.ageMinutes ?? 0) / 60)}h ago`} · {c.messageCount} msg</div>
            <div>{c.lastMessage ? `${c.lastMessage.from === 'agent' ? 'You: ' : c.lastMessage.from === 'visitor' ? 'Visitor: ' : ''}${c.lastMessage.text}` : ''}</div>
          </div>
        </button>
      ))}
    </section>
  );
}

// ---- CMS: draft/approve pages (the vanilla editor's model: edit in place,
// save the whole store back; new content defaults to draft) ----
interface Faq { q: string; a: string }
const faqToText = (faq?: Faq[]) => (faq || []).map((f) => `Q: ${f.q}\nA: ${f.a}`).join('\n\n');
const textToFaq = (t: string): Faq[] => {
  const out: Faq[] = [];
  for (const block of t.split(/\n\s*\n/)) {
    const m = block.match(/Q:\s*([\s\S]*?)\nA:\s*([\s\S]*)/);
    if (m) out.push({ q: m[1].trim(), a: m[2].trim() });
  }
  return out;
};
interface CmsData {
  pages: Record<string, { title?: string; bodyHtml?: string; body?: string; description?: string; heroHeadline?: string; heroSub?: string; welcomeHtml?: string }>;
  communities: Array<{ slug: string; name: string; published?: boolean; intro?: string; overview?: string; faq?: Faq[]; subdivisions: Array<{ slug: string; name: string; published?: boolean; full?: boolean; intro?: string; overview?: string; hoaUrl?: string; faq?: Faq[] }> }>;
  pillPages: Array<{ slug: string; title?: string; label?: string; published?: boolean; intro?: string; overview?: string; faq?: Faq[] }>;
  blogPosts: Array<{ id?: string; slug: string; title?: string; category?: string; date?: string; body?: string; published?: boolean }>;
  blogCategories: string[];
}
type EditTarget =
  | { kind: 'page'; key: string }
  | { kind: 'city'; ci: number }
  | { kind: 'sub'; ci: number; si: number }
  | { kind: 'pill'; pi: number }
  | { kind: 'blog'; bi: number };
function CmsTab() {
  const [cms, setCms] = useState<CmsData | null>(null);
  const [err, setErr] = useState('');
  const [edit, setEdit] = useState<EditTarget | null>(null);
  const [msg, setMsg] = useState('');
  const [blogCats, setBlogCats] = useState('');
  const [staticStatus, setStaticStatus] = useState<{ pages?: number; guides?: number; generatedAt?: string; ms?: number; dir?: string } | null>(null);
  const [rebuilding, setRebuilding] = useState(false);
  const loadStatic = async () => { const { status, data } = await aj<{ pages: number; guides: number; generatedAt: string; ms: number; dir: string }>('/admin/api/static-pages'); if (status === 200) setStaticStatus(data); };
  const load = async () => {
    const { status, data } = await aj<CmsData>('/admin/api/pages');
    if (status !== 200) { setErr('CMS data unavailable — sign in again.'); return; }
    setCms(data); setBlogCats((data.blogCategories || []).join(', '));
  };
  useEffect(() => { load(); loadStatic(); }, []);
  const save = async () => {
    if (!cms) return;
    const { status } = await post('/admin/api/pages', { pages: cms.pages, communities: cms.communities, pillPages: cms.pillPages, blogPosts: cms.blogPosts, blogCategories: cms.blogCategories });
    setMsg(status === 200 ? 'Saved — static HTML pages rebuilt, live on the site now.' : 'Save failed.');
    if (status === 200) { load(); loadStatic(); }
  };
  if (!cms) return <section><h2>CMS — Page Map</h2>{err ? <p className="subNote">{err}</p> : <p>Loading…</p>}</section>;
  const subCount = cms.communities.reduce((n, c) => n + (c.subdivisions || []).length, 0);
  const up = <T,>(fn: (c: CmsData) => T) => setCms((prev) => { if (!prev) return prev; const next = JSON.parse(JSON.stringify(prev)) as CmsData; fn(next); return next; });
  const editForm = () => {
    if (!edit) return null;
    if (edit.kind === 'page') {
      const p = cms.pages[edit.key] || {};
      // One copy for visitors and Google. These fields
      // drive the live page and its static file together, so what you
      // save here is what both show. Identity placeholders come from
      // Configuration, and data-cms-slot divs position the working forms.
      const placeholderNote = <p className="subNote">This copy drives the live page and the static file Google reads — there's no second version in the code. {'{{phone}}'}, {'{{shortName}}'}, {'{{brokerageName}}'}, {'{{brokerName}}'}, {'{{licenceLine}}'}, {'{{yearsExperience}}'}, and {'{{siteHost}}'} fill in from Configuration, so change those once there rather than typing them here. A div with data-cms-slot positions a working form; move it if you like, and the form still appears at the end if you delete it.</p>;
      if (edit.key === 'home') return (<div>{placeholderNote}<label>Hero headline <input value={p.heroHeadline || ''} onChange={(e) => up((c) => { c.pages[edit.key].heroHeadline = e.target.value; })} /></label><label>Hero sub-headline <textarea rows={3} value={p.heroSub || ''} onChange={(e) => up((c) => { c.pages[edit.key].heroSub = e.target.value; })} /></label><label>Welcome section (HTML) <textarea rows={16} value={p.welcomeHtml || ''} onChange={(e) => up((c) => { c.pages[edit.key].welcomeHtml = e.target.value; })} /></label></div>);
      return (<div>{placeholderNote}<label>Title <input value={p.title || ''} onChange={(e) => up((c) => { c.pages[edit.key].title = e.target.value; })} /></label><label>Search description <textarea rows={3} value={p.description || ''} onChange={(e) => up((c) => { c.pages[edit.key].description = e.target.value; })} placeholder="One or two complete sentences. Blank uses the opening of the body." /></label><label>Body (HTML) <textarea rows={16} value={p.bodyHtml || ''} onChange={(e) => up((c) => { c.pages[edit.key].bodyHtml = e.target.value; })} /></label></div>);
    }
    if (edit.kind === 'city') {
      const c = cms.communities[edit.ci];
      return (<div><label>Published <select value={c.published === false ? 'false' : 'true'} onChange={(e) => up((x) => { x.communities[edit.ci].published = e.target.value === 'true'; })}><option value="true">Published</option><option value="false">Unpublished</option></select></label><label>Card summary (cards and Marina only — not shown at top of guide) <textarea rows={6} value={c.intro || ''} onChange={(e) => up((x) => { x.communities[edit.ci].intro = e.target.value; })} /></label><label>Guide answer under “What is it like?” (complete, standalone) <textarea rows={12} value={c.overview || ''} onChange={(e) => up((x) => { x.communities[edit.ci].overview = e.target.value; })} /></label><label>FAQ (Q: … / A: … blocks, blank line between) <textarea rows={10} defaultValue={faqToText(c.faq)} onBlur={(e) => up((x) => { x.communities[edit.ci].faq = textToFaq(e.target.value); })} /></label><p className="subNote">Frozen city guides: do not rewrite intro/overview/FAQ text without the owner's explicit direction.</p></div>);
    }
    if (edit.kind === 'sub') {
      const s = cms.communities[edit.ci].subdivisions[edit.si];
      return (<div><label>Published <select value={s.published === false ? 'false' : 'true'} onChange={(e) => up((x) => { x.communities[edit.ci].subdivisions[edit.si].published = e.target.value === 'true'; })}><option value="true">Published</option><option value="false">Unpublished</option></select></label><label>Card summary (cards and Marina only — not shown at top of guide) <textarea rows={8} value={s.intro || ''} onChange={(e) => up((x) => { x.communities[edit.ci].subdivisions[edit.si].intro = e.target.value; })} /></label><label>Guide answer under “What is it like?” (complete, standalone) <textarea rows={10} value={s.overview || ''} onChange={(e) => up((x) => { x.communities[edit.ci].subdivisions[edit.si].overview = e.target.value; })} /></label><label>Official HOA / community website URL (only where one exists) <input value={s.hoaUrl || ''} onChange={(e) => up((x) => { x.communities[edit.ci].subdivisions[edit.si].hoaUrl = e.target.value.trim(); })} /></label><label>FAQ (Q:/A: blocks) <textarea rows={10} defaultValue={faqToText(s.faq)} onBlur={(e) => up((x) => { x.communities[edit.ci].subdivisions[edit.si].faq = textToFaq(e.target.value); })} /></label></div>);
    }
    if (edit.kind === 'pill') {
      const pg = cms.pillPages[edit.pi];
      return (<div><label>Published <select value={pg.published === false ? 'false' : 'true'} onChange={(e) => up((x) => { x.pillPages[edit.pi].published = e.target.value === 'true'; })}><option value="true">Published</option><option value="false">Unpublished</option></select></label><label>Title <input value={pg.title || ''} onChange={(e) => up((x) => { x.pillPages[edit.pi].title = e.target.value; })} /></label><label>Pill label <input value={pg.label || ''} onChange={(e) => up((x) => { x.pillPages[edit.pi].label = e.target.value; })} /></label><label>Card summary (cards and Marina only — not shown at top of guide) <textarea rows={6} value={pg.intro || ''} onChange={(e) => up((x) => { x.pillPages[edit.pi].intro = e.target.value; })} /></label><label>Guide answer under “What is it like?” (complete, standalone) <textarea rows={10} value={pg.overview || ''} onChange={(e) => up((x) => { x.pillPages[edit.pi].overview = e.target.value; })} /></label><label>FAQ <textarea rows={8} defaultValue={faqToText(pg.faq)} onBlur={(e) => up((x) => { x.pillPages[edit.pi].faq = textToFaq(e.target.value); })} /></label></div>);
    }
    const p = cms.blogPosts[edit.bi];
    return (<div><label>Published <select value={p.published === false ? 'false' : 'true'} onChange={(e) => up((x) => { x.blogPosts[edit.bi].published = e.target.value === 'true'; })}><option value="true">Published</option><option value="false">Draft</option></select></label><label>Title <input value={p.title || ''} onChange={(e) => up((x) => { x.blogPosts[edit.bi].title = e.target.value; })} /></label><label>Slug <input value={p.slug || ''} onChange={(e) => up((x) => { x.blogPosts[edit.bi].slug = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, ''); })} /></label><label>Category <select value={p.category || ''} onChange={(e) => up((x) => { x.blogPosts[edit.bi].category = e.target.value; })}>{(cms.blogCategories || []).map((c) => <option key={c}>{c}</option>)}</select></label><label>Date <input value={p.date || ''} onChange={(e) => up((x) => { x.blogPosts[edit.bi].date = e.target.value.trim(); })} /></label><label>Body (general information only, never a listing). Start a line with ## for a heading or - for a list item; write links as [words](/page/buying). <textarea rows={14} value={p.body || ''} onChange={(e) => up((x) => { x.blogPosts[edit.bi].body = e.target.value; })} /></label></div>);
  };
  const newBlog = () => {
    const post = { id: `blog-${Date.now()}`, slug: `new-post-${Date.now()}`, title: 'New blog post', category: (cms.blogCategories || [])[0] || 'General', date: new Date().toISOString().slice(0, 10), body: '', published: false };
    setCms((prev) => prev ? { ...prev, blogPosts: [...prev.blogPosts, post] } : prev);
    setEdit({ kind: 'blog', bi: cms.blogPosts.length });
  };
  return (
    <section>
      <h2>CMS — Page Map</h2>
      <p><strong>{Object.keys(cms.pages).length} main pages · {cms.communities.length} cities · {subCount} subdivisions · {cms.pillPages.length} pill pages · {cms.blogPosts.length} blog posts</strong></p>
      <div className="card"><div className="cbody">
        <h3>Static HTML pages</h3>
        <p className="subNote">Every guide, directory, market and content page is its own real HTML file on the server, so Google and AI crawlers read the full text without JavaScript. Saving any edit above rebuilds the files automatically, and the server rebuilds them itself on startup if they're missing or out of date. This button forces a full rebuild whenever you want to see it happen.</p>
        {staticStatus ? <p><strong>{staticStatus.pages ?? '—'} static pages</strong>{staticStatus.guides ? ` (${staticStatus.guides} guides)` : ''}{staticStatus.generatedAt ? ` · last built ${new Date(staticStatus.generatedAt).toLocaleString()}` : ''}{staticStatus.ms ? ` · took ${(staticStatus.ms / 1000).toFixed(1)}s` : ''}</p> : <p className="subNote">Checking static page status…</p>}
        <button className="btn" type="button" disabled={rebuilding} onClick={async () => { setRebuilding(true); const { status, data } = await post('/admin/api/static-pages/rebuild', {}); setRebuilding(false); if (status === 200) { setStaticStatus(data as typeof staticStatus); setMsg(`Static pages rebuilt — ${(data as { pages?: number }).pages ?? ''} files.`); } else setMsg('Rebuild failed — check the server log.'); }}>{rebuilding ? 'Rebuilding…' : 'Rebuild all static pages'}</button>
      </div></div>
      <h3>Main Pages</h3>
      {Object.entries(cms.pages).map(([k, p]) => <div key={k}><span>{p.title || k}</span> <a className="btn ghost" href={k === 'home' ? '/' : `/page/${k}`} target="_blank" rel="noreferrer">View live page ↗</a> <button className="btn ghost" type="button" onClick={() => setEdit({ kind: 'page', key: k })}>Edit</button></div>)}
      <h3>Blog Posts</h3>
      <p className="subNote">General information only — never listings, never a feed. Posts stay a draft until Published is set here. Categories live in the store, not in code.</p>
      <label>Blog categories (comma-separated) <input value={blogCats} onChange={(e) => setBlogCats(e.target.value)} /></label>{' '}
      <button className="btn ghost" type="button" onClick={async () => { const cats = blogCats.split(',').map((x) => x.trim()).filter(Boolean); if (!cats.length) { setMsg('Enter at least one category.'); return; } const { status } = await post('/admin/api/pages', { blogCategories: cats }); setMsg(status === 200 ? 'Categories saved.' : 'Save failed.'); if (status === 200) load(); }}>Save categories</button>
      {cms.blogPosts.length === 0 ? <p className="subNote">No articles yet.</p> : cms.blogPosts.map((p, i) => <div key={p.slug}><span>{p.title || p.slug} ({p.category || ''} · {p.date || ''})</span> <span>{p.published === false ? 'Draft' : 'Published'}</span> <a className="btn ghost" href={`/blog/${encodeURIComponent(p.slug)}`} target="_blank" rel="noreferrer">View live page ↗</a> <button className="btn ghost" type="button" onClick={() => setEdit({ kind: 'blog', bi: i })}>Edit</button></div>)}
      <button className="btn" type="button" onClick={newBlog}>New blog post</button>
      <h3>Cities &amp; Subdivisions</h3>
      {cms.communities.map((c, ci) => (
        <div key={c.slug}>
          <div><strong>{c.name}</strong> <span>{c.published === false ? 'Unpublished' : 'Published'}</span> <a className="btn ghost" href={`/community/${c.slug}`} target="_blank" rel="noreferrer">View live page ↗</a> <button className="btn ghost" type="button" onClick={() => setEdit({ kind: 'city', ci })}>Edit</button></div>
          {(c.subdivisions || []).map((s, si) => <div key={s.slug} style={{ marginLeft: 16 }}><span>{s.name}</span> <span>{s.published === false ? 'Unpublished' : 'Published'}</span> <span>{s.full ? 'Full guide' : 'Placeholder'}</span> <a className="btn ghost" href={`/community/${c.slug}/${s.slug}`} target="_blank" rel="noreferrer">View live page ↗</a> <button className="btn ghost" type="button" onClick={() => setEdit({ kind: 'sub', ci, si })}>Edit</button></div>)}
        </div>
      ))}
      <h3>Popular Pill Pages</h3>
      {cms.pillPages.length === 0 ? <p className="subNote">No pill pages.</p> : cms.pillPages.map((pg, pi) => <div key={pg.slug}><span>{pg.title || pg.slug}</span> <span>{pg.published === false ? 'Unpublished' : 'Published'}</span> <button className="btn ghost" type="button" onClick={() => setEdit({ kind: 'pill', pi })}>Edit</button></div>)}
      {edit && (
        <div className="card"><div className="cbody">
          <h3>Edit</h3>{editForm()}
          <button className="btn" type="button" onClick={save}>Save changes</button>{' '}
          <button className="btn ghost" type="button" onClick={() => setEdit(null)}>Close editor</button>
          {msg && <p className="subNote">{msg}</p>}
        </div></div>
      )}
      {msg && !edit && <p className="subNote">{msg}</p>}
    </section>
  );
}

interface ConfigData {
  config: {
    smtp?: { host?: string; port?: number; encryption?: string; username?: string; fromName?: string; fromEmail?: string; replyTo?: string };
    email?: { defaultFrequency?: string; footer?: string; ownerAlertEmail?: string; smsGatewayEmail?: string };
    site?: { gateViews?: number; chatbot?: boolean; idxDisclaimer?: string; soldDisclaimer?: string; sampleMode?: boolean };
    social?: Record<string, string>;
    twilio?: { enabled?: boolean; accountSid?: string; fromNumber?: string; alertPhone?: string };
    features?: Partial<FeatureFlags>;
    distribution?: { agents?: Array<{ name: string; email: string; active: boolean; areas?: string[]; sources?: string[]; minPrice?: number; maxPrice?: number; dailyCap?: number; photoUrl?: string; bio?: string }>; pointer?: number; idleReassignHours?: number };
    crmWebhook?: { url?: string };
    analytics?: { metaPixelId?: string; googleTagId?: string };
    maps3d?: Record<string, never>;
    ai?: { enabled?: boolean; model?: string; baseUrl?: string };
    branding?: { navLogo?: string; shortName?: string; phone?: string; brokerageName?: string; licenceLine?: string; brokerName?: string; yearsExperience?: number; images?: Record<string, string> };
  };
  smtpPasswordSet?: boolean; twilioTokenSet?: boolean; aiKeySet?: boolean; aiKeyRequired?: boolean; crmWebhookSecretSet?: boolean;
  maps3dKeySet?: boolean; maps3dKeyFromEnv?: boolean;
  community3dCenters?: { cities: number; centers: number; file: string };
  sample?: { mode?: boolean; snapshotAt?: string | null; snapshotCount?: number };
  agentUsername?: string;
}
const SOCIAL_KEYS = ['facebook', 'instagram', 'x', 'youtube', 'linkedin', 'tiktok', 'pinterest', 'threads', 'google'];
const FEATURE_ROWS: Array<{ key: keyof FeatureFlags; label: string; note: string }> = [
  { key: 'emailNotifications', label: 'Email notifications', note: 'Off until SMTP is configured and tested. Contact/inquiry and hot-lead email paths wait; submissions still store in Leads.' },
  { key: 'savedSearchAlerts', label: 'Saved-search alerts', note: 'Off until SMTP and Email notifications are on and tested. Master switch for the alerts timer/send path.' },
  { key: 'campaigns', label: 'Campaigns', note: 'Off until sending is solved and tested. Drafts can be prepared; activation/scheduling are blocked.' },
  { key: 'smsAlerts', label: 'SMS alerts', note: 'Off until Twilio is configured and tested. Twilio must also be enabled below.' },
  { key: 'mcp', label: 'MCP', note: 'Off until MCP keys are generated and tested. Endpoint and key generation are blocked while off.' },
  { key: 'socialSignIn', label: 'Social sign-in', note: 'Off — Facebook/Google sign-in is not built. Name/email registration stays on.' },
  { key: 'blog', label: 'Blog', note: 'On — 60 seeded posts published. Turning it off hides Blog links and routes.' },
  { key: 'openHouses', label: 'Open Houses', note: 'Off while there is no public roster. Public page/RSVP hide; the admin Open Houses tab stays.' },
  { key: 'leadDistribution', label: 'Round-robin lead distribution', note: 'Off until the roster below is filled and tested. Area/price/source rules first, then round-robin; capped leads wait in the pond for claim.' },
  { key: 'crmWebhook', label: 'CRM webhook handoff', note: 'Off until the webhook URL below is set and tested. Posts new-lead/assignment/hot-lead/inquiry JSON (Zapier-compatible).' },
  { key: 'retargeting', label: 'Retargeting / analytics pixels', note: 'Off until Meta Pixel / Google tag IDs below are set. UTM first-touch is captured either way.' },
  { key: 'behavioralTriggers', label: 'Behavioral prompts', note: 'Off until tested. Exit-intent / time-on-site save-search prompt, frequency-capped.' },
  { key: 'agentPages', label: 'Agent profile pages', note: 'Off until roster photos/bios are filled. Pages come from the distribution roster; no invented bios.' },
  { key: 'registrationGate', label: 'Registration gate', note: 'On — registration after 2 free listing views.' },
  { key: 'portal', label: 'Portal', note: 'On — favorites, saved searches, viewed homes, and share links.' },
  { key: 'liveChat', label: 'Live chat', note: 'On — visitor live-chat endpoints and human entry point.' },
  { key: 'joyChat', label: 'Marina chat', note: 'On — structured pill choices only. Marina AI stays dormant regardless of this switch.' },
  { key: 'contactForm', label: 'Contact form', note: 'On — submissions store as leads/inquiries in the CRM.' },
  { key: 'sellerEstimate', label: 'Seller estimate', note: 'On — instant ballpark only; agent verification request stays available if this is off.' },
  { key: 'community3d', label: 'Community 3D view', note: 'Off until a restricted Google Maps browser key is set below and you have seen a real community render. The switch alone shows visitors nothing — the button needs the key and a sourced centre for that guide too. Google loads only when someone presses it.' },
  { key: 'marketDerivatives', label: 'Calculated market statistics', note: 'On — median list price and days on market, calculated honestly with the method on the page. BeachesMLS still has to confirm that its IDX agreement allows publishing statistics derived from listing data; turning this off leaves the listing counts and takes the medians down at once, no redeploy needed.' },
  { key: 'soldDisplay', label: 'Recently Sold display', note: 'Off by default until BeachesMLS confirms sold display in writing. A wiped store falls back to off, so a restart cannot turn it back on. When they confirm, turn this on here — sold page, sold API, links, and the listing-detail sold strip all return with no redeploy.' },
];
interface RosterRow { name: string; email: string; active: boolean; areas: string; sources: string; minPrice: string; maxPrice: string; dailyCap: string; photoUrl: string; bio: string }
function StorageCard() {
  const [d, setD] = useState<{ dataDir: string; persistentEnv: boolean; storeBytes: number; backups: Array<{ name: string; bytes: number }>; note: string } | null>(null);
  const [msg, setMsg] = useState('');
  const load = () => { aj<typeof d>('/admin/api/config/storage').then(({ status, data }) => { if (status === 200) setD(data); }).catch(() => {}); };
  useEffect(load, []);
  if (!d) return null;
  return (<div className="card"><div className="cbody"><h3>Storage &amp; backups</h3>
    <p className="subNote" role={d.persistentEnv ? undefined : 'alert'}>{d.note}</p>
    <p className="subNote">Data folder: <code>{d.dataDir}</code> · store {(d.storeBytes / 1024).toFixed(0)} KB · {d.backups.length} recent backup{d.backups.length === 1 ? '' : 's'} kept automatically (every 15 minutes of activity, newest 20).</p>
    {d.backups.length > 0 && <p className="subNote">Newest: <code>{d.backups[d.backups.length - 1].name}</code></p>}
    <button className="btn ghost" type="button" onClick={async () => { const { data } = await post<{ ok: boolean; backup?: string; error?: string }>('/admin/api/config/storage/backup', {}); setMsg(data.ok ? `✓ Backup taken: ${data.backup}` : `✗ ${data.error || 'Backup failed'}`); load(); }}>Take a backup now</button>
    {msg && <p className="subNote" role="status">{msg}</p>}
  </div></div>);
}
function ConfigTab() {
  const [d, setD] = useState<ConfigData | null>(null);
  const [msg, setMsg] = useState('');
  const [form, setForm] = useState<Record<string, string>>({});
  const [cp, setCp] = useState({ current: '', next: '' });
  const [twTestTo, setTwTestTo] = useState('');
  const [features, setFeatures] = useState<FeatureFlags>(DEFAULT_FEATURES);
  const [switchQuery, setSwitchQuery] = useState('');
  const [roster, setRoster] = useState<RosterRow[]>([]);
  const [distributionPointer, setDistributionPointer] = useState(0);
  const [changeLog, setChangeLog] = useState<Array<{ at: string; actor: string; role: string; changes: Array<{ path: string; from?: unknown; to?: unknown; secretChanged?: boolean }> }>>([]);
  const [logQuery, setLogQuery] = useState('');
  const [logActor, setLogActor] = useState('');
  const load = async () => {
    const { status, data } = await aj<ConfigData>('/admin/api/config');
    if (status !== 200) return;
    const logRes = await aj<{ entries?: typeof changeLog }>('/admin/api/config/change-log');
    if (logRes.status === 200) setChangeLog(logRes.data.entries || []);
    setD(data);
    const c = data.config || {};
    setFeatures(normalizeFeatures(c.features));
    setRoster((c.distribution?.agents || []).map((a) => ({ name: a.name || '', email: a.email || '', active: a.active !== false, areas: (a.areas || []).join(', '), sources: (a.sources || []).join(', '), minPrice: a.minPrice ? String(a.minPrice) : '', maxPrice: a.maxPrice ? String(a.maxPrice) : '', dailyCap: a.dailyCap ? String(a.dailyCap) : '', photoUrl: a.photoUrl || '', bio: a.bio || '' })));
    setDistributionPointer(c.distribution?.pointer || 0);
    setForm({
      smtpHost: c.smtp?.host || '', smtpPort: String(c.smtp?.port || 587), smtpEnc: c.smtp?.encryption || 'starttls',
      smtpUser: c.smtp?.username || '', smtpFromName: c.smtp?.fromName || '', smtpFromEmail: c.smtp?.fromEmail || '', smtpReplyTo: c.smtp?.replyTo || '',
      emailFreq: c.email?.defaultFrequency || 'Daily', emailFooter: c.email?.footer || '', ownerAlertEmail: c.email?.ownerAlertEmail || '', smsGatewayEmail: c.email?.smsGatewayEmail || '',
      siteGate: String(c.site?.gateViews ?? 2), siteChat: String(c.site?.chatbot !== false), siteDisclaimer: c.site?.idxDisclaimer || '', soldDisclaimer: c.site?.soldDisclaimer || '', sampleMode: String(!!c.site?.sampleMode),
      twEnabled: String(!!c.twilio?.enabled), twSid: c.twilio?.accountSid || '', twFrom: c.twilio?.fromNumber || '', twAlert: c.twilio?.alertPhone || '',
      idleHours: c.distribution?.idleReassignHours ? String(c.distribution.idleReassignHours) : '',
      webhookUrl: c.crmWebhook?.url || '', metaPixelId: c.analytics?.metaPixelId || '', googleTagId: c.analytics?.googleTagId || '',
      aiModel: c.ai?.model || '', aiBase: c.ai?.baseUrl || '',
      brandShort: c.branding?.shortName || '', brandPhone: c.branding?.phone || '', brandBrokerage: c.branding?.brokerageName || '', brandLicence: c.branding?.licenceLine || '', brandBroker: c.branding?.brokerName || '', brandYears: c.branding?.yearsExperience ? String(c.branding.yearsExperience) : '',
      ...Object.fromEntries(SOCIAL_KEYS.map((k) => [`soc_${k}`, c.social?.[k] || ''])),
    });
  };
  useEffect(() => { load(); }, []);
  if (!d) return <section><h2>Configuration</h2><p>Loading…</p></section>;
  const f = (k: string) => form[k] || '';
  const set = (k: string, v: string) => setForm((prev) => ({ ...prev, [k]: v }));
  const save = async () => {
    const badRoster = roster.find((a) => !a.name.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email.trim()));
    if (badRoster) { setMsg('✗ Every distribution-roster agent needs a name and a valid email before saving.'); return; }
    const social = Object.fromEntries(SOCIAL_KEYS.map((k) => [k, (form[`soc_${k}`] || '').trim()]));
    const { status } = await post('/admin/api/config', {
      smtp: { host: f('smtpHost'), port: Number(f('smtpPort')) || 587, encryption: f('smtpEnc'), username: f('smtpUser'), password: form.smtpPass || '', fromName: f('smtpFromName'), fromEmail: f('smtpFromEmail'), replyTo: f('smtpReplyTo') },
      email: { defaultFrequency: f('emailFreq'), footer: f('emailFooter'), ownerAlertEmail: f('ownerAlertEmail'), smsGatewayEmail: f('smsGatewayEmail') },
      site: { gateViews: Number(f('siteGate')) || 2, chatbot: f('siteChat') === 'true', idxDisclaimer: f('siteDisclaimer'), soldDisclaimer: f('soldDisclaimer'), sampleMode: f('sampleMode') === 'true' },
      social,
      twilio: { enabled: f('twEnabled') === 'true', accountSid: f('twSid').trim(), authToken: form.twToken || '', fromNumber: f('twFrom').trim(), alertPhone: f('twAlert').trim() },
      features,
      distribution: { idleReassignHours: Number(f('idleHours')) || 0, agents: roster.map((a) => ({ name: a.name.trim(), email: a.email.trim(), active: a.active, areas: a.areas.split(',').map((x) => x.trim()).filter(Boolean), sources: a.sources.split(',').map((x) => x.trim()).filter(Boolean), minPrice: Number(a.minPrice) || 0, maxPrice: Number(a.maxPrice) || 0, dailyCap: Number(a.dailyCap) || 0, photoUrl: a.photoUrl.trim(), bio: a.bio.trim() })) },
      crmWebhook: { url: f('webhookUrl').trim(), secret: form.webhookSecret || '' },
      analytics: { metaPixelId: f('metaPixelId').trim(), googleTagId: f('googleTagId').trim() },
      // AI search is NOT re-enabled from here: the owner's no-AI rule (Oct 27, until
      // he lifts it) keeps Marina's AI layer dormant. The model/base
      // fields below are saved only if already set; the enabled flag is
      // never flipped on by this panel.
      ai: { apiKey: form.aiKey || '', model: f('aiModel').trim(), baseUrl: f('aiBase').trim() },
      maps3d: { apiKey: (form.maps3dKey || '').trim(), clear: form.maps3dClear === 'true' },
      branding: { shortName: f('brandShort'), phone: f('brandPhone'), brokerageName: f('brandBrokerage'), licenceLine: f('brandLicence'), brokerName: f('brandBroker'), yearsExperience: Number(f('brandYears')) || 0 },
    });
    setMsg(status === 200 ? 'Saved.' : 'Save failed.');
    if (status === 200) { setForm((prev) => ({ ...prev, smtpPass: '', twToken: '', aiKey: '', webhookSecret: '', maps3dKey: '', maps3dClear: '' })); load(); }
  };
  const readFile = (file: File | undefined): Promise<string> => new Promise((resolve, reject) => {
    if (!file) return reject(new Error('Choose a file first.'));
    const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(new Error('Could not read that file.')); r.readAsDataURL(file);
  });
  const upload = async (file: File | undefined, kind: string, slot: string) => {
    try { const dataUrl = await readFile(file); const { status, data } = await post<{ ok: boolean; url?: string; error?: string }>('/admin/api/branding/upload', { kind, slot, dataUrl }); setMsg(status === 200 && data.ok ? `✓ Updated — ${data.url}` : `✗ ${data.error || 'Upload failed'}`); if (status === 200) load(); }
    catch (e) { setMsg(`✗ ${(e as Error).message}`); }
  };
  return (
    <section>
      <h2>Configuration</h2>
      <p className="subNote">Signed in as {d.agentUsername || ''}. Passwords, tokens, and API keys are stored on the server only and never shown here — leave a field blank to keep the stored value.</p>
      <div className="card"><div className="cbody"><h3>Feature switches</h3>
        <p className="subNote">Anything broken or unconfigured stays off until it is solved and tested. Changes apply when you save configuration. Marina AI has no switch here and stays dormant.</p>
        <label>Search switches <input type="search" value={switchQuery} onChange={(e) => setSwitchQuery(e.target.value)} placeholder="Label or key, e.g. blog" /></label>
        {(() => { const sq = switchQuery.trim().toLowerCase(); const rows = FEATURE_ROWS.filter((row) => !sq || row.label.toLowerCase().includes(sq) || row.key.toLowerCase().includes(sq)); return (<>
        <p className="subNote" role="status">Showing {rows.length} of {FEATURE_ROWS.length} switches{sq ? ' (search active — hidden switches keep their current setting)' : ''}.</p>
        {rows.length === 0 && <p className="subNote">No switches match that search.</p>}
        {rows.map((row) => (
          <div key={row.key} className="featureSwitchRow">
            <label><input type="checkbox" checked={features[row.key]} onChange={(e) => { const on = e.target.checked; const warn: Partial<Record<keyof FeatureFlags, string>> = { emailNotifications: 'Turn on Email notifications? Prerequisite: SMTP host/from address configured below and a test email received. Real lead/hot-lead emails will send after you save.', savedSearchAlerts: 'Turn on Saved-search alerts? Prerequisites: SMTP configured/tested AND Email notifications on. Alert emails will send on schedule after you save.', smsAlerts: 'Turn on SMS alerts? Prerequisite: Twilio configured, enabled below, and a test text received. Real texts may send after you save.', leadDistribution: 'Turn on round-robin lead distribution? Prerequisite: roster below filled with active agents and tested. New leads will auto-assign after you save.' }; if (on && warn[row.key] && !window.confirm(warn[row.key])) return; setFeatures((prev) => ({ ...prev, [row.key]: on })); }} /> <strong>{row.label}</strong> — {features[row.key] ? 'On' : 'Off'}</label>
            <div className="subNote">{row.note}</div>
          </div>
        ))}
        </>); })()}
      </div></div>
      <div className="card"><div className="cbody"><h3>Lead distribution roster</h3>
        <p className="subNote">Used only when Round-robin lead distribution is on above. Area keywords are optional city names (comma-separated): an area match wins first; otherwise the next active agent in round-robin order gets the lead. The pointer advances only on round-robin picks. Deactivate an agent instead of deleting them. Current pointer index: {distributionPointer}.</p>
        {roster.length === 0 && <p className="subNote">No agents yet — add the first agent below. Nothing is auto-assigned while the roster is empty.</p>}
        {roster.map((a, i) => (
          <div key={i} className="rosterRow">
            <label>Name <input value={a.name} onChange={(e) => setRoster((rows) => rows.map((r, j) => j === i ? { ...r, name: e.target.value } : r))} /></label>{' '}
            <label>Email <input type="email" value={a.email} onChange={(e) => setRoster((rows) => rows.map((r, j) => j === i ? { ...r, email: e.target.value } : r))} /></label>{' '}
            <label>Areas <input value={a.areas} placeholder="Delray Beach, Boynton Beach" onChange={(e) => setRoster((rows) => rows.map((r, j) => j === i ? { ...r, areas: e.target.value } : r))} /></label>{' '}
            <label><input type="checkbox" checked={a.active} onChange={(e) => setRoster((rows) => rows.map((r, j) => j === i ? { ...r, active: e.target.checked } : r))} /> Active</label>
            <label>Sources <input value={a.sources} placeholder="Registration, Showing request" onChange={(e) => setRoster((rows) => rows.map((r, j) => j === i ? { ...r, sources: e.target.value } : r))} /></label>{' '}
            <label>Min price <input type="number" value={a.minPrice} onChange={(e) => setRoster((rows) => rows.map((r, j) => j === i ? { ...r, minPrice: e.target.value } : r))} /></label>{' '}
            <label>Max price <input type="number" value={a.maxPrice} onChange={(e) => setRoster((rows) => rows.map((r, j) => j === i ? { ...r, maxPrice: e.target.value } : r))} /></label>{' '}
            <label>Daily cap <input type="number" value={a.dailyCap} placeholder="0 = none" onChange={(e) => setRoster((rows) => rows.map((r, j) => j === i ? { ...r, dailyCap: e.target.value } : r))} /></label>{' '}
            <label>Photo URL <input value={a.photoUrl} onChange={(e) => setRoster((rows) => rows.map((r, j) => j === i ? { ...r, photoUrl: e.target.value } : r))} /></label>{' '}
            <label>Bio <input value={a.bio} onChange={(e) => setRoster((rows) => rows.map((r, j) => j === i ? { ...r, bio: e.target.value } : r))} /></label>
          </div>
        ))}
        <label>Idle reassignment after (hours, blank/0 = off) <input type="number" value={f('idleHours')} onChange={(e) => set('idleHours', e.target.value)} /></label>
        <p className="subNote">Routing v2: price-range and source rules filter who is eligible; daily caps send extra leads to the pond for claim; idle reassignment moves untouched assigned leads to the next eligible agent. Empty fields keep v1 behavior.</p>
        <button className="btn ghost" type="button" onClick={() => setRoster((rows) => [...rows, { name: '', email: '', active: true, areas: '', sources: '', minPrice: '', maxPrice: '', dailyCap: '', photoUrl: '', bio: '' }])}>Add agent</button>
      </div></div>
      <div className="card"><div className="cbody"><h3>CRM webhook &amp; retargeting</h3>
        <p className="subNote">CRM webhook (switch above): POSTs JSON {'{event, at, source, lead, assignedAgent, firstTouch, timeline}'} on new_lead, lead_assigned, hot_lead, and inquiry — Zapier-compatible (Catch Hook). Optional secret is sent as the X-Second-Shore-Secret header; leave blank to keep the stored secret.</p>
        <label>Webhook URL <input value={f('webhookUrl')} placeholder="https://hooks.zapier.com/…" onChange={(e) => set('webhookUrl', e.target.value)} /></label>{' '}
        <label>Webhook secret <input type="password" value={form.webhookSecret || ''} onChange={(e) => set('webhookSecret', e.target.value)} /></label>
        <p className="subNote">{d.crmWebhookSecretSet ? 'A secret is stored — leave blank to keep it.' : 'No secret stored yet.'}</p>
        <label>Meta Pixel ID <input value={f('metaPixelId')} onChange={(e) => set('metaPixelId', e.target.value)} /></label>{' '}
        <label>Google tag ID <input value={f('googleTagId')} placeholder="G-…" onChange={(e) => set('googleTagId', e.target.value)} /></label>
        <p className="subNote">Pixels load only when Retargeting is on and an ID is set. PageView on load, Lead on registration.</p>
      </div></div>
      <div className="card"><div className="cbody"><h3>Community 3D (Google Maps)</h3>
        <p className="subNote">The opt-in “See [community] in 3D” button on subdivision guides. It needs three things: the Community 3D switch above, a Google Maps browser key here (or in the server's <code>GOOGLE_MAPS_3D_API_KEY</code> environment variable, which wins and survives a store wipe), and a sourced centre for that guide. Missing any one of them, visitors see today's guide exactly.</p>
        <p className="subNote">{d.community3dCenters && d.community3dCenters.centers > 0
          ? `${d.community3dCenters.centers} guide${d.community3dCenters.centers === 1 ? '' : 's'} in ${d.community3dCenters.cities} cit${d.community3dCenters.cities === 1 ? 'y' : 'ies'} currently ${d.community3dCenters.centers === 1 ? 'has' : 'have'} a usable centre in ${d.community3dCenters.file}. Guides without one simply don't offer 3D — extending coverage is a data change, not a code change.`
          : `No usable centres yet in ${d.community3dCenters?.file || 'community-3d-centers.json'}, so no guide can offer 3D even with a key.`}</p>
        <label>Google Maps browser key <input type="password" autoComplete="off" value={form.maps3dKey || ''} onChange={(e) => set('maps3dKey', e.target.value)} /></label>
        <p className="subNote">{d.maps3dKeyFromEnv
          ? 'A key is set in the server environment, so it is the one in use. Anything stored here waits behind it.'
          : d.maps3dKeySet ? 'A key is stored — leave blank to keep it.' : 'No key stored yet.'} A browser key is visible in page source by design; the website restriction, the API restriction (Maps JavaScript API and Map Tiles API only), quota caps, and a budget alert in Google Cloud are what protect it. It is never shown here again and never written to the change log.</p>
        {d.maps3dKeySet && <label><input type="checkbox" checked={form.maps3dClear === 'true'} onChange={(e) => set('maps3dClear', e.target.checked ? 'true' : '')} /> Remove the stored key when I save</label>}
        <p className="subNote">Turning the switch on bills nobody by itself. Google counts a 3D load when a visitor presses the button, so cost follows interest instead of traffic — but set the quota caps before you turn it on, not after.</p>
      </div></div>
      <StorageCard />
      <div className="card"><div className="cbody"><h3>SMTP Outbound</h3>
        <label>SMTP host <input value={f('smtpHost')} onChange={(e) => set('smtpHost', e.target.value)} /></label>{' '}
        <label>Port <input type="number" value={f('smtpPort')} onChange={(e) => set('smtpPort', e.target.value)} /></label>{' '}
        <label>Encryption <select value={f('smtpEnc')} onChange={(e) => set('smtpEnc', e.target.value)}><option value="ssl">SSL</option><option value="starttls">STARTTLS</option><option value="none">None</option></select></label>{' '}
        <label>Username <input value={f('smtpUser')} onChange={(e) => set('smtpUser', e.target.value)} /></label>{' '}
        <label>Password <input type="password" value={form.smtpPass || ''} onChange={(e) => set('smtpPass', e.target.value)} /></label>
        <p className="subNote">{d.smtpPasswordSet ? 'A password is stored — leave blank to keep it.' : 'No password stored yet.'}</p>
        <label>From name <input value={f('smtpFromName')} onChange={(e) => set('smtpFromName', e.target.value)} /></label>{' '}
        <label>From email <input value={f('smtpFromEmail')} onChange={(e) => set('smtpFromEmail', e.target.value)} /></label>{' '}
        <label>Reply-To <input value={f('smtpReplyTo')} onChange={(e) => set('smtpReplyTo', e.target.value)} /></label>{' '}
        <button className="btn" type="button" onClick={async () => { const { data } = await post<{ ok: boolean; sentTo?: string; error?: string }>('/admin/api/config/test-email', {}); setMsg(data.ok ? `✓ Sent to ${data.sentTo} — check that inbox.` : `✗ ${data.error || 'Send failed'}`); }}>✉ Send test email</button>
      </div></div>
      <div className="card"><div className="cbody"><h3>Email &amp; alert defaults</h3>
        <label>Default alert frequency <select value={f('emailFreq')} onChange={(e) => set('emailFreq', e.target.value)}><option>Daily</option><option>Weekly</option><option>Off</option></select></label>{' '}
        <label>Alert email footer <input value={f('emailFooter')} onChange={(e) => set('emailFooter', e.target.value)} /></label>{' '}
        <label>Owner alert email (hot-lead alerts) <input type="email" value={f('ownerAlertEmail')} onChange={(e) => set('ownerAlertEmail', e.target.value)} /></label>{' '}
        <label>SMS gateway email (optional) <input type="email" value={f('smsGatewayEmail')} onChange={(e) => set('smsGatewayEmail', e.target.value)} /></label>
      </div></div>
      <div className="card"><div className="cbody"><h3>Site settings</h3>
        <label>Free property views before registration <input type="number" min={0} max={20} value={f('siteGate')} onChange={(e) => set('siteGate', e.target.value)} /></label>{' '}
        <label>Chatbot <select value={f('siteChat')} onChange={(e) => set('siteChat', e.target.value)}><option value="true">On</option><option value="false">Off</option></select></label>{' '}
        <label>IDX disclaimer <textarea rows={3} value={f('siteDisclaimer')} onChange={(e) => set('siteDisclaimer', e.target.value)} /></label>
        <label>Recently Sold note (blank = built-in factual note) <textarea rows={2} value={f('soldDisclaimer')} onChange={(e) => set('soldDisclaimer', e.target.value)} /></label>
        <p className="subNote">BeachesMLS still needs to confirm the sold display. It stays off until they confirm in writing. Then turn on “Recently Sold display” in the switches above — the page, its data, and the sold strip on listings all return without a redeploy.</p>
      </div></div>
      <div className="card"><div className="cbody"><h3>Social links</h3>
        {SOCIAL_KEYS.map((k) => <span key={k}><label>{k[0].toUpperCase() + k.slice(1)} <input value={f(`soc_${k}`)} onChange={(e) => set(`soc_${k}`, e.target.value)} /></label>{' '}</span>)}
        <p className="subNote">Every network without a real URL stays “#” — never guess a social URL.</p>
      </div></div>
      <div className="card"><div className="cbody"><h3>Texting (Twilio)</h3>
        <label>Twilio texting <select value={f('twEnabled')} onChange={(e) => set('twEnabled', e.target.value)}><option value="false">Off</option><option value="true">On</option></select></label>{' '}
        <label>Account SID <input value={f('twSid')} onChange={(e) => set('twSid', e.target.value)} placeholder="AC…" /></label>{' '}
        <label>Auth token <input type="password" value={form.twToken || ''} onChange={(e) => set('twToken', e.target.value)} /></label>
        <p className="subNote">{d.twilioTokenSet ? 'A token is stored — leave blank to keep it.' : 'No token stored yet.'} When Twilio is on and fully configured, hot-lead alerts also go out as texts; if on but not configured, alerts honestly stay “pending”.</p>
        <label>From number <input value={f('twFrom')} onChange={(e) => set('twFrom', e.target.value)} placeholder="+15615550100" /></label>{' '}
        <label>Alert phone <input value={f('twAlert')} onChange={(e) => set('twAlert', e.target.value)} placeholder="+15615550155" /></label>{' '}
        <label>Send a test text to <input value={twTestTo} onChange={(e) => setTwTestTo(e.target.value)} placeholder="+1…" /></label>{' '}
        <button className="btn" type="button" onClick={async () => { const { data } = await post<{ ok: boolean; sentTo?: string; error?: string }>('/admin/api/config/test-text', { to: twTestTo.trim() }); setMsg(data.ok ? `✓ Test text sent to ${data.sentTo}.` : `✗ ${data.error || 'Send failed — save the Twilio settings first.'}`); }}>💬 Send test text</button>
      </div></div>
      <div className="card"><div className="cbody"><h3>Marina AI (Meta Model API) — DORMANT by owner rule</h3>
        <p className="subNote">No AI at this time, unless the owner turns it on. This panel does not switch AI search on. Search and Marina use structured pills / form choices only. The fields below only preserve an already-saved model/base URL; the connection test is a connection test only and does not enable search AI.</p>
        <label>Model <input value={f('aiModel')} onChange={(e) => set('aiModel', e.target.value)} placeholder="(provider default)" /></label>{' '}
        <label>API key <input type="password" value={form.aiKey || ''} onChange={(e) => set('aiKey', e.target.value)} /></label>{' '}
        <label>API base URL <input value={f('aiBase')} onChange={(e) => set('aiBase', e.target.value)} placeholder="https://api.meta.ai/v1" /></label>
        <p className="subNote">{d.aiKeySet ? 'A key is stored — leave blank to keep it.' : 'No API key stored yet.'}{d.aiKeyRequired ? ' ⚠ Secret key is required — Marina AI is switched on but no API key is saved.' : ''}</p>
        <button className="btn" type="button" onClick={async () => { const { data } = await post<{ ok: boolean; model?: string; reply?: string; error?: string }>('/admin/api/config/test-ai', {}); setMsg(data.ok ? `✓ Connected (${data.model || 'model'}): “${data.reply || ''}”` : `✗ ${data.error || 'Test failed'}`); }}>✨ Test AI connection</button>
      </div></div>
      <div className="card"><div className="cbody"><h3>Branding &amp; images</h3>
        <p className="subNote">These values fill every placeholder in the site's copy, including the privacy policy and terms, so the phone, licence line, and years of experience each have one home. Years of experience needs your answer: the site said 20+ everywhere a visitor looked and "over 30" in the copy Google indexed, so it now says 20 everywhere until you settle what the number counts.</p>
        <label>Short name <input value={f('brandShort')} onChange={(e) => set('brandShort', e.target.value)} /></label>{' '}
        <label>Brokerage name <input value={f('brandBrokerage')} onChange={(e) => set('brandBrokerage', e.target.value)} /></label>{' '}
        <label>Broker name <input value={f('brandBroker')} onChange={(e) => set('brandBroker', e.target.value)} /></label>{' '}
        <label>Public phone <input value={f('brandPhone')} onChange={(e) => set('brandPhone', e.target.value)} /></label>{' '}
        <label>Licence line <input value={f('brandLicence')} onChange={(e) => set('brandLicence', e.target.value)} /></label>{' '}
        <label>Years of experience <input type="number" min="1" max="80" value={f('brandYears')} onChange={(e) => set('brandYears', e.target.value)} /></label>
        <p>Nav logo: <img src={d.config.branding?.navLogo || '/assets/logo-small.png'} alt="Nav logo preview" style={{ maxHeight: 52, maxWidth: 220, objectFit: 'contain', background: '#0c3a42', padding: 8 }} /></p>
        <label>Upload nav logo <input type="file" accept="image/*" onChange={(e) => upload(e.target.files?.[0], 'logo', '')} /></label>{' '}
        <button className="btn ghost" type="button" onClick={async () => { await post('/admin/api/branding/reset', { target: 'logo' }); load(); setMsg('✓ Nav logo reset to the stock chip.'); }}>Reset to stock logo</button>
        <p>Hero: <img src={d.config.branding?.images?.hero || '/assets/hero-second-shore.webp'} alt="Hero preview" style={{ width: 180, height: 100, objectFit: 'cover' }} /></p>
        <label>Upload hero image <input type="file" accept="image/*" onChange={(e) => upload(e.target.files?.[0], 'image', 'hero')} /></label>{' '}
        <button className="btn ghost" type="button" onClick={async () => { await post('/admin/api/branding/set', { images: { hero: '/assets/hero-second-shore.webp' } }); load(); setMsg('✓ Hero set to the starter gallery image.'); }}>Use starter gallery image</button>{' '}
        <button className="btn ghost" type="button" onClick={async () => { await post('/admin/api/branding/reset', { target: 'hero' }); load(); setMsg('✓ Hero image reset.'); }}>Reset</button>
      </div></div>
      <div className="card"><div className="cbody"><h3>Sample listings mode</h3>
        <label>Serve feeds from the stored snapshot <select value={f('sampleMode')} onChange={(e) => set('sampleMode', e.target.value)}><option value="false">Off — live BeachesMLS feed</option><option value="true">On — sample snapshot</option></select></label>
        <p className="subNote">{d.sample?.snapshotAt ? `${d.sample.snapshotCount} listings · captured ${String(d.sample.snapshotAt).slice(0, 16).replace('T', ' ')}` : 'No snapshot captured yet.'} For builds and audits, so verification never hammers the MLS feed. The delivered site ships OFF (live feed). “Refresh snapshot” makes ONE page-sized live pull (24 listings) and stores it.</p>
        <button className="btn" type="button" onClick={async () => { const { data } = await post<{ ok: boolean; count?: number; error?: string }>('/admin/api/sample/refresh', {}); setMsg(data.ok ? `✓ Snapshot saved: ${data.count} listings.` : `✗ ${data.error || 'Refresh failed'}`); if (data.ok) load(); }}>↻ Refresh snapshot now</button>
      </div></div>
      <div className="card"><div className="cbody"><h3>Back-end password</h3>
        <label>Current password <input type="password" value={cp.current} onChange={(e) => setCp({ ...cp, current: e.target.value })} /></label>{' '}
        <label>New password (8+ characters) <input type="password" value={cp.next} onChange={(e) => setCp({ ...cp, next: e.target.value })} /></label>{' '}
        <button className="btn" type="button" onClick={async () => { const { status, data } = await post<{ ok: boolean; error?: string }>('/admin/api/change-password', { currentPassword: cp.current, newPassword: cp.next }); setMsg(status === 200 && data.ok ? '✓ Password changed.' : `✗ ${data.error || 'Change failed'}`); if (status === 200) setCp({ current: '', next: '' }); }}>Change password</button>
      </div></div>
      <div className="card"><div className="cbody"><h3>Configuration change log</h3>
        <p className="subNote">Owner-only, newest first (latest 200). Secret values are never recorded — only that a secret changed.</p>
        {changeLog.length === 0 && <p className="subNote">No configuration changes logged yet.</p>}
        {changeLog.length > 0 && (() => {
          const lq = logQuery.trim().toLowerCase();
          const actorCounts = new Map<string, number>();
          for (const e of changeLog) actorCounts.set(e.actor || '(unknown)', (actorCounts.get(e.actor || '(unknown)') || 0) + 1);
          const shownLog = changeLog.filter((e) => {
            if (logActor && (e.actor || '(unknown)') !== logActor) return false;
            if (!lq) return true;
            const hay = [e.at, e.actor, e.role, ...e.changes.flatMap((ch) => [ch.path, ch.secretChanged ? 'secret changed' : '', JSON.stringify(ch.from) ?? '', JSON.stringify(ch.to) ?? ''])].join(' ').toLowerCase();
            return hay.includes(lq);
          });
          const logFiltersActive = !!(lq || logActor);
          return (<>
            <div>
              <label>Search change log <input type="search" value={logQuery} onChange={(e) => setLogQuery(e.target.value)} placeholder="Actor, setting path, or value" /></label>{' '}
              <label>Actor <select value={logActor} onChange={(e) => setLogActor(e.target.value)}>
                <option value="">All actors</option>
                {Array.from(actorCounts.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([actor, n]) => <option key={actor} value={actor}>{actor} ({n})</option>)}
              </select></label>{' '}
              {logFiltersActive && <button className="btn ghost" type="button" onClick={() => { setLogQuery(''); setLogActor(''); }}>Clear filters</button>}
              <p className="subNote" role="status">Showing {shownLog.length} of {changeLog.length} log entr{changeLog.length === 1 ? 'y' : 'ies'} ({shownLog.reduce((n, e) => n + e.changes.length, 0)} of {changeLog.reduce((n, e) => n + e.changes.length, 0)} changes){logFiltersActive ? ' (filters active)' : ''}.</p>
            </div>
            {shownLog.length === 0 && <p className="subNote">No log entries match the current search/filters.</p>}
            {shownLog.map((e, i) => (
              <div key={i} className="featureSwitchRow">
                <div><strong>{String(e.at).slice(0, 16).replace('T', ' ')}</strong> · {e.actor} ({e.role})</div>
                {e.changes.map((ch, j) => <div key={j} className="subNote">{ch.path}: {ch.secretChanged ? 'secret changed (value not recorded)' : `${JSON.stringify(ch.from)} → ${JSON.stringify(ch.to)}`}</div>)}
              </div>
            ))}
          </>);
        })()}
      </div></div>
      <button className="btn" type="button" onClick={save}>Save configuration</button>
      {msg && <p className="subNote">{msg}</p>}
    </section>
  );
}

interface McpStatus { writeSet?: boolean; readSet?: boolean; storedWriteSet?: boolean; storedReadSet?: boolean; envWriteSet?: boolean; envReadSet?: boolean; adminAllowed?: boolean; featureEnabled?: boolean }
function McpTab() {
  const [st, setSt] = useState<McpStatus | null>(null);
  const [keyOut, setKeyOut] = useState('');
  const [msg, setMsg] = useState('');
  const load = async () => { const { status, data } = await aj<McpStatus>('/admin/api/mcp/status'); if (status === 200) setSt(data); };
  useEffect(() => { load(); }, []);
  const gen = async (scope: string) => {
    const { status, data } = await post<{ key?: string; error?: string }>('/admin/api/mcp/generate', { scope });
    if (status !== 200 || !data.key) { setMsg(`✗ ${data.error || 'Generate failed'}`); return; }
    setKeyOut(data.key); setMsg(`✓ New ${scope} key generated — copy it now, it will not be shown again.`); load();
  };
  const revoke = async (scope: string) => {
    const { status, data } = await post<{ envStillSet?: boolean; error?: string }>('/admin/api/mcp/revoke', { scope });
    if (status !== 200) { setMsg(`✗ ${data.error || 'Revoke failed'}`); return; }
    setKeyOut(''); setMsg(`✓ Generated ${scope} key revoked.${data.envStillSet ? ' An .env key for this scope still works.' : ''}`); load();
  };
  return (
    <section>
      <h2>MCP Admin</h2>
      <p className="subNote">MCP is the package's content-write channel: POST /mcp, JSON-RPC, Bearer secrets from .env only. New content defaults to draft; publish one page at a time. These keys are for MCP access only: they never change the back-end password and never send email or texts. Admin MCP tools (masked config, lead summary) stay gated — they need the write key AND MCP_ALLOW_ADMIN=1 on the server, which stays off unless the owner enables it.</p>
      {st && st.featureEnabled === false && <p className="subNote"><strong>MCP is turned off</strong> in Configuration → Feature switches. The MCP endpoint and key generation are blocked until it is switched on and tested. Revoking an existing generated key still works.</p>}
      <p>{st ? `Write key: ${st.writeSet ? 'set' : 'not set'}${st.storedWriteSet ? ' (generated here)' : st.envWriteSet ? ' (from .env)' : ''} · Read-only key: ${st.readSet ? 'set' : 'not set'}${st.storedReadSet ? ' (generated here)' : st.envReadSet ? ' (from .env)' : ''} · Admin MCP tools: ${st.adminAllowed ? 'allowed with write key' : 'gated off'}` : 'Loading MCP key status…'}</p>
      <button className="btn" type="button" disabled={st?.featureEnabled === false} onClick={() => gen('write')}>Generate write key</button>{' '}
      <button className="btn" type="button" disabled={st?.featureEnabled === false} onClick={() => gen('read')}>Generate read-only key</button>{' '}
      <button className="btn ghost" type="button" onClick={() => revoke('write')}>Revoke write key</button>{' '}
      <button className="btn ghost" type="button" onClick={() => revoke('read')}>Revoke read-only key</button>
      {keyOut && <div><label>New key — copy it now, it will not be shown again</label><div><input readOnly value={keyOut} style={{ minWidth: 260 }} /> <button className="btn" type="button" onClick={async () => { try { await navigator.clipboard.writeText(keyOut); setMsg('✓ Key copied.'); } catch { setMsg('Select the key above and copy it.'); } }}>Copy key</button></div><p style={{ color: '#c8102e' }}>Save this key in the Vault connection before leaving this page. Only its hash is stored on the server — if you lose it, generate a new one; the old one keeps working until replaced or revoked.</p></div>}
      <p className="subNote">Write key = read + content writes (cities, subdivisions, pages, campaigns, one page at a time, drafts by default). Read-only key = reads only. A key set in .env on the server still works alongside generated keys; Revoke only removes the generated key for that scope. Deliberately never MCP tools: agent setup/password change, sending email/SMS, deleting anything.</p>
      {msg && <p className="subNote">{msg}</p>}
    </section>
  );
}

function LandingTab() {
  const [list, setList] = useState<Array<{ id: string; slug: string; headline?: string; subtext?: string; criteria: Record<string, string>; visits?: number; signups?: number }>>([]);
  const [f, setF] = useState({ slug: '', headline: '', subtext: '', city: '', zip: '', beds: '', maxPrice: '', features: '' });
  const [msg, setMsg] = useState('');
  const load = async () => { const { status, data } = await aj<{ landingPages: typeof list }>('/api/admin/landing-pages'); if (status === 200) setList(data.landingPages || []); };
  useEffect(() => { load(); }, []);
  return (
    <section><h2>Landing Pages</h2>
      <div className="card"><div className="cbody"><h3>Create a landing page</h3>
        <label>Slug (URL: /lp/…, at least 3 characters) <input value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-/, '').slice(0, 60) })} placeholder="pool-homes-wellington" /></label>{' '}
        <label>Headline <input value={f.headline} onChange={(e) => setF({ ...f, headline: e.target.value })} placeholder="55+ Villas in Delray Beach under $600K" /></label>{' '}
        <label>Subtext <input value={f.subtext} onChange={(e) => setF({ ...f, subtext: e.target.value })} /></label>{' '}
        <label>City <input value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} placeholder="Delray Beach" /></label>{' '}
        <label>ZIP <input value={f.zip} maxLength={5} onChange={(e) => setF({ ...f, zip: e.target.value })} /></label>{' '}
        <label>Min beds <input type="number" value={f.beds} onChange={(e) => setF({ ...f, beds: e.target.value })} /></label>{' '}
        <label>Max price <input type="number" value={f.maxPrice} onChange={(e) => setF({ ...f, maxPrice: e.target.value })} placeholder="600000" /></label>{' '}
        <label>Features (comma list: pool, waterfront, garage, no HOA, gated, new construction) <input value={f.features} onChange={(e) => setF({ ...f, features: e.target.value })} placeholder="pool" /></label>{' '}
        <button className="btn" type="button" onClick={async () => { const { status, data } = await post<{ landingPage?: { slug: string }; error?: string }>('/api/admin/landing-pages', { slug: f.slug, headline: f.headline, subtext: f.subtext, criteria: { city: f.city, zip: f.zip, beds: f.beds, maxPrice: f.maxPrice, features: f.features } }); setMsg(status === 200 ? `Created — live at /lp/${data.landingPage?.slug}` : (data.error || 'Create failed')); if (status === 200) load(); }}>Create landing page</button>
        {msg && <p className="subNote">{msg}</p>}
      </div></div>
      {list.length === 0 ? <p className="subNote">No landing pages yet — create your first above.</p> : list.map((lp) => <div key={lp.id} className="card"><div className="cbody"><strong>{lp.headline || lp.slug}</strong> <span>/lp/{lp.slug}</span> <span className="meta">{lp.visits || 0} visits · {lp.signups || 0} signups</span><div>{lp.subtext || ''}</div><button className="btn ghost" type="button" onClick={async () => { await aj(`/api/admin/landing-pages/${encodeURIComponent(lp.id)}`, { method: 'DELETE' }); load(); }}>Delete</button></div></div>)}
    </section>
  );
}

function OpenHousesTab() {
  const [list, setList] = useState<Array<{ id: string; mls: string; address?: string; date: string; start?: string; end?: string; rosterCount?: number }>>([]);
  const [f, setF] = useState({ mls: '', address: '', date: '', key: '', start: '', end: '' });
  const [msg, setMsg] = useState(''); const [roster, setRoster] = useState<Record<string, Array<{ name?: string; email?: string; phone?: string; sources: string[]; reminded?: boolean }>>>({});
  const load = async () => { const { status, data } = await aj<{ openHouses: typeof list }>('/api/admin/open-houses'); if (status === 200) setList(data.openHouses || []); };
  useEffect(() => { load(); }, []);
  return (
    <section><h2>Open Houses</h2>
      <div className="card"><div className="cbody"><h3>Flag an open house</h3>
        <label>MLS# <input value={f.mls} onChange={(e) => setF({ ...f, mls: e.target.value })} placeholder="B26088821" /></label>{' '}
        <label>Address (for reminders) <input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} placeholder="2032 Worthington Rd, Lake Worth" /></label>{' '}
        <label>Date <input type="date" min={new Date().toISOString().slice(0, 10)} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>{' '}
        <label>Listing key (optional) <input value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} /></label>{' '}
        <label>Start <input value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} placeholder="11:00 AM" /></label>{' '}
        <label>End <input value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} placeholder="2:00 PM" /></label>{' '}
        <button className="btn" type="button" onClick={async () => { const { status, data } = await post<{ error?: string }>('/api/admin/open-houses', { mls: f.mls, address: f.address, date: f.date, key: f.key, start: f.start, end: f.end }); setMsg(status === 200 ? 'Flagged — the banner is live on that listing.' : (data.error || 'Save failed')); if (status === 200) load(); }}>Flag open house</button>
        {msg && <p className="subNote">{msg}</p>}
      </div></div>
      {list.length === 0 ? <p className="subNote">No open houses flagged yet.</p> : list.map((o) => (
        <div key={o.id} className="card"><div className="cbody">
          <div><strong>🏠 {o.address || `MLS# ${o.mls}`}</strong> <span>{o.date}{o.start ? ` · ${o.start}` : ''}{o.end ? `–${o.end}` : ''}</span> <span className="meta">MLS# {o.mls} · roster: {o.rosterCount || 0}</span></div>
          <div><button className="btn ghost" type="button" onClick={async () => { const { data } = await aj<{ roster: typeof roster[string] }>(`/api/admin/open-houses/${encodeURIComponent(o.id)}/roster`); setRoster((prev) => ({ ...prev, [o.id]: data.roster || [] })); }}>View reminder roster</button>{' '}
          <button className="btn" type="button" onClick={async () => { const { data } = await post<{ sent?: number; failed?: number; skipped?: number; error?: string }>(`/api/admin/open-houses/${encodeURIComponent(o.id)}/remind`, {}); setMsg(data.error ? `✗ ${data.error}` : `Sent ${data.sent} reminder(s)${data.failed ? `, ${data.failed} failed` : ''}${data.skipped ? `, ${data.skipped} skipped (no email)` : ''}`); }}>✉ Send day-before reminders</button>{' '}
          <button className="btn ghost" type="button" onClick={async () => { await aj(`/api/admin/open-houses/${encodeURIComponent(o.id)}`, { method: 'DELETE' }); load(); }}>Remove flag</button></div>
          {(roster[o.id] || []).map((r, i) => <div key={i}><strong>{r.name || '(no name)'}</strong> — {r.email || 'no email'} {r.phone ? `· ${r.phone}` : ''} · via {r.sources.join(' + ')}{r.reminded ? ' · reminded ✓' : ''}</div>)}
        </div></div>
      ))}
    </section>
  );
}

function OnboardingTab() {
  const [ob, setOb] = useState<{ setupComplete: boolean; answers: Record<string, string>; attachments: Array<{ id: string; name: string; size: number }>; drafts: Record<string, { content: string; status: string }> } | null>(null);
  const [checklist, setChecklist] = useState<Array<{ key: string; label: string; done: boolean }>>([]);
  const [ans, setAns] = useState({ businessName: '', ownerName: '', phone: '', email: '', notes: '' });
  const [pageKey, setPageKey] = useState(''); const [aiNotes, setAiNotes] = useState(''); const [draftText, setDraftText] = useState('');
  const [complete, setComplete] = useState(false); const [msg, setMsg] = useState(''); const [file, setFile] = useState<File | null>(null);
  const load = async () => {
    const { status, data } = await aj<{ onboarding: typeof ob; checklist: typeof checklist }>('/admin/api/onboarding');
    if (status !== 200 || !data.onboarding) { setMsg('Onboarding unavailable — sign in again.'); return; }
    setOb(data.onboarding); setChecklist(data.checklist || []);
    const a = data.onboarding.answers || {};
    setAns({ businessName: a.businessName || '', ownerName: a.ownerName || '', phone: a.phone || '', email: a.email || '', notes: a.notes || '' });
    setComplete(!!data.onboarding.setupComplete);
  };
  useEffect(() => { load(); }, []);
  const saveAnswers = async () => { const { status } = await post('/admin/api/onboarding/answers', { answers: ans }); setMsg(status === 200 ? 'Answers saved.' : 'Save failed.'); if (status === 200) load(); };
  const upload = async () => {
    if (!file) { setMsg('Choose a file first.'); return; }
    const dataUrl = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error('read failed')); r.readAsDataURL(file); });
    const { status, data } = await post<{ error?: string }>('/admin/api/onboarding/attachment', { name: file.name, dataUrl });
    setMsg(status === 200 ? 'Attachment uploaded (private, never public).' : `✗ ${(data as { error?: string }).error || 'Upload failed'}`); if (status === 200) load();
  };
  const draftOp = async (kind: 'save' | 'ai' | 'approve') => {
    if (!pageKey.trim()) { setMsg('Enter a page key first (page:buying · city:wellington · sub:wellington:olympia · pill:boca-raton).'); return; }
    if (kind === 'save') { const { status } = await post('/admin/api/onboarding/draft', { pageKey, content: draftText }); setMsg(status === 200 ? 'Draft saved (not published).' : 'Save failed.'); }
    else if (kind === 'ai') { const { status, data } = await post<{ ok: boolean; draft?: { content: string }; error?: string }>('/admin/api/onboarding/draft/ai', { pageKey, notes: aiNotes }); if (status === 200 && data.ok && data.draft) { setDraftText(data.draft.content); setMsg('AI draft ready below — review it, then Approve & publish when it looks right.'); } else setMsg(`✗ ${data.error || 'AI drafting failed (key or AI switch may be off in Configuration).'}`); }
    else { await post('/admin/api/onboarding/draft', { pageKey, content: draftText }); const { status, data } = await post<{ ok: boolean; error?: string }>('/admin/api/onboarding/draft/approve', { pageKey }); setMsg(status === 200 && data.ok ? '✓ Published — live on the site now.' : `✗ ${data.error || 'Publish failed'}`); }
    if (kind !== 'ai') load();
  };
  const loadDraft = () => { const d = ob?.drafts?.[pageKey]; setDraftText(d ? d.content : ''); setMsg(d ? `Loaded draft (${d.status}).` : 'No draft saved for that page key yet.'); };
  return (
    <section>
      <h2>🚀 Startup Onboarding</h2>
      <p className="subNote">One place to finish setting the site up. Content drafted here stays a draft until you press Approve &amp; publish — onboarding never overwrites live content on its own.</p>
      {(checklist || []).map((i) => <div key={i.key}>{i.done ? '✅' : '⬜'} {i.label}</div>)}
      <h3>Your business answers</h3>
      <label>Business name <input value={ans.businessName} onChange={(e) => setAns({ ...ans, businessName: e.target.value })} /></label>{' '}
      <label>Owner / broker name <input value={ans.ownerName} onChange={(e) => setAns({ ...ans, ownerName: e.target.value })} /></label>{' '}
      <label>Public phone <input value={ans.phone} onChange={(e) => setAns({ ...ans, phone: e.target.value })} /></label>{' '}
      <label>Public email <input value={ans.email} onChange={(e) => setAns({ ...ans, email: e.target.value })} /></label>
      <div><label>Anything else the site should know <textarea rows={3} value={ans.notes} onChange={(e) => setAns({ ...ans, notes: e.target.value })} /></label></div>
      <button className="btn" type="button" onClick={saveAnswers}>Save answers</button>
      <h3>Private attachments</h3><p className="subNote">Logos, headshots, license scans — stored privately on the server, never public.</p>
      <input type="file" onChange={(e) => setFile(e.target.files?.[0] || null)} /> <button className="btn ghost" type="button" onClick={upload}>Upload attachment</button>
      {(ob?.attachments || []).map((a) => <div key={a.id}>📎 {a.name} ({(a.size / 1024).toFixed(1)} KB) <a className="btn ghost" href={`/admin/api/onboarding/attachment/${a.id}`}>Download</a> <button className="btn ghost" type="button" onClick={async () => { await aj(`/admin/api/onboarding/attachment/${encodeURIComponent(a.id)}`, { method: 'DELETE' }); load(); }}>Remove</button></div>)}
      <h3>Per-page content drafts</h3>
      <label>Page key <input value={pageKey} onChange={(e) => setPageKey(e.target.value)} placeholder="page:buying · city:wellington · sub:wellington:olympia · pill:boca-raton" /></label>{' '}
      <label>Notes for the AI drafter (optional) <input value={aiNotes} onChange={(e) => setAiNotes(e.target.value)} placeholder="Tone, facts to include…" /></label>
      <div><label>Draft content <textarea rows={8} value={draftText} onChange={(e) => setDraftText(e.target.value)} /></label></div>
      <button className="btn" type="button" onClick={() => draftOp('save')}>Save draft</button>{' '}
      <button className="btn ghost" type="button" onClick={loadDraft}>Load existing draft</button>{' '}
      <button className="btn ghost" type="button" onClick={() => draftOp('ai')}>✨ Draft with AI</button>{' '}
      <button className="btn" type="button" onClick={() => draftOp('approve')}>Approve &amp; publish</button>
      <div><label><input type="checkbox" checked={complete} onChange={async (e) => { setComplete(e.target.checked); await post('/admin/api/onboarding/complete', { complete: e.target.checked }); load(); }} /> Mark startup onboarding complete</label></div>
      {msg && <p>{msg}</p>}
    </section>
  );
}

const FO_FEATURES: Array<[string, string]> = [['portal', 'Visitor portal'], ['chat', 'Live chat and Marina'], ['savedSearchAlerts', 'Saved-search alerts'], ['twilioTexts', 'Twilio texts'], ['sellerFunnel', 'Seller funnel'], ['landingPages', 'Landing pages'], ['openHouses', 'Open houses'], ['blog', 'Blog area'], ['marketReports', 'Market reports'], ['mcpWrites', 'MCP content writes']];
const FO_SOCIALS = ['facebook', 'instagram', 'x', 'youtube', 'linkedin', 'tiktok', 'pinterest', 'threads', 'google'];
function FutureOnboardingTab() {
  const [q, setQ] = useState<Record<string, string>>({});
  const [feats, setFeats] = useState<Record<string, boolean>>({});
  const [socials, setSocials] = useState<Record<string, string>>({});
  const [complete, setComplete] = useState(false); const [idxSet, setIdxSet] = useState(false);
  const [profile, setProfile] = useState<unknown>(null); const [token, setToken] = useState(''); const [msg, setMsg] = useState('');
  const list = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);
  const load = async () => {
    const { status, data } = await aj<{ futureOnboarding: { questionnaire: Record<string, unknown>; profileComplete: boolean; idxTokenSet: boolean }; profile: unknown }>('/admin/api/future-onboarding');
    if (status !== 200) { setMsg('Future-agent onboarding unavailable — sign in again.'); return; }
    const qq = (data.futureOnboarding?.questionnaire || {}) as Record<string, unknown>;
    const flat: Record<string, string> = {};
    for (const k of ['name', 'brokerage', 'license', 'phone', 'email', 'domain', 'county', 'primaryColor', 'secondaryColor', 'heroChoice', 'logoNote', 'idxDisclaimer']) flat[k] = String(qq[k] || '');
    for (const k of ['cities', 'citiesWanted', 'subdivisionsWanted', 'businessCategories', 'blogCategories']) flat[k] = Array.isArray(qq[k]) ? (qq[k] as string[]).join(', ') : '';
    setQ(flat); setFeats((qq.features || {}) as Record<string, boolean>); setSocials((qq.socials || {}) as Record<string, string>);
    setComplete(!!data.futureOnboarding?.profileComplete); setIdxSet(!!data.futureOnboarding?.idxTokenSet); setProfile(data.profile ?? null);
  };
  useEffect(() => { load(); }, []);
  const questionnaire = () => ({ ...q, cities: list(q.cities || ''), citiesWanted: list(q.citiesWanted || ''), subdivisionsWanted: list(q.subdivisionsWanted || ''), businessCategories: list(q.businessCategories || ''), blogCategories: list(q.blogCategories || ''), features: feats, socials });
  const save = async () => { const { status } = await post('/admin/api/future-onboarding/questionnaire', { questionnaire: questionnaire() }); setMsg(status === 200 ? 'Saved — this does not change this site.' : 'Save failed.'); if (status === 200) load(); };
  return (
    <section>
      <h2>🔮 Future-Agent Onboarding — for future spin-off agents (pre-built, dormant)</h2>
      <p className="subNote">This is NOT the owner's onboarding — the owner's onboarding happens in chat. This questionnaire is a build brief for a future agent on a future, separate instance. Saving answers here does NOT change this site, does not touch branding, socials, pages, guides, or live content, and never overwrites anything on its own. When that future instance is spun up, Muse reads the masked profile (via MCP, get_future_onboarding_profile) and builds that agent's site from these answers, draft-first, one page at a time.</p>
      <h3>Step 1 — Who they are</h3>
      {['name', 'brokerage', 'license', 'phone', 'email', 'domain'].map((k) => <span key={k}><label>{k} <input value={q[k] || ''} onChange={(e) => setQ({ ...q, [k]: e.target.value })} /></label>{' '}</span>)}
      <h3>Step 2 — Market &amp; IDX</h3>
      <label>County served <input value={q.county || ''} onChange={(e) => setQ({ ...q, county: e.target.value })} placeholder="Palm Beach" /></label>{' '}
      <label>Cities served (comma-separated) <input value={q.cities || ''} onChange={(e) => setQ({ ...q, cities: e.target.value })} /></label>
      <div><label>Future agent's IDX token (secret — masked, server-only) <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Saved only to the server .env — never shown, never stored in the site store" /></label></div>
      <p className="subNote">{idxSet ? 'IDX token is saved (server .env only) — it is never shown here.' : 'No IDX token saved for this future profile yet.'}</p>
      <button className="btn" type="button" onClick={async () => { if (!token) { setMsg('Enter an IDX token first, or use Remove to clear the saved one.'); return; } const { status } = await post('/admin/api/future-onboarding/idx-token', { token }); setToken(''); setMsg(status === 200 ? 'IDX token saved to the server .env only (never shown again).' : 'Save failed.'); if (status === 200) load(); }}>Save IDX token</button>{' '}
      <button className="btn ghost" type="button" onClick={async () => { const { status } = await post('/admin/api/future-onboarding/idx-token', { token: '' }); setMsg(status === 200 ? 'IDX token removed.' : 'Remove failed.'); if (status === 200) load(); }}>Remove IDX token</button>
      <h3>Step 3 — Branding</h3>
      {['primaryColor', 'secondaryColor', 'heroChoice', 'logoNote'].map((k) => <span key={k}><label>{k} <input value={q[k] || ''} onChange={(e) => setQ({ ...q, [k]: e.target.value })} placeholder={k.includes('Color') ? '#0c3a42' : ''} /></label>{' '}</span>)}
      <h3>Step 4 — Content wanted</h3>
      {['citiesWanted', 'subdivisionsWanted', 'businessCategories', 'blogCategories'].map((k) => <span key={k}><label>{k} <input value={q[k] || ''} onChange={(e) => setQ({ ...q, [k]: e.target.value })} /></label>{' '}</span>)}
      <h3>Step 5 — Features on/off</h3>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>{FO_FEATURES.map(([k, label]) => <label key={k}><input type="checkbox" checked={!!feats[k]} onChange={(e) => setFeats({ ...feats, [k]: e.target.checked })} /> {label}</label>)}</div>
      <h3>Step 6 — Compliance</h3>
      <div><label>IDX disclaimer text <textarea rows={3} value={q.idxDisclaimer || ''} onChange={(e) => setQ({ ...q, idxDisclaimer: e.target.value })} /></label></div>
      {FO_SOCIALS.map((k) => <span key={k}><label>{k} <input value={socials[k] || ''} onChange={(e) => setSocials({ ...socials, [k]: e.target.value })} /></label>{' '}</span>)}
      <div style={{ marginTop: 12 }}><button className="btn" type="button" onClick={save}>Save future-agent questionnaire</button></div>
      <div><label><input type="checkbox" checked={complete} onChange={async (e) => { setComplete(e.target.checked); await post('/admin/api/future-onboarding/complete', { complete: e.target.checked }); load(); }} /> Mark future-agent profile complete (build brief ready — still does not change this site)</label></div>
      <h3>Muse build brief (masked — no secrets, IDX token shown only as set/unset)</h3>
      <pre style={{ whiteSpace: 'pre-wrap', background: '#f4f7f9', padding: 10, borderRadius: 6, maxHeight: 300, overflow: 'auto' }}>{profile ? JSON.stringify(profile, null, 2) : 'No future-agent profile saved yet.'}</pre>
      {msg && <p>{msg}</p>}
    </section>
  );
}

function FutureFeaturesTab() {
  const [items, setItems] = useState<Array<{ id: string; title: string; group: string; status: string; why: string; blocker: string; prompt: string }>>([]);
  const [group, setGroup] = useState('All'); const [err, setErr] = useState('');
  useEffect(() => { aj<{ futureFeatures: typeof items }>('/admin/api/future-features').then(({ status, data }) => { if (status !== 200) { setErr('Future-features list unavailable — sign in again.'); return; } setItems(data.futureFeatures || []); }); }, []);
  const groups = ['All', ...Array.from(new Set(items.map((i) => i.group)))];
  const shown = group === 'All' ? items : items.filter((i) => i.group === group);
  return (
    <section>
      <h2>Future Features — What Comes Next</h2>
      <p className="subNote">Display only. Everything below is DORMANT / NOT BUILT — opening this page builds, enables, and activates nothing. Each item shows what it is, why it is not built yet, what decision or dependency blocks it, and the ready prompt to say verbatim when you want it built. The full text lives in docs/future-features.md in the package, with the same data in content/future-features.json.</p>
      <p><strong>{items.length} dormant items — none built, none enabled, none activated.</strong></p>
      <label>Group <select value={group} onChange={(e) => setGroup(e.target.value)}>{groups.map((g) => <option key={g}>{g}</option>)}</select></label>
      {err && <p>{err}</p>}
      {shown.map((it) => (
        <article key={it.id} className="card" style={{ margin: '12px 0' }}><div className="cbody">
          <h3>{it.id} — {it.title}</h3>
          <p><strong>Status:</strong> {it.status} · <strong>Group:</strong> {it.group}</p>
          <p><strong>Why not built yet:</strong> {it.why}</p>
          <p><strong>Blocker:</strong> {it.blocker}</p>
          <p><strong>Ready prompt (say verbatim to build it):</strong></p>
          <pre style={{ whiteSpace: 'pre-wrap' }}>{it.prompt}</pre>
        </div></article>
      ))}
    </section>
  );
}

interface Campaign {
  id: string; name: string; subject?: string; message?: string; city?: string; type?: string;
  minPrice?: number | null; maxPrice?: number | null; beds?: number | null; landingPageSlug?: string;
  status: string; sendState?: string; sendNote?: string; scheduledAt?: string | null;
  audienceCount?: number; audienceCountSnapshot?: number | null; createdBy?: string; createdAt?: string; activatedAt?: string | null;
}
function CampaignsTab() {
  const [list, setList] = useState<Campaign[]>([]);
  const [pages, setPages] = useState<Array<{ slug: string; headline?: string }>>([]);
  const [f, setF] = useState({ name: '', subject: '', message: '', city: '', type: '', minPrice: '', maxPrice: '', beds: '', landingPageSlug: '' });
  const [msg, setMsg] = useState('');
  const [aud, setAud] = useState<Record<string, Array<{ id: string; name?: string; email?: string; phone?: string }>>>({});
  const [sched, setSched] = useState<Record<string, string>>({});
  const [campaignsEnabled, setCampaignsEnabled] = useState(false);
  const [previewCount, setPreviewCount] = useState<number | null>(null);
  const load = async () => {
    const { status, data } = await aj<{ campaigns: Campaign[]; campaignsEnabled?: boolean }>('/admin/api/campaigns');
    if (status === 200) { setList(data.campaigns || []); setCampaignsEnabled(data.campaignsEnabled === true); }
    const lp = await aj<{ landingPages: Array<{ slug: string; headline?: string }> }>('/api/admin/landing-pages');
    if (lp.status === 200) setPages(lp.data.landingPages || []);
  };
  useEffect(() => { load(); }, []);
  const create = async () => {
    const { status, data } = await post<{ ok: boolean; error?: string }>('/admin/api/campaigns', { ...f, minPrice: f.minPrice, maxPrice: f.maxPrice, beds: f.beds });
    setMsg(status === 200 && data.ok ? 'Campaign created as a draft.' : `✗ ${data.error || 'Create failed.'}`);
    if (status === 200) { setF({ name: '', subject: '', message: '', city: '', type: '', minPrice: '', maxPrice: '', beds: '', landingPageSlug: '' }); load(); }
  };
  const act = async (id: string, action: string, body?: unknown) => {
    const { status, data } = await post<{ ok: boolean; error?: string }>(`/admin/api/campaigns/${encodeURIComponent(id)}/${action}`, body ?? {});
    setMsg(status === 200 && data.ok ? `✓ ${action} done.` : `✗ ${data.error || `${action} failed.`}`);
    if (status === 200) load();
  };
  const showAudience = async (id: string) => {
    const { status, data } = await aj<{ audience: Array<{ id: string; name?: string; email?: string; phone?: string }> }>(`/admin/api/campaigns/${encodeURIComponent(id)}/audience`);
    if (status === 200) setAud((prev) => ({ ...prev, [id]: data.audience || [] }));
  };
  return (
    <section>
      <h2>Campaigns</h2>
      {!campaignsEnabled && <p className="subNote"><strong>Campaigns are turned off</strong> in Configuration → Feature switches. Draft creation, audience checks, pause, and archive still work; activation and scheduling are blocked until campaigns are switched on and tested.</p>}
      <p className="subNote">Outreach campaigns — distinct from campaign landing pages (Landing Pages tab). A campaign starts as a draft; only one can be active at a time. Audience is computed from existing leads only: a lead counts when at least one active (not unsubscribed) saved search matches every field you set below; blank fields match anything. Send/schedule is always recorded as pending — nothing is ever emailed from here until SMTP is configured AND the owner approves the exact text in Gmail. No AI is used in this flow.</p>
      <div className="card"><div className="cbody">
        <h3>New campaign (draft)</h3>
        <label>Name <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Delray 55+ buyers under $750K" /></label>{' '}
        <label>City <input value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} placeholder="Delray Beach" /></label>{' '}
        <label>Type <input value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} placeholder="SingleFamily" /></label>{' '}
        <label>Min price <input type="number" value={f.minPrice} onChange={(e) => setF({ ...f, minPrice: e.target.value })} /></label>{' '}
        <label>Max price <input type="number" value={f.maxPrice} onChange={(e) => setF({ ...f, maxPrice: e.target.value })} /></label>{' '}
        <label>Beds <input type="number" value={f.beds} onChange={(e) => setF({ ...f, beds: e.target.value })} /></label>{' '}
        <label>Linked landing page <select value={f.landingPageSlug} onChange={(e) => setF({ ...f, landingPageSlug: e.target.value })}><option value="">None</option>{pages.map((p) => <option key={p.slug} value={p.slug}>{p.slug}</option>)}</select></label>{' '}
        <label>Subject <input value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></label>{' '}
        <label>Message <input value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></label>{' '}
        <button className="btn ghost" type="button" onClick={async () => { const { status, data } = await post<{ audienceCount?: number; error?: string }>('/admin/api/campaigns/preview', { city: f.city, type: f.type, minPrice: f.minPrice, maxPrice: f.maxPrice, beds: f.beds }); setPreviewCount(status === 200 ? (data.audienceCount ?? 0) : null); if (status !== 200) setMsg(`✗ ${data.error || 'Preview failed.'}`); }}>Preview audience count</button>{' '}
        {previewCount != null && <span className="meta">Audience preview: {previewCount} lead{previewCount === 1 ? '' : 's'}</span>}{' '}
        <button className="btn" type="button" onClick={create}>Create draft campaign</button>
      </div></div>
      {msg && <p className="subNote">{msg}</p>}
      {list.length === 0 ? <p className="subNote">No campaigns yet.</p> : list.map((c) => (
        <article key={c.id} className="card"><div className="cbody">
          <div><strong>{c.name}</strong> · {c.status} · send: {c.sendState || 'pending'} · audience: {c.audienceCount ?? 0} lead{(c.audienceCount ?? 0) === 1 ? '' : 's'}{c.audienceCountSnapshot != null ? ` (snapshot at activation: ${c.audienceCountSnapshot})` : ''}</div>
          <div className="meta">{[c.city, c.type, c.minPrice ? `$${c.minPrice}+` : '', c.maxPrice ? `up to $${c.maxPrice}` : '', c.beds ? `${c.beds} bd` : '', c.landingPageSlug ? `landing: /lp/${c.landingPageSlug}` : '', c.scheduledAt ? `scheduled: ${c.scheduledAt}` : ''].filter(Boolean).join(' · ') || 'No audience filters — matches every lead with an active saved search.'}</div>
          {c.subject && <div>{c.subject}</div>}
          <div className="meta">{c.sendNote || ''}</div>
          <div>
            <button className="btn" type="button" disabled={!campaignsEnabled} onClick={() => act(c.id, 'activate')}>Activate</button>{' '}
            <button className="btn ghost" type="button" onClick={() => act(c.id, 'pause')}>Pause</button>{' '}
            <button className="btn ghost" type="button" onClick={() => act(c.id, 'archive')}>Archive</button>{' '}
            <button className="btn ghost" type="button" onClick={() => showAudience(c.id)}>View audience</button>{' '}
            <input type="datetime-local" disabled={!campaignsEnabled} value={sched[c.id] || ''} onChange={(e) => setSched((prev) => ({ ...prev, [c.id]: e.target.value }))} />{' '}
            <button className="btn ghost" type="button" disabled={!campaignsEnabled} onClick={() => act(c.id, 'schedule', { scheduledAt: sched[c.id] || '' })}>Schedule (pending)</button>
          </div>
          {aud[c.id] && <div className="meta">{aud[c.id].length ? aud[c.id].map((a) => `${a.name || '(no name)'} — ${a.email || ''} ${a.phone || ''}`).join(' · ') : 'No matching leads yet.'}</div>}
        </div></article>
      ))}
    </section>
  );
}

function AccountsTab() {
  const [owner, setOwner] = useState('');
  const [list, setList] = useState<Array<{ username: string; role: string; createdAt?: string | null; createdBy?: string }>>([]);
  const [f, setF] = useState({ username: '', password: '' });
  const [msg, setMsg] = useState('');
  const [resetPw, setResetPw] = useState<Record<string, string>>({});
  const load = async () => {
    const { status, data } = await aj<{ owner: string; accounts: Array<{ username: string; role: string; createdAt?: string | null; createdBy?: string }> }>('/admin/api/accounts');
    if (status === 200) { setOwner(data.owner || ''); setList(data.accounts || []); }
  };
  useEffect(() => { load(); }, []);
  const create = async () => {
    const { status, data } = await post<{ ok: boolean; error?: string }>('/admin/api/accounts', f);
    setMsg(status === 200 && data.ok ? 'Agent account created.' : `✗ ${data.error || 'Create failed.'}`);
    if (status === 200) { setF({ username: '', password: '' }); load(); }
  };
  const remove = async (username: string) => {
    const r = await aj(`/admin/api/accounts/${encodeURIComponent(username)}`, { method: 'DELETE' });
    setMsg(r.status === 200 ? 'Agent account removed.' : 'Remove failed.');
    if (r.status === 200) load();
  };
  const reset = async (username: string) => {
    const { status, data } = await post<{ ok: boolean; error?: string }>(`/admin/api/accounts/${encodeURIComponent(username)}/reset`, { password: resetPw[username] || '' });
    setMsg(status === 200 && data.ok ? 'Password reset.' : `✗ ${data.error || 'Reset failed.'}`);
    if (status === 200) load();
  };
  return (
    <section>
      <h2>Agent Accounts</h2>
      <p className="subNote">Owner only. The owner is {owner || 'the first account created at back-end setup'} (existing setup accounts became owner automatically). Agents see the lead list and work chats; they cannot view lead detail, export leads, or change Configuration or MCP settings. Passwords are stored only as salted PBKDF2 hashes, never in plain text.</p>
      <div className="card"><div className="cbody">
        <h3>New agent account</h3>
        <label>Username <input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} /></label>{' '}
        <label>Password (8+ characters) <input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>{' '}
        <button className="btn" type="button" onClick={create}>Create agent account</button>
      </div></div>
      {msg && <p className="subNote">{msg}</p>}
      {list.length === 0 ? <p className="subNote">No additional agent accounts yet.</p> : list.map((a) => (
        <article key={a.username} className="card"><div className="cbody">
          <div><strong>{a.username}</strong> · {a.role}{a.createdAt ? ` · created ${(a.createdAt || '').slice(0, 10)}` : ''}{a.createdBy ? ` by ${a.createdBy}` : ''}</div>
          <label>New password <input type="password" value={resetPw[a.username] || ''} onChange={(e) => setResetPw((prev) => ({ ...prev, [a.username]: e.target.value }))} /></label>{' '}
          <button className="btn ghost" type="button" onClick={() => reset(a.username)}>Reset password</button>{' '}
          <button className="btn ghost" type="button" onClick={() => remove(a.username)}>Remove account</button>
        </div></article>
      ))}
    </section>
  );
}

const TABS = [
  { id: 'crm', label: 'Leads CRM' }, { id: 'chat', label: 'Live Chat' }, { id: 'cms', label: 'CMS' },
  { id: 'campaigns', label: 'Campaigns' },
  { id: 'config', label: 'Configuration' }, { id: 'mcp', label: 'MCP Admin' },
  { id: 'accounts', label: 'Agent Accounts' },
  { id: 'landing', label: 'Landing Pages' }, { id: 'openhouse', label: 'Open Houses' },
  { id: 'onboarding', label: 'Startup Onboarding' }, { id: 'futureonboarding', label: 'Future-Agent Onboarding' }, { id: 'future', label: 'Future Features' },
] as const;
export function AdminPage() {
  const [auth, setAuth] = useState<{ setupRequired: boolean; bootstrap: boolean; signedIn: boolean; username: string; role?: string; isOwner?: boolean } | null>(null);
  const [un, setUn] = useState(''); const [pw, setPw] = useState(''); const [err, setErr] = useState('');
  const [tab, setTab] = useState<string>('crm');
  useEffect(() => { aj<{ setupRequired: boolean; bootstrap: boolean; signedIn: boolean; username: string; role?: string; isOwner?: boolean }>('/admin/api/auth-state').then(({ data }) => setAuth(data)); }, []);
  if (!auth) return <section className="pageBody"><h1>Agent Area</h1><p>Loading…</p></section>;
  if (!auth.signedIn) {
    const setup = auth.setupRequired;
    const submit = async () => {
      const path = setup ? '/admin/setup' : '/admin/login';
      const { status, data } = await post<{ error?: string }>(path, { username: un, password: pw });
      if (status === 200) window.location.reload(); else setErr((data as { error?: string }).error || 'Sign-in failed.');
    };
    return (
      <section className="pageBody"><div className="card"><div className="cbody" style={{ maxWidth: 420, margin: '0 auto' }}>
        <h1>{setup ? 'Set up your back-end login' : 'Agent Log In'}</h1>
        {setup && <p className="subNote">First run: create the owner username and password for this agent area. Only a salted PBKDF2 hash is stored on the server — never the password itself. You can change the password later in Configuration.</p>}
        <label>Username <input value={un} onChange={(e) => setUn(e.target.value)} autoComplete="username" /></label>
        <label>Password <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete={setup ? 'new-password' : 'current-password'} onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} /></label>
        <button className="btn" type="button" onClick={submit}>{setup ? 'Create login & sign in' : 'Log in'}</button>
        {err && <p style={{ color: '#c8102e' }}>{err}</p>}
        <p className="subNote">React agent area — the vanilla agent page still exists at /admin as a fallback. No AI is enabled from this area: Marina's AI layer stays dormant under the owner's no-AI rule until he lifts it.</p>
      </div></div></section>
    );
  }
  return (
    <section className="pageBody">
      <h1>{BRAND.shortName} — Agent Area</h1>
      <p className="subNote">Signed in as {auth.username}{auth.role ? ` (${auth.role})` : ''} · <a href="/">View site</a> · <button className="btn ghost" type="button" onClick={async () => { await post('/admin/logout', {}); window.location.reload(); }}>Log out</button> · Vanilla fallback still at <a href="/admin/vanilla">/admin/vanilla</a></p>
      <nav style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '12px 0' }}>
        {TABS.map((t) => <button key={t.id} type="button" className={`quickPill ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>)}
      </nav>
      {tab === 'crm' && <CrmTab isOwner={!!auth.isOwner} />}
      {tab === 'chat' && <ChatTab />}
      {tab === 'cms' && <CmsTab />}
      {tab === 'campaigns' && <CampaignsTab />}
      {tab === 'config' && (auth.isOwner ? <ConfigTab /> : <OwnerOnlyNote label="Configuration" />)}
      {tab === 'mcp' && (auth.isOwner ? <McpTab /> : <OwnerOnlyNote label="MCP Admin" />)}
      {tab === 'accounts' && (auth.isOwner ? <AccountsTab /> : <OwnerOnlyNote label="Agent Accounts" />)}
      {tab === 'landing' && <LandingTab />}
      {tab === 'openhouse' && <OpenHousesTab />}
      {tab === 'onboarding' && <OnboardingTab />}
      {tab === 'futureonboarding' && <FutureOnboardingTab />}
      {tab === 'future' && <FutureFeaturesTab />}
    </section>
  );
}
