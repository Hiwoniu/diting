// Liquid Glass Design Spec (tokens.json) 唯一数值真源与四态无障碍基础设施。
// 参考：https://github.com/Duoasa/Liquid-Glass-Design-Spec
// 所有原生窗口（悬浮窗、久坐提醒、回来气泡、速记小窗、引导窗）统一从此读取色板、圆角、控件高度、动效与降级策略。
import AppKit
import QuartzCore

enum DS {
    // MARK: - 无障碍与四态降级矩阵（liquid-glass.md §3）

    static var reduceTransparency: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency }
    static var reduceMotion: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
    static var increaseContrast: Bool { NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast }
    static var glassPrefDisabled: Bool { UserDefaults.standard.string(forKey: "diting.glass") == "blur" }

    /// 优先级 1：macOS 26+ ∧ 用户未关闭液态玻璃 ∧ !reduceTransparency
    static var useNativeLiquidGlass: Bool {
        if #available(macOS 26.0, *) {
            return !glassPrefDisabled && !reduceTransparency
        }
        return false
    }

    // MARK: - 颜色辅助

    static func rgba(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> CGColor {
        CGColor(srgbRed: r, green: g, blue: b, alpha: a)
    }

    static func white(_ a: CGFloat) -> CGColor { rgba(1, 1, 1, a) }
    static func black(_ a: CGFloat) -> CGColor { rgba(0, 0, 0, a) }

    static func hexCG(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
        rgba(CGFloat((hex >> 16) & 0xff) / 255,
             CGFloat((hex >> 8) & 0xff) / 255,
             CGFloat(hex & 0xff) / 255, a)
    }

    static func hexNS(_ hex: UInt32, _ a: CGFloat = 1) -> NSColor {
        NSColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255,
                green: CGFloat((hex >> 8) & 0xff) / 255,
                blue: CGFloat(hex & 0xff) / 255, alpha: a)
    }

    // MARK: - 1. 语义强调色（Luminous Pastels, tokens.json color.accent）

    enum Accent {
        static let blue = hexCG(0x5C94FA)
        static let blueNS = hexNS(0x5C94FA)
        static let emerald = hexCG(0x4CDB90)
        static let emeraldNS = hexNS(0x4CDB90)
        static let emeraldGlassTint = rgba(0.18, 0.86, 0.48, 0.40)
        static let emeraldSolidFallback = hexCG(0x29B86B)
        static let amber = hexCG(0xFABE52)
        static let amberNS = hexNS(0xFABE52)
        static let violet = hexCG(0xAD8FFF)
        static let violetNS = hexNS(0xAD8FFF)
        static let cyan = hexCG(0x52D1EB)
        static let coral = hexCG(0xFF7A75)
        static let coralNS = hexNS(0xFF7A75)
    }

    // MARK: - 2. 暗色表面层级（tokens.json color.darkSurface）

    enum DarkSurface {
        static var scrimTop: CGColor { rgba(0.062, 0.062, 0.062, reduceTransparency ? 0.98 : 0.84) }
        static var scrimBottom: CGColor { rgba(0.080, 0.080, 0.080, reduceTransparency ? 0.98 : 0.90) }
        static var insetCard: CGColor { black(reduceTransparency ? 0.40 : 0.22) }
        static var statusPill: CGColor { black(reduceTransparency ? 0.40 : 0.24) }
        static var segmentTrack: CGColor { black(reduceTransparency ? 0.44 : 0.28) }
        static var inputField: CGColor { black(reduceTransparency ? 0.50 : 0.36) }
        static var islandDarkCardFill: CGColor { rgba(0.06, 0.06, 0.06, reduceTransparency ? 0.96 : 0.64) }
    }

    // MARK: - 3. 暗色文字与描边（tokens.json color.darkInk & darkBorder）

    enum DarkInk {
        static let primary = white(0.96)
        static let secondary = white(0.62)
        static let tertiary = white(0.46)
        static let primaryNS = NSColor(white: 1, alpha: 0.96)
        static let secondaryNS = NSColor(white: 1, alpha: 0.62)
        static let tertiaryNS = NSColor(white: 1, alpha: 0.46)
        static let onPrimaryGlassButton = hexCG(0x0F0F0F)
        static let onPrimaryGlassButtonNS = hexNS(0x0F0F0F)
        static let onPrimaryGlassButtonDisabled = hexCG(0x424242)
    }

    enum DarkBorder {
        static var windowTopLit: [CGColor] {
            increaseContrast
                ? [white(0.44), white(0.20), white(0.04)]
                : [white(0.24), white(0.08), white(0.04)]
        }
        static var cardSubtle: CGColor { increaseContrast ? highContrastStroke : white(0.07) }
        static var hairlineDivider: CGColor { increaseContrast ? white(0.18) : white(0.07) }
        static let focusRing = white(0.38)
        static let highContrastStroke = white(0.30)
    }

    // MARK: - 4. 圆角与同心圆标尺（tokens.json radius）

    enum Radius {
        static let xs: CGFloat = 8
        static let sm: CGFloat = 10
        static let md: CGFloat = 12
        static let lg: CGFloat = 14
        static let xl: CGFloat = 16
        static let xl2: CGFloat = 22
        static let xl3: CGFloat = 24
        static let xl4: CGFloat = 26
        static let full: CGFloat = 9999

        /// 同心圆公式：R_inner = max(0, R_outer - inset)
        static func concentric(outer: CGFloat, inset: CGFloat) -> CGFloat {
            max(0, outer - inset)
        }
    }

    // MARK: - 5. 控件高度与间距（tokens.json size & space）

    enum Control {
        static let xs: CGFloat = 20
        static let sm: CGFloat = 28
        static let md: CGFloat = 36
        static let lg: CGFloat = 44
    }

    enum Space {
        static let s1: CGFloat = 4
        static let s2: CGFloat = 8
        static let s2_5: CGFloat = 10
        static let s3: CGFloat = 12
        static let s4: CGFloat = 16
        static let s5: CGFloat = 20
        static let s6: CGFloat = 24
        static let s8: CGFloat = 32
    }

    // MARK: - 6. 玻璃按钮白染透明度（tokens.json glass）

    enum GlassTint {
        static let primaryRest: CGFloat = 0.92
        static let primaryHover: CGFloat = 0.98
        static let primaryPressed: CGFloat = 0.80
        static let primaryDisabled: CGFloat = 0.38

        static let secondaryRest: CGFloat = 0.06
        static let secondaryHover: CGFloat = 0.12
        static let secondaryPressed: CGFloat = 0.18
        static let secondaryDisabled: CGFloat = 0.03

        static let iconRest: CGFloat = 0.06
        static let iconHover: CGFloat = 0.12
        static let iconPressed: CGFloat = 0.18

        static let groupSpacing: CGFloat = 10
    }

    // MARK: - 7. 动效标尺（tokens.json motion）

    enum MotionSpec {
        static let hoverDuration: Double = 0.14
        static let hoverScale: CGFloat = 1.01
        static let pressDuration: Double = 0.09
        static let pressScale: CGFloat = 0.985

        static let iconHoverDuration: Double = 0.12
        static let iconHoverScale: CGFloat = 1.04
        static let iconPressDuration: Double = 0.08
        static let iconPressScale: CGFloat = 0.96

        static let disclosureDuration: Double = 0.24
        static let stageDuration: Double = 0.38
        static let curve = CAMediaTimingFunction(controlPoints: 0.22, 1.0, 0.36, 1.0)
        static let easeOut = CAMediaTimingFunction(name: .easeOut)
    }

    // MARK: - 8. 暗色微极光预设（tokens.json auroraPresets）

    enum AuroraPreset {
        case brandBlue, substageIndigo, activeEmerald, warningAmber

        var stops: (CGColor, CGColor, CGColor, CGColor) {
            switch self {
            case .brandBlue:
                return (rgba(0.15, 0.39, 0.92, 0.30), rgba(0.22, 0.74, 0.97, 0.22), rgba(0.31, 0.27, 0.90, 0.26), rgba(0.36, 0.58, 0.98, 0.15))
            case .substageIndigo:
                return (rgba(0.26, 0.22, 0.79, 0.30), rgba(0.51, 0.55, 0.97, 0.22), rgba(0.43, 0.16, 0.85, 0.26), rgba(0.36, 0.58, 0.98, 0.15))
            case .activeEmerald:
                return (rgba(0.02, 0.59, 0.41, 0.30), rgba(0.20, 0.83, 0.60, 0.22), rgba(0.01, 0.52, 0.78, 0.26), rgba(0.30, 0.86, 0.56, 0.15))
            case .warningAmber:
                return (rgba(0.76, 0.25, 0.05, 0.30), rgba(0.98, 0.57, 0.24, 0.22), rgba(0.75, 0.09, 0.36, 0.26), rgba(0.98, 0.75, 0.32, 0.15))
            }
        }
    }
}

// MARK: - 顶部受光外框层（0.75pt 纵向渐变描边，continuous 曲率）

final class TopLitBorderLayer: CAGradientLayer {
    private let ringMask = CAShapeLayer()
    var strokeWidth: CGFloat = 0.75 { didSet { updatePath() } }

    override init() {
        super.init()
        startPoint = CGPoint(x: 0.5, y: 0)
        endPoint = CGPoint(x: 0.5, y: 1)
        locations = [0, 0.45, 1]
        ringMask.fillColor = nil
        ringMask.strokeColor = DS.white(1)
        mask = ringMask
        applyPalette(dark: true)
    }
    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError() }

    override func action(forKey event: String) -> CAAction? { NSNull() }

    func applyPalette(dark: Bool) {
        if dark {
            colors = DS.DarkBorder.windowTopLit
        } else {
            colors = DS.increaseContrast
                ? [DS.rgba(0, 0, 0, 0.28), DS.rgba(0, 0, 0, 0.18), DS.rgba(0, 0, 0, 0.14)]
                : [DS.white(0.85), DS.rgba(0, 0, 0, 0.09), DS.rgba(0, 0, 0, 0.14)]
        }
    }

    func update(frame f: CGRect, radius r: CGFloat, animated: Bool = false) {
        self.frame = f
        self.cornerRadius = r
        self.cornerCurve = .continuous
        updatePath()
    }

    private func updatePath() {
        guard bounds.width > 1, bounds.height > 1 else { return }
        ringMask.frame = bounds
        ringMask.lineWidth = strokeWidth
        let inset = strokeWidth / 2
        let rect = bounds.insetBy(dx: inset, dy: inset)
        let rad = max(0, min(cornerRadius - inset, min(rect.width, rect.height) / 2))
        ringMask.path = CGPath(roundedRect: rect, cornerWidth: rad, cornerHeight: rad, transform: nil)
    }
}

// MARK: - Floating Aurora Shell 公共暗色微极光背板（components.md §8）

final class AuroraShellView: NSView {
    private let radius: CGFloat
    private let preset: DS.AuroraPreset
    private let scrimL = CAGradientLayer()
    private let auroraL = CAGradientLayer()
    private let radialL = CAGradientLayer()
    private let topLit = TopLitBorderLayer()

    init(frame: NSRect, radius: CGFloat = DS.Radius.xl2, preset: DS.AuroraPreset = .brandBlue) {
        self.radius = radius
        self.preset = preset
        super.init(frame: frame)
        wantsLayer = true
        layer?.cornerRadius = radius
        layer?.cornerCurve = .continuous
        layer?.masksToBounds = true
        setupLayers()
    }
    required init?(coder: NSCoder) { fatalError() }

    private func setupLayers() {
        // Layer 1: 窗体磨砂底座（macOS 26+ 用原生 NSGlassEffectView，旧系统用 hudWindow，降透明用实心）
        if DS.useNativeLiquidGlass, #available(macOS 26.0, *) {
            let g = NSGlassEffectView(frame: bounds)
            g.style = .clear
            g.cornerRadius = radius
            g.appearance = NSAppearance(named: .darkAqua)
            g.autoresizingMask = [.width, .height]
            addSubview(g)
        } else if !DS.reduceTransparency {
            let fx = NSVisualEffectView(frame: bounds)
            fx.material = .hudWindow
            fx.blendingMode = .behindWindow
            fx.state = .active
            fx.appearance = NSAppearance(named: .darkAqua)
            fx.autoresizingMask = [.width, .height]
            addSubview(fx)
        }

        // Layer 2: 暗色渐变底幕 + 暗色微极光 + 顶部居中径向光晕
        let overlay = NSView(frame: bounds)
        overlay.wantsLayer = true
        overlay.autoresizingMask = [.width, .height]
        let (s0, s1, s2, radCol) = preset.stops

        scrimL.colors = [DS.DarkSurface.scrimTop, DS.DarkSurface.scrimBottom]
        scrimL.startPoint = CGPoint(x: 0.5, y: 1)
        scrimL.endPoint = CGPoint(x: 0.5, y: 0)
        overlay.layer?.addSublayer(scrimL)

        auroraL.colors = [s0, s1, s2, DS.black(0)]
        auroraL.locations = [0, 0.32, 0.65, 1]
        auroraL.startPoint = CGPoint(x: 0.1, y: 1.0)
        auroraL.endPoint = CGPoint(x: 0.9, y: 0.15)
        overlay.layer?.addSublayer(auroraL)

        radialL.type = .radial
        radialL.colors = [radCol, DS.black(0)]
        radialL.startPoint = CGPoint(x: 0.5, y: 1.0)
        radialL.endPoint = CGPoint(x: 0.5, y: 0.15)
        overlay.layer?.addSublayer(radialL)

        topLit.applyPalette(dark: true)
        overlay.layer?.addSublayer(topLit)

        addSubview(overlay)
        layoutOverlay()
    }

    override func layout() {
        super.layout()
        layoutOverlay()
    }

    private func layoutOverlay() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        scrimL.frame = bounds
        auroraL.frame = bounds
        radialL.frame = bounds
        topLit.update(frame: bounds, radius: radius)
        CATransaction.commit()
    }
}
