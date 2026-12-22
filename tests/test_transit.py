import unittest
from shapely.geometry import LineString,Polygon
from data_core.fusion.transit import extract,services


class Grid:
    def latlon_to_m(self,y,x):
        return x,y


class TransitTests(unittest.TestCase):
    def test_arrival_announcement(self):
        from data_core.announcer import phrases
        self.assertEqual(phrases('Парк',False,True,'Лесная'),['Станция Парк.','Следующая станция Лесная.'])
        self.assertEqual(phrases('Парк',True,True,''),['Остановка Парк.'])
        self.assertEqual(phrases('Парк',True),['Следующая остановка Парк.'])


    def test_route_direction_uses_connected_ways(self):
        members=[dict(type='way',ref=i) for i in [3,7]]
        items=[dict(type='way',id=3,nodes=[1,2]),dict(type='way',id=7,nodes=[4,2]),
               dict(type='relation',id=52,tags={'route':'bus','ref':'7A'},members=members)]
        routes=services(items)
        self.assertEqual(routes['osm:way/3'][0]['sign'],1)
        self.assertEqual(routes['osm:way/7'][0]['sign'],-1)
        self.assertEqual(routes['osm:way/7'][0]['index'],1)

    def test_long_way_uses_stop_order_without_adjacent_members(self):
        members=[dict(type='node',ref=i,role='stop') for i in [3,2]]
        members.append(dict(type='way',ref=7))
        items=[dict(type='way',id=7,nodes=[1,2,3,4]),
               dict(type='relation',id=61,tags={'route':'train'},members=members)]
        route=services(items)['osm:way/7'][0]
        self.assertEqual(route['sign'],-1)
        self.assertEqual(route['terminal'],'osm:node/2')

    def test_platform_without_highway_tag_in_saved_chunk(self):
        env=dict(roads_centerlines=[],bridges=[],railways=[],platforms=[],street_furniture=[])
        tile=dict(bounds_m=dict(min_x=0,max_x=100,min_y=0,max_y=100),buildings=[],environment=env)
        elements=[dict(type='node',id=i,lon=x,lat=20,tags=dict(public_transport='platform',
                       bus='yes',name='Парк',route_ref='17; 21')) for i,x in enumerate([20,104])]
        extract(tile,Grid(),elements)
        self.assertEqual(len(env['street_furniture']),1)
        self.assertEqual(env['street_furniture'][0]['route_refs'],['17','21'])

    def test_track_clearance_and_station_identity(self):
        h=dict(footprint_m=[[2,2],[8,2],[8,10],[2,10]],centroid_m=[5,6],passport=dict(arch_class='transport_hub'))
        env=dict(roads_centerlines=[],bridges=[],railways=[dict(id='track',kind='tram',coords_m=[[0,14],[80,14]])],
                 platforms=[dict(id='p',name='Street',polygon_m=[[2,13],[25,13],[25,18],[2,18]])],
                 street_furniture=[dict(kind='tram_stop',x=12,y=14)])
        tile=dict(bounds_m=dict(min_x=0,max_x=100,min_y=0,max_y=100),buildings=[h],environment=env)
        elements=[dict(type='node',id=1,lon=8,lat=6,tags=dict(railway='subway_entrance',network='S')),
                  dict(type='node',id=2,lon=43,lat=42,tags=dict(railway='halt',network='S',name='Central'))]
        extract(tile,Grid(),elements)
        self.assertEqual(h['station'],'Central')
        self.assertTrue(env['portals'][0]['attached'])
        self.assertEqual(env['street_furniture'][-1]['kind'],'station_door')
        self.assertGreater(env['street_furniture'][0]['board_y'],15.4)
        self.assertGreater(Polygon(env['platforms'][0]['polygon_m']).distance(LineString([[0,14],[80,14]])),1.4)

    def test_underground_rail_is_clipped_and_not_a_surface_platform(self):
        env=dict(roads_centerlines=[],bridges=[],railways=[],platforms=[],street_furniture=[])
        tile=dict(bounds_m=dict(min_x=0,max_x=100,min_y=0,max_y=100),buildings=[],environment=env)
        elements=[dict(type='node',id=i,lon=x,lat=50) for i,x in enumerate([-5,50,109])]
        elements[1]['tags']=dict(railway='stop',subway='yes',name='Park')
        elements.append(dict(type='way',id=8,nodes=[0,1,2],tags=dict(railway='subway',tunnel='yes')))
        extract(tile,Grid(),elements)
        self.assertTrue(env['railways'][0]['underground'])
        self.assertEqual(env['railways'][0]['coords_m'],[[0,50],[50,50],[100,50]])
        self.assertEqual(env['rail_stops'][0]['mode'],'subway')

    def test_stop_area_beats_nearer_unrelated_station(self):
        env=dict(roads_centerlines=[],bridges=[],railways=[],platforms=[],street_furniture=[])
        tile=dict(bounds_m=dict(min_x=0,max_x=100,min_y=0,max_y=100),buildings=[],environment=env)
        elements=[dict(type='node',id=1,lon=48,lat=49,tags=dict(railway='subway_entrance')),
                  dict(type='node',id=2,lon=48,lat=50,tags=dict(railway='halt',name='Rail')),
                  dict(type='node',id=3,lon=89,lat=95,tags=dict(railway='station',station='subway',name='Underground')),
                  dict(type='relation',id=4,tags=dict(public_transport='stop_area'),
                       members=[dict(type='node',ref=i) for i in [1,3]])]
        for line,colour in [('A','#717ABB'),('B','#EC1840')]:
            elements.append(dict(type='relation',id=ord(line),tags=dict(route='subway',ref=line,colour=colour),
                                 members=[dict(type='node',ref=3,role='stop')]))
        extract(tile,Grid(),elements)
        self.assertEqual(env['portals'][0]['lines'],[dict(ref='A',colour='#717abb'),dict(ref='B',colour='#ec1840')])
        self.assertEqual(env['portals'][0]['name'],'Underground')
        self.assertEqual(env['portals'][0]['mode'],'subway')

    def test_shelters_face_road_and_tracks_regardless_of_line_direction(self):
        import math
        from data_core.fusion.transit import _platforms
        for line in ([[0,0],[40,0]],[[40,0],[0,0]]):
            for side in (-1,1):
                bus=dict(kind='bus_stop',x=15,y=side*5)
                tram=dict(kind='tram_stop',x=15,y=side*3)
                env=dict(roads_centerlines=[dict(coords_m=line)],
                         railways=[dict(kind='tram',coords_m=line)],
                         platforms=[dict(id='p',polygon_m=[[2,2*side],[25,2*side],[25,5*side],[2,5*side]])],
                         street_furniture=[bus,tram])
                _platforms(env,{})
                for item in (bus,tram):
                    self.assertGreater(math.cos(item['yaw_rad'])*side,.99)

    def test_station_arm_links_an_elevated_walkway_to_the_platform(self):
        from data_core.fusion.street_data import _platform_stairs
        def bridge(points,z):
            return dict(kind='footway',covered='yes',profile=[
                dict(x_m=x,y_m=y,deck_z_m=z) for x,y in points])
        main=bridge([(0,0),(20,0),(40,0)],7)
        arm=bridge([(20,12),(20,0)],.2)
        platform=Polygon([(16,20),(24,20),(24,70),(16,70)])
        _platform_stairs(dict(bridges=[main,arm]),[(platform,'Park')],lambda x,y:0)
        self.assertEqual(main['station_forks'],[1])
        self.assertEqual(arm['profile'][0]['deck_z_m'],7)
        last=arm['profile'][-1]
        self.assertAlmostEqual(last['deck_z_m'],.94)
        self.assertGreater(last['y_m'],20)
