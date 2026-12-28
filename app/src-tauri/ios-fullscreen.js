// FULL SCREEN ON IPHONE (ZV ask 2026-12-28).
//
// WebKit on iPhone gives a page no Fullscreen API, so YouTube's button
// falls back to video.webkitEnterFullscreen(): Apple's own player, on top
// of the app. That player stays upright while the phone's rotation lock is
// on, and nothing of the page is drawn over it, so the touch lock's
// padlock (kid-controls.js) and the in-video blur were both missing.
//
// So the app does the full screen itself. This gives YouTube the standard
// Fullscreen API: the element it asks for fills the page, and the app
// (TsWebkitPlugin.swift, "tsFullscreen") takes its bar and the status bar
// away and turns the screen on its side. The video stays in the page, with
// the padlock and the blur over it. Apple's player call lands here too, in
// case YouTube goes on using that one.
//
// WebKit's own switch (isElementFullscreenEnabled) is not used: it moves
// the web view out of the app's layout and adds a swipe down that leaves
// full screen, which a small child finds in seconds.
//
// iPhone only, YouTube only. Built in, never sent over the air.
(function () {
  if (window.__TS_FS__ || window.top !== window) return;
  if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;
  var bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.tsFullscreen;
  if (!bridge) return;

  var PLAYER = "#player-container-id";
  var STYLE_ID = "ts-fs-style";
  // The home pill sits one below this, so it goes under the video.
  var CSS =
    "html[data-ts-fs]{overflow:hidden !important;background:#000 !important;}" +
    "[data-ts-fs-fill]{position:fixed !important;inset:0 !important;width:100% !important;" +
    "height:100% !important;max-width:none !important;max-height:none !important;" +
    "min-width:0 !important;min-height:0 !important;margin:0 !important;padding:0 !important;" +
    "transform:none !important;border-radius:0 !important;background:#000 !important;" +
    "touch-action:none !important;z-index:2147483647 !important;}" +
    "[data-ts-fs-fill] #player,[data-ts-fs-fill] #movie_player{position:absolute !important;" +
    "inset:0 !important;width:100% !important;height:100% !important;max-height:none !important;" +
    "margin:0 !important;padding:0 !important;}" +
    "video[data-ts-fs-fill]{object-fit:contain !important;}";

  var current = null; // the element the page believes is full screen
  var fill = null; // the element that covers the screen
  var scroll = 0;
  var watchdog = null;
  var state = (window.__TS_FS__ = { via: "", on: false });

  function native(on, landscape) {
    try { bridge.postMessage({ on: !!on, landscape: !!landscape }); } catch (e) {}
  }
  function playerPage() {
    return /^\/(watch|shorts|live|embed)(\/|$)/.test(location.pathname || "");
  }
  function announce(el) {
    var target = el && el.isConnected ? el : document;
    target.dispatchEvent(new Event("fullscreenchange", { bubbles: true, composed: true }));
  }
  // YouTube sizes the picture from its own script on a resize. The turn
  // takes a moment, so say it again once the screen has settled.
  function resized() {
    [0, 350, 900].forEach(function (ms) {
      setTimeout(function () { window.dispatchEvent(new Event("resize")); }, ms);
    });
  }

  function enter(el, via) {
    if (current === el) return;
    if (current) leave();
    if (!document.getElementById(STYLE_ID)) {
      var s = document.createElement("style");
      s.id = STYLE_ID;
      s.textContent = CSS;
      (document.head || document.documentElement).appendChild(s);
    }
    var root = el === document.documentElement || el === document.body;
    current = el;
    fill = root || el.querySelector(PLAYER) ? document.querySelector(PLAYER) : el;
    scroll = window.scrollY || 0;
    document.documentElement.setAttribute("data-ts-fs", "");
    if (fill) fill.setAttribute("data-ts-fs-fill", "");
    var v = el.tagName === "VIDEO" ? el : el.querySelector("video");
    // An upright video fills an upright screen.
    native(true, !(v && v.videoHeight > v.videoWidth));
    state.via = via;
    state.on = true;
    watchdog = setInterval(function () {
      if (!current || !current.isConnected || (fill && !fill.isConnected) || !playerPage()) leave();
    }, 500);
    announce(el);
    resized();
  }

  function leave() {
    if (!current) return;
    var el = current;
    clearInterval(watchdog);
    document.documentElement.removeAttribute("data-ts-fs");
    if (fill) fill.removeAttribute("data-ts-fs-fill");
    current = fill = null;
    state.on = false;
    native(false, false);
    announce(el);
    resized();
    var y = scroll;
    if (playerPage()) setTimeout(function () { window.scrollTo(0, y); }, 400);
  }

  function define(proto, name, desc) {
    desc.configurable = true;
    try { Object.defineProperty(proto, name, desc); } catch (e) {}
  }
  define(Element.prototype, "requestFullscreen", {
    writable: true,
    value: function () {
      if (!this.isConnected) return Promise.reject(new TypeError("Element is not connected"));
      // On an iPhone YouTube's button always asks for the bare <video>, to
      // go in and to come out (measured 2026-12-28). Nothing can be drawn
      // inside a <video>, so the player around it goes full screen, and
      // the second ask leaves.
      var box = this.tagName === "VIDEO" && this.closest(PLAYER);
      if (box && current === box) leave();
      else enter(box || this, "element");
      return Promise.resolve();
    },
  });
  define(Document.prototype, "exitFullscreen", {
    writable: true,
    value: function () {
      if (!current) return Promise.reject(new TypeError("Not in full screen"));
      leave();
      return Promise.resolve();
    },
  });
  define(Document.prototype, "fullscreenElement", { get: function () { return current; } });
  // YouTube looks for this name before it listens for the event; without
  // it the button goes on saying "Enter full screen".
  if (!("onfullscreenchange" in document)) {
    define(Document.prototype, "onfullscreenchange", { writable: true, value: null });
  }
  define(Document.prototype, "fullscreenEnabled", { get: function () { return true; } });

  // Apple's player. The page never learns the video went full screen this
  // way, so its button asks to enter again: that second ask is the exit.
  // (Not when the page went in by the standard way and asks for both.)
  function fromVideo(v) {
    if (current) {
      if (state.via === "video") leave();
      return;
    }
    enter(v.closest(PLAYER) || v.closest(".html5-video-player") || v, "video");
  }
  var V = window.HTMLVideoElement && HTMLVideoElement.prototype;
  if (V) {
    ["webkitEnterFullscreen", "webkitEnterFullScreen"].forEach(function (n) {
      define(V, n, { writable: true, value: function () { fromVideo(this); } });
    });
    ["webkitExitFullscreen", "webkitExitFullScreen"].forEach(function (n) {
      define(V, n, { writable: true, value: leave });
    });
    var setMode = V.webkitSetPresentationMode;
    if (typeof setMode === "function") {
      define(V, "webkitSetPresentationMode", {
        writable: true,
        value: function (mode) {
          if (mode === "fullscreen") return fromVideo(this);
          if (mode === "inline" && current) return leave();
          return setMode.apply(this, arguments);
        },
      });
    }
  }
})();
