// A SHORT IS A VIDEO (owner 2026-09-05): "if the user were to click a
// shorts link or go to a short, it should play in a normal player
// instead of the shorts scrolling". /shorts/<id> is the same video id as
// /watch?v=<id>; the only thing the shorts URL adds is the vertical
// swipe-to-next feed. So every route to /shorts/ lands on /watch: the
// Rust side rewrites links that arrive from outside (canonical_link_url),
// and init-entry rewrites in-page navigation with this helper. Pure, so
// it is testable without a DOM.

/** The /watch URL for a /shorts/ path, or null when the path is not one. */
export function watchUrlForShorts(pathname, search) {
  var m = /^\/shorts\/([A-Za-z0-9_-]{6,})\/?$/.exec(String(pathname || ''));
  if (!m) return null;
  var q = String(search || '');
  var t = /[?&]t=([0-9]+)/.exec(q);
  return '/watch?v=' + m[1] + (t ? '&t=' + t[1] + 's' : '');
}

/** The /watch URL for an anchor href (absolute or relative), or null. */
export function watchUrlForShortsHref(href, origin) {
  var u;
  try {
    u = new URL(String(href || ''), origin || 'https://m.youtube.com');
  } catch (e) {
    return null;
  }
  if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
  return watchUrlForShorts(u.pathname, u.search);
}

// THE SHORTS FEED ITSELF (2026-11-10). A bare /shorts or /shorts/ is the
// swipe feed with no video named: YouTube picks one and starts the feed.
// There is no video to turn into a watch page, so it goes home instead.
export function isShortsFeedPath(pathname) {
  return /^\/shorts\/?$/.test(String(pathname || ''));
}

/**
 * Where a navigation to `url` must go instead, or null to let it through.
 * `url` is anything a page hands history.pushState / replaceState or an
 * anchor: absolute, root-relative or relative to `base`. A short becomes
 * its watch page, the bare feed becomes home.
 */
export function shortsExitFor(url, base) {
  var u;
  try {
    u = new URL(String(url == null ? '' : url), base || 'https://m.youtube.com/');
  } catch (e) {
    return null;
  }
  if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
  var w = watchUrlForShorts(u.pathname, u.search);
  if (w) return w;
  return isShortsFeedPath(u.pathname) ? '/' : null;
}

// THE SWIPE PLAYER UNDER ANY ADDRESS (2026-11-10). The doors above all
// read the URL. If YouTube ever draws its swipe player at an address
// none of them recognises, the player itself is the tell. These are the
// players' own tags (the same list kid-controls.js keys its touch lock
// on); a hidden or zero-size one is a template, not a player.
export var REEL_PLAYER_SELECTOR =
  'ytm-reel-player-renderer, ytm-shorts-player, ytm-reel-watch, .reel-player, shorts-carousel';

/** Where to go when a visible swipe player is on screen at `pathname`. */
export function reelPlayerExit(pathname, search) {
  var p = String(pathname || '');
  var w = watchUrlForShorts(p, search);
  if (w) return w;
  // A real watch page never holds the swipe player; anywhere else it
  // does, there is no video to name, so home.
  return '/';
}

// ONE SHORT, NO FEED (2026-12-13). YouTube now answers /watch?v=<shortId>
// with a SERVER redirect (HTTP 303) back to /shorts/<id> for visitors in
// its rollout, and the app's visitor is in it: the /shorts -> /watch
// rewrite above bounced ~90 loads in 20s and every Short showed black,
// then "No connection" (emulator audit, 3 ids x 13 /watch variants, 3 of
// 3 redirected; /embed/<id> as a page redirects too). So in the APP a
// Short now plays in YouTube's own Shorts player, alone: init-entry locks
// the swipe that moves the carousel, and these helpers keep the router
// from stepping to another Short. The extension still uses shortsExitFor.

/** The video id of a /shorts/<id> path, or null. */
export function shortIdOf(pathname) {
  var m = /^\/shorts\/([A-Za-z0-9_-]{6,})\/?$/.exec(String(pathname || ''));
  return m ? m[1] : null;
}

/**
 * Where a navigation to `url` must go instead, or null to let it through,
 * when Shorts play alone. `allowedId` is the one Short this page may show
 * (null when none is open). The bare feed goes home; opening a Short from
 * anywhere that is not a Short is allowed; stepping from one Short to
 * ANOTHER (the feed advancing) goes back to the allowed one.
 */
export function shortsSoloExitFor(url, base, allowedId) {
  var u;
  try {
    u = new URL(String(url == null ? '' : url), base || 'https://m.youtube.com/');
  } catch (e) {
    return null;
  }
  if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
  if (isShortsFeedPath(u.pathname)) return '/';
  var id = shortIdOf(u.pathname);
  if (!id || !allowedId || id === allowedId) return null;
  return '/shorts/' + allowedId;
}

// Today's Shorts player (emulator DOM, 2026-12-13): body.page-shorts >
// ... > shorts-carousel > #carousel-scrollable-wrapper > #carousel-items
// (slots moved by transform) > #shorts-moveable-container > shorts-video.
// The older tags stay listed in case a rollout brings them back.
export var SHORTS_CAROUSEL_SELECTOR =
  'shorts-carousel, #carousel-scrollable-wrapper, #carousel-items, #shorts-moveable-container';
