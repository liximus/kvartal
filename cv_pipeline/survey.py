"""Offline photo evidence. Export only a palette and its support, never the pictures."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageOps

from cv_pipeline.facade_segformer import segment_crops_batch
from data_core.config import CACHE_DIR, OUTPUT_DIR

SURVEY_DIR = OUTPUT_DIR / "photo_survey"


def _hex(rgb):
    return "#" + "".join(f"{int(channel):02x}" for channel in np.clip(np.round(rgb), 0, 255))


def _mode(lab):
    """Dominant chromaticity first, then the brighter half of that paint in daylight."""
    if len(lab) < 280:
        return None
    samples = lab[::max(1, len(lab) // 15000)].astype(np.float32)
    hist = cv2.calcHist([samples[:, 1:].reshape(-1, 1, 2)], [0, 1], None, [64, 64], [0, 256, 0, 256])
    row, col = np.unravel_index(cv2.GaussianBlur(hist, (5, 5), .95).argmax(), hist.shape)
    dist2 = (samples[:, 1] - (4*row + 2))**2 + (samples[:, 2] - (4*col + 2))**2
    group = samples[dist2 < 9**2]
    fraction = len(group) / len(samples)
    if fraction < .22:
        return None
    lo, hi = np.percentile(group[:, 0], [45, 93])
    center = np.median(group[(group[:, 0] >= lo) & (group[:, 0] <= hi)], axis=0)
    return center, fraction


def _rgb(lab):
    return cv2.cvtColor(np.array(lab).clip(0, 255).astype(np.uint8).reshape(1, 1, 3), cv2.COLOR_LAB2RGB)[0, 0]


def wall_sample(rgb: np.ndarray, seg: np.ndarray):
    """Reject indoor pictures, multiple competing buildings, foliage and reflective panes."""
    wall = (seg == 2).astype(np.uint8)
    ratio = float(wall.mean())
    h, w = wall.shape
    if ratio < .23 or (seg[:h//3] == 10).mean() < .025 or (seg == 8).mean() > .47:
        return None
    n, labels, stats, _ = cv2.connectedComponentsWithStats(wall)
    if n < 2:
        return None
    idx = stats[1:, cv2.CC_STAT_AREA].argmax() + 1
    if stats[idx, cv2.CC_STAT_AREA] < .66 * wall.sum():
        return None
    wall = cv2.erode((labels == idx).astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)
    lum = lab[:, :, 0].astype(np.float32)
    r, g, b = np.moveaxis(rgb.astype(np.float32), 2, 0)
    # A 7 px low-variance patch is more likely to be masonry than a frame, sign or branch.
    var = cv2.blur(lum**2, (7, 7)) - cv2.blur(lum, (7, 7))**2
    mask = wall & (lum > 72) & (lum < 247) & (var < 260)
    mask &= (g - np.maximum(r, b) < 12) & (b - r < 24)
    mask[int(h*.78):] = False
    if mask.mean() < .024:
        return None
    mode = _mode(lab[mask])
    if not mode:
        return None
    center, weight = mode
    score = weight * float(mask.mean())**.5 * min(1., ratio * 2.2)
    return center, score


def combine(samples):
    if not samples:
        return {}
    colors, scores = zip(*samples)
    lab = np.stack(colors)
    # Exposure changes a lot more than chromaticity between opposite sides.
    delta = (lab[:, None, :] - lab[None, :, :]) * np.array([.24, 1., 1.])
    neighbors = np.linalg.norm(delta, axis=2) < 14.
    weights = np.array(scores)
    choice = (neighbors @ weights + .15 * weights).argmax()
    group = neighbors[choice]
    center = np.average(lab[group], weights=weights[group], axis=0)
    return {"wall": _hex(_rgb(center)), "support": int(group.sum()),
            "passed": len(samples), "score": round(float(weights[group].sum()), 3)}


def survey_folder(folder: Path) -> dict:
    files = sorted(folder.glob("*.jpg"))
    signature = hashlib.sha1(("v1|" + "|".join(f"{p.name}:{p.stat().st_size}" for p in files)).encode()).hexdigest()
    dest = SURVEY_DIR / (folder.name + ".json")
    if dest.exists():
        try:
            prev = json.loads(dest.read_text())
            if prev.get("signature") == signature:
                return prev
        except (ValueError, OSError):
            pass
    samples = []
    for i in range(0, len(files), 2):
        rgb_list = []
        for f in files[i:i+2]:
            try:
                with Image.open(f) as im:
                    rgb_list.append(np.asarray(ImageOps.exif_transpose(im).convert("RGB")))
            except (OSError, ValueError):
                continue
        masks, _ = segment_crops_batch(rgb_list, batch_size=2)
        for rgb, mask in zip(rgb_list, masks):
            result = wall_sample(rgb, mask)
            if result:
                samples.append(result)
    data = {"signature": signature, "checked": len(files), **combine(samples)}
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".tmp")
    tmp.write_text(json.dumps(data))
    tmp.replace(dest)
    return data


def main():
    cv2.setNumThreads(1)
    root = CACHE_DIR / "local_photos"
    folders = sorted(set(p.parent for p in root.glob("*/*.jpg") if p.parent.name.isdigit()))
    passed = checked = houses = 0
    for i, folder in enumerate(folders, 1):
        info = survey_folder(folder)
        checked += info["checked"]
        passed += info.get("passed", 0)
        houses += int("wall" in info)
        if i % 10 == 0 or i == len(folders):
            print(f"{i}/{len(folders)} · {houses} palettes · {passed}/{checked} photos", flush=True)


if __name__ == "__main__":
    main()
