import { useId, useMemo, useRef, useState } from 'react';
import type { City } from './types';
import { subdivisionLabel, useSubdivisionRoster } from './SubdivisionSelect';

// One-box grouped typeahead with chips (the owner, Dec 12, 2026 — modeled on
// BoomTown SearchCharlotte / CINC / BoldTrail studies): one search box,
// grouped suggestions (Cities / Subdivisions / ZIP), multi-select
// removable chips. Structured values only:
// typing only filters known lists — cities from /api/site communities,
// subdivisions from the /api/subdivisions roster, a typed 5-digit ZIP
// as a structured ZIP value. Free text is never interpreted and never
// silently dropped (the CINC flaw): unmatched text stays visible with
// a "No match — pick from the list" message and is not searched.
// Chips write the existing params: city (single, replacing), zip
// (single), subdivisions[] (OR, repeated subdivision= in the URL), so
// old links and the city-cascade listbox stay in sync both ways.
export interface PlaceSelection { city: string; zip: string; subdivisions: string[] }

type Suggestion =
  | { kind: 'city'; value: string; label: string }
  | { kind: 'subdivision'; value: string; label: string }
  | { kind: 'zip'; value: string; label: string };

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

export function PlaceTypeahead({ cities, extraCities = [], value, onChange, label = 'City, community or ZIP', placeholder = 'Type a city, community or ZIP…', variant }: {
  cities: City[];
  // Search-only city names not in the guide list (e.g. Lake Worth).
  extraCities?: string[];
  value: PlaceSelection;
  onChange: (next: PlaceSelection) => void;
  label?: string;
  placeholder?: string;
  variant?: 'hero';
}) {
  const roster = useSubdivisionRoster(cities);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [msg, setMsg] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const listId = `placeList-${uid}`;

  const cityNames = useMemo(() => {
    const names = cities.map((c) => c.name);
    for (const n of extraCities) if (!names.includes(n)) names.push(n);
    return names.sort((a, b) => a.localeCompare(b));
  }, [cities, extraCities]);

  const groups = useMemo((): { title: string; items: Suggestion[] }[] => {
    const q = norm(query);
    if (q.length < 2) return [];
    const rank = (name: string) => (norm(name).startsWith(q) ? 0 : 1);
    const match = (name: string) => norm(name).includes(q);
    const cityItems: Suggestion[] = cityNames
      .filter((n) => match(n) && n !== value.city)
      .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
      .slice(0, 6)
      .map((n) => ({ kind: 'city', value: n, label: n }));
    const subItems: Suggestion[] = roster
      .filter((n) => (match(n) || match(subdivisionLabel(n))) && !value.subdivisions.includes(n))
      .sort((a, b) => rank(subdivisionLabel(a)) - rank(subdivisionLabel(b)) || subdivisionLabel(a).localeCompare(subdivisionLabel(b)))
      .slice(0, 10)
      .map((n) => ({ kind: 'subdivision', value: n, label: subdivisionLabel(n) }));
    const zipItems: Suggestion[] = /^\d{5}$/.test(q) && q !== value.zip
      ? [{ kind: 'zip', value: q, label: q }]
      : [];
    return [
      { title: 'Cities', items: cityItems },
      { title: 'Subdivisions', items: subItems },
      { title: 'ZIP', items: zipItems },
    ].filter((g) => g.items.length > 0);
  }, [query, cityNames, roster, value]);

  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const showList = open && norm(query).length >= 2;

  const pick = (s: Suggestion) => {
    if (s.kind === 'city') onChange({ ...value, city: s.value });
    else if (s.kind === 'zip') onChange({ ...value, zip: s.value });
    else if (!value.subdivisions.includes(s.value)) onChange({ ...value, subdivisions: [...value.subdivisions, s.value] });
    setQuery(''); setActive(-1); setMsg(''); setOpen(false);
    inputRef.current?.focus();
  };

  const noMatch = () => setMsg(`No match for “${query.trim()}” — pick from the list, or clear it. It will not be searched as typed.`);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!flat.length) return;
      e.preventDefault(); setOpen(true);
      setActive((a) => {
        const next = e.key === 'ArrowDown' ? a + 1 : a - 1;
        return next < 0 ? flat.length - 1 : next >= flat.length ? 0 : next;
      });
    } else if (e.key === 'Enter') {
      // Never let unmatched typed text submit as a search (CINC flaw).
      if (!query.trim()) return;
      e.preventDefault();
      const exact = flat.find((s) => norm(s.label) === norm(query) || norm(s.value) === norm(query));
      const chosen = (active >= 0 && flat[active]) || exact || (flat.length === 1 ? flat[0] : undefined);
      if (chosen) pick(chosen);
      else { setOpen(true); noMatch(); }
    } else if (e.key === 'Escape') {
      setOpen(false); setActive(-1);
    } else if (e.key === 'Backspace' && !query) {
      // Remove the last chip, subdivision first, then ZIP, then city.
      if (value.subdivisions.length) onChange({ ...value, subdivisions: value.subdivisions.slice(0, -1) });
      else if (value.zip) onChange({ ...value, zip: '' });
      else if (value.city) onChange({ ...value, city: '' });
    }
  };

  const chips: { key: string; label: string; remove: () => void }[] = [
    ...(value.city ? [{ key: 'city', label: value.city, remove: () => onChange({ ...value, city: '' }) }] : []),
    ...(value.zip ? [{ key: 'zip', label: `ZIP ${value.zip}`, remove: () => onChange({ ...value, zip: '' }) }] : []),
    ...value.subdivisions.map((n) => ({
      key: `sub-${n}`, label: subdivisionLabel(n),
      remove: () => onChange({ ...value, subdivisions: value.subdivisions.filter((x) => x !== n) }),
    })),
  ];

  let flatIndex = -1;
  return (
    <div className={`placeTypeahead${variant === 'hero' ? ' placeTypeaheadHero' : ''}`}>
      <label className="placeTypeaheadLabel" htmlFor={`placeInput-${uid}`}>{label}</label>
      {chips.length > 0 && (
        <div className="placeChips" aria-label="Selected places">
          {chips.map((c) => (
            <span key={c.key} className="placeChip">{c.label}
              <button type="button" className="placeChipRemove" aria-label={`Remove ${c.label}`} onClick={c.remove}>×</button>
            </span>
          ))}
        </div>
      )}
      <div className="placeTypeaheadBox">
        <input
          ref={inputRef}
          id={`placeInput-${uid}`}
          value={query}
          placeholder={placeholder}
          autoComplete="off"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={showList && active >= 0 ? `${listId}-opt-${active}` : undefined}
          aria-autocomplete="list"
          onChange={(e) => { setQuery(e.target.value); setOpen(true); setActive(-1); setMsg(''); }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            setOpen(false); setActive(-1);
            if (query.trim() && !flat.some((s) => norm(s.label) === norm(query) || norm(s.value) === norm(query))) noMatch();
          }}
          onKeyDown={onKeyDown}
        />
        {showList && (
          <div className="placeSuggestions" id={listId} role="listbox" aria-label="Place suggestions">
            {groups.length === 0
              ? <p className="placeNoMatch" role="status">No match — pick from the list. Try a city or subdivision name, or a 5-digit ZIP.</p>
              : groups.map((g) => (
                <div key={g.title} className="placeGroup" role="group" aria-label={g.title}>
                  <div className="placeGroupTitle">{g.title}</div>
                  {g.items.map((s) => {
                    flatIndex += 1;
                    const i = flatIndex;
                    return (
                      <button
                        key={`${s.kind}-${s.value}`}
                        type="button"
                        id={`${listId}-opt-${i}`}
                        role="option"
                        aria-selected={i === active}
                        className={`placeOption${i === active ? ' placeOptionActive' : ''}`}
                        onMouseDown={(e) => { e.preventDefault(); pick(s); }}
                        onMouseEnter={() => setActive(i)}
                      >{s.label}</button>
                    );
                  })}
                </div>
              ))}
          </div>
        )}
      </div>
      {msg && <span className="placeTypeaheadMsg" role="status">{msg}</span>}
    </div>
  );
}
