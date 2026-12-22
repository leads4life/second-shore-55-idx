// Visitor wording shared with the page files Google reads
// (lib/static-pages.js). Both use lib/site-copy.json, so they can't drift.
import COPY from '../../lib/site-copy.json';
import type { SiteData } from './types';
import { BRAND } from './types';
type Key = keyof typeof COPY;
let area = '';
let region = '';
export function setArea(counties: SiteData['counties']): void {
  const names = (counties || []).map((c) => c.name.replace(/ County$/, ''));
  region = names.length > 1 ? 'Southeast Florida' : `${(counties || [])[0]?.name || ''}, Florida`;
  area = names.length < 2 ? ((counties || [])[0]?.name || '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} counties`;
}
export function areaName(): string { return area; }
export function regionName(): string { return region; }
export function t(key: Key, vars: Record<string, string | number> = {}): string {
  const all: Record<string, string | number> = { brand: BRAND.brokerageName, short: BRAND.shortName, area, region, ...vars };
  return COPY[key].replace(/\{(\w+)\}/g, (m, k: string) => (all[k] !== undefined ? String(all[k]) : m));
}
