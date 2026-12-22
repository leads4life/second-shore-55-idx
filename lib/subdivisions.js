'use strict';
/* The community picker's list of names. It starts from the guides in
   content/communities-seed.json plus the 16 sections of Century Village
   in Boca Raton, and grows as the feed is read: one page of 100 names at
   a time, saved on disk, stopping when the feed says to slow down. Only
   names that pass the 55+ check are added (lib/spark.js). Names are kept
   exactly as the MLS spells them, and several picks are combined with OR. */

// Century Village Boca Raton sections: roster names are
// "<Section> at Century Village"; the feed records them ALL-CAPS with
// suffixes/truncation ("MANSFIELD AT CENTURY VILLAGE CONDO",
// "MANSFIELD AT CENTURY VILL" — verified live Dec 12, 2026), which
// matchesSubdivisions below normalizes. List corroborated by Echo Fine Properties,
// Tom Day Properties, and Paul Saperstein Homes Century Village guides.
const CV_SECTIONS = ['Ainslie', 'Brighton', 'Cornwall', 'Dorset', 'Exeter', 'Fanshaw', 'Guildford', 'Hythe', 'Lincoln', 'Mansfield', 'Newcastle', 'Preston', 'Rexford', 'Suffolk', 'Wolverton', 'Yarmouth'];
const cvFeedName = (section) => `${section} at Century Village`;

const cleanGuideName = (name) => String(name || '').replace(/\s*\([^)]*\)\s*$/, '').trim();

// Standard ordering: per letter, the ALL-CAPS block first, then the
// Title-Case block; alphabetical within each block. Case variants stay
// separate entries (exact-match values), they just sort near each other.
function rosterSort(a, b) {
  const la = String(a).charAt(0).toUpperCase(), lb = String(b).charAt(0).toUpperCase();
  if (la !== lb) return la < lb ? -1 : 1;
  const capsA = a === a.toUpperCase() && /[A-Z]/.test(a) ? 0 : 1;
  const capsB = b === b.toUpperCase() && /[A-Z]/.test(b) ? 0 : 1;
  if (capsA !== capsB) return capsA - capsB;
  return String(a).localeCompare(String(b));
}

function dedupeSorted(names) {
  const seen = new Set(); const out = [];
  for (const n of names || []) {
    const v = String(n || '').trim().slice(0, 160);
    if (!v || seen.has(v)) continue;
    seen.add(v); out.push(v);
  }
  return out.sort(rosterSort);
}

// Seed from the guide roster we already have + Century Village sections
// (as their feed names, so exact matching works; the UI labels them
// "Mansfield (Century Village)").
function seedRoster(communities) {
  const names = [];
  for (const c of communities || []) {
    for (const s of c.subdivisions || []) {
      if (s.published === false) continue;
      const n = cleanGuideName(s.name);
      if (n) names.push(n);
    }
  }
  for (const section of CV_SECTIONS) names.push(cvFeedName(section));
  return dedupeSorted(names);
}

function mergeRoster(existing, incoming) {
  return dedupeSorted([...(existing || []), ...(incoming || [])]);
}

// Selected subdivisions from any caller shape: array, repeated params
// already collected, or a legacy single string. Empty / "All" = no filter.
function normalizeSelection(input) {
  const raw = Array.isArray(input) ? input : (input == null || input === '' ? [] : [input]);
  const out = [];
  for (const v of raw) {
    const s = String(v || '').trim().slice(0, 160);
    if (!s || s.toLowerCase() === 'all') continue;
    if (!out.includes(s)) out.push(s);
  }
  return out.slice(0, 25);
}

// Selection OR (Standard), normalized because our roster
// seed carries guide names while the feed carries raw variants:
// case-insensitive, trailing CONDO/CONDOMINIUM ignored (feed:
// "MANSFIELD AT CENTURY VILLAGE CONDO"), and feed truncations count
// ("MANSFIELD AT CENTURY VILL"). A longer distinct name does NOT match
// ("... Village North" is a different section).
// Legacy single keyword links (e.g. keyword=Mansfield from Dec 11) keep
// the old substring behaviour ONLY when no selection is present.
const normSub = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim()
  .replace(/\s+(condo|condominium)$/, '');
function subMatches(rowSubdivision, selectedName) {
  const row = normSub(rowSubdivision); const sel = normSub(selectedName);
  if (!row || !sel) return false;
  if (row === sel) return true;
  // Feed truncation: row is a long prefix of the selected name.
  if (row.length >= 12 && sel.startsWith(row)) return true;
  return false;
}
function matchesSubdivisions(rowSubdivision, selected, legacyKeyword) {
  const sel = normalizeSelection(selected);
  const sub = String(rowSubdivision || '');
  if (sel.length) return sel.some((s) => subMatches(sub, s));
  const kw = String(legacyKeyword || '').trim().toLowerCase();
  if (kw) return sub.toLowerCase().includes(kw);
  return true;
}

module.exports = { CV_SECTIONS, cvFeedName, cleanGuideName, rosterSort, dedupeSorted, seedRoster, mergeRoster, normalizeSelection, matchesSubdivisions };
