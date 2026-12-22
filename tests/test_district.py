import unittest
from unittest.mock import patch

from shapely.geometry import LineString, Polygon

from data_core.fusion.architecture import architecture, roof_mesh
from data_core.fusion.street_data import lane_gaps
from data_core.fusion.surface import _clear_streets, _unify_viaducts
from data_core.maptiles import basemap
from data_core.places import search_local


class DistrictTests(unittest.TestCase):
    def test_roof_preserves_courtyard(self):
        shape = Polygon([(0,0),(40,0),(40,60),(0,60)], [[(11,10),(28,10),(28,40),(11,40)]])
        mesh = roof_mesh(shape)
        self.assertAlmostEqual(sum(Polygon(t).area for t in mesh), shape.area)
        self.assertTrue(all(shape.covers(Polygon(t)) for t in mesh))
        self.assertTrue(any(z>.9 for tri in mesh for x,y,z in tri))

    def test_building_passage_remains_open(self):
        section = dict(height_m=14,base_m=0,levels=4,footprint_m=[[0,0],[20,0],[20,20],[0,20]])
        house = dict(passport={},sections=[section])
        lane = dict(width_m=4,coords_m=[[-5,10],[25,10]],passage=True)
        architecture(dict(buildings=[house],environment=dict(roads_centerlines=[lane])))
        lower,upper = house['sections'][:-1],house['sections'][-1]
        self.assertEqual(len(lower),2)
        self.assertEqual(len(upper['portals']),2)
        self.assertEqual(upper['height_m']+upper['base_m'],14)
        self.assertTrue(all(Polygon(t['footprint_m']).disjoint(LineString(lane['coords_m'])) for t in lower))

    def test_shared_viaduct(self):
        roads = [dict(id=str(y),width_m=8,profile=[dict(x_m=x,y_m=y,deck_z_m=z)
                 for x,z in [(0,0),(40,5),(80,0)]]) for y in (4,-4)]
        deck = dict(id='deck',profile=[],polygon_m=[[0,-9],[80,-9],[80,9],[0,9]])
        _unify_viaducts(dict(bridges=roads+[deck]),lambda x,y:0,
                         dict(min_x=-10,max_x=100,min_y=-20,max_y=20))
        self.assertEqual([r['shared'] for r in roads],['deck','deck'])
        self.assertAlmostEqual(sum(Polygon(r).area for r in deck['spans']),1440)
        self.assertTrue(all(abs(a[0]-b[0])>0 for a,b in deck['parapets']))

    def test_road_clearance(self):
        poly = [[-10,-4],[10,-4],[10,4],[-10,4]]
        crossing = [[0,-9],[0,9]]
        env = dict(unified_asphalt=[dict(exterior_m=poly)],curb_rings_m=[crossing],
                   barriers=[dict(coords_m=crossing)],sidewalks=[],bridges=[],
                   street_furniture=[],streetlamps=[],trees=[dict(x_m=0,y_m=0)])
        _clear_streets(env)
        self.assertEqual(len(env['barriers']),2)
        self.assertFalse(env['trees'])
        for line in env['curb_rings_m']:
            self.assertFalse(Polygon(poly).buffer(-.2).intersects(LineString(line)))

    def test_cross_street_width_controls_paint(self):
        roads = [dict(width_m=6,coords_m=[[-10,0],[0,0],[10,0]]),
                 dict(width_m=12,coords_m=[[0,-15],[0,0],[0,15]])]
        lane_gaps(dict(roads_centerlines=roads))
        self.assertGreater(roads[0]['mark_gaps'][0][1],6)
        self.assertLess(roads[1]['mark_gaps'][0][1],4)

    @patch('data_core.places.update_index',return_value={'0_0':(None,[
        ['коптево','Коптево','Станция',0,0,1],['коптево','Коптево','Улица',0,0,1]])})
    def test_search_and_preview(self,index):
        self.assertEqual([p['kind'] for p in search_local('МЦК Коптево')],['Станция'])
        self.assertEqual(search_local('Коптевоо')[0]['name'],'Коптево')
        self.assertEqual(search_local('СПб')[0]['name'],'Санкт-Петербург')
        self.assertTrue(search_local('-34.5, -58.3')[0]['outside'] or search_local('55.83,37.51')[0]['outside'])
        self.assertTrue(0<len(basemap(0,0,1,800,600))<50)


class PedestrianSpaceTests(unittest.TestCase):
    def test_guardrail_and_footway_override_estimated_width(self):
        road = dict(kind='tertiary',width_m=8,coords_m=[[0,0],[24,0]],parking_strip_m=2.2)
        env = dict(roads_centerlines=[road],
                   unified_asphalt=[dict(exterior_m=[[0,-4],[24,-4],[24,4],[0,4]])],
                   barriers=[dict(kind='guard_rail',coords_m=[[24,1.5],[0,1.5]])],
                   paths=[dict(kind='footway',coords_m=[[0,3],[24,3]])],
                   curb_rings_m=[[[0,4],[24,4]]],sidewalks=[],bridges=[],
                   street_furniture=[],streetlamps=[],trees=[],
                   parked_cars=[dict(kind='curbside',x_m=8,y_m=-2.85),
                                dict(kind='parking_lot',x_m=12,y_m=-10)])
        _clear_streets(env)
        self.assertNotIn('parking_strip_m',road)
        self.assertLess(road['edge_insets_m'][0],-2.4)
        self.assertEqual([car['kind'] for car in env['parked_cars']],['parking_lot'])
        self.assertTrue(env['barriers'])
        self.assertFalse(env['curb_rings_m'])
        walk = LineString([[1,3],[23,3]])
        self.assertTrue(any(Polygon(p['exterior_m']).covers(walk) for p in env['sidewalks']))
        self.assertTrue(all(Polygon(p['exterior_m']).disjoint(walk) for p in env['unified_asphalt']))

    def test_parallel_walk_without_fence_preserves_cross_street(self):
        road=dict(kind='secondary',width_m=8,coords_m=[[0,0],[40,0]])
        cross=dict(kind='residential',width_m=6,coords_m=[[20,-10],[20,10]])
        env=dict(roads_centerlines=[road,cross],barriers=[],curb_rings_m=[],sidewalks=[],
                 paths=[dict(kind='footway',coords_m=[[0,4],[40,4]])],
                 unified_asphalt=[dict(exterior_m=[[0,-4],[40,-4],[40,4],[0,4]])],
                 bridges=[],streetlamps=[],street_furniture=[],trees=[])
        _clear_streets(env)
        self.assertLess(road['edge_insets_m'][0],-.8)
        self.assertNotIn('edge_insets_m',cross)
        zones=[Polygon(p['exterior_m'],p['holes_m']) for p in env['unified_asphalt']]
        self.assertTrue(any(p.covers(LineString([[18,3.8],[22,3.8]])) for p in zones))
        self.assertFalse(any(p.intersects(LineString([[2,3.8],[12,3.8]])) for p in zones))
