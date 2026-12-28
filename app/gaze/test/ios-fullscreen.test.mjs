// Full screen on iPhone (app/src-tauri/ios-fullscreen.js): the app's own,
// so the video stays in the page with the touch lock over it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SRC = readFileSync(new URL('../../src-tauri/ios-fullscreen.js', import.meta.url), 'utf8');

function page({ hostname = 'm.youtube.com', bridge = true, vw = 1920, vh = 1080 } = {}) {
  const asked = [];
  const events = [];
  class Element {
    constructor(id, tagName) { this.id = id; this.tagName = tagName; this.attrs = {}; this.isConnected = true; }
    setAttribute(k, v) { this.attrs[k] = v; }
    removeAttribute(k) { delete this.attrs[k]; }
    dispatchEvent(e) { events.push([this.id, e.type]); }
    querySelector(s) { return s === 'video' && this === player ? video : null; }
    closest(s) { return s === '#player-container-id' ? player : null; }
    appendChild() {}
  }
  class HTMLVideoElement extends Element {}
  HTMLVideoElement.prototype.webkitEnterFullscreen = () => { throw new Error("Apple's player opened"); };
  class Document {}
  const player = new Element('player-container-id', 'DIV');
  const video = new HTMLVideoElement('v', 'VIDEO');
  video.videoWidth = vw;
  video.videoHeight = vh;
  const document = Object.assign(new Document(), {
    documentElement: new Element('html', 'HTML'), body: new Element('body', 'BODY'), head: new Element('head', 'HEAD'),
    getElementById: () => null, createElement: () => ({}),
    querySelector: (s) => (s === '#player-container-id' ? player : null),
    dispatchEvent(e) { events.push(['document', e.type]); },
  });
  const ticks = [];
  const location = { hostname, pathname: '/watch' };
  const window = { HTMLVideoElement, scrollY: 0, scrollTo() {}, dispatchEvent() {} };
  window.top = window;
  if (bridge) window.webkit = { messageHandlers: { tsFullscreen: { postMessage: (m) => asked.push({ ...m }) } } };
  const ctx = vm.createContext({ window, document, location, Element, Document, HTMLVideoElement, Promise, Object, TypeError,
    Event: class { constructor(type) { this.type = type; } }, setTimeout() {},
    setInterval: (f) => ticks.push(f), clearInterval() {} });
  vm.runInContext(SRC, ctx);
  return { asked, events, player, video, document, location, tick: () => ticks.at(-1)() };
}

test('the standard way in and out: the player fills the screen, turned on its side', async () => {
  const p = page();
  assert.equal(p.document.fullscreenEnabled, true);
  await p.player.requestFullscreen();
  assert.equal(p.document.fullscreenElement, p.player, 'the touch lock moves into this element');
  assert.ok('data-ts-fs-fill' in p.player.attrs);
  assert.deepEqual(p.asked, [{ on: true, landscape: true }]);
  await p.document.exitFullscreen();
  assert.equal(p.document.fullscreenElement, null);
  assert.ok(!('data-ts-fs-fill' in p.player.attrs));
  assert.deepEqual(p.asked.at(-1), { on: false, landscape: false });
  assert.deepEqual(p.events.map((e) => e[1]), ['fullscreenchange', 'fullscreenchange']);
});

test("a call for Apple's player lands here too, and a second one leaves", () => {
  const p = page();
  p.video.webkitEnterFullscreen();
  assert.equal(p.document.fullscreenElement, p.player);
  p.video.webkitEnterFullscreen();
  assert.equal(p.document.fullscreenElement, null);
});

test("YouTube's own button asks for the bare video, in and out", async () => {
  const p = page();
  await p.video.requestFullscreen();
  assert.equal(p.document.fullscreenElement, p.player, 'the padlock cannot be drawn inside a video');
  assert.ok('onfullscreenchange' in p.document);
  await p.video.requestFullscreen();
  assert.equal(p.document.fullscreenElement, null);
  assert.equal(p.asked.at(-1).on, false);
});

test('a page that asks both ways stays in full screen', async () => {
  const p = page();
  await p.player.requestFullscreen();
  p.video.webkitEnterFullscreen();
  assert.equal(p.document.fullscreenElement, p.player);
});

test('an upright video keeps the screen upright', async () => {
  const p = page({ vw: 1080, vh: 1920 });
  await p.player.requestFullscreen();
  assert.deepEqual(p.asked, [{ on: true, landscape: false }]);
});

test('full screen on the whole page still fills the screen with the player', async () => {
  const p = page();
  await p.document.documentElement.requestFullscreen();
  assert.equal(p.document.fullscreenElement, p.document.documentElement);
  assert.ok('data-ts-fs-fill' in p.player.attrs);
});

test('leaving the video page leaves full screen', async () => {
  const p = page();
  await p.player.requestFullscreen();
  p.tick();
  assert.ok(p.document.fullscreenElement, 'still on the video');
  p.location.pathname = '/';
  p.tick();
  assert.equal(p.document.fullscreenElement, null);
  assert.equal(p.asked.at(-1).on, false);
});

test('nothing changes off YouTube or without the iPhone app', () => {
  assert.equal(page({ hostname: 'notyoutube.com' }).document.fullscreenEnabled, undefined);
  assert.equal(page({ bridge: false }).document.fullscreenEnabled, undefined);
});
