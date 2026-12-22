#!/bin/bash
set -eu
frames=output/trailer_snapshots/kv7/all
font=/usr/share/fonts/noto/NotoSans-Black.ttf
cover(){
  local shade="gradient:#061023ef-#06102300"
  if [[ $6 == map ]]; then shade="gradient:#061023-#06102300"; fi
  magick "$frames/$1.jpg" -modulate 103,114,100 \
    \( -size 1920x650 "$shade" -channel A -evaluate multiply "$7" -clamp +channel "$2" \) -gravity "$3" -compose over -composite \
    -gravity north -font "$font" -fill '#fffaf1' -kerning 8 -pointsize 275 -annotate "+0+$4" KVARTAL \
    -fill '#ffcb59' -kerning 12 -pointsize 76 -annotate "+0+$5" 'ТВОЙ ГОРОД В ИГРЕ' \
    -sampling-factor 4:4:4 -quality 96 "output/kvartal_youtube_$6.jpg"
}
cover 01589 -noop north 75 306 drive 1
cover 00291 -flip south 640 879 map 2.45
