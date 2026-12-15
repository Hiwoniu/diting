// 同一份翡翠原稿分别适配 macOS 的透明画布和手机的不透明画布。
import AppKit

let source = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let output = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
guard let icon = NSBitmapImageRep(data: source)?.cgImage else { fatalError("无法读取踏云原图") }

func render(_ filename: String, size: Int, transparent: Bool) throws {
    let alpha: CGImageAlphaInfo = transparent ? .premultipliedLast : .noneSkipLast
    guard let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                              space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: alpha.rawValue)
    else { fatalError("无法创建图标画布") }
    let bounds = CGRect(x: 0, y: 0, width: size, height: size)
    let artwork: CGRect
    ctx.interpolationQuality = .high
    if transparent {
        // macOS 在 1024 画布上使用居中的 824 圆角方块。清除外围杂点，保证轮廓内完全不透明，
        // 否则 macOS 26 会缩小图案，再加一层灰色底板。
        let tile = bounds.insetBy(dx: 100, dy: 100)
        let radius = tile.width * 0.224
        ctx.addPath(CGPath(roundedRect: tile, cornerWidth: radius, cornerHeight: radius, transform: nil))
        ctx.clip()
        ctx.setFillColor(red: 0.01, green: 0.25, blue: 0.10, alpha: 1)
        // A2 原稿边缘包含釉光，中心略偏下，四边各多铺几个像素以免露缝。
        artwork = bounds.insetBy(dx: 21, dy: 21).offsetBy(dx: 0, dy: 4)
    } else {
        ctx.setFillColor(red: 0.01, green: 0.22, blue: 0.10, alpha: 1)
        artwork = bounds.insetBy(dx: -10, dy: -10)
    }
    ctx.fill(bounds)
    ctx.draw(icon, in: artwork)
    guard let image = ctx.makeImage(), let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
    else { fatalError("无法生成图标") }
    try png.write(to: output.appendingPathComponent(filename))
}

try render("mac.png", size: 1024, transparent: true)
try render("apple-touch-icon.png", size: 180, transparent: false)
