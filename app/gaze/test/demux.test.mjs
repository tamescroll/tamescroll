// The look-ahead reads the page's own appended bytes (demux.mjs). The
// fixtures are 96x54 test patterns from ffmpeg; `tiny-packets.json` is
// ffprobe's packet table for them ([pts, size, key] in decode order), so
// every number asserted here was measured by something else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDemuxer, codecFromMime } from '../src/demux.mjs';

const file = (n) => new Uint8Array(readFileSync(new URL('./fixtures/' + n, import.meta.url)));
const WANT = JSON.parse(readFileSync(new URL('./fixtures/tiny-packets.json', import.meta.url), 'utf8'));
const CASES = [
  ['vp9', 'tiny-vp9.webm', 'video/webm; codecs="vp9"', 'vp09.00.41.08'],
  ['h264', 'tiny-h264.mp4', 'video/mp4; codecs="avc1.4d400c"', /^avc1\.[0-9a-f]{6}$/],
  ['av1', 'tiny-av1.mp4', 'video/mp4; codecs="av01.0.00M.08"', 'av01.0.00M.08'],
];

function run(d, bytes, step) {
  const got = [];
  for (let i = 0; i < bytes.length; ) {
    const n = step(i);
    got.push(...d.push(bytes.subarray(i, i + n)));
    i += n;
  }
  return got;
}

for (const [name, f, mime, codec] of CASES) {
  test(`${name}: every packet ffprobe sees, however the page splits the bytes`, () => {
    const bytes = file(f);
    let seed = 7;
    const rnd = () => 1 + ((seed = (seed * 48271) % 2147483647) % 700);
    for (const [how, step] of [['whole', () => bytes.length], ['1 byte', () => 1], ['random', rnd]]) {
      const d = createDemuxer(mime);
      const got = run(d, bytes, step);
      assert.equal(d.bad, null, how);
      assert.equal(got.length, WANT[name].length, how);
      got.forEach((s, i) => {
        const [pts, size, key] = WANT[name][i];
        assert.ok(Math.abs(s.pts - pts) < 0.002, `${how} packet ${i}: ${s.pts} != ${pts}`);
        assert.equal(s.data.length, size, `${how} packet ${i} size`);
        assert.equal(s.key ? 1 : 0, key, `${how} packet ${i} key`);
      });
      const c = got[0].config;
      assert.equal(c.width, 96);
      assert.equal(c.height, 54);
      if (codec instanceof RegExp) assert.match(c.codec, codec);
      else assert.equal(c.codec, codec);
      assert.equal(!!c.description, name === 'h264');
    }
  });
}

test('abort() drops a half-read segment and the next one still parses', () => {
  for (const [name, f, mime] of CASES) {
    const bytes = file(f);
    const d = createDemuxer(mime);
    d.push(bytes.subarray(0, Math.floor(bytes.length * 0.6)));
    d.reset();
    const got = d.push(bytes);
    assert.equal(d.bad, null, name);
    assert.equal(got.length, WANT[name].length, name);
  }
});

test('what it cannot read it refuses, and stays refused', () => {
  assert.equal(createDemuxer('audio/webm; codecs="opus"'), null);
  assert.equal(createDemuxer(''), null);
  const d = createDemuxer('video/mp4; codecs="avc1.4d400c"');
  const bytes = file('tiny-h264.mp4').slice();
  // avc1 -> encv: an encrypted track.
  for (let i = 0; i + 4 < bytes.length; i++) {
    if (String.fromCharCode(...bytes.subarray(i, i + 4)) === 'avc1') bytes.set([0x65, 0x6e, 0x63, 0x76], i);
  }
  assert.equal(d.push(bytes).length, 0);
  assert.equal(d.bad, 'encrypted');
  assert.equal(d.push(file('tiny-h264.mp4')).length, 0);
});

test('codec strings', () => {
  assert.equal(codecFromMime('video/webm; codecs="vp09.00.51.08.01.01.01.01.00"'), 'vp09.00.51.08.01.01.01.01.00');
  assert.equal(codecFromMime('video/mp4; codecs="avc1.640028"'), 'avc1.640028');
  assert.equal(codecFromMime('video/webm'), '');
});
