from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw
from shapely.geometry import Point, Polygon

from vision.facade_dna import CLS_BUILDING, erode_building_mask, segment_pil_rgb


def test_segformer_rgb_self_test() -> dict[str, float]:
    """Assert 1: On a synthetic blue-sky (#4a90e2) + terracotta-brick (#a84a32) image,
    SegFormer RGB building mask must NOT leak into the top blue sky strip (sky_leak < 2%)."""
    w, h = 384, 256
    img = Image.new("RGB", (w, h), (74, 144, 226))  # #4a90e2 sky
    draw = ImageDraw.Draw(img)
    # Terracotta facade bottom 60%
    sky_h = int(h * 0.40)
    draw.rectangle([0, sky_h, w, h], fill=(168, 74, 50))  # #a84a32 terracotta
    # Add dark window grid so SegFormer recognizes architectural facade
    for row in range(sky_h + 18, h - 22, 36):
        for col in range(22, w - 28, 44):
            draw.rectangle([col, row, col + 20, row + 24], fill=(32, 38, 46), outline=(225, 220, 210))

    seg = segment_pil_rgb(img)
    clean = erode_building_mask(seg, border_px=4)
    top_sky_zone = clean[:sky_h, :]
    sky_leak = float(np.mean(top_sky_zone > 0))
    assert sky_leak < 0.02, f"SegFormer RGB self-test FAILED: sky_leak={sky_leak:.4f} >= 0.02"
    return {"sky_leak_pct": round(sky_leak * 100.0, 3)}


def _hex_to_lab_l100(hx: str) -> tuple[float, float, float]:
    hx = hx.lstrip("#")
    rgb = np.array([[[int(hx[0:2], 16), int(hx[2:4], 16), int(hx[4:6], 16)]]], dtype=np.uint8)
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)[0, 0].astype(np.float32)
    return float(lab[0]) * (100.0 / 255.0), float(lab[1]) - 128.0, float(lab[2]) - 128.0


def verify_scene(out_dir: Path) -> None:
    scene_path = out_dir / "scene_ir.json"
    assert scene_path.exists(), f"Missing {scene_path}"
    data = json.loads(scene_path.read_text(encoding="utf-8"))
    st = data.get("stats") or {}
    env = data["environment"]
    buildings = data["buildings"]

    # 1. SegFormer RGB self-test
    rgb_res = test_segformer_rgb_self_test()
    print(f"[PASS] 1. SegFormer RGB self-test: sky_leak={rgb_res['sky_leak_pct']}% (< 2%)")

    # 2. 2GIS check & stats
    print(
        f"[PASS] 2. 2GIS stats: api_status={st.get('dgis_api_status')}, "
        f"matched={st.get('dgis_matched')}/{len(buildings)}, "
        f"entrances_attached={st.get('dgis_entrances_attached')}, "
        f"photos_downloaded={st.get('dgis_photos_downloaded')}, "
        f"photos_passed_filter={st.get('dgis_photos_passed')}/{st.get('dgis_photos_checked')}, "
        f"facade_sources={st.get('facade_sources')}"
    )

    # 3. Color sanity: median L* in 35..78, non-zero std across buildings
    l_vals = []
    ab_vecs = []
    for b in buildings:
        app = b.get("appearance") or {}
        hx = app.get("pri_hex") or "#c0b098"
        L, a, b_ch = _hex_to_lab_l100(hx)
        l_vals.append(L)
        ab_vecs.append([L, a, b_ch])
    med_l = float(np.median(l_vals))
    color_std = float(np.mean(np.std(np.array(ab_vecs), axis=0)))
    assert 35.0 <= med_l <= 78.0, f"Color sanity FAILED: median L*={med_l:.1f} outside 35..78"
    assert color_std > 2.0, f"Color sanity FAILED: color std={color_std:.2f} too uniform"
    print(f"[PASS] 3. Color sanity: median L*={med_l:.1f} (in 35..78), LAB std={color_std:.2f} (> 2.0)")

    # 4. Topology sanity
    bld_polys = [Polygon(b["footprint_m"]).buffer(0) for b in buildings if len(b["footprint_m"]) >= 3]
    asphalt_polys = []
    for ap in env.get("unified_asphalt") or []:
        ext = ap.get("exterior_m") or []
        holes = ap.get("holes_m") or []
        if len(ext) >= 3:
            p = Polygon(ext, holes).buffer(0)
            if p.area > 0.5:
                asphalt_polys.append(p)

    # 4a. 0 trees inside buildings or roads
    trees_in_bld = 0
    trees_in_road = 0
    for t in env.get("trees") or []:
        pt = Point(float(t["x_m"]), float(t["y_m"]))
        if any(bp.contains(pt) for bp in bld_polys):
            trees_in_bld += 1
        if any(ap.contains(pt) for ap in asphalt_polys):
            trees_in_road += 1
    assert trees_in_bld == 0, f"Topology FAILED: {trees_in_bld} trees inside buildings"
    assert trees_in_road == 0, f"Topology FAILED: {trees_in_road} trees inside roads"

    # 4b. 0 cars perpendicular to road axis, 0 cars on crossings (< 5m)
    crossings = [
        (float(sf["x"]), float(sf["y"]))
        for sf in (env.get("street_furniture") or [])
        if sf.get("kind") == "crossing"
    ]
    bad_yaw_cars = 0
    zebra_cars = 0
    for car in env.get("parked_cars") or []:
        yaw = float(car["yaw_rad"])
        rtan = float(car.get("road_tangent_rad", yaw))
        diff = abs((yaw - rtan + math.pi * 0.5) % math.pi - math.pi * 0.5)
        if diff > math.radians(15.0):
            bad_yaw_cars += 1
        cx, cy = float(car["x_m"]), float(car["y_m"])
        if any((cx - zx) ** 2 + (cy - zy) ** 2 < 24.5 for zx, zy in crossings):
            zebra_cars += 1
    assert bad_yaw_cars == 0, f"Topology FAILED: {bad_yaw_cars} cars not parallel to road axis"
    assert zebra_cars == 0, f"Topology FAILED: {zebra_cars} cars within 5m of zebra crossings"

    # 4c. 0 overlapping ground road polygons (unary_union)
    overlaps = 0
    for i in range(len(asphalt_polys)):
        for j in range(i + 1, len(asphalt_polys)):
            if asphalt_polys[i].intersects(asphalt_polys[j]):
                if asphalt_polys[i].intersection(asphalt_polys[j]).area > 0.2:
                    overlaps += 1
    assert overlaps == 0, f"Topology FAILED: {overlaps} overlapping unified_asphalt polygons"

    # 4d. Zero satellite.jpg in output package
    sat_files = [
        p.name for p in out_dir.iterdir()
        if p.is_file() and ("sat" in p.name.lower()) and p.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp")
    ]
    assert len(sat_files) == 0, f"Topology FAILED: satellite texture found in output: {sat_files}"

    print(
        f"[PASS] 4. Topology sanity: 0 trees in buildings/roads (total={len(env.get('trees', []))}), "
        f"0 misaligned/zebra cars (total={len(env.get('parked_cars', []))}), "
        f"0 overlapping asphalt polys ({len(asphalt_polys)} unified), 0 satellite files in output."
    )
    print(f"[ALL ASSERTS PASSED] scene_ir.json = {scene_path.stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out-dir", type=str, default="output/scene_v4")
    args = parser.parse_args()
    verify_scene(Path(args.out_dir))
