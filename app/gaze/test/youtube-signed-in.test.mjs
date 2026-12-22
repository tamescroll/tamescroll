// The Home feed comes back only for a signed-in visitor (ZV 2026-12-14).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { youtubeSignedIn } from '../src/diag-report.mjs';

test('signed in only when a SAPISID cookie is present', () => {
  assert.equal(youtubeSignedIn('PREF=tz=x; SAPISID=abc/def; YSC=1'), true);
  assert.equal(youtubeSignedIn('__Secure-3PAPISID=abc'), true);
  assert.equal(youtubeSignedIn('VISITOR_INFO1_LIVE=x; YSC=y; PREF=f7=100'), false);
  assert.equal(youtubeSignedIn('NOTSAPISID=abc'), false);
  assert.equal(youtubeSignedIn('SAPISID='), false);
  assert.equal(youtubeSignedIn(''), false);
  assert.equal(youtubeSignedIn(undefined), false);
});
