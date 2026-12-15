#!/bin/sh
# 把菜单栏壳编成 build/谛听.app。只写本项目目录，不装登录项，不动系统设置，不下载任何东西。
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/build/谛听.app"
TMP="$ROOT/build/.tmp"
VER="$(plutil -extract version raw -o - "$ROOT/package.json")"
NODE="$(command -v node || true)"
NODE_DIR="$(dirname "${NODE:-/usr/local/bin/node}")"
[ -n "$NODE" ] || echo "提醒：这个终端里找不到 node。程序包照样编，但服务要等装好 Node 24 以上、重新编一次才拉得起来。" >&2

rm -rf "$TMP"
mkdir -p "$TMP"

# 先编到临时位置，编过了再换掉旧的；编不过时旧的程序包原样留着
# 不指定的话 swiftc 按本机系统版本编，二进制只能在同版本以上跑，和下面 Info.plist 写的 13.0 对不上
TARGET="$(uname -m)-apple-macos13.0"
swiftc -Osize -whole-module-optimization -swift-version 5 -target "$TARGET" -Xlinker -dead_strip \
  -framework Cocoa -framework WebKit -framework Carbon \
  -framework QuartzCore -framework CoreAudio -framework IOKit -framework CoreSpotlight -framework UniformTypeIdentifiers -o "$TMP/diting-shell" "$ROOT/shell/DesignTokens.swift" "$ROOT/shell/main.swift" "$ROOT/shell/NoticeTap.swift" "$ROOT/shell/BreakGuard.swift" "$ROOT/shell/Spotlight.swift" "$ROOT"/shell/float/*.swift
# 辅助功能小工具：给没有"打开某条对话"链接的程序（Antigravity）按左侧栏那条对话。放在同一个程序包里，权限跟着谛听走
swiftc -Osize -whole-module-optimization -swift-version 5 -target "$TARGET" -Xlinker -dead_strip \
  -framework Cocoa -framework ApplicationServices \
  -o "$TMP/diting-ax" "$ROOT/shell/ax-jump.swift"
# 剥离本地与调试符号（须在 codesign 之前执行）
strip "$TMP/diting-shell" "$TMP/diting-ax"

# 「踏云 · 翡翠」已包含全部尺寸，直接使用成品图标。
ICNS="$ROOT/shell/AppIcon.icns"
[ -s "$ICNS" ] || { echo "找不到应用图标：$ICNS" >&2; exit 1; }

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
mv "$TMP/diting-shell" "$APP/Contents/MacOS/diting-shell"
mv "$TMP/diting-ax" "$APP/Contents/MacOS/diting-ax"
cp "$ICNS" "$APP/Contents/Resources/AppIcon.icns"
if [ -d "$ROOT/shell/themes" ]; then cp -R "$ROOT/shell/themes" "$APP/Contents/Resources/themes"; fi
rm -rf "$TMP"

cat > "$APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>谛听</string>
  <key>CFBundleDisplayName</key><string>谛听</string>
  <key>CFBundleIdentifier</key><string>local.diting.shell</string>
  <key>CFBundleExecutable</key><string>diting-shell</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
  <key>CFBundleShortVersionString</key><string>$VER</string>
  <key>CFBundleVersion</key><string>$VER</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>CoreSpotlightContinuation</key><true/>
  <key>LSMultipleInstancesProhibited</key><true/>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSSupportsAutomaticTermination</key><false/>
  <key>NSSupportsSuddenTermination</key><false/>
  <key>NSHumanReadableCopyright</key><string>只在本机运行，不联网。</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>DitingRoot</key><string>$ROOT</string>
  <key>DitingNodeDir</key><string>$NODE_DIR</string>
</dict></plist>
EOF
plutil -lint "$APP/Contents/Info.plist" >/dev/null
# 本机自签。默认的自签身份是"这一份二进制的指纹"，每编一次就变，系统给的辅助功能权限跟着作废；
# 这里把身份定成固定的程序编号，重编之后权限还认
codesign --force --sign - --identifier local.diting.shell -r='designated => identifier "local.diting.shell"' "$APP/Contents/MacOS/diting-ax" >/dev/null 2>&1 || true
codesign --force --sign - --identifier local.diting.shell -r='designated => identifier "local.diting.shell"' "$APP" >/dev/null 2>&1 || true
echo "编好了：$APP"
