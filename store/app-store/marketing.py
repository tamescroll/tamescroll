"""Marketing-style App Store screenshots (6.9-inch iPhone, 1320 x 2868):
a caption over an iPhone frame holding the real screen from shots.py.

    python store/app-store/shots.py && python store/app-store/marketing.py

Writes store/app-store/marketing/*.png. Same look as the Play set
(store/play/en-US/images/phoneScreenshots): paper background, Spectral
headline, Inter body. The phone is an iPhone outline with the Dynamic
Island the screen itself already carries.
"""
import base64
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
IPAD = "--ipad" in __import__("sys").argv
SHOTS = HERE / ("screenshots-ipad" if IPAD else "screenshots")
OUT = HERE / ("marketing-ipad" if IPAD else "marketing")
ASSETS = ROOT / "app" / "dist" / "assets"
# points: x3 = 1320 x 2868 (6.9-inch iPhone), x2 = 2064 x 2752 (13-inch iPad)
W, H, DPR = (1032, 1376, 2) if IPAD else (440, 956, 3)
# eyebrow, headline, body sizes; device top, width, height, bezel, radius
T = (17, 84, 25) if IPAD else (11.5, 43, 15.5)
D = (372, 960, 1280, 20, 50) if IPAD else (318, 318, 691, 9, 54)

SLIDES = [
    ("2-home.png", "A calm browser · Free · Open source", "The web,<br>without the feeds.",
     "The sites you already use, minus the parts built to keep you scrolling."),
    ("8-blur.png", "Pictures", "Blur what you’d<br>rather not see.",
     "Optional and off until you choose. Each picture is checked on your " + ("iPad" if IPAD else "iPhone") + ", never sent."),
    ("5-bar.png", "Any site", "One bar<br>on every site.",
     "Home, the address and that site's settings. It folds away as you scroll."),
    ("3-time.png", "Your time", "Years back,<br>not minutes.",
     "See what endless feeds cost, and choose what to give that time to."),
    ("1-welcome.png", "Private by design", "No account.<br>Nothing tracked.",
     "No analytics, no advertising ID. Your settings stay on your " + ("iPad." if IPAD else "iPhone.")),
]


def font(name: str) -> str:
    f = next(ASSETS.glob(name))
    return "data:font/woff2;base64," + base64.b64encode(f.read_bytes()).decode()


BUTTONS = ("""
  <div class="btn" style="right:-5px;top:90px;height:60px"></div>
  <div class="btn" style="right:-5px;top:162px;height:60px"></div>""" if IPAD else """
  <div class="btn" style="left:-5px;top:118px;height:30px"></div>
  <div class="btn" style="left:-5px;top:170px;height:56px"></div>
  <div class="btn" style="left:-5px;top:238px;height:56px"></div>
  <div class="btn" style="right:-5px;top:196px;height:88px"></div>""")


def page_html(shot: Path, eyebrow: str, title: str, body: str) -> str:
    img = "data:image/png;base64," + base64.b64encode(shot.read_bytes()).decode()
    return f"""<html><head><style>
@font-face {{ font-family: Spectral; src: url({font('spectral-latin-500-normal-*.woff2')}); font-weight: 500; }}
@font-face {{ font-family: Inter; src: url({font('inter-latin-400-normal-*.woff2')}); font-weight: 400; }}
@font-face {{ font-family: Inter; src: url({font('inter-latin-600-normal-*.woff2')}); font-weight: 600; }}
html, body {{ margin: 0; width: {W}px; height: {H}px; overflow: hidden; }}
body {{ background: radial-gradient(120% 70% at 50% 0%, #faf8f4 0%, #f3f2ed 60%, #ebe8e1 100%);
  font-family: Inter, sans-serif; color: #1f1e1b; text-align: center; position: relative; }}
.eyebrow {{ margin-top: {70 if IPAD else 62}px; font-size: {T[0]}px; font-weight: 600; letter-spacing: .24em; text-transform: uppercase; color: #8d897f; }}
h1 {{ font-family: Spectral, serif; font-weight: 500; font-size: {T[1]}px; line-height: 1.04; letter-spacing: -.01em; margin: 14px 24px 0; }}
p {{ font-size: {T[2]}px; line-height: 1.45; color: #6b675e; margin: 14px auto 0; text-wrap: balance; max-width: {820 if IPAD else 348}px; }}
.phone {{ position: absolute; left: 50%; top: {D[0]}px; width: {D[1]}px; height: {D[2]}px; transform: translateX(-50%);
  border-radius: {D[4]}px; background: #0e0e0d; padding: {D[3]}px; box-sizing: border-box;
  box-shadow: 0 0 0 1.5px #5d5a54, 0 0 0 3px #2a2926, 0 40px 70px -20px rgba(40,34,24,.45), 0 10px 24px rgba(40,34,24,.18); }}
.phone img {{ width: 100%; height: 100%; border-radius: {D[4] - D[3]}px; display: block; object-fit: cover; object-position: top; }}
.btn {{ position: absolute; width: 4px; background: #3a3833; border-radius: 2px; }}
</style></head><body>
<div class="eyebrow">{eyebrow}</div>
<h1>{title}</h1>
<p>{body}</p>
<div class="phone"><img src="{img}">{BUTTONS}</div>
</body></html>"""


def main():
    OUT.mkdir(exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        page = browser.new_page(viewport={"width": W, "height": H}, device_scale_factor=DPR)
        for i, (shot, eyebrow, title, body) in enumerate(SLIDES, 1):
            page.set_content(page_html(SHOTS / shot, eyebrow, title, body))
            page.wait_for_timeout(300)
            name = OUT / f"{i}-{shot.split('-', 1)[1]}"
            page.screenshot(path=str(name))
            print("wrote", name)
        browser.close()


if __name__ == "__main__":
    main()
