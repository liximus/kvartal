"""Start the loopback server and open the local game in a native window or browser."""

from __future__ import annotations

import argparse
import errno
import json
import os
import shutil
import subprocess
import sys
import threading
import webbrowser
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import build_opener, ProxyHandler


def _log(msg: str = "") -> None:
    if sys.stdout is not None:
        print(msg, flush=True)


def _try_import_webview():
    try:
        import webview  # type: ignore[import-not-found]
        return webview
    except ImportError:
        return None


def _app_profile_dir() -> Path:
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Caches"
    else:
        base = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
    profile = base / "kvartaly-app"
    profile.mkdir(parents=True, exist_ok=True)
    return profile


def _find_chromium() -> str | None:
    names = [
        "google-chrome-stable",
        "google-chrome",
        "chromium",
        "chromium-browser",
        "brave-browser",
        "microsoft-edge-stable",
        "microsoft-edge",
        "vivaldi-stable",
        "vivaldi",
    ]
    for name in names:
        path = shutil.which(name)
        if path:
            return path
    extra = []
    if sys.platform == "darwin":
        extra = [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ]
    elif sys.platform == "win32":
        for root in (
            os.environ.get("PROGRAMFILES", ""),
            os.environ.get("PROGRAMFILES(X86)", ""),
            os.environ.get("LOCALAPPDATA", ""),
        ):
            if not root:
                continue
            extra.extend([
                os.path.join(root, "Google", "Chrome", "Application", "chrome.exe"),
                os.path.join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
                os.path.join(root, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
            ])
    for path in extra:
        if os.path.exists(path):
            return path
    return None


def _open_chromium_app(chrome_exe: str, url: str) -> None:
    profile = _app_profile_dir()
    cmd = [
        chrome_exe,
        f"--app={url}",
        f"--user-data-dir={profile}",
        "--new-window",
        "--window-size=1280,800",
        "--disable-extensions",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-component-update",
        "--check-for-update-interval=31536000",
        "--simulate-outdated-no-au=Tue, 31 Dec 2099 23:59:59 GMT",
        "--class=kvartaly",
    ]
    if sys.platform.startswith("linux"):
        # Chromium's native Ozone/Wayland backend drops subsequent wheel events after
        # Ctrl+wheel or pointer lock transitions; XWayland (--ozone-platform=x11) avoids this.
        if os.environ.get("DISPLAY"):
            cmd.append("--ozone-platform=x11")
        else:
            cmd.append("--ozone-platform-hint=auto")
    res = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if res.returncode != 0:
        raise RuntimeError(f"Chromium app window exited with code {res.returncode}")


_GTK_WINDOW_SCRIPT = r"""
import sys
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
for _ver in ("4.1", "4.0"):
    try:
        gi.require_version("WebKit2", _ver)
        break
    except ValueError:
        continue
from gi.repository import Gdk, Gtk, WebKit2

url = sys.argv[1]
title = sys.argv[2] if len(sys.argv) > 2 else "Kvartal"

win = Gtk.Window(title=title)
win.set_default_size(1280, 800)
win.set_size_request(900, 600)

ucm = WebKit2.UserContentManager()
blank_cursor = Gdk.Cursor.new_for_display(Gdk.Display.get_default(), Gdk.CursorType.BLANK_CURSOR)

def set_cursor_hidden(hidden):
    gdk_win = view.get_window()
    if gdk_win is not None:
        gdk_win.set_cursor(blank_cursor if hidden else None)

def on_pointer_lock_msg(_ucm, js_result):
    try:
        hidden = bool(js_result.get_js_value().to_boolean())
    except Exception:
        hidden = False
    set_cursor_hidden(hidden)

ucm.register_script_message_handler("pointerLockState")
ucm.connect("script-message-received::pointerLockState", on_pointer_lock_msg)
ucm.add_script(WebKit2.UserScript(
    "document.addEventListener('pointerlockchange',function(){"
    "  try{window.webkit.messageHandlers.pointerLockState.postMessage(!!document.pointerLockElement);}catch(e){}"
    "});",
    WebKit2.UserContentInjectedFrames.TOP_FRAME,
    WebKit2.UserScriptInjectionTime.START,
    None,
    None,
))

view = WebKit2.WebView.new_with_user_content_manager(ucm)
settings = view.get_settings()
settings.set_enable_webgl(True)
settings.set_enable_javascript(True)
settings.set_enable_developer_extras(True)

def on_permission_request(_view, request):
    if hasattr(WebKit2, "PointerLockPermissionRequest") and isinstance(request, WebKit2.PointerLockPermissionRequest):
        request.allow()
        return True
    return False

view.connect("permission-request", on_permission_request)
win.connect("focus-out-event", lambda *_: set_cursor_hidden(False))

rgba = Gdk.RGBA()
if rgba.parse("#11161d"):
    view.set_background_color(rgba)

view.load_uri(url)
win.add(view)
win.connect("destroy", Gtk.main_quit)
win.show_all()
Gtk.main()
"""


def _find_gtk_webkit_python() -> str | None:
    if not sys.platform.startswith("linux"):
        return None
    candidates = []
    for path in ("/usr/bin/python3", shutil.which("python3")):
        if path and path not in candidates and os.path.exists(path):
            candidates.append(path)
    probe = (
        "import gi; gi.require_version('Gtk', '3.0'); "
        "import sys\n"
        "for v in ('4.1', '4.0'):\n"
        "    try:\n"
        "        gi.require_version('WebKit2', v); sys.exit(0)\n"
        "    except ValueError:\n"
        "        pass\n"
        "sys.exit(1)\n"
    )
    for py in candidates:
        try:
            res = subprocess.run([py, "-c", probe], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
            if res.returncode == 0:
                return py
        except (OSError, subprocess.SubprocessError):
            continue
    return None


def _open_gtk_window(python_exe: str, url: str, title: str = "Kvartal") -> None:
    env = os.environ.copy()
    env.pop("VIRTUAL_ENV", None)
    res = subprocess.run([python_exe, "-c", _GTK_WINDOW_SCRIPT, url, title], env=env)
    if res.returncode != 0:
        raise RuntimeError(f"GTK WebKit2 window exited with code {res.returncode}")


def _resolve_window_opener():
    chrome = _find_chromium()
    if chrome is not None:
        return lambda url, title="Kvartal": _open_chromium_app(chrome, url)
    webview = _try_import_webview()
    if webview is not None:
        return lambda url, title="Kvartal": _open_window(webview, url, title)
    gtk_py = _find_gtk_webkit_python()
    if gtk_py is not None:
        return lambda url, title="Kvartal": _open_gtk_window(gtk_py, url, title)
    return None


def compatible(url, origin, offline, hq):
    # Reuse an existing game only if mode and coordinate grid actually match.
    try:
        local = build_opener(ProxyHandler({}))
        with local.open(url + "api/chunks", timeout=1.5) as r:
            info = json.loads(r.read(2_000_000))
        return (info["district_version"] == 19 and info["origin"] == origin
                and info["cache_only"] == offline and info["hq_enabled"] == hq)
    except (OSError, ValueError, KeyError, TypeError):
        return False


def _open_window(webview, url: str, title: str = "Kvartal") -> None:
    webview.create_window(
        title,
        url,
        width=1280,
        height=800,
        min_size=(900, 600),
        background_color="#11161d",
    )
    webview.start(private_mode=False)


def _wait_for_interrupt(server_thread: threading.Thread, shutdown) -> None:
    try:
        while server_thread.is_alive():
            server_thread.join(timeout=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        shutdown()
        server_thread.join(timeout=3.0)


def _start_server_thread(chunk_server, port: int, flags: list[str]):
    ready_event = threading.Event()
    state: dict = {"server": None, "port": None, "error": None}

    def on_server(server):
        state["server"] = server

    def on_ready(bound_port):
        state["port"] = bound_port
        ready_event.set()

    def runner():
        try:
            chunk_server.main(
                ["--port", str(port), *flags],
                on_ready=on_ready,
                on_server=on_server,
            )
        except BaseException as exc:
            state["error"] = exc
            ready_event.set()

    thread = threading.Thread(target=runner, name="chunk-server", daemon=True)
    thread.start()
    ready_event.wait()
    return thread, state


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "--city-worker":
        from data_core.cities import run_worker
        run_worker(sys.argv[2:])
        return
    parser = argparse.ArgumentParser(description="Kvartal · запустить локальную 3D-карту")
    parser.add_argument("--origin", help="центр новой карты в формате широта,долгота")
    parser.add_argument("--place", help="открыть сразу по адресу или названию")
    parser.add_argument("--trailer", action="store_true", help="запустить кинематографический трейлер игры")
    parser.add_argument("--host", default="127.0.0.1", help="адрес сервера, по умолчанию 127.0.0.1 (0.0.0.0 для доступа по Wi-Fi)")
    parser.add_argument("--port", type=int, default=8767, help="порт сервера, по умолчанию 8767")
    parser.add_argument("--workers", type=int, default=2, choices=range(1, 7), help="параллельная сборка участков")
    view = parser.add_mutually_exclusive_group()
    view.add_argument("--window", action="store_true", help="открыть в отдельном окне приложения (по умолчанию, если установлен pywebview)")
    view.add_argument("--browser", action="store_true", help="открыть в обычном браузере")
    view.add_argument("--no-browser", action="store_true", help="только запустить сервер без окна и браузера")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--offline", "--cache-only", action="store_true", help="использовать только готовые участки")
    mode.add_argument("--hq", action="store_true", help="дополнительно искать и обрабатывать панорамы в фоне")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("Допустимый порт от 0 до 65535")
    os.chdir(Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent)))
    if args.origin is not None:
        os.environ["MAP_ORIGIN"] = args.origin
    if args.offline:
        os.environ["MAP_OFFLINE"] = "1"

    from data_core.config import offline, world_origin
    try:
        bbox = world_origin()
    except ValueError:
        parser.error('Для --origin укажите координаты через запятую, например "55.79,49.12"')
    from data_core import chunk_server
    origin = [bbox.center_lat, bbox.center_lon]
    hq = args.hq and not offline()
    flags = ["--host", args.host, "--workers", str(args.workers)]
    if not hq:
        flags.append("--no-hq")
    if offline():
        flags.append("--cache-only")

    display_host = "127.0.0.1" if args.host in ("0.0.0.0", "::") else args.host

    def make_url(port: int) -> str:
        url = f"http://{display_host}:{port}/"
        params = {}
        if args.place:
            params["q"] = args.place
        if args.trailer:
            params["trailer"] = "1"
        if params:
            url += "?" + urlencode(params)
        return url

    open_window = None
    want_window = not args.browser and not args.no_browser
    if want_window:
        open_window = _resolve_window_opener()
        if args.window and open_window is None:
            _log('Для оконного режима установите pywebview: pip install ".[desktop]"')
            _log("Запускаю в браузере.\n")

    if open_window is not None:
        for port in range(args.port, min(65536, args.port + 16)):
            thread, state = _start_server_thread(chunk_server, port, flags)
            err = state["error"]
            if err is not None:
                if isinstance(err, OSError) and err.errno == errno.EADDRINUSE:
                    if compatible(f"http://{display_host}:{port}/", origin, offline(), hq):
                        url = make_url(port)
                        _log(f"\nИгра уже запущена · {url}")
                        try:
                            open_window(url)
                        except Exception as exc:
                            _log(f"Не удалось открыть отдельное окно ({exc}). Открываю в браузере.")
                            webbrowser.open(url)
                        return
                    continue
                raise err

            url = make_url(state["port"])
            server = state["server"]

            def shutdown() -> None:
                if server is not None:
                    server.shutdown()

            _log(f"\nKvartal · {url}")
            try:
                open_window(url)
            except Exception as exc:
                _log(f"Не удалось открыть отдельное окно ({exc}). Открываю в браузере.")
                _log("Чтобы завершить игру и остановить сервер, нажмите Ctrl+C в этом окне.\n")
                threading.Thread(target=webbrowser.open, args=(url,), daemon=True).start()
                _wait_for_interrupt(thread, shutdown)
                return

            shutdown()
            thread.join(timeout=3.0)
            return
        parser.error("Указанные порты заняты. Для автоматического выбора укажите --port 0.")

    def ready(port, *, reuse=False):
        url = make_url(port)
        _log(f"\nKvartal · {url}")
        if not reuse:
            if want_window and open_window is None:
                _log('Совет: для запуска в отдельном окне без браузера установите pip install ".[desktop]"')
            _log("Чтобы завершить игру и остановить сервер, нажмите Ctrl+C в этом окне.\n")
        if not args.no_browser:
            if reuse:
                webbrowser.open(url)
            else:
                threading.Thread(target=webbrowser.open, args=(url,), daemon=True).start()

    for port in range(args.port, min(65536, args.port + 16)):
        try:
            chunk_server.main(["--port", str(port), *flags], on_ready=ready)
            return
        except OSError as exc:
            if exc.errno != errno.EADDRINUSE:
                raise
            if compatible(f"http://{display_host}:{port}/", origin, offline(), hq):
                _log("Игра уже запущена.")
                ready(port, reuse=True)
                return
    parser.error("Указанные порты заняты. Для автоматического выбора укажите --port 0.")


if __name__ == "__main__":
    main()
