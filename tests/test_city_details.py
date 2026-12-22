"""Small, offline map, facade and inference regression cases."""
import unittest
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np
from shapely.geometry import Point, box

from cv_pipeline.facade_hq import consensus_view
from cv_pipeline.facade_segformer import _fit, _logits_to_seg_maps
from data_core.fetchers.osm import _build_polygon_from_element
from data_core.fusion import building_model
from data_core.fusion.appearance import cache_file, read_hq, resolve_appearance, save_hq
from data_core.fusion.buildings import infer_type, match_catalog
from data_core.fusion.crossings import align_crossings
from data_core.fusion.transit import _underpasses


class Grid:
    def latlon_to_m(self, y, x):
        return x, y


def node(i, x, y, **tags):
    return dict(type='node', id=i, lon=x, lat=y, tags=tags)


def way(i, ids, **tags):
    return dict(type='way', id=i, nodes=ids, tags=tags)


def tile(lo=-50, hi=50):
    return dict(bounds_m=dict(min_x=lo, max_x=hi, min_y=-50, max_y=50),
                environment=dict(portals=[], roads_centerlines=[], street_furniture=[]))


class MapCases(unittest.TestCase):
    def test_island_inside_multipolygon_courtyard_survives(self):
        points, ways, members = {}, {}, []
        for i, size in enumerate((20, 12, 4)):
            ids = [i*4+j for j in range(4)]
            points.update(zip(ids, box(-size, -size, size, size).exterior.coords))
            ways[i] = way(i, ids+[ids[0]])
            members.append(dict(type='way', ref=i, role='inner' if i == 1 else 'outer'))
        poly = _build_polygon_from_element(dict(type='relation', tags=dict(type='multipolygon'),
                                                members=members), points, ways)
        self.assertTrue(poly.is_valid)
        self.assertTrue(poly.contains(Point(0, 0)))
        self.assertFalse(poly.contains(Point(8, 0)))
        self.assertEqual(poly.area, 40**2-24**2+8**2)

    def test_corner_house_accepts_second_address_and_rejects_nearer_conflicts(self):
        house = dict(id='osm:way/1', area_m2=120, poly_m=box(0, 0, 12, 10),
                     addr_housenumber='д. 17 корпус 2', addr_street='Онежская улица')
        def item(i, address):
            return dict(dgis_id=i, address=dict(components=[dict(street=s, number=n) for s, n in address]))
        wrong = item('1', [('Онежская', '17')])
        other = item('2', [('Тверская', '17к2')])
        correct = item('3', [('Тверская', '12'), ('ул. Онежская', '17к2')])
        catalog = [(wrong, 4, 4, ''), (other, 6, 5, ''), (correct, 13, 4, '')]
        self.assertEqual(match_catalog([house], catalog[:2]), {})
        self.assertEqual(match_catalog([house], catalog), {house['id']: correct})

    def test_flats_win_over_ground_floor_shop(self):
        b = dict(building_type='yes', area_m2=600, tags={'building:flats':'24','shop':'yes'})
        self.assertEqual(infer_type(b, None, None), ('apartments','osm'))
        b['tags'] = {'shop':'vacant'}
        self.assertEqual(infer_type(b, None, None), ('yes','unknown'))

    def test_tunnel_keeps_untagged_stairs_and_only_local_portals(self):
        elems = [node(i, x, 0) for i, x in enumerate((-16, -10, 10, 16))]
        elems += [way(10,[0,1],highway='steps'), way(11,[1,2],highway='footway',layer='-1'),
                  way(12,[2,3],highway='steps')]
        left, right = tile(-50, 0), tile(0, 50)
        for t in (left, right):
            _underpasses(t, Grid(), elems)
            self.assertEqual(len(t['environment']['portals']), 1)
        self.assertEqual(left['environment']['underpasses'], right['environment']['underpasses'])
        self.assertEqual(left['environment']['underpasses'][0]['path'], [(-16, 0), (16, 0)])
        for tags in (dict(access='private'), dict(foot='no'), {}):
            t = tile()
            mid = way(11, [1,2] if tags else [1,999,2], highway='footway',layer='-1',**tags)
            _underpasses(t, Grid(), elems[:5]+[mid,elems[-1]])
            self.assertFalse(t['environment']['portals'])

    def crossing_pair(self, distance=4, axes=(0,), other=None):
        t = tile()
        env = t['environment']
        env['roads_centerlines'] = [dict(coords_m=[[-20,y],[20,y]][::sign], width_m=6)
                                     for y,sign in ((0,1),(distance,-1))]
        elements = []
        for i, x in enumerate(axes):
            ids = [10*i+j for j in range(4)]
            for j,y in enumerate((-6,0,distance,distance+6)):
                kind = other if j==2 and other else 'traffic_signals'
                elements.append(node(ids[j],x,y,crossing=kind))
                if j in (1,2):
                    env['street_furniture'].append(dict(kind='crossing',id='osm:node/'+str(ids[j]),x=x,y=y))
            elements.append(way(100+i,ids,footway='crossing'))
        align_crossings(t, Grid(), elements)
        return env['street_furniture']

    def test_two_carriageways_one_single_crossing(self):
        result = self.crossing_pair()
        self.assertEqual(len(result),1)
        self.assertTrue(result[0]['signal'])
        self.assertEqual((result[0]['y'],result[0]['road_width_m']), (2,10))

    def test_do_not_join_refuge_island_parallel_axes_or_different_signals(self):
        self.assertEqual(len(self.crossing_pair(10)),2)
        self.assertEqual(len(self.crossing_pair(axes=(0,2.4))),2)
        self.assertEqual(len(self.crossing_pair(other='unmarked')),2)


def sample():
    return dict(geometry_source='osm', area_m2=60, centroid_m=[5,3], footprint_m=[[0,0],[10,0],[10,6],[0,6]],
                passport=dict(building_type='house', type_source='osm', levels=2, levels_source='osm'),
                sections=[dict(base_m=0, height_m=6, levels=2)])


class InferenceCases(unittest.TestCase):
    def test_no_self_label_in_features_and_bundled_models_run(self):
        t = dict(environment={}, buildings=[sample()])
        p = t['buildings'][0]['passport']
        x1,x2,_,_ = building_model.features(t)
        p['building_type'] = 'apartments'
        np.testing.assert_array_equal(x1,building_model.features(t)[0])
        p.update(building_type='house', levels=17)
        np.testing.assert_array_equal(x2,building_model.features(t)[1])
        models = building_model._load()
        for name,x in [('type',x1),('type_no_levels',x1[:,:-1]),('levels',x2)]:
            label,score = building_model.predict(models[name],x)
            self.assertTrue(0 < score[0] <= 1)
            self.assertIn(label[0],models[name]['classes'])

    def test_estimates_protect_known_data_parts_and_landmarks(self):
        buildings = [sample() for _ in range(6)]
        for b in buildings[1:]:
            b['passport'].update(levels_source='inferred',type_source='unknown',building_type='yes')
        buildings[1]['passport']['landmark']='gate_tower'
        buildings[2]['sections'][0]['part_id']='part'
        buildings[3]['sections'][0]['base_m']=4
        buildings[4]['passport'].update(osm_height_m=7,building_type='house',type_source='osm')
        t = dict(environment={},buildings=buildings)
        original = deepcopy(buildings)
        def predict(model,x):
            return np.full(len(x),'1' if '1' in model['limits'] else 'house'),np.full(len(x),.99)
        with patch.object(building_model,'predict',predict):
            building_model.apply_estimates(t)
        self.assertEqual(original[:5],buildings[:5])
        self.assertEqual(buildings[5]['passport']['type_source'],'neural')
        self.assertEqual(buildings[5]['passport']['type_model'],'type_no_levels')
        self.assertEqual(buildings[5]['sections'][0]['levels'],1)

    def test_facade_cache_tracks_geometry_and_keeps_legacy_data_readable(self):
        b = dict(sample(), id='osm:way/7')
        record = dict(source='hq_rectified_pano', edges_meta=[])
        with TemporaryDirectory() as folder:
            path = Path(folder)
            save_hq(b, record, path)
            self.assertEqual(read_hq(b, path)['source'], record['source'])
            b['sections'][0]['height_m'] += 3
            self.assertIsNone(read_hq(b, path))
            save_hq(b, record, path)
            b['footprint_m'][1][0] += 4
            self.assertIsNone(read_hq(b, path))
            cache_file(b, path).write_text('{"source":"fallback","edges_meta":[]}')
            self.assertEqual(read_hq(b, path)['source'], 'fallback')

    def test_two_disagreeing_panoramas_cannot_override_the_fallback(self):
        b = dict(sample(), appearance={'pri_hex':'#ccaa77', 'bay_width_m':3.3})
        resolve_appearance(b, dict(source='hq_rectified_pano', views=2, support=1, quality=.84,
                                   wall_primary_hex='#fafafa', window_spacing_m=4.8))
        self.assertEqual(b['appearance']['pri_hex'], '#ccaa77')
        self.assertEqual(b['appearance']['window_spacing_m'], 3.3)

    def test_mask_is_letterboxed_and_uncertain_pixels_are_not_paint(self):
        self.assertEqual(_fit(100,400,768),(288,0,192,768))
        self.assertEqual(_fit(400,100,768),(0,288,768,192))
        logits=np.zeros((1,3,8,8),np.float32)
        logits[0,2]=.1
        logits[0,2,2:6,:4]=8.
        mask, = _logits_to_seg_maps(logits,[(20,80)],.68)
        self.assertEqual(mask.shape,(20,80))
        self.assertTrue(np.all(mask[:,:20]==2))
        self.assertTrue(np.all(mask[:,60:]==255))

    def test_independent_facades_win_over_repeated_outlier(self):
        def view(i,color,score,spacing):
            return dict(panorama_id=i,wall_primary_hex=color,quality=score,window_spacing_m=spacing)
        views = [view('a','#c8b7a3',.78,3.2),view('b','#cfbaa7',.80,3.4),
                 view('c','#4f83ef',.94,4.6),view('c','#4f83ef',.96,4.7)]
        chosen=consensus_view(views)
        self.assertIn(chosen['panorama_id'],('a','b'))
        self.assertEqual((chosen['support'],chosen['views'],chosen['window_spacing_m']),(2,3,3.3))
