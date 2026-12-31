// WHO JUDGES THE THUMBNAILS (2026-12-26, "optimize the blur for older
// mobiles").
//
// Android has had a native TFLite engine since 1093 and the player used
// it, but every thumbnail still went to the WebGL worker. On the old
// Redmi that is 922ms a verdict against 255 -- and m.youtube navigations
// are hard, so the worker also reloaded and recompiled four models on
// every page, while the native engine lives in the app's process and is
// compiled once.
//
// This is the object init-entry holds as `gazeWorker`. It speaks the
// worker client's interface and picks per image:
//
//   * the native engine, once it says it carries all three image models
//     (faces, gender, NSFW) and while NATIVE_IMAGES and NATIVE_INFER are
//     on;
//   * otherwise the WebGL worker, exactly as before.
//
// The worker is started at boot unless the engine is already warm (the
// document-start script asked Kotlin), retired once the engine has taken
// over and nothing is in flight -- it holds a second copy of every model
// on the same GPU -- and started again if the engine dies. Player calls
// that fall back from the engine land here and go to the worker too.
//
// FAIL CLOSED: every gap (no engine yet, no worker yet, an engine that
// died mid-image) is a not-ready or a rejection, and an unjudged image
// is a covered one.
import { createNativeImageEngine } from './native-images.mjs';

// How long a warm engine may take to answer hello before the worker is
// started after all.
export var WARM_GRACE_MS = 1500;
// The same for an engine still loading from its cached kernels.
export var SOON_GRACE_MS = 4000;
// Nothing in flight for this long and the worker is retired.
export var RETIRE_IDLE_MS = 3000;

/**
 * How near is the native engine, when the bundle arrives? Asked here and
 * not only at document start: on the first page of a session the prestart
 * does not know the blur mode yet and leaves before it asks (old Redmi,
 * 2026-12-26: a worker started beside a loaded engine on 17 of 17 cold
 * launches). A worker that is already running is used, not raced.
 */
export function warmth(win) {
  try {
    if (win.__TS_GAZE_PREWORKER) return 0;
    if (win.__TS_NATIVE_WARM) return win.__TS_NATIVE_WARM;
    var b = win.TsNativePort;
    if (!b || !/(^|\.)youtube\.com$/.test(win.location.hostname)) return 0;
    if (b.imagesReady && b.imagesReady()) return 1;
    return b.imagesSoon && b.imagesSoon() ? 2 : 0;
  } catch (e) {
    return 0;
  }
}

/**
 * opts:
 *   client()          the native client or null, read on every call
 *   allowed()         NATIVE_IMAGES / NATIVE_INFER, read on every call
 *   startWorker(cb)   builds a worker client with that onEvent
 *   onEvent(ev)       worker-client events, plus {type:'native-images'}
 *   warm              1 when the engine was already loaded at document
 *                     start, 2 when it was loading from cached kernels;
 *                     either way no worker was prestarted
 */
export function createImageRouter(opts) {
  var o = opts || {};
  var onEvent = typeof o.onEvent === 'function' ? o.onEvent : function () {};
  var later = o.setTimeout || setTimeout;
  var worker = null;
  var workerGen = 0;
  var inFlight = 0;
  var engine = null;
  var engineClient = null;
  var terminated = false;
  var retireTimer = false;
  // While true nobody has started a worker yet on purpose.
  var waiting = !!o.warm;
  var stats = { native: 0, worker: 0, starts: 0, retired: 0 };

  function emit(ev) {
    try {
      onEvent(ev);
    } catch (e) {
      /* a listener that throws must not stop the images */
    }
  }

  function native() {
    try {
      var c = o.client();
      if (!c || c.dead() || !o.allowed() || !c.genderReady() || !c.hasNsfw()) return null;
      if (engineClient !== c) {
        engineClient = c;
        engine = createNativeImageEngine(c);
      }
      return engine;
    } catch (e) {
      return null;
    }
  }

  function ensureWorker() {
    if (worker || terminated) return;
    waiting = false;
    var gen = ++workerGen;
    stats.starts++;
    var made = o.startWorker(function (ev) {
      // A retired worker's goodbye is not news.
      if (gen !== workerGen) return;
      // A worker that dies while the engine is judging costs nothing;
      // `worker.dead()` still answers for it if the engine goes too.
      if (ev && ev.type === 'dead' && native()) return;
      emit(ev);
    });
    if (gen === workerGen) worker = made;
  }

  // Every question init-entry asks passes through here, so a worker that
  // is needed again (engine gone, dial switched off) is started by the
  // next question rather than by a second state machine.
  function live() {
    if (native()) return worker;
    if (!worker && !waiting) ensureWorker();
    return worker;
  }

  function track(p) {
    inFlight++;
    var done = function () {
      inFlight--;
      scheduleRetire();
    };
    p.then(done, done);
    return p;
  }

  function scheduleRetire() {
    if (retireTimer || !worker || !native()) return;
    retireTimer = true;
    later(function () {
      retireTimer = false;
      if (!worker || !native()) return;
      if (inFlight > 0) {
        scheduleRetire();
        return;
      }
      var w = worker;
      worker = null;
      workerGen++;
      stats.retired++;
      try {
        w.terminate();
      } catch (e) {
        /* already gone */
      }
    }, RETIRE_IDLE_MS);
  }

  function viaWorker(name) {
    return function () {
      var w = live();
      if (!w || w.dead()) return Promise.reject(new Error('worker not ready'));
      return track(w[name].apply(w, arguments));
    };
  }

  function closeQuietly(bmp) {
    try {
      bmp.close();
    } catch (e) {
      /* already closed */
    }
  }

  if (waiting) {
    later(function () {
      if (waiting && !native()) ensureWorker();
      waiting = false;
    }, o.warm === 2 ? SOON_GRACE_MS : WARM_GRACE_MS);
  } else {
    ensureWorker();
  }

  return {
    /** init-entry calls this when the native client reports ready. */
    nativeReady: function () {
      if (terminated || !native()) return;
      waiting = false;
      emit({ type: 'native-images' });
      scheduleRetire();
    },
    /** ... and this when it dies: images go back to a worker at once. */
    nativeDead: function () {
      waiting = false;
      if (!terminated) live();
    },
    stats: function () {
      return { native: stats.native, worker: stats.worker, starts: stats.starts, retired: stats.retired };
    },
    ready: function () {
      if (native()) return true;
      var w = live();
      return !!w && w.ready();
    },
    settled: function () {
      if (native()) return true;
      var w = live();
      return !!w && w.settled();
    },
    genderLoaded: function () {
      if (native()) return true;
      var w = live();
      return !!w && w.genderLoaded();
    },
    genderReady: function () {
      var w = live();
      return !!w && w.genderReady();
    },
    askGender: function () {
      if (native()) return;
      var w = live();
      if (w) w.askGender();
    },
    dead: function () {
      if (terminated) return true;
      if (native()) return false;
      var w = live();
      return w ? w.dead() : false;
    },
    classifyImage: function (bmp, req) {
      var n = native();
      if (n) {
        stats.native++;
        return n.classifyImage(bmp, req);
      }
      var w = live();
      if (!w || w.dead()) {
        closeQuietly(bmp);
        return Promise.reject(new Error('worker not ready'));
      }
      stats.worker++;
      return track(w.classifyImage(bmp, req));
    },
    /** What the page's own thread spent drawing for the engine. */
    pageMs: function () {
      return native() && engineClient.drawMs ? engineClient.drawMs() : 0;
    },
    // --- the player's fallback, always the worker ----------------------
    backend: function () {
      var w = live();
      return w ? w.backend() : null;
    },
    preloadPerson: function () {
      var w = live();
      return w ? w.preloadPerson() : false;
    },
    askedPerson: function () {
      return worker ? worker.askedPerson() : null;
    },
    personFailed: function () {
      return worker ? worker.personFailed() : false;
    },
    waitMs: function () {
      return worker ? worker.waitMs() : 0;
    },
    videoFrame: viaWorker('videoFrame'),
    cropFaces: viaWorker('cropFaces'),
    cropGender: viaWorker('cropGender'),
    genderOnce: viaWorker('genderOnce'),
    releaseCrop: function (cid) {
      if (worker) worker.releaseCrop(cid);
    },
    terminate: function () {
      terminated = true;
      workerGen++;
      if (worker) worker.terminate();
      worker = null;
    },
  };
}
