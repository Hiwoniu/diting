// 悬浮窗本体：状态 + 布局 + 动效 + 交互。逻辑一一对应 float.html 里的 setMode / renderCard / openList / closeList ……
//
// 图层结构（窗口固定 440×620、透明，外框只是里面的一块）：
//   backRoot  : 叠层 st2、st1、阴影层 shadowL（实心底 + 投影，被毛玻璃盖住）
//   glassHost : NSVisualEffectView 铺满窗口，用 maskG 抠出外框形状
//   root      : contentL（用 maskC 抠出外框形状）[底色 tintL、胶囊 capG、卡片 cardG]、描边 borderL、绿点 dotG
// 外框形状 = shadowL / maskG / maskC / borderL 四个层，同一个事务里加同一组弹簧 → 尺寸、圆角、毛玻璃、内容永远同步。
import AppKit
import QuartzCore

let WIN_W: CGFloat = 660, WIN_H: CGFloat = 760
let SIDE_M: CGFloat = 50              // 外框贴的那一侧离窗口边多远（留给阴影）
let TOP_M: CGFloat = 30, BOT_M: CGFloat = 50
let CARD_W_DEFAULT: CGFloat = 340, CARD_W_MIN: CGFloat = 340, CARD_W_MAX: CGFloat = 560
let LIST_H_DEFAULT: CGFloat = 300, LIST_H_MIN: CGFloat = 260, LIST_H_MAX: CGFloat = 560
let CARD_EXTRA_H_MAX: CGFloat = 240
/// 可主动对角线拉大并记住的卡片宽度、单卡额外高度与列表最大高度（持久化在 UserDefaults）
var CARD_W: CGFloat = {
    let v = UserDefaults.standard.double(forKey: "diting.floatWidth")
    return v >= Double(CARD_W_MIN) ? min(CARD_W_MAX, CGFloat(v).rounded()) : CARD_W_DEFAULT
}()
var LIST_MAX_H: CGFloat = {
    let v = UserDefaults.standard.double(forKey: "diting.floatListMaxH")
    return v >= Double(LIST_H_MIN) ? min(LIST_H_MAX, CGFloat(v).rounded()) : LIST_H_DEFAULT
}()
var CARD_EXTRA_H: CGFloat = {
    let v = UserDefaults.standard.double(forKey: "diting.floatExtraH")
    return v > 0 ? min(CARD_EXTRA_H_MAX, CGFloat(v).rounded()) : 0
}()
let FOOT_H: CGFloat = 37.5
let PAGER_H: CGFloat = DS.Control.sm   // 翻页行：28pt 圆钮
let RUN_INSET: CGFloat = 6             // 「在跑/最近」内嵌卡离壳体左右边的距离
let BAR_W: CGFloat = 108, BAR_H: CGFloat = 6
let AUTO_HIDE_DELAY: Double = 3.5

enum Mode { case dot, cap, card, bar }
enum Status { case calm, wait, alert }
enum Dir { case prev, next, done, fade }

final class GlassHost: NSView { override var isFlipped: Bool { true } }

private final class DisplayLinkProxy: NSObject {
    weak var target: FloatView?
    init(_ target: FloatView) { self.target = target }
    @objc func tick() { target?.syncGlass() }
}

final class FloatView: NSView {
    weak var ctl: NativeFloat?
    let root = L()
    let backRoot: CALayer
    let glassHost: GlassHost

    // 外框（含液态彩色流动背景层、暗色微极光氛围层、0.75pt 顶部受光边与对角线缩放抓手）
    let shadowL = L(), maskG = L(), maskC = L(), borderL = L(), contentL = L(), tintL = L()
    let themeBgL = L(), auroraL = CAGradientLayer(), topLitL = TopLitBorderLayer(), gripL = CAShapeLayer()
    var st1 = Hot(), st2 = Hot()
    // 四种形态（点、胶囊、卡片、呼吸条）
    var capG = Hot(), cardG = L(), dotG = Hot(), barG = Hot(), barPill = L()
    // 胶囊
    var capDot = L(), capNum = Roll(), capSep = L(), capBold = TextLayer(), capTitle = TextLayer()
    var capW: CGFloat = 120
    // 卡片
    var hDot = L(), hNum = Roll(), hWord = TextLayer(), newchip = L()
    var listB = IconBtn(P.list), pinB = IconBtn(P.pin), minB = IconBtn(P.up)
    var body = Body()
    var listG = L(), scrollL = L(), listMask = CAGradientLayer()
    var rows: [String: Row] = [:]
    var actG = L(), btnGo = Btn(primary: true), btnDone = Btn(primary: false), btnSnz = Btn(primary: false)
    var snzClip = L(), chips: [Chip] = []
    var pagerG = L(), prevB = IconBtn(P.prev, size: 22), nextB = IconBtn(P.next, size: 22), pn = Hot(), pnT = TextLayer(), nx = Hot(), nxT = TextLayer()
    var hintG = L()
    var footG = L(), footRun = Hot(), runChev = Icon(), footRec = Hot(), recChev = Icon(), footSrch = Hot(), undoG = L(), undoT = TextLayer(), undoB = Hot(), autoline = L(), openMain = Hot()

    // 状态（与 web/panel.js 同名）
    var items: [FItem] = [], cur = 0, mode: Mode = .card
    var pinned = false, focusMode = false, snzOpen = false, listOpen = false
    var hist: [(FItem, Int)] = []
    var leaving = Set<String>(), seen: Set<String>? = nil, sig = ""
    var running = 0, amber = 0
    /// 底栏「在跑」点开的那一栏
    var runs: [RItem] = [], runOpen = false, runScrollY: CGFloat = 0
    /// 底栏抽屉摊开的是哪一栏：在跑的，还是最近动过的 10 条
    enum Drawer { case run, recent }
    var drawer: Drawer = .run, recents: [RItem] = []
    var shown: [RItem] { drawer == .run ? runs : recents }
    var runG = L(), runClip = L(), runScroll = L(), runMask = CAGradientLayer(), runRows: [String: RunRow] = [:]
    var snz: [Snz] = []
    /// 外框贴着窗口的哪个角：tr / tl / br / bl（钉住后跟着屏幕上吸附的角走）
    var corner = "tr"
    var right: Bool { !corner.hasSuffix("l") }
    var bottom: Bool { corner.hasPrefix("b") }
    /// 外框锚点（窗口坐标，y 向下）：外框贴角的那个顶点固定在这里，形态变化时往另外两个方向长
    var anchor: CGPoint { CGPoint(x: right ? WIN_W - SIDE_M : SIDE_M, y: bottom ? WIN_H - BOT_M : TOP_M) }
    // 拖动（钉住时）与对角线拉大（记忆尺寸）
    enum ResizeEdge: Equatable { case none, horiz, vert, corner }
    var downAt: CGPoint?, winAt: CGPoint = .zero, dragging = false
    var resizing: ResizeEdge = .none
    var resizeStartMouse: CGPoint = .zero, resizeStartW: CGFloat = CARD_W, resizeStartH: CGFloat = LIST_MAX_H, resizeStartExtraH: CGFloat = CARD_EXTRA_H
    var activeCursor: ResizeEdge = .none
    var wheelAcc: CGFloat = 0, wheelHold: CFTimeInterval = 0
    var scrollY: CGFloat = 0
    var cardH: CGFloat = 300
    var proxyActive = false        // 摊开时，标题/来源行还由卡片里的共享元素顶着（动画没停稳）
    var insideFW = false
    var barNeedLeave = false
    var hovered: [Hot] = []
    var pressed: Hot?
    var timers: [String: DispatchWorkItem] = [:]
    var pollTimer: Timer?

    /// 液态玻璃视图（NSGlassEffectView）；nil＝用整窗毛玻璃 + maskG
    let liquid: NSView?
    var glassLink: AnyObject?

    init(backRoot: CALayer, glassHost: GlassHost, liquid: NSView? = nil) {
        self.backRoot = backRoot
        self.glassHost = glassHost
        self.liquid = liquid
        super.init(frame: CGRect(x: 0, y: 0, width: WIN_W, height: WIN_H))
        root.name = "root"
        root.isGeometryFlipped = true
        root.frame = bounds
        layer = root
        wantsLayer = true
        backRoot.name = "root"
        backRoot.isGeometryFlipped = true
        if liquid == nil { glassHost.layer?.mask = maskG }
        Theme.dark = Theme.resolveDark(appearance: effectiveAppearance)
        tx { buildAll(); applyAll(animated: false) }
        if liquid != nil, #available(macOS 14.0, *) {
            // 每帧把外框的实时位置、圆角、透明度抄给玻璃视图
            let link = glassHost.displayLink(target: DisplayLinkProxy(self), selector: #selector(DisplayLinkProxy.tick))
            link.isPaused = true
            link.add(to: .main, forMode: .common)
            glassLink = link
        }
        NSWorkspace.shared.notificationCenter.addObserver(
            self, selector: #selector(accessibilityChanged),
            name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil
        )
    }
    required init?(coder: NSCoder) { fatalError() }

    deinit {
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        if #available(macOS 14.0, *), let link = glassLink as? CADisplayLink {
            link.invalidate()
        }
    }

    @objc private func accessibilityChanged() {
        tx {
            let wasList = listOpen
            buildAll()
            applyAll(animated: false)
            if wasList { handoff() }
            settle(root); settle(backRoot)
        }
    }

    func pauseGlassSync() {
        if #available(macOS 14.0, *), let link = glassLink as? CADisplayLink {
            link.isPaused = true
        }
    }

    func resumeGlassSync() {
        if #available(macOS 14.0, *), let link = glassLink as? CADisplayLink {
            link.isPaused = false
        }
    }

    @objc func syncGlass() {
        guard let g = liquid else { return }
        // 抄 maskC（内容的遮罩，挂在图层树上才有实时动画值；maskG 摘下来后 presentation 只剩终点值）
        let p = maskC.presentation() ?? maskC
        let f = p.frame
        if g.frame != f { g.frame = f }
        if #available(macOS 26.0, *), let gv = g as? NSGlassEffectView {
            gv.isHidden = DS.reduceTransparency
            if gv.cornerRadius != p.cornerRadius { gv.cornerRadius = p.cornerRadius }
        }
        let a = CGFloat((tintL.presentation() ?? tintL).opacity)
        if g.alphaValue != a { g.alphaValue = a }
        topLitL.update(frame: f, radius: p.cornerRadius)
        topLitL.opacity = Float(a)
    }

    func syncGlassAppearance() {
        guard #available(macOS 26.0, *), let gv = liquid as? NSGlassEffectView else { return }
        gv.isHidden = DS.reduceTransparency
        gv.appearance = NSAppearance(named: Theme.dark ? .darkAqua : .aqua)
        gv.tintColor = C.glassTint
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override var isFlipped: Bool { true }

    var status: Status { items.isEmpty ? .calm : (items.contains { $0.p == 0 } ? .alert : .wait) }
    var cardOrigin: CGPoint { CGPoint(x: right ? anchor.x - CARD_W : anchor.x, y: bottom ? anchor.y - cardH : anchor.y) }

    // MARK: - 搭图层

    func buildAll() {
        root.sublayers?.forEach { $0.removeFromSuperlayer() }
        backRoot.sublayers?.forEach { $0.removeFromSuperlayer() }
        contentL.sublayers?.forEach { $0.removeFromSuperlayer() }
        rows = [:]

        st1 = Hot(); st2 = Hot()
        for (s, c) in [(st2, C.stack2), (st1, C.stack1)] {
            s.backgroundColor = c; s.cornerRadius = DS.Radius.xl2; s.cornerCurve = .continuous
            s.borderWidth = 0.5; s.borderColor = C.stackRing
            s.opacity = 0; s.press = 1
            s.onHover = { on in s.bg(on ? C.stackHover : c, 0.15) }
            s.onClick = { [weak self] in self?.openList() }
            backRoot.addSublayer(s)
        }
        shadowL.backgroundColor = C.shadowFill
        shadowL.shadowColor = rgb(0)
        shadowL.shadowOpacity = Theme.dark ? 0.5 : 0.24
        shadowL.shadowRadius = 18
        shadowL.shadowOffset = CGSize(width: 0, height: 14)
        shadowL.cornerCurve = .continuous
        backRoot.addSublayer(shadowL)
        shadowL.isHidden = Theme.activeLiquid   // 液态玻璃自带投影；降透明或旧系统才用实心阴影底

        maskG.backgroundColor = rgb(0); maskG.cornerCurve = .continuous
        maskC.backgroundColor = rgb(0); maskC.cornerCurve = .continuous
        contentL.frame = bounds
        contentL.mask = maskC
        // 液态彩色流动背景图（位于护字幕之下，带 18 秒缓动呼吸流动）
        themeBgL.frame = bounds
        themeBgL.contentsGravity = .resizeAspectFill
        themeBgL.contents = Theme.current.loadCGImage()
        themeBgL.opacity = Theme.current.hasImage ? (DS.reduceTransparency ? 0.88 : 0.86) : 0
        contentL.addSublayer(themeBgL)
        applyFlowAnimation()
        tintL.frame = bounds
        contentL.addSublayer(tintL)
        // 暗色微极光氛围层（给液态玻璃提供低频色相折射源，避免暗背景发死）
        auroraL.frame = bounds
        auroraL.startPoint = CGPoint(x: 0.1, y: 0.0)
        auroraL.endPoint = CGPoint(x: 0.9, y: 0.85)
        auroraL.locations = [0, 0.35, 0.72, 1]
        contentL.addSublayer(auroraL)
        root.addSublayer(contentL)
        borderL.borderWidth = DS.increaseContrast ? 1.0 : 0.5; borderL.cornerCurve = .continuous
        root.addSublayer(borderL)
        topLitL.applyPalette(dark: Theme.dark)
        root.addSublayer(topLitL)
        // 对角线自由角抓手（两条极细 45° 斜线，平时轻提示、悬停亮起）
        gripL.fillColor = nil
        gripL.lineWidth = 1.25
        gripL.lineCap = .round
        gripL.strokeColor = C.tx3
        gripL.opacity = 0.35
        root.addSublayer(gripL)
        syncGlassAppearance()

        buildCap()
        buildCard()
        buildDot()
        buildBar()
    }

    func buildCap() {
        capG = Hot()
        capG.press = 0.97
        capG.onClick = { [weak self] in self?.expand(nil) }
        capDot = circle(8, C.acc)
        capNum = Roll(); capNum.font = F.num(14, .semibold); capNum.lh = 20
        capSep = L(); capSep.bounds = CGRect(x: 0, y: 0, width: 1, height: 12)
        capBold = TextLayer(); capTitle = TextLayer()
        for l in [capDot, capNum, capSep, capBold, capTitle] as [CALayer] { capG.addSublayer(l) }
        contentL.addSublayer(capG)
    }

    func buildDot() {
        dotG = Hot()
        dotG.frame = CGRect(x: right ? anchor.x - 12 : anchor.x, y: bottom ? anchor.y - 12 : anchor.y, width: 12, height: 12)
        dotG.press = 0.85
        let ring = circle(16, C.white)
        ring.frame.origin = CGPoint(x: -2, y: -2)
        ring.shadowColor = rgb(0); ring.shadowOpacity = 0.25; ring.shadowRadius = 4; ring.shadowOffset = CGSize(width: 0, height: 2)
        let c = circle(12, C.ok); c.name = "dot"
        dotG.addSublayer(ring); dotG.addSublayer(c)
        dotG.onClick = { [weak self] in self?.expand(nil) }
        dotG.opacity = 0
        root.addSublayer(dotG)
    }

    func barRect() -> CGRect {
        let a = anchor
        let x = right ? a.x - BAR_W : a.x
        let y = bottom ? a.y - BAR_H + 6 : a.y - 6
        return CGRect(x: x, y: y, width: BAR_W, height: BAR_H)
    }

    /// 呼吸条触发热区：比视觉条宽大并贴近屏幕边缘，鼠标往右下角一划就能稳稳触发
    func barHitRect() -> CGRect {
        let r = barRect()
        return CGRect(x: r.minX - 18, y: r.minY - 12, width: r.width + 36, height: r.height + 26)
    }

    func buildBar() {
        barG = Hot()
        barG.frame = barRect()
        barG.press = 0.94
        barPill = L()
        barPill.frame = barG.bounds
        barPill.cornerRadius = BAR_H / 2
        barPill.cornerCurve = .continuous
        barPill.borderWidth = 0.5
        barPill.shadowOffset = .zero
        barG.addSublayer(barPill)
        barG.onClick = { [weak self] in self?.revealFromBar() }
        barG.opacity = 0
        root.addSublayer(barG)
    }

    func renderBar() {
        barG.frame = barRect()
        barPill.frame = barG.bounds
        let s = status
        let fill: CGColor
        let glow: CGColor
        let border: CGColor
        let dur: Double
        let minOp: Float
        let maxOp: Float
        let minShadow: Float
        let maxShadow: Float
        switch s {
        case .alert:
            fill = C.p0
            glow = C.p0
            border = rgb(0xFFFFFF, 0.35)
            dur = 1.6; minOp = 0.62; maxOp = 1.0; minShadow = 0.35; maxShadow = 0.9
        case .wait:
            fill = C.acc
            glow = C.acc
            border = rgb(0xFFFFFF, Theme.dark ? 0.28 : 0.35)
            dur = 2.4; minOp = 0.52; maxOp = 0.98; minShadow = 0.25; maxShadow = 0.72
        case .calm:
            fill = Theme.dark ? rgb(0xC8CCD6, 0.72) : rgb(0x6E7380, 0.68)
            glow = Theme.dark ? rgb(0xFFFFFF, 0.45) : rgb(0x5B5FD9, 0.25)
            border = Theme.dark ? rgb(0xFFFFFF, 0.22) : rgb(0xFFFFFF, 0.45)
            dur = 3.4; minOp = 0.42; maxOp = 0.76; minShadow = 0.1; maxShadow = 0.35
        }
        barPill.backgroundColor = fill
        barPill.borderColor = border
        barPill.shadowColor = glow
        barPill.shadowRadius = s == .calm ? 5 : 8
        barPill.shadowOpacity = maxShadow
        barPill.opacity = maxOp
        barPill.removeAnimation(forKey: "pulse.bar")
        let op = CABasicAnimation(keyPath: "opacity")
        op.fromValue = minOp; op.toValue = maxOp
        let sh = CABasicAnimation(keyPath: "shadowOpacity")
        sh.fromValue = minShadow; sh.toValue = maxShadow
        let sc = CABasicAnimation(keyPath: "transform.scale.x")
        sc.fromValue = 0.94; sc.toValue = 1.0
        let grp = CAAnimationGroup()
        grp.animations = [op, sh, sc]
        grp.duration = dur / 2
        grp.autoreverses = true
        grp.repeatCount = .infinity
        grp.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        barPill.add(grp, forKey: "pulse.bar")
    }

    func buildCard() {
        cardG = L()
        cardG.frame = CGRect(origin: cardOrigin, size: CGSize(width: CARD_W, height: WIN_H))
        contentL.addSublayer(cardG)

        // 列表（在正文下面，这样共享元素飞过来时盖在行上）
        listG = L(); scrollL = L(); listMask = CAGradientLayer()
        listG.frame = CGRect(x: 0, y: 42, width: CARD_W, height: LIST_MAX_H)
        listG.mask = listMask
        listG.addSublayer(scrollL)
        cardG.addSublayer(listG)

        body = Body()
        body.frame = CGRect(x: 0, y: 42, width: CARD_W, height: 200)
        cardG.addSublayer(body)

        // 头
        hDot = circle(8, C.acc); hDot.position = CGPoint(x: 18, y: 25)
        hNum = Roll(); hNum.font = F.num(13, .semibold)
        hWord = TextLayer()
        newchip = L()
        let nt = TextLayer(); nt.set("+1 新到", F.s(10.5, .semibold), C.accInk, lh: 15.75)
        newchip.bounds = CGRect(x: 0, y: 0, width: nt.size.width + 14, height: 17.75)
        newchip.cornerRadius = 8.9; newchip.backgroundColor = C.accSoft
        nt.frame.origin = CGPoint(x: 7, y: 1); newchip.addSublayer(nt)
        newchip.opacity = 0; newchip.transform = CATransform3DMakeScale(0.6, 0.6, 1)
        listB = IconBtn(P.list); pinB = IconBtn(P.pin); minB = IconBtn(P.up)
        listB.frame.origin = CGPoint(x: CARD_W - 108, y: 10)
        pinB.frame.origin = CGPoint(x: CARD_W - 74, y: 10)
        minB.frame.origin = CGPoint(x: CARD_W - 40, y: 10)
        listB.onClick = { [weak self] in guard let s = self else { return }; s.listOpen ? s.closeList(nil) : s.openList() }
        pinB.onClick = { [weak self] in self?.stopAuto(); self?.ctl?.togglePin() }
        minB.onClick = { [weak self] in self?.collapse() }
        for l in [hDot, hNum, hWord, newchip, listB, pinB, minB] as [CALayer] { cardG.addSublayer(l) }

        // 动作
        actG = L(); btnGo = Btn(primary: true); btnDone = Btn(primary: false); btnSnz = Btn(primary: false)
        btnGo.onClick = { [weak self] in self?.go() }
        btnDone.onClick = { [weak self] in self?.done() }
        btnSnz.onClick = { [weak self] in self?.toggleSnz() }
        for b in [btnGo, btnDone, btnSnz] { actG.addSublayer(b) }
        cardG.addSublayer(actG)

        // 稍后：一排时间
        snzClip = L(); snzClip.masksToBounds = true
        buildChips()
        cardG.addSublayer(snzClip)

        // 翻页
        // 翻页圆钮与顶栏同为 28pt 圆形玻璃图标按钮（components.md §1 Circular Glass Icon Button）
        pagerG = L(); prevB = IconBtn(P.prev); nextB = IconBtn(P.next)
        pn = Hot(); pnT = TextLayer(); nx = Hot(); nxT = TextLayer()
        prevB.frame.origin = CGPoint(x: 12, y: 0)
        pn.frame = CGRect(x: 42, y: 3, width: 36, height: 22); pn.cornerRadius = 6; pn.cornerCurve = .continuous; pn.press = 0.92
        nextB.frame.origin = CGPoint(x: 80, y: 0)
        nx.frame = CGRect(x: 112, y: 3, width: CARD_W - 120, height: 22); nx.press = 0.98
        pn.addSublayer(pnT); nx.addSublayer(nxT)
        prevB.onClick = { [weak self] in self?.page(-1) }
        nextB.onClick = { [weak self] in self?.page(1) }
        nx.onClick = { [weak self] in self?.page(1) }
        pn.onClick = { [weak self] in self?.openList() }
        pn.onHover = { [weak self] on in self?.pn.bg(on ? C.sunk : nil); self?.refreshPager() }
        nx.onHover = { [weak self] _ in self?.refreshPager() }
        for l in [prevB, pn, nextB, nx] as [CALayer] { pagerG.addSublayer(l) }
        cardG.addSublayer(pagerG)

        // 摊开时的提示
        hintG = L(); hintG.opacity = 0
        let hf = F.s(11)
        hstack(hintG, [(text("点一件直接打开", hf, C.tx3, lh: 16.5), 10), (text("停在一行上可直接处理", hf, C.tx3, lh: 16.5), 0)], x: 15, midY: 16.25)
        let esc = kbd("esc"), sh = text("收回", hf, C.tx3, lh: 16.5)
        hstack(hintG, [(esc, 4), (sh, 0)], x: CARD_W - 15 - esc.bounds.width - 4 - sh.size.width, midY: 16.25)
        cardG.addSublayer(hintG)

        // 在跑的会话（底栏「在跑」点开，夹在正文和底栏之间往下长）
        // 抽屉本身就是阅读区的单层暗色内嵌卡（liquid-glass.md §1 Layer 3），把列表和背后的彩色主题图隔开；
        // 左右各内缩 6pt，圆角按同心公式 22 − 6 = 16
        runG = L(); runG.masksToBounds = true
        runG.frame = CGRect(x: RUN_INSET, y: 0, width: CARD_W - RUN_INSET * 2, height: 0)
        runG.backgroundColor = C.insetCard
        runG.borderWidth = 0.5; runG.borderColor = C.insetCardRing
        runG.cornerRadius = DS.Radius.concentric(outer: DS.Radius.xl2, inset: RUN_INSET); runG.cornerCurve = .continuous
        // 渐隐遮罩挂在不随滚动移动的 runClip 上（挂在 runScroll 上会让 runG 的圆角裁剪失效、行漏到卡外）
        runClip = L(); runScroll = L(); runMask = CAGradientLayer()
        runClip.mask = runMask
        runClip.addSublayer(runScroll)
        runG.opacity = 0
        runG.addSublayer(runClip)
        runRows = [:]
        cardG.addSublayer(runG)
        reconcileRunRows(animated: false)

        // 底栏
        footG = L()
        footG.bounds = CGRect(x: 0, y: 0, width: CARD_W, height: FOOT_H)
        let line = L(); line.frame = CGRect(x: 12, y: 0, width: CARD_W - 24, height: 0.5); line.backgroundColor = C.line
        footG.addSublayer(line)
        let ff = F.s(11.5)
        footRun = Hot(); footRun.press = 0.96; footRun.cornerRadius = 7
        footRun.onHover = { [weak self] on in guard let s = self else { return }; s.footRun.bg(on && s.running > 0 ? C.sunk : nil, 0.12) }
        runChev = Icon(); runChev.set(P.up, size: 11, stroke: 1.8, color: C.tx3)
        footG.addSublayer(footRun)
        footRec = Hot(); footRec.press = 0.96; footRec.cornerRadius = 7
        footRec.onHover = { [weak self] on in guard let s = self else { return }; s.footRec.bg(on && !s.recents.isEmpty ? C.sunk : nil, 0.12) }
        footRec.onClick = { [weak self] in self?.toggleDrawer(.recent) }
        recChev = Icon(); recChev.set(P.up, size: 11, stroke: 1.8, color: C.tx3)
        footG.addSublayer(footRec)
        // 搜会话：打开主窗口并直接弹出搜索框
        footSrch = Hot(); footSrch.press = 0.96; footSrch.cornerRadius = 7
        footSrch.onHover = { [weak self] on in self?.footSrch.bg(on ? C.sunk : nil, 0.12) }
        footSrch.onClick = { [weak self] in self?.stopAuto(); self?.ctl?.openSearch() }
        footG.addSublayer(footSrch)
        renderFoot()
        openMain = Hot(); openMain.press = 0.96
        let omT = text("打开主窗口", ff, C.tx3, lh: 17.25), omK = kbd("⌘O")
        openMain.bounds = CGRect(x: 0, y: 0, width: omT.size.width + 5 + omK.bounds.width, height: 20)
        hstack(openMain, [(omT, 5), (omK, 0)], x: 0, midY: 10)
        openMain.frame.origin = CGPoint(x: CARD_W - 14 - openMain.bounds.width, y: 8)
        openMain.onHover = { on in omT.set("打开主窗口", ff, on ? C.tx : C.tx3, lh: 17.25) }
        openMain.onClick = { [weak self] in self?.ctl?.openMain() }
        footG.addSublayer(openMain)
        fitOpenMain()
        // 撤销条
        undoG = L()
        undoG.frame = CGRect(x: 8, y: 5, width: CARD_W - 16, height: FOOT_H - 10)
        undoG.cornerRadius = 8; undoG.backgroundColor = C.undoBg
        undoG.opacity = 0; undoG.transform = CATransform3DMakeTranslation(0, 33, 0)
        let ok = Icon(); ok.set(P.check, size: 13, stroke: 2, color: C.undoOk)
        ok.frame.origin = CGPoint(x: 10, y: (undoG.bounds.height - 13) / 2)
        undoT = TextLayer()
        undoB = Hot(); undoB.press = 0.92
        let ub = text("撤销", F.s(12, .medium), C.undoBtn, lh: 18)
        undoB.bounds = CGRect(x: 0, y: 0, width: ub.size.width + 12, height: undoG.bounds.height)
        ub.frame.origin = CGPoint(x: 6, y: (undoG.bounds.height - 18) / 2)
        undoB.addSublayer(ub)
        undoB.frame.origin = CGPoint(x: undoG.bounds.width - undoB.bounds.width - 4, y: 0)
        undoB.onClick = { [weak self] in self?.undo() }
        undoB.onHover = { on in ub.opacity = on ? 0.8 : 1 }
        for l in [ok, undoT, undoB] as [CALayer] { undoG.addSublayer(l) }
        footG.addSublayer(undoG)
        // 自动收起倒计时线
        autoline = L()
        autoline.anchorPoint = CGPoint(x: 0, y: 0.5)
        autoline.frame = CGRect(x: 0, y: FOOT_H - 2, width: CARD_W, height: 2)
        autoline.backgroundColor = C.acc; autoline.opacity = 0
        footG.addSublayer(autoline)
        cardG.addSublayer(footG)
    }

    // MARK: - 渲染

    /// 全部按当前状态摆一次
    func applyAll(animated: Bool) {
        renderCap(animated: animated)
        renderBar()
        renderHead(animated: animated)
        refreshActPager()
        if !listOpen { body.fill(items.indices.contains(cur) ? items[cur] : nil) }
        reconcileRows(animated: false)
        let isCard = mode == .card
        capG.opacity = mode == .cap ? 1 : 0
        cardG.opacity = isCard ? 1 : 0
        dotG.opacity = mode == .dot ? 1 : 0
        barG.opacity = mode == .bar ? 1 : 0
        for r in rows.values { r.opacity = listOpen ? 1 : 0; r.isCur = listOpen && r.id == items[safe: cur]?.key }
        body.place(list: listOpen, row: cur, scroll: scrollY, animated: false)
        body.dec.opacity = listOpen ? 0 : 1
        for l in [actG, pagerG] { l.opacity = listOpen ? 0 : 1 }
        hintG.opacity = listOpen ? 1 : 0
        if listOpen { handoff() }
        layout(animated: animated)
    }

    func shellRect() -> CGRect {
        if mode == .bar { return barRect() }
        let sz: CGSize
        switch mode {
        case .dot: sz = CGSize(width: 12, height: 12)
        case .cap: sz = CGSize(width: capW, height: DS.Control.md)
        case .card: sz = CGSize(width: CARD_W, height: cardH)
        case .bar: return barRect()
        }
        let a = anchor
        return CGRect(x: right ? a.x - sz.width : a.x, y: bottom ? a.y - sz.height : a.y, width: sz.width, height: sz.height)
    }

    /// 毛玻璃宿主的坐标系是否和我们一样 y 向下（运行时判断一次）
    lazy var glassFlipped: Bool = glassHost.isFlipped

    func applyShell(animated: Bool) {
        let r = shellRect()
        // 严格遵循 tokens.json radius：卡片 22pt (2xl)、胶囊 18pt (full)、点 6pt、呼吸条 3pt
        let rad: CGFloat = mode == .bar ? BAR_H / 2 : (mode == .dot ? 6 : (mode == .cap ? DS.Control.md / 2 : DS.Radius.xl2))
        for l in [shadowL, maskC, borderL] {
            l.spring(frame: r, animated: animated)
            l.spring(radius: rad, animated: animated)
        }
        let rg = glassFlipped ? r : CGRect(x: r.minX, y: WIN_H - r.maxY, width: r.width, height: r.height)
        maskG.spring(frame: rg, animated: animated)
        maskG.spring(radius: rad, animated: animated)
        topLitL.applyPalette(dark: Theme.dark)
        topLitL.update(frame: r, radius: rad)

        let alert = mode == .cap && status == .alert
        tintL.bg(alert ? C.alertTint : C.tint, animated ? 0.36 : 0)
        // 液态彩色流动背景跟随外框居中铺满（P0 告警胶囊隐藏，以免干扰红底）
        if Theme.current.hasImage && !alert && mode != .dot && mode != .bar {
            themeBgL.frame = r
            themeBgL.fade(DS.reduceTransparency ? 0.88 : 0.86, animated ? 0.24 : 0)
        } else {
            themeBgL.fade(0, animated ? 0.24 : 0)
        }
        // 纯液态玻璃模式下启用暗色微极光氛围层；有液态彩色背景图时关闭以免叠脏
        if !Theme.current.hasImage && Theme.dark && !DS.reduceTransparency && !alert {
            let preset: DS.AuroraPreset = status == .alert ? .warningAmber : (status == .calm ? .activeEmerald : .brandBlue)
            let (s0, s1, s2, _) = preset.stops
            auroraL.colors = [s0, s1, s2, DS.black(0)]
            auroraL.opacity = Theme.activeLiquid ? 0.56 : 0.42
        } else {
            auroraL.opacity = 0
        }
        borderL.borderColor = alert ? rgb(0xA01E23, 0.45) : (Theme.activeLiquid && !DS.increaseContrast ? rgb(0, 0) : C.hair)
        shadowL.shadowColor = alert ? C.p0 : rgb(0)
        shadowL.shadowOpacity = alert ? 0.5 : (Theme.dark ? 0.5 : 0.22)
        let vis: Float = (mode == .dot || mode == .bar) ? 0 : 1
        for l in [maskG, tintL, shadowL, borderL] { l.fade(vis, animated ? 0.24 : 0) }
        topLitL.fade(alert ? 0 : vis, animated ? 0.24 : 0)
        updateGrip(in: r)
        layoutStacks(animated: animated)
    }

    /// 把对角线抓手摆在远离屏幕锚点的自由角圆弧内侧
    func updateGrip(in r: CGRect) {
        gripL.isHidden = mode != .card
        guard mode == .card else { return }
        let p = CGMutablePath()
        let x0: CGFloat = right ? r.minX : r.maxX
        let y0: CGFloat = bottom ? r.minY : r.maxY
        let sx: CGFloat = right ? 1 : -1
        let sy: CGFloat = bottom ? 1 : -1
        // 两条贴合 22pt 圆角内侧的 45° 短斜线
        p.move(to: CGPoint(x: x0 + sx * 9, y: y0 + sy * 15))
        p.addLine(to: CGPoint(x: x0 + sx * 15, y: y0 + sy * 9))
        p.move(to: CGPoint(x: x0 + sx * 13, y: y0 + sy * 17))
        p.addLine(to: CGPoint(x: x0 + sx * 17, y: y0 + sy * 13))
        gripL.path = p
        gripL.strokeColor = C.tx3
    }

    func layoutStacks(animated: Bool) {
        let r = shellRect()
        // 叠层卡和壳体同形（22pt 连续圆角），只露出 6 / 11pt 的边；高度取 2×22 才放得下整段圆角
        let sh = DS.Radius.xl2 * 2
        let y1 = bottom ? r.minY - 6 : r.maxY + 6 - sh, y2 = bottom ? r.minY - 11 : r.maxY + 11 - sh
        st1.spring(frame: CGRect(x: r.minX + 10, y: y1, width: max(0, r.width - 20), height: sh), animated: animated)
        st2.spring(frame: CGRect(x: r.minX + 20, y: y2, width: max(0, r.width - 40), height: sh), animated: animated)
        let left = items.count - 1
        let on = mode == .card && !listOpen
        st1.fade(on && left >= 1 ? 1 : 0, animated ? 0.3 : 0)
        st2.fade(on && left >= 2 ? 1 : 0, animated ? 0.3 : 0)
    }

    func renderCap(animated: Bool) {
        let s = status
        let white = C.white
        for l in [capNum, capSep, capBold, capTitle] as [CALayer] { l.isHidden = true }
        capDot.sublayers?.forEach { $0.removeFromSuperlayer() }
        capDot.removeAllAnimations()
        var x: CGFloat = 12
        func put(_ l: CALayer, _ w: CGFloat, _ h: CGFloat, gap: CGFloat = 9) {
            l.isHidden = false
            l.frame = CGRect(x: x, y: ((DS.Control.md - h) / 2).rounded(), width: w, height: h)
            x += w + gap
        }
        if items.isEmpty {
            capDot.backgroundColor = C.ok
            put(capDot, 8, 8)
            capTitle.set("没事在等你", F.s(13), C.tx2, lh: 19.5, maxW: 220)
            put(capTitle, capTitle.size.width, 19.5, gap: 0)
        } else if s == .alert, let p = items.first(where: { $0.p == 0 }) {
            capDot.backgroundColor = white
            breathe(capDot)
            put(capDot, 8, 8)
            capBold.set("P0 卡住了", F.s(13, .semibold), white, lh: 19.5)
            put(capBold, capBold.size.width, 19.5)
            capSep.backgroundColor = rgb(0xFFFFFF, 0.35)
            put(capSep, 1, 12)
            capTitle.set(p.title, F.s(13), rgb(0xFFFFFF, 0.88), lh: 19.5, maxW: 220)
            put(capTitle, capTitle.size.width, 19.5, gap: 0)
        } else {
            capDot.backgroundColor = C.acc
            put(capDot, 8, 8)
            capNum.color = C.tx
            let w = capNum.set("\(items.count)", animated: animated)
            put(capNum, w, 20)
            capSep.backgroundColor = C.sep
            put(capSep, 1, 12)
            capTitle.set(items[0].title, F.s(13), C.tx2, lh: 19.5, maxW: 240)
            put(capTitle, capTitle.size.width, 19.5, gap: 0)
        }
        capW = ceil(x + 14)
        let a = anchor
        capG.spring(frame: CGRect(x: right ? a.x - capW : a.x, y: bottom ? a.y - DS.Control.md : a.y, width: capW, height: DS.Control.md), animated: animated && mode == .cap)
        if let d = dotG.sublayers?.first(where: { $0.name == "dot" }) {
            d.backgroundColor = s == .calm ? C.ok : (s == .alert ? C.p0 : C.acc)
        }
    }

    func breathe(_ l: CALayer) {
        let ring = L()
        ring.frame = l.bounds; ring.cornerRadius = l.bounds.width / 2
        ring.borderWidth = 2; ring.borderColor = rgb(0xFFFFFF, 0.7); ring.opacity = 0
        let g = CAAnimationGroup()
        let s = CABasicAnimation(keyPath: "transform.scale"); s.fromValue = 1; s.toValue = 2.2
        let o = CABasicAnimation(keyPath: "opacity"); o.fromValue = 0.8; o.toValue = 0
        g.animations = [s, o]; g.duration = 2.4; g.repeatCount = .infinity
        g.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        ring.add(g, forKey: "pulse")
        l.addSublayer(ring)
    }

    func renderHead(animated: Bool) {
        let s = status
        hDot.backgroundColor = s == .alert ? C.p0 : (s == .calm ? C.ok : C.acc)
        let bf = F.s(13, .semibold)
        var x: CGFloat = 30
        if items.isEmpty {
            hNum.isHidden = true
            hWord.set("没事在等你", bf, C.tx, lh: 20)
        } else {
            hNum.isHidden = false
            hNum.color = C.tx
            let w = hNum.set("\(items.count)", animated: animated)
            hNum.frame = CGRect(x: 30, y: 15, width: w, height: 20)
            x += w + 4
            hWord.set("件在等你", bf, C.tx, lh: 20)
        }
        hWord.frame.origin = CGPoint(x: x, y: 15)
        newchip.position = CGPoint(x: hWord.frame.maxX + 8 + newchip.bounds.width / 2, y: 25)
        pinB.on = pinned
        minB.setPath(!pinned && bottom ? P.down : P.up)
        listB.setPath(listOpen ? P.unlist : P.list)
        listB.fade(items.count > 1 || listOpen ? 1 : 0, animated ? 0.15 : 0)
    }

    func refreshActPager() {
        guard let it = items[safe: cur] else { return }
        let wd = btnDone.set(it.agent ? "看过了" : "完成", icon: P.check, chev: false)
        let ws = btnSnz.set("稍后", icon: nil, chev: true)
        _ = btnGo.set(it.agent ? "去对话" : "打开", icon: P.go, chev: false)
        let wg = INNER_W - wd - ws - 12
        btnGo.layout(width: wg); btnGo.frame.origin = CGPoint(x: 14, y: 0)
        btnDone.layout(width: wd); btnDone.frame.origin = CGPoint(x: 14 + wg + 6, y: 0)
        btnSnz.layout(width: ws); btnSnz.frame.origin = CGPoint(x: 14 + wg + 6 + wd + 6, y: 0)
        refreshPager()
    }

    func refreshPager() {
        guard !items.isEmpty else { return }
        pnT.set("\(cur + 1) / \(items.count)", F.num(11.5), pn.hovering ? C.tx : C.tx3, lh: 17.25, maxW: 36, align: .center)
        pnT.frame = CGRect(x: 0, y: 2.4, width: 36, height: 17.25)
        let nxt = items[(cur + 1) % items.count]
        nxT.set("下一件：\(nxt.title)", F.s(11.5), nx.hovering ? C.tx : C.tx3, lh: 17.25, maxW: CARD_W - 124)
        nxT.frame.origin = CGPoint(x: 4, y: 2.4)
    }

    /// 卡片里各块的纵向位置 + 外框高度，然后整体弹过去
    func layout(animated: Bool) {
        let hasItem = items.indices.contains(cur) && !body.isDone
        let extraH: CGFloat = (!listOpen && !runOpen) ? CARD_EXTRA_H : 0
        // 在跑/最近抽屉开着时，在等的卡片收成只剩来源行 + 标题：要你定、按钮、翻页先收起来，把地方让给抽屉
        let compact = runOpen && !listOpen && hasItem
        let bodyH = compact ? Body.titleCard.y + body.h3.size.height + 2 : body.height
        let bodyBottom = 42 + bodyH + extraH
        let actTop = bodyBottom + 12
        let snzTop = actTop + DS.Control.md
        let snzH: CGFloat = snzOpen && hasItem ? 40 : 0
        let pagerShown = hasItem && items.count > 1
        let pagerTop = snzTop + snzH + 10
        var footTop: CGFloat
        let n = CGFloat(items.count)
        let contentH = LIST_PAD_T + n * ROW_STRIDE - 1 + 2
        let vh = min(LIST_MAX_H, contentH)
        if listOpen {
            footTop = 42 + vh + 24.5 + 10
        } else if compact {
            footTop = bodyBottom + 10
        } else if hasItem {
            footTop = (pagerShown ? pagerTop + PAGER_H : snzTop + snzH) + 10
        } else {
            footTop = bodyBottom + 10
        }
        // 在跑栏：随用户拉大的列表高度自适应（最多撑满可用空间）
        let runCH = RUN_PAD * 2 + CGFloat(shown.count) * RUN_ROW_H
        let room = WIN_H - TOP_M - BOT_M - footTop - FOOT_H - 8
        let runMax = max(RUN_PAD + 5.5 * RUN_ROW_H, LIST_MAX_H - 40)
        let runVH = runOpen && !shown.isEmpty ? max(0, min(runCH, runMax, room)) : 0
        runG.spring(frame: CGRect(x: RUN_INSET, y: footTop, width: CARD_W - RUN_INSET * 2, height: runVH), animated: animated)
        let runA: Float = runVH > 0 ? 1 : 0
        if runG.opacity != runA { runG.fade(runA, animated ? 0.2 : 0) }
        runScrollY = max(0, min(runScrollY, runCH - runVH))
        runClip.spring(frame: CGRect(x: 0, y: 0, width: CARD_W - RUN_INSET * 2, height: runVH), animated: animated)
        runScroll.frame = CGRect(x: 0, y: -runScrollY, width: CARD_W - RUN_INSET * 2, height: runCH)
        updateRunFades(vh: runVH)
        footTop += runVH > 0 ? runVH + 8 : 0
        cardH = footTop + FOOT_H
        cardG.spring(origin: cardOrigin, animated: animated)
        dotG.frame.origin = CGPoint(x: right ? anchor.x - 12 : anchor.x, y: bottom ? anchor.y - 12 : anchor.y)
        barG.frame = barRect()
        barPill.frame = barG.bounds

        body.spring(frame: CGRect(x: 0, y: 42, width: CARD_W, height: body.height), animated: animated, size: false)
        actG.spring(frame: CGRect(x: 0, y: actTop, width: CARD_W, height: DS.Control.md), animated: animated, size: false)
        snzClip.spring(frame: CGRect(x: 0, y: snzTop, width: CARD_W, height: snzH), animated: animated)
        pagerG.spring(frame: CGRect(x: 0, y: pagerTop, width: CARD_W, height: PAGER_H), animated: animated, size: false)
        if !listOpen {
            // 目标没变就不重放：收起列表时这里会把 closeList 排好的延迟淡入盖掉
            let a: Float = hasItem && !compact ? 1 : 0, p: Float = pagerShown && !compact ? 1 : 0, d: Float = compact ? 0 : 1
            if actG.opacity != a { actG.fade(a, animated ? 0.2 : 0) }
            if pagerG.opacity != p { pagerG.fade(p, animated ? 0.2 : 0) }
            if body.dec.opacity != d { body.dec.fade(d, animated ? (compact ? 0.15 : 0.25) : 0) }
        }
        footG.spring(origin: CGPoint(x: 0, y: footTop), animated: animated)
        hintG.spring(frame: CGRect(x: 0, y: 42 + vh, width: CARD_W, height: 24.5), animated: animated, size: false)
        listG.frame = CGRect(x: 0, y: 42, width: CARD_W, height: vh)
        listMask.frame = listG.bounds
        scrollY = max(0, min(scrollY, contentH - vh))
        scrollL.frame = CGRect(x: 0, y: -scrollY, width: CARD_W, height: contentH)
        updateFades()
        applyShell(animated: animated)
    }

    /// 抽屉滚动区的上下渐隐（components.md §4：只在真的有内容被遮住时出现，顶 8pt / 底 14pt）
    func updateRunFades(vh: CGFloat) {
        let ch = runScroll.bounds.height
        let ft: CGFloat = runScrollY > 1 ? 8 : 0, fb: CGFloat = runScrollY + vh < ch - 1 ? 14 : 0
        let clear = rgb(0, 0), black = rgb(0), h = max(vh, 1)
        CATransaction.begin(); CATransaction.setDisableActions(true)
        runMask.frame = CGRect(x: 0, y: 0, width: CARD_W - RUN_INSET * 2, height: vh)
        runMask.colors = [ft > 0 ? clear : black, black, black, fb > 0 ? clear : black]
        runMask.locations = [0, ft / h, 1 - fb / h, 1].map { NSNumber(value: Double($0)) }
        CATransaction.commit()
    }

    func updateFades() {
        let vh = listG.bounds.height, ch = scrollL.bounds.height
        let ft: CGFloat = scrollY > 2 ? 18 : 0, fb: CGFloat = scrollY + vh < ch - 2 ? 22 : 0
        let clear = rgb(0, 0), black = rgb(0)
        listMask.colors = [ft > 0 ? clear : black, black, black, fb > 0 ? clear : black]
        listMask.locations = [0, NSNumber(value: Double(ft / max(vh, 1))), NSNumber(value: Double(1 - fb / max(vh, 1))), 1]
    }

    // MARK: - 形态切换

    func setMode(_ m: Mode, animated: Bool = true) {
        mode = m
        if m != .card {
            if snzOpen { snzOpen = false; btnSnz.open = false; chips.forEach { $0.fade(0, 0.15) } }
            stopAuto()
            if listOpen { listOpen = false; leaveListInstant() }
            closeRunQuiet(animated: false)
        }
        renderCap(animated: false)
        renderBar()
        renderHead(animated: false)
        // 进场的立刻开始淡入（以前延迟 0.08s，外框先长开、里面空着，看着像一块空玻璃）；离场的快一点淡掉
        for (l, on) in [(capG, m == .cap), (cardG, m == .card), (dotG, m == .dot), (barG, m == .bar)] as [(CALayer, Bool)] {
            l.fade(on ? 1 : 0, animated ? (on ? 0.2 : 0.12) : 0, timing: on ? Motion.morph : Motion.ease)
        }
        layout(animated: animated)
    }

    func expand(_ i: Int?) {
        cancel("barHover")
        if let i { cur = i }
        snzOpen = false; btnSnz.open = false
        if !listOpen { body.fill(items[safe: cur]); refreshActPager() }
        setMode(.card)
    }

    /// 鼠标划过呼吸条：向上推出卡片；若鼠标很快划开，则开始逗留倒计时
    func revealFromBar() {
        guard mode == .bar else { return }
        expand(nil)
        cardG.slide(dy: bottom ? 14 : -14, 0.28, timing: Motion.morph)
        if !pinned, let w = window {
            let p = viewPoint(w.convertPoint(fromScreen: NSEvent.mouseLocation))
            if !fwContains(p) { startAuto() }
        }
    }

    /// 未钉住时往下收成呼吸条
    func collapseToBar(animated: Bool = true) {
        cancel("barHover"); cancel("quiet"); cancel("alldone")
        stopAuto()
        if let w = window {
            let p = viewPoint(w.convertPoint(fromScreen: NSEvent.mouseLocation))
            barNeedLeave = barHitRect().contains(p)
        } else {
            barNeedLeave = false
        }
        setMode(.bar, animated: animated)
    }

    func collapse() {
        if !pinned {
            collapseToBar()
            return
        }
        setMode(focusMode || items.isEmpty ? .dot : .cap)
        if items.isEmpty { scheduleQuiet() }
    }

    func leaveListInstant() {
        proxyActive = true
        body.titleBox.opacity = 1; body.metaBox.opacity = 1
        body.fill(items[safe: cur])
        body.place(list: false, row: cur, scroll: scrollY, animated: false)
        body.dec.opacity = 1; body.dec.ty(0, 0)
        for l in [actG, pagerG] { l.opacity = 1; l.ty(0, 0) }
        hintG.opacity = 0
        for r in rows.values { r.opacity = 0; r.isCur = false }
        refreshActPager()
    }

    // MARK: - 卡片内容切换

    func renderCard(_ dir: Dir?) {
        renderHead(animated: true)
        if listOpen { reconcileRows(animated: true); layout(animated: true); return }
        let it = items[safe: cur]
        if let dir, dir != .fade, body.item != nil || body.isDone {
            // 旧内容做成残影滑走
            let g = Body()
            g.fill(body.item)
            g.frame = body.frame
            cardG.insertSublayer(g, above: body)
            g.fade(0, dir == .done ? 0.3 : 0.26)
            switch dir {
            case .prev: g.slideOut(dx: 28, 0.26)
            case .next: g.slideOut(dx: -28, 0.26)
            default: g.slideOut(dy: -10, scale: 0.97, 0.3)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { g.removeFromSuperlayer() }
        }
        body.fill(it)
        if let dir {
            if dir == .fade {
                body.opacity = 0; body.fade(1, 0.3)
            } else {
                body.slide(dx: dir == .prev ? -28 : 28, 0.34, timing: Motion.ease)
                let a = CABasicAnimation(keyPath: "opacity"); a.fromValue = 0; a.toValue = 1; a.duration = 0.34
                body.add(a, forKey: "in")
            }
        }
        if it == nil { body.playDone() }
        refreshActPager()
        layout(animated: true)
    }

    func page(_ d: Int) {
        guard items.count > 1 else { return }
        cur = (cur + d + items.count) % items.count
        if snzOpen { toggleSnz(relayout: false) }
        renderCard(d < 0 ? .prev : .next)
        stopAuto()
    }

    func toggleSnz(relayout: Bool = true) {
        snzOpen.toggle()
        if snzOpen { buildChips() }
        btnSnz.open = snzOpen
        for (i, c) in chips.enumerated() {
            if snzOpen { c.fade(1, 0.15, delay: Double(i) * 0.03); c.ty(0, 0.15, delay: Double(i) * 0.03, from: -4, timing: Motion.ease) }
            else { c.fade(0, 0.12) }
        }
        if relayout { layout(animated: true) }
        stopAuto()
    }

    // MARK: - 动作（接服务端）

    /// 处理掉一件（看过了 / 稍后）：先在界面上拿走，再告诉服务；服务说不行就重新拉一遍
    func resolve(_ idx: Int, kind: String, arg: Double? = nil, label: String, fromList: Bool = false) {
        guard let it = items[safe: idx] else { return }
        leaving.insert(it.key)
        items.remove(at: idx)
        if fromList {
            handoff()
            if cur > idx { cur -= 1 }
            if cur >= items.count { cur = 0 }
            if items.count < 2 { closeList(nil) } else {
                reconcileRows(animated: true)
                if let r = rows[items[cur].key] { r.lt.opacity = 1; r.lm.opacity = 1; r.isCur = true }
                renderHead(animated: true)
                layout(animated: true)
            }
        } else {
            if cur >= items.count { cur = 0 }
            if snzOpen { toggleSnz(relayout: false) }
            flickStack()
            renderCard(.done)
        }
        renderCap(animated: true)
        showUndo(label, canUndo: true)
        if items.isEmpty { afterAllDone() }
        var body: [String: Any] = ["key": it.key, "action": kind]
        if let arg { body["arg"] = arg }
        ctl?.post("/api/entry", body) { [weak self] r in
            guard let s = self else { return }
            s.leaving.remove(it.key)
            if r["ok"] as? Bool != true { tx { s.hideUndo() }; s.ctl?.load(force: true); return }
            s.hist.append((it, idx))
        }
    }

    func done(_ idx: Int? = nil, fromList: Bool = false) {
        guard let it = items[safe: idx ?? cur] else { return }
        resolve(idx ?? cur, kind: "done", label: it.agent ? "看过了" : "已完成", fromList: fromList)
    }

    func snooze(_ si: Int, _ idx: Int? = nil, fromList: Bool = false) {
        guard let o = snoozeOpts()[safe: si] else { return }
        resolve(idx ?? cur, kind: "later", arg: o.h, label: "稍后 · \(o.when) 再出现", fromList: fromList)
    }

    /// 去对话：会话跳过去；自己的事打开主窗口
    func go() {
        guard let it = items[safe: cur] else { return }
        stopAuto()
        if !it.agent { ctl?.openMain(); return }
        openSession(it.key, src: it.src, proj: it.proj)
    }

    /// 跳到某个会话（在等的、在跑的都走这里）
    func openSession(_ key: String, src: String, proj: String) {
        stopAuto()
        showUndo("正在打开 \(src)\(proj.isEmpty ? "" : " · " + proj)…", canUndo: false)
        ctl?.post("/api/open", ["key": key]) { [weak self] r in
            guard let s = self else { return }
            let ok = r["ok"] as? Bool == true
            let jumped = r["jumped"] as? Bool == true
            let opened = r["opened"] as? Bool == true
            let axGuide = r["axGuide"] as? Bool == true
            let msg = (r["msg"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            s.ctl?.note?("跳转结果 [\(src)] key=\(key) ok=\(ok) jumped=\(jumped) opened=\(opened) axGuide=\(axGuide)\(msg.map { " msg=\($0)" } ?? "")")
            guard ok else { return }
            if jumped {
                if s.pinned { tx { s.showUndo("已跳到 \(src)", canUndo: false) } } else { tx { s.collapseToBar() } }
                return
            }
            if let cmd = r["cmd"] as? String, !cmd.isEmpty {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(cmd, forType: .string)
                tx { s.showUndo(msg ?? "命令已复制，到终端粘贴就能接着聊", canUndo: false) }
            } else if let msg {
                // 没跳到、也没有续接命令（只把程序调到了前面）：照样说一声，不然看着像点了没反应
                tx { s.showUndo(msg, canUndo: false) }
            }
            if axGuide { s.ctl?.axGuide() }
        }
    }

    func afterAllDone() {
        later("alldone", 1.8) { [weak self] in
            guard let s = self, s.items.isEmpty, s.mode == .card, !s.pinned else { return }
            if !s.insideFW { s.collapseToBar() }
        }
    }

    func undo() {
        guard let (it, idx) = hist.popLast() else { return }
        cancel("quiet"); cancel("alldone")
        hideUndo()
        ctl?.post("/api/entry", ["key": it.key, "action": "undo"]) { [weak self] r in
            guard let s = self, r["ok"] as? Bool == true else { return }
            tx {
                s.items.removeAll { $0.key == it.key }
                s.items.insert(it, at: min(idx, s.items.count)); s.cur = min(idx, s.items.count - 1)
                if s.mode != .card { s.expand(nil) }
                s.renderCard(.prev)
                if s.listOpen { s.rows[it.key]?.flash() }
                s.renderCap(animated: true)
            }
        }
    }

    func showUndo(_ t: String, canUndo: Bool) {
        undoT.set(t, F.s(12), C.undoTx, lh: 18, maxW: canUndo ? 240 : 290)
        undoT.frame.origin = CGPoint(x: 31, y: (undoG.bounds.height - 18) / 2)
        undoB.isHidden = !canUndo
        undoG.fade(1, 0.3)
        undoG.ty(0, 0.3, timing: Motion.springy)
        later("undo", canUndo ? 4 : 2) { [weak self] in self?.hideUndo() }
    }

    func hideUndo() {
        undoG.fade(0, 0.3)
        undoG.ty(33, 0.3, timing: Motion.ease)
    }

    func flickStack() {
        for s in [st1, st2] { s.ty(bottom ? 4 : -4, 0.12, timing: Motion.ease) }
        later("flick", 0.18) { [weak self] in
            guard let s = self else { return }
            s.fwHover(s.insideFW)
        }
    }

    // MARK: - 数据更新（3 秒拉一次 /api/state）

    func renderFoot() {
        footRun.sublayers?.forEach { $0.removeFromSuperlayer() }
        let ff = F.s(11.5)
        var parts: [(CALayer, CGFloat)] = running > 0 ? [(pulseDot(C.ok), 6), (text("在跑 \(running)", ff, C.tx2, lh: 17.25), 4), (runChev, 10)]
                                                      : [(text("没有在跑的", ff, C.tx3, lh: 17.25), 10)]
        if amber > 0 { parts += [(pulseDot(C.warn), 6), (text("\(amber) 个可能在等授权", ff, C.tx2, lh: 17.25), 0)] }
        let w = hstack(footRun, parts, x: 8, midY: 12.5)
        footRun.frame = CGRect(x: 6, y: 6, width: ceil(w) + 8, height: 25)
        footRun.onClick = running > 0 ? { [weak self] in self?.toggleDrawer(.run) } : nil
        if running == 0 { footRun.bg(nil, 0) }
        footRec.sublayers?.forEach { $0.removeFromSuperlayer() }
        let clk = Icon(); clk.set(P.clock, size: 12, stroke: 1.7, color: C.tx3)
        let rw = hstack(footRec, [(clk, 5), (text("最近", ff, C.tx2, lh: 17.25), 4), (recChev, 0)], x: 8, midY: 12.5)
        footRec.frame = CGRect(x: footRun.frame.maxX + 2, y: 6, width: ceil(rw) + 8, height: 25)
        footRec.opacity = recents.isEmpty ? 0 : 1
        footSrch.sublayers?.forEach { $0.removeFromSuperlayer() }
        let mg = Icon(); mg.set(P.search, size: 12, stroke: 1.7, color: C.tx3)
        let sw = hstack(footSrch, [(mg, 5), (text("搜索", ff, C.tx2, lh: 17.25), 0)], x: 8, midY: 12.5)
        footSrch.frame = CGRect(x: (recents.isEmpty ? footRun.frame.maxX : footRec.frame.maxX) + 2, y: 6, width: ceil(sw) + 16, height: 25)
        spinChev(animated: false)
        fitOpenMain()
    }

    /// 底栏左边挤满了（在跑 + 待授权 + 最近）就把「打开主窗口」缩成只剩 ⌘O
    func fitOpenMain() {
        guard openMain.superlayer != nil else { return }
        let ff = F.s(11.5)
        let full = footSrch.frame.maxX
        let omT = text("打开主窗口", ff, C.tx3, lh: 17.25), omK = kbd("⌘O")
        let wide = omT.size.width + 5 + omK.bounds.width
        let compact = full + 10 > (CARD_W - 14) - wide
        openMain.sublayers?.forEach { $0.removeFromSuperlayer() }
        openMain.bounds = CGRect(x: 0, y: 0, width: compact ? omK.bounds.width : wide, height: 20)
        hstack(openMain, compact ? [(omK, 0)] : [(omT, 5), (omK, 0)], x: 0, midY: 10)
        openMain.frame.origin = CGPoint(x: (CARD_W - 14) - openMain.bounds.width, y: 8)
        openMain.onHover = compact ? nil : { on in omT.set("打开主窗口", ff, on ? C.tx : C.tx3, lh: 17.25) }
    }

    /// 箭头：收着朝上，摊开朝下
    func spinChev(animated: Bool) {
        for (chev, k) in [(runChev, Drawer.run), (recChev, Drawer.recent)] {
            let to: CGFloat = runOpen && drawer == k ? .pi : 0
            let from = (chev.presentation()?.value(forKeyPath: "transform.rotation.z") as? CGFloat) ?? 0
            chev.removeAnimation(forKey: "spin")
            chev.transform = CATransform3DMakeRotation(to, 0, 0, 1)
            guard animated, abs(from - to) > 0.01 else { continue }
            let a = CABasicAnimation(keyPath: "transform.rotation.z")
            a.fromValue = from; a.toValue = to; a.duration = 0.32; a.timingFunction = Motion.morph
            chev.add(a, forKey: "spin")
        }
    }

    // MARK: - 在跑的会话

    func toggleRun(_ on: Bool? = nil, animated: Bool = true) { toggleDrawer(.run, on, animated: animated) }

    /// 点底栏的「在跑」或「最近」：同一栏再点收起；另一栏开着就原地换内容（高度弹簧过去，行交叉淡入）
    func toggleDrawer(_ k: Drawer, _ on: Bool? = nil, animated: Bool = true) {
        if runOpen && drawer != k && on != false {
            guard mode == .card, !(k == .run ? runs : recents).isEmpty else { return }
            stopAuto()
            for r in runRows.values {
                r.fade(0, animated ? 0.1 : 0, timing: CAMediaTimingFunction(name: .easeOut))
                if animated { DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { r.removeFromSuperlayer() } } else { r.removeFromSuperlayer() }
            }
            runRows = [:]
            drawer = k
            runScrollY = 0
            reconcileRunRows(animated: false)
            staggerIn(animated: animated, base: 0.08)
            spinChev(animated: animated)
            layout(animated: animated)
            return
        }
        let v = on ?? !(runOpen && drawer == k)
        if v { drawer = k }
        guard v != runOpen, !(v && shown.isEmpty), mode == .card else { return }
        stopAuto()
        if v {
            // 一次只摊开一样：在等的列表和稍后都先收起来
            if listOpen { closeList(nil, animated: animated) }
            if snzOpen { toggleSnz(relayout: false) }
            runOpen = true
            runScrollY = 0
            reconcileRunRows(animated: false)
            staggerIn(animated: animated, base: 0.05)
        } else {
            closeRunQuiet(animated: animated)
        }
        spinChev(animated: animated)
        layout(animated: animated)
    }

    /// 抽屉里的行依次淡入、往下落一点
    func staggerIn(animated: Bool, base: Double) {
        for (i, it) in shown.enumerated() {
            guard let r = runRows[it.key] else { continue }
            let dl = animated ? base + Double(min(i, 6)) * 0.035 : 0
            r.fade(1, animated ? 0.3 : 0, delay: dl, timing: Motion.morph)
            r.ty(0, animated ? 0.4 : 0, delay: dl, from: animated ? -6 : 0)
        }
    }

    /// 收起在跑栏，但不重排（调用方自己会 layout）
    func closeRunQuiet(animated: Bool) {
        guard runOpen else { return }
        runOpen = false
        for r in runRows.values { r.fade(0, animated ? 0.12 : 0, timing: CAMediaTimingFunction(name: .easeOut)) }
        spinChev(animated: animated)
    }

    func reconcileRunRows(animated: Bool) {
        var next: [String: RunRow] = [:]
        for (i, it) in shown.enumerated() {
            let o = CGPoint(x: 0, y: RUN_PAD + CGFloat(i) * RUN_ROW_H)
            if let r = runRows[it.key] {
                if r.item != it { r.fill(it) }
                r.spring(origin: o, animated: animated)
                next[it.key] = r
            } else {
                let r = RunRow(it)
                r.clip = runG
                r.frame.origin = o
                r.opacity = 0
                if runOpen { r.fade(1, animated ? 0.25 : 0) }
                let id = it.key
                r.onClick = { [weak self] in
                    guard let s = self, let x = s.shown.first(where: { $0.key == id }) else { return }
                    s.openSession(x.key, src: x.src, proj: x.proj)
                }
                runScroll.addSublayer(r)
                next[it.key] = r
            }
        }
        for (id, r) in runRows where next[id] == nil {
            if animated && runOpen {
                r.fade(0, 0.2); r.slideOut(dx: 26, 0.26)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { r.removeFromSuperlayer() }
            } else { r.removeFromSuperlayer() }
        }
        runRows = next
    }

    func update(_ list00: [FItem], runs rs0: [RItem], recent rc0: [RItem], amber a: Int, first: Bool) {
        // 行按 key 对齐：同 key 的第二条会抢走第一条的行、中间空出一格，所以先按 key 去重（留先出现的）
        var seenK = Set<String>()
        let list0 = list00.filter { seenK.insert($0.key).inserted }
        seenK = []; let rs = rs0.filter { seenK.insert($0.key).inserted }
        seenK = []; let rc = rc0.filter { seenK.insert($0.key).inserted }
        let r = rs.count
        let recFlip = rc.isEmpty != recents.isEmpty
        if r != running || a != amber || first || recFlip { running = r; amber = a; floatRunning = r; recents = rc; renderFoot() }
        if rs != runs || rc != recents || first {
            let changed = drawer == .run ? rs != runs : rc != recents
            runs = rs; recents = rc
            if first || shown.isEmpty { closeRunQuiet(animated: !first) }
            if changed || first {
                reconcileRunRows(animated: runOpen && !first)
                if !first { layout(animated: true) }
            }
        }
        let list = list0.filter { !leaving.contains($0.key) }.enumerated().sorted { ($0.element.g, $0.offset) < ($1.element.g, $1.offset) }.map { $0.element }
        let keys = Set(list.map { $0.key })
        let newOnes = seen.map { s in list.filter { !s.contains($0.key) } } ?? []
        seen = (seen ?? []).union(keys)
        let sg = list.map { "\($0.key)|\($0.title)|\($0.need)|\($0.why)|\($0.p ?? 9)" }.joined(separator: "\n")
        if !first && sg == sig { return }
        sig = sg
        let keep = items[safe: cur]?.key
        items = list
        let k = keep.flatMap { kk in items.firstIndex { $0.key == kk } }
        cur = k ?? min(cur, max(0, items.count - 1))
        if first {
            for t in Array(timers.keys) { cancel(t) }
            hist = []; snzOpen = false; btnSnz.open = false
            if listOpen { listOpen = false; leaveListInstant() }
            body.fill(items[safe: cur]); refreshActPager()
            setMode(!pinned && mode == .bar ? .bar : .card, animated: false)
            return
        }
        if listOpen && items.count < 2 {
            closeList(nil)
            renderCap(animated: true)
            renderBar()
        } else {
            if mode == .card && !listOpen && (k == nil || body.isDone) { renderCard(.fade) } else { renderCard(nil) }
            renderCap(animated: true)
            renderBar()
        }
        guard !newOnes.isEmpty else { return }
        cancel("quiet")
        if listOpen, let n = newOnes.first { rows[n.key]?.flash() }
        if mode == .dot && !focusMode { setMode(.cap) }
        if mode == .card {
            if let t = newchip.sublayers?.first as? TextLayer {
                let sz = t.set("+\(newOnes.count) 新到", F.s(10.5, .semibold), C.accInk, lh: 15.75)
                newchip.bounds = CGRect(x: 0, y: 0, width: sz.width + 14, height: 17.75)
                newchip.position = CGPoint(x: hWord.frame.maxX + 8 + newchip.bounds.width / 2, y: 25)
            }
            newchip.fade(1, 0.3)
            newchip.pressScale(1)
            later("chip", 2.2) { [weak self] in
                guard let s = self else { return }
                s.newchip.fade(0, 0.3); s.newchip.pressScale(0.6)
            }
        } else if mode == .bar {
            bumpBar()
        } else {
            if mode == .cap { layout(animated: true) }
            bump()
        }
    }

    func buildChips() {
        chips.forEach { $0.removeFromSuperlayer() }
        snz = snoozeOpts()
        chips = snz.enumerated().map { Chip($0.element.short, value: $0.offset, isDefault: $0.element.def) }
        var x: CGFloat = 14
        for c in chips {
            c.frame.origin = CGPoint(x: x, y: 10); x += c.bounds.width + 6
            c.opacity = 0
            let v = c.value
            c.onClick = { [weak self] in self?.snooze(v) }
            snzClip.addSublayer(c)
        }
    }

    func bump() {
        for l in [shadowL, maskG, maskC, borderL, capG] {
            let a = CAKeyframeAnimation(keyPath: "transform.scale")
            a.values = [1, 1.06, 1]; a.keyTimes = [0, 0.3, 1]; a.duration = 0.5
            a.timingFunctions = [Motion.springy, Motion.ease]
            l.add(a, forKey: "bump")
        }
    }

    func bumpBar() {
        let a = CAKeyframeAnimation(keyPath: "transform.scale")
        a.values = [1, 1.18, 1]; a.keyTimes = [0, 0.35, 1]; a.duration = 0.55
        a.timingFunctions = [Motion.springy, Motion.ease]
        barG.add(a, forKey: "bump")
    }

    // MARK: - 摊开 / 收回（共享元素原地变形）

    func centerScroll() {
        let vh = min(LIST_MAX_H, LIST_PAD_T + CGFloat(items.count) * ROW_STRIDE + 1)
        let ch = LIST_PAD_T + CGFloat(items.count) * ROW_STRIDE + 1
        let top = LIST_PAD_T + CGFloat(cur) * ROW_STRIDE
        scrollY = max(0, min(top - vh / 2 + ROW_H / 2, ch - vh))
    }

    func openList(animated: Bool = true) {
        guard mode == .card, !listOpen, items.count >= 2 else { return }
        wheelAcc = 0; stopAuto()
        if snzOpen { toggleSnz(relayout: false) }
        closeRunQuiet(animated: animated)
        listOpen = true
        centerScroll()
        reconcileRows(animated: false)
        let curId = items[cur].key
        // 共享元素：卡片标题 → 行标题（缩小 + 挪位），来源行 → 行第二行
        proxyActive = true
        body.titleBox.removeAnimation(forKey: "fade"); body.titleBox.opacity = 1
        body.metaBox.removeAnimation(forKey: "fade"); body.metaBox.opacity = 1
        body.place(list: true, row: cur, scroll: scrollY, animated: animated)
        // 卡片独有的：原位淡出、往下轻轻沉
        // 早点退场（0.12s），免得和浮现出来的行叠在一起
        let d = animated ? 0.12 : 0
        for l in [body.dec, actG, pagerG] { l.fade(0, d); l.ty(6, d, timing: Motion.ease) }
        // 其它行：离当前行越远出现得越晚，从当前行方向滑开
        for (i, it) in items.enumerated() {
            guard let r = rows[it.key] else { continue }
            r.isCur = it.key == curId
            if it.key == curId {
                r.removeAnimation(forKey: "fade"); r.opacity = 1; r.ty(0, 0)
                r.lt.opacity = 0; r.lm.opacity = 0
                r.pi.opacity = 0; r.pi.fade(1, animated ? 0.3 : 0, delay: animated ? 0.08 : 0, timing: Motion.morph)
                r.refreshBg(animated ? 0.36 : 0)
            } else {
                let dist = abs(i - cur), dir: CGFloat = i < cur ? 1 : -1
                let delay = animated ? 0.1 + Double(min(dist, 6)) * 0.03 : 0
                r.lt.opacity = 1; r.lm.opacity = 1; r.pi.opacity = 1
                r.fade(1, animated ? 0.42 : 0, delay: delay, timing: Motion.morph)
                r.ty(0, animated ? 0.42 : 0, delay: delay, from: dir * CGFloat(min(dist, 4)) * 5)
            }
        }
        hintG.fade(1, animated ? 0.3 : 0, delay: animated ? 0.16 : 0, timing: Motion.morph)
        renderHead(animated: animated)
        layout(animated: animated)
        later("handoff", 0.5) { [weak self] in self?.handoff() }
    }

    func closeList(_ i: Int?, animated: Bool = true) {
        guard listOpen else { return }
        cancel("handoff")
        wheelHold = CACurrentMediaTime() + 0.7; wheelAcc = 0
        if items.isEmpty {
            listOpen = false
            proxyActive = false
            body.titleBox.opacity = 1; body.metaBox.opacity = 1
            body.fill(nil)
            body.place(list: false, row: 0, scroll: scrollY, animated: false)
            body.dec.opacity = 1; body.dec.ty(0, 0)
            for r in rows.values {
                r.isCur = false
                r.fade(0, animated ? 0.12 : 0, timing: CAMediaTimingFunction(name: .easeOut))
            }
            hintG.fade(0, animated ? 0.15 : 0)
            renderHead(animated: animated)
            layout(animated: animated)
            return
        }
        let rawTarget = i ?? cur
        let target = items.indices.contains(rawTarget) ? rawTarget : 0
        if target != cur || !proxyActive {
            // 共享元素先瞬移到这一行（视觉上和行完全重合），再从这里长回大卡片。
            // snap 会先清掉上一次摊开时还没停的叠加弹簧，不然残留增量把它拽到别处，点非第一行时会跳一下
            if target != cur || body.item?.key != items[target].key { cur = target; body.fill(items[cur]) }
            body.titleBox.opacity = 1; body.metaBox.opacity = 1
            body.snap(list: true, row: cur, scroll: scrollY)
        }
        proxyActive = true
        let curId = items[cur].key
        if let r = rows[curId] { r.lt.opacity = 0; r.lm.opacity = 0 }
        listOpen = false
        body.place(list: false, row: cur, scroll: scrollY, animated: animated)
        // 行先在 0.12s 内退场，卡片独有的再接着浮上来，两拨不同时出现
        for (l, dl) in [(body.dec, 0.12), (actG, 0.16), (pagerG, 0.2)] as [(CALayer, Double)] {
            let hidden = (l.presentation()?.opacity ?? l.opacity) < 0.05
            l.fade(1, animated ? 0.3 : 0, delay: animated ? dl : 0, timing: Motion.morph)
            l.ty(0, animated ? 0.36 : 0, delay: animated ? dl : 0, from: hidden ? 8 : nil)
        }
        for r in rows.values {
            r.isCur = false
            r.fade(0, animated ? 0.12 : 0, timing: CAMediaTimingFunction(name: .easeOut))
            if r.id != curId { r.ty(-6, animated ? 0.12 : 0, timing: CAMediaTimingFunction(name: .easeOut)) }
        }
        hintG.fade(0, animated ? 0.15 : 0)
        renderHead(animated: animated)
        refreshActPager()
        layout(animated: animated)
    }

    /// 动画停稳后，把标题/来源行的显示权交还给列表行本身（之后滚动、增删行都不再牵扯卡片层）
    func handoff() {
        guard listOpen, proxyActive else { return }
        proxyActive = false
        body.titleBox.removeAnimation(forKey: "fade"); body.titleBox.opacity = 0
        body.metaBox.removeAnimation(forKey: "fade"); body.metaBox.opacity = 0
        if let r = rows[items[safe: cur]?.key ?? ""] { r.lt.opacity = 1; r.lm.opacity = 1 }
    }

    /// 按 id 对齐列表行：已有的弹到新位置，新来的直接放，走掉的滑出去
    func reconcileRows(animated: Bool) {
        var next: [String: Row] = [:]
        for (i, it) in items.enumerated() {
            let y = LIST_PAD_T + CGFloat(i) * ROW_STRIDE
            if let r = rows[it.key] {
                r.spring(origin: CGPoint(x: 6, y: y), animated: animated)
                next[it.key] = r
            } else {
                let r = Row(it)
                r.clip = listG
                r.frame.origin = CGPoint(x: 6, y: y)
                r.opacity = listOpen ? 1 : 0
                let id = it.key
                r.onClick = { [weak self] in
                    guard let s = self, let k = s.items.firstIndex(where: { $0.key == id }) else { return }
                    // 点一行直接跳到那条会话，不再先展开成大卡片等再确认一次
                    s.closeList(k)
                    s.go()
                }
                r.qDone.onClick = { [weak self] in
                    guard let s = self, let k = s.items.firstIndex(where: { $0.key == id }) else { return }
                    s.done(k, fromList: true)
                }
                r.qSnz.onClick = { [weak self] in
                    guard let s = self, let k = s.items.firstIndex(where: { $0.key == id }) else { return }
                    s.snooze(1, k, fromList: true)
                }
                scrollL.addSublayer(r)
                next[it.key] = r
            }
            next[it.key]?.isCur = listOpen && i == cur
        }
        for (id, r) in rows where next[id] == nil {
            if animated && listOpen {
                r.fade(0, 0.2)
                r.slideOut(dx: 26, 0.26)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { r.removeFromSuperlayer() }
            } else { r.removeFromSuperlayer() }
        }
        rows = next
    }

    // MARK: - 自动收起（未钉住时鼠标移开逗留 3.5 秒后收回成呼吸条；钉住就不收）

    func startAuto() {
        guard !pinned, mode == .card else { return }
        stopAuto()
        autoline.opacity = 0.5
        autoline.transform = CATransform3DMakeScale(0.0001, 1, 1)
        let a = CABasicAnimation(keyPath: "transform.scale.x")
        a.fromValue = 1; a.toValue = 0.0001; a.duration = AUTO_HIDE_DELAY
        autoline.add(a, forKey: "auto")
        later("auto", AUTO_HIDE_DELAY) { [weak self] in self?.collapse() }
    }

    func stopAuto() {
        cancel("auto")
        autoline.removeAnimation(forKey: "auto")
        autoline.opacity = 0
    }

    func scheduleQuiet() {
        later("quiet", 4) { [weak self] in
            guard let s = self, s.items.isEmpty, s.mode == .cap else { return }
            s.setMode(.dot)
        }
    }

    // MARK: - 定时器（回调都包在事务里）

    func later(_ key: String, _ s: Double, _ f: @escaping () -> Void) {
        timers[key]?.cancel()
        let w = DispatchWorkItem { tx(f) }
        timers[key] = w
        DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: w)
    }
    func cancel(_ key: String) { timers[key]?.cancel(); timers[key] = nil }

    // MARK: - 鼠标：轮询位置决定是否点击穿透 + 悬停

    func startPolling() {
        guard pollTimer == nil else { return }
        let t = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in self?.poll() }
        RunLoop.main.add(t, forMode: .common)
        pollTimer = t
    }
    func stopPolling() {
        pollTimer?.invalidate(); pollTimer = nil
        window?.ignoresMouseEvents = false
        if insideFW { insideFW = false; tx { updateHover(nil) } }
    }

    func viewPoint(_ windowPoint: CGPoint) -> CGPoint {
        convert(windowPoint, from: nil)   // 本视图是翻转坐标（y 向下）
    }

    func fwContains(_ p: CGPoint) -> Bool {
        if mode == .bar { return barHitRect().contains(p) }
        let r = shellRect()
        if mode == .card && r.insetBy(dx: -8, dy: -8).contains(p) { return true }
        if r.contains(p) { return true }
        for s in [st1, st2] where s.opacity > 0.05 && s.frame.contains(p) { return true }
        return false
    }

    /// 检测鼠标是否在可拖拽拉大的自由角（对角线 26×26pt 宽裕热区，完整覆盖 22pt 圆角）或自由边上
    func resizeEdge(at p: CGPoint) -> ResizeEdge {
        guard mode == .card else { return .none }
        let r = shellRect()
        guard r.insetBy(dx: -8, dy: -8).contains(p) else { return .none }
        let cx: CGFloat = right ? r.minX : r.maxX
        let cy: CGFloat = bottom ? r.minY : r.maxY
        // 优先命中自由角对角线热区（角点往内 26pt、往外 8pt，一抓就中）
        let inCornerX = right ? (p.x >= cx - 8 && p.x <= cx + 26) : (p.x <= cx + 8 && p.x >= cx - 26)
        let inCornerY = bottom ? (p.y >= cy - 8 && p.y <= cy + 26) : (p.y <= cy + 8 && p.y >= cy - 26)
        if inCornerX && inCornerY { return .corner }
        let band: CGFloat = 10
        let onH = right ? (p.x >= cx - 8 && p.x <= cx + band) : (p.x <= cx + 8 && p.x >= cx - band)
        let onV = bottom ? (p.y >= cy - 8 && p.y <= cy + band) : (p.y <= cy + 8 && p.y >= cy - band)
        if onH { return .horiz }
        if onV { return .vert }
        return .none
    }

    /// 绘制清晰的斜向对角线双箭头光标（↖↘ 或 ↗↙）
    private static func diagonalCursor(nwse: Bool) -> NSCursor {
        let size = NSSize(width: 18, height: 18)
        let img = NSImage(size: size, flipped: false) { _ in
            NSGraphicsContext.current?.shouldAntialias = true
            let path = NSBezierPath()
            if nwse {
                // ↖↘（贴右下或左上时）
                path.move(to: NSPoint(x: 4, y: 14)); path.line(to: NSPoint(x: 14, y: 4))
                path.move(to: NSPoint(x: 4, y: 9.5)); path.line(to: NSPoint(x: 4, y: 14)); path.line(to: NSPoint(x: 8.5, y: 14))
                path.move(to: NSPoint(x: 14, y: 8.5)); path.line(to: NSPoint(x: 14, y: 4)); path.line(to: NSPoint(x: 9.5, y: 4))
            } else {
                // ↗↙（贴左下或右上时）
                path.move(to: NSPoint(x: 4, y: 4)); path.line(to: NSPoint(x: 14, y: 14))
                path.move(to: NSPoint(x: 4, y: 8.5)); path.line(to: NSPoint(x: 4, y: 4)); path.line(to: NSPoint(x: 8.5, y: 4))
                path.move(to: NSPoint(x: 14, y: 9.5)); path.line(to: NSPoint(x: 14, y: 14)); path.line(to: NSPoint(x: 9.5, y: 14))
            }
            path.lineCapStyle = .round; path.lineJoinStyle = .round
            NSColor.white.setStroke(); path.lineWidth = 3.2; path.stroke()
            NSColor.black.setStroke(); path.lineWidth = 1.6; path.stroke()
            return true
        }
        return NSCursor(image: img, hotSpot: NSPoint(x: 9, y: 9))
    }
    private static let nwseCursor = FloatView.diagonalCursor(nwse: true)
    private static let neswCursor = FloatView.diagonalCursor(nwse: false)

    func updateResizeCursor(_ edge: ResizeEdge) {
        gripL.opacity = edge == .corner ? 0.9 : 0.35
        guard edge != activeCursor else { return }
        activeCursor = edge
        switch edge {
        case .none: NSCursor.arrow.set()
        case .horiz: NSCursor.resizeLeftRight.set()
        case .vert: NSCursor.resizeUpDown.set()
        case .corner:
            // br/tl 用 ↖↘，bl/tr 用 ↗↙
            let nwse = (right && bottom) || (!right && !bottom)
            (nwse ? FloatView.nwseCursor : FloatView.neswCursor).set()
        }
    }

    /// 尺寸变更后原地重建卡片尺寸与内部布局（无动画、零拖影）
    func rebuildForResize() {
        tx {
            let wasList = listOpen
            let wasRun = runOpen
            let savedScroll = scrollY
            let savedRunScroll = runScrollY
            buildAll()
            runOpen = wasRun
            scrollY = savedScroll
            runScrollY = savedRunScroll
            applyAll(animated: false)
            if wasList { handoff() }
            settle(root); settle(backRoot); settle(maskG)
            syncGlass()
        }
    }

    func saveFloatSize() {
        UserDefaults.standard.set(Double(CARD_W), forKey: "diting.floatWidth")
        UserDefaults.standard.set(Double(LIST_MAX_H), forKey: "diting.floatListMaxH")
        UserDefaults.standard.set(Double(CARD_EXTRA_H), forKey: "diting.floatExtraH")
        ctl?.note?("悬浮窗尺寸已记住：宽 \(Int(CARD_W))，额外高 \(Int(CARD_EXTRA_H))，列表高 \(Int(LIST_MAX_H))")
    }

    func poll() {
        guard let w = window else { return }
        let p = viewPoint(w.convertPoint(fromScreen: NSEvent.mouseLocation))
        let inside = fwContains(p) || dragging || resizing != .none
        if w.ignoresMouseEvents == inside { w.ignoresMouseEvents = !inside }
        if resizing == .none && !dragging {
            updateResizeCursor(inside ? resizeEdge(at: p) : .none)
        }
        tx {
            if mode == .bar {
                if !inside {
                    barNeedLeave = false
                    cancel("barHover")
                } else if !barNeedLeave && timers["barHover"] == nil {
                    later("barHover", 0.05) { [weak self] in self?.revealFromBar() }
                }
            }
            if inside != insideFW { insideFW = inside; fwHover(inside) }
            updateHover(inside && resizing == .none ? p : nil)
        }
    }

    /// 进出整个悬浮窗：停/启自动收起，叠层微微张开
    func fwHover(_ on: Bool) {
        if mode == .card {
            if on { stopAuto() } else { startAuto() }
        }
        let open = on && mode == .card && !listOpen
        let k: CGFloat = bottom ? -1 : 1
        st1.ty(open ? 3 * k : 0, 0.35, timing: Motion.springy)
        st2.ty(open ? 7 * k : 0, 0.35, timing: Motion.springy)
    }

    func rootOf(_ l: CALayer) -> CALayer {
        var c = l
        while c.name != "root", let s = c.superlayer { c = s }
        return c
    }

    func depth(_ l: CALayer) -> Int { var n = 0; var c: CALayer? = l; while let x = c, x.name != "root" { n += 1; c = x.superlayer }; return n }

    /// 鼠标下的所有可交互层（最深的在前）
    func hots(at p: CGPoint) -> [Hot] {
        let inShell = shellRect().contains(p)
        var res: [(Hot, Int)] = []
        for h in Hot.all.allObjects where h.live && (h.onClick != nil || h.onHover != nil) {
            let r = rootOf(h)
            if r !== backRoot && !inShell { continue }
            if r === backRoot && inShell { continue }   // 叠层卡藏在壳体后的部分不接悬停/点击
            guard h.convert(h.bounds, to: r).contains(p) else { continue }
            if let c = h.clip, !c.convert(c.bounds, to: rootOf(c)).contains(p) { continue }
            res.append((h, depth(h)))
        }
        return res.sorted { $0.1 > $1.1 }.map { $0.0 }
    }

    func updateHover(_ p: CGPoint?) {
        let hs = p.map { hots(at: $0) } ?? []
        let ids = Set(hs.map { ObjectIdentifier($0) })
        for h in hovered where !ids.contains(ObjectIdentifier(h)) { h.hovering = false; h.onHover?(false) }
        for h in hs where !h.hovering { h.hovering = true; h.onHover?(true) }
        hovered = hs
    }

    /// 钉住时哪儿能拖：胶囊、点整块都能拖；卡片只有头部空白处（按钮除外）
    func canDrag(_ p: CGPoint, _ h: Hot?) -> Bool {
        guard pinned else { return false }
        if mode != .card { return true }
        if let h, h !== capG, h !== dotG { return false }
        let r = shellRect()
        return p.y - r.minY < 42 && r.contains(p)
    }

    override func mouseDown(with e: NSEvent) {
        let p = viewPoint(e.locationInWindow)
        let edge = resizeEdge(at: p)
        if edge != .none {
            // 双击自由角/边：一键恢复默认尺寸并记住
            if e.clickCount == 2 {
                CARD_W = CARD_W_DEFAULT
                LIST_MAX_H = LIST_H_DEFAULT
                CARD_EXTRA_H = 0
                rebuildForResize()
                saveFloatSize()
                return
            }
            resizing = edge
            resizeStartMouse = NSEvent.mouseLocation
            resizeStartW = CARD_W
            resizeStartH = LIST_MAX_H
            resizeStartExtraH = CARD_EXTRA_H
            updateResizeCursor(edge)
            stopAuto()
            return
        }
        tx {
            pressed = hots(at: p).first { $0.onClick != nil }
            if let h = pressed, h.press < 1 { h.pressScale(h.press) }
        }
        dragging = false
        downAt = canDrag(p, pressed) ? NSEvent.mouseLocation : nil
        winAt = window?.frame.origin ?? .zero
    }

    override func mouseDragged(with e: NSEvent) {
        if resizing != .none {
            let m = NSEvent.mouseLocation
            let dx = m.x - resizeStartMouse.x
            let dy = m.y - resizeStartMouse.y
            var changed = false
            if resizing == .horiz || resizing == .corner {
                // 贴右边时往左拉是加宽（-dx），贴左边时往右拉是加宽（+dx）
                let deltaW = right ? -dx : dx
                let nextW = min(CARD_W_MAX, max(CARD_W_MIN, (resizeStartW + deltaW).rounded()))
                if abs(nextW - CARD_W) >= 1 {
                    CARD_W = nextW
                    changed = true
                }
            }
            if resizing == .vert || resizing == .corner {
                // 屏幕坐标 y 向上：贴底边时往上拉是加高（+dy），贴顶边时往下拉是加高（-dy）
                let deltaH = bottom ? dy : -dy
                if listOpen || runOpen {
                    let nextH = min(LIST_H_MAX, max(LIST_H_MIN, (resizeStartH + deltaH).rounded()))
                    if abs(nextH - LIST_MAX_H) >= 1 {
                        LIST_MAX_H = nextH
                        changed = true
                    }
                } else {
                    // 单卡态：实时同步拉高卡片本体（最多 +240pt），同时联动记住列表高度
                    let nextExtra = min(CARD_EXTRA_H_MAX, max(0, (resizeStartExtraH + deltaH).rounded()))
                    if abs(nextExtra - CARD_EXTRA_H) >= 1 {
                        CARD_EXTRA_H = nextExtra
                        LIST_MAX_H = min(LIST_H_MAX, max(LIST_H_MIN, LIST_H_DEFAULT + nextExtra))
                        changed = true
                    }
                }
            }
            if changed { rebuildForResize() }
            return
        }
        guard let d0 = downAt, let w = window else { return }
        let m = NSEvent.mouseLocation
        let dx = m.x - d0.x, dy = m.y - d0.y
        if !dragging {
            guard hypot(dx, dy) > 3 else { return }
            dragging = true
            tx { if let h = pressed, h.press < 1 { h.pressScale(1) }; pressed = nil }
            stopAuto()
        }
        w.setFrameOrigin(CGPoint(x: winAt.x + dx, y: winAt.y + dy))
    }

    override func mouseUp(with e: NSEvent) {
        let p = viewPoint(e.locationInWindow)
        if resizing != .none {
            resizing = .none
            saveFloatSize()
            updateResizeCursor(resizeEdge(at: p))
            return
        }
        downAt = nil
        if dragging { dragging = false; ctl?.snap(); return }
        tx {
            guard let h = pressed else { return }
            pressed = nil
            if h.press < 1 { h.pressScale(1) }
            if hots(at: p).contains(where: { $0 === h }) { h.onClick?() }
        }
    }

    // MARK: - 键盘（和 web/panel.js 的 keys / esc 一致）

    override func keyDown(with e: NSEvent) {
        let ch = e.charactersIgnoringModifiers?.lowercased() ?? ""
        let mods = e.modifierFlags.intersection([.command, .control, .option])
        if mods.contains(.command) && ch == "o" { ctl?.openMain(); return }
        if !mods.isEmpty { super.keyDown(with: e); return }
        let code = e.keyCode
        let esc = code == 53, enter = code == 36 || code == 76, up = code == 126, down = code == 125, left = code == 123, rightK = code == 124
        var handled = true
        tx {
            if esc {
                if snzOpen { toggleSnz() } else if runOpen { toggleRun(false) } else if listOpen { closeList(nil) }
                else if mode == .card { collapse() }
                return
            }
            if mode != .card { if enter || ch == " " { expand(nil) } else { handled = false }; return }
            if snzOpen, let n = Int(ch), (1...5).contains(n) { snooze(n - 1); return }
            if ch == "r" { toggleDrawer(.run); return }
            if ch == "h" { toggleDrawer(.recent); return }
            if ch == "/" { stopAuto(); ctl?.openSearch(); return }
            if listOpen {
                guard !items.isEmpty else { return }
                if down || ch == "j" || up || ch == "k" {
                    let old = cur
                    let nx = (down || ch == "j") ? min(items.count - 1, cur + 1) : max(0, cur - 1)
                    guard nx != old else { return }
                    handoff()   // 先交还当前行的标题（按旧 cur），再换行；反过来旧行的字会一直是透明的
                    cur = nx
                    if let oldItem = items[safe: old] { rows[oldItem.key]?.isCur = false }
                    if let curItem = items[safe: cur] { rows[curItem.key]?.isCur = true }
                    let vh = listG.bounds.height, top = LIST_PAD_T + CGFloat(cur) * ROW_STRIDE
                    if top < scrollY || top + ROW_H > scrollY + vh {
                        scrollY = max(0, min(top - vh / 2 + ROW_H / 2, scrollL.bounds.height - vh))
                        scrollL.spring(origin: CGPoint(x: 0, y: -scrollY), animated: true)
                        updateFades()
                    }
                } else if enter { closeList(nil); go() }
                else if ch == "l" { closeList(nil) }
                else if ch == "e" { done(cur, fromList: true) }
                else { handled = false }
                return
            }
            if rightK || ch == "j" { page(1) }
            else if left || ch == "k" { page(-1) }
            else if enter || ch == "o" { go() }
            else if ch == "e" { done() }
            else if ch == "h" { if items.indices.contains(cur) { toggleSnz() } }
            else if ch == "l" { openList() }
            else if ch == "z" { undo() }
            else { handled = false }
        }
        if !handled { super.keyDown(with: e) }
    }

    override func scrollWheel(with e: NSEvent) {
        tx {
            let dy = e.hasPreciseScrollingDeltas ? e.scrollingDeltaY : e.scrollingDeltaY * 10
            let p = viewPoint(e.locationInWindow)
            if runOpen, runG.convert(runG.bounds, to: root).contains(p) {
                // 在跑栏自己滚，不去摊开在等的列表
                let vh = runG.bounds.height, ch = runScroll.bounds.height
                runScrollY = max(0, min(runScrollY - dy, ch - vh))
                runScroll.frame.origin.y = -runScrollY
                updateRunFades(vh: vh)
                return
            }
            if mode == .card && !listOpen && items.count >= 2 {
                // 在单张卡片上滚一下滚轮 = 摊开全部
                if CACurrentMediaTime() < wheelHold { return }
                wheelAcc += abs(dy)
                if wheelAcc > 24 { openList() }
            } else if listOpen {
                handoff()
                scrollY -= dy
                let ch = scrollL.bounds.height, vh = listG.bounds.height
                scrollY = max(0, min(scrollY, ch - vh))
                scrollL.frame.origin.y = -scrollY
                updateFades()
            }
        }
    }

    /// 换贴的角（钉住后拖到别的角）：所有东西按新角原地摆好，不播动画
    func setCorner(_ c: String) {
        guard c != corner else { return }
        corner = c
        tx {
            renderCap(animated: false)
            layout(animated: false)
            for l in [st1, st2] { l.transform = CATransform3DIdentity }
            settle(root); settle(backRoot); settle(maskG)
        }
    }

    /// 去掉所有一次性动画，直接落到终点（保留循环的脉冲与呼吸）
    func settle(_ l: CALayer) {
        for k in l.animationKeys() ?? [] where !k.hasPrefix("pulse") { l.removeAnimation(forKey: k) }
        l.sublayers?.forEach(settle)
        if let m = l.mask { settle(m) }
    }

    /// 液态彩色背景的极缓慢丝绸流动动效（reduceMotion 时静止在 1.14x）
    func applyFlowAnimation() {
        themeBgL.removeAnimation(forKey: "pulse.flow")
        guard Theme.current.hasImage else {
            themeBgL.transform = CATransform3DIdentity
            return
        }
        if DS.reduceMotion {
            themeBgL.transform = CATransform3DMakeScale(1.14, 1.14, 1)
            return
        }
        themeBgL.transform = CATransform3DMakeScale(1.18, 1.18, 1)
        let sc = CABasicAnimation(keyPath: "transform.scale")
        sc.fromValue = 1.12; sc.toValue = 1.26
        let tx = CABasicAnimation(keyPath: "transform.translation.x")
        tx.fromValue = -16; tx.toValue = 16
        let ty = CABasicAnimation(keyPath: "transform.translation.y")
        ty.fromValue = -12; ty.toValue = 12
        let rot = CABasicAnimation(keyPath: "transform.rotation.z")
        rot.fromValue = -0.035; rot.toValue = 0.035
        let grp = CAAnimationGroup()
        grp.animations = [sc, tx, ty, rot]
        grp.duration = 16
        grp.autoreverses = true
        grp.repeatCount = .infinity
        grp.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        themeBgL.add(grp, forKey: "pulse.flow")
    }

    /// 菜单切换主题后立刻生效
    func reloadTheme() {
        Theme.dark = Theme.current.isDark
        tx {
            let wasList = listOpen
            let wasRun = runOpen
            let savedScroll = scrollY
            let savedRunScroll = runScrollY
            buildAll()
            runOpen = wasRun
            scrollY = savedScroll
            runScrollY = savedRunScroll
            applyAll(animated: false)
            if wasList { handoff() }
            settle(root); settle(backRoot); settle(maskG)
            syncGlass()
        }
    }

    // MARK: - 外观（深浅色）

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        let d = Theme.resolveDark(appearance: effectiveAppearance)
        guard d != Theme.dark else { return }
        Theme.dark = d
        tx {
            let wasList = listOpen
            buildAll()
            applyAll(animated: false)
            if wasList { handoff() }
            settle(root); settle(backRoot)
        }
    }
}


extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}
