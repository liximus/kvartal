from __future__ import annotations

import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from data_core import chunk_server


class ChunkServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), chunk_server.ChunkHTTPHandler)
        cls.port = cls.server.server_port
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2.0)

    def _get(self, path: str, headers: dict[str, str] | None = None):
        req = Request(f"http://127.0.0.1:{self.port}{path}", headers=headers or {})
        return urlopen(req, timeout=5)

    def test_vendor_assets_cached_and_app_js_not_stored(self) -> None:
        with self._get("/debug_renderer/vendor/three.js") as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.headers.get("Cache-Control"), "public, max-age=86400")
            resp.read(64)

        with self._get("/debug_renderer/district/game.js") as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.headers.get("Cache-Control"), "no-store, must-revalidate")
            resp.read(64)

    def test_updates_out_of_range_returns_400(self) -> None:
        with self.assertRaises(HTTPError) as ctx:
            self._get("/api/chunk/9999/0/updates")
        self.assertEqual(ctx.exception.code, 400)
        ctx.exception.close()

    def test_send_json_and_chunk_handle_broken_pipe(self) -> None:
        handler = object.__new__(chunk_server.ChunkHTTPHandler)
        handler.headers = {"Accept-Encoding": "gzip"}
        handler.close_connection = False
        handler.send_response = lambda *a, **kw: None
        handler.send_header = lambda *a, **kw: None
        handler.end_headers = lambda: None

        class _BrokenWriter:
            def write(self, _data: bytes) -> None:
                raise BrokenPipeError("client disconnected")

        handler.wfile = _BrokenWriter()
        handler._send_json(200, {"ok": True})
        self.assertTrue(handler.close_connection)

        handler.close_connection = False
        with patch.object(chunk_server, "_read_cached_chunk_bytes", return_value=(b"{}", False)):
            handler._send_chunk_file(Path("dummy.json"), "fast")
        self.assertTrue(handler.close_connection)


if __name__ == "__main__":
    unittest.main()
