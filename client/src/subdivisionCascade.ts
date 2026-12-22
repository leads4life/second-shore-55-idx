import type { City } from './types';

// City-triggered subdivision cascade (the owner, Dec 12, 2026 4:03 PM:
// "THE SUBDIVISONS ALL POPLULATE AT ONCE THEY NEED TO BE TRIGGERED BY
// THE CITY"). This supersedes the Standard region-wide listbox
// modeled earlier the same day: the listbox now stays empty until a
// city is picked, then shows only that city's subdivisions. The
// one-box typeahead is unchanged — typing triggers it, so hero
// searches like "Mansfield" still work without a city.
//
// Options come from the guide roster (cities[].subdivisions, clean
// names exactly as the roster seed in lib/subdivisions.js makes them)
// plus, for Boca Raton, the 16 Century Village sections as their feed
// names ("Mansfield at Century Village"), deduped. Keep CV_SECTIONS
// in sync with lib/subdivisions.js.
export const CV_SECTIONS = ['Ainslie', 'Brighton', 'Cornwall', 'Dorset', 'Exeter', 'Fanshaw', 'Guildford', 'Hythe', 'Lincoln', 'Mansfield', 'Newcastle', 'Preston', 'Rexford', 'Suffolk', 'Wolverton', 'Yarmouth'];

const cleanGuideName = (name: string): string =>
  String(name || '').replace(/\s*\([^)]*\)\s*$/, '').trim();

const normCity = (name: string): string =>
  String(name || '').toLowerCase().replace(/\s+/g, ' ').trim();

// Subdivisions for one city, sorted. No city (or a city with no guide
// roster, e.g. search-only Lake Worth) = empty list; the
// listbox prompts for a city instead of populating region-wide.
export function citySubdivisions(cities: City[], city: string): string[] {
  const wanted = normCity(city);
  if (!wanted) return [];
  const found = (cities || []).find((c) => normCity(c.name) === wanted);
  if (!found) return [];
  const names = new Set<string>();
  for (const s of found.subdivisions || []) {
    const n = cleanGuideName(s.name);
    if (n) names.add(n);
  }
  if (wanted === 'boca raton') {
    for (const section of CV_SECTIONS) names.add(`${section} at Century Village`);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

// On a city change, keep only selections that exist in the new city.
// No city = keep everything: selections from old links (or a hero
// typeahead pick with no city) stay visible and removable.
export function pruneSubdivisions(cities: City[], city: string, value: string[]): string[] {
  if (!normCity(city)) return value;
  const allowed = new Set(citySubdivisions(cities, city));
  return (value || []).filter((v) => allowed.has(v));
}
