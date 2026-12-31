import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { start } from '../src/page/youtube-page-kind.mjs';

function fakeWindow(hostname, pathname) {
  const attrs = {};
  const win = {
    location: { hostname, pathname },
    document: { documentElement: { getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = v; } } },
    addEventListener() {},
    setInterval(fn) { win.tick = fn; },
  };
  return { win, attrs };
}

test('a YouTube page is marked at start and again after in-page navigation', () => {
  const { win, attrs } = fakeWindow('m.youtube.com', '/@mkbhd/videos');
  start(win);
  assert.equal(attrs['data-ts-page'], 'channel');
  win.location.pathname = '/feed/subscriptions';
  win.tick();
  assert.equal(attrs['data-ts-page'], 'feed');
  win.location.pathname = '/';
  win.tick();
  assert.equal(attrs['data-ts-page'], 'home');
});

test('a document with no root yet is marked on the next tick', () => {
  const { win, attrs } = fakeWindow('m.youtube.com', '/@mkbhd');
  const root = win.document.documentElement;
  win.document.documentElement = null;
  start(win);
  win.document.documentElement = root;
  win.tick();
  assert.equal(attrs['data-ts-page'], 'channel');
});

test('other sites are left alone', () => {
  const { win, attrs } = fakeWindow('www.reddit.com', '/');
  start(win);
  assert.deepEqual(attrs, {});
  assert.equal(win.tick, undefined);
});

// The rules must not depend on the attribute alone: a channel page with no
// script at all still lists its videos.
test('every m.youtube home rule skips pages that carry a page header', () => {
  const text = readFileSync(new URL('../../../rules/youtube.txt', import.meta.url), 'utf8');
  const home = text.split(/\r?\n/).filter((l) => l.startsWith('m.youtube.com##html:not([data-ts-page='));
  assert.ok(home.length >= 8, `found ${home.length}`);
  for (const l of home) assert.ok(l.includes('ytm-browse:not(:has(> yt-page-header-renderer)) '), l);
});
