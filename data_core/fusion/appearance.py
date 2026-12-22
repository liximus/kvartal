"""One appearance resolver for initial construction, cache hits and streamed updates."""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import threading
from collections import Counter
from pathlib import Path

from data_core.config import CACHE_DIR, OUTPUT_DIR
from data_core.fusion.archetypes import parse_osm_color_to_hex


def cache_file(b, folder=None):
    # Components of a multipolygon have one osm_id but different, ordered facades.
    safe = re.sub(r"[^a-zA-Z0-9_:.-]", "_", str(b["id"]).removeprefix("osm:"))
    return (folder or CACHE_DIR/"facade_hq_osm") / (safe + ".json")


def read_record(path):
    try:
        record = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(record, dict):
            return record
    except (ValueError, OSError):
        pass
    return None


def facade_signature(b):
    """Keep ordered wall measurements tied to the footprint and surveyed height."""
    ring = b.get('footprint_m') or []
    if not ring:
        return None
    x0, y0 = ring[0]
    points = [(round((x-x0)*10), round((y-y0)*10)) for x,y in ring]
    levels = [(round(s.get('base_m', 0)*10), round(s.get('height_m', 0)*10))
              for s in b.get('sections', [])]
    payload = json.dumps([points, levels, b.get('passport', {}).get('levels')]).encode()
    return hashlib.blake2s(payload, digest_size=12).hexdigest()


def save_hq(b, hq, folder=None):
    path = cache_file(b, folder)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f'.{os.getpid()}.{threading.get_ident()}.tmp')
    record = dict(hq, facade_signature=facade_signature(b))
    tmp.write_text(json.dumps(record, ensure_ascii=False, allow_nan=False), encoding='utf-8')
    tmp.replace(path)


HQ_FEATURE_VERSION = 2


def is_hq_stale(record: dict | None) -> bool:
    """True when an existing HQ panorama cache record predates the latest extracted features."""
    if not isinstance(record, dict):
        return False
    return record.get("source") == "hq_rectified_pano" and int(record.get("hq_version") or 1) < HQ_FEATURE_VERSION


def read_hq(b, folder=None):
    record = read_record(cache_file(b, folder))
    if record and record.get("source") in {"hq_rectified_pano", "fallback"} and isinstance(record.get("edges_meta"), list):
        if record.get('facade_signature') and record['facade_signature'] != facade_signature(b):
            return None
        return record
    return None


def _valid(value):
    return bool(isinstance(value, str) and re.fullmatch(r"#[a-fA-F0-9]{6}", value))


def _rgb(value):
    return tuple(int(value[k:k+2], 16) for k in (1, 3, 5))


def _hex(values):
    return "#" + "".join(f"{min(255, max(0, round(c))):02x}" for c in values)


def _blend(a, b, weight):
    return _hex([c + weight*(d-c) for c, d in zip(_rgb(a), _rgb(b))])


def _lightness(col):
    channels = [v / 255 for v in _rgb(col)]
    linear = [v / 12.92 if v <= .04045 else ((v+.055)/1.055)**2.4 for v in channels]
    y = sum(v*w for v, w in zip(linear, (.2126, .7152, .0722)))
    return round(116*y**(1/3)-16 if y > .008856 else 903.3*y, 1)


def _plausible(hex_color, declared=None):
    if not _valid(hex_color):
        return False
    r, g, b = _rgb(hex_color)
    if max(r, g, b) < 60 or min(r, g, b) > 250:
        return False
    if declared:
        # Match hue independently from exposure. A warm shadow still belongs to the same wall.
        palette = _rgb(declared)
        offsets = [c-d for c, d in zip(palette, (r,g,b))]
        mismatch = max(offsets)-min(offsets)
        sat = max(palette)-min(palette)
        if mismatch > max(28, .62*sat) or abs(sum(offsets)/3) > 91:
            return False
        return True
    # Sky in glazing and vegetation were common false positives on untagged facades.
    return b-r < 16 and g-max(r, b) < 13 and max(r, g, b)-min(r, g, b) < 148


def _aligned_edges(b, records, declared=None):
    """Match legacy, rotated ring starts by bearing AND length, not array index."""
    ring = b.get("footprint_m") or []
    if len(ring) < 3:
        return []
    if ring[0] == ring[-1]:
        ring = ring[:-1]
    shapes = []
    for a, end in zip(ring, ring[1:]+ring[:1]):
        dx, dy = end[0]-a[0], end[1]-a[1]
        shapes.append((math.hypot(dx, dy), math.degrees(math.atan2(dy, -dx)) % 360))
    max_len = max((d for d, _ in shapes), default=0.0)
    arch_class = (b.get("passport") or {}).get("arch_class") or ""
    allow_long_blank = arch_class in {"utility", "industrial_service"}
    edges = {}
    for rec in records:
        if not isinstance(rec, dict):
            continue
        try:
            index, length = int(rec["edge_idx"]), float(rec["length_m"])
            az = rec.get("normal_az_deg")
            if length < .2:
                continue
            def score(i):
                dist, angle = shapes[i]
                angle_error = abs((float(az)-angle+180) % 360 - 180) if az is not None else (0 if i == index else 180)
                return abs(dist-length) / max(.3, length*.06) + angle_error/6 + .01*(i != index)
            best = min((i for i in range(len(ring)) if i not in edges), key=score)
            if score(best) < 1.55:
                clean = {**rec, "edge_idx": best}
                # Reject sky-blue / foliage colour leaks on individual edges just like pri_hex
                if "wall_hex" in clean and not _plausible(clean["wall_hex"], declared):
                    clean.pop("wall_hex", None)
                # Long main facades of residential/civic buildings are never blank walls
                if clean.get("is_blank") is True and not allow_long_blank and shapes[best][0] > max(16.0, max_len * 0.62):
                    clean.pop("is_blank", None)
                edges[best] = clean
        except (ValueError, TypeError, KeyError, OverflowError):
            continue
    return [edges[i] for i in sorted(edges)]


def resolve_appearance(b, hq=None):
    """Idempotent: the input evidence persists when newer facade geometry arrives."""
    app = b["appearance"]
    p = b["passport"]
    evidence = app.setdefault("evidence", {
        "fallback": app.get("pri_hex") or "#c4b8a6", "base": app.get("base_hex") or "#77716a",
        "trim": app.get("acc_hex"), "source": app.get("source", "fallback_passport"),
        "bay": app.get("bay_width_m", 3.2),
    })
    colors = parse_osm_color_to_hex(p.get("osm_colour"))
    roofs = parse_osm_color_to_hex(p.get("osm_roof_colour"))
    if roofs:
        app["roof_hex"], app["roof_source"] = roofs[0], "osm"
    if p.get("landmark") == "gate_tower" and not colors:
        colors = ["#ae5543", "#eee1cc"]
    tagged = colors[0] if colors else None
    hq = hq or {}
    pano = hq.get("wall_primary_hex") if hq.get("source") == "hq_rectified_pano" else None
    if hq.get("views"):
        support = hq.get("support", 0)
        app.update(panorama_support=support, panorama_views=hq["views"])
        if support*2 <= hq["views"] or hq.get("quality", 1.) < .39:
            # A tie (e.g. sky blue versus brick) provides no reliable colour
            # or window spacing. Keep measurements tied to individual edges.
            pano = None
            hq = {"edges_meta": hq.get("edges_meta")}
    photo = evidence.get("photo") or {}
    photo_col = photo.get("wall") or (evidence["fallback"] if evidence["source"] == "2GIS" else None)
    candidate = None
    street = evidence.get("street") or {}
    color = street.get("wall")
    count, passed = street.get("support", 0), street.get("passed", 0)
    usable = _plausible(color, tagged) and count >= 1 and count * 2 >= passed
    confirmed = usable and (count >= 2 or street.get("score", 0.) >= .28)
    strong = False
    if _plausible(photo_col, tagged) and (photo.get("support", 0) >= 2 or photo.get("score", 0.) > .4):
        candidate, method, strong = photo_col, "2GIS", True
        if confirmed and _plausible(color, photo_col):
            # Two independent views of the same paint under different light.
            candidate, method = _blend(photo_col, color, .36), "photo_street"
    elif confirmed:
        candidate, method, strong = color, "street_survey", True
    elif _plausible(pano, tagged):
        candidate, method = pano, "hq_rectified_pano"
    elif _plausible(photo_col, tagged):
        candidate, method = photo_col, "2GIS"
    elif usable and street.get("score", 0.) >= .15:
        candidate, method = color, "street_survey"

    if tagged:
        exact = (p.get("osm_colour") or "").strip().startswith("#")
        primary = _blend(tagged, candidate, .38 if strong else .26) if candidate and not exact else tagged
        source = "osm_photo" if primary != tagged else "osm"
        if not p.get("osm_colour"):
            source = "landmark"
    elif candidate:
        primary, source = candidate, method
        if _lightness(primary) < 58:
            primary = _blend(primary, "#e5dcce", .14)
    elif _valid(evidence.get("neighbour")):
        primary, source = evidence["neighbour"], "neighbour"
    else:
        primary, source = evidence["fallback"], evidence["source"]
    accent = colors[1] if len(colors) > 1 else evidence.get("trim")
    if len(colors) < 2 and _plausible(hq.get("accent_hex")) and candidate:
        accent = hq["accent_hex"]
    base = _blend(primary, "#393638", .63)
    if _plausible(hq.get("base_hex")) and candidate:
        base = _blend(base, hq["base_hex"], .32)
    if p.get("landmark") == "historic_mansion":
        accent = accent or "#dfb798"
    edges = _aligned_edges(b, hq.get("edges_meta") or [], tagged)
    spacing = hq.get("window_spacing_m")
    if not isinstance(spacing, (float, int)) or not 1.8 <= spacing <= 5.2:
        spacing = street.get("spacing_m") if confirmed else None
        if not isinstance(spacing, (float, int)) or not 1.8 <= spacing <= 5.2:
            spacing = evidence.get("bay") or 3.2
    ratio = hq.get("win_aspect")
    if not isinstance(ratio, (float, int)) or not .42 <= ratio <= 2.:
        ratio = None
    secondary = hq.get("secondary_hex") if _plausible(hq.get("secondary_hex")) and candidate else None
    upper = hq.get("upper_hex") if _plausible(hq.get("upper_hex")) and candidate else None
    ground_hex = hq.get("ground_hex") if _plausible(hq.get("ground_hex")) and candidate else None
    glazing_ratio = hq.get("glazing_ratio")
    if not isinstance(glazing_ratio, (float, int)) or not 0. <= glazing_ratio <= 1.:
        glazing_ratio = None
    app.update(source=source, pri_hex=primary, wall_primary_hex=primary, base_hex=base,
               accent_hex=accent, acc_hex=accent, pri_l_star=_lightness(primary),
               window_spacing_m=spacing, bay_width_m=spacing, win_aspect=ratio,
               edges_meta=edges, has_horizontal_belts=bool(hq.get("has_horizontal_belts") and accent),
               edge_balconies={str(e["edge_idx"]): bool(e.get("has_balconies")) for e in edges},
               has_balconies=any(e.get("has_balconies") for e in edges))
    if secondary:
        app["secondary_hex"] = secondary
    if upper:
        app["upper_hex"] = upper
    if ground_hex:
        app["ground_hex"] = ground_hex
    if hq.get("ground_glazed") and candidate:
        app["ground_glazed"] = True
    if glazing_ratio is not None:
        app["glazing_ratio"] = round(float(glazing_ratio), 3)


def initial_appearance(b, dna, roof_color):
    p = b["passport"]
    photo = {}
    if str(b.get("dgis_id") or "").isdigit():
        photo = read_record(OUTPUT_DIR/"photo_survey"/(str(b["dgis_id"])+".json")) or {}
    seed = int(hashlib.sha1(b["id"].encode()).hexdigest()[:6], 16)
    palettes = {
        "industrial_service": ("#b1aca0", "#969fa2", "#ac8873", "#b2ada3", "#a9a197"),
        "generic_lowrise": ("#c1b6a1", "#bcbab2", "#ac8370", "#afa695", "#bbb09e"),
        "utility": ("#8b8880", "#aeaaa3", "#977261", "#9d9282", "#899089"),
        "lowrise": ("#b98058", "#bfab8c", "#8d9f9b", "#a37c60", "#ddc8a9", "#c5c1a8"),
        "block_soviet": ("#b6b4a9", "#c3bdb3", "#c9bea9", "#c1c2bb"),
        "glass_modern": ("#65838e", "#547181", "#8c9fa6"),
        "civic": ("#d5c8af", "#cdb598", "#b89d84", "#d0cfc3"),
    }
    primary = dna.get("pri_hex") or "#c1bba8"
    material = str(p.get("wall_material") or "").lower()
    choices = palettes.get(p["arch_class"])
    if "кирпич" in material or "brick" in material:
        choices = None
    elif material in {"glass","mirror","стекло"}:
        choices = palettes["glass_modern"]
    elif material in {"wood","wooden","timber","дерево"}:
        choices = ("#b37951", "#aa7352", "#995835", "#c29868", "#caa27f")
    elif p["arch_class"]=="brick_historic":
        choices = ("#c58664", "#b16448", "#c8a07b", "#d9c6a9")
    elif p["arch_class"]=="modern_residential":
        choices = ("#cec8b6", "#bfbab2", "#d3d4d0", "#b6aaa0", "#c3c4bd")
    if dna["source"] == "fallback_passport" and choices:
        primary = choices[seed % len(choices)]
    if not roof_color:
        choices = ("#687e82", "#776764", "#895948", "#647978", "#7d7770") if p["roof_shape"] != "flat" else ("#838480", "#8e8980", "#7a7a76")
        roof_color = choices[seed % len(choices)]
        roof_source = "inferred"
    else:
        roof_source = "satellite"
    b["appearance"] = {
        "source": dna["source"], "pri_hex": primary,
        "acc_hex": dna.get("acc_hex"), "base_hex": dna.get("base_hex"),
        "roof_hex": roof_color, "roof_source": roof_source, "roof_shape": p["roof_shape"],
        "roof_wings": p["roof_wings"], "bay_width_m": dna.get("bay_width_m", 3.2),
        "material": p.get("wall_material") or p["arch_class"],
    }
    resolve_appearance(b)
    # Keep the survey isolated per projection, just as the chunk store is.
    from data_core.chunk_manager import CHUNKS_DIR
    street = read_record(cache_file(b, CHUNKS_DIR.parent / (CHUNKS_DIR.name + "_survey"))) or {}
    fields = ("wall", "support", "passed", "score", "spacing_m")
    for kind, record in (("photo", photo), ("street", street)):
        if _valid(record.get("wall")):
            b["appearance"]["evidence"][kind] = {k: record[k] for k in fields if k in record}
    if photo or street:
        resolve_appearance(b)


def estimate_related_colors(buildings):
    """Use only *independent* observations of comparable neighbours.

    This is deliberately separate from real survey evidence. Estimates cannot
    propagate through the block or affect a later photo result.
    """
    from data_core.fusion.archetypes import normalized_series
    observations = []
    for b in buildings:
        p = b["passport"]
        if b["appearance"]["source"] in {"osm", "osm_photo", "2GIS", "hq_rectified_pano",
                                        "photo_street", "street_survey"}:
            observations.append((b, p, normalized_series(p.get("series"))))
    if len(observations) < 2:
        return
    for b in buildings:
        p, a = b["passport"], b["appearance"]
        if (a["source"] != "fallback_passport" or not p.get("levels")
                or p["arch_class"] in {"lowrise","utility","religious","open_structure"}):
            continue
        candidates = []
        series = normalized_series(p.get("series"))
        for other, op, oseries in observations:
            if p["archetype"] != op["archetype"] or abs(p["levels"]-op["levels"]) > 1:
                continue
            if (series and oseries and series != oseries or p["year"] and op["year"]
                    and abs(p["year"] - op["year"]) > 9):
                continue
            if p["wall_material"] and op["wall_material"] and p["wall_material"] != op["wall_material"]:
                continue
            d = math.dist(b["centroid_m"], other["centroid_m"])
            if d > 320:
                continue
            if not (series and oseries) and (d > 180 or not .72 < b["area_m2"]/other["area_m2"] < 1.36):
                continue
            candidates.append((d, _rgb(other["appearance"]["pri_hex"])))
        nearest = [q[1] for q in sorted(candidates)[:5]]
        if len(nearest) < 2:
            continue
        support = max(([s for s in nearest if math.dist(c,s) < 39] for c in nearest), key=len)
        if len(support) < max(2, len(nearest)*.66):
            continue
        observed = _hex([sum(v)/len(v) for v in zip(*support)])
        a["evidence"]["neighbour"] = _blend(a["evidence"]["fallback"], observed, .82)
        a["source"] = "neighbour"
        a["pri_hex"] = a["wall_primary_hex"] = a["evidence"]["neighbour"]
        a["pri_l_star"] = _lightness(a["pri_hex"])
        a["base_hex"] = _blend(a["pri_hex"], "#393638", .63)


def refresh_stats(topo):
    buildings = topo["buildings"]
    topo["stats"]["facade_sources"] = dict(Counter(b["appearance"]["source"] for b in buildings))
    topo["stats"]["street_matches"] = sum(bool(b["appearance"].get("evidence", {}).get("street", {}).get("wall"))
                                          for b in buildings)
    topo["stats"]["photo_matches"] = sum(bool(b["appearance"].get("evidence", {}).get("photo", {}).get("wall"))
                                         for b in buildings)
