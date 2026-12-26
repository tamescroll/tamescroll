// The closer look at small faces (face-tiles.mjs): where the cuts go and
// how the answers join. A tile may only ever ADD a face.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tilesFor, mergeTileFaces, IMG_FACE_TILES } from '../src/face-tiles.mjs';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' != ' + b);

test('two square halves on a wide or tall picture, none on a square one', () => {
  const t = tilesFor(720, 404);
  assert.equal(t.length, 2);
  for (const p of t) near((p.x2 - p.x1) * 720, (p.y2 - p.y1) * 404);
  assert.equal(t[0].x1, 0);
  assert.equal(t[1].x2, 1);
  assert.ok(t[0].x2 > t[1].x1, 'they overlap, so nobody falls between them');
  assert.equal(tilesFor(404, 720)[1].y2, 1);
  assert.deepEqual(tilesFor(68, 68), []);
  assert.deepEqual(tilesFor(0, 10), []);
});

test('boxes and marks land where the face is in the whole picture', () => {
  const t = tilesFor(200, 100);
  const f = { x1: 0.2, y1: 0.4, x2: 0.4, y2: 0.6, confidence: 0.7, marks: [0.3, 0.5] };
  const [m] = mergeTileFaces([], t, [[], [f]], 10);
  near(m.x1, 0.6); near(m.x2, 0.7); near(m.y1, 0.4);
  near(m.marks[0], 0.65); near(m.marks[1], 0.5);
});

test('the whole picture stands: a repeat is dropped, a cut face is dropped, the cap holds', () => {
  const t = tilesFor(200, 100);
  const full = [{ x1: 0.1, y1: 0.2, x2: 0.2, y2: 0.4, confidence: 0.5 }];
  const again = { x1: 0.2, y1: 0.2, x2: 0.4, y2: 0.4, confidence: 0.99 };
  const cut = { x1: 0.85, y1: 0.5, x2: 1, y2: 0.8, confidence: 0.99 };
  const fresh = { x1: 0.6, y1: 0.6, x2: 0.7, y2: 0.7, confidence: 0.6 };
  const out = mergeTileFaces(full, t, [[again, cut, fresh], []], 10);
  assert.equal(out[0], full[0]);
  assert.equal(out.length, 2);
  near(out[1].x1, 0.3);
  assert.equal(mergeTileFaces(full, t, [[fresh], []], 1).length, 1);
});

test('ships off until it is measured', () => assert.equal(IMG_FACE_TILES, 0));
