// YouTube's desktop search page (the iPad's YouTube, and every desktop
// browser) has a filter row under the search box: All, Shorts, Unwatched,
// Videos... The Shorts chip lists only Shorts, a way back into what the
// Shorts switch hides everywhere else (ZV, 2026-12-12). The chip carries
// no attribute that names it, only its text, so page CSS cannot reach it
// and it is hidden from here. Runs while Shorts are hidden (extension:
// extension/src/youtube-shorts-chip.js; app: page-scripts.js). The phone
// site's search has no such row.

const CHIPS = 'ytd-search-header-renderer yt-chip-cloud-chip-renderer, ytd-search yt-chip-cloud-chip-renderer';

/** Hides every search filter chip whose whole text is "Shorts". */
export function sweep(root = document) {
  for (const chip of root.querySelectorAll(CHIPS)) {
    if (chip.style.display === 'none') continue;
    if ((chip.textContent || '').trim() !== 'Shorts') continue;
    chip.style.setProperty('display', 'none', 'important');
  }
}

export function start() {
  if (window.__tsShortsChip) return;
  window.__tsShortsChip = 1;
  sweep();
  let queued = false;
  // Watches `document`, not documentElement: at document start there may
  // be no <html> yet to watch.
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      sweep();
    });
  }).observe(document, { childList: true, subtree: true });
}
