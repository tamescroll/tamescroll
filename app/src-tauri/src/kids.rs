//! KIDS MODE (ZV 2026-12-31, issue #130). A parent PIN, the sites a
//! child may open, one daily limit and a bedtime, all kept on this phone.
//!
//! The rules live here, not in the launcher: every way to a page
//! (tile, address box, link, redirect, a link inside a site) is asked
//! about in `verdict`, and the launcher only draws the answer. Android
//! asks from MainActivity (each main-frame load and every few seconds),
//! iOS from the page-load hook and a watcher thread (lib.rs).
//!
//! What it does not do: it covers this app only, a reinstall clears it,
//! and moving the phone's date FORWARD starts a new day. Moving it back
//! does not (see `roll_day`).

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// One tick never counts for more than this: a phone that slept between
/// two ticks was not being used.
const TICK_MAX_SECS: u32 = 30;
/// A parent who walks away from Settings is locked out again by then.
const UNLOCK_FOR: Duration = Duration::from_secs(10 * 60);
const FREE_TRIES: u32 = 5;
const MAX_WAIT_SECS: i64 = 15 * 60;
const MAX_SITES: usize = 200;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Rules {
    /// Bare hosts ("youtube.com"); their subdomains are included.
    pub sites: Vec<String>,
    /// Minutes a day on sites; 0 is no limit.
    pub limit: u32,
    /// Bedtime as minutes after midnight, start then end; the end may be
    /// the next morning.
    pub bed: Option<(u32, u32)>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    on: bool,
    salt: String,
    pin: String,
    rules: Rules,
    /// The local day `used` belongs to, as YYYYMMDD.
    day: u32,
    used: u32,
    /// A parent's "15 more minutes": limit and bedtime wait until then.
    grace_until: i64,
    wrong: u32,
    wait_until: i64,
}

/// The local wall clock, passed in so the tests can hold it still.
#[derive(Clone, Copy, Debug)]
pub struct Now {
    pub unix: i64,
    pub day: u32,
    pub minute: u32,
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Block {
    Site,
    Time,
    Bed,
}

impl Block {
    pub fn word(self) -> &'static str {
        match self {
            Block::Site => "site",
            Block::Time => "time",
            Block::Bed => "bed",
        }
    }
}

/// What the launcher is told. Never the PIN or its hash.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    on: bool,
    has_pin: bool,
    unlocked: bool,
    rules: Rules,
    used_secs: u32,
    /// Seconds left of a parent's extra time.
    grace_secs: i64,
    /// "time" or "bed" when no site at all would open right now.
    closed: Option<&'static str>,
}

#[derive(Default)]
struct Kids {
    saved: Saved,
    file: Option<PathBuf>,
    unlocked_at: Option<Instant>,
}

fn good_pin(pin: &str) -> bool {
    pin.len() == 4 && pin.bytes().all(|b| b.is_ascii_digit())
}

fn hash_pin(salt: &str, pin: &str) -> String {
    format!("{:x}", Sha256::digest(format!("{salt}:{pin}").as_bytes()))
}

/// "https://" is already gone: a bare host with a dot, or nothing.
fn clean_host(raw: &str) -> Option<String> {
    let mut h = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    for prefix in ["www.", "mobile.", "m."] {
        if let Some(rest) = h.strip_prefix(prefix) {
            if rest.contains('.') {
                h = rest.to_string();
            }
            break;
        }
    }
    let label_ok = |l: &str| {
        !l.is_empty() && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };
    (h.len() <= 253 && h.contains('.') && h.split('.').all(label_ok)).then_some(h)
}

fn clean_rules(r: Rules) -> Rules {
    let mut sites: Vec<String> = Vec::new();
    for host in r.sites.iter().filter_map(|s| clean_host(s)) {
        if !sites.contains(&host) && sites.len() < MAX_SITES {
            sites.push(host);
        }
    }
    Rules {
        sites,
        limit: r.limit.min(24 * 60),
        bed: r.bed.filter(|(a, b)| a != b && *a < 24 * 60 && *b < 24 * 60),
    }
}

/// The host of a real web page; None for our own screens and for urls
/// that are not pages (about:blank, data:).
fn site_host(url: &str) -> Option<String> {
    let u = url.parse::<tauri::Url>().ok()?;
    if !matches!(u.scheme(), "http" | "https") {
        return None;
    }
    let host = u.host_str()?.trim_end_matches('.').to_ascii_lowercase();
    (host != "tauri.localhost").then_some(host)
}

fn approved(sites: &[String], host: &str) -> bool {
    let under = |root: &str| host == root || host.ends_with(&format!(".{root}"));
    // Our own privacy and terms pages.
    under("tamescroll.com")
        || sites.iter().any(|s| under(s))
        // youtu.be is YouTube and twitter.com is X.
        || crate::site_root_for_link_host(host).is_some_and(|root| sites.iter().any(|s| s == root))
}

impl Kids {
    fn unlocked(&self) -> bool {
        self.unlocked_at.is_some_and(|t| t.elapsed() < UNLOCK_FOR)
    }

    /// Setting the clock back must not hand out a fresh day, so only a
    /// LATER day starts one.
    fn roll_day(&mut self, now: Now) {
        if now.day > self.saved.day {
            self.saved.day = now.day;
            self.saved.used = 0;
        }
    }

    fn grace_secs(&self, now: Now) -> i64 {
        let left = self.saved.grace_until - now.unix;
        // More than was ever given means the clock went back.
        if (1..=15 * 60).contains(&left) { left } else { 0 }
    }

    fn closed(&self, now: Now) -> Option<Block> {
        let r = &self.saved.rules;
        if !self.saved.on || self.grace_secs(now) > 0 {
            return None;
        }
        if let Some((start, end)) = r.bed {
            let m = now.minute;
            let asleep = if start < end { m >= start && m < end } else { m >= start || m < end };
            if asleep {
                return Some(Block::Bed);
            }
        }
        let used = if now.day > self.saved.day { 0 } else { self.saved.used };
        (r.limit > 0 && used >= r.limit * 60).then_some(Block::Time)
    }

    fn verdict(&self, url: &str, now: Now) -> Option<Block> {
        if !self.saved.on {
            return None;
        }
        let host = site_host(url)?;
        if !approved(&self.saved.rules.sites, &host) {
            return Some(Block::Site);
        }
        self.closed(now)
    }

    fn tick(&mut self, url: &str, secs: u32, now: Now) -> Option<Block> {
        if !self.saved.on {
            return None;
        }
        site_host(url)?;
        self.roll_day(now);
        self.saved.used = self.saved.used.saturating_add(secs.min(TICK_MAX_SECS));
        let _ = self.save();
        self.verdict(url, now)
    }

    fn status(&self, now: Now) -> Status {
        Status {
            on: self.saved.on,
            has_pin: !self.saved.pin.is_empty(),
            unlocked: self.unlocked(),
            rules: self.saved.rules.clone(),
            used_secs: if now.day > self.saved.day { 0 } else { self.saved.used },
            grace_secs: self.grace_secs(now),
            closed: self.closed(now).map(Block::word),
        }
    }

    /// Err("wrong") or Err("wait:<seconds>"). The count of wrong tries is
    /// on disk, so closing the app does not reset it.
    fn unlock(&mut self, pin: &str, now: Now) -> Result<(), String> {
        let wait = (self.saved.wait_until - now.unix).min(MAX_WAIT_SECS);
        if wait > 0 {
            return Err(format!("wait:{wait}"));
        }
        if self.saved.pin.is_empty() || hash_pin(&self.saved.salt, pin) != self.saved.pin {
            self.saved.wrong += 1;
            let over = self.saved.wrong.saturating_sub(FREE_TRIES - 1);
            let wait = if over == 0 { 0 } else { (30i64 << (over - 1).min(10)).min(MAX_WAIT_SECS) };
            self.saved.wait_until = if wait > 0 { now.unix + wait } else { 0 };
            self.save()?;
            return Err(if wait > 0 { format!("wait:{wait}") } else { "wrong".into() });
        }
        self.saved.wrong = 0;
        self.saved.wait_until = 0;
        self.unlocked_at = Some(Instant::now());
        self.save()
    }

    fn need_parent(&self) -> Result<(), String> {
        if self.unlocked() { Ok(()) } else { Err("locked".into()) }
    }

    /// The first PIN, or a new one from a parent already let in.
    fn set_pin(&mut self, pin: &str, salt: String) -> Result<(), String> {
        if !self.saved.pin.is_empty() {
            self.need_parent()?;
        }
        if !good_pin(pin) {
            return Err("four digits".into());
        }
        self.change(|s| {
            s.pin = hash_pin(&salt, pin);
            s.salt = salt;
        })?;
        self.unlocked_at = Some(Instant::now());
        Ok(())
    }

    fn configure(&mut self, on: bool, rules: Rules) -> Result<(), String> {
        self.need_parent()?;
        self.change(|s| {
            s.on = on;
            s.rules = clean_rules(rules);
        })
    }

    fn extend(&mut self, now: Now) -> Result<(), String> {
        self.need_parent()?;
        self.change(|s| s.grace_until = now.unix + 15 * 60)
    }

    /// A change that did not reach the disk did not happen: the parent is
    /// told, and the old rules stay in force.
    fn change(&mut self, edit: impl FnOnce(&mut Saved)) -> Result<(), String> {
        let before = self.saved.clone();
        edit(&mut self.saved);
        self.save().inspect_err(|_| self.saved = before)
    }

    fn save(&self) -> Result<(), String> {
        let Some(file) = &self.file else { return Ok(()) };
        let text = serde_json::to_string(&self.saved).map_err(|e| e.to_string())?;
        // Written beside, then renamed: a phone that dies mid-write keeps
        // the old rules instead of an empty file.
        let tmp = file.with_extension("tmp");
        std::fs::write(&tmp, text)
            .and_then(|_| std::fs::rename(&tmp, file))
            .map_err(|e| format!("could not save: {e}"))
    }
}

static KIDS: Mutex<Option<Kids>> = Mutex::new(None);

fn lock() -> MutexGuard<'static, Option<Kids>> {
    KIDS.lock().unwrap_or_else(|e| e.into_inner())
}

fn with<T>(f: impl FnOnce(&mut Kids) -> T) -> T {
    f(lock().get_or_insert_with(Kids::default))
}

#[cfg(unix)]
fn now() -> Now {
    let unix = unix_secs();
    let t = unix as libc::time_t;
    // The C library knows the phone's time zone on Android and iOS alike.
    let tm = unsafe {
        let mut tm: libc::tm = std::mem::zeroed();
        libc::localtime_r(&t, &mut tm);
        tm
    };
    Now {
        unix,
        day: ((tm.tm_year + 1900) * 10_000 + (tm.tm_mon + 1) * 100 + tm.tm_mday) as u32,
        minute: (tm.tm_hour * 60 + tm.tm_min) as u32,
    }
}

/// Windows has no Kids mode (the launcher hides it); this only has to
/// compile there.
#[cfg(not(unix))]
fn now() -> Now {
    let unix = unix_secs();
    Now { unix, day: (unix / 86_400) as u32, minute: (unix % 86_400 / 60) as u32 }
}

fn unix_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

/// Reads the rules off the disk. Runs in setup, before the launcher can
/// open anything.
pub fn init(dir: PathBuf) {
    let _ = std::fs::create_dir_all(&dir);
    let file = dir.join("kids.json");
    let saved = std::fs::read_to_string(&file)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    *lock() = Some(Kids { saved, file: Some(file), unlocked_at: None });
}

/// Why this page may not open now, or None. For every navigation.
#[cfg_attr(not(mobile), allow(dead_code))]
pub fn verdict(url: &str) -> Option<Block> {
    with(|k| k.verdict(url, now()))
}

/// The page has been on screen for `secs` more seconds.
#[cfg_attr(not(mobile), allow(dead_code))]
pub fn tick(url: &str, secs: u32) -> Option<Block> {
    with(|k| k.tick(url, secs, now()))
}

/// The launcher address that explains a block.
#[cfg_attr(not(mobile), allow(dead_code))]
pub fn blocked_query(block: Block, url: &str) -> String {
    let mut q = tauri::Url::parse("tauri://localhost/").expect("fixed url");
    q.query_pairs_mut().append_pair("kids", block.word()).append_pair("page", url);
    format!("?{}", q.query().unwrap_or_default())
}

/// For the commands that open pages: the launcher reads "kids:<why>".
/// Opening a site also ends the parent's turn.
pub fn may_open(url: &str) -> Result<(), String> {
    with(|k| {
        k.unlocked_at = None;
        match k.verdict(url, now()) {
            Some(b) => Err(format!("kids:{}", b.word())),
            None => Ok(()),
        }
    })
}

#[tauri::command]
pub fn kids_status() -> Status {
    with(|k| k.status(now()))
}

#[tauri::command]
pub fn kids_unlock(pin: String) -> Result<Status, String> {
    with(|k| k.unlock(&pin, now()).map(|_| k.status(now())))
}

#[tauri::command]
pub fn kids_lock() {
    with(|k| k.unlocked_at = None);
}

#[tauri::command]
pub fn kids_set_pin(pin: String) -> Result<Status, String> {
    // Not a secret against someone who can read the app's private files:
    // four digits never are. It keeps the PIN itself from lying there.
    let salt = {
        use std::hash::{BuildHasher, Hasher};
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_i64(unix_secs());
        format!("{:016x}", h.finish())
    };
    with(|k| k.set_pin(&pin, salt).map(|_| k.status(now())))
}

#[tauri::command]
pub fn kids_configure(on: bool, rules: Rules) -> Result<Status, String> {
    with(|k| k.configure(on, rules).map(|_| k.status(now())))
}

#[tauri::command]
pub fn kids_extend() -> Result<Status, String> {
    with(|k| k.extend(now()).map(|_| k.status(now())))
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOON: Now = Now { unix: 1_800_000_000, day: 20270115, minute: 12 * 60 };

    fn kids(sites: &[&str], limit: u32, bed: Option<(u32, u32)>) -> Kids {
        let mut k = Kids::default();
        k.set_pin("1234", "salt".into()).unwrap();
        let sites = sites.iter().map(|s| s.to_string()).collect();
        k.configure(true, Rules { sites, limit, bed }).unwrap();
        k.unlocked_at = None;
        k
    }

    #[test]
    fn only_approved_sites_open() {
        let k = kids(&["youtube.com", "x.com", "https bad", "com"], 0, None);
        assert_eq!(k.saved.rules.sites, ["youtube.com", "x.com"], "a whole ending is never a site");
        for ok in [
            "https://youtube.com/", "https://m.youtube.com/watch?v=1", "https://youtu.be/abc",
            "https://YOUTUBE.com./", "https://twitter.com/a", "http://tauri.localhost/?open=x",
            "about:blank", "https://tamescroll.com/privacy.html",
        ] {
            assert_eq!(k.verdict(ok, NOON), None, "{ok}");
        }
        for no in [
            "https://reddit.com/", "https://notyoutube.com/", "https://youtube.com.evil.net/",
            "https://youtube.com@evil.net/", "https://duckduckgo.com/?q=youtube.com",
            "http://localhost/", "http://192.168.0.1/",
        ] {
            assert_eq!(k.verdict(no, NOON), Some(Block::Site), "{no}");
        }
    }

    #[test]
    fn off_means_off() {
        let mut k = kids(&[], 1, Some((0, 1439)));
        k.saved.on = false;
        assert_eq!(k.verdict("https://reddit.com/", NOON), None);
        assert_eq!(k.tick("https://reddit.com/", 20, NOON), None);
        assert_eq!(k.saved.used, 0, "nothing is counted while it is off");
    }

    #[test]
    fn the_daily_limit_counts_sites_only_and_starts_over_tomorrow() {
        let mut k = kids(&["youtube.com"], 1, None);
        let yt = "https://m.youtube.com/";
        assert_eq!(k.tick("http://tauri.localhost/", 30, NOON), None);
        assert_eq!(k.saved.used, 0, "our own screens are free");
        assert_eq!(k.tick(yt, 9_999, NOON), None);
        assert_eq!(k.saved.used, TICK_MAX_SECS, "a phone that slept was not used");
        assert_eq!(k.tick(yt, 30, NOON), Some(Block::Time));
        let yesterday = Now { day: NOON.day - 1, ..NOON };
        assert_eq!(k.tick(yt, 1, yesterday), Some(Block::Time), "setting the clock back buys nothing");
        let tomorrow = Now { day: NOON.day + 1, ..NOON };
        assert_eq!(k.verdict(yt, tomorrow), None);
        assert_eq!(k.tick(yt, 10, tomorrow), None);
        assert_eq!(k.saved.used, 10);
    }

    #[test]
    fn bedtime_runs_over_midnight() {
        let k = kids(&["youtube.com"], 0, Some((20 * 60, 7 * 60)));
        let at = |h: u32, m: u32| k.verdict("https://youtube.com/", Now { minute: h * 60 + m, ..NOON });
        assert_eq!(at(19, 59), None);
        assert_eq!(at(20, 0), Some(Block::Bed));
        assert_eq!(at(3, 0), Some(Block::Bed));
        assert_eq!(at(7, 0), None);
        let day = kids(&["youtube.com"], 0, Some((9 * 60, 15 * 60)));
        assert_eq!(day.verdict("https://youtube.com/", NOON), Some(Block::Bed));
    }

    #[test]
    fn a_parent_can_give_fifteen_minutes_but_not_to_other_sites() {
        let mut k = kids(&["youtube.com"], 0, Some((0, 23 * 60)));
        assert_eq!(k.extend(NOON), Err("locked".into()));
        k.unlock("1234", NOON).unwrap();
        k.extend(NOON).unwrap();
        assert_eq!(k.verdict("https://youtube.com/", NOON), None);
        assert_eq!(k.verdict("https://reddit.com/", NOON), Some(Block::Site));
        let later = Now { unix: NOON.unix + 15 * 60, ..NOON };
        assert_eq!(k.verdict("https://youtube.com/", later), Some(Block::Bed));
        let back = Now { unix: NOON.unix - 3_600, ..NOON };
        assert_eq!(k.verdict("https://youtube.com/", back), Some(Block::Bed));
    }

    #[test]
    fn nothing_changes_without_the_pin() {
        let mut k = kids(&["youtube.com"], 30, None);
        assert_eq!(k.configure(false, Rules::default()), Err("locked".into()));
        assert_eq!(k.set_pin("0000", "x".into()), Err("locked".into()));
        assert!(k.saved.on);
        k.unlock("1234", NOON).unwrap();
        assert!(k.set_pin("12a4", "x".into()).is_err());
        k.set_pin("0000", "x".into()).unwrap();
        k.unlocked_at = None;
        assert_eq!(k.unlock("1234", NOON), Err("wrong".into()));
        assert_eq!(k.unlock("0000", NOON), Ok(()));
    }

    #[test]
    fn guessing_the_pin_gets_slower() {
        let mut k = kids(&[], 0, None);
        for _ in 0..4 {
            assert_eq!(k.unlock("9999", NOON), Err("wrong".into()));
        }
        assert_eq!(k.unlock("9999", NOON), Err("wait:30".into()));
        assert_eq!(k.unlock("1234", NOON), Err("wait:30".into()), "the right PIN waits too");
        let later = Now { unix: NOON.unix + 30, ..NOON };
        assert_eq!(k.unlock("9999", later), Err("wait:60".into()));
        let done = Now { unix: later.unix + 60, ..NOON };
        assert_eq!(k.unlock("1234", done), Ok(()));
        assert_eq!(k.saved.wrong, 0);
    }

    #[test]
    fn the_rules_survive_a_restart_and_the_pin_is_not_in_the_file() {
        let dir = std::env::temp_dir().join(format!("ts-kids-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("kids.json");
        let mut k = kids(&["youtube.com"], 45, Some((1200, 420)));
        k.file = Some(file.clone());
        k.tick("https://youtube.com/", 20, NOON);
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(!text.contains("1234"));
        let back: Saved = serde_json::from_str(&text).unwrap();
        assert!(back.on);
        assert_eq!(back.rules, k.saved.rules);
        assert_eq!(back.used, 20);
        k.unlock("1234", NOON).unwrap();
        k.file = Some(dir.join("gone").join("kids.json"));
        assert!(k.configure(false, Rules::default()).is_err());
        assert!(k.saved.on, "a change that was not saved did not happen");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_block_address_carries_the_page_escaped() {
        assert_eq!(
            blocked_query(Block::Site, "https://a.com/?x=1&kids=bed"),
            "?kids=site&page=https%3A%2F%2Fa.com%2F%3Fx%3D1%26kids%3Dbed"
        );
    }
}
