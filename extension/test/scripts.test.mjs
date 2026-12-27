import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wantedScripts } from '../src/scripts.js';

const ids = (settings) => wantedScripts(settings).map((s) => s.id).sort();

test('install defaults on YouTube: Shorts redirect, Shorts search chip and autoplay stop, no ad scriptlets (ads shown)', () => {
  assert.deepEqual(ids({ sites: { youtube: { on: true, shown: ['ads', 'watch_recs'] } } }), ['youtube-autoplay', 'youtube-shorts', 'youtube-shorts-chip']);
});

test('ads hidden adds the ad scriptlets in the page world', () => {
  const w = wantedScripts({ sites: { youtube: { on: true, shown: [] } } });
  const ads = w.find((s) => s.id === 'youtube-ads');
  assert.equal(ads.world, 'MAIN');
  assert.equal(ads.runAt, 'document_start');
});

test('bringing back Shorts and autoplay, or turning YouTube off, removes them', () => {
  assert.deepEqual(ids({ sites: { youtube: { on: true, shown: ['ads', 'shorts', 'autoplay_next'] } } }), []);
  assert.deepEqual(ids({ sites: { youtube: { on: false, shown: [] } } }), []);
});

import { parseKill } from '../src/kill.js';

test('kill.json switches YouTube ad blocking and named scripts off, and nothing else', () => {
  const off = { sites: { youtube: { on: true, shown: [] } } };
  assert.ok(ids(off).includes('youtube-ads'));
  const kill = parseKill(JSON.stringify({ adsBlockingOff: ['youtube'], disabledScripts: ['youtube-shorts'] }));
  const w = wantedScripts(off, kill).map((s) => s.id);
  assert.ok(!w.includes('youtube-ads'), 'ad scriptlets unregistered');
  assert.ok(!w.includes('youtube-shorts'), 'named script unregistered');
  assert.ok(w.includes('youtube-autoplay'), 'everything else stays');
  assert.deepEqual(parseKill('not json'), { adsBlockingOff: [], disabledScripts: [] });
  assert.deepEqual(parseKill('{"adsBlockingOff":["youtube","<script>"]}').adsBlockingOff, ['youtube']);
});

test('HaramBlur links to the store of the browser it is opened in, never on Safari', async () => {
  const { companionUrl, HARAMBLUR } = await import('../src/companion.js');
  assert.equal(companionUrl('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'), HARAMBLUR.chrome);
  assert.equal(companionUrl('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0'), HARAMBLUR.chrome);
  assert.equal(companionUrl('Mozilla/5.0 (Windows NT 10.0; rv:133.0) Gecko/20100101 Firefox/133.0'), HARAMBLUR.firefox);
  assert.equal(companionUrl('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'), null);
});

import { onBreak, livePrefs } from '../src/break.js';
import { pageCss } from '../src/rules.js';
import { SITES } from '../src/sites.js';

test('a break pauses every site until breakUntil, then lifts by itself', () => {
  const now = 1_000_000;
  const s = { breakUntil: now + 60_000, sites: { youtube: { on: true, shown: [] }, reddit: { on: true, shown: [] } } };
  assert.equal(onBreak(s, now), true);
  assert.equal(livePrefs(s, 'youtube', now).on, false);
  assert.equal(s.sites.youtube.on, true, 'the stored choice is left alone');
  assert.deepEqual(wantedScripts(s, undefined, now), [], 'no page code during a break');
  assert.ok(wantedScripts(s, undefined, now + 60_001).length > 0, 'page code back after it');
  assert.equal(onBreak({ sites: {} }, now), false);
  assert.equal(onBreak({ breakUntil: 'soon' }, now), false);
});

test('a break empties the page stylesheet', () => {
  const youtube = SITES.find((x) => x.id === 'youtube');
  const s = { breakUntil: Date.now() + 60_000, sites: { youtube: { on: true, shown: [], blur: true } } };
  const css = pageCss({ site: youtube, host: 'www.youtube.com', engine: null, rulesText: '!surface: home Home feed\nyoutube.com##ytd-rich-grid-renderer', blurText: '', prefs: livePrefs(s, 'youtube'), blurStrength: 16 });
  assert.equal(css, '');
});

import { seed } from '../src/settings.js';

test('comments: a YouTube switch that ships shown, hidden only by choice', () => {
  const youtube = SITES.find((x) => x.id === 'youtube');
  const fresh = seed({}, () => '');
  assert.ok(fresh.sites.youtube.shown.includes('comments'), 'fresh install shows comments');
  const old = seed({ sites: { youtube: { on: true, shown: ['ads'] } } }, () => '');
  assert.ok(old.sites.youtube.shown.includes('comments'), 'an update adds it as shown');
  const chosen = seed({ sites: { youtube: { on: true, shown: ['ads'], added: ['comments'] } } }, () => '');
  assert.ok(!chosen.sites.youtube.shown.includes('comments'), 'hiding it later sticks');
  const css = (shown) => pageCss({ site: youtube, host: 'www.youtube.com', engine: null, rulesText: '', blurText: '', prefs: { on: true, shown: ['ads', ...shown] }, blurStrength: 16 });
  assert.match(css([]), /ytd-comments#comments/);
  assert.doesNotMatch(css(['comments']), /ytd-comments/);
});

test('opt-in switches from the 2026-11-26 gap check ship shown and hide only by choice', () => {
  const want = { facebook: ['stories', 'right_rail', 'reactions'], instagram: ['home_feed'], linkedin: ['whole_feed'], x: ['home_timeline'] };
  for (const [id, extra] of Object.entries(want)) {
    const site = SITES.find((x) => x.id === id);
    const fresh = seed({}, () => '');
    const old = seed({ sites: { [id]: { on: true, shown: ['ads'] } } }, () => '');
    for (const e of extra) {
      assert.ok(fresh.sites[id].shown.includes(e), `${id}/${e} shown on a fresh install`);
      assert.ok(old.sites[id].shown.includes(e), `${id}/${e} added as shown on update`);
      const p = site.pageSurfaces.find((x) => x.id === e);
      const css = (shown) => pageCss({ site, host: site.hosts[0], engine: null, rulesText: '', blurText: '', prefs: { on: true, shown: ['ads', ...shown] }, blurStrength: 16 });
      assert.ok(css([]).includes(p.css), `${id}/${e} css applied when hidden`);
      assert.ok(!css([e]).includes(p.css), `${id}/${e} css absent when shown`);
    }
  }
});
