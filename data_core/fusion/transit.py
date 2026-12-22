"""Recover transit geometry and ordered route memberships from the local OSM extract."""
import math
import re
from collections import defaultdict

from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import nearest_points, unary_union

from data_core.fetchers.osm import _clip_line, _line_parts, _surface
from data_core.fusion.itinerary import stop_members


def services(elements):
    by_way = defaultdict(list)
    masters = {m['ref']:e['tags'] for e in elements if e.get('tags',{}).get('route_master')
               for m in e.get('members',[]) if m['type']=='relation'}
    ways = {e['id']:e['nodes'] for e in elements if e['type']=='way' and e.get('nodes')}
    preferred = {e['id']:e.get('tags',{}).get('railway:preferred_direction')
                 for e in elements if e['type']=='way'}
    for rel in elements:
        t = rel.get('tags',{})
        mode = t.get('route')
        if rel['type']!='relation' or mode not in ('bus','trolleybus','tram','subway','light_rail','train'):
            continue
        master = masters.get(rel['id'],{})
        ref = (t.get('ref') or master.get('ref') or t.get('local_ref') or '').strip()
        if not ref and mode in ('bus','tram','trolleybus'):
            match = re.match(r'^(?:автобус|трамвай|троллейбус|bus|tram)\s*№?\s*'
                             r'([а-яa-z]{0,3}\d{1,5}[а-яa-z]{0,2})(?=\s|:|$)', t.get('name',''), re.I)
            if match:
                ref = match[1]
        track = [m for m in rel.get('members',[]) if m['type']=='way' and
                 m.get('role','') in ('','forward','backward')]
        ordered = stop_members(rel)
        loop = len(ordered)>1 and ordered[0]==ordered[-1]
        order = {n:i for i,n in enumerate(ordered[:-1] if loop else ordered)}
        terminal = f'osm:node/{ordered[-1]}' if len(ordered)>1 and not loop else None
        for i,m in enumerate(track):
            nodes = ways.get(m['ref'])
            if not nodes:
                continue
            sign = {'forward':1,'backward':-1}.get(m.get('role'),0)
            for step in (1,-1):
                if sign or not 0<=i+step<len(track):
                    continue
                other = ways.get(track[i+step]['ref'])
                if other and nodes[-1]!=nodes[0]:
                    ends = (other[0],other[-1])
                    if (nodes[-1] in ends)!=(nodes[0] in ends):
                        sign = step if nodes[-1] in ends else -step
            if not sign:
                sequence = [order[n] for n in nodes if n in order]
                if len(sequence)>1 and sequence[0]!=sequence[1]:
                    step = sequence[1]-sequence[0]
                    if loop and abs(step)>len(order)/2:
                        step = -step
                    sign = 1 if step>0 else -1
                else:
                    sign = {'forward':1,'backward':-1}.get(preferred.get(m['ref']),0)
            by_way['osm:way/'+str(m['ref'])].append(dict(id=rel['id'],index=i,sign=sign,
                mode=mode,terminal=terminal,loop=loop,last=len(track)-1,ref=ref,to=t.get('to',''),color=t.get('colour','')))
    return by_way


def extract(tile,proj,elements):
    env,b=tile['environment'],tile['bounds_m']
    clip=box(b['min_x'],b['min_y'],b['max_x'],b['max_y'])
    tags={'osm:'+e['type']+'/'+str(e['id']):e['tags'] for e in elements if e.get('tags')}
    nodes={e['id']:e for e in elements if e['type']=='node'}
    routes=services(elements)
    stop_routes=defaultdict(set)
    areas=defaultdict(set)
    networks={}
    bus_routes=set()
    for rel in elements:
        if rel['type']=='relation' and rel.get('tags',{}).get('public_transport')=='stop_area':
            networks[rel['id']]=rel['tags'].get('network','')
            for m in rel.get('members',[]):
                if m['type']=='node':
                    areas[m['ref']].add(rel['id'])
        if rel['type']=='relation' and rel.get('tags',{}).get('route') in ('bus','trolleybus','tram','subway','light_rail','train'):
            if rel['tags']['route'] in ('bus','trolleybus'):
                bus_routes.add(rel['id'])
            for m in rel.get('members',[]):
                if m.get('role','').startswith(('stop','platform')):
                    stop_routes[f"osm:{m['type']}/{m['ref']}"].add(rel['id'])
    def xy(n):
        return tuple(round(a,2) for a in proj.latlon_to_m(n['lat'],n['lon']))
    # Older saved tiles only include highway=bus_stop. Also recover
    # platforms mapped solely with public_transport, including trolleybuses.
    existing={sf.get('id') for sf in env['street_furniture']}
    for node in nodes.values():
        t=node.get('tags',{})
        if t.get('public_transport')!='platform':
            continue
        sid='osm:node/'+str(node['id'])
        if sid in existing or not (t.get('bus')=='yes' or t.get('trolleybus')=='yes'
                                   or stop_routes.get(sid,set()) & bus_routes):
            continue
        x,y=xy(node)
        if b['min_x']<=x<b['max_x'] and b['min_y']<=y<b['max_y']:
            env['street_furniture'].append(dict(id=sid,kind='bus_stop',x=x,y=y,
                name=t.get('name',''),shelter=t.get('shelter')=='yes'))
    for sf in env['street_furniture']:
        ref=tags.get(sf.get('id'),{}).get('route_ref')
        if ref and sf.get('kind') in ('bus_stop','tram_stop'):
            sf['route_refs']=[v.strip() for v in ref.split(';') if v.strip()][:24]
        if sf.get('id') in stop_routes:
            sf['services']=sorted(stop_routes[sf['id']])
    for way in elements:
        t=way.get('tags',{})
        if way['type']!='way' or t.get('railway')!='subway' or _surface(t):
            continue
        ids=way.get('nodes',[])
        coords={i:xy(nodes[i]) for i in ids if i in nodes}
        for pts in _line_parts(ids,coords):
            for seg in _clip_line(LineString(pts),clip):
                env['railways'].append(dict(id='osm:way/'+str(way['id']),kind='subway',
                    underground=True,layer=-1,coords_m=seg))
    for r in env['roads_centerlines']+env['bridges']+env['railways']:
        if r['id'] in routes:
            r['routes']=routes[r['id']]
        t=tags.get(r['id'],{})
        if t.get('railway') and t.get('service'):
            r['rail_service']=t['service']
    for house in tile['buildings']:
        tag=tags.get(house.get('id'),{})
        if tag.get('roof:access') in ('yes','public','permissive') and tag.get('access') not in ('private','no'):
            house['roof_access']=True
    stations,entries=[],[]
    env['rail_stops']=[]
    env['bus_positions']=[]
    for n in nodes.values():
        t=n.get('tags',{})
        k=t.get('railway')
        if k not in ('station','halt','stop','subway_entrance','tram_stop') and t.get('public_transport')!='stop_position':
            continue
        x,y=xy(n)
        if clip.distance(Point(x,y))>300:
            continue
        sid='osm:node/'+str(n['id'])
        lines=stop_routes.get(sid,set()) & bus_routes
        if lines and t.get('public_transport')=='stop_position' and clip.covers(Point(x,y)):
            env['bus_positions'].append(dict(id=sid,x=x,y=y,name=t.get('name',''),services=sorted(lines),mode='road'))
        if k=='stop' and lines and t.get('tram')!='yes' and t.get('train')!='yes' and t.get('subway')!='yes':
            continue
        mode=('subway' if t.get('subway')=='yes' or t.get('station')=='subway' else
              'tram' if k=='tram_stop' or t.get('tram')=='yes' else 'rail')
        item=dict(x=x,y=y,name=t.get('name',''),network=t.get('network',''),mode=mode,id='osm:node/'+str(n['id']))
        if t.get('ref'):
            item['ref']=str(t['ref']).strip()
        desc=t.get('description') or t.get('note') or ''
        if desc:
            item['desc']=str(desc).strip()
        if n['id'] in areas:
            item['areas']=sorted(areas[n['id']])
            if not item['network']:
                item['network']=next((networks[i] for i in item['areas'] if networks[i]),'')
        if item['id'] in stop_routes:
            item['services']=sorted(stop_routes[item['id']])
        if k in ('station','halt') and item['name']:
            stations.append(item)
        elif k=='subway_entrance':
            entries.append(item)
        elif k in ('stop','tram_stop') or any(t.get(key)=='yes' for key in ('train','subway','tram','light_rail')):
            if clip.distance(Point(x,y))<.1:
                env['rail_stops'].append(item)
            if item['name'] and mode!='tram':
                stations.append(item)
    # Some networks only have a station node, with no explicit stop_position.
    # Snap to a passenger track only when the station is actually beside it.
    for station in stations:
        if any(s['mode']==station['mode'] and math.hypot(s['x']-station['x'],s['y']-station['y'])<95
               for s in env['rail_stops']):
            continue
        pt=Point(station['x'],station['y'])
        if not clip.covers(pt):
            continue
        candidates=[LineString(r['coords_m']) for r in env['railways']
                    if r['kind']==station['mode'] and not r.get('rail_service') and len(r['coords_m'])>1]
        track=min(candidates,key=pt.distance,default=None)
        if track is not None and pt.distance(track)<28:
            q=nearest_points(track,pt)[0]
            env['rail_stops'].append(dict(station,x=q.x,y=q.y,estimated=True))
            if station['mode']=='subway':
                # A single station node often sits between the two bores.
                # Only pair parallel tracks, never a crossing line.
                def direction(line):
                    u=line.project(pt)
                    a,b=line.interpolate(max(0,u-4)),line.interpolate(u+4)
                    return math.atan2(b.y-a.y,b.x-a.x)
                other=min((line for line in candidates if line is not track and
                           3.2<line.distance(q)<26 and abs(math.cos(direction(track)-direction(line)))>.94),
                          key=pt.distance,default=None)
                if other is not None and pt.distance(other)<24:
                    point=nearest_points(other,pt)[0]
                    env['rail_stops'].append(dict(station,x=point.x,y=point.y,estimated=True))
    _line_colours(stations, elements)
    _platforms(env,tags)
    _entrances(tile,stations,entries)
    _underpasses(tile,proj,elements)


def _line_colours(stations, elements):
    """Match entrances to line colours through stop areas, including shared stations."""
    lines = defaultdict(set)
    masters = {}
    for rel in elements:
        tags = rel.get('tags', {})
        if tags.get('route_master') == 'subway':
            for m in rel.get('members', []):
                if m['type'] == 'relation':
                    masters[m['ref']] = tags
    for rel in elements:
        t = rel.get('tags', {})
        if rel['type'] != 'relation' or t.get('route') != 'subway':
            continue
        master = masters.get(rel['id'], {})
        colour = (t.get('colour') or t.get('color') or master.get('colour') or '').strip()
        if not re.fullmatch(r'#?[0-9a-fA-F]{6}', colour):
            continue
        line = (t.get('ref') or master.get('ref', ''), '#' + colour.lstrip('#').lower())
        for member in rel.get('members', []):
            if member['type']=='node' and member.get('role','').startswith(('stop','platform')):
                lines[f"osm:node/{member['ref']}"].add(line)
    by_area = defaultdict(set)
    for s in stations:
        for area in s.get('areas', []):
            by_area[area].update(lines.get(s.get('id'), ()))
    for s in stations:
        if s['mode']!='subway':
            continue
        matches = set(lines.get(s.get('id'), ()))
        for area in s.get('areas', []):
            matches.update(by_area[area])
        if not matches:
            for a in stations:
                if a['name']==s['name'] and math.hypot(s['x']-a['x'],s['y']-a['y'])<150:
                    matches.update(lines.get(a.get('id'), ()))
        if matches:
            s['lines'] = [dict(ref=r, colour=c) for r,c in sorted(matches)][:6]


def _platforms(env,tags):
    tracks=[(LineString(r['coords_m']),r['kind']) for r in env['railways']
            if not r.get('underground') and r['kind']!='disused' and len(r['coords_m'])>=2]
    result=[]
    for p in env['platforms']:
        t=tags.get(p['id'],{})
        if not _surface(t) or t.get('subway')=='yes' and not any(k=='subway' for _,k in tracks):
            continue
        shape=Polygon(p['polygon_m']).buffer(0)
        if shape.is_empty:
            continue
        d,kind=min(((l.distance(shape),k) for l,k in tracks),default=(999,None))
        mode=('bus' if t.get('bus')=='yes' and t.get('tram')!='yes' else
              'tram' if t.get('tram')=='yes' else 'rail' if t.get('train')=='yes' else
              kind if d<5 else 'bus')
        if t.get('subway')=='yes' and d>6:
            continue
        # Linear platforms are buffered on both sides by the legacy loader.
        # Reserve the swept width of every adjacent track before triangulation.
        near=[l.buffer(1.43 if k=='tram' else 1.64) for l,k in tracks if l.distance(shape)<1.7]
        if near:
            shape=shape.difference(unary_union(near))
        for poly in getattr(shape,'geoms',[shape]):
            if poly.geom_type!='Polygon' or poly.area<3:
                continue
            result.append(dict(p,mode=mode,ref=t.get('ref'),polygon_m=list(poly.exterior.coords)[:-1],
                               height_m=.92 if mode in ('rail','light_rail','subway') else .19))
    env['platforms']=result
    roads=[LineString(r['coords_m']) for r in env['roads_centerlines']
           if len(r['coords_m'])>1 and not r.get('tunnel') and not r.get('bridge')]
    trams=[line for line,k in tracks if k=='tram']

    def face(point,lines,fallback):
        # The shelter's open side is the right normal of the baseline.
        line=min(lines,key=point.distance,default=None)
        if line is None or point.distance(line)>32:
            return fallback
        u=line.project(point)
        a,b=line.interpolate(max(0,u-1)),line.interpolate(u+1)
        angle=math.atan2(b.y-a.y,b.x-a.x)
        q=line.interpolate(u)
        if (q.x-point.x)*math.sin(angle)-(q.y-point.y)*math.cos(angle)<0:
            angle+=math.pi
        return angle

    for sf in env['street_furniture']:
        if sf['kind']=='bus_stop':
            sf['yaw_rad']=face(Point(sf['x'],sf['y']),roads,sf.get('yaw_rad',0))
        if sf['kind']!='tram_stop':
            continue
        point=Point(sf['x'],sf['y'])
        candidates=[Polygon(p['polygon_m']) for p in result if p['mode']=='tram']
        platform=min(candidates,key=point.distance,default=None)
        if platform is None or point.distance(platform)>16:
            sf['hide_shelter']=True
            continue
        center=platform.representative_point()
        if platform.contains(platform.centroid):
            center=platform.centroid
        ring=list(platform.minimum_rotated_rectangle.exterior.coords)
        a,b=max(zip(ring,ring[1:]),key=lambda v:math.dist(*v))
        sf.update(board_x=center.x,board_y=center.y,yaw_rad=face(center,trams,math.atan2(b[1]-a[1],b[0]-a[0])),
                  shelter=platform.area/math.dist(a,b)>2.25)


def _entrances(tile,stations,entries):
    env,b=tile['environment'],tile['bounds_m']
    env['portals']=[]
    hubs=[h for h in tile['buildings'] if h['passport']['arch_class']=='transport_hub']
    for p in env['platforms']:
        if p['mode'] in ('rail','light_rail','subway') and p.get('name'):
            c=Polygon(p['polygon_m']).centroid
            stations.append(dict(x=c.x,y=c.y,name=p['name'],mode='subway' if p['mode']=='subway' else 'rail',network=''))
    def nearest(x,y,network='',members=()):
        def score(s):
            d=math.hypot(s['x']-x,s['y']-y)
            return d-(95 if network and network==s['network'] else 0)-(12 if s['network'] else 0)
        # A stop_area relation takes precedence over geometric proximity at
        # interchanges. An entrance and train stop can have different names.
        linked=[s for s in stations if any(a in members for a in s.get('areas',()))]
        return min(linked or stations,key=score,default=None)
    def assign(h,s):
        h['station']=s['name']
        h['station_lines']=s.get('lines',[])
        h['station_ref']='М' if s['mode']=='subway' else (s['network'] if 0<len(s['network'])<=5 else 'ЖД')
    for h in hubs:
        x,y=h['centroid_m']
        s=nearest(x,y)
        if s and math.hypot(x-s['x'],y-s['y'])<225:
            assign(h,s)
        else:
            h['station']=h.get('name') or 'Станция'
    if not (hubs or entries):
        return
    buildings=[(h,Polygon(h['footprint_m']).buffer(0)) for h in tile['buildings'] if len(h['footprint_m'])>=3]
    roads=[LineString(r['coords_m']).buffer(r['width_m']/2+.45) for r in env['roads_centerlines']
           if len(r['coords_m'])>1]
    def add(x,y,s,house=None,ref='',desc=''):
        if not (b['min_x']<=x<b['max_x'] and b['min_y']<=y<b['max_y']):
            return
        pt=Point(x,y)
        if house is None:
            house=min(buildings,key=lambda pair:pt.distance(pair[1]),default=None)
            if house and pt.distance(house[1])>3:
                house=None
        if house:
            h,poly=house
            if poly.is_empty:
                return
            wall=nearest_points(poly.boundary,pt)[0]
            line=LineString(h['footprint_m']+[h['footprint_m'][0]])
            u=line.project(wall)
            a,c=line.interpolate(max(0,u-.4)),line.interpolate(u+.4)
            angle=math.atan2(c.y-a.y,c.x-a.x)
            if poly.contains(Point(wall.x+math.sin(angle)*.3,wall.y-math.cos(angle)*.3)):
                angle+=math.pi
            x,y=wall.x+.24*math.sin(angle),wall.y-.24*math.cos(angle)
            if h['passport']['arch_class']=='transport_hub':
                if not h.get('station_ref') or h['station_ref']=='ЖД' or s.get('network'):
                    assign(h,s)
        else:
            angle=0
            if roads:
                road=min(roads,key=pt.distance)
                if road.contains(pt):
                    return
                q=nearest_points(road,pt)[0]
                angle=math.atan2(q.x-x,y-q.y)
                if road.distance(pt)<1.25:
                    return
        portal=dict(x=x,y=y,yaw_rad=angle,name=s['name'],mode=s['mode'],station_x=s['x'],station_y=s['y'],
                    attached=bool(house),lines=s.get('lines',[]))
        if ref:
            portal['ref']=ref
        if desc:
            portal['desc']=desc
        if any(math.hypot(p['x']-x,p['y']-y)<3 for p in env['portals']):
            return
        if s['mode']=='rail' and 0<len(s.get('network',''))<=5:
            portal['badge']=s['network']
        env['portals'].append(portal)
        env['street_furniture'].append(dict(portal,kind='subway_entrance' if not house else 'station_door'))
    for entry in entries:
        x,y=entry['x'],entry['y']
        s=nearest(x,y,entry['network'],entry.get('areas',()))
        if not s or math.hypot(x-s['x'],y-s['y'])>420:
            s=dict(x=x,y=y,mode='subway',name=entry['name'] or 'Метро')
        if entry['network'] and not s.get('network'):
            s=dict(s,network=entry['network'])
        add(x,y,s,ref=entry.get('ref',''),desc=entry.get('desc',''))
    for h,poly in buildings:
        if h['passport']['arch_class']!='transport_hub' or poly.is_empty:
            continue
        s=nearest(*h['centroid_m'])
        if not s or poly.distance(Point(s['x'],s['y']))>280:
            continue
        if h.get('station_ref') and h['station']!=s['name']:
            matching=[a for a in stations if a['name']==h['station']]
            if matching:
                s=min(matching,key=lambda a:poly.distance(Point(a['x'],a['y'])))
        for door in h.get('entrances',[]):
            if door.get('access') not in ('private','no'):
                add(door['x_m'],door['y_m'],s,(h,poly))
        if any(p['attached'] and poly.distance(Point(p['x'],p['y']))<.6 for p in env['portals']):
            continue
        # A station outline without an entrance still needs a reachable door.
        # Prefer an actual pedestrian approach away from carriageways.
        paths=[LineString(r['coords_m']) for r in env.get('paths',[]) if len(r['coords_m'])>=2]
        candidates=[]
        ring=list(poly.exterior.coords) if poly.geom_type=='Polygon' else []
        for a,bp in zip(ring,ring[1:]):
            length=math.dist(a,bp)
            if length<3.6:
                continue
            dx,dy=(bp[0]-a[0])/length,(bp[1]-a[1])/length
            for t in (.25,.5,.75):
                x,y=a[0]+t*length*dx,a[1]+t*length*dy
                sign=-1 if poly.contains(Point(x+.4*dy,y-.4*dx)) else 1
                away=Point(x+sign*dy*1.65,y-sign*dx*1.65)
                if any(r.contains(away) for r in roads) or any(sh.contains(away) for _,sh in buildings):
                    continue
                cost=min((l.distance(away) for l in paths),default=30)-min(30,length)*.03
                candidates.append((cost,x,y))
        if candidates:
            _,x,y=min(candidates)
            add(x,y,s,(h,poly))


def _underpasses(tile, proj, elements):
    """Extract standalone underground pedestrian crossings (подземные переходы) from OSM."""
    env, b = tile['environment'], tile['bounds_m']
    env['underpasses'] = []
    clip = box(b['min_x'], b['min_y'], b['max_x'], b['max_y'])
    nodes = {e['id']: e for e in elements if e['type'] == 'node'}
    xy_cache = {}
    def xy(nid):
        if nid not in xy_cache:
            n = nodes[nid]
            x, y = proj.latlon_to_m(n['lat'], n['lon'])
            xy_cache[nid] = (round(x, 2), round(y, 2))
        return xy_cache[nid]

    surface_nodes = set()
    adj = defaultdict(set)
    stairs = []
    broken = set()
    def connect(ids):
        # A partial extract can miss nodes in the middle. Do not invent a
        # shortcut or add a new street exit at either cut.
        for a, c in zip(ids, ids[1:]):
            if a not in nodes or c not in nodes:
                broken.update((a, c))
                continue
            if a != c and xy(a) != xy(c):
                adj[a].add(c)
                adj[c].add(a)

    for e in elements:
        if e['type'] != 'way' or not e.get('nodes'):
            continue
        t = e.get('tags', {})
        hw = t.get('highway')
        if hw not in ('footway', 'pedestrian', 'steps', 'path', 'crossing', 'living_street', 'residential'):
            continue
        if t.get('access') in ('private', 'no') or t.get('foot') == 'no' or t.get('area') == 'yes':
            continue
        ids = e['nodes']
        if t.get('bridge') not in (None, 'no') or t.get('tunnel') == 'building_passage':
            continue
        is_ug = hw in ('footway', 'pedestrian', 'steps', 'path') and (
            t.get('tunnel') in ('yes', 'passage') or t.get('location') == 'underground'
            or str(t.get('layer', '')).startswith('-'))
        if is_ug:
            connect(ids)
        elif hw == 'steps':
            stairs.append(ids)
        elif _surface(t):
            surface_nodes.update(ids)
    if not adj:
        return
    # Common tagging places layer=-1 on the tunnel only, leaving both stairs
    # untagged. Move the street portals to the tops of these flights.
    for ids in stairs:
        if (ids[0] in adj) != (ids[-1] in adj):
            connect(ids)

    roads = [LineString(r['coords_m']).buffer(r['width_m'] / 2 + 0.6)
             for r in env['roads_centerlines'] if len(r['coords_m']) > 1]
    existing_subway = [(p['x'], p['y']) for p in env.get('portals', []) if p.get('mode') == 'subway']

    visited = set()
    for start_nid in list(adj.keys()):
        if start_nid in visited:
            continue
        comp = set()
        stack = [start_nid]
        visited.add(start_nid)
        while stack:
            cur = stack.pop()
            comp.add(cur)
            for nb in adj[cur]:
                if nb not in visited:
                    visited.add(nb)
                    stack.append(nb)

        # Stable numbering and identity at a tile cut. Keep the whole graph
        # for route planning, but instantiate each physical entrance only once.
        if len(comp) > 400:
            continue
        exits = []
        for nid in sorted(comp):
            if nid in broken or len(adj[nid]) != 1:
                continue
            node = nodes[nid].get("tags", {})
            if node.get("railway") == "subway_entrance" or node.get('indoor') in ('yes', 'corridor'):
                continue
            if nid not in surface_nodes and node.get("location") == "underground":
                continue
            x, y = xy(nid)
            if any(math.hypot(x-px,y-py) < 4 for px,py in existing_subway):
                continue
            pt = Point(x,y)
            if any(r.contains(pt) for r in roads):
                continue
            if any(math.hypot(x-e['x'],y-e['y']) < 3.2 for e in exits):
                continue
            nx, ny = xy(next(iter(adj[nid])))
            inward = math.atan2(ny-y, nx-x)
            exits.append(dict(node=nid, x=x, y=y, yaw_rad=inward-math.pi/2,
                              ref=str(node.get("ref") or len(exits)+1)))
            if len(exits) >= 8:
                break
        if len(exits) < 2:
            continue
        local = [q for q in exits if b["min_x"] <= q["x"] < b["max_x"] and b["min_y"] <= q["y"] < b["max_y"]]
        if not local or max(math.hypot(a['x']-c['x'], a['y']-c['y']) for a in exits for c in exits) < 10:
            continue
        uid = f"underpass:{min(comp)}"
        path = []
        if len(exits) == 2:
            import heapq
            start, end = [e["node"] for e in exits]
            pending, cost, previous = [(0., start)], {start: 0.}, {}
            while pending:
                dist, cur = heapq.heappop(pending)
                if cur == end:
                    break
                if dist > cost[cur]:
                    continue
                for other in sorted(adj[cur]):
                    length = dist + math.dist(xy(cur), xy(other))
                    if length < cost.get(other, math.inf):
                        previous[other], cost[other] = cur, length
                        heapq.heappush(pending, (length, other))
            cur = end
            while cur in previous:
                path.append(xy(cur))
                cur = previous[cur]
            path.append(xy(start))
            path = list(LineString(path[::-1]).simplify(.22).coords)
        env['underpasses'].append(dict(id=uid, name='Подземный переход', exits=exits, path=path))
        for ex in local:
            portal = dict(x=ex['x'], y=ex['y'], yaw_rad=ex['yaw_rad'], name='Подземный переход',
                          mode='underpass', underpass_id=uid, ref=ex['ref'], attached=False)
            env['portals'].append(portal)
            env['street_furniture'].append(dict(portal, kind='underpass_entrance'))
