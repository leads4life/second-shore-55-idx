// Community 3D decisions that don't need a map.
//
// Kept apart from the overlay on purpose: these are the rules with
// consequences — which listings earn a pin, and when a guide's legal
// age designation has to travel into the 3D view — and they should be
// testable without a Google key, a browser, or WebGL. See
// scripts/test-community-3d.js.
//
// What is deliberately absent: no price bands, no tiers, no shading,
// no boundaries, no tour, no typical prices, and no ordering of our
// own. Listings keep the order the guide's search returned, pins all
// look the same, and each home shows only its own MLS facts.
import type { Listing, Subdivision } from './types';

export interface CommunityCenter {
  lat: number;
  lng: number;
  rangeMeters: number;
  source?: string;
}

export type PinVerdict =
  | { pinned: true; lat: number; lng: number }
  | { pinned: false; reason: 'missing' | 'far' };

const EARTH_METERS = 6371000;

export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * How far a listing's feed coordinates may sit from the community
 * centre before we stop believing them.
 *
 * The floor matters more than the multiplier. Camera ranges in the
 * data run from a few hundred metres to a couple of kilometres, and a
 * tight framing doesn't mean a small community — Palm Beach Polo
 * frames close and still sprawls. Three kilometres covers every real
 * Wellington subdivision from its centre while still catching the
 * failures the feed actually produces: a ZIP centroid, a transposed
 * digit, a home geocoded to the wrong town. Large communities get
 * room in proportion to their framing.
 *
 * This is a judgement call, not a measured one, because there's no
 * Spark token on the local copy and nobody has seen real BeachesMLS
 * coordinates against these centres yet. It's one constant, here,
 * ready to tune the first time a real key shows a real community.
 */
export function pinRadiusMeters(center: CommunityCenter): number {
  return Math.max(3000, center.rangeMeters * 2.5);
}

export function pinVerdict(listing: Listing, center: CommunityCenter): PinVerdict {
  const lat = listing.lat;
  const lng = listing.lng;
  if (typeof lat !== 'number' || typeof lng !== 'number'
    || !Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0) {
    return { pinned: false, reason: 'missing' };
  }
  // Flying to a wrong roof is worse than no pin. An unpinned home
  // stays in the list with its full card and a plain note; it is never
  // hidden, demoted, or quietly dropped from the community.
  if (distanceMeters(center, { lat, lng }) > pinRadiusMeters(center)) {
    return { pinned: false, reason: 'far' };
  }
  return { pinned: true, lat, lng };
}

export function unpinnedNote(reason: 'missing' | 'far', communityName: string): string {
  return reason === 'missing'
    ? 'The MLS feed has no map location for this home, so it has no pin. The listing itself is complete below.'
    : `The map location in the MLS feed for this home lands well outside ${communityName}, so we haven't pinned it — a pin on the wrong roof would mislead you. The listing itself is complete below.`;
}

/**
 * The guide's legal age designation, when the guide establishes one.
 *
 * Omitting a 55+ designation misleads in the opposite direction from
 * steering, so where the guide says it, the 3D view says it too, in
 * the guide's own words. It is never a filter: nothing here hides
 * age-restricted housing from anyone or shows it to only some people.
 *
 * A structured field wins when one exists. Otherwise the reading is
 * strict on purpose, because the guides also contain plenty of
 * "confirm age eligibility with the association" non-answers that
 * must not harden into a designation here:
 *  - an FAQ that asks about age restriction and answers yes, or
 *  - a sentence that calls the place itself a 55+ / 55-and-over
 *    community.
 * Anything weaker returns '', and the overlay says nothing.
 */
export function ageRestrictionNote(sub: Subdivision): string {
  const field = String(sub.ageRestriction || '').trim();
  if (field) return field;

  for (const f of sub.faq || []) {
    const q = String(f.q || '');
    const a = String(f.a || '').trim();
    if (/\bage[-\s]?restricted\b|\b55\s*\+|\b55[-\s]and[-\s]over\b/i.test(q) && /^yes\b/i.test(a)) {
      // The whole answer can run long; the designation is its opening.
      return firstSentences(a, 2);
    }
  }

  const designation = /\b55(?:\s*\+|[-\s]and[-\s]over|\s+or\s+older)[^.]{0,70}?\b(?:community|condominium|development|neighborhood|neighbourhood)\b/i;
  for (const text of [sub.intro, sub.overview]) {
    for (const sentence of sentences(String(text || ''))) {
      if (designation.test(sentence)) return sentence.trim();
    }
  }
  return '';
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])(?<![A-Z]\.)\s+/).map((s) => s.trim()).filter(Boolean);
}

function firstSentences(text: string, n: number): string {
  return sentences(text).slice(0, n).join(' ');
}
