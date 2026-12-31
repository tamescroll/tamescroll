// KIDS MODE's screens (#130). The rules, the PIN and the minutes live in
// Rust (src-tauri/src/kids.rs), which refuses every page they do not
// allow; this file only draws them. Phones only: the desktop app opens
// each site in its own window and has no Kids mode.
import { invoke } from "@tauri-apps/api/core";

export type KidsRules = { sites: string[]; limit: number; bed: [number, number] | null };
type Status = {
  on: boolean;
  hasPin: boolean;
  unlocked: boolean;
  rules: KidsRules;
  usedSecs: number;
  graceSecs: number;
  closed: "time" | "bed" | null;
};
export type Reason = "site" | "time" | "bed";

type Host = {
  /** Shows the Kids view (the keypad and the blocked page). */
  show(): void;
  /** Home, freshly drawn. */
  home(): void;
  /** Opens Settings on the Kids tab. */
  settings(): void;
  openPage(url: string): void;
  /** Hosts of the favourites: the first approved sites. */
  favourites(): string[];
  siteName(host: string): string;
  /** What someone typed, as a bare host. */
  hostFrom(text: string): string | null;
};

const el = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const FLAG = "tamescroll.kids";
const isPhone =
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

let host: Host;
let status: Status | null = null;

/** From the last run, for the first paint, before Rust has answered. */
export const kidsLikelyOn = () => isPhone && localStorage.getItem(FLAG) === "1";
export const kidsOn = () => status?.on === true;
export const kidsSites = () => status?.rules.sites ?? [];

function take(s: Status) {
  status = s;
  localStorage.setItem(FLAG, s.on ? "1" : "0");
  document.documentElement.toggleAttribute("data-kids", s.on);
}

export async function refreshKids() {
  if (isPhone) take(await invoke<Status>("kids_status"));
}

/** Ends the parent's turn. */
export async function lockKids() {
  if (!isPhone) return;
  if (status) status.unlocked = false;
  await invoke("kids_lock").catch(() => {});
}

/** True when the caller may go on. Otherwise the PIN is asked for, and
 *  `then` runs once it is right; `cancel` when the person gives up. */
export function kidsGate(then: () => void, cancel: () => void): boolean {
  if (!kidsOn() || status!.unlocked) return true;
  askPin({ title: "Parents only", text: "Enter the parent PIN to go on.", cancel, done: then });
  return false;
}

// ---------- words ----------

const minutes = (n: number) => {
  const h = Math.floor(n / 60);
  const m = n % 60;
  return [h ? `${h} hr` : "", m || !h ? `${m} min` : ""].filter(Boolean).join(" ");
};

const clock = (n: number) =>
  new Date(2000, 0, 1, Math.floor(n / 60), n % 60).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** The line under the greeting on a child's home. */
export function kidsLine(): string {
  if (!status?.on) return "";
  const { rules, usedSecs, graceSecs, closed } = status;
  if (!rules.sites.length) return "No sites here yet. Ask a parent to add one in Settings.";
  if (closed === "bed") return `It's bedtime. Sites open again at ${clock(rules.bed![1])}.`;
  if (closed === "time") return "That's all the time for today.";
  if (graceSecs > 0) return `${minutes(Math.ceil(graceSecs / 60))} extra left.`;
  const parts: string[] = [];
  if (rules.limit) parts.push(`${minutes(Math.max(1, Math.ceil(rules.limit - usedSecs / 60)))} left today`);
  if (rules.bed) parts.push(`bedtime is ${clock(rules.bed[0])}`);
  const line = parts.join(", ");
  return line ? `${line.charAt(0).toUpperCase()}${line.slice(1)}.` : "";
}

// ---------- the PIN keypad ----------

type Ask = {
  title: string;
  text: string;
  done: () => void;
  cancel: () => void;
  /** Answers with a message to show, or nothing when the PIN was taken.
   *  Left out, the PIN is checked against the parent's. */
  take?: (pin: string) => Promise<string | void>;
};

let ask: Ask | null = null;
let typed = "";
let busy = false;
let waitTimer = 0;

function paintDots() {
  document.querySelectorAll("#kids-dots i").forEach((d, i) => d.classList.toggle("on", i < typed.length));
  el("#kids-dots").setAttribute("aria-label", `${typed.length} of 4 digits entered`);
}

function say(text: string, bad = false) {
  const p = el("#kids-pin-text");
  p.textContent = text;
  p.classList.toggle("bad", bad);
}

function askPin(next: Ask) {
  ask = next;
  typed = "";
  busy = false;
  window.clearInterval(waitTimer);
  host.show();
  el("#kids-pin").hidden = false;
  el("#kids-blocked").hidden = true;
  el("#kids-pin-title").textContent = next.title;
  say(next.text);
  paintDots();
}

function holdFor(secs: number) {
  busy = true;
  const until = Date.now() + secs * 1000;
  const tick = () => {
    const left = Math.ceil((until - Date.now()) / 1000);
    if (left <= 0) {
      window.clearInterval(waitTimer);
      busy = false;
      say("Try the PIN again.");
      return;
    }
    say(`Too many wrong tries. Wait ${left > 90 ? minutes(Math.ceil(left / 60)) : `${left} seconds`}.`, true);
  };
  window.clearInterval(waitTimer);
  waitTimer = window.setInterval(tick, 1000);
  tick();
}

async function unlock(pin: string): Promise<string | void> {
  try {
    take(await invoke<Status>("kids_unlock", { pin }));
  } catch (e) {
    const why = String(e);
    if (why.startsWith("wait:")) {
      holdFor(Number(why.slice(5)));
      return "";
    }
    return why === "wrong" ? "That's not the PIN. Try again." : why;
  }
}

async function press(key: string) {
  if (!ask || busy || el("#kids-pin").hidden || el("#view-kids").hidden) return;
  if (key === "del") typed = typed.slice(0, -1);
  else if (typed.length < 4) typed += key;
  paintDots();
  if (typed.length < 4) return;
  const mine = ask;
  const pin = typed;
  busy = true;
  const wrong = await (mine.take ?? unlock)(pin);
  if (ask !== mine) return;
  typed = "";
  if (wrong === undefined) {
    ask = null;
    mine.done();
    return;
  }
  paintDots();
  // An empty answer: the wait above is on screen and lifts by itself.
  if (wrong) {
    busy = false;
    say(wrong, true);
  }
}

function newPin(title: string, cancel: () => void, done: () => void) {
  askPin({
    title,
    text: "Four digits your child won't guess. There is no way to look it up later.",
    cancel,
    done: () => {},
    take: async (first) => {
      askPin({
        title: "Once more",
        text: "Enter the same four digits again.",
        cancel,
        done,
        take: async (second) => {
          if (second !== first) {
            newPin(title, cancel, done);
            say("Those two didn't match. Choose a PIN again.", true);
            return "";
          }
          try {
            take(await invoke<Status>("kids_set_pin", { pin: second }));
          } catch (e) {
            return `Couldn't save the PIN: ${String(e)}`;
          }
        },
      });
      return "";
    },
  });
}

// ---------- the page a child meets ----------

let blocked: { why: Reason; page: string } | null = null;

export function showBlocked(why: Reason, page: string) {
  blocked = { why, page };
  ask = null;
  host.show();
  el("#kids-pin").hidden = true;
  el("#kids-blocked").hidden = false;
  const name = host.hostFrom(page) ?? "This site";
  const bed = status?.rules.bed;
  const [title, text, allow] = {
    site: ["Not on your list", `${name} isn't one of your sites. A parent can add it.`, "Allow this site"],
    time: ["That's all for today", "You've used today's time. It starts again tomorrow.", "Add 15 minutes"],
    bed: ["It's bedtime", bed ? `Sites open again at ${clock(bed[1])}.` : "Sites open again in the morning.", "Add 15 minutes"],
  }[why];
  el("#kids-blocked-title").textContent = title;
  el("#kids-blocked-text").textContent = text;
  const button = el<HTMLButtonElement>("#kids-allow");
  button.textContent = allow;
  // Nothing to add when the address has no site in it.
  button.hidden = why === "site" && !host.hostFrom(page);
}

async function allowBlocked() {
  if (!blocked || !status) return;
  const { why, page } = blocked;
  const again = () => showBlocked(why, page);
  const name = host.hostFrom(page);
  askPin({
    title: "Parents only",
    text: why === "site" ? `Enter the parent PIN to allow ${name}.` : "Enter the parent PIN to add 15 minutes.",
    cancel: again,
    done: async () => {
      try {
        if (why === "site") {
          const rules = { ...status!.rules, sites: [...status!.rules.sites, name!] };
          take(await invoke<Status>("kids_configure", { on: true, rules }));
        } else {
          take(await invoke<Status>("kids_extend"));
        }
      } catch (e) {
        again();
        el("#kids-blocked-text").textContent = `That didn't work: ${String(e)}`;
        return;
      }
      if (page) host.openPage(page);
      else host.home();
    },
  });
}

// ---------- Settings -> Kids ----------

/** Saves new rules; a parent whose turn ran out is asked again. */
async function save(on: boolean, rules: KidsRules) {
  const note = el("#kids-note");
  note.textContent = "";
  try {
    take(await invoke<Status>("kids_configure", { on, rules }));
  } catch (e) {
    if (String(e) === "locked") {
      askPin({
        title: "Parents only",
        text: "Enter the parent PIN to change this.",
        cancel: host.home,
        done: () => {
          host.settings();
          void save(on, rules);
        },
      });
      return;
    }
    note.textContent = `Couldn't save that: ${String(e)}`;
  }
  paintKidsPane();
}

const change = (part: Partial<KidsRules>) => save(true, { ...status!.rules, ...part });

function turnOn() {
  const rules = status!.rules;
  const start = () => {
    host.settings();
    void save(true, rules.sites.length ? rules : { ...rules, sites: host.favourites() });
  };
  if (!status!.hasPin) newPin("Choose a parent PIN", host.settings, start);
  else if (status!.unlocked) start();
  else askPin({ title: "Parents only", text: "Enter the parent PIN to turn on Kids mode.", cancel: host.settings, done: start });
}

const hhmm = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
const fromHhmm = (v: string) => {
  const m = /^(\d\d):(\d\d)/.exec(v);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

export function paintKidsPane() {
  if (!status) return;
  const { on, rules, usedSecs } = status;
  const set = (id: string, v: boolean) => el(id).setAttribute("aria-checked", String(v));
  set("#kids-switch", on);
  el("#kids-rules").hidden = !on;
  el("#replay-tour").hidden = on;
  if (!on) return;

  const list = el("#kids-sites");
  list.textContent = "";
  rules.sites.forEach((site) => {
    const row = document.createElement("div");
    row.className = "row";
    const grow = document.createElement("span");
    grow.className = "grow";
    const title = document.createElement("span");
    title.className = "row-title";
    title.textContent = host.siteName(site);
    const sub = document.createElement("span");
    sub.className = "row-sub";
    sub.textContent = site;
    grow.append(title, sub);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "rm-btn";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove ${site}`);
    remove.addEventListener("click", () => void change({ sites: status!.rules.sites.filter((s) => s !== site) }));
    row.append(grow, remove);
    list.append(row);
  });
  el("#kids-none").hidden = rules.sites.length > 0;

  set("#kids-limit-switch", rules.limit > 0);
  el("#kids-limit-row").hidden = rules.limit === 0;
  el("#kids-limit").textContent = minutes(rules.limit);
  el<HTMLButtonElement>("#kids-less").disabled = rules.limit <= 15;
  el("#kids-used").textContent = `Used today: ${minutes(Math.floor(usedSecs / 60))}`;

  set("#kids-bed-switch", !!rules.bed);
  el("#kids-bed-row").hidden = !rules.bed;
  if (rules.bed) {
    el<HTMLInputElement>("#kids-bed-from").value = hhmm(rules.bed[0]);
    el<HTMLInputElement>("#kids-bed-to").value = hhmm(rules.bed[1]);
  }
}

export function setupKids(h: Host) {
  host = h;
  if (!isPhone) return;
  el('.nav-item[data-pane="kids"]').hidden = false;

  document.querySelectorAll<HTMLButtonElement>("#kids-keys button").forEach((b) =>
    b.addEventListener("click", () => void press(b.dataset.key!)),
  );
  document.addEventListener("keydown", (e) => {
    if (/^\d$/.test(e.key)) void press(e.key);
    else if (e.key === "Backspace") void press("del");
  });
  el("#kids-cancel").addEventListener("click", kidsBack);
  el("#kids-allow").addEventListener("click", () => void allowBlocked());
  el("#kids-home").addEventListener("click", () => host.home());

  el("#kids-switch-row").addEventListener("click", (e) => {
    e.preventDefault();
    if (!status) return;
    if (status.on) void save(false, status.rules);
    else turnOn();
  });
  el<HTMLFormElement>("#kids-add").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = el<HTMLInputElement>("#kids-add-input");
    const site = host.hostFrom(input.value);
    if (!site) {
      el("#kids-note").textContent = "Type a site's address, like wikipedia.org.";
      return;
    }
    input.value = "";
    void change({ sites: [...status!.rules.sites, site] });
  });
  el("#kids-limit-toggle").addEventListener("click", (e) => {
    e.preventDefault();
    void change({ limit: status!.rules.limit ? 0 : 60 });
  });
  el("#kids-less").addEventListener("click", () => void change({ limit: Math.max(15, status!.rules.limit - 15) }));
  el("#kids-more").addEventListener("click", () => void change({ limit: Math.min(720, status!.rules.limit + 15) }));
  el("#kids-bed-toggle").addEventListener("click", (e) => {
    e.preventDefault();
    void change({ bed: status!.rules.bed ? null : [20 * 60, 7 * 60] });
  });
  ["#kids-bed-from", "#kids-bed-to"].forEach((id) =>
    el(id).addEventListener("change", () => {
      const from = fromHhmm(el<HTMLInputElement>("#kids-bed-from").value);
      const to = fromHhmm(el<HTMLInputElement>("#kids-bed-to").value);
      if (from === null || to === null || from === to) {
        paintKidsPane();
        el("#kids-note").textContent = "Bedtime needs two different times.";
        return;
      }
      void change({ bed: [from, to] });
    }),
  );
  el("#kids-new-pin").addEventListener("click", () => newPin("Choose a new PIN", host.settings, host.settings));

  // The phone was put down: whoever picks it up next enters the PIN.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden || !kidsOn()) return;
    const parentScreen = ["#view-settings", "#view-library", "#view-links"].some((v) => !el(v).hidden);
    void lockKids();
    if (parentScreen) host.home();
  });
}

/** The phone's Back key and the Cancel button. */
export function kidsBack() {
  if (!el("#kids-pin").hidden && ask) {
    const { cancel } = ask;
    ask = null;
    window.clearInterval(waitTimer);
    cancel();
  } else host.home();
}
