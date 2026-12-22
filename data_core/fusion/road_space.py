"""Reconcile estimated road widths with mapped pedestrian space and kerb parking."""
import math

import shapely as sh
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

from data_core.fusion.architecture import rings


def parking_allowed(road, side):
    tag = road.get('parking_right' if side>0 else 'parking_left')
    if tag:
        return tag in {'lane','parallel','yes'}
    # Width alone does not establish a parking lane on a through road.
    return road['kind'] in {'residential','living_street'} and not road.get('lanes')


def filter_parking(env):
    strips = []
    for road in env.get('roads_centerlines',[]):
        strip = road.get('parking_strip_m',0)
        if not strip:
            continue
        if not parking_allowed(road,strip) or road.get('edge_insets_m'):
            road.pop('parking_strip_m')
            continue
        line = LineString(road['coords_m'])
        offset = math.copysign(road['width_m']/2-1.15,-strip)
        strips.append(line.offset_curve(offset).buffer(.48))
    if not env.get('parked_cars'):
        return
    index = sh.STRtree(strips)
    env['parked_cars'] = [p for p in env['parked_cars'] if p.get('kind')!='curbside'
                          or len(index.query(Point(p['x_m'],p['y_m']),predicate='intersects'))]


def separate_walks(env, asphalt):
    """Use parallel mapped walks and barriers to constrain estimated widths."""
    rails = [LineString(b['coords_m']) for b in env['barriers']
             if b.get('kind') in ('guard_rail','handrail','fence') and len(b['coords_m'])>=2]
    paths = [LineString(p['coords_m']) for p in env.get('paths',[])
             if p['kind'] in ('footway','path','pedestrian','cycleway') and len(p['coords_m'])>=2]
    if not paths:
        return asphalt
    walk_index = sh.STRtree(paths)
    cuts = []
    # Check that road and footway run alongside the rail on opposite sides.
    roads = [r for r in env['roads_centerlines'] if len(r['coords_m'])>1 and not r.get('bridge')]
    lines = [LineString(r['coords_m']) for r in roads]
    road_index = sh.STRtree(lines)
    sh.prepare(asphalt)
    for rail in rails:
        if rail.length<6 or not asphalt.intersects(rail):
            continue
        for a,b in zip(rail.coords,list(rail.coords)[1:]):
            length=math.dist(a,b)
            if length<.1:
                continue
            nx,ny=(b[1]-a[1])/length,(a[0]-b[0])/length
            def offset(p,d):
                return p[0]+nx*d,p[1]+ny*d
            def distance(line,pt):
                q=line.interpolate(line.project(pt))
                return (q.x-pt.x)*nx+(q.y-pt.y)*ny
            segment=LineString([a,b])
            mid=segment.interpolate(.5, normalized=True)
            sample=segment.interpolate(.16,normalized=True),segment.interpolate(.84,normalized=True)
            for i in walk_index.query(mid,predicate='dwithin',distance=2.7):
                path=paths[i]
                d=distance(path,mid)
                if abs(d)<.48 or any(pt.distance(path)>2.95 or abs(distance(path,pt)-d)>.65 for pt in sample):
                    continue
                sign=math.copysign(1,d)
                candidates=road_index.query(mid,predicate='dwithin',distance=8)
                for j in sorted(candidates,key=lambda k: lines[k].distance(mid)):
                    road,line=roads[j],lines[j]
                    half=road['width_m']/2
                    gap=-sign*distance(line,mid)
                    if not .85<gap<half+.2 or any(pt.distance(line)>half+.5 or abs(sign*distance(line,pt)+gap)>1.1 for pt in sample):
                        continue
                    # Keep at least a narrow lane per direction. The inset shifts
                    # both moving lanes, never just the painted centre stripe.
                    room=road['width_m']-(2.8 if road.get('oneway') else 5.1)
                    if room<.1 or gap+half<road['width_m']-room-.1:
                        continue
                    pts=road['coords_m']
                    insets=road.setdefault('edge_insets_m',[0.]*(len(pts)-1))
                    for k,(u,v) in enumerate(zip(pts,pts[1:])):
                        edge=LineString([u,v])
                        if edge.distance(segment)>half or edge.length<.05:
                            continue
                        dot=((v[0]-u[0])*ny-(v[1]-u[1])*nx)/edge.length
                        if abs(dot)<.8:
                            continue
                        lateral=math.copysign(1,-dot)*sign
                        if distance(edge,mid)*sign>=0:
                            continue
                        inset=min(room,max(0.,half-edge.distance(segment)+.18))
                        if inset>abs(insets[k]):
                            insets[k]=round(lateral*inset,2)
                    width=abs(d)+1.2
                    strip=Polygon([offset(a,-sign*.09),offset(b,-sign*.09),
                                   offset(b,sign*width),offset(a,sign*width)])
                    cuts.append(strip.buffer(.06,quad_segs=2))
                    break
                else:
                    continue
                break
    # Without a barrier, only reclaim the outer edge of an estimated
    # carriageway. Require a sustained parallel run, not a crossing or ramp.
    for j,line in enumerate(lines):
        road=roads[j]
        half=road['width_m']/2
        minimum=max(2.9 if road.get('oneway') else 5.4,(road.get('lanes') or 0)*2.65)
        if (road.get('width') or road.get('edge_insets_m') or half*2<=minimum or
                road['kind'] in ('motorway','trunk') or line.length<8):
            continue
        nearby=walk_index.query(line,predicate='dwithin',distance=half+.65)
        if not len(nearby):
            continue
        for k,(a,b) in enumerate(zip(line.coords,list(line.coords)[1:])):
            length=math.dist(a,b)
            if length<8:
                continue
            edge=LineString([a,b])
            nx,ny=(b[1]-a[1])/length,(a[0]-b[0])/length
            sample=[edge.interpolate(u,normalized=True) for u in (.08,.5,.92)]
            for i in nearby:
                path=paths[i]
                if path.length<8 or path.distance(sample[1])>half+.65:
                    continue
                projections=[path.interpolate(path.project(p)) for p in sample]
                offsets=[(q.x-p.x)*nx+(q.y-p.y)*ny for p,q in zip(sample,projections)]
                if (max(offsets)-min(offsets)>.65 or
                    math.dist(projections[0].coords[0],projections[-1].coords[0])<length*.76):
                    continue
                gap=min(map(abs,offsets))
                if not half-.7<=gap<=half+.65:
                    continue
                width=min(.95,half+gap-minimum)
                if width<.65:
                    continue
                inset=half+width-gap
                if inset<.16:
                    continue
                # Preserve the full width of every intersecting carriageway.
                strip=path.intersection(edge.buffer(half+1,cap_style=2)).buffer(width,cap_style=2)
                sign=math.copysign(1,offsets[1])
                strip=strip.intersection(Polygon([(p[0]+nx*d*sign,p[1]+ny*d*sign) for p,d in
                    ((a,half-inset),(b,half-inset),(b,half+1.6),(a,half+1.6))]))
                for other in road_index.query(strip,predicate='dwithin',distance=16):
                    if other!=j:
                        strip=strip.difference(lines[other].buffer(roads[other]['width_m']/2+.25))
                if strip.is_empty or not strip.intersects(asphalt):
                    continue
                cuts.append(strip)
                road.setdefault('edge_insets_m',[0.]*(len(line.coords)-1))[k]=round(math.copysign(inset,offsets[1]),2)
                break
    if not cuts:
        return asphalt
    walk=unary_union(cuts).buffer(.24).buffer(-.24)
    asphalt=asphalt.difference(walk)
    # Old kerbs along the estimated road edge would now run through the walk.
    env['curb_rings_m']=[list(part.coords) for pts in env['curb_rings_m'] if len(pts)>1
                         for part in sh.get_parts(LineString(pts).difference(walk))
                         if part.geom_type=='LineString' and part.length>.12]
    env['unified_asphalt']=[]
    for poly in sh.get_parts(asphalt):
        if poly.geom_type=='Polygon' and poly.area>.01:
            exterior,*holes=rings(poly)
            env['unified_asphalt'].append(dict(exterior_m=exterior,holes_m=holes))
    for poly in sh.get_parts(walk):
        if poly.geom_type=='Polygon':
            exterior,*holes=rings(poly)
            env['sidewalks'].append(dict(exterior_m=exterior,holes_m=holes,surface_class='asphalt_footway'))
    return asphalt
