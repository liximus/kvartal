#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "$0")/.." && pwd)"
DIST_DIR="$ROOT/dist/Kvartal"
APPDIR="$ROOT/build/Kvartal.AppDir"
OUT_APPIMAGE="${1:-$ROOT/dist/Kvartal-linux-x86_64.AppImage}"

if [ ! -d "$DIST_DIR" ]; then
  echo "Expected PyInstaller output at $DIST_DIR" >&2
  exit 1
fi

rm -rf "$APPDIR"
mkdir -p "$APPDIR/usr/bin" "$APPDIR/usr/share/icons/hicolor/scalable/apps"

cp -a "$DIST_DIR"/. "$APPDIR/usr/bin/"
cp "$ROOT/debug_renderer/icon.svg" "$APPDIR/kvartal.svg"
cp "$ROOT/debug_renderer/icon.svg" "$APPDIR/usr/share/icons/hicolor/scalable/apps/kvartal.svg"

cat > "$APPDIR/kvartal.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Kvartal
GenericName=3D Map
Comment=Local 3D city map
Exec=Kvartal
Icon=kvartal
Categories=Game;
Terminal=false
EOF

cat > "$APPDIR/AppRun" <<'EOF'
#!/bin/sh
HERE="$(dirname "$(readlink -f "$0")")"
exec "$HERE/usr/bin/Kvartal" "$@"
EOF
chmod +x "$APPDIR/AppRun"

APPIMAGETOOL="${APPIMAGETOOL:-appimagetool}"
if ! command -v "$APPIMAGETOOL" >/dev/null 2>&1; then
  APPIMAGETOOL="$ROOT/build/appimagetool-x86_64.AppImage"
  if [ ! -x "$APPIMAGETOOL" ]; then
    curl -fsSL "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage" -o "$APPIMAGETOOL"
    chmod +x "$APPIMAGETOOL"
  fi
fi

ARCH=x86_64 APPIMAGE_EXTRACT_AND_RUN=1 "$APPIMAGETOOL" "$APPDIR" "$OUT_APPIMAGE"
echo "Built $OUT_APPIMAGE"
