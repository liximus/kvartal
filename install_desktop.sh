#!/bin/sh
set -eu

ROOT="$(cd -- "$(dirname -- "$0")" && pwd)"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
DESKTOP_FILE="$APP_DIR/kvartaly.desktop"

mkdir -p "$APP_DIR"
cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=Kvartal
GenericName=3D-карта
Comment=Локальная 3D-карта
Keywords=кварталы;карта;3d;map;kvartaly;
Exec=/bin/sh "$ROOT/play.sh"
Path=$ROOT
Terminal=false
Categories=Game;
EOF

chmod +x "$DESKTOP_FILE" "$ROOT/play.sh"
if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
fi
echo "Ярлык создан: $DESKTOP_FILE"
