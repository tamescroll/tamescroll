// WHAT THE LOOK-AHEAD COULD DECIDE WITH THE NEXT SECONDS ALREADY JUDGED.
//
// In-video blur judges about 4.5s ahead of the playhead, so a presented
// frame has later verdicts behind it. This prices the hindsight cover rule
// (track-timeline.mjs, HINDSIGHT_COVER_MS) on the labelled corpus, in seconds.
//
// Nothing shipped is restated here: the decision layer is arch-arms' own
// control arm at the phone's cadence, the snapshots are presentTracks, the
// answer is boxesAt + mergePresented, and score() is corpus-score's.
//
//   node bench/hindsight.mjs [horizonMs=3000] [stride=his] [toldMs=his]
//
// `horizonMs` is how far past the presented frame verdicts are known: the
// lead less one pass. A snapshot later than that is not in the timeline yet
// when the frame is presented, so the rule cannot see it.
import fs from 'fs';
import { loadWin, makeArms, thinFrames, hisRegimeOpts, K_HIS, setCutBank } from './arch-arms.mjs';
import { ROOT, winFiles } from './corpus-lib.mjs';
import { score } from './corpus-score.mjs';
import * as SHIPPED from './.cache/shipped.mjs';
import { makeTimeline, pushSnapshot, pushCut, boxesAt, setHindsightCoverMs } from '../src/track-timeline.mjs';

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
  const live = makeArms(SHIPPED)({ ...hisRegimeOpts(g, TOLD), cutWipe: process.env.WIPE === 'cleared' ? 'cleared' : process.env.WIPE === '1', onTracks })(thinFrames(win, STRIDE), g);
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

// WIPE=1 forgets the old shot's tracks at a cut instead of demoting them,
// WIPE=cleared forgets only the people it had cleared.
// DEDUPE=<0-4> sets person-track's DEDUPE_COVER.
// REVOKE=<score> sets person-track's REVOKE_SCORE.
// CUTS=<bank> scores another cut detector's bank (cut-spike.mjs).
if (process.env.DEDUPE) SHIPPED.setDedupeCover(Number(process.env.DEDUPE));
if (process.env.REVOKE) SHIPPED.setRevokeScore(Number(process.env.REVOKE));
if (process.env.CUTS) setCutBank(process.env.CUTS);
const wins = winFiles().map((f) => [f.replace(/\.json$/, ''), loadWin(f)]);
const f1 = (n) => n.toFixed(1).padStart(7);
const COVER = (process.env.COVER || '0,1500,3000,4500').split(',').map(Number);
console.log(`${wins.length} windows, a verdict every ${STRIDE} frames, verdicts known ${HORIZON_S}s ahead`);
for (const g of ['man', 'woman']) {
  const banked = wins.map(([, w]) => snapshots(w, g));
  const sum = (frames) => {
    const t = Object.fromEntries(KEYS.map((k) => [k, 0]));
    for (const fr of frames) { const s = score(fr, g, labelOf); for (const k of KEYS) t[k] += s[k]; }
    return t;
  };
  console.log(`\n== user ${g} ==\ncover exposure falseCov phantom covered sharpOk | frames newly exposed / newly sharp ok / newly covered right / newly covered wrong`);
  console.log('live ', KEYS.map((k) => f1(sum(banked.map((b) => b.live))[k])).join(' '));
  setHindsightCoverMs(0);
  const base = wins.map(([, w], i) => present(w, banked[i]));
  // WHO WAS LEFT SHARP, by label: missed women weigh most (owner,
  // 2026-12-26), and one total hides them behind the children.
  const missed = (frames) => ['woman', 'man', 'child'].map((lab) => {
    const only = frames.map((fr) => fr.map((f) => ({ ...f, faces: f.faces.filter((F) => labelOf(F.crop) === lab) })));
    const t = sum(only); return t.exposureS + t.coveredS ? `${lab} ${t.exposureS.toFixed(1)} of ${(t.exposureS + t.coveredS).toFixed(1)}s` : null;
  }).filter(Boolean).join(', ');
  console.log('live missed: ' + missed(banked.map((b) => b.live)));
  // One face alone, asked of score(): which column its half second went to.
  const outcome = (fr, F) => {
    const s = score([{ ...fr, faces: [F] }, { t: fr.t + 0.5, patches: [], faces: [] }], g, labelOf);
    return KEYS.find((k) => k !== 'phantomS' && s[k] > 0) || null;
  };
  for (const cover of COVER) {
    setHindsightCoverMs(cover);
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
    console.log(String(cover).padStart(5), KEYS.map((k) => f1(t[k])).join(' '), '|',
      ['exposureS', 'sharpOkS', 'coveredS', 'falseCoverS'].map((k) => moved[k] || 0).join(' / '),
      '| missed ' + missed(got),
      got.flat().filter((f) => f.late).length ? `LATE ${got.flat().filter((f) => f.late).length}` : '');
    if (process.env.WHO) for (const [id, ts] of Object.entries(who).sort((x, y) => y[1].length - x[1].length)) console.log(`        ${id}: ${ts.join(' ')}`);
  }
}
