"""Small supplemental tag index for districts built before lane and station support."""
from functools import lru_cache

from data_core.config import read_json_cache


@lru_cache(maxsize=8)
def _extract(w, s, e, n):
    from data_core.fetchers.osm import find_disk_macro_elements, get_cached_osm_elements
    mem = get_cached_osm_elements(w, s, e, n)
    if mem is not None:
        return mem
    raw = read_json_cache("osm", f"osm_v06p_{w-.0035:.5f}_{s-.002:.5f}_{e+.0035:.5f}_{n+.002:.5f}")
    if not raw:
        raw = read_json_cache("osm", f"osm_v06_{w:.5f}_{s:.5f}_{e:.5f}_{n:.5f}")
    if raw:
        return raw.get('elements', [])
    return find_disk_macro_elements(w, s, e, n) or []


@lru_cache(maxsize=256)
def bridge_layers(bbox):
    """Keep only ordering data for legacy neighbouring chunks."""
    from data_core.fetchers.osm import _parse_int
    return {'osm:way/'+str(e['id']):_parse_int(e['tags']['layer']) or 1
            for e in _extract(*bbox) if e['type']=='way' and e.get('tags',{}).get('layer')}


def street_data(tile,proj,elements=None):
    if 'bbox_wgs84' not in tile:
        return
    if elements is None:
        elements=_extract(*tile['bbox_wgs84'])
    from data_core.fusion.transit import extract
    extract(tile,proj,elements)
    from data_core.fusion.crossings import align_crossings
    align_crossings(tile,proj,elements)
    ways={}
    for item in elements:
        t=item.get('tags',{})
        if item['type']=='way' and ('highway' in t or 'bridge' in t):
            ways["osm:way/"+str(item['id'])] = t
    from data_core.fetchers.osm import road_dimensions, _parse_int
    env=tile['environment']
    for r in env['roads_centerlines']+env['bridges']:
        tags = ways.get(r['id'],{})
        if not tags:
            continue
        for key in ('turn:lanes','turn:lanes:forward','turn:lanes:backward','lane_markings','width',
                    'maxspeed','maxspeed:forward','maxspeed:backward','covered','indoor','name'):
            if tags.get(key):
                r[key]=tags[key]
        if 'highway' in tags:
            lanes,_ = road_dimensions(tags)
            if lanes:
                r['lanes']=lanes
            if tags.get('oneway') is not None:
                r['oneway']=-1 if tags['oneway']=='-1' else int(tags['oneway'] in ('yes','true','1'))
            if r.get('oneway') and (tags.get('oneway:bus')=='no' or tags.get('oneway:psv')=='no'
                                    or tags.get('busway') in ('opposite','opposite_lane','opposite_track')):
                r['bus_contraflow']=True
        if 'profile' in r and 'layer' not in r and tags.get('layer'):
            r['layer']=_parse_int(tags['layer']) or 1


def station_tags(tile,ground=None):
    env=tile['environment']
    from shapely.geometry import Polygon, LineString
    platforms = [(Polygon(p['polygon_m']).buffer(0),p['name']) for p in env['platforms']
                 if p.get('name') and p.get('mode') not in ('tram','bus')]
    hubs=[(h,Polygon(h['footprint_m']).buffer(0)) for h in tile['buildings'] if h.get('station')]
    for b in env['bridges']:
        if b['kind']!='footway' or len(b['profile'])<2:
            continue
        path = LineString([(p['x_m'],p['y_m']) for p in b['profile']])
        # Cut a full-height passage where an enclosed walkway meets a facade.
        for h,poly in hubs:
            if not poly.is_empty and poly.distance(path)<.4:
                h.setdefault('concourse',[]).append(list(path.coords))
        for shape,name in platforms:
            if shape.distance(path)<10 and path.length>12 and b.get('covered')!='no':
                b['station']=name
                break


    if platforms and ground:
        _platform_stairs(env,platforms,ground)


def _platform_stairs(env,platforms,ground):
    """Join a surveyed side arm of a footbridge to the platform it points at."""
    import math
    from shapely.geometry import LineString, Point
    paths=[]
    for b in env['bridges']:
        if b['kind']=='footway' and len(b['profile'])>1 and (b.get('covered')=='yes' or b.get('station')):
            paths.append((b,LineString([(p['x_m'],p['y_m']) for p in b['profile']])))
    for arm,line in paths:
        if not 3<line.length<42:
            continue
        for rev in (False,True):
            pts=list(line.coords)[::(-1 if rev else 1)]
            start=Point(pts[0])
            main=min(((b,l) for b,l in paths if b is not arm and l.length>line.length
                      and l.distance(start)<.55 and 1<l.project(start)<l.length-1),
                     key=lambda a:a[1].distance(start),default=None)
            if not main:
                continue
            b,l=main
            dx,dy=pts[-1][0]-pts[0][0],pts[-1][1]-pts[0][1]
            length=math.hypot(dx,dy)
            if length<line.length*.89:
                continue
            # Only bridge short omissions along the mapped direction. Stop
            # inside the platform rather than extending across the next rail.
            ray=LineString([pts[-1],(pts[-1][0]+dx*32/length,pts[-1][1]+dy*32/length)])
            hits=[]
            for shape,name in platforms:
                hit=shape.buffer(-1.25).intersection(ray)
                if not hit.is_empty:
                    hits.append((hit.distance(Point(pts[-1])),name))
            if not hits:
                continue
            gap,name=min(hits)
            end=ray.interpolate(gap)
            i=min(range(len(b['profile'])),key=lambda i:start.distance(Point(l.coords[i])))
            top=b['profile'][i]['deck_z_m']
            bottom=ground(end.x,end.y)+.94
            if abs(top-bottom)>.55*(gap+length):
                continue
            b.setdefault('station_forks',[]).append(i)
            arm.update(station=name,station_arm=True)
            steps=math.ceil((length+gap)/1.5)
            arm['profile']=[]
            for j in range(steps+1):
                f=j/steps
                x,y=pts[0][0]+f*(end.x-pts[0][0]),pts[0][1]+f*(end.y-pts[0][1])
                arm['profile'].append(dict(x_m=x,y_m=y,ground_z_m=ground(x,y),
                                           deck_z_m=top+(bottom-top)*f))
            break


def lane_gaps(env):
    """Hide paint through the entire width of an intersecting street, including short links."""
    import math
    from collections import defaultdict
    junctions = defaultdict(list)
    for road in env['roads_centerlines']:
        for a,b in zip(road['coords_m'],road['coords_m'][1:]):
            dx,dy=b[0]-a[0],b[1]-a[1]
            if math.hypot(dx,dy)<.1:
                continue
            angle = math.atan2(dy,dx)
            for pt in (a,b):
                junctions[tuple(pt)].append((angle,road['width_m']))
    for road in env['roads_centerlines']:
        pts = road['coords_m']
        gaps = []
        for a,b in zip(pts,pts[1:]):
            angle = math.atan2(b[1]-a[1],b[0]-a[0])
            def gap(p):
                links = junctions[tuple(p)]
                if len(links)<3:
                    return 0
                return round(max(((w*.5+.65)/max(.7,abs(math.sin(u-angle)))
                                  for u,w in links if abs(math.sin(u-angle))>.34),default=0),2)
            gaps.append([gap(a),gap(b)])
        if any(x or y for x,y in gaps):
            road['mark_gaps']=gaps
