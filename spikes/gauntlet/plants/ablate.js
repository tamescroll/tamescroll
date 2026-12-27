// MEASUREMENT ONLY. Switches off one cost of in-video blur at a time, from
// outside the bundle, so the frames a phone drops can be charged to a part.
// Plant with Page.addScriptToEvaluateOnNewDocument, ONE plant per process,
// after setting the arm in a first line:  window.__TS_ABLATE = "infer,gate";
//
//   infer  the engine answers at once with its last real reply per model
//          (after WARM real ones). Everything around it still runs.
//   read   the 256/224 model inputs are not drawn or read back.
//   gate   the look-ahead's 16x16 per-frame draws and readbacks are skipped.
//   patch  patches are placed but not painted.
//
// `infer` and `read` freeze verdicts, so these arms say nothing about
// accuracy. Counters: window.__TS_ABLATE_N, all zero means the arm is dead.
(function () {
  var on = {};
  String(window.__TS_ABLATE || "").split(",").forEach(function (k) { if (k) on[k] = 1; });
  var n = (window.__TS_ABLATE_N = { faked: 0, real: 0, inputs: 0, gate: 0 });
  var WARM = 6;

  if (on.infer) {
    var handlers = new WeakMap(); // port -> the bundle's onmessage
    var last = {}; // modelId -> { buf, seen }
    var asked = {}; // reqId -> modelId
    var P = MessagePort.prototype;
    var d = Object.getOwnPropertyDescriptor(P, "onmessage");
    Object.defineProperty(P, "onmessage", {
      configurable: true, enumerable: true,
      get: function () { return d.get.call(this); },
      set: function (fn) {
        if (typeof fn !== "function") { d.set.call(this, fn); return; }
        handlers.set(this, fn);
        d.set.call(this, function (e) {
          if (e.data instanceof ArrayBuffer && e.data.byteLength >= 16) {
            var v = new DataView(e.data);
            var m = asked[v.getUint32(0, true)];
            delete asked[v.getUint32(0, true)];
            if (m && v.getUint32(4, true) === 0) {
              n.real++;
              last[m] = { buf: e.data.slice(0), seen: (last[m] ? last[m].seen : 0) + 1 };
            }
          }
          return fn.call(this, e);
        });
      }
    });
    var post = P.postMessage;
    P.postMessage = function (msg) {
      var fn = handlers.get(this);
      if (fn && msg instanceof ArrayBuffer && msg.byteLength > 16) {
        var v = new DataView(msg);
        var id = v.getUint32(0, true);
        var m = v.getUint32(4, true);
        var kept = last[m];
        if (kept && kept.seen >= WARM) {
          var out = kept.buf.slice(0);
          new DataView(out).setUint32(0, id, true);
          n.faked++;
          var port = this;
          setTimeout(function () { fn.call(port, { data: out }); }, 0);
          return;
        }
        asked[id] = m;
      }
      return post.apply(this, arguments);
    };
  }

  function side(c) { return c && c.width === c.height ? c.width : 0; }
  [window.CanvasRenderingContext2D, window.OffscreenCanvasRenderingContext2D].forEach(function (C) {
    if (!C || !(on.read || on.gate)) return;
    var draw = C.prototype.drawImage;
    var read = C.prototype.getImageData;
    // The model inputs are the only 256 and 224 squares the page draws; the
    // gate's atlas is also 256 but is drawn and read 16x16 at a time.
    function skip(ctx, w, h) {
      if (on.gate && w === 16 && h === 16) { n.gate++; return true; }
      var s = side(ctx.canvas);
      if (on.read && (s === 256 || s === 224) && !(w === 16 && h === 16) &&
          (!on.infer || n.faked > 0)) { n.inputs++; return true; }
      return false;
    }
    C.prototype.drawImage = function () {
      var a = arguments;
      var w = a.length === 9 ? a[7] : a[3];
      var h = a.length === 9 ? a[8] : a[4];
      if (skip(this, w, h)) return;
      return draw.apply(this, a);
    };
    C.prototype.getImageData = function (x, y, w, h) {
      if (skip(this, w, h)) return new ImageData(w, h);
      return read.apply(this, arguments);
    };
  });

  if (on.patch) {
    var css = function () {
      var s = document.createElement("style");
      s.textContent = ".ts-gaze-vregion-clip > * { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; visibility: hidden !important; }";
      (document.head || document.documentElement).appendChild(s);
    };
    if (document.documentElement) css();
    else document.addEventListener("readystatechange", css, { once: true });
  }
})();
