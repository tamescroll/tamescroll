# YouTube audit — Tame Scroll Android, signed out, 2026-12-13

Build tested: x86_64 debug built from origin/main e3b92fb (versionCode 1151, 0.1.151; gaze bundle e3b92fb)
in worktree Z:\Apps\Disconnect-wt\yt-audit. No x86 release APK exists, so this is the 1151 source,
not the signed release binary. Device: new AVD `ts_audit` (Pixel 5, Android 36 google_apis x86_64),
emulator-5600, swiftshader. The Redmi was not touched. Screenshots were taken with a 28px blur
stylesheet on every img/video (his rule), so thumbnails are deliberately unreadable.
Read-only throughout: no sign-in, like, subscribe or comment.

Settings at start (fresh install, onboarding "Skip, keep the defaults"): 15 YouTube switches.
ON by default: Topic chips, Recommendations, Ads. OFF: Home feed, Feed shelves, Explore menu, Shorts,
Next and previous buttons, Swiping between videos, Touch lock button, Autoplay next video,
Video previews, Search inserts, Search suggestions, Thumbnail press flash.
"Sign-in and app-install nags" = Always hidden. (02-settings.png, 02b..02e-youtube-switches.png)
The brief assumed defaults were all off; they are not, so pass 1 used the real defaults and the
all-off pass is 40-alloff-*.
All switches were left OFF at the end.

## Issues, worst first

### 1. Every Short is unwatchable: endless /watch <-> /shorts redirect loop (CRITICAL)
- Where: any route to /shorts/<id>: direct link (13-shorts-direct.png), tapping a Short in search
  with Shorts ON (43-shorts-on-tap-short.png), and an outside link
  `https://www.youtube.com/shorts/5LQt0DHNt84` sent to our package (32-link-shorts.png).
- Expected: a Short opens as a normal video on /watch (owner rule "a short is a video").
- Actual: black page, then the app's "No connection" page. Happens with Shorts OFF and ON.
- Evidence (13c-shorts-redirect-loop.json): 94 document requests in 20 s. Our init-entry does
  `location.replace('/watch?v=<id>')`; YouTube now answers `/watch?v=<shortId>` with
  303 -> www.youtube.com/shorts/<id> -> 307 -> 302 -> m.youtube.com/shorts/<id>; our redirect
  fires again. 68 document requests in 15 s with Shorts ON. Plain `/watch?v=5LQt0DHNt84`
  typed directly also lands on /shorts (server redirect), so the loop starts from either side.
  Code: app/gaze/src/init-entry.js shortsToWatch (~line 183), canonical_link_url in lib.rs
  (~line 1435).
- Side effect: ~1,900 "Uncaught TypeError: Cannot redefine property" console errors in logcat
  (Tauri init scripts re-run on every loop load).

### 2. Channel Home and Playlists tabs are blank with Home feed OFF
- Where: m.youtube.com/@MrBeast (14-channel-home.png), /@MrBeast/playlists (17-channel-playlists.png).
- Expected: the channel's own content (owner earlier scoped the grid rule so channel pages render).
- Actual: header, Subscribe and tabs render, the body is empty. Videos tab works (60 visible,
  16-channel-videos.png). About shows the description sheet (18-channel-about.png).
- Evidence: `data-ts-page="channel"` is set, but the unscoped Home-feed rules
  `ytm-browse ytm-item-section-renderer` (n=1), `ytm-browse ytm-shelf-renderer` (n=3) and
  `ytm-browse ytm-section-list-renderer` hide them (rules/youtube.txt line 102 and neighbours).
  With Home feed ON the channel home shows 13 videos (41-allon-channel.png).

### 3. App-install nags are not hidden (switch says "Always hidden")
- "Get the best experience / Access all features…" modal over the watch page
  (20-watch-rick-b-10s.png, 20-watch-rick-e-15s-after-end.png).
- "Try YouTube Kids — An app made just for kids — Open app" card under the video
  (24-fs-a-fullscreen.png portrait shot).
- Evidence: mobile_nags selectors matched 0 visible elements on those pages; only
  `a[href^="intent://"]` and `ytm-companion-slot` matched (hidden). The modal's element was gone
  by the time I queried it, so its tag name is not captured.

### 4. Autoplay next video OFF did not always stop the next video
- Rick Astley (dQw4w9WgXcQ), seeked to the last 20 s then played: "Up next in 8" countdown
  appeared and the app moved to yPYZpwSpKmA&start_radio=1 (20-watch-rick-e-15s-after-end.png,
  20-watch-rick-f-autoplayed.png).
- Charlie bit my finger (_OBlgSz8sSM) during the fullscreen test: video changed to BolrmmphKik
  (24-fs-b-swipeup.png shows the other video).
- Held correctly 3 times: Me at the zoo natural play (21-autoplay-zoo.json, stopped 18.6/19),
  Charlie natural play (22-autoplay-natural.json, stopped 55.4/55.8), Rick seek repeat
  (23-autoplay-rick-seek.png, replay button).
- Rick repeat showed a 15 s clip (dur 15.02) loading into the same <video> at ~211.5/213.06,
  before the 0.6 s guard margin in kid-controls.js; most likely a post-roll ad. My .ad-showing check did not catch it.
  Not proven which path the two failures took; 2 of 5 ends moved on.

### 5. Playlist does not advance to the next item with Autoplay OFF
- Where: watch?v=U5ewn_HTZaM&list=PLi-epCWqWTgKjhTGZVkmN3OLBRQG2mt2W (27-playlist-watch.png,
  28-playlist-after-end.png). Panel works: 31 items, all visible.
- Expected per brief: next item plays. Actual: held at 303.49/303.94, paused, same URL.
  The autoplay guard treats a playlist like any watch page. Could be intended; his call.

### 6. Share -> WhatsApp shows Chromium "Webpage not available" (known, PR 104)
- 33-share-tap.png (YouTube's own web share sheet opens, not Android's), 34-share-whatsapp.png:
  `whatsapp://send/?text=…` -> net::ERR_UNKNOWN_URL_SCHEME, dark text on dark page, no top bar.

### 7. Topic chips ON by default shows nothing
- Chips live inside the home feed. Home feed OFF + chips ON: 0 chips (10-home.png).
  Home feed ON + chips OFF: 0 chips, grid shown (44-only-homefeed-on.png).
  All ON: 23 chips. So the default chips=ON does nothing until Home feed is on.

### 8. Fresh install: YouTube is "chosen" but has no Favourites tile and cannot be added
- After "Skip, keep the defaults", the launcher showed only "+ Add" (01-launcher.png).
  localStorage `tamescroll.chosen=["youtube"]`, library bookmarks `[]`.
  Typing "YouTube" -> "Type the site's address"; typing youtube.com / m.youtube.com -> no
  row at all (03c-added.png), because addMatchBox drops a platform already in `chosen`.
  Reached YouTube by the address box instead.
- Also seen once: Back from Settings left the app for the Android home screen (03-add-site
  first capture), and the next launch opened m.youtube.com directly. Not reproduced; cause unknown.

### 9. Minor
- Search suggestions OFF leaves an empty grey scrim under the search box while typing
  (12-search-minecraft-typing.png). Suggestions switch itself works: ON 395px tall list
  (45-sugg-on-typing.png), OFF display:none (46-sugg-off-typing.png).
- No mini player: tapping YouTube's logo while a video plays stops it and goes home
  (25-mini-player.png). This may be YouTube's signed-out behaviour; not ours to fix.
- "Thumbnail press flash" has no description line in Settings (every other switch has one).

## Worked as expected
- Home opens blank (not Subscriptions): 10-home.png, data-ts-page=home.
- Shorts hidden everywhere with Shorts OFF: pivot tab, search shelves (grid-shelf-view-model 7,
  ytm-shorts-lockup-view-model 28, all display:none), channel Shorts tab (213 lockups hidden,
  15-channel-shorts.png), 0 of 96 /shorts/ links visible in search.
- Search results render (7–11 videos visible); no ads or inserts rendered signed out on the
  emulator, so Ads / Search inserts / Feed shelves / Explore menu / Video previews could not be
  exercised (0 matched with every switch ON).
- Recommendations: default ON 24 related visible; all OFF 0.
- Next/previous buttons: OFF 0x0; ON 48 px each (42-allon-watch-controls.png).
- Touch lock button: ON shows #tamescroll-lock, OFF absent.
- Fullscreen "More videos" entry shows with Recommendations ON (24-fs-b-swipeup.png).
- Outside links: youtu.be/dQw4w9WgXcQ and www.youtube.com/watch?v=jNQXAC9IVRw open in our
  app on m.youtube watch (30-link-youtube.png, 31-link-watch.png).
- No pre-roll or mid-roll ad played on 4 videos; one probable post-roll (see 4).
- No crash, no ANR, one process (pid 4775) for the whole run.
- Memory (TOTAL PSS): 293 MB after home, 302 MB after 3 videos, 308 MB after searches and
  6 videos, 305 MB after 7 searches.

## Not tested / needs sign-in
- Subscriptions, history, library, comments while signed in; ads and Breaking-news shelves that only
  appear signed in or on real devices.
- Swiping between videos (no swipeable surface reached, since Shorts loop).
- Each switch was not flipped individually. I ran all OFF, all ON, Home-feed-only and
  Suggestions-only, and counted every surface's selectors on 5 pages in each run (40-alloff.json, 41-allon.json).
