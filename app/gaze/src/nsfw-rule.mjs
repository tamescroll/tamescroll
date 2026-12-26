// The one rule that turns the NSFW classifier's five scores into a
// verdict. Called by detector.js (WebGL, in the worker and in the page)
// and native-client.mjs (TFLite), so the two engines cannot drift.
//
// nsfwjs class order: Drawing, Hentai, Neutral, Porn, Sexy -- softmax
// probabilities. Explicit (Porn+Hentai) > 0.5, or Sexy > 0.8.

export function nsfwFromScores(s) {
  if (!s || s.length < 5) throw new Error('nsfw: expected 5 scores, got ' + (s && s.length));
  for (var i = 0; i < 5; i++) {
    if (!(s[i] >= 0)) throw new Error('nsfw: bad score at ' + i);
  }
  return s[3] + s[1] > 0.5 || s[4] > 0.8;
}
