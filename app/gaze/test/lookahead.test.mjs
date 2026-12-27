// LOOK-AHEAD (lookahead.mjs + ../src-tauri/media-tap.js, 2026-12-26):
// decode the bytes the page already has, a little ahead of the playhead.
// Real decoding was checked in Chromium (frame number painted into the
// picture against the media time the scan reported); this pins the parts
// with branches: the store, the tap's read-only contract, and the exits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createStore, createFeed, attachLookahead, BEHIND_LIMIT_MS, BEHIND_TRIES, COVER_LIFT_S, coverHolds, LEAD_MS, MAX_RATE, START_WAIT_MS } from '../src/lookahead.mjs';

const TAP = readFileSync(new URL('../../src-tauri/media-tap.js', import.meta.url), 'utf8');
const WEBM = new Uint8Array(readFileSync(new URL('./fixtures/tiny-vp9.webm', import.meta.url)));
const cfg = (id) => ({ id, codec: 'vp09.00.10.08', description: null, width: 96, height: 54 });
const sample = (pts, key, config, tag) => ({ pts, key, config, data: new Uint8Array(10), tag });

test('store: a newer quality replaces the time it covers and nothing else', () => {
  const s = createStore();
  const a = cfg(1);
  const b = cfg(2);
  for (let t = 0; t < 12; t++) s.add(sample(t, t % 4 === 0, a));
  assert.deepEqual(s.groups.map((g) => g.start), [0, 4, 8]);
  s.breakRun();
  for (let t = 4; t < 8; t++) s.add(sample(t + 0.1, t === 4, b));
  assert.deepEqual(s.groups.map((g) => [g.start, g.config.id]), [[0, 1], [4, 1], [4.1, 2], [8, 1]]);
  s.breakRun();
  for (let t = 4; t < 8; t++) s.add(sample(t, t === 4, b));
  assert.deepEqual(s.groups.map((g) => [g.start, g.config.id]), [[0, 1], [4, 2], [8, 1]]);
  assert.equal(s.bytes(), 120);
  assert.equal(s.find(5.5), 1);
  assert.equal(s.find(-3), -1);
});

test('store: samples before the first key frame are not decodable and are dropped', () => {
  const s = createStore();
  s.add(sample(1, false, cfg(1)));
  assert.equal(s.groups.length, 0);
  s.add(sample(2, true, cfg(1)));
  s.breakRun();
  s.add(sample(3, false, cfg(1)));
  assert.equal(s.groups[0].samples.length, 1, 'a run that was broken does not continue the last group');
});

function page(tuning, note) {
  const appended = [];
  class SourceBuffer {
    constructor() { this.timestampOffset = 0; }
    appendBuffer(d) { if (d === 'boom') throw new Error('quota'); appended.push(d); return 'page result'; }
    abort() {}
    changeType() {}
  }
  class MediaSource { addSourceBuffer() { return new SourceBuffer(); } }
  const store = note === undefined ? {} : { tsLookahead: note };
  const w = {
    MediaSource, SourceBuffer, location: { hostname: 'm.youtube.com' },
    VideoDecoder: function () {}, ArrayBuffer, Uint8Array,
    sessionStorage: { getItem: (k) => (k in store ? store[k] : null) },
    URL: { createObjectURL: () => 'blob:1' },
    __TS_GAZE_TUNING__: tuning,
  };
  w.window = w;
  w.top = w;
  vm.runInNewContext(TAP, w);
  return { w, appended };
}
const ON = '{"PLAYER_VIDEO_BLUR":1,"LOOKAHEAD":1}';

test('tap: the page gets its own bytes, results and errors; we get a copy', () => {
  const { w, appended } = page(ON);
  const ms = new w.MediaSource();
  const url = w.URL.createObjectURL(ms);
  const sb = ms.addSourceBuffer('video/webm; codecs="vp9"');
  const bytes = new Uint8Array([1, 2, 3, 4]).subarray(1, 3);
  assert.equal(sb.appendBuffer(bytes), 'page result');
  assert.equal(appended[0], bytes, 'the same object goes through, untouched');
  const seen = [];
  const door = w.__TS_TAKE_MEDIA_TAP();
  door.listen((rec, ev) => seen.push(ev));
  bytes[0] = 99;
  sb.timestampOffset = 5;
  sb.appendBuffer(new Uint8Array([7]).buffer);
  assert.deepEqual(seen.map((e) => e.kind), ['open', 'append', 'append']);
  assert.deepEqual(Array.from(seen[1].data), [2, 3], 'a copy: the page may reuse its buffer');
  assert.equal(seen[2].offset, 5);
  assert.throws(() => sb.appendBuffer('boom'), /quota/);
  assert.equal(seen.length, 3, 'an append the buffer refused is not ours either');
  assert.equal(door.sourceOf({ currentSrc: url }), ms);
  assert.equal(w.__TS_TAKE_MEDIA_TAP(), null, 'one door, once');
});

test('tap: copies nothing while in-video blur is off, and never audio', () => {
  for (const [tuning, note] of [
    ['{"PLAYER_VIDEO_BLUR":0,"LOOKAHEAD":1}', undefined],
    ['{"PLAYER_VIDEO_BLUR":1,"LOOKAHEAD":0}', undefined],
    [undefined, undefined],
    [ON, '0'],
  ]) {
    const { w } = page(tuning, note);
    const sb = new w.MediaSource().addSourceBuffer('video/webm; codecs="vp9"');
    sb.appendBuffer(new Uint8Array(4));
    const seen = [];
    w.__TS_TAKE_MEDIA_TAP().listen((r, e) => seen.push(e));
    assert.equal(seen.length, 0, JSON.stringify([tuning, note]));
  }
  const { w } = page(ON);
  new w.MediaSource().addSourceBuffer('audio/webm; codecs="opus"').appendBuffer(new Uint8Array(4));
  const seen = [];
  w.__TS_TAKE_MEDIA_TAP().listen((r, e) => seen.push(e));
  assert.equal(seen.length, 0);
});

function rig(opts) {
  const src = {};
  let send;
  const feed = createFeed({ listen: (f) => { send = f; }, sourceOf: () => src, stop() {} });
  const rec = { source: src };
  send(rec, { kind: 'open', type: 'video/webm; codecs="vp9"' });
  send(rec, { kind: 'append', data: WEBM, offset: 0 });
  const heard = {};
  const video = {
    currentTime: 0, playbackRate: 1, paused: false, seeking: false,
    addEventListener: (t, f) => { heard[t] = f; }, removeEventListener: (t) => { delete heard[t]; },
  };
  const fed = [];
  let clock = 0;
  const lost = [];
  class Decoder {
    constructor(cb) { this.cb = cb; this.decodeQueueSize = 0; }
    static isConfigSupported(c) { Decoder.asked = { ...c }; return Promise.resolve({ supported: opts?.supports ? opts.supports(c) : true }); }
    configure() {}
    decode(c) { if (Decoder.stalled) return; fed.push(c.timestamp / 1e6); this.cb.output({ timestamp: c.timestamp, close() {} }); }
    close() {}
  }
  if (opts?.size) for (const gr of feed.find(video).store.groups) Object.assign(gr.config, opts.size);
  const la = attachLookahead(video, {
    feed, leadMs: opts?.leadMs || 1000, Decoder, Chunk: function (i) { Object.assign(this, i); },
    now: () => clock, onLost: (w) => lost.push(w), onJump: opts?.onJump, unseen: opts?.unseen,
  });
  return { la, video, heard, fed, lost, send, rec, Decoder, step: (ms) => { clock += ms; } };
}
const settle = () => new Promise((r) => setTimeout(r, 70));

test('scan: hardware only, starts far enough ahead to judge what is still to come, never past the lead', async () => {
  const g = rig();
  await settle();
  assert.equal(g.Decoder.asked.hardwareAcceleration, 'prefer-hardware');
  assert.equal(g.la.starting(), false, 'there at once');
  assert.ok(Math.min(...g.fed) === 0, 'everything from the playhead is decoded: a cut in it must be seen');
  for (let i = 0; i < 12; i++) { g.step(200); await settle(); }
  assert.ok(Math.abs(Math.max(...g.fed) - 1) < 0.11, 'the lead settles at leadMs: ' + Math.max(...g.fed));
  assert.equal(g.la.newestMediaTime(), Math.max(...g.fed));
  g.la.detach();
  assert.deepEqual(Object.keys(g.heard), []);
});

test('scan: a small stream may use the software decoder, a larger one may not', async () => {
  const software = (c) => !c.hardwareAcceleration;
  const small = rig({ supports: software, size: { width: 426, height: 240 } });
  await settle();
  assert.deepEqual(small.lost, []);
  assert.ok(small.fed.length > 0);
  small.la.detach();
  const big = rig({ supports: software, size: { width: 640, height: 360 } });
  await settle();
  assert.equal(big.lost.length, 1);
  assert.equal(big.fed.length, 0);
});

test('scan: no hardware decoder means no scan, said once', async () => {
  const g = rig({ supports: () => false });
  await settle();
  assert.equal(g.lost.length, 1);
  assert.match(g.lost[0], /no hardware decoder/);
  assert.equal(await g.la.requestVerdictFrame(), null);
});

test('scan: a phone that cannot keep ahead hands the video back', async () => {
  const g = rig();
  await settle();
  g.video.currentTime = 2.9; // the clip ends at 2.9: nothing newer will ever come
  g.heard.seeking();
  g.video.currentTime = 60;
  await settle();
  g.step(BEHIND_LIMIT_MS + 1);
  await settle();
  assert.deepEqual(g.lost, ['cannot keep ahead: no bytes'], 'bytes we never got will not come: at once');
});

test('scan: a decoder that stalls gets started over, covered, before the video is handed back', async () => {
  let jumps = 0;
  const g = rig({ onJump: () => { jumps++; } });
  await settle();
  g.Decoder.stalled = true;
  g.heard.seeking();
  await settle();
  for (let i = 0; i < BEHIND_TRIES; i++) {
    g.step(1); await settle();
    g.step(BEHIND_LIMIT_MS + 1); await settle();
    assert.equal(jumps, i + 1, 'started over, and the caller covers');
    assert.deepEqual(g.lost, []);
  }
  g.step(1); await settle();
  g.step(BEHIND_LIMIT_MS + 1); await settle();
  assert.deepEqual(g.lost, ['cannot keep ahead: no frames']);
});

test('scan: a new stream on the element detaches and says which kind of loss it was', async () => {
  const g = rig();
  await settle();
  g.heard.loadstart();
  assert.deepEqual(g.lost, ['new stream']);
});

test('init-entry: the pass, the gate, the crops and the cut all read the scanned frame', () => {
  const src = readFileSync(new URL('../src/init-entry.js', import.meta.url), 'utf8');
  assert.match(src, /return LOOKAHEAD === 1 && !!mediaFeed && !aheadRefused && workerVideo\(\);/);
  assert.match(src, /if \(aheadPossible\(\) && mediaFeed\.has\(video\)\) \{\s*p = attachLookahead\(video/);
  // The delay line is left, cover first, once the stream has turned up.
  assert.match(src, /presenter && !presenter\.ahead &&\s*aheadPossible\(\) && mediaFeed\.has\(video\)[\s\S]{0,200}delayDetach\(\);\s*coverVideo\(\);\s*delayAttach\(\);/);
  assert.match(src, /lateAttachPending && !awaitingStream\(\)/);
  assert.match(src, /if \(presenter && presenter\.ahead\) \{[\s\S]{0,600}gateAhead\(now, false\);\s*return;/);
  assert.match(src, /gateAhead\(now, true\);\s*lastSample = now;\s*sampling = true;\s*var myEpoch = passEpoch;/);
  assert.match(src, /presenter\.ahead && presenter\.regionSource\(\)\) \|\| video/);
  assert.match(src, /presenter\.ahead && typeof newest === 'number'\) return newest;/);
});

test('feed.has: a stream counts only once there is something to decode', () => {
  let src = {};
  let send;
  const feed = createFeed({ listen: (f) => { send = f; }, sourceOf: () => src, stop() {} });
  const video = {};
  assert.equal(feed.has(video), false, 'nothing opened');
  const rec = { source: src };
  send(rec, { kind: 'open', type: 'video/webm; codecs="vp9"' });
  assert.equal(feed.has(video), false, 'opened, no bytes: a quality change in progress');
  send(rec, { kind: 'append', data: WEBM, offset: 0 });
  assert.equal(feed.has(video), true);
  src = {};
  assert.equal(feed.has(video), false, 'the element moved to a stream we have not seen');
});

test('the scan leads by more than the delay line does unless told otherwise', () => {
  assert.ok(LEAD_MS >= 2000);
});

test('a pass goes to the CPU only once the lead can absorb it', async () => {
  const la = await import('../src/lookahead.mjs');
  assert.equal(la.passThreads(0), 0);
  assert.equal(la.passThreads(la.CPU_MIN_LEAD_MS - 1), 0);
  assert.equal(la.passThreads(la.CPU_MIN_LEAD_MS), la.LOOKAHEAD_CPU);
  assert.ok(la.LEAD_MS > la.CPU_MIN_LEAD_MS, 'or no pass would ever qualify');
});

test('gate: one readback serves every frame since the last, sampled at the calibrated spacing', async () => {
  // A canvas that remembers which frame was drawn in which cell.
  const cells = new Map();
  let reads = 0;
  const side = 256;
  const ctx = {
    drawImage: (f, x, y) => cells.set(x + ',' + y, f.timestamp / 1e6),
    getImageData: () => {
      reads++;
      const data = new Uint8ClampedArray(side * side * 4);
      for (const [k, t] of cells) {
        const [x, y] = k.split(',').map(Number);
        for (let r = 0; r < 16; r++) data.fill(t < 0.55 ? 20 : 220, ((y + r) * side + x) * 4, ((y + r) * side + x + 16) * 4);
      }
      return { data };
    },
  };
  globalThis.document = { createElement: () => ({ getContext: () => ctx }) };
  try {
    const g = rig();
    await settle();
    for (let i = 0; i < 12; i++) { g.step(200); await settle(); }
    const got = g.la.gateSamples(true);
    assert.equal(reads, 1);
    assert.ok(got.length > 4, 'frames: ' + got.length);
    for (let i = 1; i < got.length; i++) assert.ok(got[i].cut || got[i].t - got[i - 1].t >= 0.09);
    const cuts = got.filter((s) => s.cut);
    assert.equal(cuts.length, 1, 'one frame stands out, and it is the first of the new shot');
    assert.ok(cuts[0].t >= 0.55 && cuts[0].t < 0.7);
    for (const s of got) assert.equal(s.luma[0], s.t < 0.55 ? 20 : 220, 'cell of ' + s.t);
    assert.deepEqual(g.la.gateSamples(), [], 'too soon for another readback');
    const cut = g.la.locateCut(got[0].t, got[got.length - 1].t);
    assert.ok(cut >= 0.55 && cut < 0.7, 'cut at ' + cut);
    assert.equal(reads, 1, 'locating the cut reads nothing again');
    g.la.detach();
  } finally {
    delete globalThis.document;
  }
});

test('init-entry: with the look-ahead on, a frame no verdict has reached is covered whole, and so is a seek', () => {
  const src = readFileSync(new URL('../src/init-entry.js', import.meta.url), 'utf8');
  assert.match(src, /bumpLife\('delayVerdictLate'\);[\s\S]{0,500}if \(presenter\.ahead\) \{\s*lateCover = true;\s*if \(!video\.classList\.contains\(dom\.FLAGGED_CLASS\)\) coverVideo\(\);\s*\}\s*return null;/);
  assert.match(src, /if \(lateCover && !lateCoverHolds\(\)\) uncoverVideo\(\);/);
  // A finished pass must not lift it early either, with or without patches.
  assert.match(src, /setTracks\(video, render\)\) \{\s*if \(passMayLift\(\)\) \{\s*video\.classList\.remove\(dom\.PENDING_CLASS, dom\.FLAGGED_CLASS\);/);
  assert.match(src, /lateCover && presenter && presenter\.ahead && videoRegion\.rendering\(video\)\) return false;\s*return !lateCoverHolds\(\);/);
  assert.match(src, /if \(passMayLift\(\)\) uncoverVideo\(\);\s*videoRegion\.clear\(video\);/);
  assert.match(src, /addEventListener\('seeked'[\s\S]{0,1800}if \(presenter && presenter\.ahead\) lateCover = true;/);
  assert.match(src, /!shotSeen\(timeline, video\.currentTime\)\)\s*\) return true;/);
  // No pass before the scan is where a start wants it.
  assert.match(src, /gateTick\(now\);[\s\S]{0,900}?if \(presenter && presenter\.ahead\) \{\s*if \(video\.seeking \|\| presenter\.starting\(\)\) return;/);
  // A cut past the frame being judged must not throw that pass away.
  assert.match(src, /if \(sampling && \(lateCover \|\| presenter\.leadMs\(\) >= CPU_MIN_LEAD_MS\)\) return;\s*gateAhead\(now, false\);/);
  assert.match(src, /addEventListener\('seeked'[\s\S]{0,1800}if \(presenter && presenter\.ahead\) coverVideo\(\);\s*sampleOnce\(\);/);
});

test('the cover after a skip waits for a verdict ahead of the playhead', () => {
  assert.equal(coverHolds(null, 10, 100), true, 'nothing judged');
  assert.equal(coverHolds(9.5, 10, 100), true, 'judged only what has already been shown');
  assert.equal(coverHolds(10 + COVER_LIFT_S / 2, 10, 100), true, 'it would be back at once');
  assert.equal(coverHolds(10.1 + COVER_LIFT_S, 10, 100), false);
  assert.equal(coverHolds(99.9, 99.95, 100), false, 'at the end there is nothing further to judge');
  assert.equal(coverHolds(10.1 + COVER_LIFT_S, 10, NaN), false, 'length unknown');
});

test('a start waits for the scan to be ahead, but not for ever', async () => {
  const g = rig({ leadMs: 4500 });
  await settle();
  // The clip is 3s long: 1 plus START_LEAD_S is past its end.
  g.video.currentTime = 1;
  g.heard.seeking();
  await settle();
  assert.equal(g.la.starting(), true);
  g.step(START_WAIT_MS);
  assert.equal(g.la.starting(), false);
  // The same place near the end of the video has nothing more to wait for.
  g.video.duration = 3;
  g.heard.seeking();
  await settle();
  assert.equal(g.la.starting(), false);
  g.la.detach();
});

test('slowing down from 2x is not a jump, and a real unannounced jump says so', async () => {
  let jumps = 0;
  const g = rig({ onJump: () => { jumps++; } });
  g.video.playbackRate = 2;
  await settle();
  for (let i = 0; i < 6; i++) { g.step(200); await settle(); }
  const at = g.la.newestMediaTime();
  g.video.playbackRate = 1;
  await settle();
  assert.equal(g.la.newestMediaTime(), at, 'the scan stands and waits');
  assert.equal(jumps, 0);
  g.video.currentTime = 2.5;
  g.heard.seeking();
  await settle();
  g.video.currentTime = 0.5;
  await settle();
  assert.equal(jumps, 1);
  g.la.detach();
});

test('paused, the frame on screen is judged at once, and no crop outlives a seek', async () => {
  let made = 0;
  globalThis.createImageBitmap = (src) => Promise.resolve({ src, n: ++made, close() {} });
  try {
    let g = rig({ leadMs: 4500 });
    g.video.readyState = 4;
    g.video.currentTime = 1;
    g.heard.seeking();
    await settle();
    assert.equal(g.la.starting(), true, 'playing, no pass is spent on a frame that is about to be gone');
    let unseen = false;
    g.la.detach();
    g = rig({ leadMs: 4500, unseen: () => unseen });
    g.video.readyState = 4;
    g.video.currentTime = 1;
    g.heard.seeking();
    await settle();
    g.video.paused = true;
    g.heard.pause();
    assert.notEqual(g.la.newestMediaTime(), null, 'judged already: nothing to do');
    unseen = true;
    g.heard.pause();
    assert.equal(g.la.starting(), false, 'one pass may run before the scan is ahead');
    const first = await g.la.requestVerdictFrame();
    assert.equal(first.mediaTime, 1);
    assert.equal(first.bitmap.src, g.video);
    assert.equal(g.la.regionSource().src, g.video, 'and its crops are its own');
    assert.equal(g.la.starting(), true, 'the next one waits');
    g.heard.seeking();
    assert.equal(g.la.regionSource(), null);
    g.la.detach();
  } finally { delete globalThis.createImageBitmap; }
});

test('init-entry: nothing unjudged is shown at an attach, in a seek, at 2x or after a loss', () => {
  const src = readFileSync(new URL('../src/init-entry.js', import.meta.url), 'utf8').replace(/\r/g, '');
  const fn = (name) => { const i = src.indexOf('function ' + name + '('); return src.slice(i, src.indexOf('\n    }\n', i)); };
  assert.ok(MAX_RATE >= 2);
  // After a fallback the delay line shows nothing older than its first verdict.
  assert.match(fn('lateCoverHolds'), /!presenter\.ahead[\s\S]*?shown < first\.mediaTime\) return true;/);
  assert.match(fn('keepMs'), /LEAD_MS \* MAX_RATE/);
  // The attach covers and starts the loop that keeps asking.
  assert.match(fn('delayAttach'), /lateCover = !!p\.ahead \|\| aheadRefused;[\s\S]*?if \(lateCover\) \{[\s\S]*?coverVideo\(\);\s*videoRegion\.setTracks\(video, \[\]\);\s*\}/);
  assert.match(fn('delayAttach'), /delayDetach\(\);\s*\/\/[^\n]*\n\s*passEpoch\+\+;/);
  assert.match(fn('delayAttach'), /> AHEAD_HOLD_MS \|\| !shotSeen\(timeline, m\)/);
  for (const s of ['videoTracks = \\[\\]', 'resetTimeline\\(timeline\\)', 'passEpoch\\+\\+', 'lateCover = true', 'coverVideo\\(\\)'])
    assert.match(fn('aheadJump'), new RegExp(s));
  assert.match(src, /addEventListener\('seeking', function \(\) \{\s*if \(!failed && !dead\) aheadJump\(\);/);
  // The gap between cuts is kept in media time, the same frame is not read twice.
  assert.match(fn('gateAhead'), /\(got\[gi\]\.t - lastCutMedia\) \* 1000 < sceneGate\.CUT_MIN_GAP_MS/);
  assert.match(src, /judgedAt !== null && presenter\.newestMediaTime\(\) === judgedAt\) return;/);
  // Paused under the cover, passes go on until it lifts; paused otherwise, none.
  assert.match(fn('sampleOnce'), /video\.paused && !pausedCovered\(\)/);
  assert.match(fn('pausedCovered'), /presenter\.ahead && lateCoverHolds\(\)/);
  assert.equal(src.match(/watchPaused\(\);/g).length, 2, 'on a pause and on a skip while paused');
  // Never covered for good: no worker or no verdicts, and the delay line has it.
  assert.match(src, /if \(!workerVideo\(\)\) presenter\.giveUp\('no worker'\);\s*else if \(coveredSince !== null && now - coveredSince > AHEAD_COVER_MAX_MS\) presenter\.giveUp/);
  // A second cut inside the gap is still told to the timeline.
  assert.match(fn('gateAhead'), /CUT_MIN_GAP_MS\) \{[\s\S]*?if \(got\[gi\]\.cut\) \{\s*pushCut\(timeline, got\[gi\]\.t\);\s*videoTracks = demoteTracks/);
  assert.match(fn('cropPersonPixels'), /passScanned && presenter && presenter\.ahead/);
});
