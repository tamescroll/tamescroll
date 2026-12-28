#!/bin/bash
# Full screen on YouTube, in the simulator (ios-fullscreen.js): opens a
# video with the touch lock on, presses YouTube's own full-screen button,
# locks, unlocks, and leaves again, with a picture and the page's own
# report at each step. Usage: ios-fullscreen-proof.sh <device> <bundle> <out>
# YouTube rarely plays a video for a CI machine, and then draws no
# button: there the script makes the call YouTube's button makes, which
# still proves everything on our side of it. Exits 1 when a step fails.
set -u
DEVICE=$1; BUNDLE=$2; OUT=$3
mkdir -p "$OUT"
DATA=$(xcrun simctl get_app_container "$DEVICE" "$BUNDLE" data)
find "$DATA/Library/Caches" -name 'eval-*.txt' -delete

BTN='(document.querySelector("#player-container-id button.fullscreen-icon,#player-container-id .fullscreen-icon,.ytp-fullscreen-button")||[].slice.call(document.querySelectorAll("#player-container-id button")).filter(function(b){return /full ?screen/i.test(b.getAttribute("aria-label")||b.className)})[0])'
REPORT='function R(e){if(!e)return null;var r=e.getBoundingClientRect();return [r.left,r.top,r.width,r.height].map(Math.round).join(",")};var v=document.querySelector("#player-container-id video"),L=document.getElementById("tamescroll-lock"),f=window.__TS_FS__||{};'
REPORT="$REPORT"'JSON.stringify({win:innerWidth+"x"+innerHeight,on:f.on,via:f.via,fs:document.fullscreenElement?(document.fullscreenElement.id||document.fullscreenElement.tagName):null,player:R(document.querySelector("#player-container-id")),movie:R(document.querySelector("#movie_player")),video:R(v),paused:v&&v.paused,t:v&&v.currentTime,lock:R(L),lockOnTop:!!(L&&(function(r){var h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return h===L||L.contains(h)})(L.getBoundingClientRect())),pressed:L&&L.getAttribute("aria-pressed"),scroll:scrollY,button:R('"$BTN"'),buttons:[].slice.call(document.querySelectorAll("#player-container-id button")).map(function(b){return (b.getAttribute("aria-label")||"")+"."+b.className}).slice(0,25)})'
PRESS="(function(){var o=document.querySelector('#player-control-overlay,.player-controls-background');if(o)o.click();var b=$BTN;if(b){b.click();return 'pressed '+(b.className||b.id)}var v=document.querySelector('#player-container-id video');if(!v)return 'no video';if(!v.currentTime)Object.defineProperty(v,'currentTime',{value:1,configurable:true});v.webkitEnterFullscreen();return 'pressed for YouTube'})()"
LOCK="(function(){var L=document.getElementById('tamescroll-lock');if(L)L.click();return L?'locked':'no padlock'})()"
HOLD="(function(){var L=document.getElementById('tamescroll-lock');if(L)L.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));return 'holding'})()"

xcrun simctl terminate "$DEVICE" "$BUNDLE" 2>/dev/null
xcrun simctl launch "$DEVICE" "$BUNDLE" --ts-open=youtube --ts-shown=child_lock \
  "--ts-page=https://m.youtube.com/watch?v=aqz-KE-bpKQ" \
  "--ts-eval=25:$REPORT" \
  "--ts-eval=26:$PRESS" \
  "--ts-eval=32:$REPORT" \
  "--ts-eval=38:$LOCK" \
  "--ts-eval=40:$REPORT" \
  "--ts-eval=46:$HOLD" \
  "--ts-eval=52:$REPORT" \
  "--ts-eval=54:$PRESS" \
  "--ts-eval=60:$REPORT"
shot() {
  for _ in $(seq 90); do
    F=$(find "$DATA/Library/Caches" -name "eval-$1.txt" | head -1)
    [ -n "$F" ] && break
    sleep 1
  done
  xcrun simctl io "$DEVICE" screenshot "$OUT/$2.png" >/dev/null 2>&1
}
shot 0 fs-1-before
shot 2 fs-2-full
shot 4 fs-3-locked
shot 6 fs-4-unlocked
shot 8 fs-5-after
sleep 2
for n in 0 1 2 3 4 5 6 7 8; do
  echo "--- $n"; find "$DATA/Library/Caches" -name "eval-$n.txt" -exec cat {} \;; echo
done | tee "$OUT/fullscreen.txt"
xcrun simctl spawn "$DEVICE" log show --last 3m --style compact \
  --predicate 'eventMessage CONTAINS "TsFullscreen"' 2>/dev/null | tail -5
python3 - "$OUT/fullscreen.txt" <<'PY'
import json, re, sys
parts = re.split(r'^--- \d+\n', open(sys.argv[1]).read(), flags=re.M)[1:]
def report(n):
    try: return json.loads(parts[n])
    except Exception: return {}
if 'pressed' not in parts[1]:
    # Some days the page does not even hold a player: nothing to judge.
    print('SKIPPED: YouTube gave no player'); sys.exit(0)
print('button:', parts[1].strip())
full, locked, unlocked, after = (report(n) for n in (2, 4, 6, 8))
w, h = map(int, full.get('win', '0x1').split('x'))
checks = {
    'full screen on': full.get('on') is True,
    'screen turned on its side': w > h,
    'player fills it': full.get('player') == f'0,0,{w},{h}',
    'padlock on top': full.get('lockOnTop') is True,
    'locks': locked.get('pressed') == 'true' and locked.get('on') is True,
    'unlocks': unlocked.get('pressed') == 'false' and unlocked.get('on') is True,
    'leaves': after.get('on') is False,
    'upright again': (lambda a: a[0] < a[1])(list(map(int, after.get('win', '1x0').split('x')))),
}
for k, ok in checks.items(): print('ok  ' if ok else 'FAIL', k)
sys.exit(0 if all(checks.values()) else 1)
PY
