// LOOK-AHEAD: JUDGE THE VIDEO BEFORE IT IS SHOWN, WITHOUT TOUCHING IT.
//
// Every in-player build until now looked at frames as they were
// displayed. A verdict takes 0.3-0.9s on a phone, so either the patch
// arrives late (the live path) or the picture is held back 1.5s behind a
// bitmap ring and repainted onto a canvas (delay-presenter.mjs). On the
// old Redmi that ring and canvas are most of what the feature costs, and
// the delay is what he feels.
//
// The player downloads tens of seconds ahead. media-tap.js keeps a copy
// of those bytes; this file decodes them on a SECOND hardware decoder,
// LEAD ahead of the playhead, and hands those frames to the same passes.
// Verdicts are keyed by media time, and the timeline (track-timeline.mjs)
// already places patches by media time, so by the time a frame is on
// screen its patch is waiting. The real <video> plays untouched: no
// canvas, no ring, no audio delay.
//
// It answers the presenter interface (delay-presenter.mjs), so everything
// around it -- cadence, tracker, timeline, cuts, covers -- is the shipped
// code. When it cannot run (no tap, no hardware decoder, a stream it
// cannot read, or a phone that cannot keep the lead) it says so through
// onLost and the caller uses the path it already had.
import { createDemuxer } from './demux.mjs';
import { GATE_SIZE, CUT_DELTA, lumaGrid, meanAbsDelta, isSpike, SPIKE_SIDE } from './scene-gate.mjs';

// 1 = use it where it can run; 0 = the delay line, as before. Only
// reachable while in-video blur itself is on (PLAYER_VIDEO_BLUR).
export var LOOKAHEAD = 1;
export function setLookahead(v) {
  LOOKAHEAD = v > 0 ? 1 : 0;
}

// How far ahead of the playhead the scan runs. Not DELAY_MS: nobody waits
// for this lead, so it is sized for the work. At 1500 the newest verdict
// on the old Redmi (one pass a second, 0.35s each) sat on the playhead,
// and hundreds of presented frames ran past it onto a held box.
//
// 4500 since the passes moved to the CPU (LOOKAHEAD_CPU): there a pass
// takes 0.6s, sometimes 1.7s, about 1.3s apart, and all of that has to fit
// between the scan and the playhead. OTA; read when a video attaches.
export var LEAD_MS = 4500;
// Cuts found by the frame step that stands out (scene-gate.isSpike) on top
// of the 100ms level gate. 0 = the level gate alone.
export var LOOKAHEAD_CUTS = 1;
export function setLookaheadCuts(v) {
  LOOKAHEAD_CUTS = v === 1 ? 1 : 0;
}
export function setLeadMs(v) {
  LEAD_MS = v;
}

// CPU threads for the look-ahead's passes; 0 = the GPU, as every other
// pass. On the old Redmi (2026-12-26, 120s an arm) GPU passes cost a
// playing video 9.95% of its frames and CPU passes 2.85%, against 1% with
// no blur at all: the video and the inference share one small GPU. Same
// models at full precision, so not an exposure dial.
export var LOOKAHEAD_CPU = 4;
export function setLookaheadCpu(v) {
  LOOKAHEAD_CPU = Math.round(v);
}
// Straight after a seek the lead is still being earned and the next frames
// have no verdict yet. Until it reaches this the GPU answers, faster.
export var CPU_MIN_LEAD_MS = 2500;

/** Threads for a pass starting now, given the lead it has to work in. */
export function passThreads(leadMs) {
  return leadMs >= CPU_MIN_LEAD_MS ? LOOKAHEAD_CPU : 0;
}

// The fastest the player goes. The scan's lead is LEAD at whatever rate, so
// this many times that much media time.
export var MAX_RATE = 3;

// 426x240 and under.
var SMALL_PX = 432 * 256;
var MAX_QUEUE = 4;
var PUMP_MS = 50;
// Compressed bytes kept per stream; past it the farthest-ahead groups go.
export var STORE_BYTES_MAX = 48 * 1024 * 1024;
var KEEP_BEHIND_S = 1;
// Fallen behind the playhead for this long, BEHIND_TRIES times over with no
// recovery between, and the phone cannot do it. Once was too quick: a page
// still loading starved the decoder at 3 openings in 12 (old Redmi), and the
// delay line then had the whole video.
export var BEHIND_LIMIT_MS = 4000;
export var BEHIND_TRIES = 2;
// A SEEK STARTS THIS FAR AHEAD. The picture is covered anyway until the
// first verdict lands, about a pass later, so that verdict is asked for a
// moment that is still to come. Judging from the playhead and gaining on it
// instead took two or three passes: 5s of cover on the old Redmi. Everything
// in between is still decoded, so the cuts in it are known.
export var START_LEAD_S = 2.5;
// ...or whatever has been reached by then (a slow download, a long way from
// the key frame). Generous on purpose: a pass started with too little lead
// is answered after its moment has been shown, and costs a second one.
export var START_WAIT_MS = 3000;
// Frames in the decoder at once during that race. Four is plenty at playing
// speed and held it to 80 frames a second here.
var START_QUEUE = 16;
// From there to LEAD the scan gains this many seconds per second of play.
var GROW = 1;
// A cover put up because nothing was judged stays until a verdict is this
// far ahead of the playhead: lifted at the first verdict it was back a
// moment later, on and off, until the lead had grown past a pass.
export var COVER_LIFT_S = 1;

/** May that cover not be lifted yet? */
export function coverHolds(judgedTo, at, duration) {
  if (typeof judgedTo !== 'number') return true;
  // Near the end there is nothing further to judge.
  var need = at + COVER_LIFT_S;
  if (duration > 0 && duration - COVER_LIFT_S < need) need = duration - COVER_LIFT_S;
  return judgedTo < need;
}
// 16x16 tiles on one 256x256 canvas. That size is deliberate: Chrome
// keeps a canvas under ~128x128 off the GPU, and drawing a hardware
// frame to a CPU canvas is a full-frame readback, thirty times a second.
var ATLAS_SIDE = 16;
// Every tile but the few being written: a skip decodes three seconds at
// once, and a frame that leaves before it is read is a cut not seen.
var ATLAS = 240;
// ONE READBACK, MANY FRAMES. Reading that canvas makes the page wait for
// the GPU, and the cost is the wait, not the bytes: once per scene-gate
// sample (10 a second) it was 15% of the old Redmi's main thread. The lead
// makes a cut noticed a quarter second later free, so the whole canvas is
// read this often and every frame since the last read comes out of it.
export var GATE_READ_MS = 300;
// The spacing CUT_DELTA was calibrated at, kept in media time.
export var GATE_STEP_S = 0.1;

// ---- the store: groups of pictures by time -------------------------------

/** Groups [{start, end, config, samples}] sorted by start. A group opens
 * at each key frame; a newer append over the same time replaces what was
 * there (YouTube does that at every quality switch). */
export function createStore() {
  var groups = [];
  var open = null;
  var bytes = 0;

  function remove(i) {
    bytes -= groups[i].bytes;
    groups.splice(i, 1);
  }

  return {
    groups: groups,
    bytes: function () {
      return bytes;
    },
    /** The next append does not continue the last one. */
    breakRun: function () {
      open = null;
    },
    clear: function () {
      groups.length = 0;
      open = null;
      bytes = 0;
    },
    add: function (s) {
      if (s.key) {
        open = { start: s.pts, end: s.pts, config: s.config, samples: [], bytes: 0 };
        var at = 0;
        while (at < groups.length && groups[at].start < s.pts - 1e-4) at++;
        groups.splice(at, 0, open);
        // The same instant appended again: the newer one wins.
        while (at + 1 < groups.length && groups[at + 1].start <= s.pts + 1e-4) remove(at + 1);
      }
      if (!open || groups.indexOf(open) === -1) return;
      open.samples.push(s);
      open.bytes += s.data.length;
      bytes += s.data.length;
      if (s.pts > open.end) open.end = s.pts;
      // Whatever the growing group has now covered is stale.
      var i = groups.indexOf(open) + 1;
      while (i < groups.length && groups[i].start <= open.end) remove(i);
    },
    /** Over budget: what is behind `t` goes first, then the farthest
     * ahead. Not before: a skip back plays bytes the page still holds and
     * will not append again, so this store has to hold them too. */
    prune: function (t) {
      while (
        bytes > STORE_BYTES_MAX &&
        groups.length > 1 &&
        groups[1].start <= t - KEEP_BEHIND_S &&
        groups[0] !== open
      ) {
        remove(0);
      }
      while (bytes > STORE_BYTES_MAX && groups.length > 2 && groups[groups.length - 1] !== open) {
        remove(groups.length - 1);
      }
    },
    keepNewest: function () {
      while (bytes > STORE_BYTES_MAX && groups.length > 1 && groups[0] !== open) remove(0);
    },
    /** Index of the group that holds time `t`, or -1. */
    find: function (t) {
      var hit = -1;
      for (var i = 0; i < groups.length && groups[i].start <= t + 0.05; i++) hit = i;
      return hit;
    },
  };
}

// ---- one MediaSource's video, demuxed ------------------------------------

/** Feeds tap events into stores, one per SourceBuffer; `find(video)`
 * returns the store of the stream a <video> is playing. */
export function createFeed(tap) {
  var bySource = new WeakMap(); // MediaSource -> { store, rec, bad }
  tap.listen(function (rec, ev) {
    var e = bySource.get(rec.source);
    if (!e || e.rec !== rec) {
      e = { rec: rec, store: createStore(), demux: null, bad: null, onData: null };
      bySource.set(rec.source, e);
    }
    if (e.bad) return;
    if (ev.kind === 'open') {
      // A changed type keeps the store: the old quality is still what is
      // buffered up to the switch.
      e.demux = createDemuxer(ev.type);
      e.store.breakRun();
      if (!e.demux) e.bad = 'container ' + String(ev.type).slice(0, 40);
      return;
    }
    if (ev.kind === 'abort') {
      e.demux.reset();
      e.store.breakRun();
      return;
    }
    var got = e.demux.push(ev.data);
    if (e.demux.bad) {
      e.bad = e.demux.bad;
      e.store.clear();
      return;
    }
    for (var i = 0; i < got.length; i++) {
      got[i].pts += ev.offset;
      e.store.add(got[i]);
    }
    // With a scanner attached the store is pruned around the playhead;
    // without one (blur switched off) keep the newest stretch only.
    if (e.onData) e.onData();
    else e.store.keepNewest();
  });
  return {
    find: function (video) {
      var src = tap.sourceOf(video);
      return (src && bySource.get(src)) || null;
    },
    /** Has this video's stream reached us, with something to decode? */
    has: function (video) {
      var e = this.find(video);
      return !!e && !e.bad && e.store.groups.length > 0;
    },
    stop: function () {
      tap.stop();
    },
  };
}

// ---- the scanner, dressed as a presenter -----------------------------------

/**
 * Returns null when this video cannot be scanned from here.
 * opts: { feed, leadMs, onLost(why), Decoder, Chunk, now }
 */
export function attachLookahead(video, opts) {
  var o = opts || {};
  var Decoder = o.Decoder || (typeof VideoDecoder === 'function' ? VideoDecoder : null);
  var Chunk = o.Chunk || (typeof EncodedVideoChunk === 'function' ? EncodedVideoChunk : null);
  var now = o.now || function () {
    return performance.now();
  };
  var entry = o.feed ? o.feed.find(video) : null;
  if (!Decoder || !Chunk || !entry || entry.bad) return null;

  var store = entry.store;
  var lead = Math.max(0.2, (o.leadMs > 0 ? o.leadMs : LEAD_MS) / 1000);
  var stats = { decoded: 0, kept: 0, resets: 0, errors: [], maxQueue: 0, behindMs: 0, reads: 0 };
  var decoder = null;
  var configId = null; // of the config the decoder holds
  var configuring = false;
  var group = null; // being decoded
  var cursor = 0; // next sample in it
  var fedTo = null; // pts of the newest sample handed over
  var latest = null; // newest decoded VideoFrame we keep (ONE, never more:
  // it is a buffer out of the hardware decoder's own small pool)
  var latestAt = null;
  var held = null; // ImageBitmap of the last verdict frame, for re-crops
  var from = null; // media time scanning (re)started at
  var ahead = 0; // seconds of lead earned so far, up to `lead`
  var pumpedAt = null;
  var startedAt = null; // still racing to START_LEAD_S since then
  var slow = 0; // times past BEHIND_LIMIT_MS since it was last ahead
  var slowAt = null; // latestAt at the last of them
  var opened = false; // the frame it started on has been handed to a pass
  var behindSince = null;
  var waiters = [];
  var timer = null;
  var gone = false;
  var epoch = 0;

  function note(label, e) {
    if (stats.errors.length < 8) stats.errors.push(label + ': ' + ((e && e.message) || e));
  }

  // --- every decoded frame, 16x16, on one small canvas ---------------------
  // Drawn, not read: reading back happens only when the scene gate samples
  // or a cut has to be placed on its exact frame.
  var atlas = null;
  var actx = null;
  var slots = []; // {t, x, y, luma: null until read, step: change into it}
  var lastLuma = null; // of the newest frame read
  var gateReadAt = null;
  var gateT = null; // media time of the last sample handed to the gate
  var nextSlot = 0;
  function remember(frame, t) {
    try {
      if (!atlas) {
        atlas = document.createElement('canvas');
        atlas.width = GATE_SIZE * ATLAS_SIDE;
        atlas.height = GATE_SIZE * ATLAS_SIDE;
        // Said out loud, or Chrome moves it to the CPU after a few reads.
        actx = atlas.getContext('2d', { alpha: false, willReadFrequently: false });
      }
      var n = nextSlot;
      nextSlot = (nextSlot + 1) % (ATLAS_SIDE * ATLAS_SIDE);
      var x = (n % ATLAS_SIDE) * GATE_SIZE;
      var y = Math.floor(n / ATLAS_SIDE) * GATE_SIZE;
      actx.drawImage(frame, x, y, GATE_SIZE, GATE_SIZE);
      slots.push({ t: t, x: x, y: y, luma: null });
      if (slots.length > ATLAS) slots.shift();
    } catch (e) {
      note('atlas', e);
    }
  }
  function readSlots() {
    var side = GATE_SIZE * ATLAS_SIDE;
    var px = null;
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      if (s.luma) continue;
      if (!px) {
        px = actx.getImageData(0, 0, side, side).data;
        stats.reads++;
      }
      var cell = new Uint8ClampedArray(GATE_SIZE * GATE_SIZE * 4);
      for (var row = 0; row < GATE_SIZE; row++) {
        var at = ((s.y + row) * side + s.x) * 4;
        cell.set(px.subarray(at, at + GATE_SIZE * 4), row * GATE_SIZE * 4);
      }
      s.luma = lumaGrid(cell, GATE_SIZE * GATE_SIZE);
      s.step = lastLuma ? meanAbsDelta(lastLuma, s.luma) : 0;
      lastLuma = s.luma;
    }
  }

  function closeFrame(f) {
    try {
      if (f) f.close();
    } catch (e) {
      /* already closed */
    }
  }

  function onFrame(gen, frame) {
    stats.decoded++;
    // Four frames per timer tick is 80 a second; a start wants all the
    // decoder can give.
    if (gen === epoch && starting()) Promise.resolve().then(pump);
    var t = frame.timestamp / 1e6;
    // An older run's frame, one before the point asked for, or one that
    // belongs to a stretch a newer append has replaced.
    if (gone || gen !== epoch || t < from - 0.02 || (latestAt !== null && t <= latestAt)) {
      closeFrame(frame);
      return;
    }
    stats.kept++;
    closeFrame(latest);
    latest = frame;
    latestAt = t;
    remember(frame, t);
    var w = waiters;
    waiters = [];
    for (var i = 0; i < w.length; i++) w[i]();
  }

  function lose(why) {
    if (gone) return;
    note('lost', why);
    detach();
    if (o.onLost) o.onLost(why);
  }

  function dropDecoder() {
    epoch++;
    configId = null;
    configuring = false;
    if (decoder) {
      try {
        decoder.close();
      } catch (e) {
        /* closed itself on an error */
      }
    }
    decoder = null;
  }

  // HARDWARE, EXCEPT WHERE THERE IS NONE TO HAVE. A software decoder would
  // run beside the page's own on the same few cores, which is the lag this
  // exists to remove. Below 360p browsers decline the hardware decoder on
  // purpose, and that few pixels is cheap to decode.
  function configure(cfg) {
    configuring = true;
    var c = { codec: cfg.codec, hardwareAcceleration: 'prefer-hardware', optimizeForLatency: true };
    if (cfg.description) c.description = cfg.description;
    if (cfg.width && cfg.height) {
      c.codedWidth = cfg.width;
      c.codedHeight = cfg.height;
    }
    var small = cfg.width > 0 && cfg.height > 0 && cfg.width * cfg.height <= SMALL_PX;
    if (o.anyDecoder) delete c.hardwareAcceleration;
    var gen = epoch;
    Promise.resolve()
      .then(function () {
        return Decoder.isConfigSupported(c);
      })
      .then(function (r) {
        if ((r && r.supported) || !small || !c.hardwareAcceleration) return r;
        delete c.hardwareAcceleration;
        return Decoder.isConfigSupported(c);
      })
      .then(
        function (r) {
          if (gone || gen !== epoch) return;
          if (!r || !r.supported) {
            lose('no hardware decoder for ' + cfg.codec);
            return;
          }
          if (!decoder) {
            decoder = new Decoder({
              output: function (f) {
                onFrame(gen, f);
              },
              error: function (e) {
                if (gen === epoch) lose('decoder ' + ((e && e.message) || e));
              },
            });
          }
          decoder.configure(c);
          configId = cfg.id;
          configuring = false;
          pump();
        },
        function (e) {
          if (gen === epoch) lose('config ' + ((e && e.message) || e));
        }
      );
  }

  /** Start scanning again at `t` (attach, seek, fallen behind). */
  function restart(t) {
    stats.resets++;
    dropDecoder();
    group = null;
    cursor = 0;
    fedTo = null;
    closeFrame(latest);
    latest = null;
    latestAt = null;
    slots = [];
    lastLuma = null;
    gateT = null;
    from = t;
    ahead = Math.min(lead, START_LEAD_S);
    startedAt = now();
    opened = false;
    // The last verdict frame is from before the jump: no crop may come from it.
    closeFrame(held);
    held = null;
    behindSince = null;
  }

  // A jump no seek event announced: the caller's tracks and verdicts are
  // about somewhere else.
  function jumped(t) {
    restart(t);
    if (o.onJump) o.onJump();
  }

  function starting() {
    if (gone || startedAt === null) return false;
    var reach = Math.min(lead, START_LEAD_S) * (video.playbackRate || 1) - 0.3;
    if (video.duration > 0) reach = Math.min(reach, video.duration - video.currentTime - 0.3);
    if (now() - startedAt >= START_WAIT_MS || (latestAt !== null && latestAt >= video.currentTime + reach)) startedAt = null;
    return startedAt !== null;
  }

  function target() {
    // Paused, no pass runs, so the scan must not run away from them.
    var at = now();
    var dt = pumpedAt === null ? 0 : Math.min(0.2, (at - pumpedAt) / 1000);
    pumpedAt = at;
    if (!video.paused) ahead = Math.min(lead, ahead + dt * GROW);
    return video.currentTime + ahead * (video.playbackRate || 1);
  }

  function pump() {
    if (gone) return;
    if (entry.bad) {
      lose(entry.bad);
      return;
    }
    var t = video.currentTime;
    if (video.seeking) return;
    if (from === null) restart(t);
    // A jump the seek events did not announce.
    // Measured against the fastest rate, not this one: slowing from 2x
    // leaves the scan nine seconds ahead, and that is no jump.
    if (t < from - 0.5 || (latestAt !== null && latestAt > t + lead * MAX_RATE + 3)) jumped(t);
    store.prune(Math.min(t, group ? group.start : t));

    // Behind the playhead (or nothing decoded at all, because these bytes
    // were never seen): what comes out now has already been shown.
    // Hidden, this timer barely runs, and nobody is watching.
    var hidden = typeof document !== 'undefined' && document.hidden;
    if ((latestAt === null || latestAt < t) && !video.paused && !hidden) {
      if (behindSince === null) behindSince = now();
      stats.behindMs = Math.round(now() - behindSince);
      if (stats.behindMs > BEHIND_LIMIT_MS) {
        var here = store.find(t);
        if (here !== -1 && t > store.groups[here].end + 1) here = -1; // past all we hold
        if (here === -1 || slow >= BEHIND_TRIES) {
          lose('cannot keep ahead: ' + (here === -1 ? 'no bytes' : latestAt === null ? 'no frames' : 'slow'));
          return;
        }
        // The picture is covered meanwhile. Start over from the playhead
        // when that skips something or the decoder is stuck; redoing the
        // group it is halfway through would only lose more time.
        slow++;
        stats.behindTries = (stats.behindTries || 0) + 1;
        if (latestAt === slowAt || store.groups[here] !== group) jumped(t);
        slowAt = latestAt;
        behindSince = now();
      }
    } else {
      behindSince = null;
      if (latestAt !== null && latestAt >= t + 1) {
        slow = 0;
        slowAt = null;
      }
    }

    var want = target();
    for (;;) {
      if (configuring) return;
      if (!group) {
        var gi = store.find(from);
        if (gi === -1) return; // not downloaded (or never seen): wait
        group = store.groups[gi];
        cursor = 0;
      }
      var idx = store.groups.indexOf(group);
      if (idx === -1) {
        // Replaced under us by a newer quality: carry on from where the
        // scan is, in whatever holds that time now.
        from = fedTo === null ? from : fedTo;
        group = null;
        if (store.find(from) === -1) return;
        // The new group starts at a key frame at or before `from`;
        // onFrame drops what was already seen.
        continue;
      }
      var next = store.groups[idx + 1] || null;
      if (configId !== group.config.id) {
        // Let the old quality's last frames out before reconfiguring.
        if (decoder && decoder.decodeQueueSize > 0) return;
        configure(group.config);
        return;
      }
      if (decoder.decodeQueueSize >= (starting() ? START_QUEUE : MAX_QUEUE)) return;
      if (cursor >= group.samples.length) {
        if (!next) return; // still downloading
        // A gap means the page has not downloaded what is between.
        if (next.start - group.end > 1 && next.start > want) return;
        group = next;
        cursor = 0;
        continue;
      }
      var s = group.samples[cursor];
      // Decode order is not display order; half a second is more than any
      // reordering, and the lead has it to spare.
      if (s.pts > want) return;
      cursor++;
      if (next && s.pts >= next.start) continue;
      try {
        decoder.decode(
          new Chunk({ type: s.key ? 'key' : 'delta', timestamp: Math.round(s.pts * 1e6), data: s.data })
        );
      } catch (e) {
        lose('decode ' + ((e && e.message) || e));
        return;
      }
      if (fedTo === null || s.pts > fedTo) fedTo = s.pts;
      if (decoder.decodeQueueSize > stats.maxQueue) stats.maxQueue = decoder.decodeQueueSize;
    }
  }

  function onSeek() {
    if (gone) return;
    restart(video.currentTime);
    pump();
  }
  // Paused before the first verdict's moment: nothing would lift the cover
  // until they play again. Judge the frame they stopped on.
  function onPause() {
    if (gone || video.seeking || video.ended || opened || !o.unseen || !o.unseen()) return;
    jumped(video.currentTime);
    pump();
  }
  function onLoad() {
    // Another stream on the same element: the caller attaches afresh.
    lose('new stream');
  }

  var listeners = [
    ['seeking', onSeek],
    ['pause', onPause],
    ['loadstart', onLoad],
    ['emptied', onLoad],
  ];
  for (var li = 0; li < listeners.length; li++) video.addEventListener(listeners[li][0], listeners[li][1]);
  entry.onData = pump;
  timer = setInterval(pump, PUMP_MS);
  pump();

  function detach() {
    if (gone) return;
    gone = true;
    clearInterval(timer);
    for (var i = 0; i < listeners.length; i++) video.removeEventListener(listeners[i][0], listeners[i][1]);
    if (entry.onData === pump) entry.onData = null;
    dropDecoder();
    closeFrame(latest);
    latest = null;
    closeFrame(held);
    held = null;
    var w = waiters;
    waiters = [];
    for (var j = 0; j < w.length; j++) w[j]();
  }

  // The newest scanned frame, as a bitmap the caller owns. Straight after
  // a seek there is none yet, so wait for it: judging the frame on screen
  // instead would key a verdict in the middle of the scan.
  // PAUSED, THE FRAME ON SCREEN IS JUDGED FIRST, off the <video> itself: the
  // playhead will not reach the first scanned verdict, and until it does the
  // picture stays covered (shotSeen). Playing it does, in START_LEAD_S, and a
  // pass spent on the frame a skip lands on only made the lasting lift wait
  // for one more (old Redmi: 6.1s p50, and the cover came back 4 times in 10).
  function mayOpen() {
    return !opened && video.paused && !video.seeking && video.readyState >= 2;
  }
  function requestVerdictFrame() {
    if (gone) return Promise.resolve(null);
    if (starting() && mayOpen()) {
      opened = true;
      return copies(video, video.currentTime);
    }
    if (!latest) {
      return new Promise(function (resolve) {
        var done = false;
        var go = function () {
          if (done) return;
          done = true;
          clearTimeout(giveUp);
          resolve(latest && !gone ? requestVerdictFrame() : null);
        };
        var giveUp = setTimeout(go, 1000);
        waiters.push(go);
      });
    }
    return copies(latest, latestAt);
  }
  function copies(src, t) {
    var both;
    var run = epoch;
    try {
      // Two copies: the pass consumes one, and the per-person crops that
      // follow it are cut from the other -- never from the <video>, which
      // is showing a frame from a second and a half earlier.
      both = Promise.all([createImageBitmap(src), createImageBitmap(src)]);
    } catch (e) {
      note('bitmap', e);
      return Promise.resolve(null);
    }
    return both.then(
      function (b) {
        if (gone || run !== epoch) {
          b[0].close();
          b[1].close();
          return null;
        }
        closeFrame(held);
        held = b[1];
        return { bitmap: b[0], mediaTime: t, atMs: now() };
      },
      function (e) {
        note('bitmap', e);
        return null;
      }
    );
  }

  return {
    ahead: true,
    // The <video> itself is on screen and wears its own cover; there is no
    // second surface to blur.
    cover: function () {},
    flush: function () {
      restart(video.currentTime);
    },
    detach: detach,
    /** The caller cannot use it here: the same way out as any other loss. */
    giveUp: lose,
    presentedMediaTime: function () {
      return gone ? null : video.currentTime;
    },
    newestMediaTime: function () {
      return latestAt;
    },
    /** How long until the newest scanned frame is on screen. */
    leadMs: function () {
      if (latestAt === null) return 0;
      return ((latestAt - video.currentTime) * 1000) / (video.playbackRate || 1);
    },
    /** Just (re)started, the frame it landed on is being judged, and the
     * scan is not yet far enough ahead for the next pass. */
    starting: function () {
      return starting() && !mayOpen();
    },
    requestVerdictFrame: requestVerdictFrame,
    /** What a re-crop of the last verdict frame must be cut from. */
    regionSource: function () {
      return held;
    },
    /** The scene gate's samples since the last call, oldest first:
     * [{t, luma, cut}], GATE_STEP_S apart, plus every frame that is a cut
     * by isSpike. That needs the frames after it, so the newest few wait
     * for the next call. Empty between readbacks unless `all`, which reads
     * now and ends on the newest frame: a pass is about to judge it, and a
     * cut just before it is told by the frames there are. */
    gateSamples: function (all) {
      var at = now();
      if (!slots.length || (!all && gateReadAt !== null && at - gateReadAt < GATE_READ_MS)) return [];
      gateReadAt = at;
      try {
        readSlots();
      } catch (e) {
        note('gate', e);
        return [];
      }
      var out = [];
      var steps = slots.map(function (s) {
        return s.step;
      });
      var end = slots.length - (all || LOOKAHEAD_CUTS !== 1 ? 0 : SPIKE_SIDE);
      for (var i = 0; i < end; i++) {
        if (gateT !== null && slots[i].t <= gateT) continue;
        if (slots[i].seen) continue;
        slots[i].seen = true;
        var last = all && i === slots.length - 1;
        var cut = LOOKAHEAD_CUTS === 1 && isSpike(steps, i);
        if (gateT !== null && !last && !cut && slots[i].t < gateT + GATE_STEP_S - 0.005) continue;
        gateT = slots[i].t;
        out.push({ t: gateT, luma: slots[i].luma, cut: cut });
      }
      return out;
    },
    /** The first frame of the new shot in (from, to], as delay-presenter. */
    locateCut: function (fromT, toT, minDelta) {
      try {
        var best = null;
        var bestDelta = typeof minDelta === 'number' ? minDelta : CUT_DELTA / 2;
        var prev = null;
        readSlots();
        for (var i = 0; i < slots.length; i++) {
          if (slots[i].t > toT + 1e-4) break;
          if (i + 1 < slots.length && slots[i + 1].t <= fromT) continue;
          var l = slots[i].luma;
          if (prev && slots[i].t > fromT) {
            var d = meanAbsDelta(prev, l);
            if (d >= bestDelta) {
              bestDelta = d;
              best = slots[i].t;
            }
          }
          prev = l;
        }
        return best;
      } catch (e) {
        note('locateCut', e);
        return null;
      }
    },
    canPaint: function () {
      return false;
    },
    paintPatches: function () {},
    stats: function () {
      return {
        mode: 'lookahead',
        decoded: stats.decoded,
        kept: stats.kept,
        resets: stats.resets,
        maxQueue: stats.maxQueue,
        reads: stats.reads,
        behindMs: stats.behindMs,
        leadMs: latestAt === null ? null : Math.round((latestAt - video.currentTime) * 1000),
        storeMb: Math.round(store.bytes() / 104857.6) / 10,
        errors: stats.errors.slice(),
      };
    },
  };
}
