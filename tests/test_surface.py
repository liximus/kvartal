"""Small synthetic fixtures for the server pass, no network or cache required."""
import math
import unittest

import numpy as np
from shapely.geometry import LineString, Polygon

from data_core.fusion.shore import shoreline
from data_core.fusion.surface import _open_approaches, _surface, fit_bridges


def tile(x=0):
    return dict(bounds_m=dict(min_x=x, max_x=x+500, min_y=0, max_y=500),
                terrain=dict(heights_m=np.zeros((80,80))), buildings=[],
                environment=dict(water=[], roads_centerlines=[], bridges=[], railways=[],
                                 barriers=[], curb_rings_m=[]))


def route(name, points, kind="primary"):
    return dict(id=name, kind=kind, width_m=6.,
                profile=[dict(x_m=x,y_m=y) for x,y in points])


class SurfaceTests(unittest.TestCase):
    def test_slope_and_water_across_seam(self):
        a,b = tile(),tile(500)
        rng = np.random.default_rng(42)
        for t in (a,b):
            t['terrain']['heights_m'] = rng.uniform(2, 19, (80,80))
            x = t["bounds_m"]["min_x"]
            t["environment"]["water"] = [dict(polygon_m=[
                [x,109],[x+500,109],[x+500,131],[x,131]])]
        left,right = [t['terrain']['heights_m'] for t in (a,b)]
        for t,dx,grid,other in [(a,1,right,b),(b,-1,left,a)]:
            _surface(t,[(dx,0,grid,other['environment'])], (40000,0))
        ah,bh = [np.asarray(t['terrain']['heights_m']) for t in (a,b)]
        np.testing.assert_array_equal(ah[:,-1],bh[:,0])
        self.assertEqual(a['terrain']['edge_slopes'][1], b['terrain']['edge_slopes'][0])

    def test_cut_keeps_island_and_total_area(self):
        t = tile()
        t['terrain']['grid_shape'] = [12,12]
        t['environment']['water'] = [dict(polygon_m=[[0,0],[500,0],[500,312],[0,312]],
            holes_m=[[[80,80],[130,80],[130,130],[80,130]]])]
        shoreline(t,(0,0))
        s = t['terrain']['shore']
        area = 500**2/(2*11**2)
        pieces = [(wet,Polygon(r[0],r[1:]).area) for wet,r in s['pieces']]
        self.assertAlmostEqual(sum(a for _,a in pieces), len(s['cut'])*area,delta=.1)
        self.assertAlmostEqual(sum(a for w,a in pieces if w)+len(s['wet'])*area, 500*312-50**2,delta=.1)

    def test_no_wall_across_canal_deck(self):
        t = tile()
        env = t['environment']
        way = route('road',[(50,100),(70,100)])
        deck = dict(id='deck',kind='man_made_bridge',profile=[],
                    polygon_m=[[50,94],[70,94],[70,106],[50,106]])
        env['bridges'] = [way,deck]
        env['barriers'] = [dict(kind='retaining_wall',coords_m=[[51,50],[51,150]])]
        fit_bridges(env,[],lambda x,y:3.2,t['bounds_m'],True)
        _open_approaches(env)
        self.assertEqual(way['shared'],'deck')
        self.assertEqual(len(env['barriers']),2)
        lane = LineString([(48,100),(72,100)])
        for pts in deck['railings']+[bar['coords_m'] for bar in env['barriers']]:
            self.assertFalse(lane.intersects(LineString(pts)))

    def test_ramp_and_through_road_share_height(self):
        t = tile()
        env = t['environment']
        main = route('main',[(50,250),(250,250),(450,250)])
        ramp = route('exit',[(250,250),(320,320)],'secondary_link')
        env['bridges'] = [main,ramp]
        env['roads_centerlines'] = [dict(coords_m=[[220,100],[220,400]],width_m=8)]
        fit_bridges(env,[],lambda x,y:125.,t['bounds_m'])
        p = next(p for p in main['profile'] if p['x_m']==250)
        self.assertGreater(p['deck_z_m'],129.)
        self.assertEqual(p['deck_z_m'],ramp['profile'][0]['deck_z_m'])
        self.assertLess(ramp['profile'][-1]['deck_z_m'],125.12)
        for br in (main,ramp):
            for a,b in zip(br['profile'],br['profile'][1:]):
                length=math.hypot(a['x_m']-b['x_m'],a['y_m']-b['y_m'])
                self.assertLessEqual(abs(a['deck_z_m']-b['deck_z_m']), .091*length+.01)

    def test_short_walk_ramp_and_level_span_across_tracks_at_seam(self):
        a,b=tile(),tile(500)
        left,right=a['environment'],b['environment']
        left['bridges']=[route('walk',[(300,200),(500,200)],'footway')]
        right['bridges']=[route('walk',[(500,200),(700,200)],'footway')]
        left['railways']=[dict(coords_m=[[475,100],[475,300]])]
        right['railways']=[dict(coords_m=[[525,100],[525,300]])]
        import copy
        old=copy.deepcopy(left)
        for t,other in ((a,right),(b,old)):
            fit_bridges(t['environment'],[other],lambda x,y:10,t['bounds_m'])
        p,q=[env['bridges'][0]['profile'] for env in (left,right)]
        self.assertEqual(p[-1]['deck_z_m'],q[0]['deck_z_m'])
        for pt in p+q:
            if abs(pt['x_m']-500)<25:
                self.assertGreater(pt['deck_z_m'],15.19)
            if abs(pt['x_m']-500)>85:
                self.assertLess(pt['deck_z_m'],10.1)

class LevelsTests(unittest.TestCase):
    def test_overlapping_decks_keep_clearance_and_no_pier_in_lower_lane(self):
        t = tile()
        low = dict(route('low', [(50,250),(250,250),(450,250)]),layer=1)
        high = dict(route('high', [(250,40),(250,250),(250,460)]),layer=2)
        env = t['environment']
        env['bridges'] = [high,low]
        fit_bridges(env,[],lambda x,y:10,t['bounds_m'])
        def center(br):
            return next(p['deck_z_m'] for p in br['profile'] if p['x_m']==250 and p['y_m']==250)
        self.assertGreater(center(high)-center(low),5.5)
        self.assertTrue(all(abs(p['y_m']-250)>4.5 for p in high['piers']))
