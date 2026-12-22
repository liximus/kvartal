from __future__ import annotations

import hashlib
from typing import Any

import numpy as np


def _srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _rgb_to_lab_l100(rgb: np.ndarray) -> float:
    """Computes CIE L* lightness (0..100) from sRGB without OpenCV."""
    r = _srgb_to_linear(float(np.clip(round(float(rgb[0])), 0, 255)) / 255.0)
    g = _srgb_to_linear(float(np.clip(round(float(rgb[1])), 0, 255)) / 255.0)
    b = _srgb_to_linear(float(np.clip(round(float(rgb[2])), 0, 255)) / 255.0)
    y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b
    eps = 216.0 / 24389.0
    kappa = 24389.0 / 27.0
    return 116.0 * (y ** (1.0 / 3.0)) - 16.0 if y > eps else kappa * y


def _fallback_palette_from_passport(passport: dict[str, Any], bid: str) -> dict[str, Any]:
    """Realistic urban fallback palette from OSM building:colour + 2GIS/Reformagkh passport."""
    mat = (passport.get("wall_material") or "").lower()
    arch = passport.get("arch_class") or "brick_soviet"
    h_idx = int(hashlib.md5(bid.encode("utf-8")).hexdigest()[:6], 16)

    # 1. Respect standard OpenStreetMap building:colour tag when available (works globally!)
    osm_col_raw = (passport.get("osm_colour") or "").strip().lower()
    osm_map = {
        "red": ("#a64b3e", "#6b3830", "#dfd6ca"),
        "maroon": ("#8c3b36", "#592825", "#d8cfc4"),
        "brown": ("#8f6248", "#5c4234", "#ddd3c6"),
        "orange": ("#c4784d", "#7a4f38", "#e5dac8"),
        "yellow": ("#d4bc7c", "#7d7152", "#e8e2d4"),
        "beige": ("#cbb898", "#756a5a", "#e4dcd0"),
        "white": ("#d8d6cf", "#7e7d78", "#b8bcc2"),
        "lightgrey": ("#c2c0b8", "#70706c", "#9e5444"),
        "lightgray": ("#c2c0b8", "#70706c", "#9e5444"),
        "grey": ("#a2a4a8", "#626468", "#d0d2d6"),
        "gray": ("#a2a4a8", "#626468", "#d0d2d6"),
        "green": ("#8ca888", "#556652", "#dce0d8"),
        "blue": ("#7d9ab8", "#4d5e70", "#dce2e8"),
        "pink": ("#c99c98", "#7a5e5c", "#e4dad8"),
    }
    if osm_col_raw:
        parts = [pt.strip() for pt in osm_col_raw.replace(",", ";").split(";") if pt.strip()]
        pri_tok = parts[0] if parts else ""
        if pri_tok in osm_map:
            p, b, a = osm_map[pri_tok]
            if len(parts) > 1 and parts[1] in osm_map:
                a = osm_map[parts[1]][0]
            return {
                "pri_hex": p,
                "base_hex": b,
                "acc_hex": a,
                "pri_l_star": round(_rgb_to_lab_l100(np.array([int(p[1:3], 16), int(p[3:5], 16), int(p[5:7], 16)])), 1),
            }

    if "кирпич" in mat or "brick" in mat or arch == "brick_soviet":
        palettes = [
            ("#c99d74", "#7a6657", "#e6d8c3"),  # warm ochre / yellow-sand brick stalinka
            ("#b46b52", "#6e5248", "#dfd3c3"),  # red-terracotta brick
            ("#c8b393", "#73695e", "#e4dccf"),  # silicate buff brick
        ]
        p, b, a = palettes[h_idx % len(palettes)]
    elif "панел" in mat or "panel" in mat or arch == "panel_soviet":
        palettes = [
            ("#c4c2b8", "#74736d", "#9aa8b4"),  # warm grey-beige panel
            ("#b8c2be", "#6b7370", "#d4d8d5"),  # pale sage-grey Soviet tile panel
            ("#cbbca8", "#7a7064", "#8e9ba6"),  # sand-beige panel
        ]
        p, b, a = palettes[h_idx % len(palettes)]
    elif arch == "transport_hub":
        p, b, a = "#b8c0c8", "#586068", "#d8483c"
    elif arch == "industrial":
        p, b, a = "#9e988e", "#5d5a55", "#7a848c"
    else:
        palettes = [
            ("#cbbba4", "#6e6860", "#8c99a6"),
            ("#b9a896", "#665e56", "#d6ccc0"),
        ]
        p, b, a = palettes[h_idx % len(palettes)]

    return {
        "pri_hex": p,
        "base_hex": b,
        "acc_hex": a,
        "pri_l_star": round(_rgb_to_lab_l100(np.array([int(p[1:3], 16), int(p[3:5], 16), int(p[5:7], 16)])), 1),
    }
