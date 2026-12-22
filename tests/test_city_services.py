import math
import unittest

from data_core.fusion.building_use import special_use, apply_uses
from data_core.fusion.crossings import align_signals
from data_core.fusion.transit import services
from data_core.fusion.street_data import street_data


class Grid:
    def latlon_to_m(self, y, x):
        return x, y


def tile():
    return dict(bounds_m=dict(min_x=0, max_x=100, min_y=0, max_y=100), bbox_wgs84=[0,0,1,1],
                buildings=[], environment=dict(roads_centerlines=[], bridges=[], railways=[],
                                               platforms=[], street_furniture=[], storefronts=[]))


class CityServices(unittest.TestCase):
    def test_surface_route_ref_and_platform_only_terminus(self):
        members=[dict(type='node',ref=n,role='platform') for n in (10,11)]
        members.append(dict(type='way',ref=33))
        items=[dict(type='way',id=33,nodes=[1,2]),
               dict(type='relation',id=73,tags={'route':'bus','name':'Автобус 15А: Парк — Поле'},members=members)]
        r=services(items)['osm:way/33'][0]
        self.assertEqual((r['ref'],r['terminal']),('15А','osm:node/11'))
        items.append(dict(type='relation',id=12,tags={'route_master':'bus','ref':'М48'},
                          members=[dict(type='relation',ref=73)]))
        self.assertEqual(services(items)['osm:way/33'][0]['ref'],'М48')

    def test_contraflow_and_bus_position_match_route_stop_id(self):
        t=tile()
        r=dict(id='osm:way/33',kind='secondary',coords_m=[[10,20],[90,20]],width_m=8)
        t['environment']['roads_centerlines']=[r]
        nodes=[dict(type='node',id=i,lat=20,lon=x,tags=dict(public_transport='stop_position',bus='yes'))
               for i,x in [(1,10),(2,90)]]
        elements=nodes+[dict(type='way',id=33,nodes=[1,2],tags={'highway':'secondary','oneway':'yes','oneway:psv':'no'}),
            dict(type='relation',id=19,tags={'route':'bus','ref':'7'},
                 members=[dict(type='node',ref=i,role='stop') for i in [2,1]]+[dict(type='way',ref=33)])]
        street_data(t,Grid(),elements)
        self.assertTrue(r['bus_contraflow'])
        self.assertEqual(r['routes'][0]['sign'],-1)
        self.assertEqual(r['routes'][0]['terminal'],t['environment']['bus_positions'][0]['id'])
        self.assertFalse(t['environment']['rail_stops'])

    def test_oblique_signals_use_the_same_axes(self):
        lights=[dict(id=str(i),kind='traffic_signals',x=x,y=y,yaw_rad=math.radians(a),road_width_m=10)
                for i,(x,y,a) in enumerate([(0,0,38),(33,-13,154),(16,28,-140),(55,16,-32)])]
        align_signals(dict(street_furniture=lights),Grid(),{},[])
        phases=[s['signal_phase'] for s in lights]
        self.assertEqual(phases[0],phases[2])
        self.assertEqual(phases[1],phases[3])
        self.assertNotEqual(phases[0],phases[1])

    def test_shop_or_chapel_name_does_not_replace_housing(self):
        self.assertIsNone(special_use('apartments',dict(shop='supermarket'),'ТЦ Восток'))
        self.assertIsNone(special_use('yes',dict(tourism='museum'),'Музей «Храм»'))
        self.assertEqual(special_use('yes',dict(amenity='place_of_worship',religion='muslim'))[0],'mosque')
        self.assertEqual(special_use('retail',{},'ТРЦ Сад')[0],'mall')

    def test_repair_uses_real_parts_and_keeps_surveyed_heights(self):
        t=tile()
        sec=dict(height_m=23,base_m=0,part_id='osm:way/4')
        b=dict(id='osm:way/2',area_m2=450,sections=[sec],passport=dict(building_type='yes',levels=3))
        t['buildings']=[b]
        t['environment']['storefronts']=[dict(building_id=b['id'])]
        apply_uses(t,[dict(type='way',id=2,tags=dict(building='church')),
                      dict(type='way',id=4,tags={'tower:type':'bell_tower','roof:shape':'onion'})])
        self.assertEqual(b['passport']['arch_class'],'religious')
        self.assertFalse(t['environment']['storefronts'])
        self.assertEqual((sec['height_m'],sec['part_use'],sec['roof_shape']),(23,'bell_tower','onion'))
