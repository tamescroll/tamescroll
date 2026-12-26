import test from 'node:test';
import assert from 'node:assert/strict';
import { facelessPersons, looksFor, LOOKS_MAX } from '../src/person-look.mjs';
import { mergeTileFaces } from '../src/face-tiles.mjs';

const person = (x1, x2, confidence, head) => ({
  x1, y1: 0.1, x2, y2: 1, confidence, raw: [x1, 0.1, x2, 1],
  ...(head ? { headX: (x1 + x2) / 2, headY: 0.2, headW: 0.05, headH: 0.09 } : {}),
});
const face = (x, y, s = 0.05) => ({ x1: x - s, y1: y - s, x2: x + s, y2: y + s, confidence: 0.9 });

test('only people without a face are looked at again, surest first', () => {
  const ps = [person(0, 0.3, 0.4), person(0.35, 0.6, 0.9), person(0.7, 1, 0.6)];
  assert.deepEqual(facelessPersons(ps, [face(0.45, 0.2)]), [2, 0]);
  assert.deepEqual(facelessPersons(ps, []), [1, 2, 0]);
  assert.deepEqual(looksFor(ps.slice(1, 2), [face(0.45, 0.2)]), [], 'a page of found faces costs nothing');
});

test('the look goes to the head where there is one, and never past the cap', () => {
  const [r] = looksFor([person(0.2, 0.8, 0.9, true)], []);
  assert.ok(r.x2 - r.x1 < 0.6 && r.x1 < 0.5 && r.x2 > 0.5, JSON.stringify(r));
  const many = Array.from({ length: 6 }, (_, i) => person(i / 6, (i + 1) / 6, 0.5));
  assert.equal(looksFor(many, []).length, LOOKS_MAX);
});

test('a face found by the look lands in the picture where it belongs', () => {
  const look = { x1: 0.5, y1: 0, x2: 0.75, y2: 0.5 };
  const out = mergeTileFaces([face(0.1, 0.5)], [look], [[{ x1: 0.4, y1: 0.4, x2: 0.6, y2: 0.6, confidence: 0.8 }]], 20);
  assert.equal(out.length, 2);
  assert.ok(Math.abs(out[1].x1 - 0.6) < 1e-9 && Math.abs(out[1].y2 - 0.3) < 1e-9);
});
