"""Fit the ground height field to surveyed road axes before placing objects."""
from __future__ import annotations

import heapq
import math
from collections import defaultdict

import cv2
import numpy as np

DRIVABLE_ROADS = {
    'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link',
    'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'residential',
    'unclassified', 'road', 'service', 'living_street',
}


def approach_ways(contexts, seeds, ground, protected):
    """Trace ground roads outward from the ends of spans that need a run-up.

    The bridge tag often covers only the crossing. An embankment continues
    along connected ground ways, never along a road that just passes below.
    Work on copies so the neighbour cache remains safe for concurrent loads.
    """
    if not seeds:
        return []
    links = defaultdict(list)
    for env in contexts:
        for r in env['roads_centerlines']:
            if (r.get('kind') not in DRIVABLE_ROADS or r.get('bridge') or r.get('passage')
                    or r.get('underground') or r.get('layer', 0) > 0):
                continue
            coords = [tuple(p[:2]) for p in r['coords_m']]
            for a,b in zip(coords,coords[1:]):
                size = math.dist(a,b)
                links[a].append((b,size,r,env is contexts[0]))
                links[b].append((a,size,r,env is contexts[0]))
    queue = [(0.,p) for p in seeds]
    heapq.heapify(queue)
    visited, selected = set(), {}
    while queue:
        d,a = heapq.heappop(queue)
        if a in visited or d > 145.:
            continue
        visited.add(a)
        for b,length,r,local in links[a]:
            selected[id(r)] = (r,local)
            if b not in visited:
                heapq.heappush(queue, (d+length,b))

    result = []
    for key,(r,local) in selected.items():
        pts = r['coords_m']
        profile = []
        def append(x,y):
            x,y = round(x,2),round(y,2)
            if profile and (profile[-1]['x_m'],profile[-1]['y_m']) == (x,y):
                return
            z = ground(x,y)
            p = dict(x_m=x,y_m=y,ground_z_m=round(z,2),deck_z_m=round(z+.018,3))
            if any(math.hypot(x-u,y-v) < radius for u,v,radius in protected.get(key,())):
                p['_fixed'] = True
            profile.append(p)
        for a,b in zip(pts,pts[1:]):
            n = max(1,math.ceil(math.dist(a,b)/3.5))
            for i in range(n):
                append(a[0]+(b[0]-a[0])*i/n, a[1]+(b[1]-a[1])*i/n)
        append(*pts[-1])
        if len(profile)>1:
            result.append(dict(id=r.get('id'), kind=r['kind'], approach=True, piers=[],
                               width_m=max(4.2,r.get('width_m') or 6.), profile=profile,
                               _road=r if local else None))
    return result


def grade_roads(heights, contexts, x0, y0, step, water):
    """Spread a target centreline elevation over the lanes and fade into the verge.

    All operations use world grid positions and finite support. Adjacent tiles
    process the same road samples and the same heights near their shared edge.
    Weight by metres of road, otherwise extra OSM nodes on a bend bias the grade.
    """
    segments, bridges, ends = [], [], set()
    for env in contexts:
        bridges.extend(env.get('bridges', ()))
        for road in env.get('roads_centerlines', ()):
            if (road.get('bridge') or road.get('underground') or road.get('layer', 0) > 0
                    or road.get('kind') == 'track' or road.get('loose')):
                continue
            width = max(4.2, min(22., road.get('width_m') or 6.))
            pts = road['coords_m']
            if len(pts) >= 2:
                ends.update((tuple(pts[0][:2]), tuple(pts[-1][:2])))
            segments.extend((*a[:2], *b[:2], width) for a, b in zip(pts, pts[1:]))
    if not segments:
        return
    # Continue a short distance into a bridge so the terrain under its
    # abutment cannot curl up abruptly at the end of the asphalt mask.
    for bridge in bridges:
        if bridge['kind'] not in DRIVABLE_ROADS or len(bridge['profile']) < 2:
            continue
        pts = [(p['x_m'],p['y_m']) for p in bridge['profile']]
        for line in (pts, pts[::-1]):
            if line[0] not in ends:
                continue
            remaining = 22.
            for a,b in zip(line,line[1:]):
                size = math.dist(a,b)
                t = min(1., remaining/max(size,.01))
                segments.append((*a, a[0]+t*(b[0]-a[0]), a[1]+t*(b[1]-a[1]),
                                 min(16., bridge.get('width_m') or 6.)))
                remaining -= size
                if remaining <= 0:
                    break
    x, y, u, v, width = np.asarray(segments, dtype=float).T
    dx, dy = u-x, v-y
    distance = np.hypot(dx, dy)
    n = np.maximum(1, np.ceil(distance/(step*.4)).astype(int))
    idx = np.repeat(np.arange(len(n)), n)
    t = (np.arange(len(idx))+.5-(np.cumsum(n)-n)[idx])/n[idx]
    px = (x[idx]+dx[idx]*t-x0)/step
    py = (y0-y[idx]-dy[idx]*t)/step
    rows, cols = heights.shape
    valid = (px >= 0) & (px < cols-1) & (py >= 0) & (py < rows-1)
    if not valid.any():
        return
    px, py, idx = px[valid], py[valid], idx[valid]
    i, j = px.astype(int), py.astype(int)
    a, b = px-i, py-j
    corners = ((i,j,(1-a)*(1-b)), (i+1,j,a*(1-b)), (i,j+1,(1-a)*b), (i+1,j+1,a*b))
    bed = cv2.GaussianBlur(heights, (13,13), 2.7)
    # Balance cut and fill on steep DSM ridges before spreading the road
    # height. Only the carriageway and its soft shoulder receive this grade.
    limit = step*.052
    cross = cv2.getStructuringElement(cv2.MORPH_CROSS, (3,3))
    support = np.zeros_like(heights, dtype=bool)
    for u,v,w in corners:
        support[v,u] = True
    high = np.where(support, bed, -np.inf)
    low = np.where(support, bed, np.inf)
    for _ in range(16):
        high = np.maximum(high, cv2.dilate(high, cross)-limit)
        low = np.minimum(low, cv2.erode(low, cross)+limit)
    bed[support] += np.clip(.5*(high[support]+low[support])-bed[support], -2., 2.)
    z = sum(bed[v,u]*w for u,v,w in corners)
    weight = distance[idx]/n[idx]/step * np.maximum(.8, width[idx]/7.)
    mass, elevation = np.zeros_like(heights), np.zeros_like(heights)
    for u,v,w in corners:
        np.add.at(mass, (v,u), weight*w)
        np.add.at(elevation, (v,u), weight*w*z)
    # A single normalised convolution averages all approaches at intersections.
    # Water keeps its own surface. Only the ground road contributes under a bridge.
    mass = cv2.GaussianBlur(mass, (13,13), 2.)
    target = cv2.GaussianBlur(elevation, (13,13), 2.) / np.maximum(mass, 1.e-9)
    alpha = np.clip((mass-.006)/.082, 0., 1.)
    alpha = alpha*alpha*(3.-2.*alpha)*(1-water)
    heights += alpha*(target-heights)
