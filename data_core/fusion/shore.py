"""Cut the regular ground mesh along mapped shorelines, preserving its diagonals."""
from __future__ import annotations

import numpy as np
import shapely as shp
from shapely.geometry import Polygon, box


def _parts(shape):
    if shape.is_empty:
        return
    if shape.geom_type == "Polygon":
        if shape.area > 1e-7:
            yield shape
    elif hasattr(shape, "geoms"):
        for part in shape.geoms:
            yield from _parts(part)


def _rings(poly):
    return [np.round(np.asarray(r.coords)[:-1], 4).tolist()
            for r in (poly.exterior, *poly.interiors)]


def shoreline(tile, origin):
    """Only send split triangles and indices. Large open water stays on the grid."""
    bodies = tile['environment']['water']
    if not bodies:
        return
    b = tile['bounds_m']
    bounds = box(b['min_x'], b['min_y'], b['max_x'], b['max_y'])
    shapes = []
    for p in bodies:
        ring = p.get('polygon_m') or p.get('exterior_m')
        if ring and len(ring) >= 3:
            shapes.extend(_parts(Polygon(ring, p.get('holes_m') or []).buffer(0)))
    water = shp.union_all(shapes).intersection(bounds)
    if water.area < .001:
        return

    rows, cols = tile['terrain']['grid_shape']
    x, y = np.meshgrid(np.linspace(b['min_x'], b['max_x'], cols),
                       np.linspace(b['max_y'], b['min_y'], rows))
    vertices = np.stack((x, y), -1).reshape(-1, 2)
    a = np.arange(rows * cols).reshape(rows, cols)[:-1, :-1].ravel()
    faces = np.stack((a, a+cols, a+1, a+cols, a+cols+1, a+1), 1).reshape(-1, 3)
    # First reject cells by bounding box to keep small ponds inexpensive.
    west, south, east, north = water.bounds
    candidates = np.flatnonzero(np.repeat(
        (vertices[a, 0] < east) & (vertices[a+1, 0] > west) &
        (vertices[a, 1] > south) & (vertices[a+cols, 1] < north), 2))
    tris = shp.polygons(vertices[faces[candidates]])
    shp.prepare(water)
    covered = shp.covers(water, tris)
    cut = ~covered & shp.intersects(water, tris)
    pieces = []
    for wet, operation in enumerate((shp.difference, shp.intersection)):
        for shape in operation(tris[cut], water):
            pieces.extend([wet, _rings(poly)] for poly in _parts(shape))
    tile['terrain']['shore'] = dict(
        origin=origin, wet=candidates[covered].tolist(), cut=candidates[cut].tolist(),
        pieces=pieces, banks=[_rings(p) for p in _parts(water)])
