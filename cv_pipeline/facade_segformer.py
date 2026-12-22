from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageDraw

from data_core.config import CACHE_DIR

MODEL_ID = "nvidia/segformer-b0-finetuned-cityscapes-768-768"
SEGFORMER_INPUT_SIZE = 768
_IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape(1, 1, 3)
_IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape(1, 1, 3)

_MODEL_CACHE: dict[str, Any] = {}


def _get_torch_segformer() -> tuple[SegformerImageProcessorPil, SegformerForSemanticSegmentation, torch.device]:
    if "torch_model" not in _MODEL_CACHE:
        import torch
        from transformers import SegformerForSemanticSegmentation, SegformerImageProcessorPil
        device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        proc = SegformerImageProcessorPil.from_pretrained(MODEL_ID)
        model = SegformerForSemanticSegmentation.from_pretrained(MODEL_ID)
        model.eval().to(device)
        _MODEL_CACHE["proc"] = proc
        _MODEL_CACHE["torch_model"] = model
        _MODEL_CACHE["device"] = device
    return _MODEL_CACHE["proc"], _MODEL_CACHE["torch_model"], _MODEL_CACHE["device"]


def _get_onnx_session():
    """Returns an ONNX Runtime InferenceSession for SegFormer-B0 (768x768), exporting once to cache/models/."""
    if "ort_checked" in _MODEL_CACHE:
        return _MODEL_CACHE.get("ort_sess")
    _MODEL_CACHE["ort_checked"] = True
    try:
        import onnxruntime as ort
    except ImportError:
        return None

    model_dir = CACHE_DIR / "models"
    model_dir.mkdir(parents=True, exist_ok=True)
    onnx_path = model_dir / "segformer_b0_768.onnx"

    if not onnx_path.exists():
        try:
            print(f"[segformer] Exporting {MODEL_ID} to ONNX ({onnx_path.name})...")
            t0 = time.time()
            import torch
            _, pt_model, _ = _get_torch_segformer()
            pt_cpu = pt_model.cpu().eval()
            dummy = torch.randn(1, 3, SEGFORMER_INPUT_SIZE, SEGFORMER_INPUT_SIZE, dtype=torch.float32)

            class _LogitsWrapper(torch.nn.Module):
                def __init__(self, m):
                    super().__init__()
                    self.m = m

                def forward(self, pixel_values: torch.Tensor) -> torch.Tensor:
                    return self.m(pixel_values=pixel_values).logits

            wrapper = _LogitsWrapper(pt_cpu)
            tmp_path = onnx_path.with_suffix(".onnx.tmp")
            with torch.no_grad():
                try:
                    torch.onnx.export(
                        wrapper,
                        dummy,
                        str(tmp_path),
                        input_names=["pixel_values"],
                        output_names=["logits"],
                        dynamic_axes={"pixel_values": {0: "batch"}, "logits": {0: "batch"}},
                        opset_version=17,
                        dynamo=False,
                    )
                except Exception:
                    torch.onnx.export(
                        wrapper,
                        dummy,
                        str(tmp_path),
                        input_names=["pixel_values"],
                        output_names=["logits"],
                        dynamic_shapes={"pixel_values": {0: torch.export.Dim("batch", min=1, max=32)}},
                        opset_version=18,
                    )
            tmp_path.replace(onnx_path)
            print(f"[segformer] ONNX export finished in {time.time() - t0:.1f}s ({onnx_path.stat().st_size / 1e6:.1f} MB)")
        except Exception as exc:
            print(f"[segformer] ONNX export skipped ({exc}); using PyTorch backend.")
            return None

    try:
        sess_opts = ort.SessionOptions()
        sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        # Use half of CPU cores so background HQ never starves the browser/WebGL!
        n_threads = max(2, (os.cpu_count() or 4) // 2)
        sess_opts.intra_op_num_threads = n_threads
        sess_opts.inter_op_num_threads = 1
        # Disable CPU memory arena hoarding (prevents 8+ GB RSS bloat on 768x768 SegFormer!)
        sess_opts.enable_cpu_mem_arena = False
        sess_opts.enable_mem_pattern = False
        avail = ort.get_available_providers()
        providers = [p for p in ("CUDAExecutionProvider", "CPUExecutionProvider") if p in avail] or ["CPUExecutionProvider"]
        sess = ort.InferenceSession(str(onnx_path), sess_options=sess_opts, providers=providers)
        _MODEL_CACHE["ort_sess"] = sess
        _MODEL_CACHE["backend"] = f"onnxruntime({sess.get_providers()[0]})"
        print(f"[segformer] Loaded ONNX Runtime backend: {sess.get_providers()[0]} ({n_threads} threads, low-mem arena)")
        return sess
    except Exception as exc:
        print(f"[segformer] ONNX Runtime load failed ({exc}); falling back to PyTorch.")
        return None


def _fit(h, w, side):
    if h <= 0 or w <= 0:
        raise ValueError("Empty facade crop")
    scale = side/max(h, w)
    rows, cols = max(1, round(h*scale)), max(1, round(w*scale))
    return (side-rows)//2, (side-cols)//2, rows, cols


def _preprocess_batch_np(crops_rgb: list[np.ndarray]) -> np.ndarray:
    """Preserve facade proportions even for a long wall or a tall tower."""
    side = SEGFORMER_INPUT_SIZE
    batch = np.empty((len(crops_rgb), 3, side, side), dtype=np.float32)
    for i, rgb in enumerate(crops_rgb):
        y, x, h, w = _fit(*rgb.shape[:2], side)
        method = cv2.INTER_AREA if max(rgb.shape[:2]) > side else cv2.INTER_LINEAR
        image = cv2.resize(rgb, (w, h), interpolation=method)
        image = cv2.copyMakeBorder(image, y, side-y-h, x, side-x-w, cv2.BORDER_REPLICATE)
        norm = (image.astype(np.float32)/255. - _IMAGENET_MEAN) / _IMAGENET_STD
        batch[i] = np.transpose(norm, (2, 0, 1))
    return batch


def _logits_to_seg_maps(logits_nchw, orig_shapes, min_building_probability=0.):
    """Undo padding in logit space. Interpolate class scores before deciding.

    Keep only a running maximum and the two buffers needed for the building
    probability. 255 denotes an uncertain wall pixel excluded from paint samples.
    """
    out = []
    for logits, (h, w) in zip(logits_nchw, orig_shapes):
        y, x, rows, cols = _fit(h, w, SEGFORMER_INPUT_SIZE)
        ratio = logits.shape[-1]/SEGFORMER_INPUT_SIZE
        xx = (x+(np.arange(w,dtype=np.float32)+.5)*cols/w)*ratio-.5
        yy = (y+(np.arange(h,dtype=np.float32)+.5)*rows/h)*ratio-.5
        maps = cv2.convertMaps(*np.meshgrid(xx, yy), cv2.CV_16SC2)
        best = np.full((h,w), -np.inf, dtype=np.float32)
        labels = np.zeros((h,w), dtype=np.uint8)
        for k, field in enumerate(logits):
            score = cv2.remap(field, *maps, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
            labels[score > best] = k
            np.maximum(best, score, out=best)
        if min_building_probability:
            probs = np.exp(logits-logits.max(axis=0))
            wall = probs[2]/probs.sum(axis=0)
            wall = cv2.remap(wall, *maps, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
            labels[(labels == 2) & (wall < min_building_probability)] = 255
        out.append(labels)
    return out


def segment_crops_batch(crops_rgb: list[np.ndarray], batch_size: int = 8, *,
                        min_building_probability: float = 0.) -> tuple[list[np.ndarray], float]:
    """Runs batched SegFormer-B0 inference using CUDA PyTorch (if GPU) or ONNX Runtime (CPU/GPU),
    with automatic PyTorch fallback. Returns (list_of_class_id_maps, total_infer_ms)."""
    if not crops_rgb:
        return [], 0.0

    t0 = time.time()
    # Avoid loading the whole PyTorch stack just to run an already exported model.
    ort_sess = _get_onnx_session()
    if ort_sess is None:
        import torch
        use_cuda_torch = torch.cuda.is_available()
    else:
        use_cuda_torch = False

    results: list[np.ndarray] = []
    # On CPU, cap batch size to 2 (4x lower peak RAM, identical segmentation quality!)
    bs = max(1, int(batch_size))
    if not use_cuda_torch:
        bs = min(bs, 2)

    for start in range(0, len(crops_rgb), bs):
        chunk = crops_rgb[start : start + bs]
        shapes = [(c.shape[0], c.shape[1]) for c in chunk]
        inp = _preprocess_batch_np(chunk)

        if ort_sess is not None:
            logits_np = ort_sess.run(["logits"], {"pixel_values": inp})[0]
            results.extend(_logits_to_seg_maps(logits_np, shapes, min_building_probability))
        else:
            _, model, device = _get_torch_segformer()
            t_in = torch.from_numpy(inp).to(device)
            with torch.no_grad():
                logits = model(pixel_values=t_in).logits
            results.extend(_logits_to_seg_maps(logits.cpu().numpy(), shapes, min_building_probability))

    return results, (time.time() - t0) * 1000.0


def segment_crop(crop_rgb: np.ndarray, *, min_building_probability=0.) -> tuple[np.ndarray, float]:
    """Runs SegFormer-B0 on untouched RGB pinhole crop, returning (class_id_map, infer_ms)."""
    segs, infer_ms = segment_crops_batch([crop_rgb], batch_size=1, min_building_probability=min_building_probability)
    return segs[0], infer_ms


def _rgb_to_hex(rgb: np.ndarray | tuple[int, int, int]) -> str:
    r = int(np.clip(round(float(rgb[0])), 0, 255))
    g = int(np.clip(round(float(rgb[1])), 0, 255))
    b = int(np.clip(round(float(rgb[2])), 0, 255))
    return f"#{r:02x}{g:02x}{b:02x}"


def _lab_center_to_rgb(lab_vec: np.ndarray) -> np.ndarray:
    patch = np.clip(np.round(lab_vec), 0, 255).astype(np.uint8).reshape(1, 1, 3)
    return cv2.cvtColor(patch, cv2.COLOR_LAB2RGB)[0, 0]


def _rgb_to_hsv_deg_sat(rgb: np.ndarray) -> tuple[float, float]:
    patch = np.clip(np.round(rgb), 0, 255).astype(np.uint8).reshape(1, 1, 3)
    hsv = cv2.cvtColor(patch, cv2.COLOR_RGB2HSV)[0, 0]
    return float(hsv[0]) * 2.0, float(hsv[1]) / 255.0  # H in 0..360 deg, S in 0..1


def _is_green_foliage_rgb(rgb: np.ndarray) -> bool:
    r, g, b = float(rgb[0]), float(rgb[1]), float(rgb[2])
    exg = 2.0 * g - r - b
    h_deg, s = _rgb_to_hsv_deg_sat(rgb)
    return (exg > 8.0) or (35.0 <= h_deg <= 165.0 and s > 0.18)


def _normalize_architectural_brightness(lab_vec: np.ndarray, min_l_100: float = 52.0) -> np.ndarray:
    """Softly normalizes shadowed wall brightness so beige/white walls don't turn muddy dark grey."""
    out = lab_vec.copy().astype(np.float32)
    # OpenCV Lab L is 0..255 (L*100 = L * 100 / 255)
    l_100 = out[0] * (100.0 / 255.0)
    if l_100 < min_l_100:
        l_target = l_100 + (min_l_100 - l_100) * 0.72
        out[0] = min(238.0, l_target * 2.55)
    return out


def _check_material_sanity(
    pri_rgb: np.ndarray,
    pri_lab: np.ndarray,
    wall_material: str | None,
    allow_green: bool,
) -> tuple[bool, str]:
    """Rejects physically implausible colors (swamp-green, dark-teal, blue brick, near-black walls)."""
    l_100 = float(pri_lab[0]) * (100.0 / 255.0)
    h_deg, sat = _rgb_to_hsv_deg_sat(pri_rgb)

    if l_100 < 36.0:
        return False, "too_dark_after_clean"

    if not allow_green and _is_green_foliage_rgb(pri_rgb):
        return False, "foliage_green_rejected"

    # Reject dark swamp/teal/cyan reflex on residential brick/panel walls
    mat = (wall_material or "").lower()
    is_brick = "кирпич" in mat or "brick" in mat
    if is_brick and (165.0 <= h_deg <= 265.0) and sat > 0.20:
        return False, "implausible_blue_brick"

    if (145.0 <= h_deg <= 205.0) and sat > 0.22 and l_100 < 58.0 and not allow_green:
        return False, "swamp_teal_rejected"

    return True, "ok"


def _filter_clean_wall_pixels(
    orig_rgb: np.ndarray,
    lab_img: np.ndarray,
    hsv_img: np.ndarray,
    grad_mag: np.ndarray,
    region_mask: np.ndarray,
    allow_green: bool,
) -> np.ndarray:
    """Strictly filters untouched RGB pixels: removes green foliage/reflex, dark shadows (L*<38),
    glare, and sharp window-frame edges before CIELAB clustering."""
    idx_mask = region_mask == 1
    pts_rgb = orig_rgb[idx_mask]
    if len(pts_rgb) < 25:
        return np.empty((0, 3), dtype=np.uint8)

    pts_lab = lab_img[idx_mask]
    pts_hsv = hsv_img[idx_mask]
    pts_grad = grad_mag[idx_mask]

    r = pts_rgb[:, 0].astype(np.float32)
    g = pts_rgb[:, 1].astype(np.float32)
    b = pts_rgb[:, 2].astype(np.float32)
    exg = 2.0 * g - r - b

    h_deg = pts_hsv[:, 0].astype(np.float32) * 2.0  # 0..360
    s_01 = pts_hsv[:, 1].astype(np.float32) / 255.0
    l_100 = pts_lab[:, 0].astype(np.float32) * (100.0 / 255.0)

    # 1. Hard dark shadow / window glass exclusion: L* < 38
    keep = l_100 >= 38.0

    # 2. Hard foliage / green reflex exclusion (unless OSM explicitly says green)
    if not allow_green:
        is_green = (exg > 8.0) | ((h_deg >= 35.0) & (h_deg <= 165.0) & (s_01 > 0.18))
        keep &= ~is_green

    # 3. Trim glare (top 5% brightness) and sharp window mullions/frames (top 28% gradient)
    if keep.sum() >= 30:
        l_hi = float(np.percentile(l_100[keep], 95))
        g_hi = float(np.percentile(pts_grad[keep], 72))
        strict = keep & (l_100 <= l_hi) & (pts_grad <= g_hi)
        if strict.sum() >= 25:
            return pts_lab[strict]

    return pts_lab[keep]


def _extract_primary_and_accent(
    clean_lab: np.ndarray,
    allow_green: bool,
) -> tuple[np.ndarray, np.ndarray, str | None]:
    """Extracts (pri_lab, pri_rgb, accent_hex) from strictly cleaned CIELAB wall pixels."""
    sample = clean_lab
    if len(sample) > 1600:
        idx = np.random.default_rng(42).choice(len(sample), 1600, replace=False)
        sample = sample[idx]

    uniq = np.unique(sample, axis=0)
    k = min(4, len(uniq)) if len(sample) >= 80 else min(2, len(uniq))
    if k <= 1:
        pri_lab = _normalize_architectural_brightness(sample.mean(axis=0))
        return pri_lab, _lab_center_to_rgb(pri_lab), None

    from sklearn.cluster import KMeans
    km = KMeans(n_clusters=k, n_init=5, random_state=42).fit(sample.astype(np.float32))
    counts = np.bincount(km.labels_, minlength=k)
    fracs = counts / float(len(sample))
    order = np.argsort(-counts)

    pri_lab = _normalize_architectural_brightness(km.cluster_centers_[int(order[0])])
    pri_rgb = _lab_center_to_rgb(pri_lab)

    best_accent: str | None = None
    best_score = 0.0
    for cid in order[1:]:
        cid = int(cid)
        frac = float(fracs[cid])
        if frac < 0.05:
            continue
        c_lab = km.cluster_centers_[cid]
        c_rgb = _lab_center_to_rgb(c_lab)
        if not allow_green and _is_green_foliage_rgb(c_rgb):
            continue
        _, sat = _rgb_to_hsv_deg_sat(c_rgb)
        delta_e = float(np.linalg.norm(c_lab - pri_lab))
        if sat > 0.25 and delta_e > 16.0:
            sc = sat * frac
            if sc > best_score:
                best_score = sc
                best_accent = _rgb_to_hex(c_rgb)

    return pri_lab, pri_rgb, best_accent


def analyze_building_crop(
    crop_rgb: np.ndarray,
    wall_material: str | None = None,
    allow_green: bool = False,
    leaf_off: bool = False,
) -> dict[str, Any]:
    """Segments untouched RGB crop, erodes building mask (11px), strips sky/foliage/dark pixels,
    runs sanity checks against material, and computes multi-view quality score."""
    # Guarantee we always sample from an immutable copy of the original RGB crop
    orig_rgb = crop_rgb.copy()
    seg, infer_ms = segment_crop(orig_rgb)
    H, W = seg.shape[:2]

    # Measure vegetation occlusion in the central 50% of the frame (for multi-view ranking)
    c_y0, c_y1 = int(H * 0.20), int(H * 0.80)
    c_x0, c_x1 = int(W * 0.25), int(W * 0.75)
    center_veg_ratio = float((seg[c_y0:c_y1, c_x0:c_x1] == 8).mean())

    bld = (seg == 2).astype(np.uint8)

    # Pixel-level sky/cloud exclusion BEFORE connected components
    hsv_raw = cv2.cvtColor(orig_rgb, cv2.COLOR_RGB2HSV)
    sky_white = (hsv_raw[:, :, 2] > 224) & (hsv_raw[:, :, 1] < 36)
    sky_blue = (hsv_raw[:, :, 0] >= 92) & (hsv_raw[:, :, 0] <= 138) & (hsv_raw[:, :, 2] > 150) & (hsv_raw[:, :, 1] > 25)
    bld[sky_white | sky_blue] = 0

    # Strict mask erosion (11x11 ellipse) to cut off border pixels of leaves, branches, and sky
    eroded = cv2.erode(bld, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11)))
    if eroded.sum() < H * W * 0.012:
        eroded = cv2.erode(bld, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
    bld_clean = eroded

    gray = cv2.cvtColor(orig_rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    grad_mag = np.sqrt(gx * gx + gy * gy)

    num, labels, stats, centroids = cv2.connectedComponentsWithStats(bld_clean)
    if num <= 1:
        return {
            "ok": False, "reason": "no_building_mask", "view_score": 0.0,
            "infer_ms": round(infer_ms, 1), "mask_area_ratio": 0.0, "center_veg_ratio": round(center_veg_ratio, 3),
        }

    best_id = -1
    best_score = -1.0
    rejected_cloud = False
    horizon_y = int(H * 0.50)

    for cid in range(1, num):
        area = float(stats[cid, cv2.CC_STAT_AREA])
        if area < H * W * 0.015:
            continue
        comp_mask = labels == cid
        y_top = int(stats[cid, cv2.CC_STAT_TOP])
        y_bot = y_top + int(stats[cid, cv2.CC_STAT_HEIGHT])
        if y_bot < horizon_y:
            rejected_cloud = True
            continue
        comp_gray = gray[comp_mask]
        if float(comp_gray.mean()) > 232.0 and float(comp_gray.std()) < 12.0:
            rejected_cloud = True
            continue
        cx_norm = abs(float(centroids[cid][0]) / W - 0.5)
        centrality = max(0.10, 1.0 - cx_norm * 1.8)
        sc = area * centrality
        if sc > best_score:
            best_score = sc
            best_id = cid

    if best_id < 0:
        return {
            "ok": False,
            "reason": "cloud_ghost_rejected" if rejected_cloud else "mask_too_small",
            "view_score": 0.0,
            "infer_ms": round(infer_ms, 1),
            "mask_area_ratio": 0.0,
            "center_veg_ratio": round(center_veg_ratio, 3),
        }

    main_mask = (labels == best_id).astype(np.uint8)
    area_ratio = float(main_mask.mean())
    ys, _ = np.where(main_mask == 1)
    y_min, y_max = int(ys.min()), int(ys.max())
    span = max(1, y_max - y_min)

    raw_gray = gray[main_mask == 1]
    shadow_ratio = float((raw_gray < 65.0).mean())

    # Convert untouched original RGB to CIELAB & HSV for strict pixel cleaning
    lab_raw = cv2.cvtColor(orig_rgb, cv2.COLOR_RGB2LAB)
    body_mask = np.zeros_like(main_mask)
    body_y1 = y_min + int(span * 0.86)
    body_mask[y_min:body_y1, :] = main_mask[y_min:body_y1, :]

    clean_body_lab = _filter_clean_wall_pixels(orig_rgb, lab_raw, hsv_raw, grad_mag, body_mask, allow_green)
    if len(clean_body_lab) < 40:
        clean_body_lab = _filter_clean_wall_pixels(orig_rgb, lab_raw, hsv_raw, grad_mag, main_mask, allow_green)

    if len(clean_body_lab) < 40:
        return {
            "ok": False,
            "reason": "insufficient_clean_wall_pixels",
            "view_score": 0.0,
            "infer_ms": round(infer_ms, 1),
            "mask_area_ratio": round(area_ratio, 3),
            "shadow_ratio": round(shadow_ratio, 3),
            "center_veg_ratio": round(center_veg_ratio, 3),
        }

    pri_lab, pri_rgb, accent_hex = _extract_primary_and_accent(clean_body_lab, allow_green)
    sane, sane_reason = _check_material_sanity(pri_rgb, pri_lab, wall_material, allow_green)
    if not sane:
        return {
            "ok": False,
            "reason": sane_reason,
            "view_score": 0.0,
            "infer_ms": round(infer_ms, 1),
            "mask_area_ratio": round(area_ratio, 3),
            "shadow_ratio": round(shadow_ratio, 3),
            "center_veg_ratio": round(center_veg_ratio, 3),
        }

    wall_primary_hex = _rgb_to_hex(pri_rgb)

    # Extract 4 vertical zones cleanly (falling back to primary/darkened primary if occluded)
    zone_bounds = {"top": (0.00, 0.25), "mid": (0.25, 0.65), "low": (0.65, 0.85), "base": (0.85, 1.00)}
    zones_hex: dict[str, str] = {}
    for zname, (f0, f1) in zone_bounds.items():
        zy0 = y_min + int(span * f0)
        zy1 = max(zy0 + 1, y_min + int(span * f1))
        zmask = np.zeros_like(main_mask)
        zmask[zy0:zy1, :] = main_mask[zy0:zy1, :]
        z_clean = _filter_clean_wall_pixels(orig_rgb, lab_raw, hsv_raw, grad_mag, zmask, allow_green)
        if len(z_clean) >= 25:
            z_lab = _normalize_architectural_brightness(np.median(z_clean, axis=0), min_l_100=38.0 if zname == "base" else 50.0)
            z_rgb = _lab_center_to_rgb(z_lab)
            if allow_green or not _is_green_foliage_rgb(z_rgb):
                zones_hex[zname] = _rgb_to_hex(z_rgb)
                continue
        zones_hex[zname] = ""

    for k in ("top", "mid", "low"):
        if not zones_hex[k]:
            zones_hex[k] = wall_primary_hex
    if not zones_hex["base"]:
        # Realistic darkened plinth from primary wall color
        base_lab = pri_lab.copy()
        base_lab[0] = max(75.0, base_lab[0] * 0.72)
        zones_hex["base"] = _rgb_to_hex(_lab_center_to_rgb(base_lab))
    base_hex = zones_hex["base"]

    # Multi-view quality score (0..1)
    clean_ratio = len(clean_body_lab) / max(1.0, float(main_mask.sum()))
    view_score = (
        min(1.0, area_ratio * 4.5) * 0.42
        + (1.0 - min(1.0, shadow_ratio)) * 0.24
        + (1.0 - min(1.0, center_veg_ratio * 1.4)) * 0.22
        + min(1.0, clean_ratio * 1.5) * 0.12
        + (0.08 if leaf_off else 0.0)
    )
    view_score = round(float(np.clip(view_score, 0.0, 0.99)), 3)

    ok = (area_ratio >= 0.025) and (shadow_ratio <= 0.65) and (view_score >= 0.36)
    return {
        "ok": ok,
        "reason": "ok" if ok else "low_view_score",
        "view_score": view_score,
        "confidence": round(min(0.95, view_score), 2),
        "infer_ms": round(infer_ms, 1),
        "mask_area_ratio": round(area_ratio, 3),
        "shadow_ratio": round(shadow_ratio, 3),
        "center_veg_ratio": round(center_veg_ratio, 3),
        "wall_primary_hex": wall_primary_hex,
        "base_hex": base_hex,
        "accent_hex": accent_hex,
        "facade_zones_hex": zones_hex,
        "main_mask": main_mask,
    }


def save_facades_contact_sheet(samples: list[dict[str, Any]], out_path: str, max_items: int = 16) -> None:
    """Saves a 4x4 contact sheet of rectilinear pinhole crops + eroded masks + clean PRI/BASE/ACC swatches."""
    items = samples[:max_items]
    if not items:
        return
    cols = 4
    rows = (len(items) + cols - 1) // cols
    cell_w, cell_h = 370, 224
    canvas = Image.new("RGB", (cols * cell_w, rows * cell_h + 38), (18, 20, 26))
    draw = ImageDraw.Draw(canvas)
    draw.text(
        (12, 10),
        f"Phase 2.5 Multi-View Facade CV ({len(items)} buildings) | Eroded Mask + Green/Dark Strip + Material Sanity | PRI/BASE/ACC",
        fill=(235, 240, 255),
    )

    for idx, it in enumerate(items):
        r, c = divmod(idx, cols)
        ox, oy = c * cell_w, r * cell_h + 38

        crop = it["crop_rgb"]
        mask = it.get("main_mask")
        vis = crop.copy()
        if mask is not None:
            # Draw crisp cyan contour outline instead of green fill so human eye sees real facade color!
            contours, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            cv2.drawContours(vis, contours, -1, (0, 235, 255), 3)

        img_w, img_h = 250, 174
        vis_rs = cv2.resize(vis, (img_w, img_h), interpolation=cv2.INTER_AREA)
        canvas.paste(Image.fromarray(vis_rs), (ox + 6, oy + 6))

        swatches = [
            ("PRI", it["wall_primary_hex"]),
            ("BASE", it["base_hex"]),
            ("ACC", it.get("accent_hex")),
            ("ROOF", it.get("roof_hex")),
        ]
        sy = oy + 8
        for label, hx in swatches:
            if hx:
                rgb = tuple(int(hx[i : i + 2], 16) for i in (1, 3, 5))
                draw.rectangle([ox + img_w + 12, sy, ox + img_w + 46, sy + 34], fill=rgb, outline=(220, 220, 220))
                draw.text((ox + img_w + 52, sy + 4), label, fill=(190, 200, 215))
                draw.text((ox + img_w + 52, sy + 18), hx, fill=(255, 225, 130))
            else:
                draw.rectangle([ox + img_w + 12, sy, ox + img_w + 46, sy + 34], fill=(32, 35, 42), outline=(80, 85, 95))
                draw.text((ox + img_w + 52, sy + 4), label, fill=(110, 118, 130))
                draw.text((ox + img_w + 52, sy + 18), "none", fill=(100, 108, 120))
            sy += 42

        title = it["label"][:34]
        meta_line = f"{it['source']} c={it['confidence']:.2f} a={it['area_ratio']*100:.0f}% v={it.get('veg_ratio',0)*100:.0f}%"
        draw.text((ox + 8, oy + img_h + 10), title, fill=(235, 240, 250))
        draw.text((ox + 8, oy + img_h + 24), meta_line, fill=(140, 225, 185) if it["source"] == "yandex_pano" else (255, 175, 110))
        draw.rectangle([ox + 2, oy + 2, ox + cell_w - 3, oy + cell_h - 3], outline=(55, 62, 78))

    canvas.save(out_path)
