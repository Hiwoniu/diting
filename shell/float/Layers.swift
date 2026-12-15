// 动效工具 + 基础图层：文字层、图标层、可交互层。
import AppKit
import QuartzCore
import ImageIO

// MARK: - 动效

enum Motion {
    /// 一条弹簧管所有「变形」：外框尺寸/圆角、共享元素位置/缩放、底栏位移。
    /// 质量 1、刚度 320、阻尼 33（阻尼比 ≈ 0.92，响应 ≈ 0.35s）：比原型的 600/44 慢一档，
    /// 跟网页 0.44s 的 cubic-bezier(.22,.9,.24,1) 观感接近，几乎不过冲。
    static var stiffness: CGFloat = 320
    static var damping: CGFloat = 33
    static var mass: CGFloat = 1
    /// 网页里淡入淡出用的两条缓动（morph 对齐 tokens.json cubic-bezier(0.22, 1, 0.36, 1)）
    static let morph = DS.MotionSpec.curve
    static let ease = CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.2, 1)
    static let springy = CAMediaTimingFunction(controlPoints: 0.34, 1.35, 0.5, 1)

    static func springAnim(_ key: String) -> CASpringAnimation {
        let a = CASpringAnimation(keyPath: key)
        a.mass = mass; a.stiffness = stiffness; a.damping = damping
        a.duration = a.settlingDuration
        return a
    }
}

/// 所有改动都包在一个关掉隐式动画的事务里；显式加的动画不受影响。
/// 同一个事务里加的动画共享同一个开始时间，所以外框、毛玻璃、内容一定同步。
func tx(_ body: () -> Void) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    body()
    CATransaction.commit()
}

private var springSeq = 0

extension CALayer {
    /// 叠加式弹簧：模型值直接改成终点，再叠一条「旧值-新值 → 0」的增量动画。
    /// 动画中途再改目标时，旧的增量还在继续跑、新的增量从 0 速度起步，
    /// 叠加后的呈现值和速度都是连续的——等于从 presentationLayer 的当前值和速度接着走。
    func addSpring(_ key: String, _ delta: CGFloat) {
        guard !DS.reduceMotion, abs(delta) > 0.01 else { return }
        let a = Motion.springAnim(key)
        a.fromValue = delta; a.toValue = 0; a.isAdditive = true
        springSeq += 1
        add(a, forKey: "sp\(springSeq)")
    }

    /// 弹簧移动到目标 frame（父层坐标）。size=false 时尺寸直接跳（文字层用，避免拉伸）
    func spring(frame f: CGRect, animated: Bool, size: Bool = true) {
        let op = position, ob = bounds.size
        let np = CGPoint(x: f.minX + f.width * anchorPoint.x, y: f.minY + f.height * anchorPoint.y)
        bounds = CGRect(origin: bounds.origin, size: f.size)
        position = np
        guard animated && !DS.reduceMotion else { return }
        if size {
            addSpring("bounds.size.width", ob.width - f.width)
            addSpring("bounds.size.height", ob.height - f.height)
            addSpring("position.x", op.x - np.x)
            addSpring("position.y", op.y - np.y)
        } else {
            // 尺寸跳变时，按左上角对齐计算位移，避免文字层因为宽度变化被拽偏
            let oldTL = CGPoint(x: op.x - ob.width * anchorPoint.x, y: op.y - ob.height * anchorPoint.y)
            addSpring("position.x", oldTL.x - f.minX)
            addSpring("position.y", oldTL.y - f.minY)
        }
    }

    func spring(origin o: CGPoint, animated: Bool) {
        spring(frame: CGRect(origin: o, size: bounds.size), animated: animated, size: false)
    }

    func spring(radius r: CGFloat, animated: Bool) {
        let o = cornerRadius
        cornerRadius = r
        if animated { addSpring("cornerRadius", o - r) }
    }

    /// 从当前呈现值淡到目标透明度（可打断：起点永远取 presentationLayer）
    func fade(_ to: Float, _ dur: Double, delay: Double = 0, timing: CAMediaTimingFunction = Motion.ease) {
        let from = (animation(forKey: "fade") != nil ? presentation()?.opacity : nil) ?? opacity
        removeAnimation(forKey: "fade")
        opacity = to
        guard !DS.reduceMotion, abs(from - to) > 0.001, dur > 0 else { return }
        let a = CABasicAnimation(keyPath: "opacity")
        a.fromValue = from; a.toValue = to
        a.duration = dur; a.timingFunction = timing
        if delay > 0 { a.beginTime = CACurrentMediaTime() + delay; a.fillMode = .backwards }
        add(a, forKey: "fade")
    }

    /// 叠加一段位移（从 offset 回到 0），用于淡入时的「轻轻滑进来」
    func slide(dx: CGFloat = 0, dy: CGFloat = 0, _ dur: Double, delay: Double = 0, timing: CAMediaTimingFunction = Motion.morph) {
        guard !DS.reduceMotion else { return }
        for (k, v) in [("transform.translation.x", dx), ("transform.translation.y", dy)] where v != 0 {
            let a = CABasicAnimation(keyPath: k)
            a.fromValue = v; a.toValue = 0; a.isAdditive = true
            a.duration = dur; a.timingFunction = timing
            if delay > 0 { a.beginTime = CACurrentMediaTime() + delay; a.fillMode = .backwards }
            springSeq += 1
            add(a, forKey: "sl\(springSeq)")
        }
    }

    /// 离场位移：从 0 到 offset 并停在那里
    func slideOut(dx: CGFloat = 0, dy: CGFloat = 0, scale: CGFloat = 1, _ dur: Double) {
        var t = CATransform3DMakeTranslation(dx, dy, 0)
        if scale != 1 { t = CATransform3DScale(t, scale, scale, 1) }
        transform = t
        guard !DS.reduceMotion else { return }
        let a = CABasicAnimation(keyPath: "transform")
        a.fromValue = CATransform3DIdentity; a.toValue = t
        a.duration = dur; a.timingFunction = Motion.ease
        add(a, forKey: "out")
    }

    /// 按压下沉 / 回弹（从当前呈现缩放接着走；reduceMotion 时锁死 1.0）
    func pressScale(_ s: CGFloat) {
        if DS.reduceMotion {
            removeAnimation(forKey: "press")
            transform = CATransform3DIdentity
            return
        }
        let from = (presentation()?.value(forKeyPath: "transform.scale") as? CGFloat) ?? 1
        let a = CASpringAnimation(keyPath: "transform.scale")
        a.mass = 1; a.stiffness = 900; a.damping = 32
        a.fromValue = from; a.toValue = s
        a.duration = a.settlingDuration
        transform = CATransform3DMakeScale(s, s, 1)
        add(a, forKey: "press")
    }
}

/// 一个跟踪自己速度的标量弹簧（用于缩放这类不方便叠加的属性）：
/// 重新设目标时，用解析解算出此刻的值和速度，新动画从这里接着走。
struct ScalarSpring {
    var from: CGFloat = 1, to: CGFloat = 1, v0: CGFloat = 0, t0: CFTimeInterval = 0

    func state(at t: CFTimeInterval) -> (x: CGFloat, v: CGFloat) {
        let k = Motion.stiffness, c = Motion.damping, m = Motion.mass
        let w0 = sqrt(k / m), z = c / (2 * sqrt(k * m))
        let dt = CGFloat(max(0, t - t0))
        let x0 = from - to                // 相对终点的位移
        let vv = v0                        // 实际速度（值/秒）
        if z < 1 {
            let wd = w0 * sqrt(1 - z * z)
            let e = exp(-z * w0 * dt)
            let A = x0, B = (z * w0 * x0 + vv) / wd
            let x = e * (A * cos(wd * dt) + B * sin(wd * dt))
            let v = e * ((-z * w0) * (A * cos(wd * dt) + B * sin(wd * dt)) + (-A * wd * sin(wd * dt) + B * wd * cos(wd * dt)))
            return (to + x, v)
        } else {
            let e = exp(-w0 * dt)
            let x = (x0 + (vv + w0 * x0) * dt) * e
            let v = ((vv + w0 * x0) - w0 * (x0 + (vv + w0 * x0) * dt)) * e
            return (to + x, v)
        }
    }

    /// 把 layer 的 keyPath 弹到 target；返回新的状态
    mutating func go(_ layer: CALayer, _ key: String, to target: CGFloat, animated: Bool, set: (CGFloat) -> Void) {
        let anim = animated && !DS.reduceMotion
        let now = CACurrentMediaTime()
        let (x, v) = anim ? state(at: now) : (target, 0)
        from = x; to = target; v0 = v; t0 = now
        set(target)
        layer.removeAnimation(forKey: "ss." + key)
        guard anim, abs(x - target) > 0.0005 else { return }
        let a = Motion.springAnim(key)
        a.fromValue = x; a.toValue = target
        a.initialVelocity = v / (target - x)   // CA 的初速度按「全程距离/秒」归一化
        a.duration = a.settlingDuration
        layer.add(a, forKey: "ss." + key)
    }
}

// MARK: - 基础图层

/// 默认不带隐式动画的层
class L: CALayer {
    override init() { super.init(); contentsScale = Theme.scale }
    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError() }
    override func action(forKey event: String) -> CAAction? { NSNull() }
}

/// 文字层：自己用 AppKit 画，测量和渲染走同一套排版，行高按 CSS 的「半行距」居中。
final class TextLayer: L {
    private(set) var attr: NSAttributedString?
    private(set) var size: CGSize = .zero
    var lines = 1

    override init() { super.init(); needsDisplayOnBoundsChange = true; contentsGravity = .topLeft }
    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError() }

    /// 设文字并返回自然尺寸（单行：宽=文字宽但不超过 maxW；多行：宽=maxW）
    /// glassShadow：漂浮在清透玻璃上的文字附加极轻投影以保护可读性（liquid-glass.md §2.5）
    @discardableResult
    func set(_ s: String, _ font: NSFont, _ color: CGColor, lh: CGFloat, maxW: CGFloat = 10000,
             lines: Int = 1, align: NSTextAlignment = .left, glassShadow: Bool = false) -> CGSize {
        self.lines = lines
        let natural = font.ascender - font.descender
        let ps = NSMutableParagraphStyle()
        ps.minimumLineHeight = lh; ps.maximumLineHeight = lh
        ps.alignment = align
        ps.lineBreakMode = lines == 1 ? .byTruncatingTail : .byWordWrapping
        var attrs: [NSAttributedString.Key: Any] = [
            .font: font, .foregroundColor: NSColor(cgColor: color) ?? .labelColor,
            .paragraphStyle: ps, .baselineOffset: (lh - natural) / 2,
        ]
        if (glassShadow && Theme.activeLiquid) || Self.autoShadow(color) {
            let sh = NSShadow()
            sh.shadowColor = Theme.dark ? NSColor(white: 0, alpha: 0.32) : NSColor(white: 1, alpha: 0.45)
            sh.shadowBlurRadius = 2
            sh.shadowOffset = NSSize(width: 0, height: -0.5)
            attrs[.shadow] = sh
        }
        let a = NSAttributedString(string: s, attributes: attrs)
        attr = a
        let w: CGFloat, h: CGFloat
        if lines == 1 {
            let r = a.boundingRect(with: CGSize(width: 10000, height: lh * 2), options: [.usesLineFragmentOrigin])
            w = min(ceil(r.width), maxW); h = lh
        } else {
            let r = a.boundingRect(with: CGSize(width: maxW, height: 10000), options: [.usesLineFragmentOrigin])
            let n = max(1, min(lines, Int((r.height / lh).rounded())))
            w = maxW; h = CGFloat(n) * lh
        }
        size = CGSize(width: w, height: h)
        bounds = CGRect(origin: .zero, size: size)
        setNeedsDisplay()
        return size
    }

    /// liquid-glass.md §2.5：直接浮在清透玻璃 / 彩色主题图上的字自动加极轻投影。
    /// 只给「与底色反差方向一致」的字加（暗色主题的浅字、浅色主题的深字），白底主按钮上的深字不加；降低透明度时归零。
    static func autoShadow(_ color: CGColor) -> Bool {
        guard (Theme.activeLiquid || Theme.current.hasImage), !DS.reduceTransparency,
              let c = color.converted(to: CGColorSpace(name: CGColorSpace.sRGB)!, intent: .defaultIntent, options: nil),
              let k = c.components, k.count >= 3 else { return false }
        let lum = 0.2126 * k[0] + 0.7152 * k[1] + 0.0722 * k[2]
        return Theme.dark ? lum > 0.5 : lum < 0.5
    }

    override func draw(in ctx: CGContext) {
        guard let a = attr else { return }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: contentsAreFlipped())
        let opts: NSString.DrawingOptions = lines == 1 ? [.usesLineFragmentOrigin, .truncatesLastVisibleLine]
                                                       : [.usesLineFragmentOrigin, .truncatesLastVisibleLine]
        a.draw(with: bounds, options: opts)
        NSGraphicsContext.restoreGraphicsState()
    }
}

/// 线条图标（16×16 的 SVG 坐标）
final class Icon: CAShapeLayer {
    override init() { super.init(); contentsScale = Theme.scale; fillColor = nil; lineCap = .round; lineJoin = .round }
    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError() }
    override func action(forKey event: String) -> CAAction? { NSNull() }

    func set(_ path: CGPath, size: CGFloat, stroke: CGFloat, color: CGColor, fill: Bool = false, view: CGFloat = 16) {
        let s = size / view
        var t = CGAffineTransform(scaleX: s, y: s)
        self.path = path.copy(using: &t)
        bounds = CGRect(x: 0, y: 0, width: size, height: size)
        lineWidth = stroke * s
        strokeColor = color
        fillColor = fill ? color : nil
    }
}

enum P {
    static func lines(_ pts: [CGFloat]...) -> CGPath {
        let p = CGMutablePath()
        for seg in pts {
            p.move(to: CGPoint(x: seg[0], y: seg[1]))
            var i = 2
            while i + 1 < seg.count { p.addLine(to: CGPoint(x: seg[i], y: seg[i + 1])); i += 2 }
        }
        return p
    }
    static let list = lines([3, 4, 13, 4], [3, 8, 13, 8], [3, 12, 13, 12])
    static let unlist: CGPath = {
        let p = CGMutablePath()
        p.addRoundedRect(in: CGRect(x: 3, y: 4, width: 10, height: 6), cornerWidth: 1.5, cornerHeight: 1.5)
        p.move(to: CGPoint(x: 4.5, y: 12.5)); p.addLine(to: CGPoint(x: 11.5, y: 12.5))
        return p
    }()
    static let pin: CGPath = {
        let pts: [CGFloat] = [10, 2, 14, 6, 11.5, 7.2, 9, 10.7, 9.6, 13.5, 8.5, 14.6, 5.5, 11.6, 3, 14, 2.1, 13.1,
                              4.5, 10.5, 1.5, 7.5, 2.6, 6.4, 5.4, 7.0, 8.8, 4.5]
        let p = CGMutablePath()
        p.move(to: CGPoint(x: pts[0], y: pts[1]))
        var i = 2
        while i < pts.count { p.addLine(to: CGPoint(x: pts[i], y: pts[i + 1])); i += 2 }
        p.closeSubpath()
        return p
    }()
    static let up = lines([4, 10, 8, 6, 12, 10])
    static let go = lines([6, 3, 13, 3, 13, 10], [13, 3, 5, 11])
    static let check = lines([3, 8.5, 6, 11.5, 13, 4.5])
    static let down = lines([4, 6, 8, 10, 12, 6])
    static let prev = lines([10, 4, 6, 8, 10, 12])
    static let next = lines([6, 4, 10, 8, 6, 12])
    static let clock: CGPath = {
        let p = CGMutablePath()
        p.addEllipse(in: CGRect(x: 2.5, y: 2.5, width: 11, height: 11))
        p.move(to: CGPoint(x: 8, y: 5)); p.addLine(to: CGPoint(x: 8, y: 8.2)); p.addLine(to: CGPoint(x: 10, y: 9.5))
        return p
    }()
    static let search: CGPath = {
        let p = CGMutablePath()
        p.addEllipse(in: CGRect(x: 2.5, y: 2.5, width: 9, height: 9))
        p.move(to: CGPoint(x: 10.3, y: 10.3)); p.addLine(to: CGPoint(x: 13.5, y: 13.5))
        return p
    }()
    /// 24×24 的大对勾（处理完）
    static let bigCheck = lines([5, 12.5, 9.5, 17, 19, 7.5])
}

/// 可交互的层：点击、悬停、按压下沉
class Hot: L {
    nonisolated(unsafe) static let all = NSHashTable<Hot>.weakObjects()
    var onClick: (() -> Void)?
    var onHover: ((Bool) -> Void)?
    /// 按下时缩放到多少（1 = 不下沉）
    var press: CGFloat = 0.95
    /// 只在这个层的可见范围内响应（列表行用）
    weak var clip: CALayer?
    var hovering = false

    override init() { super.init(); Hot.all.add(self) }
    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError() }

    /// 自己和所有祖先都可见，且挂在树上
    var live: Bool {
        var l: CALayer? = self
        while let c = l {
            if c.isHidden || c.opacity < 0.05 { return false }
            if c.name == "root" { return true }
            l = c.superlayer
        }
        return false
    }
}

// MARK: - 小部件

func circle(_ d: CGFloat, _ color: CGColor) -> L {
    let l = L()
    l.bounds = CGRect(x: 0, y: 0, width: d, height: d)
    l.cornerRadius = d / 2
    l.backgroundColor = color
    return l
}

/// 优先级图标（三根柱 / P0 红块）
/// auto：自动算出的档位，亮的格子画成淡色空心，和手动定的实心区分开
func priIcon(_ p: Int, size: CGFloat = 14, auto: Bool = false) -> L {
    let box = L()
    box.bounds = CGRect(x: 0, y: 0, width: size, height: size)
    let s = size / 16
    if p == 0 {
        let bg = CAShapeLayer()
        bg.path = CGPath(roundedRect: CGRect(x: 1 * s, y: 1 * s, width: 14 * s, height: 14 * s), cornerWidth: 4 * s, cornerHeight: 4 * s, transform: nil)
        bg.fillColor = C.p0
        box.addSublayer(bg)
        for r in [CGRect(x: 7.1, y: 4, width: 1.8, height: 5.2), CGRect(x: 7.1, y: 10.4, width: 1.8, height: 1.8)] {
            let b = CAShapeLayer()
            b.path = CGPath(roundedRect: CGRect(x: r.minX * s, y: r.minY * s, width: r.width * s, height: r.height * s), cornerWidth: 0.9 * s, cornerHeight: 0.9 * s, transform: nil)
            b.fillColor = C.white
            box.addSublayer(b)
        }
        return box
    }
    let n = [1: 3, 2: 2, 3: 1][p] ?? 0
    for i in 0..<3 {
        let r = CAShapeLayer()
        let fi = CGFloat(i)
        r.path = CGPath(roundedRect: CGRect(x: (2 + fi * 4.5) * s, y: (11 - fi * 3.5) * s, width: 3 * s, height: (3 + fi * 3.5) * s), cornerWidth: 1 * s, cornerHeight: 1 * s, transform: nil)
        if i < n && auto {
            r.fillColor = C.tx2.copy(alpha: (C.tx2.alpha) * 0.28)
            r.strokeColor = C.tx2
            r.lineWidth = 0.9 * s
        } else {
            r.fillColor = i < n ? C.tx2 : C.tx4
        }
        box.addSublayer(r)
    }
    return box
}

/// 来源小方块：本机装了对应应用就画它的真实图标，否则是带字母的色块
func srcDot(_ src: String, size: CGFloat = 13) -> L {
    let (hex, ch) = srcStyle(src)
    let l = L()
    l.bounds = CGRect(x: 0, y: 0, width: size, height: size)
    l.cornerRadius = size * 3.5 / 13
    l.backgroundColor = rgb(hex)
    let t = TextLayer()
    t.set(ch, F.s(size * 8 / 13, .semibold), C.white, lh: size, align: .center)
    t.frame = CGRect(x: 0, y: 0, width: size, height: size)
    l.addSublayer(t)
    if src != "待办" && !src.isEmpty { AppIcons.shared.apply(src, to: l) }
    return l
}

/// 来源的真实应用图标。图从服务的 /api/appicon 取（服务按应用的 Info.plist 修改时间缓存，应用一更新就重画），
/// 这里在内存里留 10 分钟，过期了下次用到时再取一遍，所以应用更新后悬浮窗也会换成新图标。
final class AppIcons {
    static let shared = AppIcons()
    var base: () -> String = { "http://127.0.0.1:4517" }
    private struct Hit { let img: CGImage?; let at: Date }
    private var memo: [String: Hit] = [:]
    private var inflight: [String: [Weak]] = [:]
    private final class Weak { weak var l: CALayer?; init(_ l: CALayer) { self.l = l } }
    private let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 10
        c.connectionProxyDictionary = [:]
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: c)
    }()

    func apply(_ name: String, to l: CALayer) {
        let hit = memo[name]
        if let img = hit?.img { put(img, on: l) }
        if let hit, Date().timeIntervalSince(hit.at) < 600 { return }
        if inflight[name] != nil { inflight[name]?.append(Weak(l)); return }
        inflight[name] = [Weak(l)]
        var q = URLComponents(string: base() + "/api/appicon")
        q?.queryItems = [URLQueryItem(name: "name", value: name)]
        guard let u = q?.url else { inflight[name] = nil; return }
        var rq = URLRequest(url: u); rq.timeoutInterval = 10; rq.cachePolicy = .reloadIgnoringLocalCacheData
        session.dataTask(with: rq) { [weak self] d, r, _ in
            let ok = (r as? HTTPURLResponse)?.statusCode == 200
            let img: CGImage? = ok ? d.flatMap { data in
                guard let src = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
                return CGImageSourceCreateImageAtIndex(src, 0, nil)
            } : nil
            DispatchQueue.main.async {
                guard let s = self else { return }
                let waiting = s.inflight.removeValue(forKey: name) ?? []
                // 服务没起来这类取不到的情况，别把已有的图标冲掉，过一会儿再试
                if !ok && r == nil { if let old = s.memo[name] { s.memo[name] = Hit(img: old.img, at: Date().addingTimeInterval(-540)) }; return }
                s.memo[name] = Hit(img: img, at: Date())
                for w in waiting { if let l = w.l { if let img { s.put(img, on: l) } } }
            }
        }.resume()
    }

    private func put(_ img: CGImage, on l: CALayer) {
        l.contents = img
        l.contentsGravity = .resizeAspect
        l.backgroundColor = nil
        l.sublayers?.forEach { $0.isHidden = true }
    }
}

/// 键帽
func kbd(_ s: String) -> L {
    let k = L()
    let t = TextLayer()
    let sz = t.set(s, F.mono(10, .medium), C.tx3, lh: 12)
    k.bounds = CGRect(x: 0, y: 0, width: sz.width + 8 + 2, height: 12 + 4 + 3)
    k.cornerRadius = 4
    k.borderWidth = 1
    k.borderColor = C.kbdBorder
    k.backgroundColor = C.kbdBg
    // 底边加厚的那 1px
    let b = L(); b.backgroundColor = C.kbdBorder
    b.frame = CGRect(x: 3, y: k.bounds.height - 1.5, width: k.bounds.width - 6, height: 1)
    k.addSublayer(b)
    t.frame = CGRect(x: 5, y: 2.5, width: sz.width, height: 12)
    k.addSublayer(t)
    return k
}

/// 水平排一串层（垂直居中到 midY），返回总宽
@discardableResult
func hstack(_ parent: CALayer, _ ls: [(CALayer, CGFloat)], x: CGFloat, midY: CGFloat) -> CGFloat {
    var cx = x
    for (l, gapAfter) in ls {
        parent.addSublayer(l)
        let s = l.bounds.size
        l.frame = CGRect(x: cx, y: (midY - s.height / 2).rounded(.toNearestOrAwayFromZero), width: s.width, height: s.height)
        cx += s.width + gapAfter
    }
    return cx - x
}

func text(_ s: String, _ font: NSFont, _ color: CGColor, lh: CGFloat, maxW: CGFloat = 10000) -> TextLayer {
    let t = TextLayer()
    t.set(s, font, color, lh: lh, maxW: maxW)
    return t
}

/// 一圈一圈往外扩的脉冲点（底栏「在跑」）
func pulseDot(_ color: CGColor) -> L {
    let d = circle(6, color)
    let ring = L()
    ring.bounds = CGRect(x: 0, y: 0, width: 14, height: 14)
    ring.position = CGPoint(x: 3, y: 3)
    ring.cornerRadius = 7
    ring.borderWidth = 1.5
    ring.borderColor = color
    let g = CAAnimationGroup()
    let s = CABasicAnimation(keyPath: "transform.scale"); s.fromValue = 0.4; s.toValue = 1.5
    let o = CABasicAnimation(keyPath: "opacity"); o.fromValue = 0.9; o.toValue = 0
    g.animations = [s, o]; g.duration = 2; g.repeatCount = .infinity; g.timingFunction = Motion.ease
    ring.opacity = 0
    ring.add(g, forKey: "pulse")
    d.addSublayer(ring)
    return d
}
