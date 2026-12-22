// One head, owned by the static generator.
//
// The old effects rebuilt SEO in the browser: they appended a second
// JSON-LD graph beside the static one (on main, an unfiltered graph that
// put every pointer FAQ back into structured data) and reset every
// non-guide page's title and description to the home page's. Google
// renders JavaScript, so the careful static head didn't survive takeover.
//
// React doesn't write SEO anymore. On first load it leaves the document
// it was handed exactly as it is. On in-app navigation to a content
// route it fetches that route's generated file — same origin, no feed
// call, the file the server would have served anyway — and copies its
// title, meta, canonical, robots, and single JSON-LD node into place.
// Static and rendered schema can't drift, because there's only one copy.
//
// App routes (search, portal, listing, admin…) have no static file and
// shouldn't inherit a guide's FAQPage, so they get a plain title, a
// noindex, and no JSON-LD at all.

const APP_TITLES: [RegExp, string][] = [
  [/^\/search/, 'Precision Search'],
  [/^\/sold/, 'Recently Sold'],
  [/^\/portal/, 'My Portal'],
  [/^\/admin/, 'Agent Log In'],
  [/^\/listing\//, 'Listing'],
  [/^\/share\//, 'Shared Homes'],
  [/^\/seller/, 'Selling Your Home'],
  [/^\/open-houses/, 'Open Houses'],
  [/^\/agents/, 'Our Agents'],
  [/^\/lead-json/, 'Lead'],
  [/^\/lp\//, 'Homes for Sale'],
];

let headRoute: string | null =
  document.querySelector('meta[name="x-static-route"]')?.getAttribute('content') || null;
let seq = 0;
const cache = new Map<string, string | null>();

function setMeta(attr: 'name' | 'property', key: string, value: string | null) {
  let el = document.head.querySelector(`meta[${attr}="${key}"]`);
  if (value == null) { el?.remove(); return; }
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', value);
}

function applyStaticHead(doc: Document, route: string) {
  document.title = doc.title;
  for (const key of ['description', 'robots', 'x-static-route', 'twitter:card', 'twitter:title', 'twitter:description', 'twitter:image']) {
    setMeta('name', key, doc.head.querySelector(`meta[name="${key}"]`)?.getAttribute('content') ?? null);
  }
  for (const key of ['og:type', 'og:site_name', 'og:title', 'og:description', 'og:url', 'og:image']) {
    setMeta('property', key, doc.head.querySelector(`meta[property="${key}"]`)?.getAttribute('content') ?? null);
  }
  // The canonical comes from the file, never from the serving origin, so
  // a second hostname can't talk the page into canonicalising to itself.
  const canonical = doc.head.querySelector('link[rel="canonical"]')?.getAttribute('href');
  let link = document.head.querySelector('link[rel="canonical"]');
  if (canonical) {
    if (!link) {
      link = document.createElement('link');
      link.setAttribute('rel', 'canonical');
      document.head.appendChild(link);
    }
    link.setAttribute('href', canonical);
  } else link?.remove();

  // Replace, never append: however many JSON-LD nodes the document has
  // now, it ends up with exactly the one the generator wrote.
  document.head.querySelectorAll('script[type="application/ld+json"]').forEach((n) => n.remove());
  const ld = doc.head.querySelector('script[type="application/ld+json"]');
  if (ld) {
    const el = document.createElement('script');
    el.id = 'seo-jsonld';
    el.type = 'application/ld+json';
    el.textContent = ld.textContent;
    document.head.appendChild(el);
  }
  headRoute = route;
}

function applyAppHead(route: string, shortName: string) {
  const found = APP_TITLES.find(([re]) => re.test(route));
  const title = found ? `${found[1]} | ${shortName}` : `55+ Homes for Sale | ${shortName}`;
  document.title = title;
  setMeta('name', 'description', `Homes for sale in 55+ communities, from ${shortName}.`);
  setMeta('name', 'robots', 'noindex,follow');
  setMeta('name', 'x-static-route', null);
  setMeta('name', 'twitter:title', title);
  setMeta('property', 'og:title', title);
  setMeta('property', 'og:url', null);
  document.head.querySelector('link[rel="canonical"]')?.remove();
  document.head.querySelectorAll('script[type="application/ld+json"]').forEach((n) => n.remove());
  headRoute = route;
}

export async function syncHead(route: string, shortName: string): Promise<void> {
  const clean = route === '' ? '/' : route;
  if (clean === headRoute) return; // first load, or already synced
  const mine = ++seq;
  if (APP_TITLES.some(([re]) => re.test(clean))) { applyAppHead(clean, shortName); return; }

  let html = cache.get(clean);
  if (html === undefined) {
    try {
      const r = await fetch(clean, { headers: { Accept: 'text/html' } });
      html = r.ok ? await r.text() : null;
    } catch { html = null; }
    cache.set(clean, html);
  }
  if (mine !== seq) return; // a newer navigation already won
  if (html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    // Only trust a file that says it's this route. A shell or a 404 page
    // has no marker, and copying its head would be the old bug again.
    if (doc.head.querySelector('meta[name="x-static-route"]')?.getAttribute('content') === clean) {
      applyStaticHead(doc, clean);
      return;
    }
  }
  applyAppHead(clean, shortName);
}
