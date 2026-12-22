import { useEffect, useMemo, useRef, useState } from 'react';
import type { City } from './types';
import { getSubdivisions } from './api';
import { citySubdivisions, pruneSubdivisions } from './subdivisionCascade';

// Subdivision control: multi-select listbox, "All" default,
// Ctrl/Cmd-click for multiple, exact-match OR filtering server-side.
// City-triggered cascade (the owner, Dec 12, 2026 4:03 PM, superseding the
// Standard region-wide listbox from earlier that day): nothing
// populates until a city is picked, then only that city's
// subdivisions load (guide roster + Century Village sections for
// Boca Raton — see subdivisionCascade.ts). Selections from old links
// stay visible/removable even with no city; changing city prunes
// selections that don't exist in the new city.
const CV_LABEL = /^(.+) at Century Village$/;
export function subdivisionLabel(name: string): string {
  const m = name.match(CV_LABEL);
  return m ? `${m[1]} (Century Village)` : name;
}

let rosterCache: string[] | null = null;

// Shared roster loader: guide-seed names instantly, then the full
// GET /api/subdivisions roster (seed + feed-grown) when it arrives.
// Used by the one-box typeahead (PlaceTypeahead) only — typing
// triggers it, so it stays region-wide. The listbox below does NOT
// use it; it cascades from the selected city.
export function useSubdivisionRoster(cities: City[]): string[] {
  const seed = () => {
    const names = new Set<string>();
    for (const c of cities) for (const s of c.subdivisions) {
      const n = s.name.replace(/\s*\([^)]*\)\s*$/, '').trim();
      if (n) names.add(n);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  };
  const [options, setOptions] = useState<string[]>(() => rosterCache || seed());
  useEffect(() => {
    if (rosterCache) { setOptions(rosterCache); return; }
    let live = true;
    getSubdivisions()
      .then((d) => { if (live && d.subdivisions?.length) { rosterCache = d.subdivisions; setOptions(d.subdivisions); } })
      .catch(() => { /* seed list stays */ });
    return () => { live = false; };
  }, []);
  return options;
}

export function SubdivisionSelect({ cities, city = '', value, onChange, label = 'Subdivision' }: {
  cities: City[]; city?: string; value: string[]; onChange: (next: string[]) => void; label?: string;
}) {
  const options = useMemo(() => citySubdivisions(cities, city), [cities, city]);
  // Selected values outside the city's list (old links, hero typeahead
  // picks with no city) stay visible so they can be removed.
  const shown = useMemo(() => {
    const all = new Set(options);
    for (const v of value) if (v) all.add(v);
    return [...all].sort((a, b) => a.localeCompare(b));
  }, [options, value]);

  // Prune on city CHANGE only — never on mount, so a shared link
  // carrying city + a feed-grown subdivision name keeps its selection.
  const prevCity = useRef(city);
  useEffect(() => {
    if (prevCity.current === city) return;
    prevCity.current = city;
    if (!city) return;
    const kept = pruneSubdivisions(cities, city, value);
    if (kept.length !== value.length) onChange(kept);
  }, [city, cities, value, onChange]);

  const handle = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const picked = [...e.target.selectedOptions].map((o) => o.value).filter(Boolean);
    onChange(picked);
  };
  const help = !city
    ? 'Pick a city first — its communities load here.'
    : options.length
      ? `Subdivisions in ${city}. To select multiple items, hold down the control (command on Mac) key while selecting.`
      : `No subdivision list for ${city} yet — use the search box above to pick a subdivision by name.`;
  return (
    <label className="subdivisionField">{label}
      <select
        multiple
        size={!city && value.length === 0 ? 1 : Math.min(10, Math.max(3, shown.length + 1))}
        value={value}
        onChange={handle}
        disabled={!city && value.length === 0}
        aria-label="Subdivision"
      >
        <option value="">All</option>
        {shown.map((n) => <option key={n} value={n}>{subdivisionLabel(n)}</option>)}
      </select>
      <span className="subdivisionHelp">{help}</span>
    </label>
  );
}
