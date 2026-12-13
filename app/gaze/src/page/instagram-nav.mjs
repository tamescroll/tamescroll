// Instagram, the way YouTube is tamed (ZV 2026-12-13: "the main fitna is
// the reels tab ... make sure reels are done for and the main stuff is
// handled"; "normal content can still flow in if you're following
// someone").
//
// Two doors, each its own page script so each follows its own switch:
//
// REELS (`instagram-reels`, runs while Reels is hidden). /reels/ is the
// endless swipe feed; /reels/<id>/ is the same feed starting at one reel.
// /reel/<id>/ is that reel on its own, as a normal post with no swipe
// (measured on his Redmi 2026-12-13: one video, a swipe goes nowhere).
// So a named reel lands on /reel/<id>/ and the bare feed goes home --
// the same shape as YouTube's /shorts/ -> /watch.
//
// FOLLOWING (`instagram-following`, runs while Suggested posts is
// hidden). Instagram's own following-only feed is /?variant=following:
// posts from accounts you follow, newest first. On his phone it showed no
// suggested posts and no ads, where / showed 22 suggested posts and 5 ads
// in 29. So home IS the following feed.
//
// Three ways in, as for YouTube's shorts: a tapped link (click hook),
// Instagram's own router (pushState / replaceState), and a 500ms tick for
// anything the first two never saw. Pure helpers first, testable without
// a DOM.

export const FOLLOWING_HOME = '/?variant=following';

function parse(url, base) {
  try {
    return new URL(String(url == null ? '' : url), base || 'https://www.instagram.com/');
  } catch (e) {
    return null;
  }
}

function isInstagram(u) {
  return !!u && /(^|\.)instagram\.com$/i.test(u.hostname);
}

/**
 * Where a navigation to `url` must go instead while reels are hidden,
 * or null to let it through. The bare feed goes home; a feed opened at
 * one reel becomes that reel alone.
 */
export function reelsExitFor(url, base) {
  const u = parse(url, base);
  if (!isInstagram(u)) return null;
  const p = u.pathname;
  if (/^\/reels\/?$/.test(p)) return '/';
  const m = /^\/reels\/([A-Za-z0-9_-]{5,})\/?$/.exec(p);
  if (m) return '/reel/' + m[1] + '/';
  return null;
}

/** True when `url` is the algorithmic home ("/" without a feed variant). */
export function isForYouHome(url, base) {
  const u = parse(url, base);
  if (!isInstagram(u) || u.pathname !== '/') return false;
  return u.searchParams.get('variant') !== 'following';
}

export const MESSAGES_HOME = '/direct/inbox/';

/**
 * MESSAGES ONLY (ZV 2026-12-13, an opt-in switch): with the home feed
 * switched off, home -- either feed -- is the inbox.
 */
export function messagesExitFor(url, base) {
  const u = parse(url, base);
  return isInstagram(u) && u.pathname === '/' ? MESSAGES_HOME : null;
}

/** Where home must go instead while suggested posts are hidden, or null. */
export function followingExitFor(url, base) {
  return isForYouHome(url, base) ? FOLLOWING_HOME : null;
}

// ---------- page side ----------

const exits = [];

function exitFor(url, base) {
  // Messages only outranks the following feed: both rewrite home.
  const order = exits.includes(messagesExitFor) ? [messagesExitFor, ...exits.filter((f) => f !== messagesExitFor)] : exits;
  for (const f of order) {
    let w = f(url, base);
    // The reels feed's way out is home, and home may itself have a way out.
    if (w) {
      for (const g of order) {
        const again = g === f ? null : g(w, base);
        if (again) w = again;
      }
      return w;
    }
  }
  return null;
}

function here() {
  return location.pathname + location.search;
}

function tick() {
  const w = exitFor(location.href, location.href);
  if (w && w !== here()) location.replace(w);
}

function install() {
  if (window.__tsIgNav) return;
  window.__tsIgNav = 1;
  document.addEventListener(
    'click',
    (ev) => {
      const a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (!a) return;
      const w = exitFor(a.getAttribute('href'), location.href);
      if (!w) return;
      ev.preventDefault();
      ev.stopPropagation();
      location.assign(w);
    },
    true,
  );
  for (const name of ['pushState', 'replaceState']) {
    const orig = history[name];
    if (typeof orig !== 'function' || orig.__tsIgNav) continue;
    const hooked = function (state, title, url) {
      if (url != null) {
        const w = exitFor(url, location.href);
        if (w) {
          if (name === 'pushState') location.assign(w);
          else location.replace(w);
          return;
        }
      }
      return orig.apply(this, arguments);
    };
    hooked.__tsIgNav = true;
    try {
      history[name] = hooked;
    } catch (e) {
      /* a frozen history keeps the tick as the only door */
    }
  }
  addEventListener('popstate', tick);
  setInterval(tick, 500);
}

function add(f) {
  if (!exits.includes(f)) exits.push(f);
  install();
  tick();
}

/** Reels feed -> home, /reels/<id> -> /reel/<id>/. */
export function startReels() {
  add(reelsExitFor);
}

/** Home -> the following-only feed. */
export function startFollowing() {
  add(followingExitFor);
}

/** Home (either feed) -> Messages. */
export function startMessagesOnly() {
  add(messagesExitFor);
}
