// Scene-change gate (blur v2 Stage 1, docs/plan-blur-v2.md): a 16x16
// luma thumbnail per gate tick classifies the player's motion so the
// sampler can spend inference where pixels actually changed — a hard
// cut forces an immediate detection pass (cuts are where new people
// appear), a static scene relaxes cadence toward 1Hz, normal motion
// leaves the adaptive cadence alone. Pure math here; the canvas draw
// and scheduling live in init-entry.
//
// Knobs registered in docs/detection-engine.md.
export var GATE_SIZE = 16;
// Mean absolute gray delta (0..255 scale) at or above this = hard cut.
// A cut between unrelated shots measures 40-100.
//
// "SLOW PANS MEASURE UNDER ~15" IS FALSE FOR HANDHELD FOOTAGE, and it
// is what put this at 28. Read live off his phone's own 600-sample
// luma ring, on the vlog he was complaining about: deltas run p50 8.7,
// p75 16.3, **p90 28.2**, p95 54.9, max 108.5. So 28 sat exactly on the
// ninetieth percentile of ORDINARY CAMERA MOTION and fired on 10.2% of
// samples -- `cutDetected` 39 in a 90-second window.
//
// EVERY FALSE CUT COSTS A CLEARED MAN HIS CLEAR. A cut wipes the
// tracks, so he is re-born blurred and has to earn the clear again, and
// a cut landing while a pass is in flight DROPS that pass
// (`passDropped` 29 against those 39 cuts). That is the owner's report
// in one line: "Linus is fully blurred ... the blur stays up longer".
//
// 50 sits in the gap the same distribution shows between motion (p90
// 28.2) and cuts (p95 54.9), so it keeps every real cut and drops
// roughly half of the false ones.
//
// THE COST OF MISSING A CUT IS BOUNDED, AND IT RUNS THE OTHER WAY.
// Raising this can only move behaviour toward the cut-never-wipes arm,
// and on the 18-window labelled corpus that arm is BETTER on both of
// the numbers that matter -- man 81.0 -> 53.5s exposure and 218.0 ->
// 154.0s false cover, woman 85.0 -> 41.5s and 223.5 -> 196.0s -- and
// worse only on phantom (144 -> 165s, 141.5 -> 181.5s). Loop 39's
// caveat still applies and is why this is a bound and not a licence to
// delete the gate: that arm wipes WITHOUT the immediate full pass the
// app does, so its absolute exposure overstates and only the
// DIFFERENCE between two cut arms is fair.
export var CUT_DELTA = 60;
// At or below this = static scene (talking-head letterboxes, paused
// motion). Video noise on a still shot measures ~1-2.
export var STATIC_DELTA = 3;
// Floor between cut-forced passes: flash-edit sequences (music videos)
// must not turn the gate into a CPU spike.
export var CUT_MIN_GAP_MS = 250;
// Cadence floor while static (and nothing is mid-verdict): the scene
// isn't changing, so ~1Hz keeps a safety net without burning the GPU.
export var STATIC_INTERVAL_MS = 1000;

/** RGBA bytes -> per-pixel gray levels (0..255). */
export function lumaGrid(rgba, count) {
  var out = new Float32Array(count);
  for (var i = 0; i < count; i++) {
    out[i] = (rgba[i * 4] + rgba[i * 4 + 1] + rgba[i * 4 + 2]) / 3;
  }
  return out;
}

/** Mean absolute difference between two equal-length luma grids. */
export function meanAbsDelta(a, b) {
  var n = Math.min(a.length, b.length);
  if (!n) return 0;
  var sum = 0;
  for (var i = 0; i < n; i++) sum += Math.abs(a[i] - b[i]);
  return sum / n;
}

// THE CUTS A LEVEL CANNOT SEE. CUT_DELTA compares pictures 100ms apart with
// one number, high enough to sit above camera motion, so a cut between two
// shots lit alike passes under it -- and whoever was cleared in the old shot
// lends that clear to whoever stands there in the new one (21 of 30 missed
// woman samples on the old Redmi). The look-ahead has every frame, before
// and after: there a cut is one frame step that stands out from its
// neighbours, at any level, while motion is many steps alike. The sliding
// window of Yeo and Liu (1995); PySceneDetect's AdaptiveDetector is the same
// idea.
//
// Priced on the 18 labelled windows at the old Redmi's pace
// (bench/cut-spike.mjs, then hindsight.mjs): 96% of scdet's cuts seen
// against 29%, 0.3 others a minute, missed women 12.0 -> 5.0 of 487.5s for
// 116 -> 150.5s of false cover (man user); missed men 4.5 -> 1.5 for
// 187.5 -> 206 (woman user). Floors 8 to 20 and ratios 2 to 4 all land
// within 4s of each other; 20 and 3 cost the least.
export var SPIKE_FLOOR = 20;
export var SPIKE_RATIO = 3;
export var SPIKE_SIDE = 5;

/** deltas[i] is the step INTO frame i, consecutive frames. Is it a cut?
 * Needs SPIKE_SIDE steps on both sides, or as many as there are. */
export function isSpike(deltas, i, floor, ratio) {
  var d = deltas[i];
  if (!(d >= (floor || SPIKE_FLOOR))) return false;
  var next = 0;
  for (var k = Math.max(0, i - SPIKE_SIDE); k <= Math.min(deltas.length - 1, i + SPIKE_SIDE); k++) {
    if (k !== i && deltas[k] > next) next = deltas[k];
  }
  return d >= (ratio || SPIKE_RATIO) * next;
}

/** Delta -> 'cut' | 'static' | 'motion'. */
export function classifyScene(delta) {
  if (delta >= CUT_DELTA) return 'cut';
  if (delta <= STATIC_DELTA) return 'static';
  return 'motion';
}

/** OTA tuning setter (src/tuning.mjs owns the range and the clamp). */
// 2026-09-02, loop 41: SWEPT for the first time, and NOT MOVED. Loop 40 recorded "CUT_DELTA cannot
// be swept on the corpus at all" because bank/cuts.json holds booleans;
// that was true of the BANK and never of the corpus, since the deltas
// come from the video. `corpus-cuts.mjs <delta> <out>` re-derives a bank
// per value and bench/cut-sweep.mjs scores them. 18 labelled windows,
// his 1.5s cadence:
//
//   man   50 -> 60: exposure 71.0 -> 67.0, false cover 167.5 -> 163.5,
//                   phantom 149.0 -> 158.5, births 310 -> 270
//   woman 50 -> 60: exposure 60.5 -> 50.0, false cover 250.0 -> 259.0,
//                   phantom 180.0 -> 196.5
//
// EXPOSURE FALLS MONOTONICALLY IN BOTH MODES all the way to 90, where
// the gate is effectively off -- which is loop 39's finding quantified.
// 60 WAS BUILT, REVERTED BY THIS REPO'S OWN TEST, AND THEN TAKEN AGAIN
// ONCE THE TEST'S PREMISE WAS MEASURED. The test asserted
// CUT_DELTA <= 54.9, "where real cuts start". 54.9 was the p95 of ALL
// deltas on one video -- 5% of ORDINARY samples are above it -- so it
// was never a measurement of cuts at all.
//
// bench/cut-truth.mjs measures it, with ffmpeg's `scdet` as an
// INDEPENDENT ground truth over all ten corpus videos, 152,376 samples
// at the app's own 10Hz:
//
//   threshold   real cuts caught   ordinary frames wiped
//   28          52.8%              4088
//   50          50.4%              1678
//   60          45.5%               739
//   75           7.9%                24
//
// The gate catches only about HALF of real cuts at ANY threshold -- a
// cut between two similarly-lit shots is invisible to a 16x16 luma grid
// and always was. So 50 -> 60 costs FIVE POINTS of a recall that was
// never good, and removes 56% of the false wipes. Two independent
// instruments, the corpus sweep and this, point the same way.
//
// THE TABLE ABOVE WAS RE-MEASURED (engine-findings 10j). The first
// version of it paired each cut with the wrong 10Hz sample and hid its
// ground-truth threshold; the corrected instrument sweeps both and
// asserts its own pairing before it will print a number.
//
// AND THE TWO INSTRUMENTS DISAGREE ABOUT 75, which is worth knowing
// before anyone acts on either. Cut recall reads like a cliff between 60
// and 75 (92.8% -> 50.0% of HARD cuts); the LABELLED CORPUS, which
// measures the outcome recall is a proxy for, reads man exposure FALLING
// 67.0 -> 57.0 across the same step. A missed cut costs exposure only
// when a stale CLEARED track absorbs a DIFFERENT person -- recall prices
// the cut, the corpus prices the conjunction, and the conjunction is
// rare. Where a proxy and a direct measurement of the thing it proxies
// disagree, the direct one decides.
//
// IT STOPS AT 60 because the cost is
// PHANTOM -- his loudest complaint, "random blur marks here and there" --
// and 75 costs +13.0s of it in man mode and +29.5s in woman mode against
// 60's +9.5s and +16.5s. 75 is where to go next if his rings say phantom
// did not move. This is an OTA dial, so that is one push, not a release.
//
// Loop 39's caveat still binds and runs the other way: the corpus wipes
// WITHOUT the immediate full pass the app runs, so it OVERSTATES what
// wiping buys, which understates this change.
//
// The floor is not up for negotiation: it may never return under the p90
// of his footage's ordinary motion (28.2), which is what made 28 fire on
// 10.2% of samples and cost a cleared man his clear 39 times in 90s.
export function setCutDelta(v) { CUT_DELTA = v; }
// STATIC_DELTA on a dial (1106). It was argued to be unreachable, from a
// median of 8.7 -- but a median bounds nothing on the LEFT tail. Read
// directly off his phone's ring, 600 samples: 10.3% of ticks sit at or
// under 2, 17.3% under 3, 32.0% under 5. It fires, and the curve is the
// reason it is worth a dial rather than a new constant.
export function setStaticDelta(v) { STATIC_DELTA = v; }
export function setStaticIntervalMs(v) { STATIC_INTERVAL_MS = v; }
