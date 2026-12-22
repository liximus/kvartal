import unittest
import numpy as np
from shapely.geometry import Polygon

from cv_pipeline.facade_hq import consensus_view
from data_core.fusion.appearance import resolve_appearance
from vision.trees_sat import detect_paved_surfaces_from_sat


class _DummyProj:
    def __init__(self, size=120.0):
        self.min_x, self.min_y, self.max_x, self.max_y = 0.0, 0.0, size, size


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
        return (
            self.proj.min_x + u * (self.proj.max_x - self.proj.min_x),
            self.proj.max_y - v * (self.proj.max_y - self.proj.min_y),
        )


class TestRealismUpgrades(unittest.TestCase):
    def test_detect_paved_surfaces_finds_courtyard_asphalt_and_excludes_lawn(self):
        proj = _DummyProj(120.0)
        # 240x240 green lawn background with a 40x40m neutral grey asphalt yard in the middle
        rgb = np.zeros((240, 240, 3), dtype=np.uint8)
        rgb[:, :] = (78, 122, 64)  # lawn green
        rgb[80:160, 80:160] = (128, 129, 126)  # neutral grey paved courtyard
        sat = _DummySat(rgb, proj, m_per_px=0.5)
        osm = {"buildings": [], "neighbor_buildings": [], "green_areas": [], "water": [], "roads": []}

        yards = detect_paved_surfaces_from_sat(sat, osm)
        self.assertEqual(len(yards), 1)
        poly = Polygon(yards[0]["exterior_m"])
        self.assertGreater(poly.area, 900.0)
        self.assertLess(poly.area, 2000.0)

    def test_consensus_view_blends_supporting_views_and_propagates_features(self):
        views = [
            {
                "panorama_id": "p1",
                "quality": 0.75,
                "wall_primary_hex": "#c89678",
                "upper_hex": "#e2dcd0",
                "ground_glazed": True,
                "glazing_ratio": 0.24,
                "window_spacing_m": 3.2,
                "win_aspect": 0.9,
            },
            {
                "panorama_id": "p2",
                "quality": 0.65,
                "wall_primary_hex": "#be8c70",
                "secondary_hex": "#765446",
                "ground_glazed": True,
                "glazing_ratio": 0.28,
                "window_spacing_m": 3.4,
                "win_aspect": 0.94,
            },
        ]
        res = consensus_view(views)
        self.assertEqual(res["support"], 2)
        self.assertEqual(res["views"], 2)
        self.assertTrue(res["ground_glazed"])
        self.assertEqual(res["upper_hex"], "#e2dcd0")
        self.assertEqual(res["secondary_hex"], "#765446")
        self.assertAlmostEqual(res["glazing_ratio"], 0.26, places=2)

    def test_resolve_appearance_forwards_compact_hq_fields(self):
        b = {
            "id": "osm:way/1",
            "footprint_m": [[0, 0], [20, 0], [20, 12], [0, 12]],
            "passport": {},
            "appearance": {"source": "fallback_passport", "pri_hex": "#c4b8a6", "base_hex": "#706d68"},
        }
        hq = {
            "source": "hq_rectified_pano",
            "views": 2,
            "support": 2,
            "quality": 0.72,
            "wall_primary_hex": "#c48a6b",
            "secondary_hex": "#d9cfc1",
            "upper_hex": "#dfd8cc",
            "ground_hex": "#6a645d",
            "ground_glazed": True,
            "glazing_ratio": 0.27,
            "edges_meta": [
                {"edge_idx": 0, "length_m": 20.0, "normal_az_deg": 180.0, "pano_matched": True, "has_balconies": True, "is_blank": False},
                {"edge_idx": 1, "length_m": 12.0, "normal_az_deg": 90.0, "pano_matched": True, "has_balconies": False, "is_blank": True},
            ],
        }
        resolve_appearance(b, hq)
        app = b["appearance"]
        self.assertEqual(app["upper_hex"], "#dfd8cc")
        self.assertEqual(app["secondary_hex"], "#d9cfc1")
        self.assertEqual(app["ground_hex"], "#6a645d")
        self.assertTrue(app["ground_glazed"])
        self.assertAlmostEqual(app["glazing_ratio"], 0.27, places=2)
        self.assertEqual(app["edges_meta"][1]["is_blank"], True)

    def test_is_chunk_stale_and_hq_stale_flags(self):
        from data_core.chunk_manager import CHUNK_FEATURE_VERSION, is_chunk_stale
        from data_core.fusion.appearance import HQ_FEATURE_VERSION, is_hq_stale

        legacy_tile = {"chunk": {"cx": 0, "cy": 0, "stage": "hq"}, "environment": {"trees": []}}
        fresh_tile = {
            "chunk": {"cx": 0, "cy": 0, "stage": "hq", "feature_version": CHUNK_FEATURE_VERSION},
            "environment": {"trees": [], "paved_yards": []},
        }
        self.assertTrue(is_chunk_stale(legacy_tile))
        self.assertFalse(is_chunk_stale(fresh_tile))

        self.assertTrue(is_hq_stale({"source": "hq_rectified_pano", "wall_primary_hex": "#c4b8a6"}))
        self.assertFalse(is_hq_stale({"source": "hq_rectified_pano", "hq_version": HQ_FEATURE_VERSION}))
        self.assertFalse(is_hq_stale({"source": "fallback"}))


if __name__ == "__main__":
    unittest.main()
