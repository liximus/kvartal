from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent.parent


class MobileLazyImportsTests(unittest.TestCase):
    def test_core_modules_do_not_import_heavy_ml(self) -> None:
        code = (
            "import sys\n"
            "import data_core.chunk_server\n"
            "import data_core.chunk_manager\n"
            "import data_core.build_scene_v4\n"
            "import data_core.fusion.topology\n"
            "import data_core.mobile_server\n"
            "heavy = [m for m in ('torch', 'transformers', 'onnxruntime', 'sklearn') if m in sys.modules]\n"
            "assert not heavy, f'Unexpected heavy imports: {heavy}'\n"
            "print('OK')\n"
        )
        res = subprocess.run(
            [sys.executable, "-c", code],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(res.returncode, 0, f"stdout={res.stdout}\nstderr={res.stderr}")
        self.assertIn("OK", res.stdout)

    def test_roof_wings_and_fallback_palette_reexports(self) -> None:
        from data_core.fusion.roof_wings import decompose_roof_wings
        from data_core.fusion.fallback_palette import _fallback_palette_from_passport
        from cv_pipeline.facade_hq import decompose_roof_wings as legacy_wings
        from vision.facade_dna import _fallback_palette_from_passport as legacy_palette

        self.assertIs(decompose_roof_wings, legacy_wings)
        self.assertIs(_fallback_palette_from_passport, legacy_palette)

        rect = [[0, 0], [20, 0], [20, 12], [0, 12], [0, 0]]
        wings = decompose_roof_wings(rect)
        self.assertEqual(len(wings), 1)
        self.assertGreater(wings[0]["ridge_h_m"], 0)

        pal = _fallback_palette_from_passport({"osm_colour": "red", "arch_class": "brick_soviet"}, "b1")
        self.assertEqual(pal["pri_hex"], "#a64b3e")
        self.assertIn("pri_l_star", pal)

    def test_android_city_workers_reuse_and_release_slots(self):
        from collections import OrderedDict
        from unittest.mock import Mock, patch
        from data_core import cities

        host = Mock()
        links = [Mock() for _ in range(3)]
        host.start.side_effect = links
        with patch.object(cities, "mobile_host", host), patch.object(cities, "_workers", OrderedDict()), \
                patch.object(cities.subprocess, "Popen", side_effect=AssertionError):
            for lat in [59., 60., 59., 61.]:
                cities.activate(lat, 30., False, False, 2)
            self.assertEqual([c.args[0] for c in host.start.call_args_list], [0, 1, 1])
            links[1].close.assert_called_once()
            links[0].close.assert_not_called()
            cities.close_workers()
            for link in links:
                link.close.assert_called_once()

    def test_mobile_server_starts_serves_manifest_and_stops(self) -> None:
        from data_core import mobile_server

        with tempfile.TemporaryDirectory() as tmp:
            port = mobile_server.start_mobile_server(
                files_dir=tmp,
                cache_dir=tmp,
                static_root=str(ROOT),
                port=0,
                workers=1,
            )
            try:
                self.assertGreater(port, 0)
                with urlopen(f"http://127.0.0.1:{port}/api/chunks", timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    data = json.loads(resp.read().decode("utf-8"))
                    self.assertIn("chunks", data)
                    self.assertFalse(data.get("hq_enabled"))

                with urlopen(f"http://127.0.0.1:{port}/debug_renderer/manifest.webmanifest", timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertIn("application/manifest+json", resp.headers.get("Content-Type", ""))
                    manifest = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(manifest.get("display"), "fullscreen")

                with urlopen(f"http://127.0.0.1:{port}/api/voice/status", timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    voice = json.loads(resp.read().decode("utf-8"))
                    self.assertIn("status", voice)
                    self.assertIn("installed", voice)
                    self.assertIn("torch_available", voice)
            finally:
                mobile_server.stop_mobile_server()


if __name__ == "__main__":
    unittest.main()
