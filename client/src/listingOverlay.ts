// Listing overlay trigger, split out of Pages.tsx (performance round 2)
// so App's listing cards can dispatch the overlay event without pulling
// the lazy Pages chunk into the main bundle. Pages.tsx re-exports this
// for its own cards; behavior is unchanged.
export function openListingOverlay(e: { preventDefault: () => void }, key: string) {
  e.preventDefault();
  window.dispatchEvent(new CustomEvent('secondshore:open-listing', { detail: { key } }));
}
