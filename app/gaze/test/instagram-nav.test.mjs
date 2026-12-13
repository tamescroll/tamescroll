import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reelsExitFor, followingExitFor, isForYouHome, FOLLOWING_HOME } from '../src/page/instagram-nav.mjs';

const BASE = 'https://www.instagram.com/';

test('the reels feed goes home, a feed opened at one reel becomes that reel alone', () => {
  assert.equal(reelsExitFor('/reels/', BASE), '/');
  assert.equal(reelsExitFor('/reels', BASE), '/');
  assert.equal(reelsExitFor('/reels/DAbc12_-x/', BASE), '/reel/DAbc12_-x/');
  assert.equal(reelsExitFor('https://www.instagram.com/reels/DAbc12_-x/?igsh=1', BASE), '/reel/DAbc12_-x/');
});

test('everything that is not the swipe feed is left alone', () => {
  for (const keep of ['/reel/DAbc12_-x/', '/nasa/reel/DAbc12_-x/', '/nasa/reels/', '/p/DAbc12_-x/', '/', '/direct/inbox/', '/explore/']) {
    assert.equal(reelsExitFor(keep, BASE), null, keep);
  }
  assert.equal(reelsExitFor('https://example.com/reels/', BASE), null);
});

test('home becomes the following feed, and the following feed is left alone', () => {
  assert.equal(followingExitFor('/', BASE), FOLLOWING_HOME);
  assert.equal(followingExitFor('https://www.instagram.com/?utm=x', BASE), FOLLOWING_HOME);
  assert.equal(followingExitFor(FOLLOWING_HOME, BASE), null);
  assert.equal(isForYouHome('/?variant=following', BASE), false);
  for (const keep of ['/nasa/', '/p/x1234/', '/direct/inbox/', '/explore/', 'https://example.com/']) {
    assert.equal(followingExitFor(keep, BASE), null, keep);
  }
});
