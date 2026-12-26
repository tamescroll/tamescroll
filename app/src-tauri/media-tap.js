// THE LOOK-AHEAD'S INPUT, at document start (lib.rs media_tap_script).
//
// Keeps a copy of the VIDEO bytes the page hands its own SourceBuffers, so
// the gaze bundle can decode them a moment before they are shown
// (app/gaze/src/lookahead.mjs). It must run before the player opens its
// first buffer; the bundle arrives later and takes everything so far.
//
// Read-only: every wrapped call goes through first, with its own
// arguments, and its result or error is the page's. Nothing is fetched,
// delayed or changed. Off unless in-video blur AND look-ahead are on: the
// bundle leaves that answer in sessionStorage for the next page, and the
// tuning payload answers for the first one.
(function () {
  try {
    if (window.top !== window) return;
    if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;
    var MS = window.MediaSource;
    var SB = window.SourceBuffer;
    if (!MS || !SB || typeof SB.prototype.appendBuffer !== "function" || typeof VideoDecoder !== "function") return;
    var CAP = 16 * 1024 * 1024;
    var recs = new WeakMap();
    var urls = [];
    var sink = null;
    var off = false;
    function wanted() {
      if (sink) return true;
      if (off) return false;
      try {
        var h = sessionStorage.getItem("tsLookahead");
        if (h !== null) return h === "1";
      } catch (e) {}
      try {
        var t = window.__TS_GAZE_TUNING__;
        if (typeof t === "string") t = JSON.parse(t);
        return !!t && t.PLAYER_VIDEO_BLUR === 1 && t.LOOKAHEAD === 1;
      } catch (e) { return false; }
    }
    function tell(rec, ev) {
      if (rec.dead) return;
      if (sink) { sink(rec, ev); return; }
      rec.log.push(ev);
      rec.bytes += ev.data ? ev.data.length : 0;
      // Nobody came for it: stop copying rather than hold the stream.
      if (rec.bytes > CAP) { rec.log = []; rec.dead = true; }
    }
    function drop() { sink = null; off = true; recs = new WeakMap(); live = []; }
    var live = [];
    var add = MS.prototype.addSourceBuffer;
    MS.prototype.addSourceBuffer = function (type) {
      var sb = add.apply(this, arguments);
      try {
        if (/^video\//i.test(String(type)) && wanted()) {
          var rec = { source: this, buffer: sb, type: String(type), log: [], bytes: 0, dead: false };
          recs.set(sb, rec);
          if (!sink) live.push(rec);
          if (live.length > 4) live.shift();
          tell(rec, { kind: "open", type: rec.type });
        }
      } catch (e) {}
      return sb;
    };
    var append = SB.prototype.appendBuffer;
    SB.prototype.appendBuffer = function (data) {
      var rec = recs.get(this);
      var copy = null;
      var at = 0;
      if (rec && !rec.dead) {
        try {
          at = this.timestampOffset || 0;
          copy = data instanceof ArrayBuffer
            ? new Uint8Array(data.slice(0))
            : new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
        } catch (e) { rec.dead = true; }
      }
      var out = append.apply(this, arguments);
      // Only bytes the buffer accepted: a refused append threw above.
      if (copy) { try { tell(rec, { kind: "append", data: copy, offset: at }); } catch (e) {} }
      return out;
    };
    ["abort", "changeType"].forEach(function (name) {
      var orig = SB.prototype[name];
      if (typeof orig !== "function") return;
      SB.prototype[name] = function (type) {
        var out = orig.apply(this, arguments);
        try {
          var rec = recs.get(this);
          if (rec) tell(rec, name === "abort" ? { kind: "abort" } : { kind: "open", type: String(type) });
        } catch (e) {}
        return out;
      };
    });
    var make = URL.createObjectURL;
    URL.createObjectURL = function (o) {
      var u = make.apply(this, arguments);
      // The last few only: holding a MediaSource holds its buffers.
      try { if (o instanceof MS) { urls.push([u, o]); if (urls.length > 4) urls.shift(); } } catch (e) {}
      return u;
    };
    // One door, once, like the native port: the bundle's.
    Object.defineProperty(window, "__TS_TAKE_MEDIA_TAP", {
      value: function () {
        window.__TS_MEDIA_TAP_TAKEN = true;
        var door = {
          /** Which MediaSource a <video> is playing, or null. */
          sourceOf: function (video) {
            var u = video.currentSrc || video.src;
            for (var i = urls.length - 1; i >= 0; i--) if (urls[i][0] === u) return urls[i][1];
            return video.srcObject || null;
          },
          /** Hear every event from here on, everything kept so far first. */
          listen: function (fn) {
            var seen = live;
            live = [];
            sink = fn;
            seen.forEach(function (rec) {
              var log = rec.log;
              rec.log = [];
              log.forEach(function (ev) { fn(rec, ev); });
            });
          },
          stop: drop
        };
        Object.defineProperty(window, "__TS_TAKE_MEDIA_TAP", { value: function () { return null; } });
        return door;
      },
      writable: false, configurable: true, enumerable: false
    });
  } catch (e) {}
})();
