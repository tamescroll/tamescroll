// HIDE POSTS LABELLED AS AI (ZV 2026-12-13, an opt-in switch). Instagram
// marks SOME AI-made posts with a small label under the author's name
// ("AI info", seen on his Redmi as "AI content"). Only labelled posts can
// be caught: an unlabelled AI post looks like any other, and the switch's
// own words say so. CSS cannot read words, hence page code.

const LABEL = /^(AI info|AI content|Made with AI|AI-generated)$/i;

/** True when `article` carries Instagram's AI label in its header area. */
export function aiLabelled(article) {
  for (const el of article.querySelectorAll('span, a, div[role="button"]')) {
    if (el.children.length > 1) continue;
    if (LABEL.test((el.textContent || '').trim())) return true;
  }
  return false;
}

function sweep() {
  for (const a of document.querySelectorAll('main article')) {
    if (a.dataset.tsAi === '1') continue;
    if (aiLabelled(a)) {
      a.dataset.tsAi = '1';
      a.style.setProperty('display', 'none', 'important');
    }
  }
}

/** Starts the sweep. Safe to call twice. */
export function start() {
  if (window.__tsIgAi) return;
  window.__tsIgAi = 1;
  sweep();
  new MutationObserver(sweep).observe(document.documentElement, { childList: true, subtree: true });
}
