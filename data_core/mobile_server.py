"""Embedded loopback chunk server entrypoint for Android (Chaquopy) WebView."""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any

_LOCK = threading.Lock()
_STATE: dict[str, Any] = {"server": None, "thread": None, "port": None}


def start_mobile_server(
    files_dir: str,
    cache_dir: str,
    static_root: str | None = None,
    port: int = 8767,
    workers: int = 2,
    city_host=None,
) -> int:
    """Start chunk_server on 127.0.0.1 in a daemon thread without ML/HQ deps.

    Returns the actual bound TCP port.
    """
    with _LOCK:
        if _STATE["server"] is not None and _STATE["thread"] is not None and _STATE["thread"].is_alive():
            return int(_STATE["port"])

        out_dir = Path(files_dir).expanduser().resolve() / "output"
        cache_path = Path(cache_dir).expanduser().resolve() / "cache"
        out_dir.mkdir(parents=True, exist_ok=True)
        cache_path.mkdir(parents=True, exist_ok=True)

        os.environ["MAP_OUTPUT_DIR"] = str(out_dir)
        os.environ["MAP_CACHE_DIR"] = str(cache_path)
        os.environ.setdefault("MAP_IMAGERY_ZOOM", "17")
        resolved_root = None
        if static_root:
            candidate = Path(static_root).expanduser().resolve()
            if (candidate / "debug_renderer" / "hq_slice.html").is_file():
                resolved_root = candidate
        if resolved_root is None:
            try:
                import debug_renderer
                if getattr(debug_renderer, "__file__", None):
                    candidate = Path(debug_renderer.__file__).resolve().parent.parent
                    if (candidate / "debug_renderer" / "hq_slice.html").is_file():
                        resolved_root = candidate
            except Exception:
                pass
        if resolved_root is not None:
            os.environ["MAP_ROOT_DIR"] = str(resolved_root)
        elif static_root:
            os.environ["MAP_ROOT_DIR"] = str(Path(static_root).expanduser().resolve())

        from data_core import chunk_server, cities
        cities.mobile_host = city_host

        ready = threading.Event()
        result: dict[str, Any] = {"server": None, "port": None, "error": None}

        def on_server(server) -> None:
            result["server"] = server

        def on_ready(bound_port: int) -> None:
            result["port"] = bound_port
            ready.set()

        def runner() -> None:
            try:
                chunk_server.main(
                    [
                        "--host",
                        "127.0.0.1",
                        "--port",
                        str(int(port)),
                        "--no-hq",
                        "--workers",
                        str(max(1, min(6, int(workers)))),
                    ],
                    on_ready=on_ready,
                    on_server=on_server,
                )
            except BaseException as exc:
                result["error"] = exc
                ready.set()

        thread = threading.Thread(target=runner, name="mobile-chunk-server", daemon=True)
        thread.start()
        ready.wait(timeout=30.0)

        if result["error"] is not None:
            raise result["error"]
        if result["port"] is None or result["server"] is None:
            raise RuntimeError("mobile chunk server failed to start")

        _STATE["server"] = result["server"]
        _STATE["thread"] = thread
        _STATE["port"] = int(result["port"])
        return int(result["port"])


def start_city_server(files_dir, cache_dir, origin, offline, workers):
    # Called in a fresh Android service process, before chunk_manager imports.
    os.environ["MAP_ORIGIN"] = origin
    os.environ["MAP_CITY_CHILD"] = "1"
    if offline:
        os.environ["MAP_OFFLINE"] = "1"
    root = Path(files_dir) / "chaquopy/AssetFinder/app"
    return start_mobile_server(files_dir, cache_dir, str(root), 0, workers)


def stop_mobile_server() -> None:
    """Stop the embedded mobile chunk server and reset state."""
    with _LOCK:
        server = _STATE["server"]
        thread = _STATE["thread"]
        _STATE["server"] = None
        _STATE["thread"] = None
        _STATE["port"] = None

    if server is not None:
        server.shutdown()
    if thread is not None:
        thread.join(timeout=3.0)
    from data_core import cities
    if cities.mobile_host is not None:
        cities.close_workers()
        cities.mobile_host = None
