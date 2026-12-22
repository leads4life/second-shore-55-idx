'use strict';
/*
 * How the 55+ market numbers are worked out, in one place. The math is in
 * lib/spark.js marketStats(). The page files, the React pages and the
 * /api/market answer all print these words, so change them together with
 * the math. The marketDerivatives switch hides the calculated numbers
 * until BeachesMLS confirms its IDX agreement allows them.
 */

const MARKET_STATS = [
  {
    key: 'activeCount', label: 'Active 55+ listings', derived: false,
    note: 'Homes for sale now in this city\'s 55+ communities.',
    method: 'The feed counts its Active homes that pass the same 55+ filter the search page uses. If the search shows a home, it is in this count.',
  },
  {
    key: 'medianPrice', label: 'Middle asking price', derived: true,
    note: 'Half the 55+ homes ask more than this, half ask less.',
    method: 'The site sorts the matching homes by price and takes the one in the middle. With an even number it averages the two in the middle. If the feed does not return them, you see a dash.',
  },
  {
    key: 'newLast7Days', label: 'Listed in the past 7 days', derived: false,
    note: 'New this week and still for sale.',
    method: 'Homes with a listing date in the past seven days that are still Active. A home that went under contract in the same week is not counted.',
  },
  {
    key: 'daysOnMarket', label: 'Middle days on market', derived: true,
    note: 'How long the middle home has been listed.',
    method: 'Worked out like the middle price, from homes that report the field. If the feed will not sort by it, the site uses the 50 homes updated most recently and the card says so. That group leans toward newer listings.',
  },
];

const MARKET_CAVEATS = [
  'Condos, villas and detached houses are counted together. A city with one very large condo village will show a lower middle price than a city of newer houses, even if similar homes cost the same in both.',
  'These are asking prices. What a home sells for can be higher or lower. Closed sales inside your own community are a better guide to value.',
  'Some of these cities have only one or two 55+ communities. When fewer than about ten homes are for sale, one listing can move the middle price a lot.',
  'The city comes from the listing. West of the Turnpike, a mailing city often covers unincorporated land outside that city\'s limits, and those homes are included.',
];

const MARKET_FILTERS = 'Active homes for sale in a 55+ community. A home qualifies when the MLS record marks it as verified 55+ housing. It also qualifies when the record says 55+ but unverified, or says nothing, and the community is on the list we checked against association, builder and other published sources. A record that says "No" is left out. Rentals, land and commercial property are never included.';

function marketMethodology(brokerageName) {
  const who = String(brokerageName || '').trim() || 'this brokerage';
  return {
    heading: 'Where these numbers come from',
    intro: 'The site asks BeachesMLS for these figures when someone opens the page, then keeps the answer for up to four hours.',
    filtersHeading: 'Which homes are counted',
    filters: MARKET_FILTERS,
    stats: MARKET_STATS.map((s) => ({ key: s.key, label: s.label, note: s.note, derived: s.derived, method: s.method })),
    caveatsHeading: 'Before you rely on them',
    caveats: MARKET_CAVEATS.slice(),
    attribution: `${who} worked out these figures from BeachesMLS listing data. BeachesMLS has not checked or endorsed them. Listing data is deemed reliable but not guaranteed.`,
    derivativesOff: 'The middle price and days on market are switched off for now. The counts below still match the search page.',
  };
}

// The days-on-market card names its own basis. 'all' is the true median;
// 'recent50' is the labelled sample; anything else gets the generic label
// and, in practice, a dash.
function daysOnMarketLabel(basis, sampleSize) {
  if (basis === 'all') return 'Middle days on market';
  if (basis === 'recent50') {
    const n = Number(sampleSize) > 0 ? Math.round(Number(sampleSize)) : 50;
    return `Middle days on market (${n} most recently updated homes)`;
  }
  return 'Middle days on market';
}

module.exports = { MARKET_STATS, MARKET_CAVEATS, MARKET_FILTERS, marketMethodology, daysOnMarketLabel };
