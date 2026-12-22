"""Generate roof contours and real clearances from the cached OSM geometry."""
import numpy as np
import shapely as sh
from shapely.geometry import LineString, Polygon
from shapely.ops import unary_union


def rings(poly):
    return [np.round(np.asarray(r.coords)[:-1], 3).tolist() for r in (poly.exterior, *poly.interiors)]


def roof_mesh(poly):
    # Triangulate between offset contours. No centre fan, even around courtyards.
    if not hasattr(sh, 'constrained_delaunay_triangles') or poly.area < 10:
        return None
    shell = poly.simplify(.08)
    for distance in (5.6, 3.2, 1.65):
        core = shell.buffer(-distance, join_style='mitre', mitre_limit=2)
        if core.area > shell.area*.035:
            break
    else:
        return None
    result = []
    for surface, flat in ((shell.difference(core), False), (core, True)):
        parts = sh.get_parts(sh.constrained_delaunay_triangles(surface))
        if not len(parts):
            continue
        coords = sh.get_coordinates(parts).reshape(-1,4,2)[:,:3]
        heights = np.ones(coords.shape[:2]) if flat else np.clip(
            sh.distance(sh.points(coords),shell.boundary)/distance,0,1)
        result.extend(np.round(np.dstack((coords, heights)),3).tolist())
    return result


def passage_parts(sec, poly, cut):
    height = min(4.35, sec['height_m']*.54)
    rest = poly.difference(cut)
    if height < 2.45 or rest.area < poly.area*.15 or poly.area-rest.area < 1:
        return [sec]
    parts = []
    for block in sh.get_parts(rest):
        if block.geom_type != 'Polygon' or block.area < .1:
            continue
        ring, *holes = rings(block)
        parts.append(dict(sec, footprint_m=ring, holes_m=holes, height_m=height,
                          levels=1, roof_shape='flat', passage_base=True))
    portals = []
    for line in sh.get_parts(poly.boundary.intersection(cut)):
        if line.geom_type=='LineString' and 1.25 < line.length < 10:
            portals.append([line.coords[0],line.coords[-1]])
    parts.append(dict(sec,base_m=height,height_m=sec['height_m']-height,
                      levels=max(1,(sec.get('levels') or 2)-1),portals=portals))
    return parts


def architecture(tile):
    env = tile['environment']
    tunnels = []
    for way in env['roads_centerlines']+env.get('paths',[]):
        if way.get('passage') and len(way['coords_m'])>1:
            radius = min(4., max(1.05,way['width_m']/2))
            tunnels.append(LineString(way['coords_m']).buffer(radius,quad_segs=3))
    tree = sh.STRtree(tunnels)
    for house in tile['buildings']:
        sections = []
        p = house['passport']
        for sec in house['sections']:
            ring = sec['footprint_m']
            shape = sec.get('roof_shape') or p.get('roof_shape')
            pitched = shape not in (None,'flat','dome','onion','cone')
            if len(ring)<3 or not (pitched or tunnels):
                sections.append(sec)
                continue
            poly = Polygon(ring,sec.get('holes_m') or []).buffer(0)
            pieces = [sec]
            if sec.get('base_m',0)<.05 and tunnels:
                found = tree.query(poly,predicate='intersects')
                if len(found):
                    pieces = passage_parts(sec,poly,unary_union([tunnels[i] for i in found]))
            if pitched and poly.area < .955*poly.minimum_rotated_rectangle.area:
                pieces[-1]['roof_mesh'] = roof_mesh(poly)
            sections.extend(pieces)
        house['sections'] = sections
