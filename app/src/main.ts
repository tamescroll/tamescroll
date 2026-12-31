import { invoke } from "@tauri-apps/api/core";
import * as kids from "./kids";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/spectral/400.css";
import "@fontsource/spectral/500.css";
import "./styles.css";
import PROFILES from "./profiles.json";

type Platform = {
  id: string;
  name: string;
  url: string;
  tint: string;
  ready: boolean;
};

// ---------- views ----------

const views = {
  launcher: document.querySelector<HTMLElement>("#view-launcher")!,
  settings: document.querySelector<HTMLElement>("#view-settings")!,
  onboard: document.querySelector<HTMLElement>("#view-onboard")!,
  links: document.querySelector<HTMLElement>("#view-links")!,
  library: document.querySelector<HTMLElement>("#view-library")!,
  kids: document.querySelector<HTMLElement>("#view-kids")!,
};

// Set by the update section: raises the update prompt once the
// launcher is on screen (#55).
let onLauncherShown: () => void = () => {};

const menuSheet = document.querySelector<HTMLElement>("#menu-sheet")!;

function showView(name: keyof typeof views) {
  (Object.keys(views) as (keyof typeof views)[]).forEach((k) => {
    views[k].hidden = k !== name;
  });
  menuSheet.hidden = true;
  window.scrollTo(0, 0);
  if (name === "launcher") {
    onLauncherShown();
    // Back home, a parent's turn is over; the time left is asked afresh.
    if (kids.kidsOn()) void kids.lockKids().then(kids.refreshKids).then(renderGreeting);
  }
}

const tiles = document.querySelector<HTMLElement>("#tiles")!;
const status = document.querySelector<HTMLElement>("#status")!;
const blurToggle = document.querySelector<HTMLElement>("#blur-toggle")!;
const blurCaption = document.querySelector<HTMLElement>("#blur-caption")!;
const bringBack = document.querySelector<HTMLElement>("#bring-back")!;
const strengthRow = document.querySelector<HTMLElement>("#blur-strength-row")!;
const strengthToggle = document.querySelector<HTMLElement>("#blur-strength")!;

// Design tints (board 1A): muted warm letter glyphs, never platform
// brand colors. Falls back to the Rust-side tint for new platforms.
const DESIGN_TINTS: Record<string, string> = {
  youtube: "var(--tint-yt)",
  reddit: "var(--tint-rd)",
  x: "var(--tint-x)",
  instagram: "var(--tint-ig)",
  tiktok: "var(--tint-tt)",
};

// ---------- gaze mode / strength / gender (Rust-mirrored) ----------

type GazeMode = "off" | "blur" | "smart";
const BLUR_KEY = "tamescroll.blur";

function migrate(raw: string | null): GazeMode {
  if (raw === "off" || raw === "blur" || raw === "smart") return raw;
  if (raw === "1") return "blur";
  return "off"; // "0", absent, or unrecognised
}

localStorage.setItem(BLUR_KEY, migrate(localStorage.getItem(BLUR_KEY)));

function getMode(): GazeMode {
  return migrate(localStorage.getItem(BLUR_KEY));
}

function setMode(value: GazeMode) {
  localStorage.setItem(BLUR_KEY, value);
  // Mirror into Rust: Android's single webview reads the mode from
  // there on every platform page load (the launcher's localStorage is
  // origin-locked and unreadable from platform pages).
  void invoke("set_gaze_mode", { mode: value }).catch(() => {});
  renderBlurToggle();
}

const STRENGTH_KEY = "tamescroll.blurpx";
const STRENGTHS = [8, 16, 28] as const;

function getStrength(): number {
  const px = Number(localStorage.getItem(STRENGTH_KEY));
  return (STRENGTHS as readonly number[]).includes(px) ? px : 16;
}

function setStrength(px: number) {
  localStorage.setItem(STRENGTH_KEY, String(px));
  void invoke("set_blur_strength", { px }).catch(() => {});
  renderBlurToggle();
}

const GENDER_KEY = "tamescroll.gender";
type UserGender = "man" | "woman" | "unset";

function getGender(): UserGender {
  const g = localStorage.getItem(GENDER_KEY);
  return g === "man" || g === "woman" ? g : "unset";
}

function setGender(g: UserGender) {
  localStorage.setItem(GENDER_KEY, g);
  void invoke("set_user_gender", { gender: g }).catch(() => {});
  renderBlurToggle();
}

// What to blur (his 2026-10-27): the one question the user answers,
// asked as the store-approved apps ask it. Each answer is a stored
// mode + gender pair, so coverage is exactly what Smart gave before:
// "women" is Smart for a man, "men" is Smart for a woman. Smart with
// no gender (an older first-run skip, or Settings' old "Not set") has
// no answer of its own and keeps covering every face until changed.
type BlurChoice = "all" | "women" | "men" | "none";

function getChoice(): BlurChoice | null {
  const mode = getMode();
  if (mode === "blur") return "all";
  if (mode === "off") return "none";
  const g = getGender();
  return g === "man" ? "women" : g === "woman" ? "men" : null;
}

function setChoice(c: BlurChoice) {
  if (c === "women") setGender("man");
  if (c === "men") setGender("woman");
  setMode(c === "all" ? "blur" : c === "none" ? "off" : "smart");
}

const CAPTIONS: Record<BlurChoice, string> = {
  all: "Both ticked: every picture and preview is blurred.",
  women: "Blurs women in pictures and previews. Faces it can't place stay covered.",
  men: "Blurs men in pictures and previews. Faces it can't place stay covered.",
  none: "Nothing ticked: nothing is blurred.",
};

// A segmented control's thumb slides under the chosen option (2026-11-20).
// Measured from the button itself, so it fits any label length and the
// hidden Blur tab on iPhone; a control not on screen yet is skipped and
// placed again when it shows.
function placeThumb(seg: Element | null) {
  if (!seg) return;
  const thumb = seg.querySelector<HTMLElement>(".seg-thumb");
  const on = seg.querySelector<HTMLElement>(".seg-opt.active");
  if (!thumb) return;
  if (!on || !on.offsetWidth) {
    thumb.style.opacity = on ? thumb.style.opacity : "0";
    return;
  }
  thumb.style.opacity = "1";
  thumb.style.width = `${on.offsetWidth}px`;
  thumb.style.transform = `translateX(${on.offsetLeft}px)`;
}
function placeAllThumbs() {
  document.querySelectorAll(".seg").forEach(placeThumb);
}
window.addEventListener("resize", placeAllThumbs);

// The still at the top of Settings -> Blur shows the answer and the
// strength, the way the tutorial's still shows the answer.
const blurHero = document.querySelector<HTMLElement>("#blur-hero");
const HERO_BLUR: Record<number, string> = { 8: "5px", 16: "9px", 28: "14px" };

function renderBlurToggle() {
  const mode = getMode();
  const choice = getChoice();
  if (blurHero) {
    // Smart with no gender (an old skip) still covers every face.
    blurHero.dataset.show = choice ?? "all";
    blurHero.style.setProperty("--bpx", HERO_BLUR[getStrength()] ?? "9px");
  }
  // Two ticks (his 2026-11-20): Women, Men. Both is everyone, neither is
  // nobody, so the four stored answers map onto two boxes.
  blurToggle.querySelectorAll<HTMLButtonElement>("[data-value]").forEach((btn) => {
    const active = choice === "all" || btn.dataset.value === choice;
    btn.classList.toggle("active", active);
    btn.classList.toggle("chosen", active);
    btn.classList.toggle("on", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  // The watch player is not blurred (his 2026-10-27 ruling, gaze
  // PLAYER_VIDEO_BLUR); the pane's own line says so.
  blurCaption.textContent = choice
    ? CAPTIONS[choice]
    : "Every face is blurred until you choose. Tick who to blur.";
  const px = getStrength();
  strengthRow.hidden = mode === "off";
  strengthToggle.querySelectorAll<HTMLButtonElement>(".seg-opt").forEach((btn) => {
    const active = Number(btn.dataset.value) === px;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", String(active));
  });
  placeThumb(strengthToggle);
}

blurToggle.querySelectorAll<HTMLButtonElement>("[data-value]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const c = getChoice();
    let women = c === "all" || c === "women";
    let men = c === "all" || c === "men";
    if (btn.dataset.value === "women") women = !women;
    else men = !men;
    setChoice(women && men ? "all" : women ? "women" : men ? "men" : "none");
  });
});
strengthToggle.querySelectorAll<HTMLButtonElement>(".seg-opt").forEach((btn) => {
  btn.addEventListener("click", () => setStrength(Number(btn.dataset.value)));
});

const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// iPhone: the home screen icon is a Shortcuts-app icon the person adds
// (ZV 2026-11-24: shortcuts only, no widget steps). The steps
// show in Settings -> Sites and once during the welcome screens.
if (IOS) {
  const tpl = document.querySelector<HTMLTemplateElement>("#ios-home-steps")!;
  document.querySelectorAll(".ios-home-steps").forEach((slot) => {
    slot.appendChild(tpl.content.cloneNode(true));
  });
  // Opens Apple's Shortcuts app on a new shortcut, where the person adds
  // our "Tame for YouTube" action and puts it on the home screen.
  document.querySelectorAll<HTMLButtonElement>(".ios-open-shortcuts").forEach((b) => {
    b.addEventListener("click", () => {
      const w = window as unknown as {
        webkit?: { messageHandlers?: { tsShortcuts?: { postMessage(m: string): void } } };
      };
      try { w.webkit?.messageHandlers?.tsShortcuts?.postMessage("create"); } catch { /* no Shortcuts bridge */ }
    });
  });
  document.querySelector<HTMLElement>("#ios-home-card")!.hidden = false;
}
const IOS_HOME_KEY = "ts.iosHomeNudge";
const nudge = document.querySelector<HTMLElement>("#ios-home-nudge")!;
function iosHomeDismissed(): boolean {
  try { return localStorage.getItem(IOS_HOME_KEY) === "off"; } catch { return false; }
}
function dismissIosHome() {
  try { localStorage.setItem(IOS_HOME_KEY, "off"); } catch { /* shown again next launch */ }
  nudge.hidden = true;
}
nudge.hidden = !IOS || iosHomeDismissed();
document.querySelector<HTMLButtonElement>("#ios-home-hide")!.addEventListener("click", dismissIosHome);
document.querySelector<HTMLButtonElement>("#ios-home-added")!.addEventListener("click", () => {
  dismissIosHome();
  const card = document.querySelector<HTMLElement>("#ios-home-card")!;
  card.querySelector<HTMLElement>(".row-sub")!.textContent = "Done. Tap it any time to open YouTube here.";
});
document.querySelector<HTMLButtonElement>("#ios-home-show")!.addEventListener("click", () => {
  settingsReturn = toLauncher;
  siteHere.textContent = "";
  showView("settings");
  showPane("bringback");
  document.querySelector<HTMLElement>("#ios-home-card")!.scrollIntoView({ block: "start" });
});

renderBlurToggle();
// Sync stored state into Rust at startup too, not just on change —
// otherwise a relaunch would leave Rust at defaults until first touch.
void invoke("set_gaze_mode", { mode: getMode() }).catch(() => {});
void invoke("set_blur_strength", { px: getStrength() }).catch(() => {});
void invoke("set_user_gender", { gender: getGender() }).catch(() => {});

// ---------- filter terms (Settings -> Filters) ----------

const TERMS_KEY = "tamescroll.terms";

function readTerms(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(TERMS_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((t) => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function writeTerms(terms: string[]) {
  localStorage.setItem(TERMS_KEY, JSON.stringify(terms));
  void invoke("set_user_terms", { terms }).catch(() => {});
  renderTermChips();
}

function renderTermChips() {
  const host = document.querySelector<HTMLElement>("#term-chips")!;
  host.textContent = "";
  const terms = readTerms();
  if (!terms.length) {
    const hint = document.createElement("p");
    hint.className = "section-hint";
    hint.style.textAlign = "left";
    hint.textContent = "No words added yet.";
    host.append(hint);
    return;
  }
  terms.forEach((term) => {
    const chip = document.createElement("span");
    chip.className = "chip";
    const label = document.createElement("span");
    label.textContent = term;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove ${term}`);
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      writeTerms(readTerms().filter((t) => t !== term));
    });
    chip.append(label, remove);
    host.append(chip);
  });
}

document.querySelector<HTMLFormElement>("#term-form")!.addEventListener("submit", (e) => {
  e.preventDefault();
  const input = document.querySelector<HTMLInputElement>("#term-input")!;
  const term = input.value.trim();
  if (!term) return;
  const terms = readTerms();
  if (!terms.includes(term)) writeTerms([...terms, term]);
  input.value = "";
});

renderTermChips();
void invoke("set_user_terms", { terms: readTerms() }).catch(() => {});

// ---------- rules refresh (Settings -> About) ----------
// Rules also refresh silently on launch + every 24h (Rust side); this
// button is the owner-visible "do it now" for when a platform breaks
// something and a fix just landed.

const refreshForm = document.querySelector<HTMLFormElement>("#rules-refresh-form")!;
const refreshBtn = document.querySelector<HTMLButtonElement>("#rules-refresh")!;
const refreshStatus = document.querySelector<HTMLElement>("#rules-refresh-status")!;

refreshForm.addEventListener("submit", (e) => {
  e.preventDefault();
  refreshBtn.disabled = true;
  refreshStatus.textContent = "Checking…";
  // The app's own screens are checked alongside (screens.rs); a newer
  // copy shows the next time the home page loads.
  const screens = invoke<string>("refresh_screens").catch(() => "");
  invoke<string>("refresh_rules")
    .then(async (msg) => {
      const newScreens = (await screens).startsWith("screens: updated");
      const rules = msg === "rules up to date" ? "Already up to date." : `${msg}. Reopen a site to apply.`;
      refreshStatus.textContent = newScreens
        ? `${msg === "rules up to date" ? "" : rules + " "}A newer version of these screens is ready. It shows the next time you go home.`
        : rules;
    })
    .catch(() => {
      refreshStatus.textContent = "Couldn't reach the update server. Current rules stay active.";
    })
    .finally(() => {
      refreshBtn.disabled = false;
    });
});

// ---------- app update (launch prompt + Settings -> About) ----------
// His 2026-11-07 (#55): "directly give the update prompt" when a build
// is released, instead of reopening the releases link or Play each time.
//
// Two sources, one offer:
//  - Sideload APK: the Rust check reads the signed manifest; "Update now"
//    is MainActivity's TsUpdater (hash-pinned download, then the system
//    installer, which always asks the user to confirm).
//  - Play build: no TsUpdater exists there. TsStoreUpdate asks Google
//    Play's In-App Updates API instead, and Play does the download.
// Either way the offer opens a sheet over the launcher on launch and
// fills the About card. "Later" snoozes that version for a day. Desktop
// (and any build with neither bridge) keeps the About card only.

type UpdateStatus = {
  available: boolean;
  versionCode: number;
  versionName: string;
  notes: string;
  apkUrl: string;
};

type StoreUpdate = {
  state: "available" | "none" | "error" | "downloading" | "downloaded" | "cancelled" | "failed";
  versionCode?: number;
  installed?: number; // this build's versionCode
  fromPlay?: boolean; // Play installed this copy (it only answers for those)
  percent?: number;
};

type Offer = { code: number; name: string; notes: string; via: "sideload" | "play" };

const updateCard = document.querySelector<HTMLElement>("#app-update-card")!;
const updateNotes = document.querySelector<HTMLElement>("#app-update-notes")!;
const updateTitle = document.querySelector<HTMLElement>("#app-update-title")!;
const updateBtn = document.querySelector<HTMLButtonElement>("#app-update-btn")!;
const updateStatus = document.querySelector<HTMLElement>("#app-update-status")!;
const updateSheet = document.querySelector<HTMLElement>("#update-sheet")!;
const sheetTitle = document.querySelector<HTMLElement>("#update-title")!;
const sheetNotes = document.querySelector<HTMLElement>("#update-sheet-notes")!;
const sheetNow = document.querySelector<HTMLButtonElement>("#update-now")!;
const sheetLater = document.querySelector<HTMLButtonElement>("#update-later")!;
const sheetStatus = document.querySelector<HTMLElement>("#update-sheet-status")!;

const tsWin = window as unknown as {
  TsUpdater?: { install: () => void };
  TsStoreUpdate?: { check: () => void; start: () => void; complete: () => void };
  __tsUpdateStatus?: (m: string) => void;
  __tsStoreUpdate?: (s: StoreUpdate) => void;
};
const hasInstaller = typeof tsWin.TsUpdater !== "undefined";
const hasStore = typeof tsWin.TsStoreUpdate !== "undefined";
const isAndroid = /Android/i.test(navigator.userAgent);

const SNOOZE_KEY = "tamescroll.updateSnooze";
const SNOOZE_MS = 24 * 60 * 60 * 1000;

let offer: Offer | null = null;
let manifest: UpdateStatus | null = null;
let playReady = false; // a flexible Play update has downloaded
let dismissed = false; // closed this session: do not raise it again
// Play build: Google's own update screen opens by itself once per launcher
// load (his 2026-11-12: "automatically the Play Store update thing comes
// up", like other apps). Backing out of it snoozes that version for 8h.
let playAutoTried = false;
const PLAY_CANCEL_SNOOZE_MS = 8 * 60 * 60 * 1000;

function snooze(code: number, ms: number) {
  try {
    localStorage.setItem(SNOOZE_KEY, JSON.stringify({ code, until: Date.now() + ms }));
  } catch {
    /* no storage: it simply asks again next launch */
  }
}

function snoozed(code: number): boolean {
  try {
    const s = JSON.parse(localStorage.getItem(SNOOZE_KEY) ?? "null") as { code: number; until: number } | null;
    return !!s && s.code === code && Date.now() < s.until;
  } catch {
    return false;
  }
}

function setUpdateStatus(m: string) {
  updateStatus.textContent = m;
  sheetStatus.textContent = m;
}

function closeSheet() {
  updateSheet.hidden = true;
  dismissed = true;
}

function maybeShowSheet() {
  if (!offer || dismissed || snoozed(offer.code)) return;
  // Only over the plain launcher: never over onboarding, settings, or a
  // link that is on its way to a site.
  if (views.launcher.hidden || !handoff.hidden) return;
  if (offer.via === "play" && !playReady) {
    // Play's own sheet instead of ours, and only once per load.
    if (playAutoTried || !tsWin.TsStoreUpdate) return;
    playAutoTried = true;
    setUpdateStatus("Opening Google Play…");
    tsWin.TsStoreUpdate.start();
    return;
  }
  updateSheet.hidden = false;
}

function describe(o: Offer): string {
  if (o.notes) return o.name ? `New in ${o.name}: ${o.notes}` : o.notes;
  return o.name ? `Version ${o.name} is ready to install.` : "A new version is ready to install.";
}

function present(o: Offer) {
  offer = o;
  sheetTitle.textContent = playReady ? "Update downloaded" : "An update is ready";
  sheetNotes.textContent = describe(o);
  sheetNow.textContent = playReady ? "Restart to finish" : "Update now";
  updateTitle.textContent = playReady ? "Update downloaded" : "An update is ready";
  updateNotes.textContent = describe(o);
  updateBtn.textContent = sheetNow.textContent;
  updateBtn.hidden = false;
  updateCard.hidden = false;
  maybeShowSheet();
}

function startUpdate() {
  if (!offer) {
    // Play build with nothing waiting: the button is "Check again".
    if (tsWin.TsStoreUpdate) {
      setUpdateStatus("Checking…");
      tsWin.TsStoreUpdate.check();
    }
    return;
  }
  if (offer.via === "sideload" && tsWin.TsUpdater) {
    setUpdateStatus("Checking…");
    sheetNow.disabled = true;
    updateBtn.disabled = true;
    tsWin.TsUpdater.install();
  } else if (offer.via === "play" && tsWin.TsStoreUpdate) {
    if (playReady) {
      setUpdateStatus("Restarting…");
      tsWin.TsStoreUpdate.complete();
    } else {
      setUpdateStatus("Opening Google Play…");
      tsWin.TsStoreUpdate.start();
    }
  }
}

sheetNow.addEventListener("click", startUpdate);
updateBtn.addEventListener("click", startUpdate);
sheetLater.addEventListener("click", () => {
  if (offer) snooze(offer.code, SNOOZE_MS);
  closeSheet();
});
document.querySelector<HTMLElement>("#update-scrim")!.addEventListener("click", closeSheet);

onLauncherShown = maybeShowSheet;

// Sideload progress (MainActivity UpdateBridge.report). Anything that is
// not a step forward gives the button back so the user can try again.
tsWin.__tsUpdateStatus = (m: string) => {
  setUpdateStatus(m);
  // "Starting install…" gives the button back too: the system installer
  // reports nothing if it is cancelled or refuses, so a retry must stay open.
  if (!/^Downloading/.test(m)) {
    sheetNow.disabled = false;
    updateBtn.disabled = false;
  }
};

// Play's answers (MainActivity StoreUpdateBridge).
tsWin.__tsStoreUpdate = (s: StoreUpdate) => {
  if (s.state === "available" || s.state === "downloaded") {
    playReady = s.state === "downloaded";
    const code = s.versionCode ?? offer?.code ?? 0;
    // The notes live in the sideload manifest; they describe this build
    // only when the codes match (play-build.sh ships the same code).
    const same = manifest && manifest.versionCode === code;
    present({
      code,
      name: same ? manifest!.versionName : code > 1000 ? `0.1.${code - 1000}` : "",
      notes: same ? manifest!.notes : "",
      via: "play",
    });
    if (playReady) setUpdateStatus("");
  } else if (s.state === "downloading") {
    setUpdateStatus(`Downloading update… ${s.percent ?? 0}%`);
    closeSheet();
  } else if (s.state === "cancelled") {
    if (offer) snooze(offer.code, PLAY_CANCEL_SNOOZE_MS);
    setUpdateStatus("Update not started. You can update any time from here.");
  } else if (s.state === "none" && !offer) {
    // Play says this is the newest build: say so in About, so "no prompt"
    // can be told apart from "the check never ran".
    const v = s.installed && s.installed > 1000 ? ` (0.1.${s.installed - 1000})` : "";
    // The card's title said "An update is ready" over this line (his report,
    // 2026-11-25): every state sets its own title now.
    updateTitle.textContent = "You're up to date";
    updateNotes.textContent = `You have the latest version${v} that Google Play offers you.`;
    updateBtn.textContent = "Check again";
    updateBtn.hidden = false;
    updateStatus.textContent = "";
    updateCard.hidden = false;
  } else if (s.state === "error" && !offer) {
    updateTitle.textContent = "Updates";
    updateNotes.textContent = s.fromPlay
      ? "Couldn't reach Google Play to check for updates."
      : "This copy wasn't installed from Google Play, so Play can't update it. Install Tame Scroll from the Play Store to get updates there.";
    updateBtn.textContent = "Check again";
    updateBtn.hidden = false;
    updateStatus.textContent = "";
    updateCard.hidden = false;
  } else if (s.state === "failed") {
    setUpdateStatus("The update didn't finish. Try again.");
  }
};

invoke<UpdateStatus>("app_update_check")
  .then((s) => {
    manifest = s;
    if (hasStore) {
      // Play decides whether there is an update; the manifest only
      // supplies the words. Re-present if Play already answered.
      if (offer?.via === "play") tsWin.__tsStoreUpdate?.({ state: playReady ? "downloaded" : "available", versionCode: offer.code });
      return;
    }
    // An Android build without the installer is a Play build, which must
    // never point at the releases page.
    if (!s.available || (isAndroid && !hasInstaller)) return;
    // iPhone updates come through TestFlight or the App Store, never the
    // Android download on the releases page.
    if (IOS) return;
    if (hasInstaller) {
      present({ code: s.versionCode, name: s.versionName, notes: s.notes, via: "sideload" });
    } else {
      // Desktop: no in-app install; the About card just says it exists.
      updateTitle.textContent = "An update is ready";
      updateNotes.textContent = describe({ code: s.versionCode, name: s.versionName, notes: s.notes, via: "sideload" });
      updateBtn.hidden = true;
      updateStatus.textContent = "Get the new build from the releases page.";
      updateCard.hidden = false;
    }
  })
  .catch(() => {
    /* offline / no manifest: stay hidden, never nag */
  });

if (hasStore) {
  try {
    tsWin.TsStoreUpdate!.check();
  } catch {
    /* Play unavailable: no prompt */
  }
}

// ---------- diagnostics (Settings -> About) ----------
// Owner ask 2026-08-28: "can't you implement a diagnostics feature in the
// app ... so you can always check the logs", then, choosing the shape
// himself, "or give me the control of reporting".
//
// So: the app collects, and HE sends. The platform pages write redacted
// reports to a local file (diag-report.mjs builds and gates them,
// MainActivity's TsDiag bridge stores them); this card shows what is
// there and offers the three things he can do with it. Nothing is
// uploaded, which is also why the About copy above still says there is
// no telemetry.
//
// Android-only: the bridge lives in the one WebView both the launcher
// and the platforms share. On desktop the card stays hidden -- reports
// are readable there over CDP, which is what this exists to replace.

type DiagLine = {
  t?: number;
  app?: { versionCode?: number };
  page?: { platform?: string; kind?: string };
  worker?: { backend?: string };
  images?: { n?: number; gapsP95?: number };
};

const diagCard = document.querySelector<HTMLElement>("#diag-card")!;
const diagSummary = document.querySelector<HTMLElement>("#diag-summary")!;
const diagStatus = document.querySelector<HTMLElement>("#diag-status")!;
const diagBridge = (window as unknown as {
  TsDiag?: { read: () => string; share: () => void; clear: () => void };
}).TsDiag;

function refreshDiag() {
  if (!diagBridge) return;
  let raw = "";
  try {
    raw = diagBridge.read();
  } catch {
    diagStatus.textContent = "Couldn't read the diagnostics file.";
    return;
  }
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (!lines.length) {
    diagSummary.textContent = "Nothing collected yet. Open a site and come back.";
    return;
  }
  // The last report is the one that explains whatever just annoyed him,
  // so it is the one summarised. The rest are in the file.
  let last: DiagLine = {};
  try {
    last = JSON.parse(lines[lines.length - 1]) as DiagLine;
  } catch {
    /* a truncated tail line is not worth failing the card over */
  }
  const bits = [`${lines.length} report${lines.length === 1 ? "" : "s"}`];
  if (last.app?.versionCode) bits.push(`build ${last.app.versionCode}`);
  if (last.page?.platform) bits.push(`${last.page.platform} ${last.page.kind ?? ""}`.trim());
  if (last.worker?.backend) bits.push(`worker ${last.worker.backend}`);
  if (typeof last.images?.gapsP95 === "number") bits.push(`slowest gap ${last.images.gapsP95}ms`);
  diagSummary.textContent = bits.join(" · ");
}

if (diagBridge) {
  diagCard.hidden = false;
  refreshDiag();
  document.querySelector<HTMLButtonElement>("#diag-share")!.addEventListener("click", () => {
    diagStatus.textContent = "";
    try {
      diagBridge.share();
    } catch {
      diagStatus.textContent = "No app to share with.";
    }
  });
  document.querySelector<HTMLButtonElement>("#diag-copy")!.addEventListener("click", () => {
    try {
      const text = diagBridge.read();
      if (!text) {
        diagStatus.textContent = "Nothing to copy yet.";
        return;
      }
      navigator.clipboard.writeText(text).then(
        () => {
          diagStatus.textContent = "Copied.";
        },
        () => {
          diagStatus.textContent = "Clipboard refused. Use Share instead.";
        },
      );
    } catch {
      diagStatus.textContent = "Couldn't read the diagnostics file.";
    }
  });
  document.querySelector<HTMLButtonElement>("#diag-clear")!.addEventListener("click", () => {
    try {
      diagBridge.clear();
    } catch {
      /* a failed delete leaves the file, which the next read will show */
    }
    diagStatus.textContent = "Cleared.";
    refreshDiag();
  });
}

// ---------- bring back (surfaces) ----------

type SurfaceInfo = { id: string; label: string; default_shown: boolean };

const SHOWN_KEY = "tamescroll.shown";

// THE MAP IS MIRRORED NATIVELY (#50). WebView localStorage reaches disk
// lazily: measured on the emulator, a setting flipped and the app swiped
// away at once came back with its OLD value. MainActivity's TsPrefs writes
// synchronously, so it is read first and written on every change; desktop
// has no bridge and keeps localStorage alone.
type PrefsBridge = { get(key: string): string | null; set(key: string, value: string): boolean };
function prefsBridge(): PrefsBridge | null {
  return ((window as unknown as { TsPrefs?: PrefsBridge }).TsPrefs) ?? null;
}

function parseShownMap(raw: string | null | undefined): Record<string, string[]> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readShownMap(): Record<string, string[]> {
  let native: string | null = null;
  try {
    native = prefsBridge()?.get("shown") ?? null;
  } catch {
    native = null;
  }
  return parseShownMap(native) ?? parseShownMap(localStorage.getItem(SHOWN_KEY)) ?? {};
}

function writeShownMap(map: Record<string, string[]>) {
  const json = JSON.stringify(map);
  localStorage.setItem(SHOWN_KEY, json);
  try {
    prefsBridge()?.set("shown", json);
  } catch {
    // localStorage still has it; the mirror is a backstop, not the store.
  }
}

// The whole map for Rust, cleaned: one malformed entry would fail the
// invoke's deserialisation and with it the tap, so only string lists go.
function shownMapForRust(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [id, list] of Object.entries(readShownMap())) {
    if (Array.isArray(list)) out[id] = list.filter((v) => typeof v === "string");
  }
  return out;
}

function getShown(platformId: string): string[] {
  const shown = readShownMap()[platformId];
  return Array.isArray(shown) ? shown : [];
}

// SEED THE DEFAULTS ONCE. (owner 2026-08-27: "no recommendations did we
// remove them keep the option but don't disable right on")
//
// The stored map is the user's own choice and must never be overwritten
// by a later build's opinion, so this runs exactly once per install and
// only for platforms the user has never touched. Everything after that
// is theirs: flipping a default-shown surface to Hidden persists an
// empty list, which is a real stored choice and is left alone.
const SEEDED_KEY = "tamescroll.shown.seeded";

async function seedDefaultShown(platformIds: string[]) {
  try {
    if (localStorage.getItem(SEEDED_KEY)) return;
    const map = readShownMap();
    for (const id of platformIds) {
      if (Array.isArray(map[id])) continue;
      const list = await invoke<SurfaceInfo[]>("surfaces", { id });
      const defaults = list.filter((s) => s.default_shown).map((s) => s.id);
      if (defaults.length) map[id] = defaults;
    }
    writeShownMap(map);
    localStorage.setItem(SEEDED_KEY, "1");
  } catch (error) {
    // A failed seed must not stop the launcher rendering: the user simply
    // gets the fully-cleaned default and can turn the surface on himself.
    console.warn("tamescroll: could not seed default surfaces", error);
  }
}

function setShown(platformId: string, shown: string[]) {
  const map = readShownMap();
  map[platformId] = shown;
  writeShownMap(map);
}

// One switch per surface (2026-11-20, replacing the Hidden | Shown pair):
// on means shown. Off is the tamed default, so a switch reads as "bring
// this back".
// What each part is, in a few plain words, under its name (his
// 2026-11-25 "easier for people to use"). Ids from rules/*.txt and the
// kid controls in lib.rs; a part with no line here shows its name alone.
const SURFACE_WHAT: Record<string, string> = {
  home: "The endless grid when the site opens",
  home_shelves: "Rows like Breaking news inside the feed",
  home_chips: "The row of topics along the top",
  explore_menu: "Trending and Explore in the menu",
  shorts: "Short videos you swipe through",
  watch_recs: "More videos beside and after the one you picked",
  player_skip: "The skip arrows on the player",
  player_swipe: "Swipe on a video to get another",
  autoplay_next: "Starts another video when one ends",
  previews: "Videos that play as you scroll past",
  search_inserts: "Extra shelves mixed into your results",
  search_suggestions: "Ideas offered as you type a search",
  child_lock: "A button that locks the screen for a child",
  discovery: "Popular and suggested posts",
  ads: "Ads and promoted posts on this site",
  // Instagram's two opt-in modes read as features: On turns them on.
  messages_only: "On: Instagram opens on your messages, with no feed",
  hide_ai: "On: hides posts Instagram labels as AI. Unlabelled AI posts still show.",
};

// Where you meet each part, so a long list reads as a few short ones.
// Anything not named here lands in the last group.
const SURFACE_GROUPS: { title: string; ids: string[] }[] = [
  { title: "On the home page", ids: ["home", "home_shelves", "home_chips", "explore_menu", "shorts", "discovery"] },
  { title: "While watching", ids: ["watch_recs", "player_skip", "player_swipe", "swipe", "autoplay_next", "child_lock"] },
  { title: "Searching and browsing", ids: ["previews", "search_inserts", "search_suggestions"] },
];

function surfaceRow(platformId: string, surface: SurfaceInfo, onChange: () => void): HTMLElement {
  const row = document.createElement("label");
  row.className = "row";

  const label = document.createElement("span");
  label.className = "grow";
  const name = document.createElement("span");
  name.className = "row-title";
  name.textContent = surface.label;
  label.append(name);
  const what = SURFACE_WHAT[surface.id];
  if (what) {
    const sub = document.createElement("span");
    sub.className = "row-sub";
    sub.textContent = what;
    label.append(sub);
  }

  const sw = document.createElement("button");
  sw.type = "button";
  sw.className = "switch";
  sw.setAttribute("role", "switch");
  sw.setAttribute("aria-label", `Show ${surface.label}`);

  const paint = () => {
    const isShown = getShown(platformId).includes(surface.id);
    sw.setAttribute("aria-checked", String(isShown));
  };
  sw.addEventListener("click", (e) => {
    e.preventDefault();
    const isShown = getShown(platformId).includes(surface.id);
    const current = getShown(platformId).filter((id) => id !== surface.id);
    setShown(platformId, isShown ? current : [...current, surface.id]);
    paint();
    onChange();
  });
  // The whole row is the target, like a phone's own settings.
  row.addEventListener("click", (e) => {
    if (e.target !== sw) {
      e.preventDefault();
      sw.click();
    }
  });

  paint();
  row.append(label, sw);
  return row;
}

// A HOME SCREEN ICON FOR EVERY SITE (Android). The long-press menu on the
// app icon shows only the first four shortcuts on most launchers, so each
// site's settings offer its own icon: our letter tile, named "R-Tamed" and
// so on (shortcuts.xml), never the site's logo or bare name. The launcher
// shows its own confirm dialog; the person can rename it there.
const SITE_PIN_WORDS: Record<string, string> = {
  pinned: "On your home screen.",
  requested: "Confirm on the dialog that just opened.",
  // "listed" is filled in per site by homeIconRow.
  unsupported: "Your launcher doesn't take icons from apps. Try another launcher.",
  unavailable: "This phone can't add home screen icons.",
  refused: "That didn't work. Try again from this screen.",
};

function homeIconRow(platform: Platform): HTMLElement | null {
  const bridge = (window as unknown as { TsLinks?: LinksBridge }).TsLinks;
  if (!bridge?.pinNamed || !bridge.pinState) return null;
  const row = document.createElement("div");
  row.className = "row home-icon-row";
  const icon = document.createElement("span");
  icon.className = "row-ic";
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = '<svg viewBox="0 0 24 24"><rect x="6.5" y="3" width="11" height="18" rx="2.5"/><path d="M12 8.5v6M9 11.5h6"/></svg>';
  const text = document.createElement("div");
  text.className = "grow";
  const label = document.createElement("div");
  label.className = "row-title";
  label.textContent = "Home screen shortcut";
  const note = document.createElement("p");
  note.className = "row-sub";
  const add = document.createElement("button");
  add.type = "button";
  add.className = "btn-ghost small";
  add.textContent = "Add";
  const paint = (said?: string) => {
    let st: { pinned?: boolean; supported?: boolean; listed?: boolean; label?: string } = {};
    try { st = JSON.parse(bridge.pinState!(platform.id)); } catch { /* the OS would not say */ }
    const name = st.label || platform.name;
    const entry = `"Tame for ${platform.name}"`;
    // A launcher that refuses pins (olauncher) gets the app-list entry
    // instead, for every site since 1152; Add has nothing more to do there.
    const listedOnly = st.listed === true && st.supported === false;
    add.hidden = st.pinned === true || listedOnly;
    note.textContent = said ?? (st.pinned ? `"${name}" is on your home screen.`
      : listedOnly ? `In your app list as ${entry}.`
      : `Adds "${name}", which opens ${platform.name} here.`);
  };
  add.addEventListener("click", () => {
    let r = "refused";
    try { r = String(bridge.pinNamed!(platform.id, "")); } catch { /* bridge threw */ }
    paint(r === "listed" ? `Added to your app list as "Tame for ${platform.name}".` : SITE_PIN_WORDS[r]);
    // The launcher's confirm dialog sits over the page and tells the page
    // nothing when it closes (measured on the emulator: no visibilitychange,
    // the row kept saying "Confirm..." with Add still showing). Ask the OS
    // again each second for a minute until the icon is there.
    if (r === "requested") {
      let left = 60;
      const tick = window.setInterval(() => {
        let pinned = false;
        try { pinned = JSON.parse(bridge.pinState!(platform.id)).pinned === true; } catch { /* the OS would not say */ }
        if (pinned) paint();
        if (pinned || --left <= 0) window.clearInterval(tick);
      }, 1000);
    }
  });
  paint();
  text.append(label, note);
  row.append(icon, text, add);
  return row;
}

// EVERY SITE'S LINKS (1152, ZV 2026-11-29: "there was no way to set insta
// to open in tame scroll ... we just have it for yt"). YouTube keeps its
// own walk-through (the Links view); every other site gets the same two
// switches in its own section: its app's links off, ours on. State is
// what the OS says (siteLinks), never guessed; the row re-reads it when
// the person comes back from a system page.
const linkRowPainters = new Set<() => void>();

function siteLinksRow(platform: Platform): HTMLElement | null {
  const bridge = (window as unknown as { TsLinks?: LinksBridge }).TsLinks;
  if (platform.id === "youtube" || !bridge?.siteLinks) return null;
  const row = document.createElement("div");
  row.className = "row home-icon-row";
  const icon = document.createElement("span");
  icon.className = "row-ic";
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>';
  const text = document.createElement("div");
  text.className = "grow";
  const label = document.createElement("div");
  label.className = "row-title";
  label.textContent = `Open ${platform.name} links here`;
  const note = document.createElement("p");
  note.className = "row-sub";
  const buttons = document.createElement("div");
  buttons.className = "row-btns";
  const appBtn = document.createElement("button");
  appBtn.type = "button";
  appBtn.className = "btn-ghost small";
  appBtn.textContent = `${platform.name} app`;
  const oursBtn = document.createElement("button");
  oursBtn.type = "button";
  oursBtn.className = "btn-ghost small";
  oursBtn.textContent = "Tame Scroll";
  let app: string | null = null;
  const paint = () => {
    let st: { app?: string | null; appTakes?: boolean; ours?: boolean } = {};
    try { st = JSON.parse(bridge.siteLinks!(platform.id)); } catch { /* the OS would not say */ }
    app = st.app ?? null;
    const appDone = !app || st.appTakes === false;
    const oursDone = st.ours === true;
    appBtn.hidden = appDone;
    oursBtn.hidden = oursDone;
    if (appDone && oursDone) {
      note.textContent = `${platform.name} links from chats and mail open here.`;
    } else if (!appDone) {
      note.textContent = `First turn off the ${platform.name} app's links: choose In your browser, or switch Open supported links off. Then turn ours on.`;
    } else {
      note.textContent = `Turn ours on: keep In the app, tap Add link, and tick the ${platform.name} addresses.`;
    }
  };
  appBtn.addEventListener("click", () => {
    try { if (app) bridge.openDefaultApps(app); } catch { note.textContent = "That page wouldn't open. Find it under Settings, Apps."; }
  });
  oursBtn.addEventListener("click", () => {
    try { bridge.openDefaultApps(null); } catch { note.textContent = "That page wouldn't open. Find it under Settings, Apps."; }
  });
  paint();
  linkRowPainters.add(paint);
  text.append(label, note);
  buttons.append(appBtn, oursBtn);
  row.append(icon, text, buttons);
  return row;
}

// A site's letter on its own small tile, as on home.
function siteGlyph(letter: string, tint?: string): HTMLElement {
  const g = document.createElement("span");
  g.className = "glyph";
  g.setAttribute("aria-hidden", "true");
  if (tint) g.style.color = tint;
  g.textContent = letter;
  return g;
}

// Settings -> Sites lists what is on HOME; every other site we tame waits
// in one closed row under it (ZV 2026-12-27: "why do these all show up when
// I have only added Instagram and YouTube"). `others` still wear their
// switches however they are reached, so the row stays findable. With nothing
// on home the list is flat, so a fresh install still finds YouTube.
async function renderBringBack(mine: Platform[], others: Platform[]) {
  const readyPlatforms = [...mine, ...others];
  bringBack.textContent = "";
  linkRowPainters.clear();
  if (!readyPlatforms.length) {
    const hint = document.createElement("p");
    hint.className = "section-hint";
    hint.textContent = "Add a site on the home screen first — its settings show up here.";
    bringBack.append(hint);
    return;
  }
  let othersBody: HTMLElement | null = null;
  for (const platform of readyPlatforms) {
    try {
      const surfaces = await invoke<SurfaceInfo[]>("surfaces", { id: platform.id });
      if (surfaces.length === 0) continue;

      const details = document.createElement("details");
      details.className = "platform-settings group";
      details.dataset.platform = platform.id;
      const summary = document.createElement("summary");
      summary.className = "row row-btn";
      const text = document.createElement("span");
      text.className = "grow";
      const title = document.createElement("span");
      title.className = "row-title";
      title.textContent = platform.name;
      const sub = document.createElement("span");
      sub.className = "row-sub";
      const count = () => {
        const n = surfaces.filter((x) => getShown(platform.id).includes(x.id)).length;
        sub.textContent = n === 0 ? "Everything tamed" : `${n} of ${surfaces.length} switched back on`;
      };
      count();
      text.append(title, sub);
      const chev = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      chev.setAttribute("viewBox", "0 0 24 24");
      chev.setAttribute("class", "row-chev");
      chev.innerHTML = '<path d="M9.5 5.5L16 12l-6.5 6.5"/>';
      summary.append(siteGlyph(platform.name.charAt(0), DESIGN_TINTS[platform.id] ?? platform.tint), text, chev);
      details.append(summary);
      const body = document.createElement("div");
      body.className = "row-more rows";
      const hint = document.createElement("p");
      hint.className = "rows-hint";
      hint.textContent = "Off means hidden. Switch a part on to bring it back.";
      body.append(hint);
      const placed = new Set<string>();
      const groups = SURFACE_GROUPS.map((g) => ({
        title: g.title,
        list: surfaces.filter((x) => g.ids.includes(x.id) && !placed.has(x.id) && placed.add(x.id)),
      }));
      groups.push({ title: "Other", list: surfaces.filter((x) => !placed.has(x.id)) });
      const used = groups.filter((g) => g.list.length);
      used.forEach((g) => {
        if (used.length > 1) {
          const head = document.createElement("p");
          head.className = "rows-group";
          head.textContent = g.title;
          body.append(head);
        }
        g.list.forEach((surface) => body.append(surfaceRow(platform.id, surface, count)));
      });
      const home = homeIconRow(platform);
      const links = siteLinksRow(platform);
      if (home || links) {
        const head = document.createElement("p");
        head.className = "rows-group";
        head.textContent = links ? "Shortcut and links" : "Shortcut";
        body.append(head);
        if (home) body.append(home);
        if (links) body.append(links);
      }
      details.append(body);
      if (mine.length && others.includes(platform)) {
        othersBody ??= addOtherSitesRow();
        othersBody.append(details);
      } else {
        bringBack.append(details);
      }
    } catch {
      // One platform's toggles failing to load must not block the rest.
    }
  }
}

function addOtherSitesRow(): HTMLElement {
  const details = document.createElement("details");
  details.className = "other-sites group";
  const summary = document.createElement("summary");
  summary.className = "row row-btn";
  summary.innerHTML =
    '<span class="row-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 5h5v5H5zM14 5h5v5h-5zM5 14h5v5H5zM14 14h5v5h-5z"/></svg></span>' +
    '<span class="grow"><span class="row-title">Other sites</span><span class="row-sub">Not on your home screen. Still tamed if you open one here.</span></span>' +
    '<svg class="row-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 5.5L16 12l-6.5 6.5"/></svg>';
  const body = document.createElement("div");
  body.className = "row-more";
  details.append(summary, body);
  bringBack.append(details);
  return body;
}

// ---------- chosen platforms ----------

// Chosen platforms (owner decision 2026-08-19): a launcher that shows
// every platform is itself a temptation surface — a hub. The grid only
// ever shows platforms the user explicitly brought in, and adding one
// is type-to-match: we match only what the user types, never list or
// suggest (design board 1D; also the no-circumvention stance — the
// launcher must not advertise platforms someone removed from their life).
const CHOSEN_KEY = "tamescroll.chosen";

function readChosen(): string[] | null {
  const raw = localStorage.getItem(CHOSEN_KEY);
  if (raw === null) return null; // onboarding not done yet
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeChosen(ids: string[]) {
  localStorage.setItem(CHOSEN_KEY, JSON.stringify(ids));
}

// ANY SITE CAN BE A TILE (his 2026-10-27, #35: a calm browser, YouTube is
// one site). The platforms we tame stay in CHOSEN_KEY; every other site
// the user adds is a bare address here and opens like the search box.
type Site = { host: string; name: string; url: string };
const SITES_KEY = "tamescroll.sites";

function readSites(): Site[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(SITES_KEY) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((s) => s && typeof s.host === "string" && typeof s.url === "string")
      : [];
  } catch {
    return [];
  }
}

function writeSites(sites: Site[]) {
  localStorage.setItem(SITES_KEY, JSON.stringify(sites));
}

const bareHost = (host: string) => host.toLowerCase().replace(/^(www|m|mobile)\./, "");

// "wikipedia.org", "https://www.bbc.co.uk/news" -> a site; a plain word or
// a sentence is not one (the search box takes those).
function siteFromInput(raw: string): Site | null {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return null;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(u.hostname)) return null;
  const host = bareHost(u.hostname);
  // The name is the site's own label: en.wikipedia.org -> Wikipedia,
  // bbc.co.uk -> BBC (a two-part ending like .co.uk is skipped).
  const parts = host.split(".");
  let i = parts.length - 2;
  if (i > 0 && parts[i].length <= 3 && parts[i + 1].length === 2) i--;
  const label = parts[i];
  return {
    host,
    name: label.length <= 3 ? label.toUpperCase() : label.charAt(0).toUpperCase() + label.slice(1),
    url: `https://${u.hostname.toLowerCase()}/`,
  };
}

function addSite(site: Site) {
  const sites = readSites();
  if (!sites.some((s) => s.host === site.host)) writeSites([...sites, site]);
}

function glyphFor(platform: Platform): HTMLElement {
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.style.color = DESIGN_TINTS[platform.id] ?? platform.tint;
  dot.textContent = platform.name.charAt(0);
  return dot;
}

// Type-to-match: reveal a platform only after the user types its name.
// Never a list, never a suggestion (board 1D step 2).
function matchPlatforms(platforms: Platform[], query: string, exclude: string[]): Platform[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  // Not-ready platforms still match — "we don't support that" would be a
  // lie for one we know but haven't finished; the row says so instead.
  return platforms.filter(
    (p) => !exclude.includes(p.id) && p.name.toLowerCase().startsWith(q)
  );
}

function matchRow(platform: Platform, query: string, onAdd: () => void): HTMLElement {
  const row = document.createElement("div");
  row.className = "match-row";
  const grow = document.createElement("span");
  grow.className = "grow";
  const bold = document.createElement("b");
  bold.textContent = platform.name.slice(0, query.trim().length);
  const dim = document.createElement("span");
  dim.className = "dim";
  dim.textContent = platform.name.slice(query.trim().length);
  grow.append(bold, dim);
  const add = document.createElement("button");
  add.type = "button";
  add.className = "btn-solid";
  if (platform.ready) {
    add.textContent = "Add";
    add.addEventListener("click", onAdd);
  } else {
    add.textContent = "Not ready yet";
    add.disabled = true;
    add.classList.remove("btn-solid");
    add.classList.add("link-btn");
  }
  row.append(glyphFor(platform), grow, add);
  return row;
}

// ---------- launcher rendering ----------

let restingStatus = "";
const NEWLINE = String.fromCharCode(10);

// A BLANK HOME IS THE DESIGN (his ruling 2026-09-10, reversing the
// morning's Subscriptions landing an hour after it shipped): the tile
// opens the platform's front page, feed hidden, nothing else.
async function open(platform: Platform, url?: string, tile?: HTMLElement) {
  // Instant feedback: the webview keeps the launcher painted ~0.5s after
  // navigate() until YouTube commits (probe_open_frames.py, his phone),
  // so without this a tap looks ignored for half a second.
  tile?.classList.add("opening");
  status.textContent = `Opening ${platform.name}…`;
  // The document is torn down ~50ms after navigate() and its pending
  // frame with it (measured: #status is null by 55ms), so give the
  // feedback two frames to reach the screen before asking for the page.
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  try {
    await invoke("open_platform", {
      strength: getStrength(),
      id: platform.id,
      mode: getMode(),
      gender: getGender(),
      shown: getShown(platform.id),
      // The page a link asked for (1107); Rust re-checks the host.
      url: url ?? null,
      // Every platform's list, so a page reached from ANOTHER platform (a
      // YouTube link inside Reddit) wears its own prefs, not this tile's.
      shownMap: shownMapForRust(),
    });
    // Android navigates this very document away: restoring here would
    // paint the un-dimmed tile as the LAST frame before teardown (measured,
    // the feedback never reached the screen). Desktop keeps the launcher,
    // so it restores once the new window is up.
    if (!isAndroid) {
      status.textContent = restingStatus;
      tile?.classList.remove("opening");
    }
  } catch (error) {
    if (refusedByKids(error, url || platform.url)) return;
    status.textContent = `Could not open ${platform.name}: ${String(error)}`;
    tile?.classList.remove("opening");
  }
}

// ---------- open a link ----------
// The one place a pasted link can go. Hosts mirror MainActivity's
// linkHosts and Rust's link_host_belongs; Rust re-checks before it
// navigates, so this list can only be stricter than the app, never looser.
const LINK_HOSTS: Record<string, string> = {
  "youtube.com": "youtube", "www.youtube.com": "youtube",
  "m.youtube.com": "youtube", "youtu.be": "youtube",
};

function platformForLink(raw: string): { platform: Platform; url: string } | null {
  let u: URL;
  try {
    u = new URL(raw.trim().match(/^https?:\/\//i) ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    return null;
  }
  const id = LINK_HOSTS[u.hostname.toLowerCase()];
  if (!id) return null;
  const platform = allPlatforms.find((p) => p.id === id && p.ready);
  if (!platform) return null;
  return { platform, url: u.toString() };
}

const openLinkForm = document.querySelector<HTMLFormElement>("#open-link")!;
const openLinkInput = document.querySelector<HTMLInputElement>("#open-link-input")!;
openLinkForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const raw = openLinkInput.value;
  if (!raw.trim()) return;
  const hit = platformForLink(raw);
  openLinkInput.value = "";
  if (hit) {
    if (!(readChosen() ?? []).includes(hit.platform.id)) {
      writeChosen([...(readChosen() ?? []), hit.platform.id]);
      refreshAll();
    }
    void open(hit.platform, hit.url);
    return;
  }
  // Anything else is an address or a search; Rust decides which and only
  // ever opens http(s).
  void openAddress(raw);
});

/** Rust answers "kids:<why>" for a page Kids mode does not allow. */
function refusedByKids(error: unknown, page: string): boolean {
  const why = /^kids:(site|time|bed)$/.exec(String(error));
  if (!why) return false;
  status.textContent = "";
  handoff.hidden = true;
  void kids.refreshKids().then(() => kids.showBlocked(why[1] as kids.Reason, page));
  return true;
}

async function openAddress(raw: string) {
  status.textContent = "Opening…";
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  try {
    await invoke("open_address", {
      input: raw,
      mode: getMode(),
      strength: getStrength(),
      gender: getGender(),
      shownMap: shownMapForRust(),
    });
    if (!isAndroid) status.textContent = restingStatus;
  } catch (error) {
    if (refusedByKids(error, raw)) return;
    status.textContent = `Could not open that: ${String(error)}`;
  }
}

// ---------- bookmarks and history (#73) ----------
// Kept on this phone only. On Android MainActivity holds them (TsLibrary,
// launcher-only), because "Bookmark this page" and history are recorded
// while a site is showing and this document is gone; desktop has no
// bridge and keeps bookmarks in localStorage, with no history.

type Bookmark = { u: string; t: string; at: number; pin: boolean };
type Visit = { u: string; t: string; at: number };
type LibraryBridge = { read(): string; saveBookmarks(json: string): boolean; clearHistory(): boolean; setKeepHistory?(on: boolean): boolean };

const libraryBridge = (window as unknown as { TsLibrary?: LibraryBridge }).TsLibrary;
const LIBRARY_KEY = "tamescroll.library";
const FAVS_SEEDED_KEY = "tamescroll.favs.seeded";

function cleanList<T extends { u: string }>(raw: unknown, make: (o: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((o) => o && typeof o === "object" && typeof (o as { u?: unknown }).u === "string")
    .map((o) => make(o as Record<string, unknown>))
    .filter((o) => /^https?:\/\//i.test(o.u));
}

function readLibrary(): { bookmarks: Bookmark[]; history: Visit[]; keep: boolean } {
  let raw: { bookmarks?: unknown; history?: unknown; keep?: unknown } = {};
  try {
    raw = JSON.parse(libraryBridge ? libraryBridge.read() : localStorage.getItem(LIBRARY_KEY) ?? "{}") ?? {};
  } catch {
    raw = {};
  }
  return {
    bookmarks: cleanList(raw.bookmarks, (o) => ({
      u: String(o.u), t: typeof o.t === "string" ? o.t : "", at: Number(o.at) || 0, pin: o.pin === true,
    })),
    history: cleanList(raw.history, (o) => ({
      u: String(o.u), t: typeof o.t === "string" ? o.t : "", at: Number(o.at) || 0,
    })),
    keep: raw.keep === true,
  };
}

function writeBookmarks(list: Bookmark[]) {
  const json = JSON.stringify(list);
  try {
    if (libraryBridge) libraryBridge.saveBookmarks(json);
    else localStorage.setItem(LIBRARY_KEY, JSON.stringify({ bookmarks: list, history: [] }));
  } catch {
    status.textContent = "Couldn't save that bookmark.";
  }
}

function hostOf(url: string): string {
  try {
    return bareHost(new URL(url).hostname);
  } catch {
    return url;
  }
}

/** A bookmark's name: its title, else the site's own label. */
function labelFor(b: { u: string; t: string }): string {
  if (b.t.trim()) return b.t.trim();
  return siteFromInput(b.u)?.name ?? hostOf(b.u);
}

function letterFor(b: { u: string; t: string }): string {
  return (labelFor(b).match(/[\p{L}\p{N}]/u)?.[0] ?? "•").toUpperCase();
}

/** Pins a favourite, adding the bookmark if it is new. */
function addFavourite(url: string, title: string) {
  const list = readLibrary().bookmarks;
  const host = hostOf(url);
  const hit = list.find((b) => b.u === url || (hostOf(b.u) === host && new URL(b.u).pathname === "/"));
  if (hit) hit.pin = true;
  else list.push({ u: url, t: title, at: Date.now(), pin: true });
  writeBookmarks(list);
}

/** Settings' "Remove a site" takes its favourite off the new tab too. */
function unpinHost(host: string) {
  const list = readLibrary().bookmarks;
  let changed = false;
  list.forEach((b) => {
    if (b.pin && hostOf(b.u) === host) {
      b.pin = false;
      changed = true;
    }
  });
  if (changed) writeBookmarks(list);
}

// NOTHING DISAPPEARS (#73): the first new tab page seeds Favourites once
// from the tiles the old home showed (chosen tamed sites, then the sites
// the user added), in that order.
function seedFavourites(platforms: Platform[], chosen: string[]) {
  try {
    if (localStorage.getItem(FAVS_SEEDED_KEY)) return;
    const list = readLibrary().bookmarks;
    const have = new Set(list.map((b) => hostOf(b.u)));
    const now = Date.now();
    const seed: Bookmark[] = [];
    platforms
      .filter((p) => chosen.includes(p.id))
      .forEach((p) => {
        if (!have.has(hostOf(p.url))) seed.push({ u: p.url, t: p.name, at: now, pin: true });
      });
    readSites().forEach((s) => {
      if (!have.has(hostOf(s.url))) seed.push({ u: s.url, t: s.name, at: now, pin: true });
    });
    if (seed.length) writeBookmarks([...list, ...seed]);
    localStorage.setItem(FAVS_SEEDED_KEY, "1");
  } catch {
    // Unseeded, the page shows only "+ Add"; the next load tries again.
  }
}

// Opens a saved address the way the address box would: a YouTube link
// through its tile (so it wears the tile's prefs), a tamed site's front
// page through its tile, anything else as an address.
function openSaved(url: string, el?: HTMLElement) {
  const link = platformForLink(url);
  if (link) {
    void open(link.platform, link.url, el);
    return;
  }
  const platform = platformForPage(url);
  if (platform?.ready && hostOf(platform.url) === hostOf(url) && new URL(url).pathname === "/") {
    void open(platform, undefined, el);
    return;
  }
  el?.classList.add("opening");
  void openAddress(url);
}

function favTile(b: Bookmark): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "tile";
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.textContent = letterFor(b);
  const name = document.createElement("span");
  name.className = "name";
  name.textContent = labelFor(b);
  el.append(dot, name);
  // The green dot marks the sites we tame, as on the old grid.
  const tamed = platformForPage(b.u)?.ready === true;
  el.classList.toggle("is-tamed", tamed);
  el.setAttribute("aria-label", `${labelFor(b)}, ${hostOf(b.u)}${tamed ? ", tamed" : ""}`);
  el.addEventListener("click", (e) => {
    if (heldOpen) {
      heldOpen = false;
      e.preventDefault();
      return;
    }
    openSaved(b.u, el);
  });
  holdToSettings(el, b.u);
  return el;
}

// PRESS AND HOLD A FAVOURITE: that site's settings (his 2026-11-25:
// changing what a site hides should have shortcuts). The tour says so.
let heldOpen = false;
function holdToSettings(el: HTMLElement, url: string) {
  let timer = 0;
  let x = 0;
  let y = 0;
  const cancel = () => window.clearTimeout(timer);
  el.addEventListener("pointerdown", (e) => {
    heldOpen = false;
    x = e.clientX;
    y = e.clientY;
    cancel();
    timer = window.setTimeout(() => {
      heldOpen = true;
      try { navigator.vibrate?.(12); } catch { /* no vibration */ }
      siteHere.textContent = "";
      void openSiteSettings(url);
    }, 550);
  });
  el.addEventListener("pointermove", (e) => {
    if (Math.abs(e.clientX - x) > 10 || Math.abs(e.clientY - y) > 10) cancel();
  });
  ["pointerup", "pointercancel", "pointerleave"].forEach((t) => el.addEventListener(t, cancel));
  el.addEventListener("contextmenu", (e) => e.preventDefault());
}

/** A bare host as a page to open: a tamed site's own address, the
 *  favourite kept for it, or the host itself. */
function pageForHost(h: string): { u: string; t: string } {
  const platform = allPlatforms.find((p) => p.ready && bareHost(hostOf(p.url)) === h);
  if (platform) return { u: platform.url, t: platform.name };
  const kept = readLibrary().bookmarks.find((b) => b.pin && bareHost(hostOf(b.u)) === h);
  if (kept) return { u: `${new URL(kept.u).origin}/`, t: siteFromInput(h)?.name ?? h };
  return { u: `https://${h}/`, t: siteFromInput(h)?.name ?? h };
}

function renderTiles(platforms: Platform[], chosen: string[]) {
  seedFavourites(platforms, chosen);
  tiles.textContent = "";
  if (kids.kidsOn()) {
    kids.kidsSites().forEach((h) => tiles.append(favTile({ ...pageForHost(h), at: 0, pin: true })));
    return;
  }
  readLibrary()
    .bookmarks.filter((b) => b.pin)
    .forEach((b) => tiles.append(favTile(b)));

  // "+ Add": expands into a box that takes a tamed site's name or any
  // address, and pins what it adds.
  const add = document.createElement("button");
  add.type = "button";
  add.className = "tile add";
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.textContent = "+";
  const name = document.createElement("span");
  name.className = "name";
  name.textContent = "Add";
  add.append(dot, name);
  add.setAttribute("aria-label", "Add a favourite");
  add.addEventListener("click", () => {
    add.replaceWith(addMatchBox(platforms));
  });
  tiles.append(add);
  document.querySelector<HTMLElement>("#tiles-hint")!.hidden = !tiles.querySelector(".tile:not(.add)");
}

/** One row of a list: letter, title, address, and whatever trails it. */
function libRow(item: { u: string; t: string }, trailing: HTMLElement[], onOpen: () => void): HTMLElement {
  const row = document.createElement("div");
  row.className = "lrow";
  const main = document.createElement("button");
  main.type = "button";
  main.className = "lrow-main";
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.textContent = letterFor(item);
  const grow = document.createElement("span");
  grow.className = "grow";
  const title = document.createElement("span");
  title.className = "t";
  title.textContent = labelFor(item);
  const sub = document.createElement("span");
  sub.className = "s";
  sub.textContent = hostOf(item.u);
  grow.append(title, sub);
  main.append(dot, grow);
  main.addEventListener("click", onOpen);
  row.append(main, ...trailing);
  return row;
}

/** The newest visits, one per address. */
function recentVisits(history: Visit[], n: number): Visit[] {
  const seen = new Set<string>();
  const out: Visit[] = [];
  for (let i = history.length - 1; i >= 0 && out.length < n; i--) {
    if (seen.has(history[i].u)) continue;
    seen.add(history[i].u);
    out.push(history[i]);
  }
  return out;
}

const jump = document.querySelector<HTMLElement>("#jump")!;
const jumpList = document.querySelector<HTMLElement>("#jump-list")!;

function renderJumpBack() {
  const visits = recentVisits(readLibrary().history, 3);
  jumpList.textContent = "";
  visits.forEach((v) => jumpList.append(libRow(v, [], () => openSaved(v.u))));
  jump.hidden = visits.length === 0 || kids.kidsOn();
}

// ---------- the bookmarks and history screen (#73, mockup 8) ----------

type LibTab = "bookmarks" | "history";
let libraryReturn: () => void = () => showView("launcher");
let clearArmed = false;

const bookmarkList = document.querySelector<HTMLElement>("#bookmark-list")!;
const bookmarkNote = document.querySelector<HTMLElement>("#bookmark-note")!;
const historyGroups = document.querySelector<HTMLElement>("#history-groups")!;
const historySearch = document.querySelector<HTMLInputElement>("#history-search")!;
const historyClear = document.querySelector<HTMLButtonElement>("#history-clear")!;
const historyNote = document.querySelector<HTMLElement>("#history-note")!;

function showLibraryTab(tab: LibTab) {
  document.querySelectorAll<HTMLButtonElement>("#library-seg .toggle-opt").forEach((btn) => {
    const on = btn.dataset.tab === tab;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-selected", String(on));
  });
  document.querySelector<HTMLElement>("#lib-bookmarks")!.hidden = tab !== "bookmarks";
  document.querySelector<HTMLElement>("#lib-history")!.hidden = tab !== "history";
  if (tab === "bookmarks") renderBookmarks();
  else renderHistory();
}

function renderBookmarks() {
  const list = readLibrary().bookmarks;
  bookmarkList.textContent = "";
  bookmarkList.hidden = list.length === 0;
  bookmarkNote.textContent = list.length
    ? "Starred bookmarks are your Favourites on a new tab."
    : "No bookmarks yet. On any page, open the menu and choose Bookmark this page.";
  [...list].reverse().forEach((b) => {
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = `star-btn${b.pin ? " on" : ""}`;
    pin.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l2.4 5 5.4.6-4 3.7 1.1 5.3L12 16l-4.9 2.6 1.1-5.3-4-3.7 5.4-.6z"/></svg>';
    pin.setAttribute("aria-pressed", String(b.pin));
    pin.setAttribute("aria-label", `${b.pin ? "Unpin" : "Pin"} ${labelFor(b)} ${b.pin ? "from" : "to"} Favourites`);
    pin.addEventListener("click", () => {
      writeBookmarks(readLibrary().bookmarks.map((x) => (x.u === b.u ? { ...x, pin: !x.pin } : x)));
      renderBookmarks();
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "rm-btn";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove ${labelFor(b)}`);
    remove.addEventListener("click", () => {
      writeBookmarks(readLibrary().bookmarks.filter((x) => x.u !== b.u));
      renderBookmarks();
    });
    bookmarkList.append(libRow(b, [pin, remove], () => openSaved(b.u)));
  });
}

function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

const historyOff = document.querySelector<HTMLElement>("#history-off")!;
const historyKeep = document.querySelector<HTMLElement>("#history-keep")!;
const historyKeepSwitch = document.querySelector<HTMLButtonElement>("#history-keep-switch")!;

function renderHistory() {
  const lib = readLibrary();
  // Only MainActivity can keep history (it records while a site shows);
  // an older one without the switch keeps it always, as before.
  const canChoose = typeof libraryBridge?.setKeepHistory === "function";
  const keep = canChoose ? lib.keep : !!libraryBridge;
  historyOff.hidden = keep;
  historyKeep.hidden = !canChoose;
  historyKeepSwitch.setAttribute("aria-checked", String(keep));
  document.querySelector<HTMLElement>("#history-off-text")!.textContent = canChoose
    ? "tamescroll doesn't remember where you've been. Turn it on if you'd like to find pages again."
    : "tamescroll doesn't keep history on this device.";
  historySearch.hidden = !keep;
  historyGroups.hidden = !keep;
  historyNote.hidden = !keep;
  if (!keep) {
    historyClear.hidden = true;
    return;
  }
  const q = historySearch.value.trim().toLowerCase();
  const all = lib.history;
  const visits = [...all]
    .reverse()
    .filter((v) => !q || v.u.toLowerCase().includes(q) || v.t.toLowerCase().includes(q));
  historyGroups.textContent = "";
  const today = dayStart(Date.now());
  const yesterday = today - 86_400_000;
  const groups: [string, Visit[]][] = [
    ["Today", visits.filter((v) => v.at >= today)],
    ["Yesterday", visits.filter((v) => v.at >= yesterday && v.at < today)],
    ["Earlier", visits.filter((v) => v.at < yesterday)],
  ];
  groups.forEach(([label, items]) => {
    if (!items.length) return;
    const head = document.createElement("p");
    head.className = "eyebrow";
    head.textContent = label;
    const list = document.createElement("div");
    list.className = "list";
    items.forEach((v) => {
      const when = document.createElement("span");
      when.className = "v";
      when.textContent =
        v.at >= yesterday
          ? new Date(v.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
          : new Date(v.at).toLocaleDateString([], { day: "numeric", month: "short" });
      list.append(libRow(v, [when], () => openSaved(v.u)));
    });
    historyGroups.append(head, list);
  });
  if (!visits.length) {
    const none = document.createElement("p");
    none.className = "section-hint";
    none.textContent = q ? "Nothing in your history matches that." : "No history yet. The pages you open show up here.";
    historyGroups.append(none);
  }
  historyClear.hidden = all.length === 0;
  clearArmed = false;
  historyClear.textContent = "Clear browsing data";
  historyNote.textContent = "Kept on this phone only.";
}

function openLibrary(tab: LibTab, returnTo: () => void) {
  if (!kids.kidsGate(() => openLibrary(tab, returnTo), returnTo)) return;
  libraryReturn = returnTo;
  historySearch.value = "";
  showView("library");
  showLibraryTab(tab);
}

document.querySelectorAll<HTMLButtonElement>("#library-seg .toggle-opt").forEach((btn) => {
  btn.addEventListener("click", () => showLibraryTab(btn.dataset.tab as LibTab));
});
historySearch.addEventListener("input", renderHistory);
historyKeep.addEventListener("click", (e) => {
  e.preventDefault();
  const on = historyKeepSwitch.getAttribute("aria-checked") !== "true";
  try {
    libraryBridge?.setKeepHistory?.(on);
  } catch {
    historyNote.textContent = "Couldn't change that.";
  }
  historySearch.value = "";
  renderHistory();
});
// Two taps, the first one saying what goes: history only. Bookmarks and
// the sign-ins sites keep stay.
historyClear.addEventListener("click", () => {
  if (!clearArmed) {
    clearArmed = true;
    historyClear.textContent = "Tap again to clear history";
    historyNote.textContent = "Clears the pages you've visited. Bookmarks and sign-ins stay.";
    return;
  }
  try {
    libraryBridge?.clearHistory();
  } catch {
    historyNote.textContent = "Couldn't clear history.";
    return;
  }
  renderHistory();
  historyNote.textContent = "History cleared.";
});
document.querySelector<HTMLButtonElement>("#library-back")!.addEventListener("click", () => libraryReturn());

// System Back on Android (MainActivity asks before backgrounding the app):
// the menu sheet closes first, then Bookmarks and history goes where its
// own Back button would. Everything else is left to MainActivity.
// The phone's Back key on these screens (Android, MainActivity.kt). It
// goes one step back, to the page the user came from (#114, his
// 2026-12-22: "it should open the previous page"). Only home is left
// unclaimed, so Back there leaves the app as before.
(window as unknown as { __tsBack?: () => boolean }).__tsBack = () => {
  if (!views.kids.hidden) {
    kids.kidsBack();
    return true;
  }
  if (!menuSheet.hidden) {
    menuSheet.hidden = true;
    return true;
  }
  if (tipAt >= 0) {
    if (tipAt > 0) prevTip(); else endCoach();
    return true;
  }
  if (!views.onboard.hidden) return onboardBack();
  if (!views.library.hidden) {
    libraryReturn();
    return true;
  }
  if (!views.links.hidden) {
    linksReturn();
    return true;
  }
  if (!views.settings.hidden) {
    settingsReturn();
    return true;
  }
  return false;
};

// ---------- the new tab page's bar and menu (#73) ----------

function closeMenu() {
  menuSheet.hidden = true;
}

document.querySelector<HTMLButtonElement>("#ntp-menu")!.addEventListener("click", () => {
  menuSheet.hidden = false;
});
document.querySelector<HTMLButtonElement>("#ntp-settings")!.addEventListener("click", () => {
  openSettings();
});
document.querySelector<HTMLElement>("#menu-scrim")!.addEventListener("click", closeMenu);
document.querySelectorAll<HTMLButtonElement>("#menu-sheet [data-menu]").forEach((btn) => {
  btn.addEventListener("click", () => {
    closeMenu();
    switch (btn.dataset.menu) {
      case "newtab": showView("launcher"); refreshAll(); break;
      case "bookmarks": openLibrary("bookmarks", () => { showView("launcher"); refreshAll(); }); break;
      case "history": openLibrary("history", () => { showView("launcher"); refreshAll(); }); break;
      case "settings": openSettings(); break;
    }
  });
});

function addMatchBox(platforms: Platform[]): HTMLElement {
  const box = document.createElement("div");
  box.className = "add-match";
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "wikipedia.org, Reddit...";
  input.autocomplete = "off";
  input.autocapitalize = "off";
  input.spellcheck = false;
  const result = document.createElement("div");
  box.append(input, result);

  input.addEventListener("input", () => {
    result.textContent = "";
    const chosen = readChosen() ?? [];
    // What is already a TILE, not what is "chosen": the two drift apart
    // (2026-12-13 audit: Skip on a fresh install, then open YouTube from
    // the address box, and YouTube was chosen with no tile and could
    // never be added). The tiles are the pinned favourites.
    const onTiles = readLibrary()
      .bookmarks.filter((b) => b.pin)
      .map((b) => platformForPage(b.u)?.id)
      .filter((id): id is string => !!id);
    const q = input.value;
    // A tamed site's own address adds that site, not a bare tile.
    const site = siteFromInput(q);
    const tamed = site ? platformForPage(site.url) : undefined;
    const matches = tamed
      ? onTiles.includes(tamed.id) ? [] : [tamed]
      : matchPlatforms(platforms, q, onTiles);
    if (matches.length) {
      result.append(
        matchRow(matches[0], tamed ? matches[0].name : q, () => {
          if (!chosen.includes(matches[0].id)) writeChosen([...chosen, matches[0].id]);
          addFavourite(matches[0].url, matches[0].name);
          refreshAll();
        })
      );
    } else if (site && !tamed) {
      result.append(siteRow(site, () => {
        addSite(site);
        addFavourite(site.url, site.name);
        refreshAll();
      }));
    } else if (q.trim().length >= 3 && !site) {
      const none = document.createElement("p");
      none.className = "match-none";
      none.textContent = "Type the site's address, like wikipedia.org.";
      result.append(none);
    }
  });

  setTimeout(() => input.focus(), 0);
  return box;
}

function siteRow(site: Site, onAdd: () => void): HTMLElement {
  const row = document.createElement("div");
  row.className = "match-row";
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.textContent = site.name.charAt(0);
  const grow = document.createElement("span");
  grow.className = "grow";
  grow.textContent = site.host;
  const add = document.createElement("button");
  add.type = "button";
  add.className = "btn-solid";
  if (readSites().some((s) => s.host === site.host)) {
    add.textContent = "Added";
    add.disabled = true;
  } else {
    add.textContent = "Add";
    add.addEventListener("click", onAdd);
  }
  row.append(dot, grow, add);
  return row;
}

// "Manage platforms": every chosen platform as an In/Out row, inside
// Settings. Out is the default state of the world; In is the explicit
// act (and arrives via type-to-match, never a listing).
function renderManage(platforms: Platform[]) {
  const host = document.querySelector<HTMLElement>("#manage-platforms")!;
  host.textContent = "";
  const chosen = readChosen() ?? [];
  const sites = readSites();
  if (!chosen.length && !sites.length) return;

  const details = document.createElement("details");
  details.className = "platform-settings group";
  const summary = document.createElement("summary");
  summary.className = "row row-btn";
  summary.innerHTML =
    '<span class="row-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 7.5h14M10 7.5V5.5h4v2M7 7.5l.8 11.5h8.4L17 7.5"/></svg></span>' +
    '<span class="grow"><span class="row-title">Remove a site</span></span>' +
    '<svg class="row-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 5.5L16 12l-6.5 6.5"/></svg>';
  details.append(summary);
  const body = document.createElement("div");
  body.className = "row-more rows";
  details.append(body);

  const row = (text: string, onRemove: () => void) => {
    const el = document.createElement("div");
    el.className = "row";
    const label = document.createElement("span");
    label.className = "grow row-title";
    label.textContent = text;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn-ghost small danger";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => {
      onRemove();
      refreshAll();
    });
    el.append(siteGlyph(text.charAt(0).toUpperCase()), label, remove);
    body.append(el);
  };
  platforms
    .filter((p) => chosen.includes(p.id))
    .forEach((platform) =>
      row(platform.name, () => {
        writeChosen((readChosen() ?? []).filter((id) => id !== platform.id));
        unpinHost(hostOf(platform.url));
      })
    );
  sites.forEach((site) =>
    row(site.host, () => {
      writeSites(readSites().filter((s) => s.host !== site.host));
      unpinHost(site.host);
    })
  );
  host.append(details);
}

// ---------- links: make tamescroll your YouTube (1108) ----------
//
// MEASURED ON HIS PHONE: YouTube's links are system_configured, so a
// bare youtu.be tap opens the YouTube app in every state of OUR package.
// The one recipe that works is YouTube's master "Open supported links"
// OFF plus ours ON. Android gives no API to set either; it gives one to
// open the exact page. So this screen walks the user through both
// switches, then proves it with a real link. State comes from the OS
// where it will say (DomainVerificationManager, API 31+) and from the
// probe otherwise; a field the OS refuses is null, never guessed.

type LinksBridge = {
  openDefaultApps(pkg: string | null): void;
  openAppInfo(pkg: string): void;
  probe(): void;
  pinShortcut(id: string): string;
  pinNamed?(id: string, name: string): string;
  pinState?(id: string): string;
  siteLinks?(id: string): string;
  state(): string;
};
type PkgLinkState = { allowed?: boolean; hosts?: Record<string, number> };
type LinksState = {
  probed?: boolean;
  youtubeInstalled?: boolean;
  ours?: PkgLinkState;
  youtube?: PkgLinkState;
};

const YOUTUBE_PKG = "com.google.android.youtube";
const linksBridge = (window as unknown as { TsLinks?: LinksBridge }).TsLinks;
const linksCard = document.querySelector<HTMLElement>("#links-card")!;
let linksReturn: () => void = () => showView("launcher");

function readLinksState(): LinksState {
  if (!linksBridge) return {};
  try {
    const parsed = JSON.parse(linksBridge.state());
    return parsed && typeof parsed === "object" ? (parsed as LinksState) : {};
  } catch {
    return {};
  }
}

// Ours "on" = the master switch allowed AND youtu.be selected (1) or
// verified (2). Unknown when the OS would not say.
function oursOn(s: LinksState): boolean | null {
  if (!s.ours || typeof s.ours.allowed !== "boolean") return null;
  const v = s.ours.hosts?.["youtu.be"] ?? 0;
  return s.ours.allowed && v > 0;
}
function youtubeOff(s: LinksState): boolean | null {
  if (s.youtubeInstalled === false) return true;
  if (!s.youtube || typeof s.youtube.allowed !== "boolean") return null;
  return !s.youtube.allowed;
}
function linksOwned(s: LinksState): boolean {
  if (s.probed) return true;
  return oursOn(s) === true && youtubeOff(s) === true;
}

function linksApplicable(): boolean {
  return !!linksBridge && (readChosen() ?? []).includes("youtube");
}

function renderLinksCard() {
  if (!linksApplicable()) {
    linksCard.hidden = true;
    return;
  }
  const s = readLinksState();
  const owned = linksOwned(s);
  linksCard.hidden = false;
  document.querySelector<HTMLElement>("#links-card-tick")!.className = owned ? "tick on" : "tick warn";
  document.querySelector<HTMLElement>("#links-card-title")!.textContent = owned
    ? "YouTube links open here"
    : "YouTube links still open in the YouTube app";
  document.querySelector<HTMLElement>("#links-card-body")!.textContent = owned
    ? "A link from WhatsApp or mail lands in tamescroll, cleaned."
    : "Two switches and a test. Takes a minute.";
  const btn = document.querySelector<HTMLButtonElement>("#links-card-btn")!;
  btn.textContent = owned ? "Review" : "Set up";
}

function renderLinksView() {
  const s = readLinksState();
  const rows: Record<string, boolean | null> = {
    "yt-off": youtubeOff(s),
    "ours-on": oursOn(s),
    probe: s.probed ? true : null,
  };
  document.querySelectorAll<HTMLElement>("#links-steps .step").forEach((li) => {
    const done = rows[li.dataset.step ?? ""] === true;
    li.classList.toggle("done", done);
  });
  const uninstall = document.querySelector<HTMLElement>('.step[data-step="uninstall"]')!;
  uninstall.hidden = s.youtubeInstalled === false;
  renderPinStep();
  const note = document.querySelector<HTMLElement>("#links-note")!;
  if (linksOwned(s)) {
    note.textContent = "Done. YouTube links open in tamescroll.";
  } else if (rows["yt-off"] === null && rows["ours-on"] === null) {
    note.textContent = "This phone won't report the switches, so the test is the proof.";
  } else {
    note.textContent = "";
  }
}

// What the launcher said when asked to pin, in the user's words. On a
// launcher that refuses pin requests (olauncher on his own phone) the
// long-press route still works on most of them, so it is offered.
const PIN_WORDS: Record<string, string> = {
  pinned: "Already on your home screen.",
  requested: "Confirm on the dialog that just opened. It's in your app list too, as \"Tame for YouTube\".",
  listed: "Added to your app list as \"Tame for YouTube\". To call it something else, rename it in your launcher (on olauncher: start typing its name in the app list, then tap Rename).",
  unsupported: "Your launcher doesn't take shortcuts from apps. Long-press the tamescroll icon and drag YouTube out, or pick another launcher.",
  unavailable: "This phone can't add shortcuts.",
  refused: "That didn't work. Try from the home screen instead.",
};

function renderPinStep() {
  const li = document.querySelector<HTMLElement>('.step[data-step="pin"]');
  if (!li || !linksBridge?.pinState) return;
  let st: { supported?: boolean; pinned?: boolean; listed?: boolean } = {};
  try { st = JSON.parse(linksBridge.pinState("youtube")); } catch { /* the OS would not say */ }
  li.classList.toggle("done", st.pinned === true || (st.listed === true && st.supported === false));
  const body = li.querySelector<HTMLElement>(".step-body")!;
  const btn = li.querySelector<HTMLButtonElement>("button")!;
  const nameBox = li.querySelector<HTMLInputElement>("#pin-name");
  // The name box only matters where the launcher takes a shortcut: an
  // app-list entry's name is fixed, and the launcher renames it.
  if (nameBox) nameBox.hidden = !!(st.pinned || st.supported === false);
  if (st.pinned) {
    body.textContent = st.listed
      ? "On your home screen, and in your app list as \"Tame for YouTube\"."
      : "On your home screen.";
    btn.hidden = true;
  } else if (st.listed && st.supported !== false) {
    // In the app list already; the home icon (with their name) is still on offer.
    body.textContent = "In your app list as \"Tame for YouTube\". Add a home screen icon and name it what you like.";
    btn.hidden = false;
  } else if (st.listed) {
    // A launcher that won't pin (olauncher) gets the app-list entry.
    body.textContent = "In your app list as \"Tame for YouTube\". Rename it in your launcher if you like.";
    btn.hidden = true;
  } else if (st.supported === false) {
    // The button still helps here: it switches on the app-list entry.
    body.textContent = "Your launcher won't take a shortcut, so this adds \"Tame for YouTube\" to your app list.";
    btn.hidden = false;
  } else {
    body.textContent = "Adds \"Tame for YouTube\" to your app list, and a home screen icon you name yourself.";
    btn.hidden = false;
  }
}

function openLinksView(returnTo: () => void) {
  if (!kids.kidsGate(() => openLinksView(returnTo), returnTo)) return;
  linksReturn = returnTo;
  renderLinksView();
  showView("links");
}

document.querySelectorAll<HTMLButtonElement>("#view-links [data-act]").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (!linksBridge) return;
    try {
      switch (btn.dataset.act) {
        case "yt-off": linksBridge.openDefaultApps(YOUTUBE_PKG); break;
        case "ours-on": linksBridge.openDefaultApps(null); break;
        case "probe": linksBridge.probe(); break;
        case "pin": {
          const name = (document.querySelector<HTMLInputElement>("#pin-name")?.value ?? "").trim();
          const r = String(linksBridge.pinNamed
            ? linksBridge.pinNamed("youtube", name)
            : linksBridge.pinShortcut("youtube"));
          const note = document.querySelector<HTMLElement>("#links-note")!;
          note.textContent = PIN_WORDS[r] ?? "";
          renderPinStep();
          break;
        }
        case "uninstall": linksBridge.openAppInfo(YOUTUBE_PKG); break;
      }
    } catch {
      document.querySelector<HTMLElement>("#links-note")!.textContent =
        "That page wouldn't open. Find it under Settings, Apps.";
    }
  });
});
// The user comes back from a system page: re-read what the OS says.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (!views.links.hidden) renderLinksView();
  if (!views.launcher.hidden) {
    renderJumpBack();
    renderWeekStat();
  }
  if (!views.settings.hidden) {
    renderLinksCard();
    linkRowPainters.forEach((paint) => paint());
  }
});
document.querySelector<HTMLButtonElement>("#links-done")!.addEventListener("click", () => linksReturn());
document.querySelector<HTMLButtonElement>("#links-back")!.addEventListener("click", () => linksReturn());
document.querySelector<HTMLButtonElement>("#links-card-btn")!.addEventListener("click", () => {
  openLinksView(() => {
    showView("settings");
    showPane("bringback");
    renderLinksCard();
  });
});

// ---------- look and text size (his 2026-10-28) ----------
// Night (default) or Paper. index.html applies the stored values before
// the first paint; these keep the page, the pickers and the phone's own
// bars in step after a tap.

const LOOK_KEY = "tamescroll.look";
// Normal is the default again, one step bigger than it was (his word,
// 2026-11-25: Larger "was feeling too large"). A new key, because 1149
// saved "large" on every launch; from now on only a tap saves it.
const TEXT_KEY = "tamescroll.fontsize";
type Look = "night" | "paper";

function readLook(): Look {
  return localStorage.getItem(LOOK_KEY) === "paper" ? "paper" : "night";
}

function applyLook(look: Look) {
  localStorage.setItem(LOOK_KEY, look);
  if (look === "paper") document.documentElement.dataset.look = "paper";
  else delete document.documentElement.dataset.look;
  document.querySelectorAll<HTMLButtonElement>(".look").forEach((btn) => {
    const on = btn.dataset.look === look;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-checked", String(on));
  });
  // The strips behind the clock and the nav bar are the phone's, not the
  // page's: tell MainActivity so they match. Absent on desktop.
  try {
    (window as unknown as { TsLook?: { set(look: string): void } }).TsLook?.set(look);
  } catch {
    // An old shell without the bridge keeps its dark strips.
  }
}

function applyText(size: "normal" | "large", save = true) {
  if (save) localStorage.setItem(TEXT_KEY, size);
  if (size === "large") document.documentElement.dataset.text = "large";
  else delete document.documentElement.dataset.text;
  document.querySelectorAll<HTMLButtonElement>("#text-toggle .seg-opt").forEach((btn) => {
    const on = btn.dataset.value === size;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-checked", String(on));
  });
  // Larger text widens every label: let the new sizes land first.
  requestAnimationFrame(placeAllThumbs);
}

document.querySelectorAll<HTMLButtonElement>(".look").forEach((btn) => {
  btn.addEventListener("click", () => applyLook(btn.dataset.look as Look));
});
document.querySelectorAll<HTMLButtonElement>("#text-toggle .seg-opt").forEach((btn) => {
  btn.addEventListener("click", () => applyText(btn.dataset.value === "large" ? "large" : "normal"));
});
applyLook(readLook());
applyText(localStorage.getItem(TEXT_KEY) === "large" ? "large" : "normal", false);

// ---------- settings view ----------

const PANES: readonly Pane[] = ["bringback", "blur", "look", "kids", "about"];

function showPane(name: (typeof PANES)[number]) {
  PANES.forEach((p) => {
    document.querySelector<HTMLElement>(`#pane-${p}`)!.hidden = p !== name;
  });
  document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.pane === name);
  });
  if (name === "kids") void kids.refreshKids().then(kids.paintKidsPane);
  // The pane is on screen now, so its own controls can be measured too.
  placeAllThumbs();
  window.scrollTo({ top: 0 });
}

document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => showPane(btn.dataset.pane as (typeof PANES)[number]));
});

// Where Settings' back arrow and the phone's Back go: home, or the site
// whose menu opened it (#114).
const toLauncher = () => {
  showView("launcher");
  refreshAll();
};
let settingsReturn: () => void = toLauncher;

// Settings opens from the menu (#73); the new tab page has no gear of
// its own, as in the mockup.
function openSettings(returnTo: () => void = toLauncher) {
  if (!kids.kidsGate(() => openSettings(returnTo), returnTo)) return;
  settingsReturn = returnTo;
  siteHere.textContent = "";
  showView("settings");
  showPane("bringback");
  void paintLevelRow();
}

// ---- Settings -> Sites: the level on top (issue #116) ----
async function paintLevelRow(note = "") {
  const level = await matchingLevel();
  document.querySelectorAll<HTMLButtonElement>("#level-seg .seg-opt").forEach((b) => {
    b.classList.toggle("active", b.dataset.lv === level);
    b.setAttribute("aria-checked", String(b.dataset.lv === level));
  });
  placeThumb(document.querySelector("#level-seg"));
  document.querySelector<HTMLElement>("#level-say")!.textContent =
    note || (level ? LV_SAY[level] : "Your own mix. Pick one to start again from it.");
  document.querySelector<HTMLButtonElement>("#level-undo")!.hidden = !note;
}
document.querySelectorAll<HTMLButtonElement>("#level-seg .seg-opt").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const level = btn.dataset.lv as Level;
    const n = await applyLevel(level);
    refreshAll();
    await paintLevelRow(n === 0 ? `Already ${LV_NAME[level]}.` : `${LV_NAME[level]}: changed ${n} ${n === 1 ? "switch" : "switches"}.`);
  });
});
document.querySelector<HTMLButtonElement>("#level-undo")!.addEventListener("click", async () => {
  if (!levelUndo) return;
  writeShownMap(levelUndo.map);
  if (levelUndo.level) localStorage.setItem(LV_KEY, levelUndo.level); else localStorage.removeItem(LV_KEY);
  levelUndo = null;
  refreshAll();
  await paintLevelRow();
});
// A switch flipped by hand can turn a level into the person's own mix.
document.querySelector("#bring-back")!.addEventListener("click", (e) => {
  if ((e.target as Element).closest(".switch")) window.setTimeout(() => void paintLevelRow(), 50);
});

// The version under the name in About. Desktop and a shell without the
// app plugin keep the line empty.
void import("@tauri-apps/api/app")
  .then((m) => m.getVersion())
  .then((v) => {
    if (!v) return;
    const label = document.querySelector<HTMLElement>("#about-version")!;
    label.textContent = `Version ${v}`;
    document.querySelector<HTMLElement>("#about-version-pill")!.hidden = false;
    // Screens that arrived over the air say when they were published.
    void invoke<string>("screens_status")
      .then((s) => {
        const sec = Number(s.startsWith("ota-") ? s.slice(4) : NaN);
        if (!Number.isFinite(sec)) return;
        const day = new Date(sec * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });
        label.textContent = `Version ${v} · screens ${day}`;
      })
      .catch(() => {});
  })
  .catch(() => {});

// Legal rows open their page like any address typed in the bar.
document.querySelectorAll<HTMLButtonElement>("#view-settings [data-open]").forEach((btn) => {
  btn.addEventListener("click", () => void openAddress(btn.dataset.open!));
});

// "Links and shortcuts" shows only while one of its cards does.
const setupBlock = document.querySelector<HTMLElement>("#setup-block")!;
const syncSetupBlock = () => {
  setupBlock.hidden = ["#links-card", "#ios-home-card"].every((id) => document.querySelector<HTMLElement>(id)!.hidden);
};
const setupWatch = new MutationObserver(syncSetupBlock);
["#links-card", "#ios-home-card"].forEach((id) =>
  setupWatch.observe(document.querySelector(id)!, { attributes: true, attributeFilter: ["hidden"] }),
);
syncSetupBlock();

document.querySelector<HTMLButtonElement>("#settings-back")!.addEventListener("click", () => settingsReturn());

// ---------- onboarding (redone 2026-11-17) ----------
// His 2026-11-17: "the flow feels unnatural of the tutorial, like redo it
// fully and make it perfect and it needs to work in ios too".
//
// Welcome -> look -> demo -> blur -> the bar -> home icon -> home, with
// three tips over the real home screen. Choices come first and each is
// one tap that moves on; the look comes first of all so every later
// screen already wears it. Nothing is a quiz: the bar is shown and named,
// home is taught on home. The blur step asks what to blur (his
// 2026-10-27), never the user's own gender; iPhone has no blur yet and
// skips it. The icon step differs per platform: Android adds it here,
// iPhone gets Apple's Shortcuts route.
//
// Listeners are bound ONCE; Settings -> About -> "Show the tour again"
// reruns it with the current answers marked.

// One dot per step after the welcome.
// No "look" step (his 2026-11-20): Night is the default, Paper stays in Settings.
const OB_FLOW = ["time", "why", "see", "blur", "bar", "icon"];
let obDone: () => void = () => {};
let obBound = false;
let obReplay = false;
const obTrail: string[] = [];
const REDUCED_MOTION = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const soon = (fn: () => void, ms: number) => window.setTimeout(fn, REDUCED_MOTION ? 0 : ms);

function runOnboarding(done: () => void, replay = false) {
  obDone = done;
  obReplay = replay;
  showView("onboard");
  bindOnboarding();
  obGoto("welcome", false);
}

// One tour step back. A replayed tour at its first step goes back to
// Settings, About, where it was started; a first run's welcome has nowhere
// to go, so the phone's Back leaves the app (#114).
function onboardBack(): boolean {
  const prev = obTrail.pop();
  if (prev) {
    obGoto(prev, false);
    return true;
  }
  if (obReplay) {
    stopDemo();
    openSettings();
    showPane("about");
    return true;
  }
  return false;
}

function obNext(from: string) {
  const i = OB_FLOW.indexOf(from);
  return i < 0 ? OB_FLOW[0] : OB_FLOW[i + 1] ?? "end";
}

function obGoto(step: string, remember = true) {
  if (step === "end") {
    obFinish();
    return;
  }
  const steps = document.querySelectorAll<HTMLElement>(".ob-step");
  const current = [...steps].find((el) => !el.hidden)?.dataset.step;
  if (remember && current && current !== step) obTrail.push(current);
  if (!remember && step === "welcome") obTrail.length = 0;
  steps.forEach((el) => {
    el.hidden = el.dataset.step !== step;
  });
  document.querySelector<HTMLButtonElement>("#ob-back")!.hidden = step === "welcome";
  document.querySelector<HTMLButtonElement>("#ob-skip")!.hidden = step === "welcome";
  renderObDots(step);
  // A first run marks no blur answer, so none is suggested; a replay, or
  // Back after answering, shows the current one.
  if (step === "blur") markBlurChoice(obReplay || readChosen() !== null ? getChoice() : null);
  if (step === "welcome") playDemo(); else stopDemo();
  if (step === "time") renderObTime();
  if (step === "why") renderObWhy();
  if (step === "see") renderObLv(true);
  if (step === "bar") {
    // Both bars are on top (Android moved back 2026-11-25); the pictures differ.
    document.querySelector<HTMLElement>(".sbb-stage")!.hidden = IOS;
    document.querySelector<HTMLElement>(".sbt-stage")!.hidden = !IOS;
    document.querySelector<HTMLElement>("#ob-bar-lede")!.textContent = IOS
      ? "Scroll and it folds away. Tap the top to bring it back."
      : "Scroll down and it tucks away. Scroll up a little to bring it back.";
  }
  if (step === "icon") renderObIcon();
  window.scrollTo(0, 0);
}

function renderObDots(step: string) {
  const dots = document.querySelector<HTMLElement>("#ob-dots")!;
  const at = OB_FLOW.indexOf(step);
  dots.textContent = "";
  dots.hidden = at < 0;
  if (at < 0) return;
  dots.setAttribute("aria-label", `Step ${at + 1} of ${OB_FLOW.length}`);
  OB_FLOW.forEach((_, i) => {
    const d = document.createElement("i");
    if (i < at) d.className = "past";
    if (i === at) d.className = "now";
    dots.append(d);
  });
}

const BLUR_SAY: Record<BlurChoice, string> = {
  all: "Everyone in videos is blurred.",
  women: "Women in videos are blurred.",
  men: "Men in videos are blurred.",
  none: "Nothing blurred. Tap a person to blur them.",
};
function markBlurChoice(choice: BlurChoice | null) {
  const c = choice ?? "none";
  document.querySelector<HTMLElement>("#ob-blur-stage")!.dataset.show = c;
  document.querySelectorAll<HTMLButtonElement>("#ob-blur-stage [data-who]").forEach((btn) => {
    const on = c === "all" || c === btn.dataset.who;
    btn.classList.toggle("on", on);
    btn.setAttribute("aria-pressed", String(on));
  });
  document.querySelector<HTMLElement>("#ob-blur-say")!.textContent =
    choice === null ? "What you see stays your choice. Tap both for everyone, or neither for none." : BLUR_SAY[c];
}

// The welcome picture plays on arrival and again every few seconds while
// it is on screen, so the calm-down is seen whenever someone looks up.
let demoTimer = 0;
function playDemo() {
  const demo = document.querySelector<HTMLElement>("#ob-demo")!;
  const run = () => {
    demo.classList.remove("play");
    void demo.offsetWidth;
    demo.classList.add("play");
  };
  window.clearInterval(demoTimer);
  run();
  if (!REDUCED_MOTION) demoTimer = window.setInterval(run, 6500);
}
function stopDemo() {
  window.clearInterval(demoTimer);
}

// The answers are committed when the person leaves the bar step, so a
// reload on the icon step (an Android link arrival navigates the
// webview) lands on home instead of starting over.
function obCommit() {
  if (IOS && getChoice() === null) setChoice("none");
  writeChosen(readChosen() ?? []);
}

// Skip is always one tap away (Apple HIG: onboarding should be "fast,
// fun, and optional"): it keeps whatever is already chosen or the
// defaults, lands on home, and shows no tips. Settings -> About has the
// tour for later.
function obFinish(tips = true) {
  obCommit();
  obDone();
  // Let home paint, then teach it in place.
  if (tips) soon(startCoach, 350);
}

// ---- why ----
// One forward-looking question after the years. Kept on this phone only.
const WHY_KEY = "tamescroll.why";
const WHY_WORDS: Record<string, string> = {
  family: "family", prayer: "prayer", sleep: "sleep",
  learning: "learning", health: "your health", making: "making things",
};
function readWhy(): string[] {
  try { return (JSON.parse(localStorage.getItem(WHY_KEY) || "[]") as string[]).filter((w) => w in WHY_WORDS); } catch { return []; }
}
function pickedWhy(): string[] {
  return [...document.querySelectorAll<HTMLButtonElement>("#ob-why-opts .why-opt.on")].map((b) => b.dataset.why!);
}
function renderObWhy(picked = readWhy()) {
  document.querySelectorAll<HTMLButtonElement>("#ob-why-opts .why-opt").forEach((b) => {
    const on = picked.includes(b.dataset.why!);
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  });
  document.querySelector<HTMLButtonElement>("#ob-why-next")!.disabled = picked.length === 0;
  let min = 0;
  try { min = Number(localStorage.getItem(TIME_KEY)) || 0; } catch { /* none kept */ }
  const big = document.querySelector<HTMLElement>("#ob-why-big")!;
  big.textContent = "";
  const n = document.createElement("b");
  n.textContent = min ? `${Math.max(1, Math.round((min / 3) * 7 / 60))} hours` : "Time";
  const words = picked.map((w) => WHY_WORDS[w]);
  const what = words.length === 0 ? "what matters to you"
    : words.length <= 2 ? words.join(" and ")
    : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
  const em = document.createElement("em");
  em.textContent = what;
  big.append(n, document.createElement("br"), min ? "a week back for " : "back for ", em);
  big.classList.remove("pop");
  void big.offsetWidth;
  if (picked.length) big.classList.add("pop");
}


// ---- how much to see (issue #116) ----
// One answer for every site, named for the screen and never for the
// person. Each switch in rules/*.txt has a kind in profiles.json and a
// level lists the kinds it shows, so a site added later follows the
// level with no new work. Focused is the shipped defaults, so Skip and a
// first Continue change nothing. A stored choice is only rewritten when
// the person picks a DIFFERENT level, never on an update or a replay.
const LV_KEY = "tamescroll.profile";
type Level = "lighter" | "focused" | "simplest";
const LV_SAY: Record<Level, string> = {
  lighter: "Your feeds stay. Autoplay, previews and endless short videos go.",
  focused: "No feeds. Search, who you follow, and what you pick.",
  simplest: "Only what you search for or are sent. Nothing plays next.",
};
const LV_NAME: Record<Level, string> = { lighter: "Lighter", focused: "Focused", simplest: "Simplest" };
const LV_KINDS = PROFILES.kinds as Record<string, string>;

function levelPlatformIds(): string[] {
  const list = allPlatforms.length ? allPlatforms : readCachedPlatforms() ?? [];
  return list.map((p) => p.id);
}

// Each platform's switches as the level wants them; switches with no
// kind keep whatever they are now.
async function levelMap(level: Level, from: Record<string, string[]>): Promise<{ map: Record<string, string[]>; changed: number }> {
  const shownKinds = new Set<string>(PROFILES.shown[level]);
  const map: Record<string, string[]> = { ...from };
  let changed = 0;
  for (const id of levelPlatformIds()) {
    let surfaces: SurfaceInfo[];
    try { surfaces = await invoke<SurfaceInfo[]>("surfaces", { id }); } catch { continue; }
    const cur = new Set(Array.isArray(map[id]) ? map[id] : surfaces.filter((x) => x.default_shown).map((x) => x.id));
    for (const surface of surfaces) {
      const kind = LV_KINDS[surface.id];
      if (!kind) continue;
      const want = shownKinds.has(kind);
      if (cur.has(surface.id) !== want) {
        changed++;
        if (want) cur.add(surface.id); else cur.delete(surface.id);
      }
    }
    map[id] = [...cur];
  }
  return { map, changed };
}

// Undo keeps what was there before the last level change.
let levelUndo: { map: Record<string, string[]>; level: string | null } | null = null;

async function applyLevel(level: Level): Promise<number> {
  const before = readShownMap();
  const prevLevel = localStorage.getItem(LV_KEY);
  levelUndo = { map: before, level: prevLevel };
  const { map, changed } = await levelMap(level, before);
  writeShownMap(map);
  localStorage.setItem(LV_KEY, level);
  return changed;
}

// Which level the switches match now, or null for the person's own mix.
async function matchingLevel(): Promise<Level | null> {
  const now = readShownMap();
  const stored = localStorage.getItem(LV_KEY);
  const order: Level[] = stored === "lighter" || stored === "simplest" ? [stored, "focused"] : ["focused", "lighter", "simplest"];
  for (const level of order) {
    if ((await levelMap(level, now)).changed === 0) return level;
  }
  return null;
}

function readLevel(): Level {
  try {
    const v = localStorage.getItem(LV_KEY);
    if (v === "lighter" || v === "focused" || v === "simplest") return v;
  } catch { /* none kept */ }
  return "focused";
}
let obLevel: Level = "focused";
const LV_ORDER: Level[] = ["lighter", "focused", "simplest"];
function paintObLv(level: Level) {
  obLevel = level;
  document.querySelector<HTMLElement>("#ob-lv")!.dataset.lv = level;
  const range = document.querySelector<HTMLInputElement>("#ob-lv-range")!;
  const at = LV_ORDER.indexOf(level);
  range.value = String(at);
  document.querySelector<HTMLElement>("#ob-lv-slide")!.style.setProperty("--at", `${at * 50}%`);
  range.setAttribute("aria-valuetext", level);
  document.querySelectorAll<HTMLButtonElement>("#ob-lv-scale button").forEach((b) => {
    b.classList.toggle("on", b.dataset.lv === level);
  });
  document.querySelector<HTMLElement>("#ob-lv-slide")!.dataset.lv = level;
  document.querySelector<HTMLElement>("#ob-lv-say")!.textContent = LV_SAY[level];
}
// The phone shows one home page and changes only when the slider moves
// (his 2026-12-23: the looping demo and the search scene were annoying
// and confusing; the person should slide and see for themselves).
function renderObLv(_arrive = false) {
  paintObLv(readLevel());
}

// ---- time back ----
// The sums are theirs: their own guess, times a year. The only claim we
// make is an "if", because we cannot measure what they will win back.

const TIME_KEY = "tamescroll.feedMinutes";

function hoursWords(h: number): string {
  const r = Math.round(h);
  return r <= 1 ? "about an hour" : `about ${r} hours`;
}

function timeWords(min: number): string {
  if (min < 60) return `${min} minutes`;
  const h = Math.floor(min / 60);
  const q = ["", "¼", "½", "¾"][Math.round((min % 60) / 15)] ?? "";
  return `${h}${q} ${h === 1 && !q ? "hour" : "hours"}`;
}

// The sum follows the slider as it moves; it is kept only on Continue.
function showTimeBack(min: number) {
  const range = document.querySelector<HTMLInputElement>("#ob-time-range")!;
  range.value = String(min);
  paintHeat(min);
  range.style.setProperty("--fill", `${((min - 30) / (720 - 30)) * 100}%`);
  range.setAttribute("aria-valuetext", `${timeWords(min)} a day`);
  const read = document.querySelector<HTMLElement>("#ob-time-read")!;
  read.innerHTML = "";
  const rb = document.createElement("b");
  rb.textContent = timeWords(min);
  read.append(rb, " a day");
  // The next fifty years, one square each, filled by the share of every
  // day (all 24 hours, not just waking ones, so the sum never inflates).
  const days = Math.round((min * 365) / 60 / 24);
  const weekBack = (min / 3) * 7 / 60;
  const years = (min / 1440) * 50;
  const big = document.querySelector<HTMLElement>("#ob-time-big")!;
  big.innerHTML = "";
  const n = document.createElement("b");
  const yearsShown = years < 1 ? Number(years.toFixed(1)) : Math.round(years * 2) / 2;
  n.textContent = `${yearsShown} years`;
  n.dataset.years = String(yearsShown);
  big.append(n, document.createElement("br"), "of the next 50, on feeds");
  document.querySelectorAll<HTMLElement>("#ob-time-life i").forEach((c, i) => {
    c.style.width = `${Math.max(0, Math.min(1, years - i)) * 100}%`;
  });
  document.querySelector<HTMLElement>("#ob-time-small")!.textContent =
    `That's ${days} days a year. Win back a third: ${hoursWords(weekBack)} a week.`;
}

function renderObTime() {
  let min = 0;
  try { min = Number(localStorage.getItem(TIME_KEY)) || 0; } catch { /* none kept */ }
  showTimeBack(min || 120);
  countUp();
}

// The screen warms as the hours grow: sage under an hour, amber around
// the average, coral past five, deep red near the top. Kind words with it,
// never a scold.
const MOODS: [number, string][] = [
  [60, "Pretty light. Nice."],
  [135, "Around what most people do."],
  [240, "That adds up quietly."],
  [360, "A big slice of every day."],
  [540, "Close to a full workday, every day."],
  [721, "Most of the time you're awake and free."],
];
let lastMood = "";
function paintHeat(min: number) {
  const k = Math.min(1, Math.max(0, (min - 30) / (480 - 30)));
  // Hue 145 (sage) down to 4 (red); a touch more colour as it climbs.
  const hue = Math.round(145 - 141 * Math.pow(k, 0.85));
  const sat = Math.round(38 + 30 * k);
  const step = document.querySelector<HTMLElement>('.ob-step[data-step="time"]')!;
  step.style.setProperty("--heat", `hsl(${hue} ${sat}% 62%)`);
  step.style.setProperty("--heat-ink", `hsl(${hue} ${sat}% 40%)`);
  step.style.setProperty("--heat-glow", `hsl(${hue} ${sat}% 55% / 0.22)`);
  const mood = (MOODS.find(([m]) => min <= m) ?? MOODS[MOODS.length - 1])[1];
  const el = document.querySelector<HTMLElement>("#ob-time-mood")!;
  if (mood !== lastMood) {
    lastMood = mood;
    el.textContent = mood;
    el.classList.remove("pop");
    void el.offsetWidth;
    el.classList.add("pop");
  }
}

// On arrival the years count up and the squares fill one after another,
// so the sum lands rather than sits there.
let countRun = 0;
function countUp() {
  const run = ++countRun;
  if (REDUCED_MOTION) return;
  const b = document.querySelector<HTMLElement>("#ob-time-big b");
  const to = Number(b?.dataset.years ?? 0);
  if (!b || !to) return;
  const cells = [...document.querySelectorAll<HTMLElement>("#ob-time-life i")];
  const widths = cells.map((c) => c.style.width);
  cells.forEach((c) => { c.style.transition = "none"; c.style.width = "0"; });
  const t0 = performance.now();
  const dur = 1100;
  const tick = (t: number) => {
    if (run !== countRun) return;
    const k = Math.min(1, (t - t0) / dur);
    const e = 1 - Math.pow(1 - k, 3);
    const v = to * e;
    b.textContent = `${k < 1 ? (to < 10 ? v.toFixed(1) : Math.round(v)) : to} years`;
    cells.forEach((c, i) => { c.style.width = `${Math.max(0, Math.min(1, v - i)) * 100}%`; });
    if (k < 1) requestAnimationFrame(tick);
    else cells.forEach((c, i) => { c.style.transition = ""; c.style.width = widths[i]; });
  };
  requestAnimationFrame(tick);
}

// A light tick under the finger on a choice, where the phone has one.
function tick() {
  try { navigator.vibrate?.(8); } catch { /* no motor */ }
}

// ---- the home icon step ----
// Same bridge and same words as Settings -> Sites -> YouTube links, so
// the two places can never disagree about what the launcher did.

function renderObIcon() {
  // A picture of a normal site's icon only (his 2026-11-25: stop
  // advertising YouTube here). Adding icons lives in Settings -> Sites.
  const next = document.querySelector<HTMLButtonElement>("#ob-icon-next")!;
  next.textContent = "Continue";
  next.className = "btn-solid";
}

// ---- tips on home ----
// Three things home has, pointed at on the real screen. Tap Next, or
// anywhere on the dimmed page, to move on.

type Pane = "bringback" | "blur" | "look" | "kids" | "about";
type Tip = {
  dock?: "bottom";
  empty?: { when: string; text: string }; el: string; title: string; text: string; icon: string; go?: "home" | "menu" | "settings"; pane?: Pane; demo?: boolean };
// 2026-11-25 (his "the ability to change site settings highlighted in the
// tour, and shortcuts"): a step on a site itself, and both shortcuts to it
// (hold a favourite; the menu's first row on a site) are named on the way.
const TIPS: Tip[] = [
  {
    el: "#open-link", title: "Go anywhere, calmly",
    text: "Search privately, or type a site like wikipedia.org. Every page opens with the feeds folded away.",
    icon: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>',
  },
  {
    el: "#tiles", title: "Your favourites",
    text: "One tap opens a site. Press and hold one to change what it hides.",
    empty: { when: "#tiles .tile:not(.add)", text: "Tap Add to keep the sites you use here, one tap away. Press and hold one later to change what it hides." },
    icon: '<path d="M12 4l2.4 5 5.4.6-4 3.7 1.1 5.3L12 16l-4.9 2.6 1.1-5.3-4-3.7 5.4-.6z"/>',
  },
  {
    el: "#ntp-menu", title: "The menu", go: "home",
    text: "New tab, bookmarks and history. On a site, its first row changes what that site hides.",
    icon: '<circle cx="12" cy="5.5" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="12" cy="18.5" r="1.3"/>',
  },
  {
    el: "#ntp-settings", title: "Settings", go: "home",
    text: "Every choice lives here, one tap from home. Let's look inside.",
    icon: '<path d="M18.31 10.05 L20.46 10.46 L20.46 13.54 L18.31 13.95 L17.84 15.08 L19.07 16.89 L16.89 19.07 L15.08 17.84 L13.95 18.31 L13.54 20.46 L10.46 20.46 L10.05 18.31 L8.92 17.84 L7.11 19.07 L4.93 16.89 L6.16 15.08 L5.69 13.95 L3.54 13.54 L3.54 10.46 L5.69 10.05 L6.16 8.92 L4.93 7.11 L7.11 4.93 L8.92 6.16 L10.05 5.69 L10.46 3.54 L13.54 3.54 L13.95 5.69 L15.08 6.16 L16.89 4.93 L19.07 7.11 L17.84 8.92Z"/><circle cx="12" cy="12" r="2.8"/>',
  },
  {
    el: '.nav-item[data-pane="bringback"]', title: "Sites", go: "settings", pane: "bringback", dock: "bottom",
    text: "What each site hides. Feeds and endless videos start hidden.",
    empty: { when: "#bring-back .platform-settings", text: "Each site you visit gets its own switches here. Feeds and endless videos start hidden." },
    icon: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c2.5 2.3 3.6 5 3.6 8s-1.1 5.7-3.6 8c-2.5-2.3-3.6-5-3.6-8S9.5 6.3 12 4z"/>',
  },
  {
    el: "#bring-back .platform-settings > summary", title: "Change a site", go: "settings", pane: "bringback", demo: true, dock: "bottom",
    text: "Tap a site to switch parts back on, like Shorts or the home feed. You can also put it on your home screen as its own shortcut.",
    icon: '<path d="M3.5 12h3M17.5 12h3"/><rect x="6.5" y="8" width="11" height="8" rx="4"/><circle cx="10.5" cy="12" r="2.2"/>',
  },
  {
    el: '.nav-item[data-pane="blur"]', title: "Blur", go: "settings", pane: "blur", dock: "bottom",
    text: "Who gets blurred in pictures and previews, how strongly, and words that keep a post covered.",
    icon: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/>',
  },
  {
    el: '.nav-item[data-pane="look"]', title: "Look", go: "settings", pane: "look", dock: "bottom",
    text: "Night or Paper, and the text size. Make it easy on your eyes.",
    icon: '<path d="M19.5 14.5A8 8 0 1 1 9.5 4.5a6.3 6.3 0 0 0 10 10z"/>',
  },
  {
    el: '.nav-item[data-pane="about"]', title: "That's the tour", go: "settings", pane: "about", dock: "bottom",
    text: "Help, privacy and this tour live in About. Now go find somewhere calm.",
    icon: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  },
];
let tipAt = -1;

function startCoach() {
  if (views.launcher.hidden) return;
  tipAt = 0;
  document.querySelector<HTMLElement>("#coach")!.hidden = false;
  placeTip();
}

function addTourDemo(): HTMLElement {
  const demo = document.createElement("section");
  demo.className = "group tour-demo";
  demo.id = "tour-demo";
  demo.setAttribute("aria-hidden", "true");
  const head = document.createElement("div");
  head.className = "row";
  const text = document.createElement("span");
  text.className = "grow";
  text.innerHTML = '<span class="row-title">Example site</span><span class="row-sub">1 part back on</span>';
  const tag = document.createElement("span");
  tag.className = "row-end";
  tag.textContent = "Example";
  head.append(siteGlyph("E"), text, tag);
  demo.append(head);
  ([["Home feed", false], ["Shorts", false], ["Recommendations", true]] as const).forEach(([name, on]) => {
    const row = document.createElement("div");
    row.className = "row";
    const label = document.createElement("span");
    label.className = "grow row-title";
    label.textContent = name;
    const sw = document.createElement("span");
    sw.className = "switch";
    sw.setAttribute("aria-checked", String(on));
    row.append(label, sw);
    demo.append(row);
  });
  bringBack.prepend(demo);
  return demo;
}

function removeTourDemo() {
  document.querySelector("#tour-demo")?.remove();
}

function endCoach() {
  removeTourDemo();
  tipAt = -1;
  document.querySelector<HTMLElement>("#coach")!.hidden = true;
  coachGo("home");
}

// The tour walks the real screens: home, the menu sheet, then Settings.
function coachGo(where: "home" | "menu" | "settings") {
  if (where === "settings") {
    closeMenu();
    if (views.settings.hidden) openSettings();
    return;
  }
  if (!views.settings.hidden) showView("launcher");
  menuSheet.hidden = where !== "menu";
}

function placeTip() {
  if (tipAt < 0) return;
  const tip = TIPS[tipAt];
  coachGo(tip.go ?? "home");
  if (tip.pane) showPane(tip.pane);
  let target = document.querySelector<HTMLElement>(tip.el);
  // No tamed site yet: show a made-up one so the step still teaches (his
  // 2026-11-25 "can't we have a simple demo one there"). Gone after.
  removeTourDemo();
  if (tip.demo && (!target || !target.getClientRects().length)) target = addTourDemo();
  if (!target || !target.getClientRects().length) return tipAt < TIPS.length - 1 ? nextTip() : endCoach();
  target.scrollIntoView({ block: "center", behavior: "instant" as ScrollBehavior });
  const r = target.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // The ring stays fully on screen (1146 walk: rings ran off the edges
  // at the search box, the menu button and About).
  const pad = 8;
  const edge = 10;
  const hl = Math.max(edge, r.left - pad);
  const ht = Math.max(edge, r.top - pad);
  const hr = Math.min(vw - edge, r.right + pad);
  const hb = Math.min(vh - edge, r.bottom + pad);
  const hole = document.querySelector<HTMLElement>("#coach-hole")!;
  hole.style.left = `${hl}px`;
  hole.style.top = `${ht}px`;
  hole.style.width = `${hr - hl}px`;
  hole.style.height = `${hb - ht}px`;
  const card = document.querySelector<HTMLElement>("#coach-card")!;
  document.querySelector<HTMLElement>("#coach-ic")!.innerHTML = `<svg viewBox="0 0 24 24">${tip.icon}</svg>`;
  const dots = document.querySelector<HTMLElement>("#coach-dots")!;
  dots.textContent = "";
  TIPS.forEach((_, i) => {
    const d = document.createElement("i");
    if (i === tipAt) d.className = "now";
    else if (i < tipAt) d.className = "past";
    dots.append(d);
  });
  // A fresh install has no favourites and no sites yet: say what to do,
  // not what isn't there.
  const empty = tip.empty && !document.querySelector(tip.empty.when);
  document.querySelector<HTMLElement>("#coach-title")!.textContent = tip.title;
  document.querySelector<HTMLElement>("#coach-text")!.textContent = empty ? tip.empty!.text : tip.text;
  document.querySelector<HTMLElement>("#coach-next")!.textContent = tipAt === TIPS.length - 1 ? "Tap anywhere to finish" : "Tap anywhere to continue";
  document.querySelector<HTMLElement>("#coach-back")!.style.visibility = tipAt === 0 ? "hidden" : "";
  // Next to the ring, on whichever side has room for the whole card;
  // Settings steps dock at the bottom so the pane they describe (the
  // blur preview, the Night/Paper cards) stays in view.
  card.style.top = "";
  card.style.bottom = "";
  card.style.visibility = "hidden";
  card.dataset.side = "below";
  const h = card.offsetHeight;
  const gap = 14;
  const room = 16;
  let side: "below" | "above" | "dock" = "dock";
  if (tip.dock !== "bottom") {
    if (hb + gap + h + room <= vh) side = "below";
    else if (ht - gap - h - room >= 0) side = "above";
  }
  if (side === "below") card.style.top = `${hb + gap}px`;
  else if (side === "above") card.style.bottom = `${vh - (ht - gap)}px`;
  else card.style.bottom = `calc(${room}px + env(safe-area-inset-bottom, 0px))`;
  card.dataset.side = side;
  card.style.visibility = "";
  card.classList.remove("in");
  void card.offsetWidth;
  card.classList.add("in");
  requestAnimationFrame(() => {
    const c = card.getBoundingClientRect();
    const x = Math.max(24, Math.min(c.width - 24, (hl + hr) / 2 - c.left));
    document.querySelector<HTMLElement>("#coach-arrow")!.style.left = `${x}px`;
  });
}

function prevTip() {
  if (tipAt <= 0) return;
  tipAt -= 1;
  placeTip();
}

function nextTip() {
  if (tipAt >= TIPS.length - 1) return endCoach();
  tipAt += 1;
  placeTip();
}

function bindOnboarding() {
  if (obBound) return;
  obBound = true;

  document.querySelector<HTMLButtonElement>("#ob-back")!.addEventListener("click", () => {
    onboardBack();
  });
  document.querySelector<HTMLButtonElement>("#ob-start")!.addEventListener("click", () => obGoto(OB_FLOW[0]));

  // Time back: their guess, shown as a plain sum and a modest "if".
  const timeRange = document.querySelector<HTMLInputElement>("#ob-time-range")!;
  let lastTick = Number(timeRange.value);
  timeRange.addEventListener("input", () => {
    // A drag mid count-up takes over: stop it and restore the transitions.
    countRun++;
    document.querySelectorAll<HTMLElement>("#ob-time-life i").forEach((c) => { c.style.transition = ""; });
    const v = Number(timeRange.value);
    if (Math.floor(v / 30) !== Math.floor(lastTick / 30)) tick();
    lastTick = v;
    showTimeBack(v);
  });
  document.querySelector<HTMLButtonElement>("#ob-time-next")!.addEventListener("click", () => {
    try { localStorage.setItem(TIME_KEY, timeRange.value); } catch { /* fine, it is only shown */ }
    obGoto(obNext("time"));
  });
  document.querySelector<HTMLButtonElement>("#ob-time-skip")!.addEventListener("click", () => {
    try { localStorage.removeItem(TIME_KEY); } catch { /* nothing kept */ }
    obGoto(obNext("time"));
  });
  document.querySelector<HTMLInputElement>("#ob-lv-range")!.addEventListener("input", (e) => {
    const next = LV_ORDER[Number((e.target as HTMLInputElement).value)] ?? "focused";
    if (next !== obLevel) tick();
    paintObLv(next);
  });
  document.querySelectorAll<HTMLButtonElement>("#ob-lv-scale button").forEach((btn) => {
    btn.addEventListener("click", () => {
      tick();
      paintObLv(btn.dataset.lv as Level);
    });
  });
  document.querySelector<HTMLButtonElement>("#ob-lv-next")!.addEventListener("click", () => {
    // Same level as before (a first run on Focused, or a replay left
    // alone) changes nothing; a different one rewrites the switches.
    if (obLevel !== readLevel()) void applyLevel(obLevel).then(() => refreshAll());
    else try { localStorage.setItem(LV_KEY, obLevel); } catch { /* fine, Focused is the default */ }
    obGoto(obNext("see"));
  });
  document.querySelectorAll<HTMLButtonElement>("#ob-why-opts .why-opt").forEach((btn) => {
    btn.addEventListener("click", () => {
      btn.classList.toggle("on");
      tick();
      renderObWhy(pickedWhy());
    });
  });
  document.querySelector<HTMLButtonElement>("#ob-why-next")!.addEventListener("click", () => {
    try { localStorage.setItem(WHY_KEY, JSON.stringify(pickedWhy())); } catch { /* fine, it is only shown */ }
    obGoto(obNext("why"));
  });
  document.querySelector<HTMLButtonElement>("#ob-why-skip")!.addEventListener("click", () => {
    try { localStorage.removeItem(WHY_KEY); } catch { /* nothing kept */ }
    obGoto(obNext("why"));
  });
  document.querySelector<HTMLButtonElement>("#ob-skip-all")!.addEventListener("click", () => obFinish(false));
  document.querySelector<HTMLButtonElement>("#ob-skip")!.addEventListener("click", () => obFinish(false));

  // Look: one tap applies it and moves on.
  document.querySelectorAll<HTMLButtonElement>("#view-onboard .look").forEach((btn) => {
    btn.addEventListener("click", () => {
      tick();
      soon(() => obGoto(obNext("look")), 450);
    });
  });


  // Blur: each person in the still is a switch. Both on is everyone.
  document.querySelectorAll<HTMLButtonElement>("#ob-blur-stage [data-who]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const w = document.querySelector<HTMLElement>('#ob-blur-stage [data-who="women"]')!;
      const m = document.querySelector<HTMLElement>('#ob-blur-stage [data-who="men"]')!;
      const wOn = btn === w ? !w.classList.contains("on") : w.classList.contains("on");
      const mOn = btn === m ? !m.classList.contains("on") : m.classList.contains("on");
      const choice: BlurChoice = wOn && mOn ? "all" : wOn ? "women" : mOn ? "men" : "none";
      setChoice(choice);
      markBlurChoice(choice);
      tick();
    });
  });
  document.querySelector<HTMLButtonElement>("#ob-blur-next")!.addEventListener("click", () => {
    // Moving on without a tap is an answer too: no blur.
    if (getChoice() === null) setChoice("none");
    obGoto(obNext("blur"));
  });

  document.querySelector<HTMLButtonElement>("#ob-bar-next")!.addEventListener("click", () => {
    obCommit();
    obGoto(obNext("bar"));
  });

  document.querySelector<HTMLButtonElement>("#ob-icon-next")!.addEventListener("click", () => obGoto("end"));

  document.querySelector<HTMLButtonElement>("#coach-skip")!.addEventListener("click", endCoach);
  document.querySelector<HTMLButtonElement>("#coach-back")!.addEventListener("click", prevTip);
  document.querySelector<HTMLElement>("#coach")!.addEventListener("click", (e) => {
    // Anywhere moves on, the card included; only Back and Skip do otherwise.
    if ((e.target as HTMLElement).closest("#coach-back, #coach-skip")) return;
    nextTip();
  });
  window.addEventListener("resize", placeTip);
}

document.querySelector<HTMLButtonElement>("#replay-tour")!.addEventListener("click", () => {
  runOnboarding(() => {
    showView("launcher");
    refreshAll();
  }, true);
});

// ---------- startup ----------

// On Android cold start this module can run before the Rust side has
// finished registering the webview, and the first invoke dies with an
// ACL error ("platforms not allowed. Plugin not found") — seen
// intermittently on emulator cold boots (probe19, 2026-08-19). The
// window is tens of milliseconds wide, so a short bounded retry rides
// it out; a real failure still surfaces after the last attempt.
async function invokeStartup<T>(cmd: string): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await invoke<T>(cmd);
    } catch (error) {
      lastError = error;
      await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
    }
  }
  throw lastError;
}

let allPlatforms: Platform[] = [];
// The last Sites render, so a caller can wait for it instead of starting
// a second one that would interleave its rows with this one's.
let bringBackReady: Promise<void> = Promise.resolve();

// THE WEEK LINE (#73, mockup 2; it replaced the 2026-10-27 today card):
// the calm made visible, quietly. The count is the requests the block
// rules stopped over the last seven days, kept by MainActivity on this
// phone; with no such bridge (desktop) or nothing stopped yet, no line.
const weekStat = document.querySelector<HTMLElement>("#week-stat")!;

function renderWeekStat() {
  const stats = (window as unknown as { TsStats?: { stoppedThisWeek?(): number } }).TsStats;
  let n = 0;
  try {
    n = Number(stats?.stoppedThisWeek?.()) || 0;
  } catch {
    n = 0;
  }
  weekStat.hidden = n <= 0;
  if (n <= 0) return;
  document.querySelector<HTMLElement>("#week-num")!.textContent = n.toLocaleString();
  document.querySelector<HTMLElement>("#week-text")!.textContent = n === 1 ? "tracker stopped" : "trackers stopped";
}

// The greeting over the question (the approved home mockup).
function renderGreeting() {
  const h = new Date().getHours();
  document.querySelector<HTMLElement>("#greet")!.textContent =
    h < 5 ? "Good night." : h < 12 ? "Good morning." : h < 17 ? "Good afternoon." : "Good evening.";
  const line = document.querySelector<HTMLElement>("#kids-line")!;
  line.textContent = kids.kidsLine();
  line.hidden = !line.textContent;
}

function refreshAll() {
  const chosen = readChosen() ?? [];
  renderTiles(allPlatforms, chosen);
  renderJumpBack();
  renderWeekStat();
  renderGreeting();
  renderManage(allPlatforms);
  renderLinksCard();
  // Home is the pinned favourites, in their order. Not `chosen`: that also
  // keeps a site opened once from a link, and one taken off home since.
  const ready = allPlatforms.filter((p) => p.ready);
  const onHome = new Set(
    readLibrary().bookmarks.filter((b) => b.pin).map((b) => platformForPage(b.u)).filter((p): p is Platform => p?.ready === true)
  );
  bringBackReady = renderBringBack([...onHome], ready.filter((p) => !onHome.has(p)));
}

// THE TOP BAR INSIDE A SITE (his 2026-10-27, #33). MainActivity draws it
// natively above every site and sends its taps here: ?search=<page> opens
// home with the box holding that page's address, selected, the way a
// browser's address bar works; ?settings=<page> opens Settings -> Sites
// at that page's site.
// The browser bar's menu (#73) adds ?library=bookmarks|history and
// ?view=settings.
function barRequest(): { kind: "search" | "settings" | "library" | "view"; page: string } | null {
  const params = new URLSearchParams(location.search);
  for (const kind of ["search", "settings", "library", "view"] as const) {
    const page = params.get(kind);
    if (page !== null) return { kind, page };
  }
  return null;
}

function platformForPage(page: string): Platform | undefined {
  const bare = bareHost;
  let host = "";
  try {
    host = bare(new URL(page).hostname);
  } catch {
    return undefined;
  }
  return allPlatforms.find((p) => {
    try {
      const own = bare(new URL(p.url).hostname);
      return host === own || host.endsWith(`.${own}`);
    } catch {
      return false;
    }
  });
}

async function openSiteSettings(page: string, returnTo: () => void = toLauncher) {
  if (!kids.kidsGate(() => void openSiteSettings(page, returnTo), returnTo)) return;
  settingsReturn = returnTo;
  showView("settings");
  showPane("bringback");
  await bringBackReady;
  const platform = platformForPage(page);
  const details = platform
    ? bringBack.querySelector<HTMLDetailsElement>(`details[data-platform="${platform.id}"]`)
    : null;
  if (details) {
    const folded = details.closest<HTMLDetailsElement>("details.other-sites");
    if (folded) folded.open = true;
    details.open = true;
    details.scrollIntoView({ block: "start" });
    return;
  }
  // A site we don't tame: say what still works there, and offer it as a tile.
  const site = siteFromInput(page);
  if (site && !platform) renderSiteHere(site);
}

const siteHere = document.querySelector<HTMLElement>("#site-here")!;

function renderSiteHere(site: Site) {
  siteHere.textContent = "";
  const card = document.createElement("section");
  card.className = "group pad";
  const title = document.createElement("div");
  title.className = "row-title";
  title.textContent = site.host;
  const body = document.createElement("p");
  body.className = "row-sub";
  body.textContent = "Blur and ad blocking work here. We don't hide this site's feeds.";
  const actions = document.createElement("div");
  actions.className = "actions";
  const add = document.createElement("button");
  add.type = "button";
  add.className = "btn-ghost";
  const paint = () => {
    const added = readSites().some((s) => s.host === site.host);
    add.textContent = added ? "In your sites" : "Add to your sites";
    add.disabled = added;
  };
  add.addEventListener("click", () => {
    addSite(site);
    refreshAll();
    paint();
  });
  paint();
  actions.append(add);
  card.append(title, body, actions);
  siteHere.append(card);
}

// Home-screen shortcut or link launch (Android). Cold start: MainActivity
// can't win the URL race against wry's initial load, so the pending
// platform is PULLED from a one-shot JavascriptInterface bridge. Warm
// start (onNewIntent) navigates here with ?open=<id> instead. A link
// (1107) rides beside the id: cold start as "id" + newline + url from the
// bridge, warm start as ?open=id&url=... Rust decides whether the url
// belongs to the platform. Read ONCE, before any view is painted.
function pendingRequest(): { id: string; url: string } | null {
  const bridge = (window as unknown as { TsShortcuts?: { consume(): string } })
    .TsShortcuts;
  let requested = "";
  try {
    requested = bridge?.consume() ?? "";
  } catch {
    // bridge absent (desktop) or blocked — fall through to the param
  }
  let url = "";
  if (requested.includes(NEWLINE)) {
    const [id, u] = requested.split(NEWLINE);
    requested = id;
    url = u ?? "";
  }
  if (!requested) {
    const params = new URLSearchParams(location.search);
    requested = params.get("open") ?? "";
    url = params.get("url") ?? "";
  }
  return requested ? { id: requested, url } : null;
}

const handoff = document.querySelector<HTMLElement>("#handoff")!;

// ---------- Kids mode (#130): kids.ts draws it, kids.rs decides ----------
kids.setupKids({
  show: () => showView("kids"),
  home: toLauncher,
  settings: () => {
    openSettings(settingsReturn);
    showPane("kids");
  },
  openPage: (url) => {
    toLauncher();
    openSaved(url);
  },
  favourites: () => readLibrary().bookmarks.filter((b) => b.pin).map((b) => bareHost(hostOf(b.u))),
  siteName: (h) => pageForHost(h).t,
  hostFrom: (text) => siteFromInput(text)?.host ?? null,
});

// THE LAUNCHER PAINTS FROM THE LAST RUN, THEN CATCHES UP (his 2026-10-22:
// "instead of that loading, if we could have already preloaded the
// screen ... that would make it feel more instantaneous"). The tiles used
// to wait on the `platforms` invoke, which on a cold start rides out the
// bridge-registration retry above, so he looked at an empty dark page
// first. The platform list only changes with a build, so the copy from
// the last run is the right picture; the real list replaces it the
// moment Rust answers.
const PLATFORMS_CACHE_KEY = "tamescroll.platforms";

function readCachedPlatforms(): Platform[] | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(PLATFORMS_CACHE_KEY) ?? "null");
    return Array.isArray(parsed) && parsed.length ? (parsed as Platform[]) : null;
  } catch {
    return null;
  }
}

async function start() {
  // A LINK OR SHORTCUT MUST NOT SHOW THE LAUNCHER FIRST (his 2026-09-10:
  // "it first shows the tamescroll page and then gets me to YouTube").
  // The pending request is read BEFORE any view is painted; when there
  // is one, the page stays on the dark handoff line until the platform
  // document replaces it.
  // A link shared from another app (not a site we tame) arrives as
  // ?open=search&url=<link> and fills the address box like the top bar.
  const request = pendingRequest();
  const shared = request?.id === "search" ? request : null;
  const pending = shared ? null : request;
  const bar = shared ? { kind: "search" as const, page: shared.url } : pending ? null : barRequest();

  // Only the plain launch paints early: a link or shortcut keeps its
  // handoff line, and a first run goes to onboarding, which needs the
  // real list.
  // Kids mode waits for Rust instead: the full home must not flash by.
  const cached = pending || kids.kidsLikelyOn() ? null : readCachedPlatforms();
  const chosenAtStart = readChosen();
  if (cached && chosenAtStart !== null) {
    allPlatforms = cached;
    showView("launcher");
    renderTiles(allPlatforms, chosenAtStart);
  }

  try {
    allPlatforms = await invokeStartup<Platform[]>("platforms");
    // A page load is never a parent's: the PIN is asked for again.
    await kids.lockKids();
    await kids.refreshKids();
    try {
      localStorage.setItem(PLATFORMS_CACHE_KEY, JSON.stringify(allPlatforms));
    } catch {
      /* the early paint is a nicety; the launcher works without it */
    }
    await seedDefaultShown(allPlatforms.map((p) => p.id));

    // A first run always meets the tutorial, even when it starts from
    // the "Tame for YouTube" app-list entry or a shortcut (1146 walk:
    // that entry skipped Welcome and the tour entirely).
    const handoffTarget = pending && readChosen() !== null
      ? allPlatforms.find((p) => p.id === pending.id && p.ready)
      : undefined;

    const chosen = readChosen();
    if (handoffTarget) {
      handoff.hidden = false;
      handoff.textContent = `Opening ${handoffTarget.name}…`;
    } else if (chosen === null) {
      runOnboarding(() => {
        showView("launcher");
        refreshAll();
      });
    } else {
      showView("launcher");
      refreshAll();
      const refused = new URLSearchParams(location.search);
      if (kids.kidsOn() && refused.get("kids")) {
        // A page inside a site was refused (MainActivity, lib.rs).
        history.replaceState(null, "", location.pathname);
        kids.showBlocked(refused.get("kids") as kids.Reason, refused.get("page") ?? "");
      } else if (bar) {
        history.replaceState(null, "", location.pathname);
        if (bar.kind === "search" && kids.kidsOn()) {
          // Kids mode has no address box: its home is the answer.
        } else if (bar.kind === "search") {
          openLinkInput.value = bar.page;
          openLinkInput.focus();
          openLinkInput.select();
        } else if (bar.kind === "library") {
          // Opened from a site's menu: Back returns to that page.
          openLibrary(bar.page === "history" ? "history" : "bookmarks", () => history.back());
        } else if (bar.kind === "view") {
          // Opened from a site's menu: Back returns to that page.
          openSettings(() => history.back());
        } else {
          void openSiteSettings(bar.page, () => history.back());
        }
      }
    }

    // THE RULE COUNT MUST NOT GATE THE APP (1107). rules_summary calls
    // engine() per platform, and engine() BUILDS the 152k-rule adblock
    // engine synchronously if it is not warm yet -- measured on his
    // phone: a cold youtu.be link sat on this launcher for 20 seconds
    // (page start :13, open_platform :33, "adblock engine warmed in
    // 25.3s" at :33). Every line below this one -- the shortcut, the
    // link -- waited on a caption. So the count is requested and nothing
    // waits for it. The "N rules active" caption it fed is gone (his
    // 2026-10-27: it read like a log line); the call stays because it
    // warms the engine before the first site is opened.
    restingStatus = "";
    status.textContent = "";
    void invoke<Record<string, number>>("rules_summary").catch(() => {});

    // THE PROOF THESE SCREENS WORK. A copy of the screens that arrived
    // over the air (screens.rs) must report in here, after its first
    // view has painted and native has answered, or the app drops back
    // to the copy sealed in the build and reloads. Before any handoff
    // below, so a link or shortcut that leaves this page still counts.
    void invoke("screens_ready").catch(() => {});

    if (pending) {
      history.replaceState(null, "", location.pathname);
      if (handoffTarget) {
        // The user created this platform's home-screen icon or sent it a
        // link — an explicit choice, so it also brings the platform in.
        const current = readChosen() ?? [];
        if (!current.includes(handoffTarget.id)) {
          writeChosen([...current, handoffTarget.id]);
        }
        // The launcher is rendered underneath so a failed open lands on
        // a real page; it stays hidden while the handoff line shows.
        refreshAll();
        void open(handoffTarget, pending.url || undefined).finally(() => {
          // Desktop keeps this document; Android replaces it. Either way
          // the line has done its job once open() has resolved.
          if (!isAndroid) { handoff.hidden = true; showView("launcher"); }
        });
      } else if (readChosen() !== null) {
        // A first run is showing the tutorial (started above): leave it.
        showView("launcher");
        refreshAll();
      }
    }
  } catch (error) {
    showView("launcher");
    status.textContent = `Could not load your sites: ${String(error)}`;
  }
}

void start();
