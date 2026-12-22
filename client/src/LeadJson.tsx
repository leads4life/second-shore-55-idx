import { useMemo, useState } from 'react';

// Lead JSON output: simple CRM-ready JSON per lead —
// contact info + website activity + portal information. Sample/test
// fixtures are clearly labeled and contain no real people. Real leads
// stay behind the owner-only export endpoint; nothing real is on this page.
export interface LeadJsonRecord {
  recordType: 'SAMPLE' | 'TEST';
  siteLeadId: string;
  contact: { name: string; email: string; phone: string };
  name: string; email: string; phone: string;
  registeredAt: string; method: string; source: string;
  assignedAgent: { name: string; email: string } | null;
  hot: boolean; hotReasons: string[];
  favorites: Array<Record<string, unknown>>;
  savedSearches: Array<Record<string, unknown>>;
  viewedListings: Array<Record<string, unknown>>;
  inquiries: Array<Record<string, unknown>>;
  websiteActivity: Array<Record<string, unknown>>;
  portal: Record<string, unknown>;
}
const base = (r: Partial<LeadJsonRecord> & Pick<LeadJsonRecord,'recordType'|'siteLeadId'|'name'|'email'|'phone'>): LeadJsonRecord => ({
  contact: { name: r.name, email: r.email, phone: r.phone },
  registeredAt: '2026-12-15T15:00:00-05:00', method: 'registration-gate', source: 'Second Shore website (SAMPLE/TEST)',
  assignedAgent: null, hot: false, hotReasons: [], favorites: [], savedSearches: [], viewedListings: [], inquiries: [], websiteActivity: [],
  portal: { registered: true, portalUrl: '/portal', favoritesCount: 0, savedSearchCount: 0, lastActivityAt: null },
  ...r,
} as LeadJsonRecord);
export const SAMPLE_LEADS: LeadJsonRecord[] = [
  base({ recordType:'SAMPLE', siteLeadId:'sample-buyer-001', name:'SAMPLE Buyer', email:'sample.buyer@example.com', phone:'561-555-0101', hot:true, hotReasons:['Favorited a home','Saved a search'],
    favorites:[{listingKey:'SAMPLE-MLS-001',address:'123 Sample St, Boca Raton, FL',price:550000,favoritedAt:'2026-12-15T15:05:00-05:00'}],
    savedSearches:[{name:'Boca Raton under $600k',criteria:{city:'Boca Raton',maxPrice:600000,beds:2},frequency:'Daily',createdAt:'2026-12-15T15:06:00-05:00'}],
    viewedListings:[{listingKey:'SAMPLE-MLS-001',address:'123 Sample St, Boca Raton, FL',viewedAt:'2026-12-15T15:04:00-05:00'}],
    inquiries:[{type:'tour',address:'123 Sample St, Boca Raton, FL',message:'SAMPLE tour request',createdAt:'2026-12-15T15:07:00-05:00'}],
    websiteActivity:[{ts:'2026-12-15T15:03:00-05:00',type:'search',detail:{city:'Boca Raton'}},{ts:'2026-12-15T15:04:00-05:00',type:'view',detail:{address:'123 Sample St'}}],
    portal:{registered:true,portalUrl:'/portal',favoritesCount:1,savedSearchCount:1,lastActivityAt:'2026-12-15T15:07:00-05:00'} }),
  base({ recordType:'SAMPLE', siteLeadId:'sample-seller-002', name:'SAMPLE Seller', email:'sample.seller@example.com', phone:'561-555-0102', method:'seller-estimate', hot:true, hotReasons:['Seller — home value request'],
    inquiries:[{type:'home_value',address:'456 Sample Ave, Delray Beach, FL',createdAt:'2026-12-15T15:10:00-05:00'}],
    websiteActivity:[{ts:'2026-12-15T15:09:00-05:00',type:'home_value',detail:{city:'Delray Beach'}}],
    portal:{registered:true,portalUrl:'/portal',favoritesCount:0,savedSearchCount:0,lastActivityAt:'2026-12-15T15:10:00-05:00'} }),
  base({ recordType:'TEST', siteLeadId:'test-lead-003', name:'TEST Lead (do not contact)', email:'test.lead@example.invalid', phone:'561-555-0199', method:'test-fixture',
    savedSearches:[{name:'TEST search',criteria:{city:'Westlake'},frequency:'Off',createdAt:'2026-12-15T15:12:00-05:00'}],
    websiteActivity:[{ts:'2026-12-15T15:12:00-05:00',type:'page_view',detail:{path:'/lead-json'}}],
    portal:{registered:true,portalUrl:'/portal',favoritesCount:0,savedSearchCount:1,lastActivityAt:'2026-12-15T15:12:00-05:00'} }),
];
function download(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}
export function LeadJsonPage({ leadId }: { leadId?: string }) {
  const selected = SAMPLE_LEADS.find((l) => l.siteLeadId === leadId) || SAMPLE_LEADS[0];
  const [copied, setCopied] = useState('');
  const text = useMemo(() => JSON.stringify(selected, null, 2), [selected]);
  return <section className="dsPage">
    <h1>Lead JSON</h1>
    <p className="dsIntro">Simple CRM-ready JSON: contact info, website activity, and portal information. Sample/test leads below contain no real people.</p>
    <h2>Sample &amp; test leads</h2>
    <ul>{SAMPLE_LEADS.map((l) => <li key={l.siteLeadId}>
      <a href={`/lead-json/${l.siteLeadId}`}>{l.recordType} — {l.name}</a> ({l.email}){' '}
      <button type="button" onClick={() => download(`${l.siteLeadId}.json`, l)}>Download JSON</button>
    </li>)}</ul>
    <p><button type="button" onClick={() => download('sample-test-leads.json', { exportedAt: new Date().toISOString(), count: SAMPLE_LEADS.length, leads: SAMPLE_LEADS })}>Download all sample/test leads (JSON)</button></p>
    <h2>Real leads</h2>
    <p>All real leads (owner sign-in required, same export as Admin): <a href="/api/admin/export/crm.json">Download all leads JSON</a> · <a href="/api/admin/export/crm.json?new=1">New leads only</a> · <a href="/admin">Admin</a></p>
    <h2>Preview: {selected.recordType} — {selected.name}</h2>
    <p><button type="button" onClick={() => download(`${selected.siteLeadId}.json`, selected)}>Download this lead</button>{' '}
    <button type="button" onClick={async () => { await navigator.clipboard.writeText(text); setCopied('Copied.'); }}>Copy JSON</button> {copied}</p>
    <pre style={{whiteSpace:'pre-wrap',overflowX:'auto'}}>{text}</pre>
  </section>;
}
