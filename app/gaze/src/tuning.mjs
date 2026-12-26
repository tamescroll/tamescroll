// THE NUMBERS TRAVEL OVER THE AIR; THE CODE DOES NOT.
//
// Every threshold round cost the owner a 56MB install, and four of them
// landed in one night. He said it plainly -- "I'm tired of installing
// new versions" -- and he had already asked the right question: "why
// can't you OTA certain things?"
//
// This is the answer, and it is deliberately the SMALLEST possible
// version of it. `rules/tuning.json` rides the existing rules OTA:
// hashed in rules/manifest.json, fetched from the repo, SHA-256 verified
// and sanity-gated by ota.rs exactly like every rule file, cached in
// app data, invisible on failure. Nothing new is trusted and no new
// network path exists.
//
// WHAT MAY TRAVEL: numbers, from a fixed whitelist, each CLAMPED to a
// range declared here in code. What may not: anything else. A key we do
// not know is refused; a value that is not finite is refused; a value
// outside its range is CLAMPED rather than applied, so the worst a bad
// push can do is move a dial to the edge of a range this file already
// considered safe. Executable JS is not on this channel and must never
// be -- it runs inside YouTube's page, and the same store-policy split
// that keeps scriptlets in the binary applies here.
//
// EVERY RANGE BELOW IS A PROTECTION DECISION, so each one says what
// happens at its edges rather than being a round number.
import * as sceneGate from './scene-gate.mjs';
import * as genderVerdict from './gender-verdict.mjs';
import * as identityMemory from './identity-memory.mjs';
import * as personSkip from './person-skip.mjs';
import * as cadence from './cadence.mjs';
import * as personTrack from './person-track.mjs';
import * as delayCore from './delay-core.mjs';
import * as playerSwitch from './player-switch.mjs';
import * as nativeClient from './native-client.mjs';
import * as lookahead from './lookahead.mjs';
import * as trackTimeline from './track-timeline.mjs';
import * as genderInput from './gender-input.mjs';
import * as videoRegion from './video-region.mjs';
import * as perf from './perf.mjs';
import * as glPresenter from './gl-presenter.mjs';
import * as codecProbe from './codec-probe.mjs';
import * as imageBudget from './image-budget.mjs';

export var TUNED = null;      // what actually took effect, for the report
export var TUNE_REFUSED = 0;  // keys refused outright
export var TUNE_CLAMPED = 0;  // values pulled back to a range edge

// name -> [min, max, apply]
//
// The floors are not decoration. Each one is the point past which the
// dial stops being a tuning knob and becomes an exposure.
var SPEC = {
  // The floor is the measured p90 of ordinary camera motion on his own
  // footage (28.2) -- under it the gate fires on a slow pan and every
  // false cut costs a cleared man his clear.
  //
  // The ceiling is where the gate stops being a gate: at 90 it fires on
  // TWO of 2,160 banked corpus frames. 75 still fires on 12.
  //
  // IT IS NOT SET BY CUT RECALL, AND THAT IS A DELIBERATE CHOICE BETWEEN
  // TWO INSTRUMENTS THAT DISAGREE (engine-findings 10j). Against a
  // hard-cut ground truth the gate catches 92.8% of real cuts at 60 and
  // 50.0% at 75, which reads like a cliff. The LABELLED CORPUS measures
  // the outcome that recall is a proxy for, and says the opposite: man
  // exposure falls monotonically 82.5s -> 55.5s from 35 to 90, and false
  // cover with it. Both hold, because a missed cut costs exposure only
  // when a stale CLEARED track absorbs a DIFFERENT person's observation
  // -- recall prices the cut, the corpus prices the conjunction, and the
  // conjunction is rare. Where a proxy and a direct measurement of the
  // thing it proxies disagree, the direct one decides.
  //
  // So the real cost of pushing up is PHANTOM (+3.5s at 75 over 60), and
  // phantom is his loudest complaint. That is why 60 SHIPS and 75 is
  // merely reachable.
  CUT_DELTA: [30, 75, function (v) { sceneGate.setCutDelta(v); }],

  // The bar a SAME-GENDER read must clear to earn a clear. Loop 38
  // measured a real woman reading `male raw 0.58-0.66` at the sizes his
  // player produces -- score 0.16-0.32 -- so anything at or under 0.35
  // starts clearing misgendered women. That is the exposure floor and
  // it is why this range does not reach it.
  GENDER_CLEAR_SCORE: [0.36, 0.90, function (v) { genderVerdict.setClearScore(v); }],
  GENDER_CLEAR_SCORE_FEMALE: [0.30, 0.90, function (v) { genderVerdict.setClearScoreFemale(v); }],

  // Descriptor magnitude below which a read carries no signal. 0 is the
  // control and refuses nothing; at 6 the ground-truth arm refused 5 of
  // 125 REAL FACES, four of them the same woman, whose lowest nm was
  // 5.11. So 6 is the exposure edge. 2026-09-10: 6 was tried and refused
  // (corpus exposure +30%, control-triple.test); ships 5, and the range
  // reaches 7 so a retry travels over OTA without a build.
  NULL_MINT_NM_FLOOR: [0, 7, function (v) { genderVerdict.setNmFloor(v); }],
  // THE SAME FLOOR FOR THUMBNAILS, ON ITS OWN DIAL, because the two are
  // not the same trade and a shared number made a revert of one a revert
  // of both. The video path refuses a BIRTH, so a face inside an
  // already-admitted person box stays covered; a thumbnail has no second
  // chance and goes from one mark to zero.
  //
  // MEASURED on finding 52's own 370 thumbnails, replaying the SHIPPED
  // rule (`bench/image-guard-shipped.mjs`): junk marks 47 -> 16 (-66%),
  // real marks 211 -> 182 (-13.7%), and 16 thumbnails of 370 (4.3%) go
  // from covered to COMPLETELY UNCOVERED. That last row is the exposure,
  // it is the number finding 52 said it could not compute, and 0 here
  // hands it back over OTA without touching the video path.
  //
  // Top of the range is 6, not 5.5: the ground-truth arm refused 5 of 125
  // real faces at 6 and that is the exposure edge for the VIDEO floor,
  // whose cost is a lost birth. Here the same 6 is still inside what
  // finding 52 priced (11 junk / 143 real), so the dial may reach it.
  GENDER_IMAGE_NM_FLOOR: [0, 6, function (v) { genderVerdict.setImageNmFloor(v); }],

  // THE THUMBNAIL BAR (1106). The image rule is INVERTED relative to the
  // video one: `flaggedFaceIndices` marks unless a read is CONFIDENTLY
  // his gender, so a weak read IS a patch, where on video a weak read
  // is evidence toward a clear. Finding 55, on 1,249 hand-labelled MAN
  // reads through the shipped rule: 80.3% of wrong blurs are a WEAK MALE
  // read and only 2.2% actually read female. The model is not calling
  // his men women -- this bar is discarding correct answers.
  //
  // 0.40 -> 0.35 measured: 137 -> 105 blurred men (-2.6 pts) for 57 -> 69
  // uncovered women (+1.3 pts). AN EXPOSURE TRADE, so it ships UNCHANGED
  // at 0.40 and the dial exists so the ruling no longer needs a build.
  // The floor stops at 0.25 because below that the band starts admitting
  // reads the video path itself calls no-signal.
  GENDER_IMAGE_MIN_SCORE: [0.25, 0.60, function (v) { genderVerdict.setImageMinScore(v); }],

  // THE STILL-SCENE VERDICT CLOCK (1106) -- see cadence.mjs for the
  // measurement and for why it keeps the `!anyBlurredTrack()` gate.
  // 0 ships and is inert. The ceiling is 4000 for the same reason
  // VERDICT_MAX_INTERVAL_MS stops there.
  STATIC_VERDICT_MS: [0, 4000, function (v) { cadence.setStaticVerdictMs(v); }],
  // What counts as still. His phone's own ring: 10.3% of ticks at or
  // under 2, 17.3% under 3 (ships), 32.0% under 5. Raising it classifies
  // more of a moving scene as still, which is why it stops at 6 -- p50
  // on that same ring is 6.8, and a threshold at the median would call
  // half of ordinary camera motion static.
  STATIC_DELTA: [1, 6, function (v) { sceneGate.setStaticDelta(v); }],
  // GREY: feed faceres luma instead of colour. 0 is today's behaviour and
  // is what ships, so 1098-style the switch and the revert both travel
  // over OTA. It is a straight [0,1] switch rather than a blend -- there
  // is no measurement for an intermediate value and inventing one would
  // put the model in a regime nothing has ever scored.
  //
  // WHY THE RANGE IS SAFE IN BOTH DIRECTIONS: grey is better in 35 of 35
  // (race x native size) cells and worse in none (finding 49), so 1
  // cannot be an exposure; and 0 is the shipped behaviour, so the revert
  // cannot be either.
  GENDER_GREY: [0, 1, function (v) { genderInput.setGenderGrey(v); }],

  // How many earned clears an identity needs before memory may act, and
  // how alike two faces must be to count as the same person. A trust of
  // 0 would let one lucky read clear a person forever; a similarity
  // under 0.5 starts merging different people, which clears one from
  // another's evidence.
  MEM_TRUST_MAN: [1, 5, function (v) { identityMemory.setTrustMan(v); }],
  MEM_TRUST_WOMAN: [1, 5, function (v) { identityMemory.setTrustWoman(v); }],
  MEM_SIM: [0.5, 0.9, function (v) { identityMemory.setSim(v); }],

  // One pass in this many runs the person model once it has admitted
  // nobody PERSON_EMPTY_STREAK times running. ONE IS OFF. Shipped at 4
  // (latency-restructure Task 2, 2026-09-02) now that the ghost gate
  // that made a skip dangerous is a counter and not a refusal (owner
  // ruling 2026-09-01, "she needs to be blurred") -- a refused face
  // still mints a patch through the composite-frame fallback, so a
  // skipped pass can no longer erase anyone.
  //
  // It is on the channel rather than only in the binary because its
  // cost is PHANTOM. Skipping buys pass time, pass time buys cadence,
  // and the corpus prices that same clock change at up to +116s of
  // phantom against -72.5s of exposure. Phantom is what he calls
  // "random blur marks here and there", so this must be reversible in
  // seconds, and 1 is one push away if his rings show it costing more
  // than it should.
  //
  // The ceiling is 4, not higher: at 4 the model still runs every ~6s of
  // wall clock in his regime, which is the slowest it can go and still
  // notice a person walking into frame before a shot ends.
  PERSON_SKIP_EVERY: [1, 4, function (v) { personSkip.setPersonSkipEvery(v); }],

  // THE COAST WINDOW, and it is the biggest lever in the system -- the
  // one that does NOT spend a millisecond of GPU. The `cap` in
  // setVerdictCadence binds at every value his device reaches, so this
  // constant IS the coast. Corpus, both gender arms, in his real regime
  // (k=3 arrival, 2000ms told): 2 -> 1.33 costs +4.0 to +4.5s of
  // exposure and buys 149.5-185.0s of phantom (-26%) plus 7.5-18.5s of
  // false cover. See person-track.setCoastPasses and engine-findings 15.
  //
  // THE FLOOR PROTECTS ONLY ABOVE told 1504, AND SAYING OTHERWISE WAS
  // THE PHASE-D EXPOSURE ROW (D1). The protected quantity is the coast
  // in MILLISECONDS and this clamp is expressed in PASSES, so the
  // guarantee is a function of the cadence in force:
  //
  //   coast = min(max(PTRACK_MAX_COAST_MS 2000, passes * told),
  //               max(900, 2.5 * told))
  //
  // The `passes` term only reaches the answer while `passes * told` is
  // above 2000, which at 1.33 needs told > 1504. Read off the live
  // module, not the formula:
  //
  //   told   shipped 2   floor 1.33   raw 1.0
  //   1200        2400         2000       2000   <- floor buys NOTHING
  //   1500        3000         2000       2000   <- floor buys NOTHING
  //   1600        3200         2128       2000
  //   2000        4000         2660       2000   <- his device
  //
  // At his 2000 the floor is real: 1.0 reaches 2000ms and costs +16.0s
  // (man) / +10.0s (woman) of exposure against the shipped value, and
  // 1.33 holds the coast at 2660ms. Below 1504 the CAP binds instead,
  // and the floor is decoration.
  //
  // A UNIFORM ms GUARANTEE CANNOT EXIST HERE, which is why this is
  // documented rather than clamped harder: holding the coast at 2660ms
  // at told 1200 would need passes 2.22, ABOVE the shipped 2 -- so the
  // clamp would have to refuse the value the app already runs.
  //
  // *** THE DANGEROUS PUSH IS THE JOINT ONE. *** VERDICT_MAX_INTERVAL_MS
  // is on THIS channel, clamped [1200, 4000], and engine-findings 13a
  // recommends moving it down. One tuning.json carrying
  // {"VERDICT_MAX_INTERVAL_MS": 1200, "PTRACK_MIN_COAST_PASSES": 1.33}
  // has both values inside both clamps and lands the coast at 2000ms.
  // Priced on the corpus at told 1500, k=3: man 38.0s exposure against
  // the shipped 25.5s, woman 36.5s against 30.0s. Push ONE of these two
  // at a time, and re-read his rings between.
  //
  // The ceiling is 3.0, and the top of that range is a no-op: past
  // passes 2.5 at his told the `2.5 * told` term wins, so 2.5 and 3.0
  // produce the identical coast (5000ms) and the identical corpus row.
  //
  // IT IS AN EXPOSURE TRADE, so it ships at the measured value and moves
  // only when he says so.
  PTRACK_MIN_COAST_PASSES: [1.33, 3.0, function (v) { personTrack.setCoastPasses(v); }],
  // Sightings a weak (null) read must survive before it mints. 0 is the
  // pre-hold behaviour; 1 shipped; above that is his testing range.
  NULL_HOLD_PASSES: [0, 3, function (v) { personTrack.setNullHoldPasses(v); }],

  // THE ASSOCIATION THRESHOLD. Below this overlap an observation is not
  // the same person and a new track is born. Moved 0.20 -> 0.15 on
  // 2026-09-02 (findings 10o, and the reasoning is on the constant
  // itself in person-track.mjs).
  //
  // EXPOSURE IS MONOTONE IN THIS DIAL ACROSS THE WHOLE RANGE, and the
  // note here used to describe only the half below the shipped value --
  // which is how 0.15 came to be chosen without anyone reading what
  // tightening would do (phase-E critic, E5). Under 1091's optimal
  // assignment, man mode:
  //
  //   0.30  17.0 / 160.0 / 581.0        0.15  22.5 / 136.5 / 547.5  SHIP
  //   0.25  19.5 / 147.0 / 563.0        0.10  24.5 / 137.5 / 543.0
  //   0.20  21.5 / 139.5 / 566.5        0.05  28.0 / 135.0 / 528.0
  //
  // woman moves the same way (20.0 at 0.30 to 28.5 at 0.05). The
  // mechanism for the loose end is the one loop 39 traced this corpus's
  // largest exposure to: a looser threshold can associate a woman's
  // observation onto a man's CLEARED track.
  //
  // SO THE SHIPPED VALUE IS THE BEST PHANTOM POINT ON THE REACHABLE
  // LADDER AND CLOSE TO THE WORST EXPOSURE POINT. That is a protection
  // trade and it is HIS. Both directions travel over OTA without an
  // install: 0.20 buys back 1.0s (man) / 2.5s (woman) of exposure for
  // 19.0s / 31.0s of phantom, and 0.30 buys back 5.5s / 5.5s for 33.5s /
  // 74.5s. The floor of 0.10 bounds the loose end (0.05 costs +5.5s and
  // buys no false cover); the ceiling of 0.35 lets it be tightened past
  // where it has ever run if his rings show re-association going wrong
  // on his own footage, which the corpus cannot see.
  //
  // Raw: spikes/gauntlet/iou-under-optimal.txt
  PTRACK_IOU_MIN: [0.10, 0.35, function (v) { personTrack.setIouMin(v); }],

  // THE VERDICT CLOCK. RESTATED 2026-09-02: the "81.0s of exposure at
  // 1.5s per verdict against 8.0s at 0.5s" this comment used to quote is
  // 24.5s against 5.5s, and even that diagonal moves the coast alongside
  // the clock (engine-findings 13a, critic C1). What the clock alone
  // buys is EXPOSURE; phantom moves the other way.
  //
  // Measured on his Redmi, the cadence is set by THIS CONSTANT and not by
  // pass cost: a verdict costs 1250ms, effZoom wants 5000, and
  // min(2000, 5000) pins it at 2000 in every arm. See cadence.mjs for the
  // decomposition and the duty table.
  //
  // The floor is a DUTY decision, not a round number. At 1200 with no
  // person-skip the pass (1250ms) is longer than its own interval, which
  // cannot back up -- verdictBusy forbids it -- but leaves the page
  // almost nothing, which is his "just the loading icon" complaint.
  // BELOW ~1500 IS ONLY SAFE WITH PERSON_SKIP_EVERY ABOVE 1, and those
  // two must be pushed together.
  VERDICT_MAX_INTERVAL_MS: [1200, 4000, function (v) { cadence.setVerdictMaxInterval(v); }],

  // THE MULTIPLIER ON THE LAST PASS'S OWN COST, not the cap above it:
  // effZoom = min(VERDICT_MAX_INTERVAL_MS, max(ZOOM_INTERVAL_MS,
  // lastVerdictMs * VERDICT_DUTY)). Shipped at 2, down from a 4 that
  // was never on this channel. 4x was calibrated for a device that was
  // CAP-limited (the duty table in cadence.mjs pins both arms at 2000
  // regardless of pass cost), so nothing downstream of cost could move
  // the clock while that held. After the person-skip and position-pass
  // restructure the Redmi's verdict is cheap enough that 2x lands
  // inside the cap instead of being clamped away by it, and the coast
  // window (derived from the cadence in setVerdictCadence) shrinks with
  // it, which is where the phantom reduction comes from.
  //
  // The floor is 1.5, not 1.0: below it the GPU spends more of every
  // second running verdicts than it has free, which is the same duty
  // problem VERDICT_MAX_INTERVAL_MS's own floor exists to avoid --
  // engine-findings 10i measured the GPU that skipping the person pass
  // freed going to the render loop, not to more verdicts than the page
  // can afford. The ceiling of 4 is the value this constant shipped at
  // before it was ever tunable, so the range brackets rather than
  // exceeds what has already run in production.
  VERDICT_DUTY: [1.5, 4, function (v) { cadence.setVerdictDuty(v); perf.setBaseDuty(v); }],

  // GENDER ONLY FOR TRACKS THAT NEED A READ (latency-restructure Task 4,
  // 2026-09-02). A crop + gender read costs ~536ms of faceres on the
  // arm64 Redmi; a track whose verdict is SETTLED -- a flag-certain
  // blur, or a cleared track re-confirmed within this window -- gains
  // nothing from paying for another one. This is the window: how long a
  // settled track's last read may stand before it is treated as stale
  // again. See person-track.trackNeedsRead.
  //
  // SHIPPED AT 0 -- INERT (phase-i critic I2). The acceptance the
  // 2026-09-02 commit rested on (exposure within +1.0s of CONTROL) was
  // measured only at told 2000 / K=3, the regime HIS_EFFZOOM had been
  // hard-coded to (phase-i I1) and the regime the constant was tuned
  // in. Re-run at K=2 -- nearer the device's actually-measured told
  // (stage A: verdictGapP50 1201ms, toldMs 1589.4) -- the woman-mode
  // exposure delta is +4.0s to +4.5s against the +1.0s budget, and
  // false cover is +21 to +34s / phantom +7 to +42s in EVERY regime,
  // neither of which was gated at all (man: skip@2000 14.5/140.5/
  // 484.5 vs CONTROL 13.5/117.5/477.5; woman: 19.0/206.5/603.5 vs
  // 15.0/181.0/569.5). +34.0s of false cover on a 136.5s CONTROL is
  // bigger than any single lever this repo has priced this month. It
  // is an EXPOSURE/false-cover trade and this repo's rule is that
  // those are his -- not raised to him yet, so it ships at 0 (every
  // track re-read every pass, byte-identical to the pre-Task-4 arm,
  // i.e. 1091 behaviour) and stays reachable over the air the moment
  // he rules on it.
  //
  // Red-proved at 0: `nowMs - readAt >= 0` is true for every track that
  // has ever been read, so a push of 0 makes EVERY verdict pass read
  // EVERY picked person -- bench/gender-skip-arm.mjs pins this against
  // the control triple.
  //
  // The floor is 0 (not 1000): the shipped default IS the floor, and
  // a device with no rules cache must run the same 0 the module
  // defaults to. The ceiling is 4000, twice the shipped
  // VERDICT_MAX_INTERVAL_MS default -- past that a settled track goes
  // two verdict intervals without a single re-confirming read, which
  // is longer than CLEARED_TTL_MS already allows a clear to stand
  // unrefreshed.
  GENDER_REFRESH_MS: [0, 4000, function (v) { personTrack.setGenderRefreshMs(v); }],
  // A scene cut forces one MoveNet look while backed off. Ships 0:
  // +25% verdict gap on his footage for looks that admit nobody (see
  // person-skip.mjs). 1 = on.
  CUT_PERSON_LOOK: [0, 1, function (v) { personSkip.setCutPersonLook(v); }],
  // DELAY LINE (Stage B, plan 2026-09-02). How far behind the judged
  // frame the presented picture runs. 0 = presenter OFF, the reactive
  // pipeline exactly as 1091 ran it; 1000 is what the Redmi spike sized
  // the ring for (spikes/delay-line/FINDINGS.md); 2500 is the most the
  // ring budget (delay-core RING_BYTES_MAX) holds at 720p30 with room
  // to spare. Read at attach time per video, so a pushed value reaches
  // the NEXT video attached, not one mid-play -- deliberately: a ring
  // resized under a playing video is a flush and a full-cover refill.
  DELAY_MS: [0, 2500, function (v) { delayCore.setDelayMs(v); }],
  // Not exposure: the video is whole-blurred until the first verdict.
  DELAY_LATE_ATTACH: [0, 1, function (v) { delayCore.setDelayLateAttach(v); }],
  // EXPOSURE, his ruling 2026-10-22: on a phone the watch player starts
  // with video blur OFF (the pill turns it on). 0 restores blur-first on
  // phones. Read at each new video; desktop ignores it (player-switch.mjs).
  PLAYER_BLUR_START_OFF: [0, 1, function (v) { playerSwitch.setPlayerBlurStartOff(v); }],
  // EXPOSURE, his ruling 2026-10-27: the watch player is not blurred at
  // all and its switch is not drawn; thumbnails and feed previews are
  // unchanged. 1 brings the switch back (player-switch.mjs).
  PLAYER_VIDEO_BLUR: [0, 1, function (v) { playerSwitch.setPlayerVideoBlur(v); }],
  // Look-ahead (lookahead.mjs, 2026-12-26): in-video blur judges the
  // already-downloaded video ahead of the playhead instead of holding the
  // picture back. Reachable only while PLAYER_VIDEO_BLUR is on; 0 = the
  // delay line. Falls back to it by itself where it cannot run.
  LOOKAHEAD: [0, 1, function (v) { lookahead.setLookahead(v); }],
  // CPU threads for its passes, 0 = on the GPU (lookahead.mjs).
  LOOKAHEAD_CPU: [0, 4, function (v) { lookahead.setLookaheadCpu(v); }],
  // How far ahead it scans. Under 1500 verdicts land after their frames;
  // past 8000 phones often have not downloaded that far.
  LOOKAHEAD_LEAD_MS: [1500, 8000, function (v) { lookahead.setLeadMs(v); }],
  // A man and a woman close together are not one person.
  DEDUPE_COVER: [0, 4, function (v) { personTrack.setDedupeCover(Math.round(v)); }],
  // One opposite-gender read this sure takes a clear back at once. 0 = two.
  REVOKE_SCORE: [0, 1, function (v) { personTrack.setRevokeScore(v); }],
  // Find shot changes from every scanned frame, not only big ones. A missed
  // one lends a cleared person's mark to whoever stands there next.
  LOOKAHEAD_CUTS: [0, 1, function (v) { lookahead.setLookaheadCuts(v); }],
  // Cover somebody from this long before a certain opposite read of them
  // (track-timeline.mjs). Only ever covers more; ships 0, his call. Past
  // 3000 no verdict is known that early.
  HINDSIGHT_COVER_MS: [0, 3000, function (v) { trackTimeline.setHindsightCoverMs(v); }],
  // NATIVE INFERENCE (plan 2026-09-02-native-inference). 1 = the player
  // runs its models through the TFLite engine Kotlin hands the page a
  // port for (Redmi: 255ms a verdict against 922 on WebGL); 0 = that port
  // is ignored and the WebGL worker carries the player as 1092 did. The
  // range is a boolean, so a pushed 0.5 clamps to nothing useful -- read
  // as > 0 at the accessor. Pushing 0 is the way a bad native build is
  // switched off on every phone without an install.
  NATIVE_INFER: [0, 1, function (v) { nativeClient.setNativeInfer(v); }],
  // Thumbnails on the same engine (native-client.mjs NATIVE_IMAGES,
  // image-router.mjs). 1 = yes, on a build whose engine carries the
  // image models; 0 = the WebGL worker judges them, as before.
  NATIVE_IMAGES: [0, 1, function (v) { nativeClient.setNativeImages(v); }],
  // PERFORMANCE BATCH (2026-09-03), all shipped inert -- NATIVE_NPU
  // included since phase-n N1. Each is a switch he can flip over the
  // air and back; none moves a verdict, a bar or a coast. Reasons and
  // costs beside each setter's module.
  // Render the patch loop every Nth rAF (video-region.setRenderEvery).
  // 1 = every frame, as every release so far; 2 = every other rAF, the
  // only value with a device arm (Redmi 2026-09-03, no drop gain
  // measured). Above 2 is UNMEASURED and refused here until an arm
  // prices the trail (phase-n N5).
  RENDER_EVERY: [1, 2, function (v) { videoRegion.setRenderEvery(v); }],
  // Window.setSustainedPerformanceMode on Android (perf.mjs).
  SUSTAINED_PERF: [0, 1, function (v) { perf.setSustainedPerf(v); }],
  // Display refresh cap in Hz; 0 = leave the display alone. 120 is the
  // fastest panel any phone he owns ships; a value above the panel's
  // rate is refused by the bridge, not clamped here.
  REFRESH_CAP_HZ: [0, 120, function (v) { perf.setRefreshCapHz(v); }],
  // Thermal-aware verdict duty (perf.mjs): 1 = double the duty while
  // the phone reports throttling headroom >= THERMAL_HOT. Never below
  // the tuned VERDICT_DUTY, so it can only widen the coast, never
  // spend more GPU than the tuned duty already does.
  THERMAL_DUTY: [0, 1, function (v) { perf.setThermalDuty(v); }],
  // Native models moved to the CPU, bitmask (native-client.mjs).
  NATIVE_CPU_MASK: [0, 7, function (v) { nativeClient.setNativeCpuMask(v); }],
  // Refuse AV1 to the player (perf.mjs setNoAv1): a phone without an
  // AV1 hardware decoder plays it in software on the same cores the
  // page composites with. 1 = the document-start wrappers lib.rs injects
  // (no_av1_script) answer no for av01 on isTypeSupported, canPlayType
  // AND mediaCapabilities.decodingInfo -- the one YouTube actually
  // consults, measured -- so it picks VP9/H.264; 0 = untouched.
  NO_AV1: [0, 1, function (v) { perf.setNoAv1(v); }],
  // NPU auto-try (native-client.mjs NATIVE_NPU). 1 = the engine trials
  // Android's NNAPI delegate against the shipping GPU/CPU graph on a
  // real frame, all heads, and keeps it only when it is faster AND
  // agrees; 0 = GPU/CPU only. SHIPS 0 (phase-n N1): the arbiter is not
  // yet priced on real crops the way loop 34 priced faceres, and the
  // heads it guards are the child gate and the identity memory.
  NATIVE_NPU: [0, 1, function (v) { nativeClient.setNativeNpu(v); }],
  // Kill switch for the MediaSource wrappers that read the served codec
  // (codec-probe.mjs; phase-n N11 -- the one page-API touch in the
  // batch with no way off short of an install). 1 = installed at bundle
  // boot; 0 = the player's API is untouched. Next document.
  CODEC_PROBE: [0, 1, function (v) { codecProbe.setCodecProbe(v); }],
  // THE THUMBNAIL DRAIN'S NUMBERS (queue item d). Fractions of a 1s
  // rolling main-thread window; the ceilings keep the drain from owning
  // the thread a scroll needs (0.8 is the probe override's own cap), the
  // floors keep it from starving (0.05 of a second is one image per
  // several seconds on his phone). Lanes 1-3: BlazeFace's graph is fixed
  // to one image, so a fourth lane only queues. Not exposure: nothing
  // here changes what a verdict says, only when it arrives.
  IMG_BUDGET_SPEND: [0.05, 0.8, function (v) { imageBudget.setImgBudgetSpend(v); }],
  IMG_BUDGET_SCROLL: [0.05, 0.8, function (v) { imageBudget.setImgBudgetScroll(v); }],
  IMG_BUDGET_IDLE: [0.05, 0.8, function (v) { imageBudget.setImgBudgetIdle(v); }],
  IMAGE_LANES: [1, 3, function (v) { imageBudget.setImageLanes(v); }],
  // ADPF performance-hint session over the inference thread (perf.mjs).
  PERF_HINT: [0, 1, function (v) { perf.setPerfHint(v); }],
  // Inference thread priority: 0 default, 1 below the compositor,
  // 2 background. A slower verdict for a steadier picture.
  INFER_PRIO: [0, 2, function (v) { perf.setInferPrio(v); }],
  // 1 = play at 0.95x while the decoder is dropping more than 8% of its
  // frames, back to 1x under 3%. Never touches a rate the user picked.
  // A player change, so it ships 0 until he rules.
  PLAYBACK_SLOW: [0, 1, function (v) { perf.setPlaybackSlow(v); }],
  // 1 = the delay presenter blurs the patch region INTO the frame it
  // draws and the overlay divs stand down (video-region.setBlurInFrame).
  // Same solid rectangles, same radius, same corners; no backdrop
  // snapshot, no per-frame transform writes. 0 = overlays as 1097.
  BLUR_IN_FRAME: [0, 1, function (v) { videoRegion.setBlurInFrame(v); }],
  // 1 = the NEXT watch player attaches the WebGL presenter (gl-presenter
  // .mjs: texture ring, GPU blur into the frame) instead of the 2D one;
  // a device that cannot, or loses the context, falls back to the 2D
  // presenter for that video. 0 = the 2D presenter as 1097.
  PRESENTER_GL: [0, 1, function (v) { glPresenter.setPresenterGl(v); }],
};

export function tunableNames() { return Object.keys(SPEC); }

// READING A DIAL BACK, which the OTA channel never had to do.
//
// A push is write-only: it lands and the report says what landed. The
// in-player panel has to RENDER the current value before anyone touches
// it, and a stepper that starts from `null` writes nonsense on its first
// press. These are the live module bindings, so a value moved by an OTA
// push, by the panel, or by an auto-test arm all read the same way.
// tuning-override.test.mjs fails if a SPEC key has no getter, because a
// dial nobody can read is a blank row in the panel.
var GETTERS = {
  CUT_DELTA: function () { return sceneGate.CUT_DELTA; },
  GENDER_CLEAR_SCORE: function () { return genderVerdict.GENDER_CLEAR_SCORE; },
  GENDER_CLEAR_SCORE_FEMALE: function () { return genderVerdict.GENDER_CLEAR_SCORE_FEMALE; },
  NULL_MINT_NM_FLOOR: function () { return genderVerdict.NULL_MINT_NM_FLOOR; },
  GENDER_IMAGE_NM_FLOOR: function () { return genderVerdict.GENDER_IMAGE_NM_FLOOR; },
  GENDER_IMAGE_MIN_SCORE: function () { return genderVerdict.GENDER_IMAGE_MIN_SCORE; },
  STATIC_VERDICT_MS: function () { return cadence.STATIC_VERDICT_MS; },
  STATIC_DELTA: function () { return sceneGate.STATIC_DELTA; },
  GENDER_GREY: function () { return genderInput.GENDER_GREY; },
  MEM_TRUST_MAN: function () { return identityMemory.MEM_TRUST_MAN; },
  MEM_TRUST_WOMAN: function () { return identityMemory.MEM_TRUST_WOMAN; },
  MEM_SIM: function () { return identityMemory.MEM_SIM; },
  PERSON_SKIP_EVERY: function () { return personSkip.PERSON_SKIP_EVERY; },
  PTRACK_MIN_COAST_PASSES: function () { return personTrack.PTRACK_MIN_COAST_PASSES; },
  NULL_HOLD_PASSES: function () { return personTrack.NULL_HOLD_PASSES; },
  PTRACK_IOU_MIN: function () { return personTrack.PTRACK_IOU_MIN; },
  VERDICT_MAX_INTERVAL_MS: function () { return cadence.VERDICT_MAX_INTERVAL_MS; },
  VERDICT_DUTY: function () { return cadence.VERDICT_DUTY; },
  GENDER_REFRESH_MS: function () { return personTrack.GENDER_REFRESH_MS; },
  CUT_PERSON_LOOK: function () { return personSkip.CUT_PERSON_LOOK; },
  DELAY_MS: function () { return delayCore.DELAY_MS; },
  LOOKAHEAD: function () { return lookahead.LOOKAHEAD; },
  LOOKAHEAD_CPU: function () { return lookahead.LOOKAHEAD_CPU; },
  LOOKAHEAD_LEAD_MS: function () { return lookahead.LEAD_MS; },
  DEDUPE_COVER: function () { return personTrack.DEDUPE_COVER; },
  REVOKE_SCORE: function () { return personTrack.REVOKE_SCORE; },
  LOOKAHEAD_CUTS: function () { return lookahead.LOOKAHEAD_CUTS; },
  HINDSIGHT_COVER_MS: function () { return trackTimeline.HINDSIGHT_COVER_MS; },
  NATIVE_INFER: function () { return nativeClient.NATIVE_INFER; },
  NATIVE_IMAGES: function () { return nativeClient.NATIVE_IMAGES; },
  RENDER_EVERY: function () { return videoRegion.RENDER_EVERY; },
  SUSTAINED_PERF: function () { return perf.SUSTAINED_PERF; },
  REFRESH_CAP_HZ: function () { return perf.REFRESH_CAP_HZ; },
  THERMAL_DUTY: function () { return perf.THERMAL_DUTY; },
  NATIVE_CPU_MASK: function () { return nativeClient.NATIVE_CPU_MASK; },
  NO_AV1: function () { return perf.NO_AV1; },
  NATIVE_NPU: function () { return nativeClient.NATIVE_NPU; },
  CODEC_PROBE: function () { return codecProbe.CODEC_PROBE; },
  DELAY_LATE_ATTACH: function () { return delayCore.DELAY_LATE_ATTACH; },
  PLAYER_BLUR_START_OFF: function () { return playerSwitch.PLAYER_BLUR_START_OFF; },
  PLAYER_VIDEO_BLUR: function () { return playerSwitch.PLAYER_VIDEO_BLUR; },
  IMG_BUDGET_SPEND: function () { return imageBudget.IMG_BUDGET_SPEND; },
  IMG_BUDGET_SCROLL: function () { return imageBudget.IMG_BUDGET_SCROLL; },
  IMG_BUDGET_IDLE: function () { return imageBudget.IMG_BUDGET_IDLE; },
  IMAGE_LANES: function () { return imageBudget.IMAGE_LANES; },
  PERF_HINT: function () { return perf.PERF_HINT; },
  INFER_PRIO: function () { return perf.INFER_PRIO; },
  PLAYBACK_SLOW: function () { return perf.PLAYBACK_SLOW; },
  BLUR_IN_FRAME: function () { return videoRegion.BLUR_IN_FRAME; },
  PRESENTER_GL: function () { return glPresenter.PRESENTER_GL; },
};

/** The value this build is running for `key`, or null for a key that is
 * not on the whitelist. Never throws. */
export function currentValue(key) {
  var g = GETTERS[key];
  if (!g) return null;
  try {
    var v = g();
    return typeof v === 'number' && isFinite(v) ? v : null;
  } catch (e) {
    return null;
  }
}

/** The clamp declared above for `key`, or null. The panel draws its
 * steppers from this rather than from a second copy of the ranges. */
export function specRange(key) {
  var s = SPEC[key];
  return s ? { min: s[0], max: s[1] } : null;
}

/**
 * Apply ONE whitelisted, clamped value. Returns what took effect, or
 * null if the key or the value was refused.
 *
 * DELIBERATELY DOES NOT TOUCH `TUNED` / `TUNE_REFUSED` / `TUNE_CLAMPED`.
 * Those three describe the OTA PUSH, and the report reads them to answer
 * "which numbers did this phone receive over the air". A local override
 * writing through them would overwrite that record with a two-key object
 * and make every tuned phone look untuned. Overrides are counted
 * separately, in their own report block.
 */
export function applyOne(key, v) {
  var spec = SPEC[key];
  if (!spec) return null;
  if (typeof v !== 'number' || !isFinite(v)) return null;
  var lo = spec[0], hi = spec[1];
  var c = v < lo ? lo : (v > hi ? hi : v);
  try { spec[2](c); } catch (e) { return null; }
  return c;
}

/**
 * Apply an OTA tuning object. Returns what took effect.
 * Never throws: a malformed payload must leave the shipped constants
 * exactly as they are, because the shipped constants are the ones that
 * were measured.
 */
export function applyTuning(raw) {
  var applied = {};
  TUNE_REFUSED = 0;
  TUNE_CLAMPED = 0;
  if (!raw || typeof raw !== 'object') { TUNED = null; return applied; }
  for (var key in raw) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    // A LEADING UNDERSCORE IS DOCUMENTATION, NOT A REFUSAL.
    // rules/tuning.json carries a `_comment` explaining the channel, and
    // counting it made TUNE_REFUSED read 1 on every healthy device --
    // so a REAL refusal (a key this build does not know, which is what
    // an old app fetching a new tuning.json looks like) would have been
    // invisible against a floor of 1. Measured on a phone before it was
    // fixed: refused 1, applied 8, nothing actually wrong.
    if (key.charAt(0) === '_') continue;
    var spec = SPEC[key];
    if (!spec) { TUNE_REFUSED++; continue; }
    var v = raw[key];
    if (typeof v !== 'number' || !isFinite(v)) { TUNE_REFUSED++; continue; }
    var lo = spec[0], hi = spec[1];
    var c = v < lo ? lo : (v > hi ? hi : v);
    if (c !== v) TUNE_CLAMPED++;
    try { spec[2](c); applied[key] = c; } catch (e) { TUNE_REFUSED++; }
  }
  TUNED = applied;
  return applied;
}

/** Read the payload the app injected, if any. Safe on every failure. */
export function applyTuningFromWindow(w) {
  try {
    var g = w || (typeof window !== 'undefined' ? window : null);
    if (!g) return null;
    var t = g.__TS_GAZE_TUNING__;
    if (!t) return null;
    if (typeof t === 'string') t = JSON.parse(t);
    return applyTuning(t);
  } catch (e) { return null; }
}
