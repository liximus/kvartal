# -*- mode: python ; coding: utf-8 -*-
import os
import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files, collect_dynamic_libs, collect_submodules

ROOT = Path(SPECPATH).resolve().parent

datas = [
    (str(ROOT / "debug_renderer"), "debug_renderer"),
    (str(ROOT / "schemas"), "schemas"),
    (str(ROOT / "data_core" / "fusion" / "building_model.json"), "data_core/fusion"),
]
datas += collect_data_files("pyproj")
datas += collect_data_files("shapely")

binaries = []
binaries += collect_dynamic_libs("pyproj")
binaries += collect_dynamic_libs("shapely")

hiddenimports = [
    "pyproj.datadir",
    "shapely.geometry",
    "lxml.etree",
    "lxml._elementpath",
    "PIL._tkinter_finder",
]
hiddenimports += [
    m for m in collect_submodules("data_core")
    if m != "data_core.fetchers.pano_yandex"
]
hiddenimports += collect_submodules("vision")

try:
    import webview  # noqa: F401
    hiddenimports += collect_submodules("webview")
    datas += collect_data_files("webview")
except ImportError:
    pass

excludes = [
    "torch",
    "transformers",
    "onnxruntime",
    "sklearn",
    "scipy",
    "matplotlib",
    "tkinter",
    "pytest",
    "data_core.fetchers.pano_yandex",
]

a = Analysis(
    [str(ROOT / "play.py")],
    pathex=[str(ROOT)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=excludes,
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="Kvartal",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=(sys.platform == "darwin"),
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="Kvartal",
)

if sys.platform == "darwin":
    app = BUNDLE(
        coll,
        name="Kvartal.app",
        icon=None,
        bundle_identifier="com.kvartal.app",
        info_plist={
            "CFBundleName": "Kvartal",
            "CFBundleDisplayName": "Kvartal",
            "CFBundleShortVersionString": os.environ.get("KVARTAL_VERSION", "0.1.0"),
            "NSHighResolutionCapable": True,
        },
    )
