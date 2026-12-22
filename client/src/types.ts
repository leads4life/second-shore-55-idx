export interface Faq { q: string; a: string }
export interface Subdivision {
  slug: string; name: string; intro: string; overview: string;
  faq: Faq[]; hoaUrl: string; hoaKind?: 'official' | 'manager' | 'builder' | 'portal' | 'club' | 'neighborhood' | ''; hoaNote?: string; hoaManager?: string; hoaManagerPhone?: string; hoaManagerUrl?: string; hoaManagerEmail?: string; full: boolean; contentOnly: boolean;
  propertyGroup: 'condo' | 'single-family' | 'other'; image?: string; imageIllustrative?: boolean;
  // Legal age designation when the guide carries one as a field. Most
  // guides state it in prose instead; community3dLogic reads both.
  ageRestriction?: string;
}
export interface City {
  slug: string; name: string; county?: string; intro: string; overview: string;
  faq: Faq[]; neighborhoodsHtml?: string; image?: string; imageIllustrative?: boolean; subdivisions: Subdivision[];
}
// Feature switches. Defaults mirror lib/store.js exactly:
// broken/unconfigured OFF, working ON. The server is the enforcement
// point; the client only hides/disables entry points. Marina AI has no
// switch here and stays dormant under the owner's no-AI rule.
export interface FeatureFlags {
  emailNotifications: boolean;
  savedSearchAlerts: boolean;
  campaigns: boolean;
  smsAlerts: boolean;
  mcp: boolean;
  socialSignIn: boolean;
  blog: boolean;
  openHouses: boolean;
  leadDistribution: boolean;
  crmWebhook: boolean;
  retargeting: boolean;
  behavioralTriggers: boolean;
  agentPages: boolean;
  registrationGate: boolean;
  portal: boolean;
  liveChat: boolean;
  joyChat: boolean;
  contactForm: boolean;
  sellerEstimate: boolean;
  soldDisplay: boolean;
  // Calculated market statistics, pending the owner's BeachesMLS question.
  marketDerivatives: boolean;
  // Public meaning: switch on AND a Google key configured. The client
  // never sees the switch alone, so it can't render a broken button.
  community3d: boolean;
}
export const DEFAULT_FEATURES: FeatureFlags = {
  emailNotifications: false,
  savedSearchAlerts: false,
  campaigns: false,
  smsAlerts: false,
  mcp: false,
  socialSignIn: false,
  blog: true,
  openHouses: false,
  leadDistribution: false,
  crmWebhook: false,
  retargeting: false,
  behavioralTriggers: false,
  agentPages: false,
  registrationGate: true,
  portal: true,
  liveChat: true,
  joyChat: true,
  contactForm: true,
  sellerEstimate: true,
  // Off until BeachesMLS confirms in writing; matches lib/store.js, so the
  // client never flashes sold links before /api/site answers.
  soldDisplay: false,
  marketDerivatives: true,
  community3d: false,
};
export function normalizeFeatures(input?: Partial<FeatureFlags> | null): FeatureFlags {
  const out = { ...DEFAULT_FEATURES };
  if (input && typeof input === 'object') {
    (Object.keys(DEFAULT_FEATURES) as (keyof FeatureFlags)[]).forEach((key) => {
      if (typeof input[key] === 'boolean') out[key] = input[key] as boolean;
    });
  }
  return out;
}
// A county section, from content/counties.json.
export interface County { slug: string; name: string; intro: string; overview: string; regions: { name: string; cities: string[]; text: string }[]; faq: Faq[] }
export interface SiteData {
  counties: County[];
  demo?: boolean; // hidden from search engines and labeled until SITE_LIVE=1
  config: { gateViews: number; chatbot: boolean };
  features?: Partial<FeatureFlags>;
  disclaimer: string;
  soldDisclaimer?: string; markets: { name: string; slug: string }[];
  pageSize: number;
  socials: Record<string, string>;
  branding: { navLogo: string; shortName?: string; phone?: string; brokerageName?: string; licenceLine?: string; brokerName?: string; yearsExperience?: number; images: Record<string, string> };
  pillPages: { slug: string; title: string; city: string; label: string; intro: string; overview: string; faq: Faq[]; communities?: string[] }[];
  pages: Record<string, { title?: string; body?: string; bodyHtml?: string; description?: string; heroHeadline?: string; heroSub?: string; welcomeHtml?: string }>;
  // The one methodology copy, from lib/market-methodology.js through
  // /api/site, so React and the static files can't explain the same
  // numbers two ways.
  marketMethodology?: MarketMethodology;
  communities: City[];
  blogCategories: string[];
  blogPosts: { slug: string; title: string; category: string; date: string; excerpt: string }[];
  analytics?: { metaPixelId: string; googleTagId: string };
  agents?: Array<{ slug: string; name: string; photoUrl: string; bio: string; areas: string[] }>;
}
export interface MarketMethodology {
  heading: string; intro: string; filtersHeading: string; filters: string;
  stats: Array<{ key: string; label: string; note: string; derived: boolean; method: string }>;
  caveatsHeading: string; caveats: string[]; attribution: string; derivativesOff: string;
}
export interface Listing {
  key: string; address: string; city: string; price: number; beds?: number;
  baths?: number; sqft?: number; mls?: string; photo?: string; photos?: string[]; type?: string;
  lat?: number | null; lng?: number | null; subdivision?: string; office?: string;
  associationYN?: boolean | null; associationFee?: number | null; associationFeeFrequency?: string;
  zip?: string; yearBuilt?: number | null; status?: string; daysOnMarket?: number | null;
  age55?: string; // verified | reported | listed
}
// Never-blank address label (Dec 12, 2026: a card with empty
// street address rendered an empty link). Server normalize() already
// falls back; this guards sample/portal rows too.
export function displayAddress(l: { address?: string; city?: string; zip?: string; mls?: string; subdivision?: string }): string {
  const a = String(l.address || '').trim();
  if (a) return a;
  const parts = [l.subdivision, l.city, l.zip].map((x) => String(x || '').trim()).filter(Boolean);
  const base = parts.join(', ');
  if (base && l.mls) return `${base} · MLS# ${l.mls}`;
  return base || (l.mls ? `MLS# ${l.mls}` : 'Address not listed');
}
export interface SearchParams {
  city: string; zip: string;
  // Multi-select, exact-match OR, repeated `subdivision` URL param per
  // selection; listbox options cascade from the selected city (the owner,
  // Dec 12, 2026). Legacy single-param links still parse into a
  // one-item selection.
  subdivisions: string[]; type: string;
  minPrice: string; maxPrice: string; beds: string; baths: string;
  features: string; keywords: string; minSqft: string; minYearBuilt: string;
  maxDom: string; minLotAcres: string; priceReduced: boolean; sort: string;
}
export const EMPTY_SEARCH: SearchParams = {
  city: '', zip: '', subdivisions: [], type: '', minPrice: '', maxPrice: '',
  beds: '', baths: '', features: '', keywords: '', minSqft: '',
  minYearBuilt: '', maxDom: '', minLotAcres: '', priceReduced: false,
  sort: 'price-asc',
};
export function searchToQuery(p: SearchParams): string {
  const q = new URLSearchParams();
  const put = (k: string, v: string) => { if (v) q.set(k, v); };
  put('city', p.city); put('zip', p.zip);
  (p.subdivisions || []).forEach((n) => { if (n) q.append('subdivision', n); });
  put('type', p.type); put('minPrice', p.minPrice); put('maxPrice', p.maxPrice);
  put('beds', p.beds); put('baths', p.baths); put('features', p.features);
  put('keywords', p.keywords); put('minSqft', p.minSqft);
  put('minYearBuilt', p.minYearBuilt); put('maxDom', p.maxDom);
  put('minLotAcres', p.minLotAcres);
  if (p.priceReduced) q.set('priceReduced', '1');
  q.set('sort', p.sort || 'price-asc');
  return q.toString();
}
export function queryToSearch(hash: string): SearchParams {
  const q = new URLSearchParams(hash.split('?')[1] || '');
  const feats = q.get('features') || '';
  return {
    ...EMPTY_SEARCH,
    city: q.get('city') || '', zip: q.get('zip') || '',
    subdivisions: [...q.getAll('subdivision'), ...q.getAll('subdivisions')].filter(Boolean), type: q.get('type') || '',
    minPrice: q.get('minPrice') || '', maxPrice: q.get('maxPrice') || '',
    beds: q.get('beds') || '', baths: q.get('baths') || '',
    features: feats, keywords: q.get('keywords') || '',
    minSqft: q.get('minSqft') || '', minYearBuilt: q.get('minYearBuilt') || '',
    maxDom: q.get('maxDom') || '', minLotAcres: q.get('minLotAcres') || '',
    priceReduced: q.get('priceReduced') === '1' || q.get('priceReduced') === 'true',
    sort: q.get('sort') || 'price-asc',
  };
}
export const PILLS = ['Condo', 'Single Family', 'Townhome', 'Golf', 'Waterfront', 'Pool', 'Gated', 'New'] as const;
export function pillToParams(pill: string, cur: SearchParams): SearchParams {
  const next = { ...cur };
  const feats = new Set(next.features.split(',').filter(Boolean));
  const toggle = (f: string) => { feats.has(f) ? feats.delete(f) : feats.add(f); };
  if (pill === 'Condo') next.type = next.type === 'Condo' ? '' : 'Condo';
  else if (pill === 'Single Family') next.type = next.type === 'SingleFamily' ? '' : 'SingleFamily';
  else if (pill === 'Townhome') next.type = next.type === 'Townhouse' ? '' : 'Townhouse';
  else if (pill === 'Golf') toggle('golf');
  else if (pill === 'Waterfront') toggle('waterfront');
  else if (pill === 'Pool') toggle('pool');
  else if (pill === 'Gated') toggle('gated');
  else if (pill === 'New') next.maxDom = next.maxDom === '7' ? '' : '7';
  next.features = [...feats].join(',');
  return next;
}
export function pillActive(pill: string, cur: SearchParams): boolean {
  const feats = new Set(cur.features.split(',').filter(Boolean));
  if (pill === 'Condo') return cur.type === 'Condo';
  if (pill === 'Single Family') return cur.type === 'SingleFamily';
  if (pill === 'Townhome') return cur.type === 'Townhouse';
  if (pill === 'Golf') return feats.has('golf');
  if (pill === 'Waterfront') return feats.has('waterfront');
  if (pill === 'Pool') return feats.has('pool');
  if (pill === 'Gated') return feats.has('gated');
  if (pill === 'New') return cur.maxDom === '7';
  return false;
}

// Spin-off branding: defaults = current Second Shore values;
// App overwrites from /api/site branding on load.
export const BRAND = { shortName: 'Second Shore', phone: '561-555-0155', tel: 'tel:+15615550155', brokerageName: 'Second Shore Realty', licenceLine: 'Demo site. Florida license numbers go here.', brokerName: '', yearsExperience: 0 };
export function setBrand(b?: SiteData['branding'] | null) {
  if (!b) return;
  if (b.shortName) BRAND.shortName = b.shortName;
  if (b.phone) { BRAND.phone = b.phone; BRAND.tel = 'tel:+1' + b.phone.replace(/\D/g, '').replace(/^1/, ''); }
  if (b.brokerageName) BRAND.brokerageName = b.brokerageName;
  if (b.licenceLine) BRAND.licenceLine = b.licenceLine;
  if (b.brokerName) BRAND.brokerName = b.brokerName;
  if (b.yearsExperience) BRAND.yearsExperience = b.yearsExperience;
}

// Recently Sold research page. Structured fields only.
export interface SoldListing extends Listing {
  soldPrice?: number | null; soldDate?: string | null; subdivision?: string;
  subtype?: string; daysOnMarket?: number | null; office?: string; agent?: string; zip?: string;
}
export interface SoldFilters {
  city: string; zip: string; keyword: string; subdivisions: string[]; bedsMin: string; bathsMin: string;
  sqftMin: string; sqftMax: string; priceMin: string; priceMax: string;
  days: string; dateFrom: string; dateTo: string; type: string; sort: string;
}
export const EMPTY_SOLD_FILTERS: SoldFilters = {
  city: '', zip: '', keyword: '', subdivisions: [], bedsMin: '', bathsMin: '', sqftMin: '', sqftMax: '',
  priceMin: '', priceMax: '', days: '90', dateFrom: '', dateTo: '', type: '', sort: 'date-desc',
};
export function soldFiltersToQuery(f: SoldFilters): string {
  const q = new URLSearchParams();
  (Object.keys(f) as (keyof SoldFilters)[]).forEach((k) => {
    if (k === 'subdivisions') { (f.subdivisions || []).forEach((n) => { if (n) q.append('subdivision', n); }); return; }
    const v = f[k]; if (typeof v === 'string' && v) q.set(k, v);
  });
  return q.toString();
}
export function queryToSoldFilters(hash: string): SoldFilters {
  const q = new URLSearchParams(hash.split('?')[1] || '');
  const out = { ...EMPTY_SOLD_FILTERS, subdivisions: [] as string[] };
  (Object.keys(out) as (keyof SoldFilters)[]).forEach((k) => {
    if (k === 'subdivisions') return;
    const v = q.get(k); if (v != null) (out as Record<string, unknown>)[k] = v;
  });
  out.subdivisions = [...q.getAll('subdivision'), ...q.getAll('subdivisions')].filter(Boolean);
  // Legacy Dec 11 links: keyword=Mansfield stays a keyword (substring);
  // subdivision=X becomes an exact one-item selection.
  return out;
}
