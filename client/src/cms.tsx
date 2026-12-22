import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BRAND } from './types';
import { t } from './copy';

// One CMS copy for people and Google.
//
// Buying, selling, our company, testimonials, and contact used to carry
// their words hard-coded here while the static generator published the
// store seed, so an admin edit changed what Google read and nothing a
// visitor saw. The store owns the editorial copy now, layout classes
// included, and this component renders exactly what the static file
// carries. Code supplies only the working pieces, which the copy
// positions with <div data-cms-slot="…"></div> — see lib/cms-render.js,
// the server half of the same deal.
//
// The widgets arrive through portals rather than string splitting,
// because a slot usually sits inside a grid card. Cutting the HTML there
// would hand the browser two halves of a layout and let it close the
// tags wherever it liked.
//
// A slot the copy no longer mentions still renders at the end when the
// caller marks it required. A selling page without its form because an
// edit dropped a div would be a worse failure than a form in the wrong
// column.

export interface CmsPageData {
  title?: string;
  body?: string;
  bodyHtml?: string;
  description?: string;
  heroHeadline?: string;
  heroSub?: string;
  welcomeHtml?: string;
}

export function CmsBody({ html, slots = {}, required = [] }: {
  html?: string;
  slots?: Record<string, ReactNode>;
  required?: string[];
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const [targets, setTargets] = useState<Array<[string, Element]> | null>(null);
  const source = String(html || '');
  useEffect(() => {
    const found = Array.from(host.current?.querySelectorAll('[data-cms-slot]') || [])
      .map((el) => [el.getAttribute('data-cms-slot') || '', el] as [string, Element])
      .filter(([name]) => name);
    setTargets(found);
  }, [source]);
  const seen = new Set((targets || []).map(([name]) => name));
  return (
    <>
      <div ref={host} dangerouslySetInnerHTML={{ __html: source }} />
      {(targets || []).map(([name, el], i) => (slots[name] !== undefined ? createPortal(slots[name], el, `${name}-${i}`) : null))}
      {targets !== null
        ? required.filter((name) => !seen.has(name) && slots[name] !== undefined)
          .map((name) => <div key={`required-${name}`}>{slots[name]}</div>)
        : null}
    </>
  );
}

export function CtaBand({ contactHref = '/page/contact' }: { contactHref?: string }) {
  return (
    <div className="pageCtaBand">
      <div><div className="pageCtaTitle">{t('ctaTitle')}</div><div className="pageCtaSub">{t('ctaSub')}</div></div>
      <div className="pageCtaBtns"><a href={BRAND.tel} className="pageCtaCall">{BRAND.phone}</a><a href={contactHref} className="pageCtaGhost">Contact Us</a><a href="/search" className="pageCtaGhost">Search Homes</a></div>
    </div>
  );
}

// A page the store doesn't have shouldn't render as a blank heading. It
// also shouldn't fall back to copy hidden in the bundle, because that's
// the split brain this batch removed.
export function MissingCmsPage({ title }: { title: string }) {
  return (
    <section className="dsPage">
      <h1>{title}</h1>
      <p className="dsIntro">{t('missingPage')} Call or text <a href={BRAND.tel}>{BRAND.phone}</a>, or <a href="/search">search 55+ homes</a>.</p>
    </section>
  );
}
