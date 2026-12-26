// DOES A CUT DETECTOR THAT LOOKS AT EVERY FRAME, BOTH WAYS, MISS FEWER WOMEN?
//
// scene-gate's CUT_DELTA sees about half of the real cuts (cut-truth.mjs).
// The look-ahead has every frame and what follows it, so isSpike can ask
// whether a frame step stands out from its neighbours instead. This banks
// the cuts either finds, OR both, per setting, says how each does against
// ffmpeg's scdet, and leaves the outcome to the labelled corpus:
//
//   node bench/cut-spike.mjs                       (writes bank/cuts-spike-*.json)
//   CUTS=<bank> COVER=0 node bench/hindsight.mjs 3000 3 2000
//
// isSpike, meanAbsDelta, lumaGrid and CUT_DELTA are the shipped ones.
import fs from 'fs';
import { spawnSync } from 'child_process';
import './_build.mjs';
import { ROOT, winFiles } from './corpus-lib.mjs';
import { lumaGrid, meanAbsDelta, isSpike, CUT_DELTA, GATE_SIZE as N } from './.cache/shipped.mjs';

const FPS = 30, CELL = N * N * 3, STEP = 3; // STEP: 100ms, the level gate's spacing
const FLOORS = [8, 12, 20], RATIOS = [2, 3, 4];
const TRUTH = Number(process.env.SCDET || 10), NEAR_S = 0.07;

const wins = winFiles().map((f) => {
  const win = JSON.parse(fs.readFileSync(`${ROOT}/bank/reads/${f}`, 'utf8'));
  const t0 = win.frames[0].t, secs = win.frames.length / win.fps, file = `file:${ROOT}/video/${win.vid}.mp4`;
  const cut = ['-v', 'info', '-ss', String(t0), '-i', file, '-t', String(secs)];
  const r = spawnSync('ffmpeg', [...cut, '-vf', `fps=${FPS},scale=${N}:${N}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error('ffmpeg: ' + r.stderr);
  const grids = [];
  for (let i = 0; i + CELL <= r.stdout.length; i += CELL) {
    const rgba = new Uint8ClampedArray(N * N * 4);
    for (let q = 0, j = 0; q < CELL; q += 3, j += 4) { rgba[j] = r.stdout[i + q]; rgba[j + 1] = r.stdout[i + q + 1]; rgba[j + 2] = r.stdout[i + q + 2]; rgba[j + 3] = 255; }
    grids.push(lumaGrid(rgba, N * N));
  }
  const step = grids.map((g, i) => (i ? meanAbsDelta(grids[i - 1], g) : 0));
  const level = grids.map((g, i) => i >= STEP && i % STEP === 0 && meanAbsDelta(grids[i - STEP], g) >= CUT_DELTA);
  const s = spawnSync('ffmpeg', [...cut, '-vf', `scdet=threshold=${TRUTH}`, '-an', '-f', 'null', '-'], { maxBuffer: 1 << 26 });
  const truth = [...(s.stderr || '').toString().matchAll(/lavfi\.scd\.time:\s*([0-9.]+)/g)].map((m) => Number(m[1]));
  return { tag: f.replace(/\.json$/, ''), n: win.frames.length, fps: win.fps, step, level, truth };
});
if (!wins.some((w) => w.truth.length)) throw new Error('scdet reported no cut at all: the truth is broken, not the detector');

function report(name, cutsOf) {
  let hit = 0, real = 0, extra = 0, total = 0, secs = 0;
  const bank = {};
  for (const w of wins) {
    const at = cutsOf(w).map((i) => i / FPS), marks = new Array(w.n).fill(0);
    // As corpus-cuts: a banked frame is marked when a cut fell in the
    // 1/fps window ending at it.
    for (const t of at) marks[Math.min(w.n - 1, Math.ceil(t * w.fps - 1e-6))] = 1;
    bank[w.tag] = marks;
    // The level gate samples ten times a second, so it reads up to 100ms late.
    const near = (a, b) => a - b > -NEAR_S && a - b < NEAR_S + STEP / FPS;
    real += w.truth.length; total += at.length; secs += w.n / w.fps;
    hit += w.truth.filter((t) => at.some((a) => near(a, t))).length;
    extra += at.filter((a) => !w.truth.some((t) => near(a, t))).length;
  }
  bank.__meta = { CUT_DELTA, GATE_SIZE: N, rate: FPS, detector: name };
  const out = `${ROOT}/bank/cuts-${name}.json`;
  fs.writeFileSync(out, JSON.stringify(bank));
  console.log(`${name.padEnd(16)} real cuts seen ${hit}/${real} (${(100 * hit / real).toFixed(0)}%)  others ${extra} (${(extra / (secs / 60)).toFixed(1)}/min)  ${out}`);
}
const idx = (a, f) => a.map((x, i) => (f(x, i) ? i : -1)).filter((i) => i >= 0);
report('spike-level', (w) => idx(w.level, Boolean));
for (const fl of FLOORS) for (const ra of RATIOS)
  report(`spike-${fl}-${ra}`, (w) => idx(w.level, (l, i) => l || isSpike(w.step, i, fl, ra)));
report('spike-truth', (w) => w.truth.map((t) => Math.round(t * FPS)));
