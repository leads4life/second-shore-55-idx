"use strict";
// Run: node scripts/test-content-guard.js
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { checkContent, summarize } = require("../lib/content-guard");

const guide = {
  name: "Example Bay",
  intro: "Example Bay is a gated community of 300 homes near the Intracoastal.",
  overview:
    "HOA fees run about $420 a month. Homes typically sell for around $700,000. " +
    "It's zoned for Example Elementary School, and there's no HOA approval required for pets. " +
    "The clubhouse was renovated in 2019 for $4 million. " +
    "Streets are lined with mature oaks, and most houses date to the 1980s.",
  faq: [{ q: "Is it safe?", a: "It's a safe, family-friendly neighborhood with strong demand." }],
};

const warnings = checkContent(guide, { scope: "sub", slug: "example/example-bay" });
const categories = warnings.map((w) => w.category);
assert(categories.includes("gate_and_security"), "gated should warn");
assert.strictEqual(categories.filter((c) => c === "money_reliance").length, 2, "fee and price should both warn");
assert(categories.includes("schools"), "school assignment should warn");
assert(categories.includes("historical_dollar_review"), "dated renovation should be a low-severity review");
assert(warnings.find((w) => w.category === "historical_dollar_review").severity === "low");
assert(categories.includes("fair_housing_and_value"), "safe/family-friendly should warn");
assert(!warnings.some((w) => /mature oaks/.test(w.quote)), "plain descriptive copy shouldn't warn");

// the owner, Dec 20, 2026: no legal stuff in the guides, and no embellishment.
const cats = (text, scope = "sub", name = "Example Bay") =>
  checkContent({ name, overview: text, faq: [] }, { scope, slug: "example/example-bay" }).map((w) => w.category);
assert(cats("The recreation association filed for Chapter 11 bankruptcy in January, and a court-appointed trustee warned owners.").includes("legal_disputes"), "bankruptcy/trustee should flag");
assert(cats("A developer is pursuing condo termination after a buyout dispute with the remaining owners.").includes("legal_disputes"), "termination/buyout should flag");
assert(cats("The plaintiffs settled the case in circuit court last spring.").includes("legal_disputes"), "settled case should flag");
// The standard disclaimer, designation wording, and document pointers stay quiet.
const disclaimer = "Community details on this page are general information gathered from public sources. Nothing here is legal, tax, or lending advice.";
assert(!cats(disclaimer).includes("legal_disputes"), "the guide disclaimer isn't legal stuff");
assert(!cats("The community is legally designated 55 and older. Review the association documents, and check the legal description.").includes("legal_disputes"), "designation and documents stay quiet");
assert(!cats("Tennis courts and courtyards line the lake. The town was first settled in 1912.").includes("legal_disputes"), "courts you play on stay quiet");
assert(!cats("The board of trustees meets monthly.").includes("legal_disputes"), "a board of trustees isn't a bankruptcy trustee");
// An allowed phrase doesn't excuse the rest of its sentence.
assert(cats("Nothing here is legal, tax, or lending advice, and the association is being sued.").includes("legal_disputes"), "disclaimer + lawsuit still flags");
// Legal wording belongs on Terms and Privacy, so pages aren't in scope.
assert(!cats("Disputes go to the circuit court, and the plaintiff pays legal fees.", "page").includes("legal_disputes"), "CMS legal pages aren't guides");
// A question can carry the legal material all by itself.
assert(checkContent({ name: "X", faq: [{ q: "Is the association involved in any litigation?", a: "Ask us." }] }, { scope: "sub", slug: "x" })
  .some((w) => w.category === "legal_disputes" && w.field === "faq question"), "FAQ questions are checked too");
// Marketing inflation: adjectives flag, facts and proper names don't.
assert(cats("This stunning, prestigious enclave is nestled on the Intracoastal and boasts world-class amenities.").includes("marketing_inflation"));
assert(!cats("Homes are mostly one-story, built in the 1980s, with screened patios facing the lake.").includes("marketing_inflation"), "plain facts stay quiet");
assert(!cats("The Ritz-Carlton Residences sit two blocks north.").includes("marketing_inflation"), "proper names stay quiet");
assert(!cats("Stunning views from every room.", "page").includes("marketing_inflation"), "marketing rule is guides only");
console.log("legal + marketing checks passed");

// Fair housing: people-language flags everywhere, house types don't.
for (const bad of ["Home to 1,575 families in 32 neighborhoods.", "Perfect for couples.", "A quiet street for mature residents.", "Walk to the synagogue.", "A historically Black neighborhood.", "No kids, please."])
  assert(cats(bad).includes("fair_housing"), "should flag: " + bad);
assert(cats("Ideal for families.", "page").includes("fair_housing"), "pages are covered too");
assert(!cats("Single-family homes and two-family houses line White Cedar Lane under mature oaks.").includes("fair_housing"));
assert(!cats("Phrases such as \"perfect for a couple\" can break the law.").includes("fair_housing"), "a quoted warning isn't a claim");
console.log("fair housing checks passed");

// City copy keeps named public parks and beaches.
const city = { name: "Example", intro: "", overview: "The city pool and recreation center sit by the beach.", faq: [] };
assert.strictEqual(checkContent(city, { scope: "city", slug: "example" }).length, 0);

// The guard should catch the original seed hard and go quiet, apart from
// 55+ designations and dated historical figures, on the cleaned candidate.
const root = path.join(__dirname, "..", "content");
const read = (f) => JSON.parse(fs.readFileSync(path.join(root, f), "utf8"));
const original = summarize(checkContent(read("communities-seed.json")));
console.log("unit checks passed");
console.log("original seed:", JSON.stringify(original, null, 2));
// Seed itself is cleaned since Dec 19, 2026 — money warnings must be gone.
assert(!original.byCategory.money_reliance, "seed shouldn't quote money a reader could rely on");
// hoaNote wasn't read by the guard until Dec 20. The old check needed a
// historical candidate file that isn't kept in the project, so the case
// it proved lives here instead.
assert(checkContent({ name: "X", overview: "", faq: [], hoaNote: "Fees run $371 per month." }, { scope: "sub", slug: "x/y" })
  .some((w) => w.category === "money_reliance"), "hoaNote is checked too");
assert(!original.byCategory.fair_housing, 'seed copy should not describe people: ' + JSON.stringify(checkContent(read("communities-seed.json")).filter((w) => w.category === 'fair_housing').slice(0, 5)));
console.log("seed checks passed");
