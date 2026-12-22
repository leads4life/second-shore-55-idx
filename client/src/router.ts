// Real-path routing (Dec 19, 2026, the owner: each page its own static HTML
// file). Content pages now live at /community/..., /directory, etc. as
// generated files; the app routes (search, portal, admin, listing,
// share) use real paths too. Old hash links (#/community/x, share links,
// password-reset emails) keep working: a fragment never reaches the
// server, so this shim rewrites it to the real path before routing.
//
// currentRoute() still returns the "#/route?query" shape internally.
// Links in the rendered page are real paths: search
// engines read the DOM after JavaScript runs, and a "#/community/x" href
// is just a fragment of the current page to them, so the guides lost
// every internal link the moment React took over. The click interceptor
// turns same-site page links into instant pushState navigations; old #/
// links still work through the same path.

export function shimHashToPath(): boolean {
  const h = window.location.hash;
  if (h.startsWith('#/')) {
    window.history.replaceState(null, '', h.slice(1) || '/');
    return true;
  }
  return false;
}

export function currentRoute(): string {
  return '#' + (window.location.pathname || '/') + window.location.search;
}

export function navigateTo(route: string): void {
  const target = route.replace(/^\/?#\//, '/');
  if (target === window.location.pathname + window.location.search) return;
  window.history.pushState(null, '', target);
  window.dispatchEvent(new Event('idx:route'));
}

// Paths the server answers itself; the app must never swallow these.
const SERVER_PATHS = /^\/(api|assets|uploads|unsubscribe|mcp|admin\/(vanilla|api))(\/|$)|\.[a-z0-9]{2,5}$/i;
export function isAppLink(href: string): boolean {
  if (/^\/?#\//.test(href)) return true;
  if (!href.startsWith('/') || href.startsWith('//')) return false;
  return !SERVER_PATHS.test(href.split(/[?#]/)[0]);
}

let installed = false;
export function installRouter(): void {
  if (installed) return;
  installed = true;
  shimHashToPath();
  // Bubble phase + defaultPrevented check keeps the listing overlay in
  // charge of its own clicks.
  document.addEventListener('click', (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as HTMLElement).closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a || a.target === '_blank' || a.hasAttribute('download') || !isAppLink(a.getAttribute('href') || '')) return;
    e.preventDefault();
    navigateTo(a.getAttribute('href') || '#/');
  });
  // Legacy code still assigns window.location.hash = '#/search?...'.
  // That creates a history entry; we rewrite that same entry to the
  // real path so Back behaves and the URL stays clean.
  window.addEventListener('hashchange', () => {
    if (shimHashToPath()) window.dispatchEvent(new Event('idx:route'));
  });
}
