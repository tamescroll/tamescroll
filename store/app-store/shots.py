"""App Store screenshots (6.9-inch iPhone, 1320 x 2868) from the real
launcher build (app/dist), with Tauri's invoke stubbed.

    cd app && pnpm build && cd .. && python store/app-store/shots.py

The launcher is the same app/index.html the iPhone app ships; only the
native calls are answered here (platform list, the per-site switches
parsed from rules/*.txt). No live site is loaded, so no platform's
page, logo, thumbnails or people appear. Each page is drawn 62pt below
an iOS status bar (9:41), as on the 6.9-inch simulator.
"""
import base64
import functools
import http.server
import json
import re
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
DIST = ROOT / "app" / "dist"
IPAD = "--ipad" in __import__("sys").argv
OUT = Path(__file__).resolve().parent / ("screenshots-ipad" if IPAD else "screenshots")
# 6.9-inch iPhone 1320x2868, or 13-inch iPad 2064x2752.
W, H, TOP, DPR = (1032, 1376, 24, 2) if IPAD else (440, 956, 62, 3)
UA = ("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148" if IPAD
      else "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148")

PLATFORMS = [
    {"id": "youtube", "name": "YouTube", "url": "https://www.youtube.com/", "tint": "#FF0033", "ready": True},
    {"id": "reddit", "name": "Reddit", "url": "https://www.reddit.com/", "tint": "#FF4500", "ready": True},
    {"id": "x", "name": "X", "url": "https://x.com/home", "tint": "#71767B", "ready": True},
    {"id": "tiktok", "name": "TikTok", "url": "https://www.tiktok.com/following", "tint": "#FE2C55", "ready": True},
    {"id": "instagram", "name": "Instagram", "url": "https://www.instagram.com/", "tint": "#E1306C", "ready": True},
]
ALWAYS_ON = {"ads", "mobile_nags", "promoted"}
DEFAULT_SHOWN = {"watch_recs", "home_chips"}


def surfaces():
    out = {}
    for p in PLATFORMS:
        f = ROOT / "rules" / f"{p['id']}.txt"
        rows = []
        if f.exists():
            for line in f.read_text(encoding="utf-8").splitlines():
                m = re.match(r"\s*!surface:\s*(\S+)\s*(.*)", line)
                if m and m.group(1) not in ALWAYS_ON:
                    rows.append({"id": m.group(1), "label": m.group(2).strip(), "default_shown": m.group(1) in DEFAULT_SHOWN})
        out[p["id"]] = rows
    return out


STUB = """
(() => {
  const PLATFORMS = %s, SURFACES = %s;
  const answer = (cmd, args) => {
    switch (cmd) {
      case 'platforms': return PLATFORMS;
      case 'surfaces': return SURFACES[(args || {}).id] || [];
      case 'screens_status': return 'sealed';
      case 'refresh_rules': return 'rules up to date';
      case 'refresh_screens': return 'screens: up to date';
      case 'app_update_check': throw 'offline';
      default: return null;
    }
  };
  let n = 0;
  window.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args) => answer(cmd, args),
    transformCallback: () => ++n,
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
  };
  %s
})();
"""

STATUS = """<svg xmlns='http://www.w3.org/2000/svg' width='440' height='62' viewBox='0 0 440 62'>
<text x='70' y='38' font-family='-apple-system,SF Pro Text,Inter,sans-serif' font-size='17' font-weight='600' fill='%(fg)s' text-anchor='middle'>9:41</text>
<rect x='158' y='11' width='124' height='36' rx='18' fill='#000'/>
<g fill='%(fg)s'><rect x='318' y='30' width='3' height='5' rx='1'/><rect x='323' y='27' width='3' height='8' rx='1'/><rect x='328' y='24' width='3' height='11' rx='1'/><rect x='333' y='21' width='3' height='14' rx='1'/></g>
<path d='M345 25.5a11 11 0 0 1 15 0l-1.6 1.7a8.6 8.6 0 0 0-11.8 0z M348.3 29a6.3 6.3 0 0 1 8.4 0l-1.7 1.7a3.9 3.9 0 0 0-5 0z M350.6 32.4a2.6 2.6 0 0 1 3.8 0l-1.9 2z' fill='%(fg)s'/>
<rect x='368.5' y='22.5' width='24' height='12' rx='3.5' fill='none' stroke='%(fg)s' stroke-opacity='.4'/>
<rect x='370.5' y='24.5' width='20' height='8' rx='2' fill='%(fg)s'/>
<path d='M394 26.5v4a2 2 0 0 0 0-4z' fill='%(fg)s' fill-opacity='.4'/>
</svg>"""


def serve():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(DIST))
    handler.log_message = lambda *a: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


STATUS_IPAD = """<svg xmlns='http://www.w3.org/2000/svg' width='1032' height='24' viewBox='0 0 1032 24'>
<text x='22' y='17' font-family='-apple-system,SF Pro Text,Inter,sans-serif' font-size='13' font-weight='600' fill='%(fg)s'>9:41  Thu Dec 10</text>
<path d='M960 10.5a9 9 0 0 1 12.4 0l-1.3 1.4a7 7 0 0 0-9.8 0z M962.7 13.4a5.2 5.2 0 0 1 7 0l-1.4 1.4a3.2 3.2 0 0 0-4.2 0z M964.6 16.2a2.2 2.2 0 0 1 3.2 0l-1.6 1.7z' fill='%(fg)s'/>
<rect x='981.5' y='7.5' width='24' height='11' rx='3.5' fill='none' stroke='%(fg)s' stroke-opacity='.4'/>
<rect x='983.5' y='9.5' width='20' height='7' rx='2' fill='%(fg)s'/>
<path d='M1007 11.2v3.6a1.8 1.8 0 0 0 0-3.6z' fill='%(fg)s' fill-opacity='.4'/>
</svg>"""


def frame(browser, shot: bytes, bg: str, fg: str) -> bytes:
    """Status bar on top, the app below it, home indicator over it."""
    page = browser.new_page(viewport={"width": W, "height": H}, device_scale_factor=DPR)
    img = base64.b64encode(shot).decode()
    page.set_content(f"""<html><body style="margin:0;background:{bg};width:{W}px;height:{H}px;overflow:hidden;position:relative">
<div style="position:absolute;top:0;left:0">{(STATUS_IPAD if IPAD else STATUS) % {"fg": fg}}</div>
<img src="data:image/png;base64,{img}" style="position:absolute;top:{TOP}px;left:0;width:{W}px;height:{H - TOP}px">
<div style="position:absolute;bottom:8px;left:50%;transform:translateX(-50%);width:{320 if IPAD else 144}px;height:5px;border-radius:3px;background:{fg};opacity:.9"></div>
</body></html>""")
    out = page.screenshot()
    page.close()
    return out


def main():
    srv = serve()
    url = f"http://127.0.0.1:{srv.server_address[1]}/index.html"
    stub_base = (json.dumps(PLATFORMS), json.dumps(surfaces()))
    chosen = json.dumps([p["id"] for p in PLATFORMS] if IPAD else ["youtube", "reddit", "x"])
    done = f"localStorage.setItem('tamescroll.chosen', {json.dumps(chosen)});"
    # The home screenshot shows plain sites someone would pin, not the
    # platforms Tame Scroll tames (store review, 2026-12-12).
    favs = [("https://www.wikipedia.org/", "Wikipedia"), ("https://www.bbc.com/news", "BBC News"),
            ("https://www.khanacademy.org/", "Khan Academy"), ("https://www.gutenberg.org/", "Project Gutenberg"),
            ("https://weather.com/", "Weather"), ("https://www.allrecipes.com/", "Recipes")][: 6 if IPAD else 4]
    library = json.dumps({"bookmarks": [{"u": u, "t": t, "at": 1, "pin": True} for u, t in favs], "history": []})
    home = done + f"localStorage.setItem('tamescroll.library', {json.dumps(library)}); localStorage.setItem('tamescroll.favs.seeded', '1');"
    OUT.mkdir(exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")

        def page(seed: str):
            ctx = browser.new_context(viewport={"width": W, "height": H - TOP}, device_scale_factor=DPR,
                                      color_scheme="dark", reduced_motion="reduce", has_touch=True, is_mobile=True,
                                      user_agent=UA)
            ctx.add_init_script(STUB % (*stub_base, seed))
            p = ctx.new_page()
            p.goto(url)
            p.wait_for_timeout(1500)
            return ctx, p

        def save(name: str, p, fg="#ECEAE6"):
            bg = p.evaluate("getComputedStyle(document.body).backgroundColor")
            (OUT / name).write_bytes(frame(browser, p.screenshot(), bg, fg))
            print("wrote", OUT / name)

        # 1. Welcome (first run).
        ctx, p = page("")
        save("1-welcome.png", p)
        ctx.close()

        # 2. Home: search box and the user's sites.
        ctx, p = page(home)
        p.click("#ios-home-hide")
        p.wait_for_timeout(400)
        save("2-home.png", p)
        ctx.close()

        # 3-5. The tour's own screens, as a first run walks them.
        ctx, p = page("")
        p.click("#ob-start")
        p.wait_for_timeout(600)
        save("3-time.png", p)
        p.click("#ob-time-skip")
        p.wait_for_timeout(600)
        p.click("[data-why=family]")
        p.click("[data-why=sleep]")
        p.wait_for_timeout(300)
        save("4-why.png", p)
        p.click("#ob-why-skip")
        p.wait_for_timeout(600)
        for _ in range(3):
            step = p.evaluate("[...document.querySelectorAll('.ob-step')].find(e => !e.hidden)?.dataset.step")
            if step == "bar":
                break
            p.click(f"#ob-{step}-next")
            p.wait_for_timeout(600)
        save("5-bar.png", p)
        # 8. Blur: the tour's own step, women chosen.
        p.evaluate("document.querySelectorAll('.ob-step').forEach(e => e.hidden = e.dataset.step !== 'blur')")
        p.wait_for_timeout(400)
        p.click("[data-who=women]")
        p.wait_for_timeout(700)
        save("8-blur.png", p)
        ctx.close()

        # 6. Settings: what each site hides.
        ctx, p = page(done)
        p.click("#ios-home-hide")
        p.click("#ntp-settings")
        p.wait_for_timeout(600)
        save("6-settings.png", p)
        d = p.query_selector("#view-settings details")
        if d:
            d.evaluate("e => { e.open = true; e.scrollIntoView({block: 'start'}); window.scrollBy(0, -64); }")
            p.wait_for_timeout(400)
            save("7-site.png", p)
        ctx.close()

        browser.close()
    srv.shutdown()


if __name__ == "__main__":
    main()
