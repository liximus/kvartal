"""Repair emergency flat tiles using only local observations.

An unavailable DEM is not evidence that the site is at sea level. The same
replacement is used in the tile and in every neighbouring convolution halo.
"""
from __future__ import annotations

from copy import copy
from functools import lru_cache

import cv2
import numpy as np

from data_core.fetchers.dem_terrarium import fetch_terrain_grid


def measured(grid, source):
    return (source != "flat_fallback" and grid.ndim == 2 and min(grid.shape) >= 2
            and np.isfinite(grid).all())


def _edge(samples, length):
    knots = np.linspace(0, 1, len(samples))
    return np.interp(np.linspace(0, 1, length), knots, samples)


def interpolate_edges(neighbours, size=80):
    """Harmonic continuation of measured borders, row 0 is north.

    Unknown borders have zero normal derivative. Seed a coarse grid first to
    span the full width of a missing tile without thousands of fine sweeps.
    """
    sides = {}
    corners = []
    for dx, dy, grid in neighbours:
        if dx and dy:
            corners.append((dy < 0, dx > 0, grid[-1 if dy > 0 else 0, 0 if dx > 0 else -1]))
        elif dx:
            sides["east" if dx > 0 else "west"] = grid[:, 0 if dx > 0 else -1]
        elif dy:
            sides["north" if dy > 0 else "south"] = grid[-1 if dy > 0 else 0, :]
    if not sides and not corners:
        return None
    h = None
    for n in sorted(set([min(7, size), min(20, size), min(40, size), size])):
        fixed = np.zeros((n, n), dtype=np.float64)
        count = np.zeros((n, n), dtype=np.uint8)
        for side, samples in sides.items():
            pos = {"north": np.s_[0, :], "south": np.s_[-1, :],
                   "east": np.s_[:, -1], "west": np.s_[:, 0]}[side]
            fixed[pos] += _edge(samples, n)
            count[pos] += 1
        for bottom, right, value in corners:
            pos = (-1 if bottom else 0, -1 if right else 0)
            fixed[pos] += value
            count[pos] += 1
        mask = count > 0
        fixed[mask] /= count[mask]
        if h is None:
            h = np.full((n, n), fixed[mask].mean(), dtype=np.float64)
        else:
            h = cv2.resize(h, (n, n), interpolation=cv2.INTER_LINEAR)
        h[mask] = fixed[mask]
        for _ in range(100 if n <= 20 else 40):
            h = cv2.blur(h, (3, 3), borderType=cv2.BORDER_REPLICATE)
            h[mask] = fixed[mask]
    return np.round(h, 2).astype(np.float32)


@lru_cache(maxsize=24)
def _recover(projector, bounds, files):
    # The projector used by the server covers the whole city. DEM sampling
    # requires the exact tile's metric bounds, also on custom city grids.
    local = copy(projector)
    local.min_x, local.max_x, local.min_y, local.max_y = bounds
    try:
        grid = fetch_terrain_grid(local.bbox, local, cache_only=True)
        if measured(grid.heights_m, grid.source):
            return np.round(grid.heights_m, 2), grid.source
    except (OSError, KeyError, ValueError, cv2.error, AttributeError):
        pass
    from data_core.fusion.surface import _context
    known = []
    for dx, dy, path, stamp in files:
        try:
            ctx = _context(path, stamp)
            if ctx and measured(ctx[0], ctx[2]):
                known.append((dx, dy, ctx[0]))
        except (OSError, KeyError, ValueError, TypeError):
            continue
    return interpolate_edges(known), "estimated_neighbours"


def recover(projector, bounds, files):
    metric = tuple(bounds[k] for k in ("min_x", "max_x", "min_y", "max_y"))
    return _recover(projector, metric, tuple(files))
