"""Reconcile mapped crossings, path directions and road widths in the local grid."""
import math

from shapely import STRtree
from shapely.geometry import LineString, Point

from data_core.fetchers.osm import _line_parts, _parse_float, _surface


def _merge_paint(a, b):
    """Unite overlapping paint on two carriageways along a mapped footpath."""
    if not (a['mapped_axis'] and b['mapped_axis']):
        return False
    if any(a[k] != b[k] for k in ('marked', 'markings', 'signal', 'crossing_type')):
        return False
    angle = a['walk_yaw']
    if abs(math.cos(angle-b['walk_yaw'])) < .993:
        return False
    dx, dy = b['x']-a['x'], b['y']-a['y']
    c, s = math.cos(angle), math.sin(angle)
    if abs(dx*c+dy*s) > .85:  # adjacent parallel crossings
        return False
    offset = dx*s-dy*c
    ratio = max(.65, math.cos(angle-a['yaw_rad']))
    left = .5*a['road_width_m']/ratio
    right = .5*b['road_width_m']/max(.65, math.cos(b['walk_yaw']-b['yaw_rad']))
    if left+right-abs(offset) < .35:  # don't paint across a refuge island
        return False
    low, high = min(-left, offset-right), max(left, offset+right)
    shift = (low+high)*.5
    a.update(x=round(a['x']+s*shift, 3), y=round(a['y']-c*shift, 3),
             road_width_m=round((high-low)*ratio, 2),
             crossing_width_m=min(a['crossing_width_m'], b['crossing_width_m']),
             tactile=a['tactile'] or b['tactile'])
    return True


def align_crossings(tile, project, elements):
    env, bounds = tile['environment'], tile['bounds_m']
    roads = [r for r in env['roads_centerlines'] if len(r.get('coords_m', [])) > 1
             and not r.get('bridge') and not r.get('passage') and not r.get('loose')]
    if not roads:
        return
    lines = [LineString(r['coords_m']) for r in roads]
    tree = STRtree(lines)
    nodes = {a['id']: a for a in elements if a['type'] == 'node'}
    candidates = []
    ways = [e for e in elements if e['type'] == 'way' and
            ((t := e.get('tags', {})).get('footway') == 'crossing' or
             t.get('cycleway') == 'crossing' or t.get('path') == 'crossing')
            and _surface(t) and t.get('bridge') in (None, 'no')]
    ids = {i for w in ways for i in w.get('nodes', [])}
    pos = {i: project.latlon_to_m(nodes[i]['lat'], nodes[i]['lon']) for i in ids
           if i in nodes and 'lat' in nodes[i] and 'lon' in nodes[i]}
    for w in ways:
        for part in _line_parts(w.get('nodes', []), pos):
            path = LineString(part)
            if path.length < .3:
                continue
            for j in sorted(tree.query(path, predicate="intersects")):
                contact = path.intersection(lines[j])
                for pt in getattr(contact, 'geoms', [contact]):
                    if pt.geom_type != 'Point' or not (bounds['min_x'] <= pt.x < bounds['max_x']
                                                       and bounds['min_y'] <= pt.y < bounds['max_y']):
                        continue
                    d = path.project(pt)
                    a, b = path.interpolate(max(0, d-3)), path.interpolate(min(path.length, d+3))
                    candidates.append((pt, j, math.atan2(b.y-a.y, b.x-a.x), w))
    others, crossings = [], []
    for item in env['street_furniture']:
        if item['kind'] != 'crossing':
            others.append(item)
            continue
        pt = Point(item['x'], item['y'])
        key = str(item.get('id', '')).split('/')[-1]
        tags = nodes.get(int(key), {}).get('tags', {}) if key.isdigit() else {}
        nearby = [c for c in candidates if c[0].distance(pt) < 3.]
        if nearby:
            q, j, heading, way = min(nearby, key=lambda c: c[0].distance(pt))
            tags = {**way['tags'], **tags}
        else:
            j, heading = int(tree.nearest(pt)), None
            line = lines[j]
            if line.distance(pt) > max(2., roads[j]['width_m']*.51):
                continue
            q = line.interpolate(line.project(pt))
        crossings.append((item, q, j, heading, tags))

    for pt, j, heading, way in candidates:
        crossings.append((dict(kind='crossing', id='osm:way/'+str(way['id'])), pt, j, heading, way['tags']))
    accepted, painted = [], []
    for item, q, j, heading, tags in crossings:
        if any(q.distance(prev) < (.45 if heading is not None and mapped else 2.7)
               for prev, mapped in accepted):
            continue
        accepted.append((q, heading is not None))
        line = lines[j]
        d = line.project(q)
        a, b = line.interpolate(max(0, d-2)), line.interpolate(min(line.length, d+2))
        yaw = math.atan2(b.y-a.y, b.x-a.x)
        angle = yaw
        if heading is not None:
            diff = (heading-yaw) % math.pi - math.pi/2
            if abs(diff) < .78:
                angle += diff
        kind = tags.get('crossing') or item.get('crossing_type') or 'marked'
        markings = tags.get('crossing:markings')
        if kind == 'no':
            continue
        width = _parse_float(tags.get('crossing:width') or tags.get('width')) or 3.8
        paint = markings not in ('no', 'none') if markings else kind not in ('unmarked','informal')
        signal = tags.get('crossing:signals') == 'yes' or kind == 'traffic_signals'
        item.update(x=round(q.x, 3), y=round(q.y, 3), yaw_rad=round(yaw, 5), walk_yaw=round(angle, 5),
                    road_width_m=round(roads[j]['width_m'], 2), crossing_type=kind, marked=paint,
                    crossing_width_m=round(max(1.7, min(8., width)), 2), signal=signal,
                    tactile=tags.get('tactile_paving') in ('yes','contrasted'),
                    markings=markings or 'zebra', mapped_axis=heading is not None)
        layer = roads[j].get('layer') or 0
        if not any(z == layer and _merge_paint(prev, item) for prev, z in painted):
            painted.append((item, layer))
    env['street_furniture'] = others + [item for item, _ in painted]
    align_signals(env, project, nodes, elements)


def align_signals(env, project, nodes, elements):
    """Use one local pair of axes for a junction, including the OSM tile margin."""
    lights = [s for s in env['street_furniture'] if s.get('road_width_m') and
              (s['kind'] == 'traffic_signals' or s.get('signal'))]
    if not lights:
        return
    context = {}
    ids = set()
    for i,n in nodes.items():
        if n.get('tags',{}).get('highway')!='traffic_signals' or 'lat' not in n:
            continue
        x,y=project.latlon_to_m(n['lat'],n['lon'])
        if any(abs(s['x']-x)<155 and abs(s['y']-y)<155 for s in lights):
            ids.add(i)
    if ids:
        from data_core.fetchers.osm import road_dimensions
        for w in elements:
            tags = w.get('tags',{})
            if w['type']!='way' or tags.get('highway') not in (
                    'motorway','trunk','primary','secondary','tertiary','residential','unclassified',
                    'trunk_link','primary_link','secondary_link','tertiary_link'):
                continue
            way = w.get('nodes',[])
            for i,key in enumerate(way):
                if key not in ids:
                    continue
                a,b = nodes.get(way[max(0,i-1)]),nodes.get(way[min(len(way)-1,i+1)])
                if not a or not b or a==b:
                    continue
                xy = [project.latlon_to_m(n['lat'],n['lon']) for n in (a,b,nodes[key])]
                (x,y),(u,v),pt = xy
                width = road_dimensions(tags)[1]
                sid = f'osm:node/{key}'
                if sid not in context or width>context[sid][3]:
                    context[sid]=(*pt,math.atan2(v-y,u-x),width)
    for s in lights:
        if s['kind']=='traffic_signals':
            context.setdefault(s.get('id',id(s)),(s['x'],s['y'],s.get('yaw_rad',0),s['road_width_m']))
    # Choose the widest approach among the central signals, then fold all
    # directions onto a quarter circle. A bend around 45° no longer swaps
    # the light alone. Do not propagate along a whole chain of intersections.
    pending = dict(context)
    groups = []
    def near(p,q,r):
        return (p[0]-q[0])**2+(p[1]-q[1])**2 <= r*r
    while pending:
        pivot=max(pending.values(),key=lambda p:(sum(near(p,q,74) for q in pending.values()),p[3],p[:2]))
        group=[k for k,p in pending.items() if near(p,pivot,74)]
        pts=[pending.pop(k) for k in group]
        axis=math.atan2(sum(math.sin(4*p[2]) for p in pts),sum(math.cos(4*p[2]) for p in pts))/4
        groups.extend((p,axis) for p in pts)
    for s in lights:
        yaw=s.get('yaw_rad',0)
        if not groups:
            continue
        p,axis=min(groups,key=lambda pair:(pair[0][0]-s['x'])**2+(pair[0][1]-s['y'])**2)
        if near((s['x'],s['y']),p,57):
            s['signal_axis']=round(axis,6)
            s['signal_phase']=0 if abs(math.cos(yaw-axis))>.70710678 else 18
