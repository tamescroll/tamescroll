import test from 'node:test';
import assert from 'node:assert/strict';
import { createSrcRewrite } from '../src/src-rewrite.mjs';

test('a url that failed the preflight is not preflighted again on that image', () => {
  const r = createSrcRewrite();
  const img = {};
  assert.equal(r.mayPreflight(img, 'a'), true);
  r.noteRefused(img, 'a');
  assert.equal(r.mayPreflight(img, 'a'), false);
  assert.equal(r.mayPreflight(img, 'b'), true);
  assert.equal(r.mayPreflight({}, 'a'), true);
});

test('writing the same url back keeps a settled verdict', () => {
  const r = createSrcRewrite();
  const img = { src: 'a' };
  r.noteQueued(img);
  assert.equal(r.isNoop(img, true, false), true);
});

test('a covered, unseen, never queued or changed image is always re-checked', () => {
  const r = createSrcRewrite();
  const img = { src: 'a' };
  assert.equal(r.isNoop(img, true, false), false, 'never queued');
  r.noteQueued(img);
  assert.equal(r.isNoop(img, true, true), false, 'still covered');
  assert.equal(r.isNoop(img, false, false), false, 'not seen');
  img.src = 'b';
  assert.equal(r.isNoop(img, true, false), false, 'different picture');
});
