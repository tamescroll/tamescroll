// WHO JUDGES THE THUMBNAILS (image-router.mjs, 2026-12-26). The router is
// the object init-entry holds as `gazeWorker`: native TFLite when the
// engine carries the image models, the WebGL worker otherwise. Every gap
// between the two must read as "not ready", never as "clear".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createImageRouter, warmth, SOON_GRACE_MS, WARM_GRACE_MS } from '../src/image-router.mjs';
import { createNativeImageEngine } from '../src/native-images.mjs';
import { nsfwFromScores } from '../src/nsfw-rule.mjs';

const tick = () => new Promise((r) => setImmediate(r));
const bmp = () => ({ width: 720, height: 404, closed: false, close() { this.closed = true; } });

function fakeClient(over) {
  const c = {
    calls: [],
    isDead: false,
    alive: false,
    ready: null,
    go: null,
    dead: () => c.isDead,
    genderReady: () => c.alive && !c.isDead,
    hasNsfw: () => true,
    waitMs: () => 0,
    drawMs: () => 7,
    faces: [],
    reads: [],
    nsfw: false,
    cropFaces(b, soft) { c.calls.push(['faces', soft]); c.bmp = b; return Promise.resolve({ cid: 1, faces: c.faces }); },
    cropGender(cid) { c.calls.push(['gender', cid]); return Promise.resolve({ reads: c.reads }); },
    cropNsfw(cid) { c.calls.push(['nsfw', cid]); return c.nsfw instanceof Error ? Promise.reject(c.nsfw) : Promise.resolve(c.nsfw); },
    releaseCrop(cid) { c.calls.push(['release', cid]); if (c.bmp) c.bmp.close(); },
  };
  c.ready = new Promise((r) => { c.go = () => { c.alive = true; r({ backend: 'gpu' }); }; });
  return Object.assign(c, over || {});
}

function fakeWorker(cb) {
  const w = {
    cb, isDead: false, isReady: true, isSettled: true, terminated: false, judged: 0,
    ready: () => w.isReady && !w.isDead,
    settled: () => w.isSettled,
    genderLoaded: () => true,
    genderReady: () => true,
    askGender() {},
    dead: () => w.isDead,
    backend: () => 'webgl',
    preloadPerson: () => true,
    askedPerson: () => null,
    personFailed: () => false,
    waitMs: () => 3,
    classifyImage: () => { w.judged++; return Promise.resolve({ boxes: [], reads: [], nsfw: false }); },
    videoFrame: () => Promise.resolve({}),
    cropFaces: () => Promise.resolve({ cid: 9, faces: [] }),
    cropGender: () => Promise.resolve({ reads: [] }),
    genderOnce: () => Promise.resolve({ reads: [] }),
    releaseCrop() {},
    terminate() { w.terminated = true; w.isDead = true; w.cb({ type: 'dead', why: 'terminated' }); },
  };
  return w;
}

function rig(o) {
  const workers = [];
  const events = [];
  const timers = [];
  const waits = [];
  const s = { client: null, allowed: true, ...o };
  const r = createImageRouter({
    client: () => s.client,
    allowed: () => s.allowed,
    startWorker: (cb) => { const w = fakeWorker(cb); workers.push(w); return w; },
    onEvent: (e) => events.push(e),
    warm: s.warm,
    setTimeout: (f, ms) => { timers.push(f); waits.push(ms); },
  });
  return { r, s, workers, events, waits, fire: () => { const t = timers.splice(0); t.forEach((f) => f()); } };
}

test('without a native engine the router is the worker, one worker, from the start', async () => {
  const g = rig();
  assert.equal(g.workers.length, 1);
  assert.equal(g.r.ready(), true);
  await g.r.classifyImage(bmp(), {});
  assert.equal(g.workers[0].judged, 1);
  g.workers[0].isDead = true;
  g.workers[0].cb({ type: 'dead', why: 'x' });
  assert.equal(g.r.dead(), true, 'a dead worker with no engine hands the images to the page');
  assert.deepEqual(g.events.map((e) => e.type), ['dead']);
  assert.equal(g.workers.length, 1, 'a worker that died is not restarted in a loop');
});

test('the engine takes over when it is ready, and the idle worker is retired quietly', async () => {
  const c = fakeClient();
  const g = rig({ client: c });
  assert.equal(g.workers.length, 1);
  c.go();
  await tick();
  g.r.nativeReady();
  await tick();
  assert.equal(g.events.at(-1).type, 'native-images');
  const res = await g.r.classifyImage(bmp(), {});
  assert.equal(res.engine, 'native');
  assert.equal(g.workers[0].judged, 0);
  g.fire();
  assert.equal(g.workers[0].terminated, true);
  assert.equal(g.events.filter((e) => e.type === 'dead').length, 0, 'retiring is not a death');
  assert.equal(g.r.ready() && g.r.settled() && !g.r.dead(), true);
  assert.equal(g.r.pageMs(), 7);
});

test('a worker with a request in flight is not retired under it', async () => {
  const c = fakeClient();
  const g = rig({ client: c });
  let done;
  g.workers[0].videoFrame = () => new Promise((r) => { done = r; });
  const p = g.r.videoFrame(bmp());
  c.go();
  await tick();
  g.r.nativeReady();
  g.fire();
  assert.equal(g.workers[0].terminated, false);
  done({});
  await p;
  await tick();
  g.fire();
  assert.equal(g.workers[0].terminated, true);
});

test('a warm engine starts no worker at all; one that never answers gets a worker', async () => {
  const c = fakeClient();
  const g = rig({ client: c, warm: true });
  assert.equal(g.workers.length, 0);
  assert.equal(g.r.ready(), false, 'not ready while waiting: covered, not judged');
  assert.equal(g.r.dead(), false, 'and not dead, so the page loads no models of its own');
  c.go();
  await tick();
  g.r.nativeReady();
  g.fire();
  assert.equal(g.workers.length, 0);

  const h = rig({ client: null, warm: true });
  assert.equal(h.workers.length, 0);
  h.fire();
  assert.equal(h.workers.length, 1);
});

test('an engine loading from cached kernels is given longer than a loaded one', () => {
  const soon = rig({ warm: 2 });
  assert.equal(soon.workers.length, 0);
  assert.deepEqual(soon.waits, [SOON_GRACE_MS]);
  assert.deepEqual(rig({ warm: 1 }).waits, [WARM_GRACE_MS]);
  soon.fire();
  assert.equal(soon.workers.length, 1, 'and still replaced if it never answers');
  assert.equal(rig({ warm: 0 }).workers.length, 1);
});

test('warmth asks the bridge itself when the prestart did not', () => {
  const win = (ready, soon, extra) => ({
    location: { hostname: 'm.youtube.com' },
    TsNativePort: { imagesReady: () => ready, imagesSoon: () => soon },
    ...extra,
  });
  assert.equal(warmth(win(true, false)), 1);
  assert.equal(warmth(win(false, true)), 2);
  assert.equal(warmth(win(false, false)), 0, 'kernels still to compile: the worker covers that');
  assert.equal(warmth(win(true, false, { __TS_GAZE_PREWORKER: {} })), 0, 'one is running already');
  assert.equal(warmth(win(false, false, { __TS_NATIVE_WARM: 2 })), 2);
  assert.equal(warmth(win(true, false, { location: { hostname: 'www.reddit.com' } })), 0);
  assert.equal(warmth({ location: { hostname: 'm.youtube.com' } }), 0, 'desktop and iPhone');
});

test('an engine that dies brings a fresh worker up, and is not ready in between', async () => {
  const c = fakeClient();
  const g = rig({ client: c, warm: true });
  c.go();
  await tick();
  g.r.nativeReady();
  await tick();
  c.isDead = true;
  g.r.nativeDead();
  assert.equal(g.workers.length, 1);
  g.workers[0].isReady = false;
  assert.equal(g.r.ready(), false);
  g.workers[0].isReady = true;
  await g.r.classifyImage(bmp(), {});
  assert.equal(g.workers[0].judged, 1);
});

test('NATIVE_IMAGES off, or an engine without the NSFW model, keeps the worker', async () => {
  const c = fakeClient();
  c.go();
  await tick();
  const g = rig({ client: c, allowed: false });
  await g.r.classifyImage(bmp(), {});
  assert.equal(g.workers[0].judged, 1);
  const c2 = fakeClient({ hasNsfw: () => false });
  c2.go();
  await tick();
  const h = rig({ client: c2 });
  await h.r.classifyImage(bmp(), {});
  assert.equal(h.workers[0].judged, 1);
});

test('the native answer: faces, gender and NSFW off one bitmap, then released', async () => {
  const c = fakeClient();
  c.go();
  const e = createNativeImageEngine(c);
  await tick();
  c.nsfw = true;
  const b = bmp();
  const r = await e.classifyImage(b, {});
  assert.equal(r.nsfw, true);
  assert.deepEqual(c.calls, [['faces', true], ['nsfw', 1], ['release', 1]]);
  assert.equal(b.closed, true);
  c.calls.length = 0;
  await e.classifyImage(bmp(), { noNsfw: true });
  assert.deepEqual(c.calls.map((x) => x[0]), ['faces', 'release'], 'an avatar is a face question only');
});

test('NSFW is skipped only when a face already keeps the image covered', async () => {
  const c = fakeClient();
  c.go();
  const e = createNativeImageEngine(c);
  await tick();
  const face = { x1: 0.1, y1: 0.1, x2: 0.3, y2: 0.5, confidence: 0.9 };
  const read = (gender) => ({ gender, genderScore: 0.95, raw: gender === 'female' ? 0.02 : 0.98, age: 30, childMass: 0, shape: { norm: 20 }, box: face });
  c.faces = [face];
  c.reads = [read('female')];
  const a = await e.classifyImage(bmp(), { skipNsfwFor: 'man' });
  const b = await e.classifyImage(bmp(), {});
  assert.equal(b.nsfwSkipped, false);
  assert.equal(c.calls.filter((x) => x[0] === 'nsfw').length, a.nsfwSkipped ? 1 : 2);
  assert.equal(a.nsfwSkipped, true, 'the flagged woman already covers it');
});

test('a classifier error rejects the image: covered and retried, never cleared', async () => {
  const c = fakeClient();
  c.go();
  const e = createNativeImageEngine(c);
  await tick();
  c.nsfw = new Error('native timeout');
  await assert.rejects(e.classifyImage(bmp(), {}));
  assert.equal(c.calls.at(-1)[0], 'release');
});

test('the NSFW rule: shipped bars, and garbage is an error, not a clean', () => {
  assert.equal(nsfwFromScores([0, 0.3, 0, 0.21, 0]), true);
  assert.equal(nsfwFromScores([0.5, 0.2, 0, 0.3, 0]), false);
  assert.equal(nsfwFromScores([0, 0, 0.19, 0, 0.81]), true);
  assert.equal(nsfwFromScores([0, 0, 0.2, 0, 0.8]), false);
  assert.throws(() => nsfwFromScores([NaN, 0, 0, 0, 0]));
  assert.throws(() => nsfwFromScores([1]));
});

test('init-entry wires the router, both notices and the draw charge', () => {
  const src = readFileSync(new URL('../src/init-entry.js', import.meta.url), 'utf8');
  assert.match(src, /gazeWorker = createImageRouter\(\{/);
  assert.match(src, /return NATIVE_IMAGES > 0 && NATIVE_INFER > 0;/);
  assert.match(src, /gazeWorker\.nativeReady\(\)/);
  assert.match(src, /gazeWorker\.nativeDead\(\)/);
  assert.match(src, /mainMs \+= drawn - pageMsCharged/);
});
