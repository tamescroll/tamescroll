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

CONTINUE = (220, 788)
SLEEP_CHIP = (108, 600)
SLIDER_KNOB = (80, 648)
SLIDER_6H = (220, 648)
SEARCH_BOX = (200, 252)

# --- Take 1: the tour, then setup with the slider pulled to 6 hours ------
reinstall()
rec = Recording("take1-setup")
relaunch()
time.sleep(14)
snap("tour")
tap(*GET_STARTED, wait=3, why="get started")
snap("hours-2")
idb("ui", "swipe", str(SLIDER_KNOB[0]), str(SLIDER_KNOB[1]), str(SLIDER_6H[0]), str(SLIDER_6H[1]),
    "--duration", "2.5", "--delta", "4")
time.sleep(3)
snap("hours-6")
tap(*CONTINUE, wait=3, why="continue")
snap("give-time")
tap(*SLEEP_CHIP, wait=1.5, why="sleep chip")
snap("sleep-picked")
tap(*CONTINUE, wait=3, why="continue")
for i in range(5):
    snap(f"setup-next-{i}")
    tap(*CONTINUE, wait=3, why="continue")
snap("after-setup")
time.sleep(3)
rec.stop()

# --- Take 2: the launcher, search a site ---------------------------------
rec = Recording("take2-search")
relaunch()
time.sleep(8)
snap("launcher")
tap(*SEARCH_BOX, wait=1.5, why="search box")
idb("ui", "text", "wikipedia.org")
time.sleep(1)
idb("ui", "key", "40")  # return
time.sleep(10)
snap("site")
swipe(220, 760, 220, 300, wait=2)
snap("site-scrolled")
rec.stop()
log("done")
