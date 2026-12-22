'use strict';
/* The counties this site covers, from content/counties.json. One list, so
   the feed query, the row check, the county sections and the page wording
   can't disagree. feedName is the CountyOrParish value in the MLS. A new
   county needs an entry there, plus its cities in communities-seed.json
   and its communities in age55-communities.json. */
const COUNTIES = require('../content/counties.json');
const FEED_NAMES = COUNTIES.map((c) => c.feedName);
const COUNTY_CLAUSE = FEED_NAMES.length === 1
  ? `CountyOrParish eq '${FEED_NAMES[0]}'`
  : '(' + FEED_NAMES.map((n) => `CountyOrParish eq '${n}'`).join(' or ') + ')';
// A row with no county on it passes: the query was already county-scoped.
const servedCounty = (name) => !name || FEED_NAMES.includes(name);
// "Palm Beach County", or "Palm Beach, Broward and Martin counties".
function areaName(list = COUNTIES) {
  const names = list.map((c) => c.name.replace(/ County$/, ''));
  if (names.length < 2) return list.length ? list[0].name : '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} counties`;
}
// A short name for titles, where five county names won't fit.
function regionName(list = COUNTIES) {
  return list.length > 1 ? 'Southeast Florida' : `${areaName(list)}, Florida`;
}

/* Cities the MLS spells in more than one way. The first spelling is the one
   this site shows. A search asks the feed for all of them. */
const CITY_SPELLINGS = [
  ['Port St. Lucie', 'Port Saint Lucie', 'Port St Lucie'],
  ['Hallandale Beach', 'Hallandale'],
  ['Dania Beach', 'Dania'],
];
const lower = (name) => String(name || '').toLowerCase().replace(/\s+/g, ' ').trim();
const SPELLING_OF = new Map(CITY_SPELLINGS.flatMap((list) => list.map((x) => [lower(x), list])));
// Every spelling of a city, the city itself when it has only one.
const citySpellings = (name) => SPELLING_OF.get(lower(name)) || [String(name || '').trim()];
// One comparable form, so "Port Saint Lucie" equals "Port St. Lucie".
const cityKey = (name) => lower(citySpellings(name)[0]);
const shownCity = (name) => citySpellings(name)[0];
function cityClause(names) {
  const all = [...new Set((Array.isArray(names) ? names : [names]).flatMap(citySpellings))].filter(Boolean)
    .map((x) => `City eq '${x.replace(/'/g, "''")}'`);
  return all.length === 1 ? all[0] : `(${all.join(' or ')})`;
}
module.exports = { COUNTIES, FEED_NAMES, COUNTY_CLAUSE, servedCounty, areaName, regionName, citySpellings, cityKey, shownCity, cityClause };
