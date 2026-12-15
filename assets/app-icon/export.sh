#!/bin/sh
# 在 macOS 上从定稿原图导出通用 PNG 和应用图标。
set -eu
cd "$(dirname "$0")"
source_png=A2-Jadeite.png
work=$(mktemp -d "${TMPDIR:-/tmp}/diting-icon.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/AppIcon.iconset" "$work/png"

for px in 16 32 64 128 256 512 1024; do
  sips -z "$px" "$px" "$source_png" --out "$work/png/diting-$px.png" >/dev/null
done

swift platform-icons.swift "$source_png" "$work"
for pt in 16 32 128 256 512; do
  base="$work/AppIcon.iconset/icon_${pt}x${pt}"
  sips -z "$pt" "$pt" "$work/mac.png" --out "$base.png" >/dev/null
  sips -z "$((pt * 2))" "$((pt * 2))" "$work/mac.png" --out "$base@2x.png" >/dev/null
done
iconutil -c icns "$work/AppIcon.iconset" -o "$work/AppIcon.icns"

# 网页标签、侧栏和手机主屏。只将页面实际使用的尺寸带进安装包。
web=../../web/icons
sips -z 192 192 "$source_png" --out "$work/diting-192.png" >/dev/null
mkdir -p png "$web"
cp "$work"/png/*.png png/
cp "$work/AppIcon.icns" ../../shell/AppIcon.icns
cp png/diting-32.png png/diting-64.png "$work/diting-192.png" "$work/apple-touch-icon.png" "$web/"
