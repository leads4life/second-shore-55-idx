import type { SearchParams } from './types';
import { EMPTY_SEARCH } from './types';

// Saved-search UX helpers:
// human criteria chips + an auto-suggested name, derived only from the
// structured criteria the visitor picked. No AI, no free-text parsing.
export type CriteriaLike = Partial<SearchParams> & Record<string, unknown>;

export const ALERT_FREQUENCIES = ['Daily', 'Weekly', 'Bi-weekly', 'Monthly', 'Off'] as const;

const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number') ? String(v).trim() : '';
export function subdivisionsOf(c: CriteriaLike): string[] {
  if (Array.isArray(c.subdivisions)) return c.subdivisions.map(str).filter(Boolean);
  return str(c.subdivision).split(',').map((s) => s.trim()).filter(Boolean);
}
const moneyShort = (v: unknown): string => {
  const n = Number(str(v).replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 1000000) return `$${(n / 1000000).toFixed(n % 1000000 ? 2 : 0)}M`;
  return `$${Math.round(n / 1000)}k`;
};
const typeLabel = (v: unknown): string => {
  const t = str(v);
  const map: Record<string, string> = { SingleFamily: 'Single family', Condo: 'Condo', Townhouse: 'Townhome', MultiFamily: 'Multi-family', Land: 'Land' };
  return map[t] || t;
};

export function criteriaChips(c: CriteriaLike): string[] {
  const chips: string[] = [];
  subdivisionsOf(c).forEach((s) => chips.push(s));
  if (str(c.city)) chips.push(str(c.city));
  if (str(c.zip)) chips.push(`ZIP ${str(c.zip)}`);
  if (typeLabel(c.type)) chips.push(typeLabel(c.type));
  const min = moneyShort(c.minPrice), max = moneyShort(c.maxPrice);
  if (min && max) chips.push(`${min}–${max}`);
  else if (max) chips.push(`Up to ${max}`);
  else if (min) chips.push(`${min}+`);
  if (str(c.beds)) chips.push(`${str(c.beds)}+ bd`);
  if (str(c.baths)) chips.push(`${str(c.baths)}+ ba`);
  if (str(c.minSqft)) chips.push(`${Number(str(c.minSqft)).toLocaleString()}+ sq ft`);
  if (str(c.minYearBuilt)) chips.push(`Built ${str(c.minYearBuilt)}+`);
  if (str(c.maxDom)) chips.push(`≤${str(c.maxDom)} days on market`);
  if (str(c.minLotAcres)) chips.push(`${str(c.minLotAcres)}+ acres`);
  if (c.priceReduced === true || str(c.priceReduced) === '1') chips.push('Price reduced');
  str(c.features).split(',').map((s) => s.trim()).filter(Boolean)
    .forEach((f) => chips.push(f.charAt(0).toUpperCase() + f.slice(1)));
  if (str(c.keywords)) chips.push(`“${str(c.keywords)}”`);
  return chips.length ? chips : ['All 55+ homes'];
}

export function suggestedSearchName(c: CriteriaLike): string {
  const subs = subdivisionsOf(c);
  const place = subs.length
    ? subs[0] + (subs.length > 1 ? ` +${subs.length - 1} more` : '')
    : str(c.city) || (str(c.zip) ? `ZIP ${str(c.zip)}` : 'All 55+ areas');
  const parts = [place];
  if (str(c.beds)) parts.push(`${str(c.beds)}+ bd`);
  if (typeLabel(c.type)) parts.push(typeLabel(c.type));
  const min = moneyShort(c.minPrice), max = moneyShort(c.maxPrice);
  if (min && max) parts.push(`${min}–${max}`);
  else if (max) parts.push(`up to ${max}`);
  else if (min) parts.push(`${min}+`);
  return parts.join(' · ').slice(0, 80);
}

// Stored criteria -> replayable SearchParams (subdivisions array kept,
// legacy comma string split, unknown keys dropped).
export function criteriaToParams(c: CriteriaLike): SearchParams {
  const out: SearchParams = { ...EMPTY_SEARCH, subdivisions: subdivisionsOf(c) };
  (Object.keys(EMPTY_SEARCH) as (keyof SearchParams)[]).forEach((k) => {
    if (k === 'subdivisions' || k === 'priceReduced') return;
    const v = str(c[k]);
    if (v) (out as unknown as Record<string, unknown>)[k] = v;
  });
  out.priceReduced = c.priceReduced === true || str(c.priceReduced) === '1';
  return out;
}
