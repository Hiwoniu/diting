#!/bin/sh
# 打一个完全自包含的 macOS 分发包（dist/谛听-<版本>-<架构>.dmg）：
# 内嵌 Node 24 运行时 + 服务端代码 + 网页界面 + 原生菜单栏壳，对方拖进「应用程序」就能直接用。
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"
STAGE="$DIST/.dmg-stage"
TMP="$DIST/.tmp"
ARCH="$(uname -m)"
CUR_VER="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT/package.json" | head -n 1)"
CUR_VER="${CUR_VER:-1.0.0}"
if [ "${NO_BUMP:-0}" = "1" ]; then
  VER="$CUR_VER"
else
  VER="$(awk -F. '{ printf "%d.%d.%d", $1+0, $2+0, $3+1 }' <<EOF
$CUR_VER
EOF
)"
fi
APP="$DIST/谛听.app"
DMG="$DIST/谛听-${VER}-${ARCH}.dmg"
echo "打包版本: $CUR_VER -> $VER"

NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo "找不到 node，请先在当前终端里准备好 Node 24 以上版本。" >&2
  exit 1
fi
NODE_REAL="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$NODE_BIN" 2>/dev/null || readlink -f "$NODE_BIN" 2>/dev/null || echo "$NODE_BIN")"
NODE_VER="$("$NODE_REAL" -v)"
NODE_MAJOR="$(printf '%s' "$NODE_VER" | sed 's/^v\([0-9]*\).*/\1/')"
if [ "${NODE_MAJOR:-0}" -lt 24 ]; then
  echo "当前 node 版本为 $NODE_VER，谛听需要 Node 24 以上。" >&2
  exit 1
fi
echo "使用 Node: $NODE_VER ($NODE_REAL)"

rm -rf "$TMP" "$STAGE" "$APP" "$DMG"
mkdir -p "$TMP" "$DIST"

# 1. 编译 Swift 菜单栏壳与辅助跳转工具
TARGET="${ARCH}-apple-macos13.0"
echo "正在编译原生壳 ($TARGET)..."
swiftc -Osize -whole-module-optimization -swift-version 5 -target "$TARGET" -Xlinker -dead_strip \
  -framework Cocoa -framework WebKit -framework Carbon \
  -framework QuartzCore -framework CoreAudio -framework IOKit -framework CoreSpotlight -framework UniformTypeIdentifiers \
  -o "$TMP/diting-shell" \
  "$ROOT/shell/DesignTokens.swift" "$ROOT/shell/main.swift" "$ROOT/shell/NoticeTap.swift" "$ROOT/shell/BreakGuard.swift" "$ROOT/shell/Spotlight.swift" "$ROOT"/shell/float/*.swift

swiftc -Osize -whole-module-optimization -swift-version 5 -target "$TARGET" -Xlinker -dead_strip \
  -framework Cocoa -framework ApplicationServices \
  -o "$TMP/diting-ax" "$ROOT/shell/ax-jump.swift"

strip "$TMP/diting-shell" "$TMP/diting-ax"

# 2. 使用与本地构建相同的「踏云」图标
ICNS="$ROOT/shell/AppIcon.icns"
[ -s "$ICNS" ] || { echo "找不到应用图标：$ICNS" >&2; exit 1; }

# 3. 组装独立 .app
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/app/bin"
mv "$TMP/diting-shell" "$APP/Contents/MacOS/diting-shell"
mv "$TMP/diting-ax" "$APP/Contents/MacOS/diting-ax"
cp "$ICNS" "$APP/Contents/Resources/AppIcon.icns"
if [ -d "$ROOT/shell/themes" ]; then cp -R "$ROOT/shell/themes" "$APP/Contents/Resources/themes"; fi

# 拷入服务端与前端（不含测试、设计稿、git 历史等）
cp "$ROOT/bin/diting" "$APP/Contents/Resources/app/bin/diting"
chmod +x "$APP/Contents/Resources/app/bin/diting"
sed "s/\"version\"[[:space:]]*:[[:space:]]*\"[^\"]*\"/\"version\": \"$VER\"/" "$ROOT/package.json" > "$APP/Contents/Resources/app/package.json"
cp -R "$ROOT/src" "$APP/Contents/Resources/app/src"
cp -R "$ROOT/web" "$APP/Contents/Resources/app/web"
find "$APP/Contents/Resources/app" -name '.DS_Store' -delete

# 内嵌 Node 24 二进制
cp "$NODE_REAL" "$APP/Contents/Resources/node"
chmod +x "$APP/Contents/Resources/node"

# 写 Info.plist（不写入本机 DitingRoot / DitingNodeDir，完全走内嵌资源）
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
</dict></plist>
EOF
plutil -lint "$APP/Contents/Info.plist" >/dev/null

# 清理扩展属性并自签（先签内嵌二进制，再签整个 .app）
xattr -cr "$APP" 2>/dev/null || true
codesign --force --sign - "$APP/Contents/Resources/node" >/dev/null 2>&1 || true
codesign --force --sign - --identifier local.diting.shell -r='designated => identifier "local.diting.shell"' "$APP/Contents/MacOS/diting-ax" >/dev/null 2>&1 || true
codesign --force --sign - --identifier local.diting.shell -r='designated => identifier "local.diting.shell"' "$APP" >/dev/null 2>&1 || true

# 4. 制作 DMG 镜像
echo "正在生成 DMG 镜像..."
mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/谛听.app"
ln -s /Applications "$STAGE/Applications"
cat > "$STAGE/首次打开说明.txt" <<'TXT'
谛听 安装说明（Apple Silicon macOS 13+）
========================================

1. 将「谛听.app」拖入右侧的「Applications（应用程序）」文件夹。
2. 首次打开：
   由于未经过 Apple 商业开发者公证，若系统提示「无法打开 / 已损坏 / 无法验证开发者」，请任选其一：
   - 方法 A：打开「系统设置 → 隐私与安全性」，拉到底部点击「仍要打开」。
   - 方法 B：在终端执行一次：
       xattr -cr /Applications/谛听.app
     然后双击打开即可。
3. 可选权限（推荐）：
   在「系统设置 → 隐私与安全性 → 辅助功能」里勾选「谛听」，可开启：
   - 系统通知旁听（捕获无法直读本地会话的 Agent 提醒）
   - Antigravity 等应用的精准跳转
4. 数据与隐私：
   所有数据仅保存在本机 ~/谛听/，不会上传到任何服务器。
5. 排查问题：
   如遇无法跳转或异常，右键菜单栏图标点击「打开日志文件夹」，把里面的 jump.log、ax.log、壳.log、服务.log 发给开发者即可。
TXT

hdiutil create -volname "谛听" -srcfolder "$STAGE" -ov -format UDZO -imagekey zlib-level=9 "$DMG" >/dev/null
rm -rf "$TMP" "$STAGE"

# 打包成功后才把新版本号写回 package.json（避免编译失败导致空跳版本）
if [ "$VER" != "$CUR_VER" ]; then
  sed "s/\"version\"[[:space:]]*:[[:space:]]*\"[^\"]*\"/\"version\": \"$VER\"/" "$ROOT/package.json" > "$ROOT/package.json.tmp" \
    && mv "$ROOT/package.json.tmp" "$ROOT/package.json"
fi

SIZE="$(du -sh "$DMG" | awk '{print $1}')"
echo "分发包已生成：$DMG ($SIZE)"
