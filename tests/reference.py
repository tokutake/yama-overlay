#!/usr/bin/env python3
"""Independent reference for the overlay geometry, and fake-camera scene generator.

Uses ECEF vectors on a sphere (not the app's haversine/bearing formulas) to get each peak's
direction from the observer, then a pinhole camera matching the app's model:
  - the camera image's long side covers CAM_FOV_LONG degrees,
  - the video is shown with object-fit: cover.

usage: reference.py LAT LON ALT AZ EL SCREEN_W SCREEN_H VIDEO_W VIDEO_H [OUT.y4m] [ROLL]
prints JSON {peaks: [{name, ele, dist_km, x, y}...]} with screen coordinates (CSS px)
and, if OUT.y4m is given, renders a synthetic mountain scene as the camera frame.
"""
import json, math, os, sys

R = 6371000.0
CAM_FOV_LONG = 67.0
HERE = os.path.dirname(os.path.abspath(__file__))


def ecef(lat, lon, h):
    la, lo = math.radians(lat), math.radians(lon)
    r = R + h
    return (r * math.cos(la) * math.cos(lo), r * math.cos(la) * math.sin(lo), r * math.sin(la))


def enu_basis(lat, lon):
    la, lo = math.radians(lat), math.radians(lon)
    e = (-math.sin(lo), math.cos(lo), 0.0)
    n = (-math.sin(la) * math.cos(lo), -math.sin(la) * math.sin(lo), math.cos(la))
    u = (math.cos(la) * math.cos(lo), math.cos(la) * math.sin(lo), math.sin(la))
    return e, n, u


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def camera(az, el, roll=0.0):
    """roll > 0: phone rotated clockwise around the camera axis (as seen by the user)."""
    a, e, r = math.radians(az), math.radians(el), math.radians(roll)
    fwd = (math.sin(a) * math.cos(e), math.cos(a) * math.cos(e), math.sin(e))
    right0 = (math.cos(a), -math.sin(a), 0.0)
    up0 = cross(right0, fwd)
    right = tuple(x * math.cos(r) - y * math.sin(r) for x, y in zip(right0, up0))
    up = tuple(x * math.sin(r) + y * math.cos(r) for x, y in zip(right0, up0))
    return fwd, right, up


def project_all(lat, lon, alt, az, el, w, h, roll=0.0):
    """Project every named peak with an elevation into an image of size w x h (pinhole)."""
    data = json.load(open(os.path.join(HERE, "..", "peaks.json")))
    o = ecef(lat, lon, alt)
    E, N, U = enu_basis(lat, lon)
    fwd, right, up = camera(az, el, roll)
    f = max(w, h) / 2 / math.tan(math.radians(CAM_FOV_LONG / 2))
    out = []
    for p in data["elements"]:
        t = p.get("tags", {})
        name = t.get("name") or t.get("name:ja")
        if not name or "ele" not in t:
            continue
        try:
            ele = float(t["ele"])
        except ValueError:
            continue
        q = ecef(p["lat"], p["lon"], ele)
        d = tuple(qi - oi for qi, oi in zip(q, o))
        v = (dot(d, E), dot(d, N), dot(d, U))  # ENU vector to the summit
        dist = math.hypot(v[0], v[1])
        if dist > 80000 or dist < 50:
            continue
        z = dot(v, fwd)
        if z <= 0:
            continue
        out.append({"name": name, "ele": ele, "dist_km": dist / 1000,
                    "x": w / 2 + dot(v, right) / z * f, "y": h / 2 - dot(v, up) / z * f})
    return out


def to_screen(items, sw, sh, vw, vh):
    s = max(sw / vw, sh / vh)  # object-fit: cover
    ox, oy = (sw - vw * s) / 2, (sh - vh * s) / 2
    res = []
    for it in items:
        x, y = ox + it["x"] * s, oy + it["y"] * s
        if -10 <= x <= sw + 10 and -10 <= y <= sh + 10:
            res.append({**it, "x": x, "y": y})
    return res


def render_y4m(items, vw, vh, path):
    from PIL import Image, ImageDraw
    img = Image.new("RGB", (vw, vh))
    d = ImageDraw.Draw(img)
    for yy in range(vh):  # sky gradient
        k = yy / vh
        d.line([(0, yy), (vw, yy)], fill=(int(90 + 100 * k), int(150 + 80 * k), 235))
    # far peaks first so nearer ridges occlude them (like a real view)
    for it in sorted(items, key=lambda i: -i["dist_km"]):
        x, y = it["x"], it["y"]
        if not (-vw <= x <= 2 * vw) or y > vh:
            continue
        shade = max(40, min(200, int(60 + it["dist_km"] * 1.8)))
        col = (shade - 20, shade, shade + 10)
        half = (vh - y) * 1.6
        d.polygon([(x, y), (x - half, vh), (x + half, vh)], fill=col)
        if it["ele"] >= 2500:  # snow cap on high peaks
            cap = max(6, (vh - y) * 0.06)
            d.polygon([(x, y), (x - cap * 1.6, y + cap), (x + cap * 1.6, y + cap)], fill=(250, 250, 250))
    yuv = img.convert("YCbCr")
    Y, Cb, Cr = yuv.split()
    Cb = Cb.resize((vw // 2, vh // 2)); Cr = Cr.resize((vw // 2, vh // 2))
    with open(path, "wb") as fh:
        fh.write(f"YUV4MPEG2 W{vw} H{vh} F30:1 Ip A1:1 C420jpeg\n".encode())
        fh.write(b"FRAME\n" + Y.tobytes() + Cb.tobytes() + Cr.tobytes())
    img.save(path.replace(".y4m", ".png"))


if __name__ == "__main__":
    lat, lon, alt, az, el = map(float, sys.argv[1:6])
    sw, sh, vw, vh = map(int, sys.argv[6:10])
    roll = float(sys.argv[11]) if len(sys.argv) > 11 else 0.0
    in_video = project_all(lat, lon, alt, az, el, vw, vh, roll)
    if len(sys.argv) > 10:
        render_y4m(in_video, vw, vh, sys.argv[10])
    print(json.dumps({"peaks": to_screen(in_video, sw, sh, vw, vh)}, ensure_ascii=False))
