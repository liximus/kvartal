"""One fixed metric projection per worker. Only the local game serves the UI."""
import atexit
import os
import subprocess
import sys
import threading
from collections import OrderedDict
from http.client import HTTPConnection

_lock = threading.Lock()
_workers = OrderedDict()
mobile_host = None


class MobileWorker:
    def __init__(self, slot, origin, offline, workers):
        self.slot = slot
        try:
            self.link = mobile_host.start(slot, origin, offline, workers)
        except Exception as exc:
            raise OSError("Android city failed to start") from exc

    def poll(self):
        return None if self.link.alive() else 1


def stop(proc):
    if isinstance(proc, MobileWorker):
        proc.link.close()
        return
    for stream in (proc.stdin, proc.stdout):
        if stream is not None:
            try:
                stream.close()
            except OSError:
                pass
    try:
        proc.wait(timeout=1)
    except subprocess.TimeoutExpired:
        proc.terminate()
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=2)


@atexit.register
def close_workers():
    with _lock:
        while _workers:
            stop(_workers.popitem()[1][0])


def activate(lat, lon, offline, hq, workers):
    if not (-79 < lat < 83 and -179.9 < lon < 179.9):
        raise ValueError()
    from data_core.config import KOPTEVO_BBOX, ROOT_DIR
    from data_core.chunk_manager import _WORLD_PROJ
    origin = f"{lat:.6f},{lon:.6f}"
    def matches(b):
        return origin == f"{b.center_lat:.6f},{b.center_lon:.6f}"
    if matches(_WORLD_PROJ.bbox):
        return ""
    with _lock:
        if origin in _workers and _workers[origin][0].poll() is None:
            _workers.move_to_end(origin)
            return origin
        custom = "" if matches(KOPTEVO_BBOX) else origin
        if origin in _workers:
            stop(_workers.pop(origin)[0])
        if mobile_host is not None:
            if len(_workers) >= 2:
                stop(_workers.popitem(last=False)[1][0])
            used = {proc.slot for proc, _ in _workers.values()}
            proc = MobileWorker(0 if 0 not in used else 1, custom, offline, workers)
            _workers[origin] = proc, proc.link.getPort()
            return origin
        env = dict(os.environ, MAP_ORIGIN=custom, MAP_CITY_CHILD="1")
        if getattr(sys, "frozen", False):
            args = [sys.executable, "--city-worker", "--port", "0", "--workers", str(workers)]
        else:
            args = [sys.executable, "-m", "data_core.cities", "--port", "0", "--workers", str(workers)]
        if offline:
            args.append("--cache-only")
        if not hq:
            args.append("--no-hq")
        popen_kwargs = dict(cwd=ROOT_DIR, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        if getattr(sys, "frozen", False) or sys.platform == "win32":
            popen_kwargs["stderr"] = subprocess.DEVNULL
        if sys.platform == "win32":
            popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.Popen(args, **popen_kwargs)
        try:
            port = int(proc.stdout.readline())
        except ValueError:
            stop(proc)
            raise OSError("City failed to start")
        _workers[origin] = proc, port
        if len(_workers) > 2:
            stop(_workers.popitem(last=False)[1][0])
        return origin


def forward(handler, token, path, body=None):
    with _lock:
        worker = _workers.get(token)
    if not worker or worker[0].poll() is not None:
        handler.send_error(410)
        return
    conn = HTTPConnection("127.0.0.1", worker[1], timeout=40)
    try:
        conn.request("GET" if body is None else "POST", path, body=body, headers={"Accept-Encoding": handler.headers.get("Accept-Encoding", "")})
        response = conn.getresponse()
        data = response.read()
        handler.send_response(response.status)
        for header in ("Content-Type", "Content-Encoding", "Content-Length", "Cache-Control", "X-Chunk-Stage"):
            if response.getheader(header):
                handler.send_header(header, response.getheader(header))
        handler.end_headers()
        try:
            handler.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            handler.close_connection = True
    except OSError:
        handler.send_error(502)
    finally:
        conn.close()


def run_worker(argv=None):
    if sys.stdin is not None and hasattr(sys.stdin, "buffer"):
        def monitor():
            try:
                sys.stdin.buffer.read()
            except OSError:
                pass
            os._exit(0)
        threading.Thread(target=monitor, daemon=True).start()
    pipe = sys.stdout
    if getattr(sys, "frozen", False) or sys.stderr is None:
        devnull = open(os.devnull, "w", encoding="utf-8", errors="replace")
        sys.stdout = devnull
        sys.stderr = devnull
    else:
        sys.stdout = sys.stderr
    from data_core.chunk_server import main
    main(argv, on_ready=lambda port: print(port, file=pipe, flush=True))


if __name__ == "__main__":
    run_worker()
