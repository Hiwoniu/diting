// 谛听的菜单栏壳。很薄：状态栏上一个数字，点开是"下一件"面板，全局快捷键弹出速记小窗。
// 所有内容都来自本机服务的网页；这里不存业务数据，也不弹系统通知。
// 只写 ~/谛听/.cache/（壳.log、服务.log、壳状态.json、自测截图）。
import Cocoa
import WebKit
import Carbon.HIToolbox
import CoreSpotlight

let home = FileManager.default.homeDirectoryForCurrentUser
// 和服务一样认 DITING_HOME（测试时把壳和服务一起指到别的数据目录、别的端口，不碰真实的 ~/谛听）
let dataDir: URL = {
    if let h = ProcessInfo.processInfo.environment["DITING_HOME"], !h.isEmpty { return URL(fileURLWithPath: h).standardizedFileURL }
    return home.appendingPathComponent("谛听")
}()
let cacheDir = dataDir.appendingPathComponent(".cache")
let bundleID = Bundle.main.bundleIdentifier ?? "local.diting.shell"
let reopenNote = Notification.Name("local.diting.shell.reopen")

struct Conf: Equatable {
    var port = 4517
    var hotkey = "ctrl+alt+space"
    // 全局快捷键（动作 → 写法，"" = 不用）。和 src/hotkeys.ts 的 HOTKEY_ACTIONS 对应
    var hotkeys: [String: String] = ["capture": "ctrl+alt+space", "float": "", "main": "", "search": ""]
    var breakConf = BreakConf()
    var spotlight = true            // 把会话登记进系统聚焦搜索（⌘空格），设置里 "spotlight": false 关掉
    static func load() -> Conf {
        var c = Conf()
        if let d = try? Data(contentsOf: dataDir.appendingPathComponent("设置.json")),
           let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
            if let p = j["port"] as? Int, p > 0, p < 65536 { c.port = p }
            if let h = j["hotkey"] as? String, !h.isEmpty { c.hotkey = h; c.hotkeys["capture"] = h }
            if let hs = j["hotkeys"] as? [String: Any] {
                for k in hotkeyActions where hs[k] is String { c.hotkeys[k] = (hs[k] as? String) ?? "" }
            }
            c.hotkey = c.hotkeys["capture"] ?? ""
            c.breakConf = BreakConf.from(j)
            if let sp = j["spotlight"] as? Bool { c.spotlight = sp }
        }
        return c
    }
}

let KEYS: [String: Int] = [
    "space": kVK_Space, "return": kVK_Return, "enter": kVK_Return, "tab": kVK_Tab,
    "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F, "g": kVK_ANSI_G,
    "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L, "m": kVK_ANSI_M, "n": kVK_ANSI_N,
    "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R, "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U,
    "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X, "y": kVK_ANSI_Y, "z": kVK_ANSI_Z,
    "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4, "5": kVK_ANSI_5, "6": kVK_ANSI_6,
    "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9, ";": kVK_ANSI_Semicolon, ".": kVK_ANSI_Period, ",": kVK_ANSI_Comma, "/": kVK_ANSI_Slash,
    "-": kVK_ANSI_Minus, "=": kVK_ANSI_Equal, "[": kVK_ANSI_LeftBracket, "]": kVK_ANSI_RightBracket, "\\": kVK_ANSI_Backslash,
    "'": kVK_ANSI_Quote, "`": kVK_ANSI_Grave,
    "left": kVK_LeftArrow, "right": kVK_RightArrow, "up": kVK_UpArrow, "down": kVK_DownArrow,
    "f1": kVK_F1, "f2": kVK_F2, "f3": kVK_F3, "f4": kVK_F4, "f5": kVK_F5, "f6": kVK_F6,
    "f7": kVK_F7, "f8": kVK_F8, "f9": kVK_F9, "f10": kVK_F10, "f11": kVK_F11, "f12": kVK_F12,
]
// 全局快捷键管的几件事，顺序就是注册用的编号（1 起）
let hotkeyActions = ["capture", "float", "main", "search"]

// F1–F12 可以不带修饰键单独用
func p_isFKey(_ code: Int) -> Bool { [kVK_F1, kVK_F2, kVK_F3, kVK_F4, kVK_F5, kVK_F6, kVK_F7, kVK_F8, kVK_F9, kVK_F10, kVK_F11, kVK_F12].contains(code) }

func parseHotkey(_ s: String) -> (UInt32, UInt32)? {
    var mods: UInt32 = 0
    var key: Int? = nil
    for raw in s.lowercased().split(separator: "+") {
        let p = raw.trimmingCharacters(in: .whitespaces)
        switch p {
        case "ctrl", "control": mods |= UInt32(controlKey)
        case "alt", "opt", "option": mods |= UInt32(optionKey)
        case "cmd", "command": mods |= UInt32(cmdKey)
        case "shift": mods |= UInt32(shiftKey)
        default: key = KEYS[p]
        }
    }
    guard let k = key, mods != 0 || p_isFKey(k) else { return nil }
    return (UInt32(k), mods)
}

// "ctrl+alt+space" 写成菜单里看得懂的 "⌃⌥空格"
func hotkeyLabel(_ s: String) -> String {
    var mods = "", key = ""
    for raw in s.lowercased().split(separator: "+") {
        let p = raw.trimmingCharacters(in: .whitespaces)
        switch p {
        case "ctrl", "control": mods += "⌃"
        case "alt", "opt", "option": mods += "⌥"
        case "shift": mods += "⇧"
        case "cmd", "command": mods += "⌘"
        case "space": key = "空格"
        case "return", "enter": key = "回车"
        case "tab": key = "Tab"
        case "left": key = "←"
        case "right": key = "→"
        case "up": key = "↑"
        case "down": key = "↓"
        default: key = p.uppercased()
        }
    }
    return mods + key
}

func hex(_ v: UInt32, _ a: CGFloat = 1) -> NSColor {
    NSColor(srgbRed: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: a)
}
var pageBG: NSColor {
    let dark = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
    return dark ? hex(0x0E1015) : hex(0xF6F7FA)
}

/// 主窗口的底：跟悬浮窗同一套主题（liquid-glass.md §1 Layer 1/2）。
/// 有图的主题铺低频主题图 + 护字幕色，纯液态玻璃主题铺底色 + 两团低频极光（连标题栏一起，不留接缝）。网页本身透明叠在上面。
final class MainBackdrop: NSView {
    let web: WKWebView
    private let baseL = CALayer(), auraA = CAGradientLayer(), auraB = CAGradientLayer(), imgL = CALayer(), tintL = CALayer()
    private var allL: [CALayer] { [baseL, auraA, auraB, imgL, tintL] }
    init(web: WKWebView) {
        self.web = web
        super.init(frame: .zero)
        wantsLayer = true
        for l in allL { layer?.addSublayer(l) }
        for g in [auraA, auraB] { g.type = .radial; g.locations = [0, 0.65] }
        imgL.contentsGravity = .resizeAspectFill
        imgL.masksToBounds = true
        addSubview(web)
        apply()
    }
    required init?(coder: NSCoder) { fatalError() }
    override var isFlipped: Bool { true }
    override func layout() {
        super.layout()
        CATransaction.begin(); CATransaction.setDisableActions(true)
        for l in allL { l.frame = bounds }
        CATransaction.commit()
        // 底图铺满整窗（含透明标题栏），网页只占标题栏下面那块
        let top = window.map { $0.frame.height - $0.contentLayoutRect.height } ?? 0
        web.frame = NSRect(x: 0, y: top, width: bounds.width, height: max(0, bounds.height - top))
    }
    /// 网页那边用的标记：data-theme 深浅、data-backdrop 是「图」还是「极光」
    static var pageAttrs: (theme: String, backdrop: String) {
        let t = Theme.current
        return (t.isDark ? "dark" : "light", t.hasImage && !DS.reduceTransparency ? "image" : "aurora")
    }
    func apply() {
        let t = Theme.current, solid = DS.reduceTransparency
        window?.appearance = NSAppearance(named: t.isDark ? .darkAqua : .aqua)
        baseL.backgroundColor = (t.isDark ? hex(0x0B0D12) : hex(0xF5F6FA)).cgColor
        // 极光两团（同 v2.css --aurora-bg）：左上蓝、右上紫，椭圆半径按窗口比例
        let blue = t.isDark ? NSColor(srgbRed: 0.15, green: 0.39, blue: 0.92, alpha: 0.18) : NSColor(srgbRed: 0.36, green: 0.58, blue: 0.98, alpha: 0.08)
        let violet = t.isDark ? NSColor(srgbRed: 0.49, green: 0.30, blue: 1, alpha: 0.14) : NSColor(srgbRed: 0.68, green: 0.56, blue: 1, alpha: 0.07)
        for (g, c, x, rx, ry) in [(auraA, blue, 0.15, 0.60, 0.48), (auraB, violet, 0.85, 0.50, 0.42)] {
            g.colors = [c.cgColor, c.withAlphaComponent(0).cgColor]
            g.startPoint = CGPoint(x: x, y: 0)
            g.endPoint = CGPoint(x: x + rx, y: ry)
            g.isHidden = t.hasImage && !solid
        }
        let img = t.hasImage && !solid ? t.loadCGImage() : nil
        imgL.contents = img
        imgL.opacity = img == nil ? 0 : 0.86
        // 跟悬浮窗 C.tint 同一档：深色压 0.36，浅色提 0.30，保证上面的字够对比
        tintL.backgroundColor = img == nil ? NSColor.clear.cgColor
            : (t.isDark ? NSColor(srgbRed: 0.04, green: 0.05, blue: 0.08, alpha: 0.36) : NSColor(white: 1, alpha: 0.30)).cgColor
        let a = Self.pageAttrs
        let js = "(function(d){d.setAttribute('data-theme','\(a.theme)');d.setAttribute('data-backdrop','\(a.backdrop)')})(document.documentElement)"
        let uc = web.configuration.userContentController
        uc.removeAllUserScripts()
        uc.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web.evaluateJavaScript(js, completionHandler: nil)
    }
}

// 菜单栏和辅助功能引导共用包内的多尺寸图标，避免读取到旧版本的系统缓存。
private enum Branding {
    static let icon = Bundle.main.url(forResource: "AppIcon", withExtension: "icns")
        .flatMap { NSImage(contentsOf: $0) } ?? NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)
}

// 菜单栏保留系统背景，仅用数字颜色区分状态。
func statusTextColor(_ state: String, dark: Bool) -> NSColor {
    switch state {
    case "p0": return hex(dark ? 0xFF9D99 : 0xAF2029)
    case "over": return hex(dark ? 0xFFD07A : 0x824600)
    case "wait": return hex(dark ? 0x9AC0FF : 0x2349AE)
    default: return NSColor(white: dark ? 1 : 0, alpha: 0.88)
    }
}

func statusImage(state: String, text: String, dark: Bool, height: CGFloat = 22) -> NSImage {
    let font = NSFont.monospacedDigitSystemFont(ofSize: 13, weight: .semibold)
    let fg = statusTextColor(state, dark: dark)
    let str = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: fg])
    let ts = str.size()
    // ICNS 自带透明边距，尽量用满菜单栏高度。
    let glyph = height, pad: CGFloat = 2, gap: CGFloat = 2
    let w = ceil(pad + glyph + (text.isEmpty ? pad : gap + ts.width + pad))
    let img = NSImage(size: NSSize(width: w, height: height), flipped: false) { r in
        NSGraphicsContext.current?.imageInterpolation = .high
        Branding.icon.draw(in: NSRect(x: pad, y: 0, width: glyph, height: glyph))
        if !text.isEmpty { str.draw(at: NSPoint(x: pad + glyph + gap, y: (r.height - ts.height) / 2 + 0.5)) }
        return true
    }
    img.isTemplate = false
    return img
}

func writePNG(_ img: NSImage, to url: URL, scale: CGFloat = 2) {
    let w = Int(img.size.width * scale), h = Int(img.size.height * scale)
    guard w > 0, h > 0, let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return }
    rep.size = img.size
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    img.draw(in: NSRect(origin: .zero, size: img.size))
    NSGraphicsContext.restoreGraphicsState()
    try? rep.representation(using: .png, properties: [:])?.write(to: url)
}

// 自测截图用：把图标放在一条像菜单栏的底色上，好看清深色下的对比
func onBar(_ icon: NSImage, dark: Bool) -> NSImage {
    let size = NSSize(width: icon.size.width + 24, height: 30)
    return NSImage(size: size, flipped: false) { r in
        (dark ? hex(0x2B2D33) : hex(0xE1E4EA)).setFill(); r.fill()
        icon.draw(in: NSRect(x: 12, y: (r.height - icon.size.height) / 2, width: icon.size.width, height: icon.size.height))
        return true
    }
}

// 无边框的小窗：能接键盘；Esc 关掉（输入法正在组字时让给输入法）
final class KeyPanel: NSPanel {
    var onEscape: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    override func cancelOperation(_ sender: Any?) { onEscape?() }
    override func sendEvent(_ e: NSEvent) {
        if e.type == .keyDown, e.keyCode == UInt16(kVK_Escape),
           e.modifierFlags.intersection([.command, .control, .option, .shift]).isEmpty {
            let composing = (firstResponder as? NSTextInputClient)?.hasMarkedText() ?? false
            if !composing { onEscape?(); return }
        }
        super.sendEvent(e)
    }
}

// 圆角液态玻璃容器：小窗本身透明，连续曲率圆角 + 0.75pt 顶部受光边 + 四态无障碍降级
final class RoundBox: NSView {
    private let radius: CGFloat
    private let useGlass: Bool
    private let topLit = TopLitBorderLayer()
    private var glassBg: NSView?

    init(radius: CGFloat, color: NSColor, child: NSView, useGlass: Bool = false) {
        self.radius = radius
        self.useGlass = useGlass
        super.init(frame: .zero)
        wantsLayer = true
        layer?.cornerRadius = radius
        layer?.cornerCurve = .continuous
        layer?.masksToBounds = true
        if useGlass && DS.useNativeLiquidGlass, #available(macOS 26.0, *) {
            let g = NSGlassEffectView(frame: bounds)
            g.style = .regular
            g.cornerRadius = radius
            g.autoresizingMask = [.width, .height]
            addSubview(g)
            glassBg = g
            layer?.backgroundColor = NSColor.clear.cgColor
        } else if useGlass && !DS.reduceTransparency {
            let fx = NSVisualEffectView(frame: bounds)
            fx.material = .popover
            fx.blendingMode = .behindWindow
            fx.state = .active
            fx.autoresizingMask = [.width, .height]
            addSubview(fx)
            glassBg = fx
            layer?.backgroundColor = NSColor.clear.cgColor
        } else {
            layer?.backgroundColor = color.cgColor
        }
        child.frame = bounds
        child.autoresizingMask = [.width, .height]
        addSubview(child)
        let dark = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        topLit.applyPalette(dark: dark)
        layer?.addSublayer(topLit)
    }
    required init?(coder: NSCoder) { nil }
    override func layout() {
        super.layout()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        topLit.update(frame: bounds, radius: radius)
        CATransaction.commit()
    }
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        let dark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        topLit.applyPalette(dark: dark)
        if !useGlass || DS.reduceTransparency {
            layer?.backgroundColor = (dark ? hex(0x181A20) : hex(0xFFFFFF)).cgColor
        }
    }
}

// activate(ignoringOtherApps:) 在新系统上标了过时，但后台程序被快捷键叫出来时只有它稳。绕一层免得每次编译都报警告。
private protocol ForceActivate { func activate(ignoringOtherApps flag: Bool) }
extension NSApplication: ForceActivate {}
func bringAppFront() { (NSApp as ForceActivate).activate(ignoringOtherApps: true) }

// ---- 辅助功能引导：像别的程序那样，给一个能直接拖进系统设置列表的图标 ----
// 谛听借辅助功能替你按 Antigravity 左侧栏的那条对话（diting-ax）。权限只能你自己在系统设置里给，这里只负责把路铺好。
let axSettingsURL = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!

// 能拖的谛听图标：拖出去的是程序包本身，丢进"辅助功能"列表就等于点了 ＋ 选它
final class AppDragTile: NSView, NSDraggingSource {
    let icon: NSImage
    var downAt: NSPoint?
    init(icon: NSImage) {
        self.icon = icon
        super.init(frame: .zero)
        wantsLayer = true
        layer?.cornerRadius = 14
        layer?.cornerCurve = .continuous
        toolTip = "按住拖进系统设置里的「辅助功能」列表"
    }
    required init?(coder: NSCoder) { nil }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
    override func draw(_ r: NSRect) {
        let box = bounds.insetBy(dx: 1, dy: 1)
        let path = NSBezierPath(roundedRect: box, xRadius: DS.Radius.lg, yRadius: DS.Radius.lg)
        NSColor(cgColor: DS.DarkSurface.insetCard)?.setFill(); path.fill()
        let dash = NSBezierPath(roundedRect: box.insetBy(dx: 0.5, dy: 0.5), xRadius: DS.Radius.lg, yRadius: DS.Radius.lg)
        dash.setLineDash([5, 4], count: 2, phase: 0); dash.lineWidth = 0.75
        NSColor(white: 1, alpha: 0.22).setStroke(); dash.stroke()
        let s: CGFloat = 64
        icon.draw(in: NSRect(x: (bounds.width - s) / 2, y: bounds.height - s - 14, width: s, height: s))
        let st = NSMutableParagraphStyle(); st.alignment = .center
        ("谛听" as NSString).draw(in: NSRect(x: 0, y: 12, width: bounds.width, height: 18), withAttributes: [.font: NSFont.systemFont(ofSize: 13, weight: .medium), .foregroundColor: DS.DarkInk.primaryNS, .paragraphStyle: st])
    }
    override func mouseDown(with e: NSEvent) { downAt = e.locationInWindow }
    override func mouseDragged(with e: NSEvent) {
        guard let d = downAt, hypot(e.locationInWindow.x - d.x, e.locationInWindow.y - d.y) > 3 else { return }
        downAt = nil
        let item = NSDraggingItem(pasteboardWriter: Bundle.main.bundleURL as NSURL)
        let s: CGFloat = 64
        item.setDraggingFrame(NSRect(x: (bounds.width - s) / 2, y: bounds.height - s - 14, width: s, height: s), contents: icon)
        beginDraggingSession(with: [item], event: e, source: self)
    }
    func draggingSession(_ s: NSDraggingSession, sourceOperationMaskFor c: NSDraggingContext) -> NSDragOperation { c == .outsideApplication ? [.copy, .link, .generic] : [] }
}

final class AxGuide: NSObject, NSWindowDelegate {
    var win: NSPanel?
    var timer: Timer?
    var status: NSTextField?
    var onDone: (() -> Void)?
    var trusted: Bool { AXIsProcessTrusted() }

    func show() {
        if let w = win { w.orderFrontRegardless(); NSWorkspace.shared.open(axSettingsURL); return }
        // 先让系统登记一下：多数系统版本会把谛听加进列表（开关是关的），你只要拨一下
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: false] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(opts)

        let W: CGFloat = 356, H: CGFloat = 356
        let w = NSPanel(contentRect: NSRect(x: 0, y: 0, width: W, height: H), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        w.isOpaque = false
        w.backgroundColor = .clear
        w.hasShadow = !DS.useNativeLiquidGlass
        w.isMovableByWindowBackground = true
        w.isFloatingPanel = true
        w.level = .floating             // 浮在系统设置上面，拖的时候两个窗口都看得见
        w.hidesOnDeactivate = false
        w.isReleasedWhenClosed = false
        w.delegate = self

        let v = AuroraShellView(frame: NSRect(x: 0, y: 0, width: W, height: H), radius: DS.Radius.xl2, preset: .substageIndigo)

        // 右上角关闭按钮（28×28 圆形玻璃按钮）
        let closeBtn = PillButton("✕", .secondary, small: true)
        closeBtn.action = { [weak w] in w?.close() }
        v.addSubview(closeBtn)
        NSLayoutConstraint.activate([
            closeBtn.topAnchor.constraint(equalTo: v.topAnchor, constant: 14),
            closeBtn.trailingAnchor.constraint(equalTo: v.trailingAnchor, constant: -14),
        ])

        func label(_ t: String, _ size: CGFloat, _ weight: NSFont.Weight, _ color: NSColor, _ y: CGFloat, _ h: CGFloat) -> NSTextField {
            let f = NSTextField(wrappingLabelWithString: t)
            f.font = .systemFont(ofSize: size, weight: weight); f.textColor = color
            f.alignment = .center
            f.frame = NSRect(x: 24, y: y, width: W - 48, height: h)
            v.addSubview(f); return f
        }
        _ = label("让谛听直接打开对话", 18, .semibold, DS.DarkInk.primaryNS, H - 72, 26)
        _ = label("Antigravity 没有打开某条对话的链接，谛听要借「辅助功能」替你点一下左侧栏的那条；旁听 Agent 的通知横幅也靠它。", 12, .regular, DS.DarkInk.secondaryNS, H - 128, 52)

        let tile = AppDragTile(icon: Branding.icon)
        tile.frame = NSRect(x: (W - 136) / 2, y: H - 248, width: 136, height: 112)
        v.addSubview(tile)

        status = label("把上面的图标拖进系统设置的列表里；列表里已经有谛听的话，打开它的开关就行。", 12, .regular, DS.DarkInk.secondaryNS, 68, 36)

        let btn = PillButton("打开系统设置", .primary)
        btn.action = { [weak self] in self?.openSettings() }
        v.addSubview(btn)
        NSLayoutConstraint.activate([
            btn.centerXAnchor.constraint(equalTo: v.centerXAnchor),
            btn.bottomAnchor.constraint(equalTo: v.bottomAnchor, constant: -16),
        ])

        w.contentView = v
        // 放在主屏右边，系统设置一般开在中间，两边不挡
        if let vf = (NSScreen.main ?? NSScreen.screens.first)?.visibleFrame {
            w.setFrameOrigin(NSPoint(x: vf.maxX - W - 40, y: vf.midY - H / 2))
        }
        win = w
        w.orderFrontRegardless()
        NSWorkspace.shared.open(axSettingsURL)
        timer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in self?.check() }
    }
    @objc func openSettings() { NSWorkspace.shared.open(axSettingsURL) }
    func check() {
        guard trusted else { return }
        timer?.invalidate(); timer = nil
        status?.stringValue = "✓ 已经开好了。回谛听再点一次「去处理」就能直接跳到那条对话。"
        status?.textColor = DS.Accent.emeraldNS
        onDone?()
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak w = win] in w?.close() }
    }
    func windowWillClose(_ n: Notification) { timer?.invalidate(); timer = nil; win = nil; status = nil }
}
let axGuide = AxGuide()

var theApp: AppDelegate!

final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    var conf = Conf.load()
    var item: NSStatusItem!
    var clickMon: Any?
    var mainWin: NSWindow?
    var mainBackdrop: MainBackdrop?
    var mainWeb: WKWebView?
    var capWin: KeyPanel?
    var capWeb: WKWebView?
    var titleObs: NSKeyValueObservation?
    var lookObs: NSKeyValueObservation?
    var timer: Timer?
    var hotRefs: [EventHotKeyRef] = []
    var hotHandlerInstalled = false
    var hotkeyOK = false
    var confMtime: Date?
    var sigSources: [DispatchSourceSignal] = []
    var closedAt = Date.distantPast
    var prevApp: NSRunningApplication?
    // 钉住：面板当悬浮小窗用，点别处不收、能拖、记住位置
    var pinned = UserDefaults.standard.bool(forKey: "diting.panelPinned")
    // 悬浮窗（AppKit + Core Animation，shell/float/）
    var nativeFloat: NativeFloat?
    let breakGuard = BreakGuard()
    let spot = SpotlightIndex()
    lazy var noticeTap = NoticeTap(log: { [weak self] in self?.note("通知旁听：" + $0) })
    var panelShown: Bool { nativeFloat?.isVisible == true }

    // 服务
    var server: Process?            // 只有自己拉起来的才记在这里，退出时只停它
    var serverStartedAt = Date.distantPast
    var serverRestartCount = 0
    var serverRestartWork: DispatchWorkItem?
    var launchProblem: String?      // 拉不起来的原因（中文，直接给人看）
    var portTaken = false
    var addrInUse = false           // 自己拉的服务报过 EADDRINUSE：端口上的程序可能不应答 HTTP，轮询只会超时，不能靠它判断

    // 轮询到的状态
    var up = false
    var everUp = false
    var fails = 0
    var polling = false
    var pollCount = 0
    var mb: (count: Int, state: String, title: String, label: String) = (0, "idle", "0", "")
    var pausedUntil: Date?
    let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 2.5
        c.timeoutIntervalForResource = 4
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.connectionProxyDictionary = [:]
        return URLSession(configuration: c)
    }()

    // 每个网页窗口想停在哪一页、什么时候载好的、是不是载失败了
    var wanted: [ObjectIdentifier: String] = [:]
    var loadedAt: [ObjectIdentifier: Date] = [:]
    var failed: Set<ObjectIdentifier> = []
    var webCrashTimes: [ObjectIdentifier: [Date]] = [:]

    var base: String { "http://127.0.0.1:\(conf.port)" }
    func isLocal(_ u: URL) -> Bool {
        u.scheme == "http" && (u.host == "127.0.0.1" || u.host == "localhost") && (u.port ?? 80) == conf.port
    }

    func makeWeb(extraScript: String? = nil) -> WKWebView {
        let c = WKWebViewConfiguration()
        c.userContentController.add(self, name: "diting")   // 壳活多久它就活多久，这个强引用是有意的
        if let s = extraScript { c.userContentController.addUserScript(WKUserScript(source: s, injectionTime: .atDocumentEnd, forMainFrameOnly: true)) }
        let w = WKWebView(frame: .zero, configuration: c)
        w.navigationDelegate = self
        w.uiDelegate = self
        w.allowsBackForwardNavigationGestures = false
        w.allowsLinkPreview = false
        w.underPageBackgroundColor = pageBG
        w.setValue(false, forKey: "drawsBackground")   // 载入前不闪白，露出窗口自己的底色
        return w
    }

    func makePanel(size: NSSize, radius: CGFloat, color: NSColor, web: WKWebView, level: NSWindow.Level, useGlass: Bool = false) -> KeyPanel {
        let p = KeyPanel(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = !(useGlass && DS.useNativeLiquidGlass)
        p.level = level
        p.hidesOnDeactivate = false
        p.isReleasedWhenClosed = false
        p.isMovable = false
        p.animationBehavior = .utilityWindow
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        p.contentView = RoundBox(radius: radius, color: color, child: web, useGlass: useGlass)
        p.delegate = self
        return p
    }

    // ---- 启动 ----
    func applicationDidFinishLaunching(_ n: Notification) {
        try? FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
        try? FileManager.default.removeItem(at: cacheDir.appendingPathComponent("壳.log"))
        loadPause()
        buildMainMenu()

        // 新图标默认被系统放在最左边，菜单栏挤或有刘海时会被前台程序的菜单盖住、看不见。
        // 起个固定名字让系统记住位置；第一次没记过时放在靠右（离右边缘 Preferred Position 点），
        // 之后你按住 ⌘ 拖到哪儿，系统就记在哪儿
        let posKey = "NSStatusItem Preferred Position diting"
        if UserDefaults.standard.object(forKey: posKey) == nil { UserDefaults.standard.set(260.0, forKey: posKey) }
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.autosaveName = "diting"
        if let b = item.button {
            b.target = self
            b.action = #selector(clicked(_:))
            b.sendAction(on: [.leftMouseUp, .rightMouseUp])
            b.imagePosition = .imageOnly
            // 菜单栏深浅跟着壁纸变，变了就重画
            lookObs = b.observe(\.effectiveAppearance) { [weak self] _, _ in DispatchQueue.main.async { self?.redraw() } }
        }
        redraw()

        // 启动后悬浮窗常驻：钉住时展开在最上层，未钉住时在右下角收成呼吸条
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
            guard let self = self else { return }
            self.openPanel(startAsBar: !self.pinned)
        }

        registerHotkey()
        installSignals()
        breakGuard.conf = conf.breakConf
        breakGuard.log = { [weak self] in self?.note($0) }
        spot.log = { [weak self] in self?.note($0) }
        if !conf.spotlight { spot.clear() }
        breakGuard.waitingCount = { [weak self] in self?.mb.count ?? 0 }
        breakGuard.start()
        noticeTap.start()   // 旁听 Agent 的通知横幅（只读；没权限时只报给服务，不弹窗）

        let wc = NSWorkspace.shared.notificationCenter
        wc.addObserver(self, selector: #selector(woke), name: NSWorkspace.didWakeNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(screensChanged), name: NSApplication.didChangeScreenParametersNotification, object: nil)
        DistributedNotificationCenter.default().addObserver(self, selector: #selector(reopened), name: reopenNote, object: nil)

        poll()
        let t = Timer(timeInterval: 3, repeats: true) { [weak self] _ in self?.poll() }
        t.tolerance = 0.5
        RunLoop.main.add(t, forMode: .common)   // 菜单开着、拖窗口时也照常问
        timer = t
        note("启动 pid \(getpid())，端口 \(conf.port)")
    }

    func applicationWillTerminate(_ n: Notification) {
        timer?.invalidate()
        serverRestartWork?.cancel(); serverRestartWork = nil
        for h in hotRefs { UnregisterEventHotKey(h) }
        if let m = clickMon { clickMon = nil; NSEvent.removeMonitor(m) }
        // 只停自己拉起来的服务；本来就在跑的（比如手动 bin/diting serve）不碰
        if let s = server, s.isRunning {
            s.terminationHandler = nil
            s.terminate()
            let deadline = Date().addingTimeInterval(0.3)
            while s.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.02) }
            note("退出，顺手停了自己拉起来的服务")
        } else { note("退出") }
    }

    // 已经在跑时又被打开一次（双击程序、open）：把主窗口拿出来
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { openMain("overview"); return false }
    @objc func reopened() { openMain("overview") }

    // 聚焦搜索里点了谛听的会话，或者点了「在谛听里搜索」
    func application(_ application: NSApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([NSUserActivityRestoring]) -> Void) -> Bool {
        if userActivity.activityType == CSSearchableItemActionType, let key = userActivity.userInfo?[CSSearchableItemActivityIdentifier] as? String {
            note("聚焦搜索：打开会话 \(key)")
            openFromSpotlight(key)
            return true
        }
        if userActivity.activityType == CSQueryContinuationActionType {
            let q = (userActivity.userInfo?[CSSearchQueryString] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            note("聚焦搜索：在谛听里继续搜「\(q)」")
            openMain(searchRoute(q))
            return true
        }
        return false
    }
    func searchRoute(_ q: String) -> String {
        let enc = q.isEmpty ? "" : (q.prefix(60).addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")
        return enc.isEmpty ? "search" : "search/" + enc
    }
    // 直接跳到那条会话；跳不过去（比如终端里的会话）就开主窗口搜它的标题，在那里拿续接命令
    func openFromSpotlight(_ key: String) {
        guard let u = URL(string: base + "/api/open") else { return }
        var rq = URLRequest(url: u); rq.httpMethod = "POST"; rq.timeoutInterval = 12
        rq.setValue("application/json", forHTTPHeaderField: "Content-Type")
        rq.httpBody = try? JSONSerialization.data(withJSONObject: ["key": key])
        URLSession.shared.dataTask(with: rq) { [weak self] d, _, _ in
            let j = d.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
            DispatchQueue.main.async {
                guard let self = self else { return }
                let ok = (j["jumped"] as? Bool) == true || (j["opened"] as? Bool) == true
                self.note("聚焦搜索：\(ok ? "已跳过去" : "没能直接跳，开主窗口") \((j["msg"] as? String) ?? "")")
                if !ok { self.openMain(self.searchRoute((j["title"] as? String) ?? "")) }
            }
        }.resume()
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }

    @objc func woke() {
        note("睡醒了，重新问服务")
        fails = 0
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.polling = false; self?.poll() }
    }
    @objc func screensChanged() {
        if let nf = nativeFloat, nf.isVisible { let (c, a) = nativeAnchor(); nf.view.setCorner(c); nf.place(a) }
        redraw()
    }

    func note(_ text: String) {
        let f = DateFormatter(); f.dateFormat = "HH:mm:ss.SSS"
        let line = "\(f.string(from: Date())) \(text)\n"
        let url = cacheDir.appendingPathComponent("壳.log")
        if let sz = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? Int, sz > 2_000_000 {
            try? FileManager.default.removeItem(at: url)
        }
        if let data = line.data(using: .utf8), let h = try? FileHandle(forWritingTo: url) {
            _ = try? h.seekToEnd()
            try? h.write(contentsOf: data)
            try? h.close()
        } else {
            try? line.write(to: url, atomically: true, encoding: .utf8)
        }
    }

    // ---- 状态栏图标 ----
    var paused: Bool { if let p = pausedUntil, p > Date() { return true }; return false }
    var darkBar: Bool { item.button?.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua }

    // 现在该显示什么：(状态, 块里的字, 一句话说明)
    func display() -> (state: String, text: String, tip: String) {
        if !up {
            if portTaken { return ("idle", "端口被占", "端口 \(conf.port) 被别的程序占着，谛听的服务起不来。关掉占用它的程序，或在 ~/谛听/设置.json 里把 port 换一个再重开谛听。") }
            if let p = launchProblem { return ("idle", "没连上", p) }
            let starting = (server?.isRunning ?? false) && Date().timeIntervalSince(serverStartedAt) < 25
            if !everUp && fails < 3 || starting { return ("idle", "…", "谛听的服务正在启动") }
            return ("idle", "没连上", "连不上谛听的服务（\(base)）。右键图标可以再试一次，日志在 ~/谛听/.cache/服务.log。")
        }
        if paused, mb.state != "p0", let p = pausedUntil {
            let f = DateFormatter(); f.dateFormat = Calendar.current.isDateInToday(p) ? "HH:mm" : "M月d日 HH:mm"
            return ("idle", "暂停", "提醒暂停到 \(f.string(from: p))。现在有 \(mb.count) 件事在等你\(mb.state == "over" ? "，在做的项目超过上限" : "")。")
        }
        let head = mb.count > 0 ? "\(mb.count) 件事在等你" : "没有事在等你"
        return (mb.state, mb.title, mb.label.isEmpty || mb.label == head ? head : "\(head) · \(mb.label)")
    }

    var lastDrawn = ""
    func redraw() {
        guard let b = item?.button else { return }
        let d = display()
        let dark = darkBar
        let sig = "\(d.state)|\(d.text)|\(dark)|\(d.tip)"
        if sig == lastDrawn { return }
        lastDrawn = sig
        let h: CGFloat = NSStatusBar.system.thickness >= 24 ? 22 : 20
        b.image = statusImage(state: d.state, text: d.text, dark: dark, height: h)
        b.title = ""
        b.toolTip = d.tip
        b.setAccessibilityLabel("谛听")
        b.setAccessibilityTitle("谛听：\(d.tip)")
    }

    func poll() {
        if polling { return }
        guard let u = URL(string: base + "/api/state") else { return }
        polling = true
        pollCount += 1
        // 设置文件一改就重读（设置页改了快捷键要马上生效），另外每 10 轮兜底重读一次
        let mt = (try? FileManager.default.attributesOfItem(atPath: dataDir.appendingPathComponent("设置.json").path)[.modificationDate] as? Date) ?? nil
        if mt != confMtime || pollCount % 10 == 0 { confMtime = mt; reloadConf() }
        if let p = pausedUntil, p <= Date() { pausedUntil = nil; savePause(); note("暂停到点了，恢复提醒") }
        session.dataTask(with: u) { [weak self] d, resp, err in
            var info: (Int, String, String, String)? = nil
            if let d = d, let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let m = j["menubar"] as? [String: Any] {
                let count = (m["count"] as? Int) ?? 0
                info = (count, (m["state"] as? String) ?? "idle", (m["title"] as? String) ?? "\(count)", (m["label"] as? String) ?? "")
            }
            // 有东西应答但不是谛听：端口被别人占了
            let stranger = info == nil && err == nil && resp != nil
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.polling = false
                if let i = info {
                    let was = self.up
                    self.up = true; self.everUp = true; self.fails = 0; self.portTaken = false; self.addrInUse = false; self.launchProblem = nil
                    self.serverRestartCount = 0; self.serverRestartWork?.cancel(); self.serverRestartWork = nil
                    self.mb = i
                    if !was { self.note("连上服务了：\(i.2)（\(i.1)）"); self.retryFailedPages() }
                    // 聚焦搜索：连上后先登记一次，之后大约每分钟同步一次变化
                    if self.conf.spotlight && (!was || self.pollCount % 20 == 0) { self.spot.sync(base: self.base, session: self.session) }
                } else {
                    self.fails += 1
                    self.portTaken = stranger || self.addrInUse
                    // 偶尔一次超时不算断（服务在忙着扫会话），连着两次才算
                    if self.fails >= 2 || !self.everUp {
                        if self.up { self.note("服务没应答了\(stranger ? "（端口上是别的程序）" : "")") }
                        self.up = false
                    }
                    if !stranger, let s = self.server, s.isRunning, self.fails >= 6 {
                        self.note("自己拉起的服务连续 \(self.fails) 次没应答，疑似卡死，重启服务")
                        s.terminationHandler = nil
                        s.terminate()
                        self.server = nil
                        self.fails = 0
                        self.startServer()
                    } else if !stranger && (self.fails == 1 && !self.everUp || self.fails == 2 || self.fails % 20 == 0) {
                        self.startServer()
                    }
                }
                self.redraw()
            }
        }.resume()
    }

    func reloadConf() {
        let c = Conf.load()
        if c == conf { return }
        let hk = c.hotkeys != conf.hotkeys
        let portChanged = c.port != conf.port
        conf = c
        breakGuard.conf = c.breakConf
        if !c.spotlight { spot.clear() }
        note("设置变了：端口 \(c.port)，快捷键 \(c.hotkeys)")
        if hk { registerHotkey() }
        if portChanged {
            if let s = server, s.isRunning {
                s.terminationHandler = nil
                s.terminate()
                server = nil; up = false; fails = 0; addrInUse = false; portTaken = false
                serverRestartCount = 0; serverRestartWork?.cancel(); serverRestartWork = nil
                startServer(); poll()
            } else {
                up = false; fails = 0; addrInUse = false; portTaken = false
                poll()
            }
        }
    }

    // ---- 暂停提醒（只管这个图标：变灰、不显示数字。P0 卡住照样变红。存在 .cache/壳状态.json）----
    func loadPause() {
        if let d = try? Data(contentsOf: cacheDir.appendingPathComponent("壳状态.json")),
           let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let t = j["pausedUntil"] as? Double, t > Date().timeIntervalSince1970 {
            pausedUntil = Date(timeIntervalSince1970: t)
        }
    }
    func savePause() {
        let j: [String: Any] = pausedUntil.map { ["pausedUntil": $0.timeIntervalSince1970] } ?? [:]
        try? JSONSerialization.data(withJSONObject: j).write(to: cacheDir.appendingPathComponent("壳状态.json"))
    }
    func pause(until d: Date) { pausedUntil = d; savePause(); note("暂停提醒到 \(d)"); redraw() }
    @objc func pauseHour() { pause(until: Date().addingTimeInterval(3600)) }
    @objc func pauseTomorrow() {
        let cal = Calendar.current
        let tm = cal.date(byAdding: .day, value: 1, to: cal.startOfDay(for: Date())) ?? Date().addingTimeInterval(86400)
        pause(until: cal.date(bySettingHour: 8, minute: 0, second: 0, of: tm) ?? tm)
    }
    @objc func resume() { pausedUntil = nil; savePause(); note("恢复提醒"); redraw() }

    // ---- 服务没在跑就自己拉起来。优先用 .app 内嵌的独立版本（Contents/Resources/app + node），没有再回退到 Info.plist 里的开发仓库路径。----
    func startServer() {
        if let s = server, s.isRunning { return }
        addrInUse = false
        serverRestartWork?.cancel(); serverRestartWork = nil
        let resDir = Bundle.main.resourcePath
        let bundledRoot = resDir.map { $0 + "/app" }
        let root: String
        if let br = bundledRoot, FileManager.default.isExecutableFile(atPath: br + "/bin/diting") {
            root = br
        } else if let plistRoot = Bundle.main.object(forInfoDictionaryKey: "DitingRoot") as? String, !plistRoot.isEmpty {
            root = plistRoot
        } else {
            launchProblem = "这个程序包里缺少服务文件，请重新安装谛听。"; return
        }
        let bin = root + "/bin/diting"
        guard FileManager.default.isExecutableFile(atPath: bin) else {
            launchProblem = "找不到 \(bin)。仓库挪过位置的话，到新位置重新运行 sh shell/build.sh。"; note("服务起不来：找不到 \(bin)"); return
        }
        var env = ProcessInfo.processInfo.environment
        let bundledNode = resDir.map { $0 + "/node" }
        let hasBundledNode = bundledNode.map { FileManager.default.isExecutableFile(atPath: $0) } ?? false
        let nodeDir = (Bundle.main.object(forInfoDictionaryKey: "DitingNodeDir") as? String) ?? "/usr/local/bin"
        var dirs = [nodeDir, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] + (env["PATH"] ?? "").split(separator: ":").map(String.init)
        if let rd = resDir, hasBundledNode {
            dirs.insert(rd, at: 0)
            env["DITING_NODE"] = rd + "/node"
        }
        guard hasBundledNode || dirs.contains(where: { FileManager.default.isExecutableFile(atPath: $0 + "/node") }) else {
            launchProblem = "找不到 Node（找过 \(nodeDir)、/opt/homebrew/bin、/usr/local/bin）。装好 Node 24 以上，再到仓库里重新运行 sh shell/build.sh。"
            note("服务起不来：找不到 node"); return
        }
        env["PATH"] = dirs.joined(separator: ":")
        env["DITING_OWNER_PID"] = String(getpid())   // 服务看着这个进程：程序没了（哪怕是被强杀、崩溃），服务自己退
        let axBin = Bundle.main.bundlePath + "/Contents/MacOS/diting-ax"
        if FileManager.default.isExecutableFile(atPath: axBin) { env["DITING_AX_HELPER"] = axBin }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: bin)
        p.arguments = ["serve"]
        p.environment = env
        p.currentDirectoryURL = URL(fileURLWithPath: root)
        let log = cacheDir.appendingPathComponent("服务.log")
        FileManager.default.createFile(atPath: log.path, contents: nil)
        if let h = try? FileHandle(forWritingTo: log) { p.standardOutput = h; p.standardError = h }
        p.standardInput = FileHandle.nullDevice
        p.terminationHandler = { [weak self] proc in
            let code = proc.terminationStatus
            DispatchQueue.main.async {
                guard let self = self, self.server === proc else { return }
                self.server = nil
                let tail = self.logTail(log)
                self.note("自己拉起来的服务退出了（\(code)）\(tail)")
                if tail.contains("EADDRINUSE") {
                    self.addrInUse = !self.up; self.portTaken = !self.up
                } else {
                    if !self.up { self.launchProblem = "服务启动后又退出了（退出码 \(code)）\(tail.isEmpty ? "" : "：" + tail)。完整日志在 ~/谛听/.cache/服务.log。" }
                    if !self.addrInUse {
                        let delays: [TimeInterval] = [1, 3, 10, 30]
                        let delay = delays[min(self.serverRestartCount, delays.count - 1)]
                        self.serverRestartCount += 1
                        self.serverRestartWork?.cancel()
                        let w = DispatchWorkItem { [weak self] in
                            guard let self = self, self.server == nil, !self.addrInUse, !self.portTaken else { return }
                            self.startServer()
                        }
                        self.serverRestartWork = w
                        self.note("自己拉起的服务意外退出，\(Int(delay)) 秒后自动重拉（第 \(self.serverRestartCount) 次）")
                        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: w)
                    }
                }
                self.redraw()
            }
        }
        do {
            try p.run(); server = p; serverStartedAt = Date(); launchProblem = nil
            note("服务没在跑，拉起来了（pid \(p.processIdentifier)）")
        } catch {
            launchProblem = "服务起不来：\(error.localizedDescription)"; note("服务起不来 \(error)")
        }
        redraw()
    }
    func logTail(_ url: URL) -> String {
        guard let d = try? Data(contentsOf: url), let s = String(data: d.suffix(2000), encoding: .utf8) ?? String(data: d.suffix(1990), encoding: .utf8) else { return "" }
        let lines = s.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if let l = lines.last(where: { $0.contains("Error") || $0.contains("EADDRINUSE") }) ?? lines.last { return String(l.prefix(160)) }
        return ""
    }
    @objc func retryServer() { fails = 0; launchProblem = nil; portTaken = false; addrInUse = false; serverRestartCount = 0; serverRestartWork?.cancel(); serverRestartWork = nil; startServer(); poll() }

    // ---- 网页：载入、失败、恢复 ----
    func go(_ web: WKWebView, _ route: String) {
        let id = ObjectIdentifier(web)
        let fresh = loadedAt[id].map { Date().timeIntervalSince($0) < 600 } ?? false
        // 已经停在这一页：让它重新取一次数据就行，不整页重载，省得闪
        if wanted[id] == route, fresh, !failed.contains(id), !web.isLoading, let u = web.url, isLocal(u), u.fragment == "/" + route {
            web.evaluateJavaScript("window.dispatchEvent(new HashChangeEvent('hashchange'))", completionHandler: nil)
            return
        }
        wanted[id] = route
        failed.remove(id)
        guard let u = URL(string: base + "/#/" + route) else { return }
        if let cur = web.url, isLocal(cur), !fresh || cur.fragment == u.fragment { web.load(URLRequest(url: URL(string: "about:blank")!)) }
        web.load(URLRequest(url: u, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8))
    }
    func name(of web: WKWebView) -> String { web === capWeb ? "速记" : "主窗口" }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let u = webView.url, isLocal(u) else { return }
        loadedAt[ObjectIdentifier(webView)] = Date()
        if webView === capWeb { focusCapture() }
        // 记一行"哪个窗口加载出了什么"，出问题时好查
        let which = name(of: webView)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self, weak webView] in
            webView?.evaluateJavaScript("document.body.innerText.replace(/\\s+/g,' ').slice(0,60)") { r, _ in
                self?.note("\(which) \(webView?.url?.fragment ?? "") | \((r as? String) ?? "空")")
            }
        }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { pageFailed(webView, error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { pageFailed(webView, error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let id = ObjectIdentifier(webView)
        loadedAt[id] = nil
        let now = Date()
        var recent = (webCrashTimes[id] ?? []).filter { now.timeIntervalSince($0) <= 30 }
        recent.append(now)
        webCrashTimes[id] = recent
        let count = recent.count
        if count <= 3 {
            let delay = pow(2.0, Double(count - 1))   // 1s, 2s, 4s
            note("\(name(of: webView)) 的网页进程没了（30 秒内第 \(count) 次），\(Int(delay)) 秒后重载")
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self, weak webView] in
                guard let self = self, let w = webView, let r = self.wanted[id] else { return }
                self.go(w, r)
            }
        } else {
            failed.insert(id)
            note("\(name(of: webView)) 的网页进程 30 秒内连续崩溃 \(count) 次，停止自动重载")
            let html = """
            <!doctype html><meta charset="utf-8"><body style="margin:0;background:#F3F4F6;color:#15171C;font:14px/1.6 'PingFang SC',system-ui,sans-serif">
            <div style="margin:16px;padding:16px;background:#fff;border:1px solid #E0E3E9;border-radius:12px">
            <div style="font-weight:600;font-size:15px">页面进程反复崩溃</div>
            <div style="color:#5F6575;font-size:13px;margin-top:6px">为避免反复卡顿，已暂停自动重载。可点击下方按钮或按 ⌘R 手动重新载入。</div>
            <a href="\(base)/#/\(wanted[id] ?? "overview")" style="display:inline-block;margin-top:12px;height:32px;line-height:32px;padding:0 12px;border-radius:8px;border:1px solid #C5C9D3;color:#15171C;text-decoration:none;font-size:13px">重新载入</a>
            </div></body>
            """
            webView.loadHTMLString(html, baseURL: nil)
        }
    }
    func pageFailed(_ web: WKWebView, _ error: Error) {
        let e = error as NSError
        if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return }
        if e.domain == "WebKitErrorDomain" && e.code == 102 { return }   // 被我们自己的导航限制拦下的
        let id = ObjectIdentifier(web)
        failed.insert(id); loadedAt[id] = nil
        note("\(name(of: web)) 载不出来：\(e.localizedDescription)")
        let why = display().tip.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
        let html = """
        <!doctype html><meta charset="utf-8"><body style="margin:0;background:#F3F4F6;color:#15171C;font:14px/1.6 'PingFang SC',system-ui,sans-serif">
        <div style="margin:16px;padding:16px;background:#fff;border:1px solid #E0E3E9;border-radius:12px">
        <div style="font-weight:600;font-size:15px">连不上谛听的服务</div>
        <div style="color:#5F6575;font-size:13px;margin-top:6px">\(up ? "服务在跑，但这一页没载出来。" : why)</div>
        <div style="color:#5F6575;font-size:13px;margin-top:6px">服务一恢复这里会自己刷新。</div>
        <a href="\(base)/#/\(wanted[id] ?? "overview")" style="display:inline-block;margin-top:12px;height:32px;line-height:32px;padding:0 12px;border-radius:8px;border:1px solid #C5C9D3;color:#15171C;text-decoration:none;font-size:13px">再试</a>
        </div></body>
        """
        web.loadHTMLString(html, baseURL: nil)
    }
    func retryFailedPages() {
        for w in [mainWeb, capWeb].compactMap({ $0 }) where failed.contains(ObjectIdentifier(w)) {
            if let r = wanted[ObjectIdentifier(w)] { go(w, r) }
        }
    }

    // 只让网页留在本机服务上；用户点的外链交给系统浏览器，别的一律不去
    func webView(_ webView: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let u = a.request.url else { return decisionHandler(.cancel) }
        if isLocal(u) || u.scheme == "about" { return decisionHandler(.allow) }
        let mainFrame = a.targetFrame?.isMainFrame ?? true
        if mainFrame, a.navigationType == .linkActivated, ["http", "https", "mailto"].contains(u.scheme ?? "") {
            NSWorkspace.shared.open(u)
        } else {
            note("拦下一次跳转：\(u.scheme ?? "")://\(u.host ?? "")")
        }
        decisionHandler(.cancel)
    }
    // target=_blank / window.open：本机的就在原地开，外面的走上面同一套规则
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = a.request.url {
            if isLocal(u) { webView.load(a.request) }
            else if a.navigationType == .linkActivated, ["http", "https", "mailto"].contains(u.scheme ?? "") { NSWorkspace.shared.open(u) }
        }
        return nil
    }
    // 网页里的 alert / confirm，不实现的话会被悄悄吞掉
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert(); a.messageText = "谛听"; a.informativeText = message; a.addButton(withTitle: "好")
        a.runModal(); completionHandler()
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert(); a.messageText = "谛听"; a.informativeText = message; a.addButton(withTitle: "确定"); a.addButton(withTitle: "取消")
        completionHandler(a.runModal() == .alertFirstButtonReturn)
    }

    // 网页发来的话：{open: 页面名} 打开主窗口；{close: true} 关掉当前小窗；{height: n} 速记小窗按内容定高
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard m.frameInfo.isMainFrame, let u = m.frameInfo.request.url, isLocal(u), let b = m.body as? [String: Any] else { return }
        if let page = b["open"] as? String { openMain(page) }
        if b["close"] != nil {
            if m.webView === capWeb { closeCapture(giveBack: true) }
            poll()
        }
        if let h = b["height"] as? Double, m.webView === capWeb { fitCapture(CGFloat(h)) }
        if b["axGuide"] != nil { showAxGuide() }
        if b["pin"] != nil { togglePin() }
    }
    @objc func showAxGuide() { note("打开辅助功能引导（现在\(AXIsProcessTrusted() ? "已有" : "没有")权限）"); axGuide.show() }

    // ---- 点图标（只打开菜单，不再点击弹出悬浮窗）----
    @objc func clicked(_ sender: Any?) {
        showMenu()
    }

    // 面板该贴在哪：图标正下方；图标不在鼠标所在的屏幕（副屏上的菜单栏）或者被挤没了，就跟着鼠标走
    func panelFrame(size: NSSize) -> NSRect {
        let mouse = NSEvent.mouseLocation
        let mouseScreen = NSScreen.screens.first(where: { NSMouseInRect(mouse, $0.frame, false) })
        var screen = mouseScreen ?? NSScreen.main ?? NSScreen.screens.first
        var midX: CGFloat? = nil
        var top: CGFloat? = nil
        if let b = item.button, let w = b.window, w.frame.width > 1 {
            let r = w.convertToScreen(b.convert(b.bounds, to: nil))
            let iconScreen = NSScreen.screens.first(where: { $0.frame.contains(NSPoint(x: r.midX, y: r.midY)) })
            let realClick = [.leftMouseUp, .leftMouseDown].contains(NSApp.currentEvent?.type ?? .applicationDefined)
            if let s = iconScreen, !(realClick && mouseScreen != nil && mouseScreen != s) { screen = s; midX = r.midX; top = r.minY }
            else if realClick { midX = mouse.x }
        }
        let vf = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 875)
        let h = min(size.height, vf.height - 16)
        let x = min(max((midX ?? vf.maxX - size.width / 2 - 8) - size.width / 2, vf.minX + 8), vf.maxX - size.width - 8)
        let y = min(top ?? vf.maxY, vf.maxY) - 5 - h
        return NSRect(x: x.rounded(), y: max(y, vf.minY + 8).rounded(), width: size.width, height: h)
    }

    func rememberFront() {
        if let f = NSWorkspace.shared.frontmostApplication, f.processIdentifier != getpid() { prevApp = f }
    }
    // 小窗是自己主动关的（Esc、回车提交、再点一下图标）就把焦点还给之前的程序；点了别处关的不用还
    func giveFocusBack() {
        if mainWin?.isVisible == true || capWin?.isVisible == true || (panelShown && !pinned) { return }
        if NSApp.isActive, let p = prevApp, !p.isTerminated { p.activate() }
        prevApp = nil
    }

    // ---- 悬浮窗 ----
    func makeNative() -> NativeFloat {
        let nf = NativeFloat(base: { [weak self] in self?.base ?? "http://127.0.0.1:4517" })
        nf.panel.delegate = self
        nf.onClose = { [weak self] in self?.closePanel(giveBack: true); self?.poll() }
        nf.onOpenMain = { [weak self] in self?.openMain("overview") }
        nf.onOpenSearch = { [weak self] in self?.openMain("search") }   // 主窗口打开后直接弹出搜会话
        nf.onTogglePin = { [weak self] in self?.togglePin() }
        nf.onAxGuide = { [weak self] in self?.showAxGuide() }
        nf.note = { [weak self] in self?.note($0) }
        nf.onSnapped = { [weak self] c, scr in
            UserDefaults.standard.set(c, forKey: "diting.panelPinCorner")
            UserDefaults.standard.set(NSStringFromRect(scr), forKey: "diting.nativePinScreen")
            self?.note("悬浮窗吸到 \(c) 角")
        }
        nativeFloat = nf
        return nf
    }
    /// 原生悬浮窗该贴哪个角、外框那个角落在屏幕哪儿。
    /// 优先用上次拖完吸附的角（那块屏幕还在的话）；否则默认右下角 br。
    func nativeAnchor() -> (String, NSPoint) {
        if let c = UserDefaults.standard.string(forKey: "diting.panelPinCorner"),
           let sv = UserDefaults.standard.string(forKey: "diting.nativePinScreen"),
           let scr = NSScreen.screens.first(where: { $0.frame == NSRectFromString(sv) }) ?? (NSScreen.screens.count == 1 ? NSScreen.screens.first : nil) {
            return (c, NativeFloat.cornerAnchor(c, in: scr.visibleFrame))
        }
        let scr = NSScreen.main ?? NSScreen.screens.first
        let vf = scr?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 875)
        return ("br", NativeFloat.cornerAnchor("br", in: vf))
    }
    func openPanel(startAsBar: Bool = false) {
        if !startAsBar { closeCapture(giveBack: false) }
        let nf = nativeFloat ?? makeNative()
        if nf.isVisible {
            if !startAsBar && nf.view.mode != .card {
                tx {
                    if nf.view.mode == .bar { nf.view.revealFromBar() } else { nf.view.expand(nil) }
                }
            }
            return
        }
        let (c, a) = nativeAnchor()
        nf.show(corner: c, anchor: a, pinned: pinned, focus: focusMode, key: pinned && !startAsBar, startAsBar: startAsBar)
        note("悬浮窗开了 \(c) \(Int(a.x)),\(Int(a.y))\(startAsBar ? "（呼吸条）" : "")")
    }
    func iconFrameText() -> String {
        guard let b = item.button, let w = b.window else { return "没有窗口" }
        let r = w.convertToScreen(b.convert(b.bounds, to: nil))
        return "\(Int(r.minX)),\(Int(r.minY)) \(Int(r.width))×\(Int(r.height))"
    }

    func closePanel(giveBack: Bool) {
        if let m = clickMon { clickMon = nil; NSEvent.removeMonitor(m) }
        if let nf = nativeFloat, nf.isVisible {
            if !pinned {
                if nf.view.mode == .card { tx { nf.view.collapseToBar() } }
            } else {
                nf.hide()
            }
            item.button?.highlight(false)
            closedAt = Date()
            if giveBack { giveFocusBack() }
        }
    }

    // ---- 钉住 ----
    func applyPin() { nativeFloat?.setPinned(pinned, focus: focusMode) }
    var focusMode: Bool { UserDefaults.standard.bool(forKey: "diting.panelFocus") }
    @objc func toggleFocus() {
        UserDefaults.standard.set(!focusMode, forKey: "diting.panelFocus")
        note(focusMode ? "专注模式开了" : "专注模式关了")
        applyPin()
    }
    @objc func pickFloatTheme(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String, let t = FloatTheme(rawValue: raw) else { return }
        Theme.current = t
        note("悬浮窗主题切到：\(t.title)")
        nativeFloat?.view.reloadTheme()
        mainBackdrop?.apply()
    }
    @objc func togglePin() {
        pinned.toggle()
        UserDefaults.standard.set(pinned, forKey: "diting.panelPinned")
        note(pinned ? "面板钉住了" : "面板取消钉住（收回呼吸条）")
        if let m = clickMon { clickMon = nil; NSEvent.removeMonitor(m) }
        item.button?.highlight(false)
        if !panelShown {
            openPanel(startAsBar: !pinned)
        } else {
            applyPin()
        }
    }
    func windowDidResignKey(_ n: Notification) {
        guard let w = n.object as? NSWindow else { return }
        // 速记小窗失焦：没写字就收起；写了一半的留着，免得一下点错全丢
        if w === capWin, w.isVisible {
            capWeb?.evaluateJavaScript("(document.querySelector('input[name=text]')||{}).value||''") { [weak self] r, _ in
                guard let self = self, let c = self.capWin, c.isVisible, !c.isKeyWindow else { return }
                if ((r as? String) ?? "").trimmingCharacters(in: .whitespaces).isEmpty { self.closeCapture(giveBack: false) }
            }
        }
    }

    // ---- 菜单 ----
    func showMenu() {
        if !pinned { closePanel(giveBack: false) }
        reloadConf()
        item.menu = statusMenu()
        item.button?.performClick(nil)
        item.menu = nil
    }
    func statusMenu() -> NSMenu {
        let m = NSMenu()
        m.autoenablesItems = false
        func add(_ title: String, _ sel: Selector?, key: String = "", tag: Int = 0) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: sel, keyEquivalent: key)
            i.target = self; i.tag = tag; i.isEnabled = sel != nil
            m.addItem(i); return i
        }
        let d = display()
        // 第一行：现在是什么情况。长的原因折成提示。
        let headText = d.tip.count > 34 ? String(d.tip.prefix(33)) + "…" : d.tip
        let head = add(headText, nil); head.toolTip = d.tip
        if !up { _ = add(portTaken ? "再试一次" : "启动服务再试一次", #selector(retryServer)) }
        m.addItem(.separator())
        _ = add("下一件", #selector(menuPanel))
        _ = add("搜会话…", #selector(menuSearch))
        let pin = add("钉在桌面上（悬浮小窗）", #selector(togglePin)); pin.state = pinned ? .on : .off
        let fo = add("专注模式（收起时只留一个点）", #selector(toggleFocus)); fo.state = focusMode ? .on : .off
        fo.toolTip = "悬浮窗收起时不显示胶囊，只剩一个点：绿＝没事，紫＝有事在等，红＝P0 卡住。点它展开"
        let ti = NSMenuItem(title: "悬浮窗主题", action: nil, keyEquivalent: "")
        let tm = NSMenu()
        for t in FloatTheme.allCases {
            let item = tm.addItem(withTitle: t.title, action: #selector(pickFloatTheme(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = t.rawValue
            item.state = Theme.current == t ? .on : .off
        }
        ti.submenu = tm
        m.addItem(ti)
        let om = add("打开主界面", #selector(openOverview))
        if let k = conf.hotkeys["main"], !k.isEmpty, parseHotkey(k) != nil { om.title = "打开主界面　\(hotkeyLabel(k))" }
        let cap = add("记一件事", #selector(openCapture))
        if hotkeyOK { cap.title = "记一件事　\(hotkeyLabel(conf.hotkey))" } else { cap.toolTip = "快捷键 \(conf.hotkey) 没注册上，可能被别的程序占了。在设置里换一个。" }
        m.addItem(.separator())
        for (i, p) in pages.enumerated() where p.0 != "overview" && p.0 != "settings" { _ = add(p.1, #selector(menuGo(_:)), tag: i) }
        m.addItem(.separator())
        if paused, let p = pausedUntil {
            let f = DateFormatter(); f.dateFormat = Calendar.current.isDateInToday(p) ? "HH:mm" : "明天 HH:mm"
            _ = add("恢复提醒（已暂停到 \(f.string(from: p))）", #selector(resume))
        } else {
            let pi = NSMenuItem(title: "暂停提醒", action: nil, keyEquivalent: "")
            let sub = NSMenu()
            let a = sub.addItem(withTitle: "1 小时", action: #selector(pauseHour), keyEquivalent: ""); a.target = self
            let b = sub.addItem(withTitle: "到明天早上 8 点", action: #selector(pauseTomorrow), keyEquivalent: ""); b.target = self
            sub.addItem(.separator())
            let n = sub.addItem(withTitle: "图标变灰、不显示数字；P0 卡住照样变红", action: nil, keyEquivalent: ""); n.isEnabled = false
            pi.submenu = sub
            m.addItem(pi)
        }
        _ = add("立即刷新", #selector(refreshNow))
        m.addItem(.separator())
        let bh = add(breakGuard.statusLine, nil); bh.toolTip = "连续用电脑到 \(conf.breakConf.minutes) 分钟会满屏提醒你起来走走。没碰电脑的时间也算坐着；离开 5 分钟以上回来会问你一句。时长在 ~/谛听/设置.json 的 breakReminder 里改"
        if breakGuard.active { _ = add("现在休息一下", #selector(restNow)) }
        if breakGuard.offToday { _ = add("恢复久坐提醒（今天关了）", #selector(breakResumeToday)) }
        else { let bt = add("久坐提醒", #selector(toggleBreak)); bt.state = breakGuard.menuOff ? .off : .on; bt.isEnabled = conf.breakConf.enabled }
        m.addItem(.separator())
        if !AXIsProcessTrusted() { _ = add("开启 Antigravity 直达和通知旁听…", #selector(showAxGuide)) }
        _ = add("设置…", #selector(openSettings))
        _ = add("打开数据文件夹", #selector(revealData))
        _ = add("打开日志文件夹", #selector(revealLogs))
        m.addItem(.separator())
        _ = add("退出谛听", #selector(quit), key: "q")
        return m
    }

    let pages: [(String, String)] = [("overview", "全景"), ("inbox", "收件箱"), ("plan", "计划"), ("projects", "项目"), ("review", "回顾"), ("chat", "问 AI"), ("settings", "设置")]
    @objc func menuPanel() { DispatchQueue.main.async { self.openPanel() } }
    @objc func menuGo(_ s: NSMenuItem) { if pages.indices.contains(s.tag) { openMain(pages[s.tag].0) } }
    @objc func openOverview() { openMain("overview") }
    @objc func openSettings() { openMain("settings") }
    @objc func refreshNow() { reloadConf(); fails = 0; poll(); for w in [mainWeb].compactMap({ $0 }) { if let r = wanted[ObjectIdentifier(w)] { loadedAt[ObjectIdentifier(w)] = nil; if w.window?.isVisible == true { go(w, r) } } } }
    @objc func restNow() { breakGuard.restNow() }
    @objc func toggleBreak() { breakGuard.menuOff.toggle(); note("久坐提醒\(breakGuard.menuOff ? "关了" : "开了")") }
    @objc func breakResumeToday() { UserDefaults.standard.removeObject(forKey: "diting.breakOffUntil"); breakGuard.tick(); note("久坐提醒：今天恢复") }
    @objc func revealData() { NSWorkspace.shared.open(dataDir) }
    @objc func revealLogs() {
        try? FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
        NSWorkspace.shared.open(cacheDir)
    }
    @objc func quit() { NSApp.terminate(nil) }
    @objc func about() {
        bringAppFront()
        NSApp.orderFrontStandardAboutPanel(options: [.applicationName: "谛听", .credits: NSAttributedString(string: "注意力前台。菜单栏上只给一个数字：有几件事在等你。", attributes: [.font: NSFont.systemFont(ofSize: 11), .foregroundColor: NSColor.secondaryLabelColor])])
    }

    // ---- 主窗口 ----
    @objc func menuSearch() { openMain("search") }
    func openMain(_ page: String) {
        if !pinned { closePanel(giveBack: false) }   // 钉住的悬浮窗不跟着收起，浮在主窗口上面
        closeCapture(giveBack: false)
        if mainWin == nil {
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 820), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
            w.title = "谛听"
            w.isReleasedWhenClosed = false
            w.delegate = self
            w.minSize = NSSize(width: 900, height: 600)   // 再窄网页就折成手机排法了
            w.titlebarAppearsTransparent = true           // 标题栏和页面一个底色，不压一条灰杠
            w.backgroundColor = pageBG
            w.tabbingMode = .disallowed
            w.collectionBehavior = [.fullScreenPrimary]
            w.setFrameAutosaveName("谛听全景")   // 只借它记住大小；位置每次都重新摆
            let scr = NSScreen.screens.first(where: { NSMouseInRect(NSEvent.mouseLocation, $0.frame, false) }) ?? NSScreen.main
            if let vf = scr?.visibleFrame {
                let sz = NSSize(width: min(w.frame.width, vf.width - 40), height: min(w.frame.height, vf.height - 40))
                w.setFrame(NSRect(x: (vf.midX - sz.width / 2).rounded(), y: (vf.midY - sz.height / 2).rounded(), width: sz.width, height: sz.height), display: false)
            }
            let web = makeWeb()
            let host = MainBackdrop(web: web)
            w.contentView = host
            host.apply()   // 进了窗口再设一次，让标题栏红绿灯跟着深浅走
            mainBackdrop = host
            titleObs = web.observe(\.title) { [weak w] v, _ in
                let t = v.title ?? ""
                DispatchQueue.main.async { w?.title = t.isEmpty ? "谛听" : t }
            }
            mainWin = w
            mainWeb = web
        }
        let safe = !page.isEmpty && page.count < 80 && page.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "/" || $0 == "-" || $0 == "_" || $0 == "%" }) ? page : "overview"
        if let web = mainWeb { go(web, safe) }
        NSApp.setActivationPolicy(.regular)
        if mainWin?.isMiniaturized == true { mainWin?.deminiaturize(nil) }
        mainWin?.makeKeyAndOrderFront(nil)
        if let web = mainWeb { mainWin?.makeFirstResponder(web) }
        bringAppFront()
        note("主窗口开到 \(safe)")
    }

    func windowWillClose(_ n: Notification) {
        if (n.object as? NSWindow) === mainWin {
            // 关了主窗口就回到只有菜单栏图标的样子，不在程序坞里留着
            DispatchQueue.main.async { NSApp.setActivationPolicy(.accessory) }
            note("主窗口关了")
        }
    }

    // ---- 速记小窗 ----
    // 网页内容多高，小窗就多高（内容是别处在改的，不写死）
    let capScript = """
    (function(){
      function send(){ if(!location.hash.startsWith('#/capture')) return; var el=document.querySelector('.capcard')||document.querySelector('.capwin form')||document.querySelector('.capwin'); if(el&&window.webkit) window.webkit.messageHandlers.diting.postMessage({height: Math.ceil(el.getBoundingClientRect().height)}); }
      new MutationObserver(send).observe(document.documentElement,{childList:true,subtree:true,characterData:true});
      addEventListener('load',send); addEventListener('resize',send); setTimeout(send,60); setTimeout(send,400);
    })();
    """
    let capWidth: CGFloat = 560

    @objc func openCapture() {
        if capWin == nil {
            let web = makeWeb(extraScript: capScript)
            let w = makePanel(size: NSSize(width: capWidth, height: 132), radius: DS.Radius.xl2, color: pageBG, web: web, level: .floating, useGlass: true)
            web.underPageBackgroundColor = .clear
            w.onEscape = { [weak self] in self?.closeCapture(giveBack: true) }
            capWin = w
            capWeb = web
        }
        guard let w = capWin, let web = capWeb else { return }
        if w.isVisible { closeCapture(giveBack: true); return }
        closePanel(giveBack: false)
        rememberFront()
        go(web, "capture")
        // 鼠标所在的那块屏幕，横向居中，偏上（上沿在可用高度的 22% 处）
        let mouse = NSEvent.mouseLocation
        let scr = NSScreen.screens.first(where: { NSMouseInRect(mouse, $0.frame, false) }) ?? NSScreen.main
        if let f = scr?.visibleFrame {
            w.setFrameOrigin(NSPoint(x: (f.midX - w.frame.width / 2).rounded(), y: (f.maxY - f.height * 0.22 - w.frame.height).rounded()))
        }
        w.alphaValue = 0
        // 速记小窗也是 .nonactivatingPanel，不激活整个 App，避免把后台主窗口拽出来
        w.makeKeyAndOrderFront(nil)
        w.makeFirstResponder(web)
        w.invalidateShadow()
        NSAnimationContext.runAnimationGroup { c in c.duration = 0.1; w.animator().alphaValue = 1 }
        focusCapture()
        note("速记开了 \(Int(w.frame.minX)),\(Int(w.frame.minY)) \(Int(w.frame.width))×\(Int(w.frame.height))")
    }
    func focusCapture() {
        capWeb?.evaluateJavaScript("var i=document.querySelector('input[name=text]'); if(i) i.focus();", completionHandler: nil)
    }
    func fitCapture(_ h: CGFloat) {
        guard let w = capWin, h >= 60 else { return }
        let nh = min(max(h, 96), 236).rounded()   // 网页在窗口矮于 240 时用贴边的排法，别顶过去
        if abs(nh - w.frame.height) < 1 { return }
        // 上沿不动，往下长
        w.setFrame(NSRect(x: w.frame.minX, y: w.frame.maxY - nh, width: capWidth, height: nh), display: true)
        w.invalidateShadow()
    }
    func closeCapture(giveBack: Bool) {
        guard let w = capWin, w.isVisible else { return }
        w.orderOut(nil)
        note("速记收了")
        if giveBack { giveFocusBack() }
    }

    // ---- 主菜单：没有它的话 ⌘C ⌘V ⌘A ⌘W 在网页里都不管用 ----
    func buildMainMenu() {
        let main = NSMenu()
        func menu(_ title: String) -> NSMenu { let i = NSMenuItem(title: title, action: nil, keyEquivalent: ""); let m = NSMenu(title: title); i.submenu = m; main.addItem(i); return m }
        func add(_ m: NSMenu, _ title: String, _ sel: Selector, _ key: String, _ mods: NSEvent.ModifierFlags = .command, mine: Bool = false, tag: Int = 0) {
            let i = m.addItem(withTitle: title, action: sel, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods; i.tag = tag
            if mine { i.target = self }
        }
        let a = menu("谛听")
        add(a, "关于谛听", #selector(about), "", mine: true)
        a.addItem(.separator())
        add(a, "设置…", #selector(openSettings), ",", mine: true)
        a.addItem(.separator())
        add(a, "隐藏谛听", #selector(NSApplication.hide(_:)), "h")
        add(a, "隐藏其他", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option])
        add(a, "全部显示", #selector(NSApplication.unhideAllApplications(_:)), "")
        a.addItem(.separator())
        add(a, "退出谛听", #selector(quit), "q", mine: true)

        let f = menu("文件")
        add(f, "记一件事", #selector(openCapture), "n", mine: true)
        add(f, "下一件", #selector(menuPanel), "n", [.command, .shift], mine: true)
        f.addItem(.separator())
        add(f, "关闭窗口", #selector(closeFront), "w", mine: true)

        let e = menu("编辑")
        add(e, "撤销", Selector(("undo:")), "z")
        add(e, "重做", Selector(("redo:")), "z", [.command, .shift])
        e.addItem(.separator())
        add(e, "剪切", #selector(NSText.cut(_:)), "x")
        add(e, "拷贝", #selector(NSText.copy(_:)), "c")
        add(e, "粘贴", #selector(NSText.paste(_:)), "v")
        add(e, "粘贴并匹配样式", #selector(NSTextView.pasteAsPlainText(_:)), "v", [.command, .option, .shift])
        add(e, "删除", #selector(NSText.delete(_:)), "")
        add(e, "全选", #selector(NSText.selectAll(_:)), "a")

        let v = menu("显示")
        add(v, "重新载入", #selector(reloadFront), "r", mine: true)
        v.addItem(.separator())
        add(v, "实际大小", #selector(zoomReset), "0", mine: true)
        add(v, "放大", #selector(zoomIn), "=", mine: true)
        add(v, "缩小", #selector(zoomOut), "-", mine: true)
        v.addItem(.separator())
        add(v, "进入全屏", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])

        let g = menu("前往")
        for (i, p) in pages.enumerated() where p.0 != "settings" { add(g, p.1, #selector(menuGo(_:)), "\(i + 1)", mine: true, tag: i) }

        let w = menu("窗口")
        add(w, "最小化", #selector(NSWindow.performMiniaturize(_:)), "m")
        add(w, "缩放", #selector(NSWindow.performZoom(_:)), "")
        NSApp.mainMenu = main
        NSApp.windowsMenu = w
    }

    var frontWeb: WKWebView? {
        guard let k = keyWin else { return nil }
        return k === capWin ? capWeb : k === mainWin ? mainWeb : nil
    }
    @objc func closeFront() {
        guard let k = keyWin ?? NSApp.keyWindow else { return }
        if k === nativeFloat?.panel { closePanel(giveBack: true) } else if k === capWin { closeCapture(giveBack: true) } else { k.performClose(nil) }
    }
    @objc func reloadFront() {
        guard let w = frontWeb else { return }
        let id = ObjectIdentifier(w)
        loadedAt[id] = nil
        // 主窗口刷新时留在当前这一页
        if w === mainWeb, let u = w.url, isLocal(u), let fr = u.fragment, fr.hasPrefix("/"), fr.count > 1 { wanted[id] = String(fr.dropFirst()) }
        if let r = wanted[id] { go(w, r) }
        note("\(name(of: w)) 重新载入")
    }
    @objc func zoomIn() { if let w = mainWeb, keyWin === mainWin { w.pageZoom = min(w.pageZoom + 0.1, 2) } }
    @objc func zoomOut() { if let w = mainWeb, keyWin === mainWin { w.pageZoom = max(w.pageZoom - 0.1, 0.6) } }
    @objc func zoomReset() { if keyWin === mainWin { mainWeb?.pageZoom = 1 } }

    // ---- 全局快捷键（Carbon，不需要辅助功能权限）----
    // 每个动作一个编号（hotkeyActions 里的顺序 + 1）；按下时按编号分派。
    // 注册结果写进 .cache/快捷键状态.json（ok / taken 被别的程序占了 / bad 看不懂 / off 没设），设置页读它告诉你哪个没生效
    func registerHotkey() {
        for h in hotRefs { UnregisterEventHotKey(h) }
        hotRefs = []
        hotkeyOK = false
        if !hotHandlerInstalled {
            var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            InstallEventHandler(GetApplicationEventTarget(), { _, ev, _ in
                var hid = EventHotKeyID()
                let st = GetEventParameter(ev, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &hid)
                let n = st == noErr ? Int(hid.id) : 1
                DispatchQueue.main.async { theApp.hotkeyPressed(n >= 1 && n <= hotkeyActions.count ? hotkeyActions[n - 1] : "capture") }
                return noErr
            }, 1, &spec, nil, nil)
            hotHandlerInstalled = true
        }
        var status: [String: String] = [:]
        for (i, act) in hotkeyActions.enumerated() {
            let spec = conf.hotkeys[act] ?? ""
            if spec.isEmpty { status[act] = "off"; continue }
            guard let (key, mods) = parseHotkey(spec) else { status[act] = "bad"; note("看不懂快捷键 \(act)=\(spec)"); continue }
            var ref: EventHotKeyRef?
            let id = EventHotKeyID(signature: OSType(0x4454_4E47), id: UInt32(i + 1))
            let st = RegisterEventHotKey(key, mods, id, GetApplicationEventTarget(), 0, &ref)
            if st == noErr, let ref { hotRefs.append(ref); status[act] = "ok" } else { status[act] = "taken" }
            note(st == noErr ? "快捷键 \(act)=\(spec) 注册好了" : "快捷键 \(act)=\(spec) 注册不上（\(st)），可能被别的程序占了")
        }
        hotkeyOK = status["capture"] == "ok"
        if let d = try? JSONSerialization.data(withJSONObject: status) { try? d.write(to: cacheDir.appendingPathComponent("快捷键状态.json")) }
    }

    func hotkeyPressed(_ act: String) {
        note("按了快捷键：\(act)")
        switch act {
        case "float":
            if let nf = nativeFloat, nf.isVisible, nf.view.mode == .card { closePanel(giveBack: true) } else { openPanel() }
        case "main": openMain("overview")
        case "search": openMain("search")
        default: openCapture()
        }
    }

    // ---- 自测钩子：kill -USR1 相当于点一下图标，kill -USR2 相当于按一次速记快捷键。----
    // USR1 之前在 ~/谛听/.cache/壳.cmd 里写一行命令，就改成执行那条命令（执行完文件删掉）。
    func installSignals() {
        for sig in [SIGUSR1, SIGUSR2] {
            signal(sig, SIG_IGN)
            let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            src.setEventHandler { [weak self] in
                guard let self = self else { return }
                let cmdFile = cacheDir.appendingPathComponent("壳.cmd")
                if sig == SIGUSR1, let c = try? String(contentsOf: cmdFile, encoding: .utf8) {
                    try? FileManager.default.removeItem(at: cmdFile)
                    self.debug(c.trimmingCharacters(in: .whitespacesAndNewlines))
                } else if sig == SIGUSR1 { self.openPanel(startAsBar: false) } else { self.openCapture() }
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self] in
                    guard let self = self else { return }
                    self.note("信号 \(sig)：悬浮窗\(self.panelShown ? "开着" : "关着")，速记\(self.capWin?.isVisible == true ? "开着" : "关着")，主窗口\(self.mainWin?.isVisible == true ? "开着" : "关着")，键盘在\(self.keyName())，\(NSApp.isActive ? "谛听在最前" : "谛听不在最前")")
                }
            }
            src.resume()
            sigSources.append(src)
        }
        // 被 kill / 关机 / 终端 Ctrl-C 结束时，也走正常退出，把自己拉起的服务一起停掉
        for sig in [SIGTERM, SIGINT, SIGHUP] {
            signal(sig, SIG_IGN)
            let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            src.setEventHandler { NSApp.terminate(nil) }
            src.resume()
            sigSources.append(src)
        }
    }

    func keyName() -> String {
        if let nf = nativeFloat, nf.isVisible, nf.panel.isKeyWindow { return "悬浮窗" }
        if let c = capWin, c.isVisible, c.isKeyWindow { return "速记" }
        if let m = mainWin, m.isVisible, m.isKeyWindow { return "主窗口" }
        return "别处"
    }
    // 自测时屏幕可能锁着，谁也拿不到键盘；这时退一步，拿开着的那个窗口当目标
    var testing = false
    var keyWin: NSWindow? {
        let all: [NSWindow] = [capWin, nativeFloat?.panel, mainWin].compactMap { $0 }
        return all.first(where: { $0.isVisible && $0.isKeyWindow }) ?? (testing ? all.first(where: { $0.isVisible }) : nil)
    }

    func debug(_ cmd: String) {
        note("自测命令 \(cmd)")
        testing = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.testing = false }
        let parts = cmd.split(separator: ":", maxSplits: 1).map(String.init)
        let arg = parts.count > 1 ? parts[1] : ""
        let shots = cacheDir.appendingPathComponent("壳截图")
        try? FileManager.default.createDirectory(at: shots, withIntermediateDirectories: true)
        switch parts.first ?? "" {
        case "main": openMain(arg.isEmpty ? "overview" : arg)
        case "panel": openPanel()
        case "pin": togglePin()
        case "focus": toggleFocus()
        case "snapat":   // 模拟钉住后拖到 x,y（左下角坐标）松手：挪过去再走吸角
            let v = arg.split(separator: ",").compactMap { Double($0) }
            if v.count == 2, let nf = nativeFloat, nf.isVisible { nf.panel.setFrameOrigin(NSPoint(x: v[0], y: v[1])); nf.snap() }
        case "closemain": mainWin?.performClose(nil)
        case "axguide": showAxGuide()
        case "axshot":  // 把辅助功能引导窗存成图片
            if let v = axGuide.win?.contentView, let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) {
                v.cacheDisplay(in: v.bounds, to: rep)
                try? rep.representation(using: .png, properties: [:])?.write(to: shots.appendingPathComponent("辅助功能引导.png")); note("存了 辅助功能引导.png")
            } else { note("引导窗没开") }
        case "pause": pause(until: Date().addingTimeInterval((Double(arg) ?? 60) * 60))
        case "resume": resume()
        case "esc":   // 给当前拿着键盘的小窗送一个真的 Esc 按键事件
            if let k = keyWin ?? (capWin?.isVisible == true ? capWin : nativeFloat?.isVisible == true ? nativeFloat?.panel : nil), let e = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: k.windowNumber, context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: UInt16(kVK_Escape)) { k.sendEvent(e) } else { note("没有窗口拿着键盘") }
        case "key":   // 走主菜单的快捷键，比如 key:w 就是 ⌘W
            if let ch = arg.first, let k = keyWin ?? NSApp.windows.first(where: { $0.isVisible && ($0 === mainWin || $0 === capWin) }), let e = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command, timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: k.windowNumber, context: nil, characters: String(ch), charactersIgnoringModifiers: String(ch), isARepeat: false, keyCode: 0) {
                note("⌘\(ch) \(NSApp.mainMenu?.performKeyEquivalent(with: e) == true ? "有菜单项接了" : "没人接")")
            } else { note("没有窗口拿着键盘") }
        case "js":    // 在拿着键盘的网页里跑一句脚本，结果记进日志
            frontWeb?.evaluateJavaScript(arg) { [weak self] r, e in self?.note("js → \(r.map { "\($0)" } ?? "空")\(e.map { " 错：\($0.localizedDescription)" } ?? "")") }
        case "menu":
            func dump(_ m: NSMenu, _ pre: String) { for i in m.items { note(pre + (i.isSeparatorItem ? "────" : "\(i.title)\(i.keyEquivalent.isEmpty ? "" : "  [\(i.keyEquivalentModifierMask.contains(.option) ? "⌥" : "")\(i.keyEquivalentModifierMask.contains(.shift) ? "⇧" : "")⌘\(i.keyEquivalent)]")\(i.isEnabled ? "" : "（灰）")\(i.isAlternate ? "（按住⌥）" : "")")); if let s = i.submenu { dump(s, pre + "    ") } } }
            note("右键菜单："); dump(statusMenu(), "  ")
            note("主菜单："); if let mm = NSApp.mainMenu { dump(mm, "  ") }
        case "state":
            let d = display()
            note("图标：\(d.state) “\(d.text)” \(darkBar ? "深色" : "浅色")菜单栏 \(iconFrameText())｜\(d.tip)｜服务\(up ? "通" : "不通")，\(server?.isRunning == true ? "是自己拉起来的 pid \(server!.processIdentifier)" : "不是自己拉起来的")｜屏幕 \(NSScreen.screens.map { "\(Int($0.frame.width))×\(Int($0.frame.height))@\(Int($0.frame.minX)),\(Int($0.frame.minY))" }.joined(separator: " "))")
            for w in NSApp.windows where w.isVisible && w.frame.width > 60 { note("  窗口 \(w === nativeFloat?.panel ? "悬浮窗" : w === capWin ? "速记" : w === mainWin ? "主窗口“\(w.title)”" : w.className) \(Int(w.frame.minX)),\(Int(w.frame.minY)) \(Int(w.frame.width))×\(Int(w.frame.height)) 层级 \(w.level.rawValue)\(w.isKeyWindow ? " 拿着键盘" : "")") }
        case "shot":  // 把图标的各种样子和开着的网页窗口存成图片，放在 ~/谛听/.cache/壳截图/
            for dark in [false, true] {
                for (s, t) in [("idle", "0"), ("wait", "2"), ("over", "4"), ("p0", "1 !"), ("idle", "暂停"), ("idle", "没连上"), ("idle", "…")] {
                    writePNG(onBar(statusImage(state: s, text: t, dark: dark), dark: dark), to: shots.appendingPathComponent("图标-\(dark ? "深" : "浅")-\(s)-\(t.replacingOccurrences(of: " ", with: "")).png"), scale: 4)
                }
            }
            if let img = item.button?.image { writePNG(img, to: shots.appendingPathComponent("图标-现在.png"), scale: 4) }
            for (n, w) in [("速记", capWeb), ("主窗口", mainWeb)] {
                guard let w = w, w.window?.isVisible == true else { continue }
                w.takeSnapshot(with: nil) { [weak self] img, err in
                    if let img = img { writePNG(img, to: shots.appendingPathComponent("\(n).png")); self?.note("存了 \(n).png \(Int(img.size.width))×\(Int(img.size.height))") } else { self?.note("\(n) 截不了：\(err?.localizedDescription ?? "")") }
                }
            }
        case "break":   // 久坐：break:show / break:ask / break:go / break:skip / break:sit:分钟 / break:shot:名字 / break:close / break:state
            let a = arg.split(separator: ":", maxSplits: 1).map(String.init)
            switch a.first ?? "state" {
            case "show": breakGuard.restNow()
            case "ask": breakGuard.ask.show(away: 8 * 60)
            case "go": breakGuard.overlay.debugGo()
            case "skip": breakGuard.overlay.debugSkip()
            case "close": breakGuard.overlay.dismiss(); breakGuard.ask.hide()
            case "sit": breakGuard.debugSit(minutes: Double(a.count > 1 ? a[1] : "") ?? 50)
            case "shot":
                let n = a.count > 1 ? a[1] : "久坐"
                let ok1 = breakGuard.overlay.snapshot(to: shots.appendingPathComponent("\(n)-满屏.png"))
                let ok2 = breakGuard.ask.snapshot(to: shots.appendingPathComponent("\(n)-气泡.png"))
                note("久坐截图：满屏\(ok1 ? "存了" : "没开")，气泡\(ok2 ? "存了" : "没开")")
            default: break
            }
            note(breakGuard.debugState())
        case "nf":    // 悬浮窗：nf:list / nf:card / nf:cap / nf:row:2 / nf:next / nf:key:e / nf:shot:名字 / nf:dump
            guard let nf = nativeFloat, nf.isVisible else { note("悬浮窗没开"); break }
            nf.debug(arg, shots: shots)
        default: note("不认识的自测命令")
        }
    }
}

// 已经有一个在跑就不起第二个：叫先来的那个把主窗口拿出来，自己退出
let others = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).filter { $0.processIdentifier != getpid() && !$0.isTerminated }
let mine = NSRunningApplication.current.launchDate ?? Date()
if others.contains(where: { o in
    let d = o.launchDate ?? .distantPast
    return d < mine || (d == mine && o.processIdentifier < getpid())
}) {
    DistributedNotificationCenter.default().postNotificationName(reopenNote, object: nil, userInfo: nil, deliverImmediately: true)
    exit(0)
}

let app = NSApplication.shared
theApp = AppDelegate()
app.delegate = theApp
app.setActivationPolicy(.accessory)
app.run()
