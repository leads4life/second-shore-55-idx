// Listing detail upgrade fixtures: mortgage math,
// HOA frequency conversion, detail wiring. No live feed.
const fs = require('fs');
const path = require('path');
let failures = 0;
const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) failures++; };

(async () => {
  const { monthlyPayment, hoaMonthly } = await import('../client/src/mortgage.ts');
  const base = { price: 400000, downPayment: 80000, ratePct: 6.5, termYears: 30, taxMonthly: 333, insuranceMonthly: 117, hoaMonthly: 250 };
  const r = monthlyPayment(base);
  check('loan amount', r && r.loanAmount === 320000);
  check('P&I 320k 6.5% 30yr ≈ $2,023', r && Math.abs(r.principalInterest - 2022.62) < 1);
  check('total = P&I + tax + ins + HOA', r && Math.abs(r.totalMonthly - (r.principalInterest + 700)) < 0.01);
  const r15 = monthlyPayment({ ...base, termYears: 15 });
  check('15yr P&I higher than 30yr', r15 && r15.principalInterest > r.principalInterest);
  const r0 = monthlyPayment({ ...base, ratePct: 0 });
  check('0% rate = loan/n', r0 && Math.abs(r0.principalInterest - 320000 / 360) < 0.01);
  check('down >= price rejected', monthlyPayment({ ...base, downPayment: 400000 }) === null);
  check('bad term rejected', monthlyPayment({ ...base, termYears: 25 }) === null);
  check('negative extra rejected', monthlyPayment({ ...base, hoaMonthly: -1 }) === null);
  check('HOA monthly', hoaMonthly(300, 'Monthly').monthly === 300);
  check('HOA quarterly /3', hoaMonthly(900, 'Quarterly').monthly === 300);
  check('HOA annually /12', hoaMonthly(3600, 'Annually').monthly === 300);
  check('HOA semi-annually /6', hoaMonthly(1800, 'Semi-Annually').monthly === 300);
  check('HOA unknown frequency assumed monthly + flagged', hoaMonthly(300, '').assumedMonthly === true);
  check('HOA absent = 0', hoaMonthly(null, '').monthly === 0);

  const pages = fs.readFileSync(path.join(__dirname, '../client/src/Pages.tsx'), 'utf8');
  check('similar homes one search call, exclude self, cap 8',
    pages.includes('searchListings(params, 1)') && pages.includes('r.key !== l.key') && pages.includes('.slice(0, 8)'));
  check('sold link prefilled subdivision+city', pages.includes('/sold?') && pages.includes("days: '90'"));
  check('guide links from site communities', pages.includes('site.communities') && pages.includes('`/community/${c.slug}/${sd.slug}`'));
  check('schools only if payload carries them', pages.includes('extra.elementarySchool') && pages.includes('schools.length ?'));
  check('tax/ins labelled estimates', pages.includes('Property taxes $/mo (estimate)') && pages.includes('editable estimates (not in the feed)'));
  check('rail tour/contact/favorite/share present',
    pages.includes('Request a tour') && pages.includes('Contact agent') && pages.includes('♥ Favorite') && pages.includes('↗ Share'));
  const spark = fs.readFileSync(path.join(__dirname, '../lib/spark.js'), 'utf8');
  check('feed SELECT + normalize HOA frequency',
    spark.includes('AssociationFeeFrequency') && spark.includes('associationFeeFrequency: r.AssociationFeeFrequency'));

  console.log(failures ? `\n${failures} FAILURES` : '\nALL PASS');
  process.exit(failures ? 1 : 0);
})();
