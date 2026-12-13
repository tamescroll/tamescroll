#!/usr/bin/env python3
"""Drive the iPhone app in the simulator for the App Store preview footage.

Apple's preview rules want footage captured from the app itself, with no
hands or devices, so this records the simulator screen (simctl recordVideo)
while idb taps and swipes the way a person would. Every step also saves a
screenshot and the accessibility tree, so the next run can aim taps by
label instead of guessing coordinates.

  drive.py <udid> <bundle-id> <out-dir>
"""
import json
import os
import signal
import subprocess
import sys
import time

UDID, BUNDLE, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(OUT, exist_ok=True)
LOG = open(os.path.join(OUT, "drive-log.txt"), "a")
STEP = [0]


def log(*a):
    line = " ".join(str(x) for x in a)
    print(line, flush=True)
    LOG.write(line + "\n")
    LOG.flush()


def run(*cmd, check=False):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode and check:
        log("FAILED", cmd, r.stderr[-600:])
    return r


def idb(*a):
    return run("idb", *a, "--udid", UDID)


def tree():
    r = idb("ui", "describe-all", "--json")
    try:
        data = json.loads(r.stdout)
    except Exception:
        try:
            data = [json.loads(l) for l in r.stdout.splitlines() if l.strip()]
        except Exception:
            data = []
    return data if isinstance(data, list) else [data]


def snap(name):
    STEP[0] += 1
    base = os.path.join(OUT, f"{STEP[0]:02d}-{name}")
    run("xcrun", "simctl", "io", UDID, "screenshot", base + ".png")
    t = tree()
    with open(base + ".json", "w") as f:
        json.dump(t, f, indent=1)
    labels = [(e.get("AXLabel") or e.get("title") or "", e.get("type")) for e in t]
    log(f"[{STEP[0]:02d} {name}]", [l for l in labels if l[0]][:40])
    return t


def find(t, *names):
    for want in names:
        for e in t:
            lab = (e.get("AXLabel") or e.get("title") or "").strip()
            if lab and lab.lower() == want.lower():
                return e
        for e in t:
            lab = (e.get("AXLabel") or e.get("title") or "").strip()
            if lab and want.lower() in lab.lower():
                return e
    return None


def centre(e):
    f = e.get("frame") or {}
    return f.get("x", 0) + f.get("width", 0) / 2, f.get("y", 0) + f.get("height", 0) / 2


def tap_label(*names, wait=1.5):
    t = tree()
    e = find(t, *names)
    if not e:
        log("no element for", names)
        return False
    x, y = centre(e)
    log("tap", names, "->", (e.get("AXLabel") or e.get("title")), round(x), round(y))
    idb("ui", "tap", str(round(x)), str(round(y)))
    time.sleep(wait)
    return True


def swipe(x1, y1, x2, y2, dur=0.35, wait=1.2):
    idb("ui", "swipe", str(x1), str(y1), str(x2), str(y2), "--duration", str(dur))
    time.sleep(wait)


class Recording:
    def __init__(self, name):
        self.path = os.path.join(OUT, name + ".mp4")
        self.p = subprocess.Popen(
            ["xcrun", "simctl", "io", UDID, "recordVideo", "--codec=h264", "--force", self.path],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        time.sleep(2)

    def stop(self):
        self.p.send_signal(signal.SIGINT)
        try:
            self.p.wait(timeout=30)
        except subprocess.TimeoutExpired:
            self.p.kill()
        log("recorded", self.path, os.path.getsize(self.path) if os.path.exists(self.path) else "MISSING")


def relaunch(*args):
    run("xcrun", "simctl", "terminate", UDID, BUNDLE)
    time.sleep(1)
    run("xcrun", "simctl", "launch", UDID, BUNDLE, *args, check=True)


def tap(x, y, wait=2.0, why=""):
    log("tap", why, x, y)
    idb("ui", "tap", str(x), str(y))
    time.sleep(wait)


def reinstall():
    app = os.environ["TS_APP"]
    run("xcrun", "simctl", "terminate", UDID, BUNDLE)
    run("xcrun", "simctl", "uninstall", UDID, BUNDLE)
    run("xcrun", "simctl", "install", UDID, app, check=True)


# The web view's buttons are not in idb's accessibility tree (run 2 found
# only the native top bar), so taps aim by point on the 440x956 screen.
GET_STARTED = (220, 788)
SKIP = (220, 841)

# --- Take 1: the tour, then each step of setup --------------------------
reinstall()
rec = Recording("take1-tour")
relaunch()
time.sleep(14)  # the tour's own demo plays: a feed folding away
snap("tour")
tap(*GET_STARTED, wait=3, why="get started")
for i in range(7):
    snap(f"setup-{i}")
    tap(*GET_STARTED, wait=3, why="primary button")
snap("after-setup")
time.sleep(2)
rec.stop()

# --- Take 2: skip setup, the launcher, then poke around -----------------
reinstall()
rec = Recording("take2-launcher")
relaunch()
time.sleep(8)
tap(*SKIP, wait=5, why="skip")
snap("launcher")
swipe(220, 700, 220, 350, wait=2)
snap("launcher-scrolled")
swipe(220, 350, 220, 750, wait=2)
for y in (300, 420, 540, 660):
    tap(110, y, wait=6, why="tile guess")
    snap(f"after-tap-{y}")
    relaunch()
    time.sleep(6)
rec.stop()

# --- Take 3: short videos, opened straight, swipe up --------------------
rec = Recording("take3-shorts")
relaunch("--ts-open=youtube", "--ts-page=https://m.youtube.com/shorts")
time.sleep(25)
snap("shorts")
for _ in range(2):
    swipe(215, 760, 215, 200, wait=2)
snap("shorts-after-swipes")
rec.stop()
log("done")
