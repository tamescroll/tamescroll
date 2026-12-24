#!/usr/bin/env python3
"""App Store listing and review submission for Tame Scroll (iPhone app).

    appstore.py status            print what Apple has, change nothing
    appstore.py apply             write store/app-store/listing.json,
                                  the screenshots, age rating, category,
                                  review details and the build
    appstore.py apply --free      ...and set the price to free
    appstore.py submit            send the version for App Store review
    appstore.py cancel            pull the version back out of review
    appstore.py release           release a version approved for manual release

ONLY TOUCHES TAME SCROLL. The API key reaches every app on the team,
Hijri First included (CLAUDE.md, "THE APPLE KEY"). Every app id this
script uses comes from a bundle-id lookup checked against ALLOWED, and
`app_path` refuses any other id. App Privacy answers have no public API
and are set in App Store Connect by hand.

Reads APPLE_API_KEY, APPLE_API_ISSUER, APPLE_API_KEY_PATH (asc.py), and
APPSTORE_REVIEW_PHONE for the reviewer contact. Never prints a secret.
"""
import hashlib
import json
import os
import sys
import urllib.parse
import urllib.request
from pathlib import Path

from asc import ApiError, call

ALLOWED = {"app.tamescroll.client", "app.tamescroll.safari"}
BUNDLE = "app.tamescroll.client"
ROOT = Path(__file__).resolve().parents[2]
STORE = ROOT / "store" / "app-store"
L = json.loads((STORE / "listing.json").read_text(encoding="utf-8"))

AGE_LEVELS = ("NONE", "INFREQUENT_OR_MILD", "FREQUENT_OR_INTENSE")
AGE_SKIP = {"kidsAgeBand", "ageRatingOverride", "ageRatingOverrideV2", "koreaAgeRatingOverride", "developerAgeRatingInfoUrl", "seventeenPlus", "gracRatingClassificationNumber"}
mode = sys.argv[1] if len(sys.argv) > 1 else "status"
q = urllib.parse.urlencode


def find_app(bundle):
    assert bundle in ALLOWED, bundle
    data = call("GET", "/v1/apps?" + q({"filter[bundleId]": bundle}))["data"]
    data = [a for a in data if a["attributes"]["bundleId"] == bundle]
    return data[0] if data else None


app = find_app(BUNDLE)
if not app:
    sys.exit(f"no app with bundle ID {BUNDLE}")
APP = app["id"]


def app_path(app_id, rest=""):
    if app_id != APP:
        sys.exit("refusing an app that is not Tame Scroll")
    return f"/v1/apps/{app_id}{rest}"


def editable_version():
    vs = call("GET", app_path(APP, "/appStoreVersions?" + q({"filter[platform]": "IOS", "limit": 10})))["data"]
    for v in vs:
        if v["attributes"]["appStoreState"] in ("PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "INVALID_BINARY"):
            return v, vs
    return None, vs


def app_info():
    infos = call("GET", app_path(APP, "/appInfos"))["data"]
    live = ("READY_FOR_DISTRIBUTION", "READY_FOR_SALE")
    editable = [i for i in infos if i["attributes"].get("appStoreState") not in live and i["attributes"].get("state") not in live]
    return (editable or infos)[0]


def find_build():
    want = L["build"]
    q2 = q({"filter[app]": APP, "filter[preReleaseVersion.version]": want["version"], "sort": "-uploadedDate", "limit": 20})
    for b in call("GET", f"/v1/builds?{q2}")["data"]:
        if b["attributes"]["version"] == want["number"] or b["attributes"]["version"].endswith("." + want["number"]):
            return b
    return None


def status():
    a = app["attributes"]
    print(f"app: {a['name']} ({a['bundleId']}) sku={a.get('sku')} contentRights={a.get('contentRightsDeclaration')} locale={a.get('primaryLocale')}")
    info = app_info()
    print(f"appInfo: {info['attributes']}")
    for loc in call("GET", f"/v1/appInfos/{info['id']}/appInfoLocalizations")["data"]:
        print(f"  info loc: {loc['attributes']}")
    for rel in ("primaryCategory", "secondaryCategory"):
        try:
            print(f"  {rel}: {(call('GET', f'/v1/appInfos/' + info['id'] + '/' + rel, soft=True)['data'] or {}).get('id')}")
        except ApiError as e:
            print(f"  {rel}: {e.code}")
    age = call("GET", f"/v1/appInfos/{info['id']}/ageRatingDeclaration")["data"]
    print(f"  age rating: {age['attributes']}")
    v, vs = editable_version()
    for x in vs:
        print(f"version {x['attributes']['versionString']}: {x['attributes']['appStoreState']} release={x['attributes'].get('releaseType')} copyright={x['attributes'].get('copyright')}")
    if v:
        for loc in call("GET", f"/v1/appStoreVersions/{v['id']}/appStoreVersionLocalizations")["data"]:
            at = {k: (val[:60] + "...") if isinstance(val, str) and len(val) > 60 else val for k, val in loc["attributes"].items()}
            print(f"  version loc: {at}")
            for s in call("GET", f"/v1/appStoreVersionLocalizations/{loc['id']}/appScreenshotSets")["data"]:
                n = len(call("GET", f"/v1/appScreenshotSets/{s['id']}/appScreenshots")["data"])
                print(f"    screenshots {s['attributes']['screenshotDisplayType']}: {n}")
        try:
            b = call("GET", f"/v1/appStoreVersions/{v['id']}/build", soft=True)["data"]
            print(f"  build: {b and b['attributes']['version']}")
        except ApiError as e:
            print(f"  build: {e}")
        try:
            r = call("GET", f"/v1/appStoreVersions/{v['id']}/appStoreReviewDetail", soft=True)["data"]
            if r:
                ra = dict(r["attributes"])
                ra["contactPhone"] = "set" if ra.get("contactPhone") else None
                print(f"  review detail: {ra}")
        except ApiError as e:
            print(f"  review detail: none ({e.code})")
    print("newest builds:")
    for b in call("GET", "/v1/builds?" + q({"filter[app]": APP, "sort": "-uploadedDate", "limit": 5, "include": "preReleaseVersion"}))["data"]:
        ba = b["attributes"]
        print(f"  {ba['version']} {ba['processingState']} expired={ba.get('expired')} encryption={ba.get('usesNonExemptEncryption')} uploaded={ba['uploadedDate']}")
    try:
        ps = call("GET", app_path(APP, "/appPriceSchedule?include=manualPrices"), soft=True)
        print(f"price schedule: {ps['data']['id']} manual prices={len(ps.get('included', []))}")
    except ApiError as e:
        print(f"price schedule: none ({e.code})")
    try:
        av = call("GET", app_path(APP, "/appAvailabilityV2"), soft=True)
        print(f"availability: {av['data']['attributes']}")
    except ApiError as e:
        print(f"availability: none ({e.code})")
    for s in call("GET", app_path(APP, "/reviewSubmissions?" + q({"filter[platform]": "IOS", "limit": 5})))["data"]:
        print(f"review submission {s['id']}: {s['attributes']}")
    other = find_app("app.tamescroll.safari")
    print(f"safari app record: {other and other['attributes']['name']}")


def patch(kind, rid, attrs=None, rels=None):
    body = {"data": {"type": kind, "id": rid}}
    if attrs:
        body["data"]["attributes"] = attrs
    if rels:
        body["data"]["relationships"] = rels
    return call("PATCH", f"/v1/{kind}/{rid}", body)


def patch_dropping(kind, rid, attrs):
    """PATCH, dropping any attribute Apple says it does not know."""
    attrs = dict(attrs)
    for _ in range(40):
        try:
            return patch_soft(kind, rid, attrs)
        except ApiError as e:
            body = str(e)
            bad = [k for k in attrs if f'"/data/attributes/{k}"' in body]
            if not bad:
                print(f"  refused: {body[:500]}")
                raise
            for k in bad:
                if attrs[k] == "NONE":
                    attrs[k] = False  # an unanswered yes/no reads as null
                elif attrs[k] is False and k not in L["ageRating"]:
                    attrs[k] = "NONE"
                else:
                    print(f"  dropping {k}: Apple refused it")
                    attrs.pop(k)
    raise SystemExit(f"age rating: too many refusals, last tried {attrs}")


def patch_soft(kind, rid, attrs):
    return call("PATCH", f"/v1/{kind}/{rid}", {"data": {"type": kind, "id": rid, "attributes": attrs}}, soft=True)


def upload_screenshots(loc_id):
    for kind, folder in L["screenshotSets"].items():
        upload_set(loc_id, kind, folder)


def upload_set(loc_id, kind, folder):
    files = sorted((STORE / folder).glob("*.png"))
    sets = call("GET", f"/v1/appStoreVersionLocalizations/{loc_id}/appScreenshotSets")["data"]
    s = next((x for x in sets if x["attributes"]["screenshotDisplayType"] == kind), None)
    if s:
        for old in call("GET", f"/v1/appScreenshotSets/{s['id']}/appScreenshots")["data"]:
            call("DELETE", f"/v1/appScreenshots/{old['id']}")
    else:
        s = call("POST", "/v1/appScreenshotSets", {"data": {"type": "appScreenshotSets", "attributes": {"screenshotDisplayType": kind},
                 "relationships": {"appStoreVersionLocalization": {"data": {"type": "appStoreVersionLocalizations", "id": loc_id}}}}})["data"]
    for f in files:
        blob = f.read_bytes()
        shot = call("POST", "/v1/appScreenshots", {"data": {"type": "appScreenshots", "attributes": {"fileName": f.name, "fileSize": len(blob)},
                    "relationships": {"appScreenshotSet": {"data": {"type": "appScreenshotSets", "id": s["id"]}}}}})["data"]
        for op in shot["attributes"]["uploadOperations"]:
            part = blob[op["offset"]: op["offset"] + op["length"]]
            req = urllib.request.Request(op["url"], data=part, method=op["method"], headers={h["name"]: h["value"] for h in op["requestHeaders"]})
            urllib.request.urlopen(req).read()
        patch("appScreenshots", shot["id"], {"uploaded": True, "sourceFileChecksum": hashlib.md5(blob).hexdigest()})
        print(f"  {kind} {f.name} uploaded")


def apply(free):
    # App-level: content rights.
    call("PATCH", app_path(APP), {"data": {"type": "apps", "id": APP, "attributes": {"contentRightsDeclaration": L["contentRights"]}}})
    print("content rights set")

    v, _ = editable_version()
    if not v:
        v = call("POST", "/v1/appStoreVersions", {"data": {"type": "appStoreVersions", "attributes": {"platform": "IOS", "versionString": L["build"]["version"]},
                 "relationships": {"app": {"data": {"type": "apps", "id": APP}}}}})["data"]
        print(f"version {L['build']['version']} created")
    # A build can only be attached to the version with its own number.
    patch("appStoreVersions", v["id"], {"versionString": L["build"]["version"], "copyright": L["copyright"], "releaseType": L["releaseType"]})


    # App info (name, categories, age rating) can only change while an
    # editable copy exists; a new version makes one. On a live-only
    # app info the values already on sale stay as they are.
    info = app_info()
    live = ("READY_FOR_DISTRIBUTION", "READY_FOR_SALE")
    if info["attributes"].get("state") in live or info["attributes"].get("appStoreState") in live:
        print("app info is live and not editable: name, categories and age rating left as on sale")
    else:
        patch("appInfos", info["id"], rels={
            "primaryCategory": {"data": {"type": "appCategories", "id": L["primaryCategory"]}},
            "secondaryCategory": {"data": {"type": "appCategories", "id": L["secondaryCategory"]}},
        })
        print("categories set")
        for loc in call("GET", f"/v1/appInfos/{info['id']}/appInfoLocalizations")["data"]:
            if loc["attributes"]["locale"] == L["locale"]:
                patch("appInfoLocalizations", loc["id"], {"name": L["name"], "subtitle": L["subtitle"], "privacyPolicyUrl": L["privacyPolicyUrl"]})
                print("name, subtitle, privacy URL set")

        info_id = info["id"]
        age = call("GET", f"/v1/appInfos/{info_id}/ageRatingDeclaration")["data"]
        # Every question gets an explicit answer: the browser's own answers
        # from listing.json, every other level NONE and every yes/no false.
        attrs = {}
        for k, val in age["attributes"].items():
            if k in AGE_SKIP:
                continue
            if k in L["ageRating"]:
                attrs[k] = L["ageRating"][k]
            elif isinstance(val, bool):
                attrs[k] = False
            elif val is None or val in AGE_LEVELS:
                attrs[k] = "NONE"
        patch_dropping("ageRatingDeclarations", age["id"], attrs)
        print(f"age rating set: {call('GET', f'/v1/appInfos/{info_id}/ageRatingDeclaration')['data']['attributes']}")


    locs = call("GET", f"/v1/appStoreVersions/{v['id']}/appStoreVersionLocalizations")["data"]
    loc = next((x for x in locs if x["attributes"]["locale"] == L["locale"]), None)
    text = {k: L[k] for k in ("description", "keywords", "promotionalText", "supportUrl", "marketingUrl")}
    # Updates need "What's New"; the first version refuses the field.
    if L.get("whatsNew") and v["attributes"]["versionString"] != "0.1.151":
        text["whatsNew"] = L["whatsNew"]
    if loc:
        patch("appStoreVersionLocalizations", loc["id"], text)
    else:
        loc = call("POST", "/v1/appStoreVersionLocalizations", {"data": {"type": "appStoreVersionLocalizations", "attributes": {"locale": L["locale"], **text},
                   "relationships": {"appStoreVersion": {"data": {"type": "appStoreVersions", "id": v["id"]}}}}})["data"]
    print("description, keywords, URLs set")
    upload_screenshots(loc["id"])

    b = find_build()
    if not b:
        sys.exit(f"no build {L['build']['version']} ({L['build']['number']})")
    call("PATCH", f"/v1/appStoreVersions/{v['id']}/relationships/build", {"data": {"type": "builds", "id": b["id"]}})
    print(f"build {b['attributes']['version']} attached")

    phone = os.environ.get("APPSTORE_REVIEW_PHONE", "").strip()
    r = L["review"]
    detail = {"contactFirstName": r["firstName"], "contactLastName": r["lastName"], "contactEmail": r["email"],
              "demoAccountRequired": False, "notes": r["notes"]}
    if phone:
        detail["contactPhone"] = phone
    try:
        if not phone:
            raise LookupError
        cur = call("GET", f"/v1/appStoreVersions/{v['id']}/appStoreReviewDetail", soft=True)["data"]
    except ApiError:
        cur = None
    except LookupError:
        cur = False
    if cur is False:
        print("review details SKIPPED: no APPSTORE_REVIEW_PHONE secret")
    elif cur:
        patch("appStoreReviewDetails", cur["id"], detail)
        print("review details set")
    else:
        call("POST", "/v1/appStoreReviewDetails", {"data": {"type": "appStoreReviewDetails", "attributes": detail,
             "relationships": {"appStoreVersion": {"data": {"type": "appStoreVersions", "id": v["id"]}}}}})
        print("review details set")

    if free:
        pts = call("GET", app_path(APP, "/appPricePoints?" + q({"filter[territory]": "USA", "limit": 200})))["data"]
        zero = next(p for p in pts if float(p["attributes"]["customerPrice"]) == 0)
        call("POST", "/v1/appPriceSchedules", {
            "data": {"type": "appPriceSchedules", "relationships": {
                "app": {"data": {"type": "apps", "id": APP}},
                "baseTerritory": {"data": {"type": "territories", "id": "USA"}},
                "manualPrices": {"data": [{"type": "appPrices", "id": "${free}"}]}}},
            "included": [{"type": "appPrices", "id": "${free}", "attributes": {"startDate": None},
                          "relationships": {"appPricePoint": {"data": {"type": "appPricePoints", "id": zero["id"]}}}}]})
        print("price set: free")

    try:
        call("GET", app_path(APP, "/appAvailabilityV2"), soft=True)
        print("availability already set")
    except ApiError:
        # Apple wants every territory named, each available or not.
        terr = [t["id"] for t in call("GET", "/v1/territories?limit=200")["data"]]
        call("POST", "/v2/appAvailabilities", {
            "data": {"type": "appAvailabilities", "attributes": {"availableInNewTerritories": False},
                     "relationships": {"app": {"data": {"type": "apps", "id": APP}},
                                       "territoryAvailabilities": {"data": [{"type": "territoryAvailabilities", "id": "${%s}" % t} for t in terr]}}},
            "included": [{"type": "territoryAvailabilities", "id": "${%s}" % t, "attributes": {"available": t not in L["skipTerritories"]},
                          "relationships": {"territory": {"data": {"type": "territories", "id": t}}}} for t in terr]})
        print(f"availability set: {len(terr) - len(L['skipTerritories'])} territories (not {', '.join(L['skipTerritories'])})")


def submit():
    v, _ = editable_version()
    if not v:
        sys.exit("no editable version to submit")
    open_subs = call("GET", app_path(APP, "/reviewSubmissions?" + q({"filter[platform]": "IOS", "filter[state]": "READY_FOR_REVIEW", "limit": 5})))["data"]
    sub = open_subs[0] if open_subs else call("POST", "/v1/reviewSubmissions", {"data": {"type": "reviewSubmissions", "attributes": {"platform": "IOS"},
                                                "relationships": {"app": {"data": {"type": "apps", "id": APP}}}}})["data"]
    try:
        call("POST", "/v1/reviewSubmissionItems", {"data": {"type": "reviewSubmissionItems", "relationships": {
            "reviewSubmission": {"data": {"type": "reviewSubmissions", "id": sub["id"]}},
            "appStoreVersion": {"data": {"type": "appStoreVersions", "id": v["id"]}}}}}, soft=True)
    except ApiError as e:
        if "already" not in str(e).lower():
            sys.exit(f"adding the version to the submission: {e}")
    out = patch("reviewSubmissions", sub["id"], {"submitted": True})
    print(f"submitted for review: {out['data']['attributes']}")


def cancel():
    subs = call("GET", app_path(APP, "/reviewSubmissions?" + q({"filter[platform]": "IOS", "filter[state]": "WAITING_FOR_REVIEW,IN_REVIEW", "limit": 5})))["data"]
    if not subs:
        print("nothing in review to pull")
    for sub in subs:
        out = patch("reviewSubmissions", sub["id"], {"canceled": True})
        print(f"pulled from review: {out['data']['attributes']}")


def release():
    """Puts an approved version that waits for a manual release on sale."""
    vs = call("GET", app_path(APP, "/appStoreVersions?" + q({"filter[platform]": "IOS", "filter[appStoreState]": "PENDING_DEVELOPER_RELEASE", "limit": 5})))["data"]
    if not vs:
        sys.exit("no approved version is waiting for release")
    for v in vs:
        call("POST", "/v1/appStoreVersionReleaseRequests", {"data": {"type": "appStoreVersionReleaseRequests",
             "relationships": {"appStoreVersion": {"data": {"type": "appStoreVersions", "id": v["id"]}}}}})
        print(f"released {v['attributes']['versionString']}")


if mode == "status":
    status()
elif mode == "apply":
    apply("--free" in sys.argv)
    status()
elif mode == "release":
    release()
    status()
elif mode == "cancel":
    cancel()
    status()
elif mode == "submit":
    submit()
    status()
else:
    sys.exit(__doc__)
