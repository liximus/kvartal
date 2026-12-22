import unittest

import numpy as np
from shapely.geometry import LineString, MultiPolygon, Point, Polygon

from data_core.fusion import _shapely_compat as compat


class ShapelyCompatTest(unittest.TestCase):
    def test_strtree_single_and_batch_queries(self):
        p0 = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
        p1 = Polygon([(20, 0), (30, 0), (30, 10), (20, 10)])
        # Duplicate reference to p0 to verify id()-collision safety
        tree = compat.CompatSTRtree([p0, p1, p0])

        # Single geometry queries
        self.assertEqual(tree.query(Point(5, 5), predicate="within").tolist(), [0, 2])
        self.assertEqual(tree.query(Point(25, 5), predicate="intersects").tolist(), [1])
        self.assertEqual(tree.query(Point(12, 5), predicate="dwithin", distance=2.5).tolist(), [0, 2])
        self.assertEqual(tree.query(Point(12, 5), predicate="dwithin", distance=1.0).tolist(), [])
        self.assertEqual(tree.query(p0.buffer(1), predicate="covers").tolist(), [0, 2])
        self.assertEqual(tree.nearest(Point(22, 5)), 1)

        # Batch query returning (2, N) array
        pts = compat.points([(5, 5), (25, 5), (50, 50)])
        res = tree.query(pts, predicate="within")
        self.assertEqual(res.shape, (2, 3))
        self.assertEqual(res.tolist(), [[0, 0, 1], [0, 2, 1]])

        # Empty batch match
        empty = tree.query(compat.points([(100, 100)]), predicate="within")
        self.assertEqual(empty.shape, (2, 0))

    def test_strtree_no_recursion_when_patched(self):
        import shapely
        import shapely.strtree
        orig_top = getattr(shapely, "STRtree", None)
        orig_mod = shapely.strtree.STRtree
        try:
            shapely.STRtree = compat.CompatSTRtree
            shapely.strtree.STRtree = compat.CompatSTRtree
            tree = compat.CompatSTRtree([Polygon([(0, 0), (5, 0), (5, 5), (0, 5)])])
            self.assertEqual(tree.query(Point(2, 2), predicate="within").tolist(), [0])
        finally:
            if orig_top is not None:
                shapely.STRtree = orig_top
            shapely.strtree.STRtree = orig_mod

    def test_strtree_empty(self):
        tree = compat.CompatSTRtree([])
        self.assertEqual(tree.query(Point(0, 0)).tolist(), [])
        self.assertEqual(tree.query([Point(0, 0)]).shape, (2, 0))
        with self.assertRaises(ValueError):
            tree.nearest(Point(0, 0))

    def test_geometry_helpers(self):
        poly = Polygon([(0.004, 0.006), (10.001, 0.002), (10.003, 10.004), (0.004, 0.006)])
        snapped = compat.set_precision(poly, 0.01)
        self.assertAlmostEqual(snapped.exterior.coords[0][0], 0.0, places=6)
        self.assertAlmostEqual(snapped.exterior.coords[0][1], 0.01, places=6)

        mp = MultiPolygon([
            Polygon([(0, 0), (1, 0), (1, 1), (0, 1)]),
            Polygon([(2, 0), (3, 0), (3, 1), (2, 1)]),
        ])
        parts = compat.get_parts(mp)
        self.assertEqual(len(parts), 2)
        self.assertAlmostEqual(compat.union_all(parts).area, 2.0, places=6)

        pts = compat.points([[(0, 0), (1, 0)], [(2, 0), (3, 0)]])
        self.assertEqual(pts.shape, (2, 2))
        dists = compat.distance(pts, LineString([(0, 1), (3, 1)]))
        self.assertEqual(dists.shape, (2, 2))
        np.testing.assert_allclose(dists, 1.0)

        polys = compat.polygons([
            [(0, 0), (2, 0), (2, 2), (0, 2)],
            [(10, 0), (12, 0), (12, 2), (10, 2)],
        ])
        self.assertEqual(len(polys), 2)
        big = Polygon([(-1, -1), (5, -1), (5, 5), (-1, 5)])
        self.assertEqual(compat.covers(big, polys).tolist(), [True, False])
        self.assertEqual(compat.intersects(big, polys).tolist(), [True, False])
        self.assertTrue(compat.contains_xy(big, 1.0, 1.0))
        self.assertFalse(compat.contains_xy(big, 9.0, 1.0))

        coords = compat.get_coordinates([Polygon([(0, 0), (1, 0), (0, 1)])])
        self.assertEqual(coords.shape, (4, 2))

        tri = compat.constrained_delaunay_triangles(Polygon([(0, 0), (4, 0), (4, 4), (0, 4)]))
        self.assertGreaterEqual(len(tri.geoms), 2)
        self.assertAlmostEqual(sum(g.area for g in tri.geoms), 16.0, places=6)

        line = LineString([(0, 0), (10, 0)])
        left = compat._compat_offset_curve(line, 2.0)
        right = compat._compat_offset_curve(line, -2.0)
        self.assertAlmostEqual(left.centroid.y, 2.0, places=6)
        self.assertAlmostEqual(right.centroid.y, -2.0, places=6)


if __name__ == "__main__":
    unittest.main()
