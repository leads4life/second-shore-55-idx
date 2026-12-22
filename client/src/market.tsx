import type { MarketMethodology } from './types';

// The methodology, rendered from the server's one copy
// (lib/market-methodology.js). Nothing about how a number is calculated
// is written in this file, because a second explanation in the bundle is
// how the static page, the live page, and the API end up disagreeing.

export function MarketMethodologySection({ methodology, derivatives = true }: {
  methodology?: MarketMethodology | null;
  derivatives?: boolean;
}) {
  if (!methodology) return null;
  const m = methodology;
  const stats = m.stats.filter((x) => derivatives || !x.derived);
  return (
    <section className="cityGuideSection marketMethod" aria-label={m.heading}>
      <h2 className="cityGuideSectionH">{m.heading}</h2>
      <p className="cityGuideSectionBody">{m.intro}</p>
      {!derivatives && <p className="cityGuideSectionBody"><strong>{m.derivativesOff}</strong></p>}
      <h3>{m.filtersHeading}</h3>
      <p className="cityGuideSectionBody">{m.filters}</p>
      {stats.map((x) => (
        <div key={x.key}>
          <h3>{x.label}</h3>
          <p className="cityGuideSectionBody">{x.method}</p>
        </div>
      ))}
      <h3>{m.caveatsHeading}</h3>
      {m.caveats.map((c, i) => <p className="cityGuideSectionBody" key={i}>{c}</p>)}
      <p className="subNote">{m.attribution}</p>
    </section>
  );
}

// The days-on-market card names its own basis, exactly as
// lib/market-methodology.js words it for the API.
export function daysOnMarketLabel(basis: unknown, sample: unknown): string {
  if (basis === 'recent50') {
    const n = typeof sample === 'number' && sample > 0 ? Math.round(sample) : 50;
    return `Median days on market (${n} most recently updated listings)`;
  }
  return 'Median days on market';
}
