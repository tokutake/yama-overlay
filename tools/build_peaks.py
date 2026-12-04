#!/usr/bin/env python3
"""Build data/peaks/*.json (1-degree tiles of Japanese peaks) from OpenStreetMap.

usage:
  build_peaks.py                     fetch all of Japan from the Overpass API (needs network)
  build_peaks.py --from-json F...    convert existing Overpass JSON files instead (offline)

Each tile file data/peaks/<lat>_<lon>.json holds [[name, ele_m, lat, lon], ...] for peaks whose
floor(lat), floor(lon) is <lat>, <lon>. data/peaks/index.json lists the tiles and the counts.
Only peaks with a name and a usable elevation are kept (the overlay needs the height).
Data: (c) OpenStreetMap contributors, ODbL.
"""
import json, math, os, re, sys, time, urllib.parse, urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
OUT = os.path.join(ROOT, "data", "peaks")
MIRRORS = ["https://overpass-api.de/api/interpreter",
           "https://overpass.private.coffee/api/interpreter",
           "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]
# Japan, split into 2x2 degree boxes so each query stays small
LAT0, LAT1, LON0, LON1, STEP = 20, 46, 122, 154, 2


def parse_ele(v):
    if v is None:
        return None
    m = re.match(r"^\s*(-?[0-9][0-9,]*(?:\.[0-9]+)?)\s*(m|ｍ|メートル)?\s*$", str(v))
    if not m:
        return None
    e = float(m.group(1).replace(",", ""))
    return e if -100 < e < 4000 else None  # Japan's highest is 3776m


def peak_rows(elements):
    rows = {}
    for e in elements:
        t = e.get("tags") or {}
        name = t.get("name") or t.get("name:ja")
        ele = parse_ele(t.get("ele"))
        if e.get("type") != "node" or not name or ele is None:
            continue
        rows[e["id"]] = [name, round(ele, 1), round(e["lat"], 5), round(e["lon"], 5)]
    return rows


def query(s, w, n, e):
    q = (f'[out:json][timeout:180];area["ISO3166-1"="JP"][admin_level=2]->.jp;'
         f'(node["natural"="peak"]["name"](area.jp)({s},{w},{n},{e});'
         f'node["natural"="volcano"]["name"](area.jp)({s},{w},{n},{e}););out body qt;')
    body = urllib.parse.urlencode({"data": q}).encode()
    last = None
    for attempt in range(4):
        for url in MIRRORS:
            try:
                req = urllib.request.Request(url, data=body, headers={"User-Agent": "yama-overlay-data-build"})
                with urllib.request.urlopen(req, timeout=240) as r:
                    return json.load(r)["elements"]
            except Exception as ex:  # try the next mirror, then back off
                last = ex
                print(f"  {url}: {ex}", file=sys.stderr)
        time.sleep(30 * (attempt + 1))
    raise RuntimeError(f"all mirrors failed for {s},{w},{n},{e}: {last}")


def write_tiles(rows):
    tiles = {}
    for r in rows.values():
        tiles.setdefault(f"{math.floor(r[2])}_{math.floor(r[3])}", []).append(r)
    os.makedirs(OUT, exist_ok=True)
    for f in os.listdir(OUT):
        if f.endswith(".json"):
            os.remove(os.path.join(OUT, f))
    for k, v in tiles.items():
        v.sort(key=lambda r: (-r[1], r[0]))
        with open(os.path.join(OUT, k + ".json"), "w", encoding="utf-8") as fh:
            json.dump(v, fh, ensure_ascii=False, separators=(",", ":"))
    index = {"source": "OpenStreetMap contributors (ODbL)", "generated": time.strftime("%Y-%m-%d"),
             "count": len(rows), "tiles": {k: len(v) for k, v in sorted(tiles.items())}}
    with open(os.path.join(OUT, "index.json"), "w", encoding="utf-8") as fh:
        json.dump(index, fh, ensure_ascii=False, indent=0)
    print(f"{len(rows)} peaks in {len(tiles)} tiles -> {OUT}")


def main(argv):
    rows = {}
    if argv[:1] == ["--from-json"]:
        for f in argv[1:]:
            rows.update(peak_rows(json.load(open(f, encoding="utf-8"))["elements"]))
    else:
        for s in range(LAT0, LAT1, STEP):
            for w in range(LON0, LON1, STEP):
                els = query(s, w, s + STEP, w + STEP)
                got = peak_rows(els)
                print(f"{s},{w}: {len(els)} elements, {len(got)} usable")
                rows.update(got)
                time.sleep(2)
        if len(rows) < 10000:  # sanity check: Japan has tens of thousands of named peaks
            raise SystemExit(f"only {len(rows)} peaks fetched; refusing to overwrite data")
    write_tiles(rows)


if __name__ == "__main__":
    main(sys.argv[1:])
