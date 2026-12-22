// County sections, region cards and city cards. The same markup comes out
// of lib/static-pages.js, so a page doesn't change when React takes over.
import type { City, County } from './types';
import { t } from './copy';
import { CtaBand } from './cms';

export const countyCities = (k: County, cities: City[]) => cities.filter((c) => c.county === k.slug);
export function countyOf(city: City, counties: County[]): County | undefined { return counties.find((k) => k.slug === city.county) || counties[0]; }
export function guideCount(n: number): string { return n ? `${n} confirmed 55+ ${n === 1 ? 'community' : 'communities'}` : ''; }
export function faqCount(n: number): string { return n ? `${n} question${n === 1 ? '' : 's'} answered` : ''; }
export function countMeta(parts: string[]): string { return parts.filter(Boolean).join(' · '); }
export function cityCardMeta(c: City): string {
  return countMeta([c.subdivisions.length ? guideCount(c.subdivisions.length) : 'City guide', faqCount(c.faq.length)]);
}
export function RegionCards({ county, cities }: { county: County; cities: City[] }) {
  return <div className="grid homeRegionGrid">{county.regions.map((r) => {
    const mine = r.cities.map((slug) => cities.find((c) => c.slug === slug)).filter((c): c is City => !!c);
    return mine.length ? <div key={r.name} className="card homeRegionCard"><div className="cbody"><h3>{r.name}</h3><p>{r.text}</p><p className="browseLinks">{mine.map((c) => <a key={c.slug} href={`/community/${c.slug}`}>{c.name}</a>)}</p></div></div> : null;
  })}</div>;
}
export function CountySections({ counties, cities }: { counties: County[]; cities: City[] }) {
  return <>{counties.map((k) => <div key={k.slug}><h4 className="countyName"><a href={`/county/${k.slug}`}>{k.name}</a></h4><p className="homeSubIntro">{k.intro}</p><RegionCards county={k} cities={cities} /></div>)}</>;
}
const artHue = (slug: string) => [...slug].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 4 * 18 - 27;
export function CityCards({ cities, hero }: { cities: City[]; hero: string }) {
  return <div className="grid browseGrid">{cities.map((c) => (
    <a key={c.slug} className="card browseCard" href={`/community/${c.slug}`}><img className="browseImg" src={c.image || hero} alt="" loading="lazy" style={{ filter: `hue-rotate(${artHue(c.slug)}deg)` }} /><div className="cbody"><strong>{c.name}</strong><p className="meta">{cityCardMeta(c)}</p><span className="exploreBtn">See communities</span></div></a>
  ))}</div>;
}
// Other cities in the same county: the same part of the county first.
export function CityNeighborLinks({ city, cities, counties }: { city: City; cities: City[]; counties: County[] }) {
  const k = countyOf(city, counties);
  if (!k) return null;
  const near = new Set(k.regions.find((x) => x.cities.includes(city.slug))?.cities || []);
  const all = countyCities(k, cities).filter((c) => c.slug !== city.slug);
  const found = [...all.filter((c) => near.has(c.slug)), ...all.filter((c) => !near.has(c.slug))].slice(0, 12);
  if (!found.length) return null;
  return (
    <section className="cityGuideSection" aria-label={t('neighborsTitle')}>
      <h2 className="cityGuideSectionH">{t('neighborsTitle')}</h2>
      <p className="browseLinks">{found.map((c) => <a key={c.slug} href={`/community/${c.slug}`}>{c.name}</a>)}<a href={`/county/${k.slug}`}>All of {k.name}</a></p>
    </section>
  );
}
export function CountyPage({ county, cities, markets }: { county: County; cities: City[]; markets: { name: string; slug: string }[] }) {
  const mine = countyCities(county, cities);
  const reports = markets.filter((m) => mine.some((c) => c.slug === m.slug));
  return (
    <section className="dsPage countyPage"><p className="crumb"><a href="/directory">← All counties</a></p><h1>55+ Communities in {county.name}</h1><p className="dsIntro">{county.intro}</p>
      {county.overview.split(/\n\n+/).map((x, i) => <p key={i} className="cityGuideSectionBody">{x}</p>)}
      <section className="cityGuideSection" aria-label={`Parts of ${county.name}`}><h2 className="cityGuideSectionH">Parts of the county</h2><RegionCards county={county} cities={cities} /></section>
      <section className="cityGuideSection" aria-label="Every community by city"><h2 className="cityGuideSectionH">Every community by city</h2>{mine.map((c) => <div key={c.slug}><h3><a href={`/community/${c.slug}`}>{c.name}</a></h3><p className="browseLinks">{c.subdivisions.map((x) => <a key={x.slug} href={`/community/${c.slug}/${x.slug}`}>{x.name}</a>)}</p></div>)}</section>
      {reports.length > 0 && <section className="cityGuideSection" aria-label="Market reports"><h2 className="cityGuideSectionH">Market reports</h2><p className="browseLinks">{reports.map((m) => <a key={m.slug} href={`/market/${m.slug}`}>{m.name}</a>)}</p></section>}
      {county.faq.length > 0 && <section className="cityGuideSection" aria-label="Frequently asked questions"><h2 className="cityGuideSectionH">Frequently asked questions</h2><div className="cityGuideFaqList">{county.faq.map((f, i) => <div className="cityGuideFaqItem" key={i}><h3>{f.q}</h3><p>{f.a}</p></div>)}</div></section>}
      <CtaBand /></section>
  );
}
// The communities a topic page compares, as "city/community" slugs.
export function PillCommunities({ refs, cities }: { refs?: string[]; cities: City[] }) {
  const found = (refs || []).flatMap((ref) => {
    const [a, b] = ref.split('/');
    const c = cities.find((x) => x.slug === a); const sub = c?.subdivisions.find((x) => x.slug === b);
    return c && sub ? [{ c, sub }] : [];
  });
  if (!found.length) return null;
  return <section className="cityGuideSection" aria-label="Communities on this page"><h2 className="cityGuideSectionH">Communities to compare</h2><div className="grid">{found.map(({ c, sub }) => (
    <a key={c.slug + sub.slug} className="card subCard" href={`/community/${c.slug}/${sub.slug}`}><div className="cbody"><strong>{sub.name}</strong><span className="meta">{c.name}</span><p>{sub.intro}</p><span className="viewBtn subViewBtn">Open guide →</span></div></a>
  ))}</div></section>;
}
// Why a home is on this site. The server sets l.age55 from the MLS record
// and the checked community list; nothing here decides it.
export function AgeBadge({ status }: { status?: string }) {
  if (!status) return null;
  return <span className="ageBadge">{status === 'verified' ? t('badgeVerified') : status === 'reported' ? t('badgeReported') : t('badgeListed')}</span>;
}
