#!/usr/bin/env bash
# Rebuilds the app icons, favicon and README logo from the two SVG sources.
# icon-small.svg drops the text lines for 16-32 px, where they would blur.
# Needs rsvg-convert (librsvg) and ImageMagick 7.
set -euo pipefail
cd "$(dirname "$0")/.."
icons=apps/desktop/src-tauri/icons
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

render() { rsvg-convert -w "$2" -h "$2" "$icons/$1" -o "$3"; }

for size in 16 24 32; do render icon-small.svg "$size" "$work/$size.png"; done
for size in 48 64 128 256; do render icon.svg "$size" "$work/$size.png"; done
magick "$work"/{16,24,32,48,64,128,256}.png "$icons/icon.ico"

cp "$work/32.png" "$icons/32x32.png"
cp "$work/128.png" "$icons/128x128.png"
cp "$work/256.png" "$icons/128x128@2x.png"
render icon.svg 512 "$icons/icon.png"

cp "$icons/icon-small.svg" apps/desktop/public/favicon.svg
render icon.svg 320 images/docpilot-logo.png
