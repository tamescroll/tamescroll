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
SHOTS = HERE / "screenshots"
OUT = HERE / "marketing"
ASSETS = ROOT / "app" / "dist" / "assets"
W, H = 440, 956  # points; x3 = 1320 x 2868

SLIDES = [
    ("2-home.png", "A calm browser · Free · Open source", "The web,<br>without the feeds.",
     "The sites you already use, minus the parts built to keep you scrolling."),
    ("7-site.png", "You decide", "Every feed<br>starts hidden.",
     "One plain switch for each part of a page. Bring back only what you want."),
    ("5-bar.png", "Any site", "One bar<br>on every site.",
     "Home, the address and that site's settings. It folds away as you scroll."),
    ("3-time.png", "Your time", "Years back,<br>not minutes.",
     "See what endless feeds cost, and choose what to give that time to."),
    ("1-welcome.png", "Private by design", "No account.<br>Nothing tracked.",
     "No analytics, no advertising ID. Your settings stay on your iPhone."),
]


def font(name: str) -> str:
    f = next(ASSETS.glob(name))
    return "data:font/woff2;base64," + base64.b64encode(f.read_bytes()).decode()


def page_html(shot: Path, eyebrow: str, title: str, body: str) -> str:
    img = "data:image/png;base64," + base64.b64encode(shot.read_bytes()).decode()
    return f"""<html><head><style>
@font-face {{ font-family: Spectral; src: url({font('spectral-latin-500-normal-*.woff2')}); font-weight: 500; }}
@font-face {{ font-family: Inter; src: url({font('inter-latin-400-normal-*.woff2')}); font-weight: 400; }}
@font-face {{ font-family: Inter; src: url({font('inter-latin-600-normal-*.woff2')}); font-weight: 600; }}
html, body {{ margin: 0; width: {W}px; height: {H}px; overflow: hidden; }}
body {{ background: radial-gradient(120% 70% at 50% 0%, #faf8f4 0%, #f3f2ed 60%, #ebe8e1 100%);
  font-family: Inter, sans-serif; color: #1f1e1b; text-align: center; position: relative; }}
.eyebrow {{ margin-top: 62px; font-size: 11.5px; font-weight: 600; letter-spacing: .24em; text-transform: uppercase; color: #8d897f; }}
h1 {{ font-family: Spectral, serif; font-weight: 500; font-size: 43px; line-height: 1.04; letter-spacing: -.01em; margin: 14px 24px 0; }}
p {{ font-size: 15.5px; line-height: 1.45; color: #6b675e; margin: 14px 46px 0; }}
.phone {{ position: absolute; left: 50%; top: 318px; width: 318px; height: 691px; transform: translateX(-50%);
  border-radius: 54px; background: #0e0e0d; padding: 9px; box-sizing: border-box;
  box-shadow: 0 0 0 1.5px #5d5a54, 0 0 0 3px #2a2926, 0 40px 70px -20px rgba(40,34,24,.45), 0 10px 24px rgba(40,34,24,.18); }}
.phone img {{ width: 100%; height: 100%; border-radius: 45px; display: block; object-fit: cover; object-position: top; }}
.btn {{ position: absolute; width: 4px; background: #3a3833; border-radius: 2px; }}
</style></head><body>
<div class="eyebrow">{eyebrow}</div>
<h1>{title}</h1>
<p>{body}</p>
<div class="phone"><img src="{img}">
  <div class="btn" style="left:-5px;top:118px;height:30px"></div>
  <div class="btn" style="left:-5px;top:170px;height:56px"></div>
  <div class="btn" style="left:-5px;top:238px;height:56px"></div>
  <div class="btn" style="right:-5px;top:196px;height:88px"></div>
</div>
</body></html>"""


def main():
    OUT.mkdir(exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        page = browser.new_page(viewport={"width": W, "height": H}, device_scale_factor=3)
        for i, (shot, eyebrow, title, body) in enumerate(SLIDES, 1):
            page.set_content(page_html(SHOTS / shot, eyebrow, title, body))
            page.wait_for_timeout(300)
            name = OUT / f"{i}-{shot.split('-', 1)[1]}"
            page.screenshot(path=str(name))
            print("wrote", name)
        browser.close()


if __name__ == "__main__":
    main()
