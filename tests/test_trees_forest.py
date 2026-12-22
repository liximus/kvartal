import unittest
import numpy as np
from shapely.geometry import Polygon

from data_core.fetchers.sat_esri import SatelliteImage
from vision.trees_sat import detect_trees_v4


class _DummyProj:
    def __init__(self, min_x=0.0, min_y=0.0, max_x=100.0, max_y=100.0):
        self.min_x = min_x
        self.min_y = min_y
        self.max_x = max_x
        self.max_y = max_y


class _DummySat:
    def __init__(self, rgb, proj, m_per_px=0.5):
        self.rgb = rgb
        self.proj = proj
        self.m_per_px = m_per_px

    def m_to_px(self, x, y):
        H, W = self.rgb.shape[:2]
        u = (x - self.proj.min_x) / (self.proj.max_x - self.proj.min_x)
        v = (self.proj.max_y - y) / (self.proj.max_y - self.proj.min_y)
        return u * (W - 1), v * (H - 1)

    def px_to_m(self, px, py):
        H, W = self.rgb.shape[:2]
        u = px / max(1, W - 1)
        v = py / max(1, H - 1)
        return self.proj.min_x + u * (self.proj.max_x - self.proj.min_x), self.proj.max_y - v * (self.proj.max_y - self.proj.min_y)


class TestTreesForest(unittest.TestCase):
    def test_forest_density_stratification_and_exclusions(self):
        proj = _DummyProj(0.0, 0.0, 100.0, 100.0)
        # 200x200 px synthetic satellite image (0.5 m/px) with textured green foliage inside forest
        rng = np.random.default_rng(42)
        rgb = np.zeros((200, 200, 3), dtype=np.uint8)
        rgb[:, :, 0] = 60 + rng.integers(0, 35, (200, 200), dtype=np.uint8)
        rgb[:, :, 1] = 105 + rng.integers(0, 45, (200, 200), dtype=np.uint8)
        rgb[:, :, 2] = 45 + rng.integers(0, 25, (200, 200), dtype=np.uint8)
        sat = _DummySat(rgb, proj, m_per_px=0.5)

        forest_poly = Polygon([(10, 10), (90, 10), (90, 90), (10, 90)])
        building_poly = Polygon([(40, 40), (55, 40), (55, 55), (40, 55)])
        road_coords = [(0, 25), (100, 25)]

        osm_data = {
            "buildings": [{"id": "b1", "poly_m": building_poly}],
            "neighbor_buildings": [],
            "water": [],
            "platforms": [],
            "roads": [{"id": "r1", "kind": "residential", "width_m": 6.0, "coords_m": road_coords}],
            "railways": [],
            "osm_trees": [],
            "green_areas": [{"id": "f1", "kind": "forest", "leaf_type": "mixed", "poly_m": forest_poly}],
        }

        trees = detect_trees_v4(sat, osm_data)
        self.assertGreater(len(trees), 100)

        forest_trees = [t for t in trees if t.get("forest")]
        self.assertGreater(len(forest_trees), 80)

        heights = [t["height_m"] for t in forest_trees]
        trunks = [t.get("trunk_scale", 1.0) for t in forest_trees]
        self.assertTrue(any(h < 8.5 for h in heights), f"Expected understory trees <8.5m, min={min(heights)}")
        self.assertTrue(any(h > 14.0 for h in heights), f"Expected tall canopy trees >14m, max={max(heights)}")
        self.assertGreater(max(trunks) - min(trunks), 0.35, "Expected varied trunk_scale values")

        # Zero trees inside building footprint or road corridor
        for t in trees:
            x, y = t["x_m"], t["y_m"]
            self.assertFalse(40.0 <= x <= 55.0 and 40.0 <= y <= 55.0, f"Tree inside building: {t}")
            self.assertFalse(22.0 <= y <= 28.0, f"Tree inside road: {t}")

    def test_urban_scene_keeps_park_dense_and_thins_outside(self):
        proj = _DummyProj(0.0, 0.0, 120.0, 120.0)
        rng = np.random.default_rng(7)
        rgb = np.zeros((240, 240, 3), dtype=np.uint8)
        rgb[:, :, 0] = 60 + rng.integers(0, 35, (240, 240), dtype=np.uint8)
        rgb[:, :, 1] = 105 + rng.integers(0, 45, (240, 240), dtype=np.uint8)
        rgb[:, :, 2] = 45 + rng.integers(0, 25, (240, 240), dtype=np.uint8)
        sat = _DummySat(rgb, proj, m_per_px=0.5)

        park_poly = Polygon([(5, 5), (55, 5), (55, 55), (5, 55)])
        buildings = [
            {"id": "b1", "poly_m": Polygon([(70, 10), (80, 10), (80, 20), (70, 20)])},
            {"id": "b2", "poly_m": Polygon([(95, 10), (105, 10), (105, 20), (95, 20)])},
            {"id": "b3", "poly_m": Polygon([(70, 70), (80, 70), (80, 80), (70, 80)])},
            {"id": "b4", "poly_m": Polygon([(95, 70), (105, 70), (105, 80), (95, 80)])},
        ]
        osm_data = {
            "buildings": buildings,
            "neighbor_buildings": [],
            "water": [],
            "platforms": [],
            "roads": [],
            "railways": [],
            "osm_trees": [],
            "green_areas": [{"id": "p1", "kind": "park", "poly_m": park_poly}],
        }

        trees = detect_trees_v4(sat, osm_data)
        in_park = [t for t in trees if t.get("park")]
        outside = [t for t in trees if not t.get("park") and t["x_m"] > 60 and t["y_m"] > 60]
        self.assertGreater(len(in_park), 40, f"Expected dense park trees, got {len(in_park)}")
        self.assertLess(len(outside), 20, f"Expected thinned urban trees outside park, got {len(outside)}")
        for i, a in enumerate(outside):
            for b in outside[i + 1:]:
                dist = ((a["x_m"] - b["x_m"]) ** 2 + (a["y_m"] - b["y_m"]) ** 2) ** 0.5
                self.assertGreaterEqual(dist, 7.9, f"Urban trees too close: {dist:.2f}m")


if __name__ == "__main__":
    unittest.main()
