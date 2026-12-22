// A Short from a link plays alone (2026-12-21): a swipe on it is swallowed,
// and the element that saw the touch start is told it was cancelled, or
// YouTube reads the swallowed swipe as a long press and opens an empty
// menu sheet under the Short.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SRC = readFileSync(new URL('../../src-tauri/kid-controls.js', import.meta.url), 'utf8');

function page() {
  const on = {};
  const fired = [];
  const target = {
    closest: (sel) => (/shorts-carousel/.test(sel) ? {} : null),
    dispatchEvent(ev) { fired.push(ev); return true; },
  };
  class Touch { constructor(o) { Object.assign(this, o); } }
  class TouchEvent { constructor(type, o) { this.type = type; Object.assign(this, o); } }
  const window = { addEventListener(type, fn) { (on[type] = on[type] || []).push(fn); } };
  const document = {
    body: {}, head: { appendChild() {} }, documentElement: {},
    addEventListener() {}, querySelectorAll() { return []; },
    createElement: () => ({}),
  };
  const location = { pathname: '/shorts/5LQt0DHNt84', href: 'https://m.youtube.com/shorts/5LQt0DHNt84' };
  const ctx = { window, document, location, history: { pushState() {}, replaceState() {} }, URL, Date, Math, isFinite,
    setTimeout, setInterval() {}, Touch, TouchEvent };
  vm.createContext(ctx);
  vm.runInContext(SRC.replace('/*TS_KID*/ null', JSON.stringify({ swipeOff: true, lock: false, autoplayOff: false })), ctx);
  function send(type, y) {
    let prevented = false, stopped = false;
    const t = { clientX: 200, clientY: y, identifier: 7 };
    const e = { type, target, touches: type === 'touchend' ? [] : [t], cancelable: true,
      preventDefault() { prevented = true; }, stopImmediatePropagation() { stopped = true; } };
    (on[type] || []).forEach((f) => f(e));
    return { prevented, stopped };
  }
  return { send, fired };
}

test('a swipe on a Short is swallowed and the held touch is cancelled once', () => {
  const p = page();
  p.send('touchstart', 600);
  const m1 = p.send('touchmove', 550);
  const m2 = p.send('touchmove', 300);
  const end = p.send('touchend', 0);
  assert.ok(m1.prevented && m1.stopped && m2.stopped && end.stopped, 'the swipe never reaches YouTube');
  assert.equal(p.fired.length, 1, 'one touchcancel, on the first swallowed move');
  assert.equal(p.fired[0].type, 'touchcancel');
  assert.equal(p.fired[0].changedTouches[0].identifier, 7);
});

test('a tap (no move past the slop) is left alone', () => {
  const p = page();
  p.send('touchstart', 600);
  const m = p.send('touchmove', 605);
  const end = p.send('touchend', 0);
  assert.ok(!m.stopped && !end.stopped);
  assert.equal(p.fired.length, 0);
});
