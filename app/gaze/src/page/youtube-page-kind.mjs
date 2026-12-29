// data-ts-page on YouTube, without the gaze bundle (2026-12-28).
//
// rules/youtube.txt keeps the home-feed rules off channel, playlist and
// Subscriptions pages by this attribute, and only init-entry.js wrote it.
// The iPhone app loads no gaze bundle with Blur set to Nothing, so those
// pages were blank there. The page scripts ride the rules payload, which
// every mode gets. Same helper as init-entry.js, so the two writers agree.
import { platformOf, pageKind } from '../diag-report.mjs';

export function start(win = globalThis) {
  if (platformOf(win.location.hostname) !== 'youtube') return;
  const sync = () => {
    const root = win.document.documentElement;
    if (!root) return;
    const kind = pageKind('youtube', win.location.pathname);
    if (root.getAttribute('data-ts-page') !== kind) root.setAttribute('data-ts-page', kind);
  };
  sync();
  win.addEventListener('popstate', sync);
  win.setInterval(sync, 500);
}
