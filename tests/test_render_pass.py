"""Network-independent checks for render-time fixes to previously saved chunks."""
import copy
import unittest
from unittest.mock import patch

import numpy as np

from data_core.fusion.boundaries import compact_houses, reconcile_edges
from data_core.fusion.elevation import measured, interpolate_edges
from data_core.fusion.surface import _resolved_neighbours


def rect(x0, x1):
    return [[x0, 0], [x1, 0], [x1, 6], [x0, 6]]


def building(key, x0, x1, floors):
    footprint = rect(x0, x1)
    return dict(id=key, address=None, name=None, area_m2=(x1-x0)*6, geometry_source="osm",
                footprint_m=footprint, holes_m=[],
                sections=[dict(footprint_m=footprint, base_m=0, height_m=floors*3, levels=floors)],
                passport=dict(building_type="house", arch_class="brick", levels_source="osm"))


class RenderPassTests(unittest.TestCase):
    def test_harmonic_missing_tile_keeps_the_four_real_edges(self):
        north, east = np.meshgrid(np.linspace(80, 120, 9), np.linspace(80, 120, 9))
        # north/south run west to east, west/east run north to south.
        h = interpolate_edges([(0, 1, north), (0, -1, north + 40),
                               (1, 0, east + 40), (-1, 0, east)])
        np.testing.assert_allclose(h[0, :], np.linspace(80, 120, 80), atol=.006)
        np.testing.assert_allclose(h[:, -1], np.linspace(120, 160, 80), atol=.006)
        np.testing.assert_allclose(h[-1, :], np.linspace(120, 160, 80), atol=.006)
        np.testing.assert_allclose(h[:, 0], np.linspace(80, 120, 80), atol=.006)
        self.assertAlmostEqual(float(np.mean(h)), 120, places=2)
        self.assertLess(float(np.max(abs(np.diff(h, axis=1)))), 1)

    def test_one_known_edge_and_genuine_sea_level(self):
        sea = np.zeros((2, 2))
        self.assertTrue(measured(sea, "dem"))
        self.assertFalse(measured(sea, "flat_fallback"))
        self.assertFalse(measured(np.array([[0, np.nan], [2, 3]]), "dem"))
        self.assertIsNone(interpolate_edges([]))
        self.assertTrue(np.all(interpolate_edges([(0, 1, sea + 160)]) == 160))

    @patch("data_core.fusion.surface.recover")
    def test_sea_level_is_not_replaced_but_failed_measurement_is(self, fix):
        fix.return_value = (np.ones((80, 80))*121, "estimated_neighbours")
        tile = dict(bounds_m={}, terrain=dict(heights_m=[[0, 0], [0, 0]], source="measured"))
        _resolved_neighbours(tile, (), None)
        fix.assert_not_called()
        tile["terrain"]["source"] = "flat_fallback"
        _resolved_neighbours(tile, (), None)
        self.assertEqual(tile["terrain"]["source"], "estimated_neighbours")
        self.assertEqual(tile["terrain"]["original_source"], "flat_fallback")

    def test_edge_resolution_preserves_read_only_neighbour_and_courtyard(self):
        neighbour = building("tall", 4, 10, 4)
        neighbour["sections"][0]["holes_m"] = [[[5, 2], [6, 2], [6, 4], [5, 4]]]
        record = compact_houses([neighbour])
        before = copy.deepcopy(record)
        tile = dict(bounds_m=dict(min_x=0, min_y=0, max_x=7, max_y=10),
                    buildings=[building("low", 1, 5, 2)],
                    environment=dict(trees=[dict(x_m=x, y_m=3) for x in (4.5, 5.5, 6.5)]))
        reconcile_edges(tile, [(1, 0, None, {"_houses":record})])
        self.assertEqual(tile["environment"]["trees"], [dict(x_m=5.5, y_m=3)])
        self.assertEqual(max(x for x, _ in tile["buildings"][0]["sections"][0]["footprint_m"]), 4)
        self.assertEqual(record, before)
