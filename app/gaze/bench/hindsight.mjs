// WHAT THE LOOK-AHEAD COULD DECIDE WITH THE NEXT SECONDS ALREADY JUDGED.
//
// In-video blur judges about 4.5s ahead of the playhead, so a presented
// frame has later verdicts behind it. This prices the two hindsight rules
// (track-timeline.mjs, HINDSIGHT_*) on the labelled corpus, in seconds.
//
// Nothing shipped is restated here: the decision layer is arch-arms' own
// control arm at the phone's cadence, the snapshots are presentTracks, the
// answer is boxesAt + mergePresented, and score() is corpus-score's.
//
//   node bench/hindsight.mjs [horizonMs=3000] [stride=his] [toldMs=his]
//
// `horizonMs` is how far past the presented frame verdicts are known: the
// lead less one pass. A snapshot later than that is not in the timeline yet
// when the frame is presented, so a rule cannot see it.
import fs from 'fs';
import { loadWin, makeArms, thinFrames, hisRegimeOpts, K_HIS } from './arch-arms.mjs';
import { ROOT, winFiles } from './corpus-lib.mjs';
import { score } from './corpus-score.mjs';
import * as SHIPPED from './.cache/shipped.mjs';
import { makeTimeline, pushSnapshot, pushCut, boxesAt, setHindsight } from '../src/track-timeline.mjs';

const HORIZON_S = Number(process.argv[2] || 3000) / 1000;
const STRIDE = Number(process.argv[3] || K_HIS);
const TOLD = process.argv[4] ? Number(process.argv[4]) : undefined;
const KEYS = ['exposureS', 'falseCoverS', 'phantomS', 'coveredS', 'sharpOkS'];

const labels = JSON.parse(fs.readFileSync(`${ROOT}/bank/label/labels.json`, 'utf8'));
const cropLabel = new Map(), cropCluster = new Map();
for (const c of JSON.parse(fs.readFileSync(`${ROOT}/bank/label/clusters.json`, 'utf8')))
  for (const m of c.members) { cropCluster.set(m.crop, c.id); if (labels[c.id]) cropLabel.set(m.crop, labels[c.id]); }
const labelOf = (c) => cropLabel.get(c);

/** The control arm's snapshots for one window, taken once per user gender. */
function snapshots(win, g) {
  const snaps = [], cuts = [];
  const onTracks = (e) => {
    if (e.cut) cuts.push(e.t);
    if (e.verdict) snaps.push({ t: e.t, tracks: SHIPPED.presentTracks(e.tracks) });
  };
  const live = makeArms(SHIPPED)({ ...hisRegimeOpts(g, TOLD), onTracks })(thinFrames(win, STRIDE), g);
  return { snaps, cuts, live };
}

/** Present every labelled frame through the timeline as it stood then. */
function present(win, { snaps, cuts }) {
  const tl = makeTimeline(6500);
  let s = 0, c = 0;
  return win.frames.map((fr) => {
    while (c < cuts.length && cuts[c] <= fr.t + HORIZON_S) pushCut(tl, cuts[c++]);
    while (s < snaps.length && snaps[s].t <= fr.t + HORIZON_S) pushSnapshot(tl, snaps[s].t, snaps[s++].tracks);
    const b = boxesAt(tl, fr.t);
    return { t: fr.t, patches: b ? SHIPPED.mergePresented(b).map((x) => x.box) : [], faces: fr.faces, late: !b };
  });
}

const wins = winFiles().map((f) => [f.replace(/\.json$/, ''), loadWin(f)]);
const f1 = (n) => n.toFixed(1).padStart(7);
const CLEAR = [0, 1500, 3000, 4500], COVER = [0, 1500, 3000, 4500];
console.log(`${wins.length} windows, a verdict every ${STRIDE} frames, verdicts known ${HORIZON_S}s ahead`);
for (const g of ['man', 'woman']) {
  const banked = wins.map(([, w]) => snapshots(w, g));
  const sum = (frames) => {
    const t = Object.fromEntries(KEYS.map((k) => [k, 0]));
    for (const fr of frames) { const s = score(fr, g, labelOf); for (const k of KEYS) t[k] += s[k]; }
    return t;
  };
  console.log(`\n== user ${g} ==\nclear cover  exposure falseCov phantom covered sharpOk | frames newly exposed / newly sharp ok / newly covered right / newly covered wrong`);
  console.log('live tracks ', KEYS.map((k) => f1(sum(banked.map((b) => b.live))[k])).join(' '));
  setHindsight(0, 0);
  const base = wins.map(([, w], i) => present(w, banked[i]));
  // One face alone, asked of score(): which column its half second went to.
  const outcome = (fr, F) => {
    const s = score([{ ...fr, faces: [F] }, { t: fr.t + 0.5, patches: [], faces: [] }], g, labelOf);
    return KEYS.find((k) => k !== 'phantomS' && s[k] > 0) || null;
  };
  for (const cover of COVER) for (const clear of CLEAR) {
    if (cover && clear && cover !== clear) continue;
    setHindsight(clear, cover);
    const got = wins.map(([, w], i) => present(w, banked[i]));
    const moved = {}, who = {};
    got.forEach((frames, i) => frames.forEach((fr, j) => {
      for (const F of fr.faces) {
        const a = outcome(base[i][j], F), b = outcome(fr, F);
        if (a === b) continue;
        moved[b] = (moved[b] || 0) + 1;
        // NAME THE ROWS BEHIND A BOUND: who, where, and for how long.
        if (b === 'exposureS') { const id = `${wins[i][0]} ${labelOf(F.crop)} #${cropCluster.get(F.crop)}`; (who[id] = who[id] || []).push(fr.t); }
      }
    }));
    const t = sum(got);
    console.log(String(clear).padStart(5), String(cover).padStart(5), '', KEYS.map((k) => f1(t[k])).join(' '), '|',
      ['exposureS', 'sharpOkS', 'coveredS', 'falseCoverS'].map((k) => moved[k] || 0).join(' / '),
      got.flat().filter((f) => f.late).length ? `LATE ${got.flat().filter((f) => f.late).length}` : '');
    if (process.env.WHO) for (const [id, ts] of Object.entries(who).sort((x, y) => y[1].length - x[1].length)) console.log(`        ${id}: ${ts.join(' ')}`);
  }
}
