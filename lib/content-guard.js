"use strict";
/**
 * Content guard for guide, pill, and page copy.
 *
 * the owner's rule: guide and marketing content gives a general
 * feel for a community and doesn't quote facts a reader could rely on.
 * Live MLS listings own price and association-fee fields, associations own
 * their rules, and the school district owns assignments.
 *
 * This module warns. It doesn't block, and it doesn't rewrite anything,
 * because a dated historical figure and a current fee look alike to a
 * regex and a person should make that call. Wire it into the static
 * generator and the CMS save path and show the warnings there.
 *
 *   const { checkContent } = require("./lib/content-guard");
 *   const warnings = checkContent(store);        // whole store or seed array
 *   const warnings = checkContent(guide, { scope: "sub", slug: "boca-raton/boca-square" });
 *
 * Each warning: { scope, slug, name, field, category, severity, quote, advice }
 */


// ---------------------------------------------------------------------------
// the owner, Dec 20, 2026: "there should be no legal stuff" in the guides, and
// guides stay positive, not embellished — only facts. These two rules are
// scoped to guide content (city, subdivision, pill). Terms, Privacy, Fair
// Housing, and the other CMS pages are supposed to talk about law, and the
// guide disclaimer itself is template text that never passes through here.
//
// Both rules are additive: the rest of the guard lets the first matching
// rule own a sentence, which is right for severity but would hide a
// lawsuit inside a sentence that also mentions a pool. Legal and marketing
// warnings therefore arrive in addition to whatever else the sentence
// earned, so their counts mean what they look like they mean.
//
// Allowlist handling matters more than the word lists. An allowed phrase
// is cut out of the sentence before the rule runs, rather than excusing
// the whole sentence — "Nothing here is legal advice, and the association
// is being sued" still flags, which a skip-the-sentence allowlist would
// have waved through.
const LEGAL_ALLOWLIST = [
  { pattern: /\blegal description\b/gi, reason: "A property's recorded legal description is a document reference, not a dispute." },
  { pattern: /\blegally (designated|restricted|required|recorded)\b[^.;]{0,40}/gi, reason: "Approved designation wording, e.g. a community legally designated 55 and older." },
  { pattern: /\b(55-and-over|55 and over|55\s*\+|age-restricted) (legal )?designation\b/gi, reason: "The designation itself, stated as a fact." },
  { pattern: /\b(nothing here is|not|isn't|is not) (legal|tax|lending)(,? (legal|tax|lending))* (or )?(advice|counsel)\b/gi, reason: "The standard not-legal-advice disclaimer." },
  { pattern: /\blegal, tax, or lending advice\b/gi, reason: "The guide disclaimer's exact phrase." },
  { pattern: /\b(review|read|ask for|request|confirm)[^.;]{0,50}(association|recorded|governing|condominium) documents\b/gi, reason: "Sending a reader to the documents is the behaviour we want." },
  { pattern: /\bboard of trustees\b/gi, reason: "A governing board that happens to be called trustees, not a bankruptcy trustee." },
  { pattern: /\b(tennis|basketball|pickleball|racquetball|bocce|shuffleboard|volleyball|sports?) courts?\b/gi, reason: "Courts you play on." },
  { pattern: /\bcourtyard\w*\b/gi, reason: "Architecture." },
  { pattern: /\b(settlement (statement|date|company|agent|charges?)|closing settlement|settled in \d{4}|first settled|early settlers?|settlers?)\b/gi, reason: "Real-estate closing vocabulary and town history, not a settled dispute." },
  { pattern: /\bfair housing\b[^.;]{0,60}/gi, reason: "Equal-housing compliance language belongs on the site." },
  { pattern: /\bclerk of the (circuit )?court\b/gi, reason: "The recording office where plats and deeds live, not a case." },
  { pattern: /\b(deed|title|recorded) (restrictions?|documents?|declaration)\b/gi, reason: "Recorded-document references; the hoa rule already judges rules claims." },
];

// Proper names first: the guard already strips the guide's own name from
// every sentence, so The Sanctuary doesn't warn on itself. What's left is
// somebody else's name — a club, a hotel, a builder's model, a street.
const MARKETING_ALLOWLIST = [
  { pattern: /\b(Ritz-Carlton|Four Seasons|Waldorf Astoria|The Breakers|The Boca Raton|St\. Andrews|Trump National)\b/gi, reason: "Proper names of hotels and clubs, not adjectives we chose." },
  { pattern: /\b(Luxury|Premier|Elite|Prestige|Stunning) (Homes|Realty|Properties|Builders?|Construction|Living|Collection)\b/g, reason: "Company and collection names that carry a marketing word in them." },
  { pattern: /\b(Nestled|Boasts) (Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Lane|Ln|Court|Ct)\b/gi, reason: "Street names, in case one ever exists." },
  { pattern: /\b(premier|classic|grand|signature|luxury|prestige) (series|collection|models?|floor ?plans?)\b/gi, reason: "A builder's named series of floor plans." },
  { pattern: /\b(state-of-the-art|world-class) (hospital|medical|school|library|airport)\b/gi, reason: "Civic facilities described by their own operators; still worth a look, but not guide embellishment." },
];

const LEGAL_RULE = {
  category: "legal_disputes",
  severity: "high",
  additive: true,
  onlyScopes: ["city", "sub", "pill"],
  allowlist: LEGAL_ALLOWLIST,
  advice: "the owner's rule: no legal stuff in the guides. Take the sentence out — don't soften it, date it, or leave a tail behind that hints at it. A buyer who needs this gets it from the association documents and their own attorney.",
  pattern: new RegExp([
    // Cases and the people in them
    "litigation", "litigants?", "lawsuits?", "sued", "suing", "sue (the|its|their|a|an)",
    "plaintiffs?", "defendants?", "class[- ]action", "counter-?claims?", "complaints? (filed|against)",
    "(court|legal) (case|action|battle|fight|dispute|proceeding|filing|order|judgment|judgement|ruling|decision|fees?|costs?|trouble|wrangling|skirmish)s?",
    "(circuit|federal|county|district|bankruptcy|appellate|florida) court", "in court", "before the court",
    "court[- ]appointed", "dockets?", "injunctions?", "arbitration", "mediation (over|between|with)",
    "attorneys? (for|representing|hired|retained)", "lawyers? (for|representing|hired|retained)",
    "legal counsel", "depositions?", "subpoenas?", "verdicts?", "damages (awarded|sought|of)",
    // Insolvency
    "bankruptcy", "chapter (7|11|13)\\b", "receivership", "court[- ]appointed receiver",
    "trustees?", "debtors?", "creditors?", "foreclosures?", "foreclosed", "short sale",
    "lis pendens", "liens?", "judgment liens?", "garnish\\w+",
    // Association and developer fights
    "(condo|condominium) termination", "termination (plan|vote|notice|fight|dispute|battle)",
    "buyouts?", "buy-outs?", "developer (dispute|fight|battle|turnover dispute)",
    "association (dispute|fight|battle|conflict|legal)", "hoa (dispute|fight|battle|legal)",
    "disputes? (with|over|between|against)", "in dispute", "feuding", "feud (with|over|between)",
    "settlement (of|agreement|with|between|reached)", "settled (the|a|its|their) (case|lawsuit|dispute|claim)",
    "construction defects?", "defect (claim|lawsuit|case)", "first right of refusal",
    "eminent domain", "condemned", "code (violations?|enforcement (case|action))", "cited for",
    "evictions?", "evicted", "unlawful", "illegal(ly)? (rental|unit|conversion|construction)",
    "fraud", "embezzl\\w+", "indicted", "convicted", "criminal (case|charges?)",
  ].map((x) => `\\b(?:${x})\\b`).join("|"), "i"),
};

const MARKETING_RULE = {
  category: "marketing_inflation",
  severity: "low",
  additive: true,
  onlyScopes: ["city", "sub", "pill"],
  allowlist: MARKETING_ALLOWLIST,
  advice: "Positive, not embellished, only facts. Replace the adjective with the fact underneath it, or cut it — a guide that needs 'stunning' usually doesn't know the specific thing yet.",
  pattern: new RegExp([
    "stunning(ly)?", "luxurious(ly)?", "luxury", "prestigious", "world-class", "world-renowned",
    "breathtaking", "nestled", "boasts?", "boasting", "unparalleled", "unmatched", "unrivaled", "unrivalled",
    "exquisite(ly)?", "opulent", "lavish(ly)?", "magnificent", "spectacular", "coveted", "upscale",
    "high-end", "elite", "premier", "crown jewel", "hidden gem", "best-kept secret", "state-of-the-art",
    "resort-style", "hotel-style", "meticulously", "impeccably", "flawlessly", "sun-drenched",
    "soaring ceilings?", "chef'?s kitchen", "spa-like", "dream home", "must-see", "won'?t last",
    "rare opportunity", "once-in-a-lifetime", "epitome", "pinnacle", "second to none", "finest",
    "most desirable", "sought-after", "exclusive (community|enclave|club|address|neighbourhood|neighborhood)",
    "gorgeous", "dazzling", "glamorous", "sumptuous", "palatial", "grand(ly)? (estate|entrance|foyer|lobby)",
    "tranquil oasis", "private oasis", "serene oasis", "oasis of", "paradise", "idyllic", "enchanting",
    "captivating", "mesmerizing", "awe-inspiring", "jaw-dropping", "showstopper", "show-stopper",
    "turnkey luxury", "five-star", "5-star", "white-glove", "bespoke", "curated (lifestyle|living|amenities)",
    "elevated (living|lifestyle)", "sophisticated (living|lifestyle|enclave|community)", "refined (living|elegance)",
    "timeless elegance", "effortless (living|elegance)", "uncompromising", "without compromise",
    "best of both worlds", "have it all", "everything you('ve| have)? (ever )?(wanted|dreamed)",
  ].map((x) => `\\b(?:${x})\\b`).join("|"), "i"),
};

// Fair housing. Additive, and it covers pages and
// articles as well as guides: copy describes homes, never the people who
// live there or who should. "Families" as a count of homes ("1,575
// families") was in one guide 3 times.
const FAIR_HOUSING_RULE = {
  category: "fair_housing",
  severity: "high",
  additive: true,
  allowlist: [
    { pattern: /\b(single|multi|two|one)[- ]?famil(y|ies)\b/gi, reason: "A type of house." },
    { pattern: /["\u201c][^"\u201d]{0,60}["\u201d]/g, reason: "Quoting a phrase to warn against it." },
  ],
  advice: "Fair housing: describe the property, not who lives there or who it suits. Race, color, religion, national origin, sex, disability, familial status, age, marital status, sexual orientation and gender identity are protected here.",
  pattern: new RegExp([
    "[\\d,]+ families", "(great|good|ideal|perfect|best|suited|suitable) for (families|couples|singles|seniors|retirees|kids|children|young \\w+|empty nesters|bachelors?)",
    "family[- ](friendly|oriented)", "(no|without) (kids|children)", "adults[- ]only", "(mature|quiet|professional) (tenants?|couples?|residents?|adults?)",
    "(predominantly|mostly|largely|historically) (white|black|african[- ]american|hispanic|latino|jewish|christian|catholic|asian|haitian|cuban)",
    "(white|black|african[- ]american|hispanic|latino|jewish|christian|catholic|muslim|asian|haitian|cuban) (neighborhood|community|area|residents|families|population|enclave)",
    "(near|close to|walk to) (a |the )?(church|churches|synagogue|synagogues|temple|mosque)", "able[- ]bodied", "handicapped", "good (neighborhood|schools?)", "bad (neighborhood|area)", "exclusive neighborhood",
  ].map((x) => `\\b(?:${x})\\b`).join("|"), "i"),
};

const RULES = [
  LEGAL_RULE,
  MARKETING_RULE,
  {
    // Dec 20, 2026: the eight pointer templates were deleted from the
    // content because 905 FAQs shared them and 101 guides repeated one
    // verbatim. The confirmation box carries the links now, so a template
    // sentence coming back through an admin edit is filler, not caution.
    // First in the list, since the first matching rule owns the sentence.
    category: "templated_filler",
    severity: "high",
    advice: "This is deleted pointer filler. The confirmation box already links the association, live listings, and the school lookup — say a sourced fact or say nothing.",
    pattern: /(Shared facilities and access in|This guide doesn't quote an amount|Whether an association applies to a home|Age eligibility for .* recorded documents|assigns schools by street address, not by community|changes constantly, so this guide doesn't quote|Taxes, district charges, flood information, and insurance for a home|The association sets the costs here|Association costs can differ within the community|the live listing shows what the seller reports|a number printed here goes stale)/i,
  },
  {
    category: "money_reliance",
    severity: "high",
    advice: "Remove the amount. Point at the live listing's price or association-fee field and the association documents.",
    pattern: /\$\s?\d/,
  },
  {
    category: "money_reliance",
    severity: "high",
    advice: "Price and fee language without a dollar sign still prices the community. Remove it. The confirmation box points at the live listing.",
    pattern: /\b(homes? (typically|usually|generally) (sell|go)|sell(s|ing)? for (about|around|roughly)|price (point|range|tag)|priced (below|above|in the)|entry pricing|launch pricing|months of (maintenance|dues|fees)|no (initiation|application|transfer) fee|(low|modest|high|steep|hefty|nominal) (HOA |association )?(fees?|dues)|fees? (are|is) (low|modest|high)|median (price|sale|home)|starting (at|from) \$|per month|a month)\b/i,
  },
  {
    category: "schools",
    severity: "high",
    advice: "Don't name or rate schools. Districts assign them by street address.",
    pattern: /\b(zoned for|elementary school|middle school|high school|school (assignment|zones?|ratings?|district assigns)|assigned school|top-rated schools?)\b/i,
  },
  {
    category: "hoa_existence_and_rules",
    severity: "high",
    advice: "Association existence and rules change, and negatives count too. Point at the recorded documents.",
    pattern: /\b(no (mandatory )?(HOA|homeowners?'? association|dues|club membership)|without an? HOA|mandatory (HOA|club|membership)|membership is (mandatory|required|optional)|pets? (are|aren'?t|not|allowed|permitted|restricted)|pet-friendly|leasing (is|are|allowed|restricted)|rentals? (are|aren'?t|not|allowed|permitted)|minimum lease|approval (is )?required|background check|association (covers|handles|provides|includes)|deed-restricted)\b/i,
  },
  {
    category: "gate_and_security",
    severity: "medium",
    advice: "Access claims need a current association source. Without one, take the sentence out.",
    pattern: /\b(manned|unmanned|guarded|guardhouse|guard (gate|house)|guard-gated|gated|controlled access|security (gate|patrol|guard)|concierge|doorman|valet|(24-hour|24\/7)[^.;]{0,50}(security|guard|concierge|doorman|staffed|manned|patrol|access|entry))\b/i,
  },
  {
    category: "amenities",
    severity: "medium",
    advice: "Amenities belong here only with a recorded source and date. Otherwise the listing and the association answer it.",
    pattern: /\b(pools?|clubhouses?|fitness (centers?|rooms?)|golf courses?|tennis|pickleball|marina|spa|ballroom|pro shop|amenit(y|ies)|recreation (area|center|facilities|complex)|deeded|private (beach|ocean|dock|marina)|beach access|dockage|boat slips?)\b/i,
    skipScopes: ["city", "pill", "page"], // named public parks and beaches are general information
  },
  {
    // Legal material has its own additive rule above. What stays here is
    // building condition, which moves fast for different reasons.
    category: "building_status",
    severity: "high",
    advice: "Building status moves fast and cuts both ways. It needs the owner's decision, not guide copy.",
    pattern: /\b(milestone inspection|SIRS|structural integrity reserve|reserve study|special assessment)\b/i,
  },
  {
    category: "tax_cdd_flood_insurance",
    severity: "high",
    advice: "Taxes, district charges, flood, and insurance depend on the specific property.",
    pattern: /\b(CDD|community development district|millage|tax (rate|district|bill|levy|exemption)|flood (zone|insurance|plain|elevation)|FEMA|impact (glass|windows)|hurricane (shutters|impact|resistant))\b/i,
  },
  {
    category: "pricing_and_availability",
    severity: "high",
    advice: "Availability and construction status belong to the live listings.",
    pattern: /\b(now selling|now available|available now|quick move-?in|move-in ready|remaining (homes|units|residences)|sold out|close-?out|presold|pre-?sales|percent sold|under construction|pre-?construction|expected to (open|complete|deliver|finish)|anticipates opening|resales? only|inventory)\b/i,
  },
  FAIR_HOUSING_RULE,
  {
    category: "fair_housing_and_value",
    severity: "high",
    advice: "No safety, crime, demographics, who-lives-there, or value-promise language in brokerage copy.",
    pattern: /\b(safe (neighborhood|community|area)|crime|safest|family-friendly|families and retirees|young professionals|empty nesters|affluent|median (age|income|household)|ideal for (families|retirees|young|singles|professionals)|perfect for (families|retirees|kids)|appreciat\w+|rental income|return on (your )?investment|hold(s|ing)? (its|their) value|strong demand|sought-after|investment (opportunity|potential)|top dollar|hidden gem)\b/i,
  },
  {
    category: "rankings_and_superlatives",
    severity: "medium",
    advice: "Undated rankings go stale on a static page. Date them with a source or take them out.",
    pattern: /\b(ranked|ranking|best places|10Best|Blue Flag|award-winning|world-class|world-renowned|finest|most desirable|top-rated|unrivaled|unmatched|best (beach|golf|community|neighborhood|place|address)|No\. 1\b|#1\b)/i,
  },
  {
    category: "age_restriction",
    severity: "medium",
    advice: "A 55+ designation is a legal fact when the recorded documents support it. Confirm the source, especially for sections and negatives.",
    pattern: /(\b55\s*\+|\b(55-and-over|55 and over|age-restricted|active[- ]adult|senior community|HOPA)\b)/i,
    skipScopes: ["page"],
  },
  {
    category: "unresolved_research",
    severity: "low",
    advice: "Research-process copy stops being true quietly. Say the fact with a source or say nothing.",
    pattern: /\b(sources (disagree|conflict|differ|vary)|counts? (disagree|conflict|differ)|conflicting|no official[^.]{0,60}(website|site|found)|wasn'?t (published|documented|verified|confirmed|found)|may not be accurate|documentation is thin)\b/i,
  },
];

// Dated figures that don't price anything a reader is buying. These still
// produce a warning, at low severity, so somebody sees them once.
const HISTORICAL_DOLLAR = [
  /prize money/i,
  /\b(renovated|renovation)\b[^.]{0,60}\b(19|20)\d\d\b|\b(19|20)\d\d\b[^.]{0,60}\b(renovated|renovation)\b/i,
  /first model homes|opening model homes|original(ly)? (sold|priced)|\$3 a week rent|tin-can tourists/i,
  /budget (carries|line)|nature-preserve budget|repurposing a former residence/i,
  /\b(bought|purchased|acquired|sold)\b[^.]{0,80}\b(18|19)\d\d\b|\b(18|19)\d\d\b[^.]{0,80}\b(bought|purchased|acquired)\b/i,
  /MacArthur bought|bought in August 2024 for more than|historic figures|pooled their assets/i,
  /lifestyle center opened in September 2019|recently completed renovation|went into renovating|cited a \$[\d.]+ million renovation|completed a \$[\d.]+ million renovation/i,
];

function isHistoricalDollar(sentence) {
  if (!/\$\s?\d/.test(sentence)) return false;
  if (!HISTORICAL_DOLLAR.some((p) => p.test(sentence))) return false;
  return !/\b(assessment|dues|fee|per month|a month|monthly|quarterly)\b/i.test(sentence);
}

function splitSentences(text) {
  const plain = String(text || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&nbsp;/g, " ")
    .replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return [];
  // Protect decimals, money, and common abbreviations before splitting.
  const guarded = plain
    .replace(/(\d)\.(\d)/g, "$1<dot>$2")
    .replace(/\b(No|St|Ave|Blvd|Rd|Dr|Mr|Mrs|U\.S|a\.m|p\.m|approx|est)\./g, "$1<dot>");
  return guarded
    .split(/(?<=[.!?])\s+(?=[A-Z"“(])/)
    .map((s) => s.replace(/<dot>/g, ".").trim())
    .filter(Boolean);
}

function applyAllowlist(probe, rule) {
  let out = probe;
  for (const allowed of rule.allowlist || []) {
    allowed.pattern.lastIndex = 0;
    out = out.replace(allowed.pattern, " ");
  }
  return out;
}
function ruleApplies(rule, scope) {
  if (rule.onlyScopes && !rule.onlyScopes.includes(scope)) return false;
  if (rule.skipScopes && rule.skipScopes.includes(scope)) return false;
  return true;
}
function warn(warnings, meta, rule, sentence) {
  const historical = rule.category === "money_reliance" && isHistoricalDollar(sentence);
  warnings.push({
    scope: meta.scope,
    slug: meta.slug || "",
    name: meta.name || "",
    field: meta.field || "",
    category: historical ? "historical_dollar_review" : rule.category,
    severity: historical ? "low" : rule.severity,
    quote: sentence,
    advice: historical
      ? "Looks like a dated historical figure. Keep it only if nobody could use it to price a purchase."
      : rule.advice,
  });
}

function checkText(text, meta, warnings, options = {}) {
  for (const sentence of splitSentences(text)) {
    // A community called Marina Village or Spa at Sunset Isles shouldn't
    // warn on its own name, and a sentence that declines to state a school
    // assignment isn't a claim.
    // "One Luxury (The One Luxury Condominiums)" also answers to its parts.
    let probe = sentence;
    if (meta.name) {
      for (const part of [meta.name, ...meta.name.split(/[()\/]/).map((x) => x.trim())].filter((x) => x.length > 3)) {
        probe = probe.split(part).join(" ");
      }
    }
    if (/no school assignment is stated/i.test(sentence)) continue;
    // Legal and marketing first, and always: they shouldn't disappear
    // behind whichever ordinary rule happens to match the same sentence.
    for (const rule of RULES.filter((r) => r.additive)) {
      if (!ruleApplies(rule, meta.scope)) continue;
      if (rule.pattern.test(applyAllowlist(probe, rule))) warn(warnings, meta, rule, sentence);
    }
    if (options.additiveOnly) continue;
    for (const rule of RULES.filter((r) => !r.additive)) {
      if (!ruleApplies(rule, meta.scope)) continue;
      if (!rule.pattern.test(probe)) continue;
      warn(warnings, meta, rule, sentence);
      break; // first matching ordinary rule owns the sentence
    }
  }
}

function checkGuide(guide, scope, slug, warnings) {
  const name = guide.name || guide.label || guide.title || slug;
  for (const field of ["intro", "overview", "neighborhoodsHtml", "bodyHtml", "heroHeadline", "heroSub", "text", "description", "metaDescription", "hoaNote", "disclosure"]) {
    if (guide[field]) checkText(guide[field], { scope, slug, name, field }, warnings);
  }
  for (const faq of guide.faq || []) {
    // The question itself counts for legal and marketing — "Is the
    // association being sued?" is legal stuff even with a clean answer.
    // Ordinary rules stay off questions, because asking about schools or
    // fees isn't claiming anything about them.
    checkText(faq.q || "", { scope, slug, name, field: "faq question" }, warnings, { additiveOnly: true });
    checkText(faq.a || "", { scope, slug, name, field: `faq: ${faq.q || ""}` }, warnings);
  }
}

/**
 * Accepts a whole store, the communities seed array, a pills array, a pages
 * object, or a single guide. Returns structured warnings; it never throws
 * on shape it doesn't recognize, it just returns what it could check.
 */
function checkContent(input, options = {}) {
  const warnings = [];
  if (!input) return warnings;

  if (Array.isArray(input)) {
    for (const item of input) {
      if (item && Array.isArray(item.subdivisions)) {
        checkGuide(item, "city", item.slug, warnings);
        for (const sub of item.subdivisions) {
          checkGuide(sub, "sub", `${item.slug}/${sub.slug}`, warnings);
        }
      } else if (item) {
        checkGuide(item, options.scope || "pill", item.slug || item.title || "", warnings);
      }
    }
    return warnings;
  }

  // Store-shaped object: pick up whatever content collections it carries.
  let checked = false;
  for (const key of ["communities", "cities", "seed", "pills", "pillPages", "homeCards", "home-cards"]) {
    if (Array.isArray(input[key])) { warnings.push(...checkContent(input[key], options)); checked = true; }
  }
  if (input.pages && typeof input.pages === "object") {
    for (const [key, page] of Object.entries(input.pages)) {
      if (page && typeof page === "object") checkGuide(page, "page", key, warnings);
    }
    for (const card of (input.pages.home && input.pages.home.cards) || []) checkGuide(card, "page", `home/${card.title || ""}`, warnings);
    checked = true;
  }
  // Articles explain costs, inspections and rules, so only the rules that
  // apply to every word on the site run on them.
  if (Array.isArray(input.blogPosts)) {
    for (const p of input.blogPosts) {
      if (p && p.published !== false) checkText(`${p.title || ""}. ${p.body || ""}`, { scope: "blog", slug: p.slug, name: p.title, field: "body" }, warnings, { additiveOnly: true });
    }
    checked = true;
  }
  if (checked) return warnings;

  if (input.intro || input.overview || input.faq || input.bodyHtml || input.text) {
    checkGuide(input, options.scope || "sub", options.slug || input.slug || "", warnings);
    return warnings;
  }

  // A pages object passed directly.
  for (const [key, page] of Object.entries(input)) {
    if (page && typeof page === "object" && (page.bodyHtml || page.heroSub)) {
      checkGuide(page, "page", key, warnings);
    }
  }
  return warnings;
}

function summarize(warnings) {
  const byCategory = {};
  const bySeverity = {};
  const guides = new Set();
  for (const w of warnings) {
    byCategory[w.category] = (byCategory[w.category] || 0) + 1;
    bySeverity[w.severity] = (bySeverity[w.severity] || 0) + 1;
    guides.add(`${w.scope}:${w.slug}`);
  }
  return { total: warnings.length, guidesTouched: guides.size, byCategory, bySeverity };
}

module.exports = { checkContent, summarize, isHistoricalDollar, splitSentences, RULES, LEGAL_ALLOWLIST, MARKETING_ALLOWLIST };
