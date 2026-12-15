# 谛听 · 踏云 · 翡翠（A2）

![踏云应用图标](png/diting-256.png)

| 用途 | 文件 |
| --- | --- |
| 定稿原图，1254 × 1254，透明外边距 | [A2-Jadeite.png](A2-Jadeite.png) |
| 通用 PNG，文件名中的数字为像素边长 | [16](png/diting-16.png) · [32](png/diting-32.png) · [64](png/diting-64.png) · [128](png/diting-128.png) · [256](png/diting-256.png) · [512](png/diting-512.png) · [1024](png/diting-1024.png) |
| macOS 本地构建和分发使用的多尺寸图标 | [AppIcon.icns](../../shell/AppIcon.icns) |
| 浏览器标签、侧栏与手机主屏 | [32](../../web/icons/diting-32.png) · [64](../../web/icons/diting-64.png) · [192](../../web/icons/diting-192.png) · [Apple 主屏 180](../../web/icons/apple-touch-icon.png) |
| 设计记录 | [翡翠版生成提示词](prompt.txt) · [青瓷浮雕](../../design/diting-relief/A-Celadon.png) · [水墨原稿](../../design/diting-ink/png/09-Leap.png) |

## 重新导出

在装有 Xcode 命令行工具的 Mac 上，从项目根目录运行以下命令。脚本读取本目录中的定稿原图，调用 `sips`、`iconutil` 和 Swift，更新 `png/`、`web/icons/` 与 `shell/AppIcon.icns`。

```sh
sh assets/app-icon/export.sh
```

ICNS 包含 16、32、128、256、512 点各自的 1× 和 2× 图标。macOS 图标单独按 1024 画布中居中 824 像素的圆角轮廓导出，避免系统再加灰色底板。菜单栏和辅助功能引导共用包内 ICNS，菜单栏背景透明，数字颜色表示状态。Apple 主屏图标单独导出为不透明正方形。日常构建直接复制成品，无需重新导出。
