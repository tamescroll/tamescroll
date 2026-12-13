// "Autoplay next video" off, the backstop (2026-12-13): the router moving
// from one watch page to ANOTHER video with no tap behind it is autoplay,
// whatever drew the countdown. It is dropped and the picked video reloads;
// a step a person tapped goes through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SRC = readFileSync(new URL('../../src-tauri/kid-controls.js', import.meta.url), 'utf8');

function page({ autoplayOff = true } = {}) {
  const winListeners = {};
  const pushed = [];
  const replaced = [];
  let now = 100000;
  const location = {
    pathname: '/watch',
    href: 'https://m.youtube.com/watch?v=AAAAAAAAAAA',
    replace(u) { replaced.push(u); },
  };
  const history = { pushState(s, t, u) { pushed.push(u); }, replaceState(s, t, u) { pushed.push(u); } };
  const window = {
    addEventListener(type, fn) { (winListeners[type] = winListeners[type] || []).push(fn); },
  };
  const document = { body: {}, addEventListener() {}, querySelectorAll() { return []; } };
  const FakeDate = { now: () => now };
  const ctx = { window, document, location, history, URL, Date: FakeDate, isFinite, Math, setTimeout, setInterval() {} };
  vm.createContext(ctx);
  const cfg = JSON.stringify({ swipeOff: false, lock: false, autoplayOff });
  vm.runInContext(SRC.replace('/*TS_KID*/ null', cfg), ctx);
  return {
    history, pushed, replaced,
    tap() { (winListeners.pointerdown || []).forEach((f) => f({})); },
    wait(ms) { now += ms; },
  };
}

test('a step to another video with no tap behind it is dropped', () => {
  const p = page();
  p.wait(60000);
  p.history.pushState({}, '', '/watch?v=BBBBBBBBBBB&start_radio=1');
  assert.deepEqual(p.pushed, [], 'the router never moved');
  assert.deepEqual(p.replaced, ['https://m.youtube.com/watch?v=AAAAAAAAAAA'], 'the picked video reloads');
});

test('a tapped video goes through', () => {
  const p = page();
  p.wait(60000);
  p.tap();
  p.wait(1500);
  p.history.pushState({}, '', '/watch?v=BBBBBBBBBBB');
  assert.deepEqual(p.pushed, ['/watch?v=BBBBBBBBBBB']);
  assert.deepEqual(p.replaced, []);
});

test('the same video with new params, and leaving the watch page, go through', () => {
  const p = page();
  p.wait(60000);
  p.history.replaceState({}, '', '/watch?v=AAAAAAAAAAA&pp=x');
  p.history.pushState({}, '', '/results?search_query=x');
  assert.equal(p.pushed.length, 2);
});

test('with autoplay allowed nothing is hooked', () => {
  const p = page({ autoplayOff: false });
  p.wait(60000);
  p.history.pushState({}, '', '/watch?v=BBBBBBBBBBB');
  assert.deepEqual(p.pushed, ['/watch?v=BBBBBBBBBBB']);
});
