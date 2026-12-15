// 悬浮窗里的几个部件：数字滚动、卡片正文、列表行、按钮、小圆片。

/// 还在跑的会话数（「都处理完了」下面那行字用）
var floatRunning = 0
import AppKit
import QuartzCore

extension CALayer {
    /// 竖向偏移到 to（非叠加，从呈现值接着走）。from 给定时强制从那里开始。
    func ty(_ to: CGFloat, _ dur: Double, delay: Double = 0, from: CGFloat? = nil, timing: CAMediaTimingFunction = Motion.morph) {
        let cur = (presentation()?.value(forKeyPath: "transform.translation.y") as? CGFloat) ?? 0
        let start = from ?? cur
        removeAnimation(forKey: "ty")
        transform = CATransform3DMakeTranslation(0, to, 0)
        guard abs(start - to) > 0.01, dur > 0 else { return }
        let a = CABasicAnimation(keyPath: "transform.translation.y")
        a.fromValue = start; a.toValue = to
        a.duration = dur; a.timingFunction = timing
        if delay > 0 { a.beginTime = CACurrentMediaTime() + delay; a.fillMode = .backwards }
        add(a, forKey: "ty")
    }

    /// 背景色过渡（从呈现值开始）
    func bg(_ c: CGColor?, _ dur: Double = 0.12) {
        let from = presentation()?.backgroundColor ?? backgroundColor
        removeAnimation(forKey: "bg")
        backgroundColor = c
        guard dur > 0 else { return }
        let a = CABasicAnimation(keyPath: "backgroundColor")
        a.fromValue = from; a.toValue = c; a.duration = dur
        add(a, forKey: "bg")
    }
}

// MARK: - 数字滚动（变了就旧的往上滚走、新的从下面滚上来）

final class Roll: L {
    var font = F.num(13, .semibold)
    var color: CGColor = C.tx
    var lh: CGFloat = 20
    private var curT: TextLayer?
    private(set) var value = ""

    override init() { super.init(); masksToBounds = true }
    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError() }

    @discardableResult
    func set(_ v: String, animated: Bool, force: Bool = false) -> CGFloat {
        if v == value, let c = curT, !force { return c.size.width }
        let old = curT
        let t = TextLayer()
        let sz = t.set(v, font, color, lh: lh)
        t.frame = CGRect(x: 0, y: 0, width: sz.width, height: lh)
        addSublayer(t)
        curT = t
        bounds = CGRect(x: 0, y: 0, width: sz.width, height: lh)
        if let old {
            if animated && v != value {
                old.frame.origin.y = -lh
                old.addSpring("position.y", lh)   // 叠加从原位滑上去（这里用弹簧感觉更软）
                old.fade(0, 0.32)
                t.slide(dy: lh, 0.32, timing: Motion.ease)
                t.opacity = 1
                let a = CABasicAnimation(keyPath: "opacity"); a.fromValue = 0; a.toValue = 1; a.duration = 0.32
                t.add(a, forKey: "in")
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { old.removeFromSuperlayer() }
            } else {
                old.removeFromSuperlayer()
            }
        }
        value = v
        return sz.width
    }
}

// MARK: - 卡片正文：来源行 + 标题 + 「要你定」
// 标题和来源行是「共享元素」：摊开列表时，它们原地缩小/挪到当前那一行的位置，变成行标题和行来源。

let ROW_H: CGFloat = 55, ROW_STRIDE: CGFloat = 56, LIST_PAD_T: CGFloat = 4
var INNER_W: CGFloat { CARD_W - 28 }
var ROW_W: CGFloat { CARD_W - 12 }
var LT_W: CGFloat { CARD_W - 117 }
let TITLE_SCALE: CGFloat = 13 / 15.5

final class Body: L {
    let metaBox = L(), cardMeta = L(), rowMeta = L()
    let titleBox = L(), h3 = TextLayer(), lt = TextLayer()
    let dec = L(), decLabel = TextLayer(), decText = TextLayer()
    let done = L(), ring = L(), check = Icon()
    var titleScale = ScalarSpring()
    var height: CGFloat = 0
    var isDone = false
    var item: FItem?

    static let titleCard = CGPoint(x: 14, y: 31.25)
    static let metaCard = CGPoint(x: 14, y: 6)
    /// 列表第 i 行里，行标题 / 行来源相对正文层的位置
    static func titleRow(_ i: Int, scroll: CGFloat) -> CGPoint { CGPoint(x: 40, y: LIST_PAD_T + CGFloat(i) * ROW_STRIDE + 8 - scroll) }
    static func metaRow(_ i: Int, scroll: CGFloat) -> CGPoint { CGPoint(x: 40, y: LIST_PAD_T + CGFloat(i) * ROW_STRIDE + 29.5 - scroll) }

    override init() {
        super.init()
        titleBox.anchorPoint = .zero
        metaBox.anchorPoint = .zero
        for l in [metaBox, titleBox, dec, done] as [CALayer] { addSublayer(l) }
        metaBox.addSublayer(cardMeta); metaBox.addSublayer(rowMeta)
        titleBox.addSublayer(h3); titleBox.addSublayer(lt)
        dec.addSublayer(decLabel); dec.addSublayer(decText)
        done.addSublayer(ring); ring.addSublayer(check)
        rowMeta.opacity = 0; lt.opacity = 0
    }
    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError() }

    func fill(_ it: FItem?) {
        item = it
        cardMeta.sublayers?.forEach { $0.removeFromSuperlayer() }
        rowMeta.sublayers?.forEach { $0.removeFromSuperlayer() }
        done.sublayers?.filter { $0 !== ring }.forEach { $0.removeFromSuperlayer() }
        guard let it else {
            isDone = true
            for l in [metaBox, titleBox, dec] { l.isHidden = true }
            done.isHidden = false
            done.frame = CGRect(x: 0, y: 0, width: CARD_W, height: 134.5)
            ring.frame = CGRect(x: (CARD_W - 44) / 2, y: 22, width: 44, height: 44)
            ring.cornerRadius = 22; ring.backgroundColor = C.doneRing
            check.set(P.bigCheck, size: 22, stroke: 2.4, color: C.ok, view: 24)
            check.frame = CGRect(x: 11, y: 11, width: 22, height: 22)
            let b = TextLayer(); b.set("都处理完了", F.s(15, .semibold), C.tx, lh: 22.5, maxW: INNER_W, align: .center)
            b.frame = CGRect(x: 14, y: 76, width: INNER_W, height: 22.5)
            let sub = floatRunning > 0 ? "\(floatRunning) 个会话还在跑，有动静再叫你" : "有动静再叫你"
            let s = TextLayer(); s.set(sub, F.s(12), C.tx3, lh: 18, maxW: INNER_W, align: .center)
            s.frame = CGRect(x: 14, y: 98.5, width: INNER_W, height: 18)
            done.addSublayer(b); done.addSublayer(s)
            height = 134.5
            return
        }
        isDone = false
        for l in [metaBox, titleBox, dec] { l.isHidden = false }
        done.isHidden = true

        // 卡片来源行：优先级 · 来源 · 项目 ………… 为什么 · 多久
        let sc = F.s(11.5), mid: CGFloat = 8.6
        let srcG = L()
        let sd = srcDot(it.src)
        let sn = text(it.src, sc, C.tx2, lh: 17.25)
        srcG.bounds = CGRect(x: 0, y: 0, width: 13 + 5 + sn.size.width, height: 17.25)
        hstack(srcG, [(sd, 5), (sn, 0)], x: 0, midY: mid)
        // 右边「为什么 · 多久」先量好，左边项目名只能用剩下的宽度，不然两段会撞在一起
        let w = text("\(WHY[it.why] ?? "") · \(agoLong(it.since))", F.s(11.5, .medium), C.why(it.why), lh: 17.25)
        var parts: [(CALayer, CGFloat)] = [
            (priIcon(it.p ?? -1, auto: it.auto), 6), (text(pName(it.p, auto: it.auto), sc, C.tx3, lh: 17.25), 6), (text("·", sc, C.tx3, lh: 17.25), 6), (srcG, 6),
        ]
        if !it.proj.isEmpty && it.proj != it.src {
            let used = parts.reduce(CGFloat(0)) { $0 + $1.0.bounds.width + $1.1 }
            let dot = text("·", sc, C.tx3, lh: 17.25)
            let room = INNER_W - w.size.width - 12 - used - dot.size.width - 6
            if room >= 28 { parts += [(dot, 6), (text(it.proj, sc, C.tx3, lh: 17.25, maxW: min(160, room)), 0)] }
        }
        hstack(cardMeta, parts, x: 0, midY: mid)
        cardMeta.addSublayer(w)
        w.frame.origin = CGPoint(x: INNER_W - w.size.width, y: 0)
        cardMeta.frame = CGRect(x: 0, y: 0, width: INNER_W, height: 17.25)
        Body.buildRowMeta(rowMeta, it)
        metaBox.bounds = CGRect(x: 0, y: 0, width: INNER_W, height: 17.25)

        // 标题：卡片版 15.5 粗体可换行（拉高时自动放宽最大行数）；行版按 15.5 画好再整体缩到 13
        let extraLines = Int(max(0, CARD_EXTRA_H) / 40)
        h3.set(it.title, F.s(15.5, .semibold), C.tx, lh: 21.7, maxW: INNER_W, lines: min(6, 3 + extraLines), glassShadow: true)
        lt.set(it.title, F.s(15.5, .medium), C.tx, lh: 19.5 / TITLE_SCALE, maxW: LT_W / TITLE_SCALE, glassShadow: true)
        h3.frame.origin = .zero
        lt.frame.origin = .zero
        titleBox.bounds = CGRect(x: 0, y: 0, width: INNER_W, height: h3.size.height)

        dec.isHidden = it.need.isEmpty
        if it.need.isEmpty { height = Body.titleCard.y + h3.size.height + 2; return }
        decLabel.set("要你定", F.s(11, .semibold), C.decLabel, lh: 17.6)
        decLabel.frame.origin = CGPoint(x: 12, y: 9)
        decText.set(it.need, F.s(12.5), C.decText, lh: 20, maxW: CARD_W - 48, lines: min(8, 3 + extraLines))
        decText.frame.origin = CGPoint(x: 12, y: 9 + 17.6 + 2)
        let decH = 9 + 17.6 + 2 + decText.size.height + 9
        let decY = Body.titleCard.y + h3.size.height + 10
        // 同心圆：外框 22pt - 左右内缩 12pt = 10pt (radius.sm)
        dec.frame = CGRect(x: 12, y: decY, width: CARD_W - 24, height: decH)
        dec.cornerRadius = DS.Radius.concentric(outer: DS.Radius.xl2, inset: DS.Space.s3)
        dec.cornerCurve = .continuous
        dec.backgroundColor = C.decBg
        dec.borderWidth = 0.5
        dec.borderColor = C.cardSubtle
        height = decY + decH
    }

    static func buildRowMeta(_ into: CALayer, _ it: FItem) {
        let sc = F.s(11.5), mid: CGFloat = 8.6
        hstack(into, [
            (srcDot(it.src, size: 12), 5), (text(it.proj.isEmpty ? it.src : it.proj, sc, C.tx3, lh: 17.25, maxW: 100), 5), (text("·", sc, C.tx3, lh: 17.25), 5),
            (text(WHY[it.why] ?? "", F.s(11.5, .medium), C.why(it.why), lh: 17.25), 5),
            (text("·", sc, C.tx3, lh: 17.25), 5), (text(agoLong(it.since), sc, C.tx3, lh: 17.25), 0),
        ], x: 0, midY: mid)
        into.frame = CGRect(x: 0, y: 0, width: LT_W, height: 17.25)
    }

    /// 放到卡片位置 / 列表某一行的位置（共享元素的两个落点）。
    /// 标题和来源行各自只显示一份：一开始就换成目标形态的那份（摊开＝单行行标题，收回＝卡片大标题），
    /// 然后只做位移 + 缩放。以前两份交叉淡化，中途两份字叠在一起，看着像重影。
    func place(list: Bool, row: Int, scroll: CGFloat, animated: Bool) {
        titleBox.spring(origin: list ? Body.titleRow(row, scroll: scroll) : Body.titleCard, animated: animated)
        metaBox.spring(origin: list ? Body.metaRow(row, scroll: scroll) : Body.metaCard, animated: animated)
        let tb = titleBox
        titleScale.go(titleBox, "transform.scale", to: list ? TITLE_SCALE : 1, animated: animated) { s in
            tb.transform = CATransform3DMakeScale(s, s, 1)
        }
        for (l, on) in [(h3, !list), (lt, list)] as [(CALayer, Bool)] {
            l.removeAnimation(forKey: "fade"); l.opacity = on ? 1 : 0
        }
        // 来源行：卡片版在标题上面、行版在标题下面，一起挪会在半路和标题交叉叠字。
        // 所以旧的那份先在前 25% 淡掉，新的那份过了一半才淡进来——两份永远不同时出现，交叉那段是空的
        let (out, inn) = list ? (cardMeta, rowMeta) : (rowMeta, cardMeta)
        let wasOut = (out.presentation()?.opacity ?? out.opacity)
        for l in [out, inn] { l.removeAnimation(forKey: "fade"); l.removeAnimation(forKey: "x") }
        out.opacity = 0; inn.opacity = 1
        guard animated else { return }
        let dur = 0.42
        let o = CAKeyframeAnimation(keyPath: "opacity")
        o.values = [wasOut, 0, 0]; o.keyTimes = [0, 0.12, 1]; o.duration = dur
        out.add(o, forKey: "x")
        let n = CAKeyframeAnimation(keyPath: "opacity")
        n.values = [0, 0, 1]; n.keyTimes = [0, 0.5, 1]; n.duration = dur
        n.timingFunctions = [CAMediaTimingFunction(name: .linear), Motion.ease]
        inn.add(n, forKey: "x")
    }

    /// 瞬移到某个落点：先清掉还在跑的叠加弹簧，不然残留的增量会把它拽偏（点非第一行时的跳动就是这个）
    func snap(list: Bool, row: Int, scroll: CGFloat) {
        titleBox.removeAllAnimations(); metaBox.removeAllAnimations()
        place(list: list, row: row, scroll: scroll, animated: false)
    }

    func playDone() {
        let a = CABasicAnimation(keyPath: "transform.scale")
        a.fromValue = 0.4; a.toValue = 1; a.duration = 0.45; a.timingFunction = Motion.springy
        ring.add(a, forKey: "pop")
        check.strokeEnd = 1
        let s = CABasicAnimation(keyPath: "strokeEnd")
        s.fromValue = 0; s.toValue = 1; s.duration = 0.4; s.timingFunction = Motion.ease
        s.beginTime = CACurrentMediaTime() + 0.15; s.fillMode = .backwards
        check.add(s, forKey: "draw")
    }
}

// MARK: - 列表行：一件两行，悬停时右侧滑出「看过了 / 稍后」

final class Row: Hot {
    let id: String
    let bg = L(), bar = L(), lt = TextLayer(), lm = L(), qa = L()
    let qDone = Hot(), qSnz = Hot()
    var pi: L
    var isCur = false { didSet { refreshBg(0.12) } }

    init(_ it: FItem) {
        id = it.key
        pi = priIcon(it.p ?? -1, auto: it.auto)
        super.init()
        press = 0.985
        bounds = CGRect(x: 0, y: 0, width: ROW_W, height: ROW_H)
        bg.frame = bounds; bg.cornerRadius = DS.Radius.sm; bg.cornerCurve = .continuous
        bar.frame = CGRect(x: 0, y: 10, width: 2.5, height: ROW_H - 20); bar.cornerRadius = 1.25
        bar.backgroundColor = C.acc; bar.opacity = 0
        addSublayer(bg); addSublayer(bar)
        pi.frame.origin = CGPoint(x: 9, y: 10)
        addSublayer(pi)
        lt.set(it.title, F.s(13, .medium), C.tx, lh: 19.5, maxW: LT_W)
        lt.frame.origin = CGPoint(x: 34, y: 8)
        addSublayer(lt)
        Body.buildRowMeta(lm, it)
        lm.frame.origin = CGPoint(x: 34, y: 29.5)
        addSublayer(lm)
        qa.frame = CGRect(x: ROW_W - 8 - 54, y: (ROW_H - 26) / 2, width: 54, height: 26)
        qa.opacity = 0
        qa.transform = CATransform3DMakeTranslation(6, 0, 0)
        addSublayer(qa)
        for (i, (q, path)) in [(qDone, P.check), (qSnz, P.clock)].enumerated() {
            q.frame = CGRect(x: CGFloat(i) * 28, y: 0, width: 26, height: 26)
            q.cornerRadius = 13
            q.backgroundColor = C.qbBg
            q.borderWidth = 0.5; q.borderColor = C.qbRing
            q.press = DS.MotionSpec.iconPressScale
            let ic = Icon(); ic.set(path, size: 13, stroke: 1.9, color: C.tx3)
            ic.frame.origin = CGPoint(x: 6.5, y: 6.5)
            q.addSublayer(ic)
            let ok = i == 0
            q.onHover = { on in
                q.bg(on ? C.qbBgHover : C.qbBg)
                ic.strokeColor = on ? (ok ? C.ok : C.tx) : C.tx3
            }
            qa.addSublayer(q)
        }
        onHover = { [weak self] on in self?.hover(on) }
    }
    override init(layer: Any) { id = (layer as? Row)?.id ?? ""; pi = L(); super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError() }

    func hover(_ on: Bool) {
        refreshBg(0.12)
        qa.fade(on ? 1 : 0, 0.15)
        let a = CABasicAnimation(keyPath: "transform.translation.x")
        a.fromValue = qa.presentation()?.value(forKeyPath: "transform.translation.x") ?? 6
        a.toValue = on ? 0 : 6; a.duration = 0.15; a.timingFunction = Motion.ease
        qa.transform = CATransform3DMakeTranslation(on ? 0 : 6, 0, 0)
        qa.add(a, forKey: "tx")
    }

    func refreshBg(_ d: Double) {
        bg.bg(hovering ? C.sunk : (isCur ? C.curRow : nil), d)
        bar.fade(isCur ? 1 : 0, d)
    }

    func flash() {
        let a = CAKeyframeAnimation(keyPath: "backgroundColor")
        a.values = [C.flashRow, C.flashRow, rgb(0, 0)]
        a.keyTimes = [0, 0.25, 1]; a.duration = 1.4
        bg.add(a, forKey: "flash")
        fade(1, 0.35)
        ty(0, 0.35, from: -6, timing: Motion.ease)
    }
}

/// 底栏「在跑」点开后的一行：来源图标 + 标题 + 项目 · 跑了多久；悬停冒出跳转箭头
let RUN_ROW_H: CGFloat = 44, RUN_PAD: CGFloat = 6

final class RunRow: Hot {
    let id: String
    let bg = L(), go = Icon()
    var item: RItem

    init(_ it: RItem) {
        id = it.key; item = it
        super.init()
        press = 0.985
        bounds = CGRect(x: 0, y: 0, width: ROW_W, height: RUN_ROW_H)
        bg.frame = bounds; bg.cornerRadius = DS.Radius.sm; bg.cornerCurve = .continuous
        addSublayer(bg)
        go.set(P.go, size: 13, stroke: 1.9, color: C.tx3)
        go.frame.origin = CGPoint(x: ROW_W - 12 - 13, y: (RUN_ROW_H - 13) / 2)
        go.opacity = 0
        addSublayer(go)
        fill(it)
        onHover = { [weak self] on in
            guard let s = self else { return }
            s.bg.bg(on ? C.sunk : nil, 0.12)
            s.go.fade(on ? 1 : 0, 0.15)
            s.go.strokeColor = on ? C.tx : C.tx3
        }
    }
    override init(layer: Any) { id = (layer as? RunRow)?.id ?? ""; item = (layer as? RunRow)?.item ?? RItem(key: "", title: "", proj: "", src: "", detail: "", mayBlock: false); super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError() }

    /// 换内容（同一个会话，标题或跑了多久变了）
    func fill(_ it: RItem) {
        item = it
        sublayers?.filter { $0 !== bg && $0 !== go }.forEach { $0.removeFromSuperlayer() }
        let d = srcDot(it.src, size: 16)
        d.frame.origin = CGPoint(x: 10, y: (RUN_ROW_H - 16) / 2)
        addSublayer(d)
        let t = text(it.title, F.s(12.5, .medium), C.tx, lh: 18, maxW: ROW_W - 34 - 34)
        t.frame.origin = CGPoint(x: 34, y: 4.5)
        addSublayer(t)
        let meta = L()
        let sc = F.s(11)
        var parts: [(CALayer, CGFloat)] = []
        parts.append((text(it.src, sc, C.tx3, lh: 16.5, maxW: 90), 5))
        if !it.proj.isEmpty {
            parts.append((text("·", sc, C.tx3, lh: 16.5), 5))
            parts.append((text(it.proj, sc, C.tx3, lh: 16.5, maxW: 110), 5))
        }
        if !it.detail.isEmpty {
            parts.append((text("·", sc, C.tx3, lh: 16.5), 5))
            parts.append((text(it.detail, it.mayBlock ? F.s(11, .medium) : sc, it.mayBlock ? C.warn : C.tx3, lh: 16.5, maxW: 200), 0))
        }
        hstack(meta, parts, x: 0, midY: 8.25)
        meta.frame = CGRect(x: 34, y: 23, width: ROW_W - 34 - 34, height: 16.5)
        meta.masksToBounds = true
        addSublayer(meta)
        insertSublayer(go, above: meta)
    }
}

// MARK: - 按钮

/// 圆形玻璃图标按钮（默认 28×28pt，对齐 size.control.sm + Circle()）
final class IconBtn: Hot {
    let bgL = L(), icon = Icon()
    var path: CGPath = P.list
    var on = false { didSet { refresh() } }
    var iconSize: CGFloat = 13.5

    init(_ path: CGPath, size: CGFloat = DS.Control.sm) {
        super.init()
        self.path = path
        press = DS.MotionSpec.iconPressScale
        bounds = CGRect(x: 0, y: 0, width: size, height: size)
        bgL.frame = bounds
        bgL.cornerRadius = size / 2
        bgL.borderWidth = 0.5
        addSublayer(bgL); addSublayer(icon)
        onHover = { [weak self] on in
            guard let s = self else { return }
            s.refresh()
            if !DS.reduceMotion {
                s.pressScale(on ? DS.MotionSpec.iconHoverScale : 1.0)
            }
        }
        refresh()
    }
    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError() }

    func setPath(_ p: CGPath) { path = p; refresh() }

    func refresh() {
        let col = on ? C.acc : (hovering ? C.tx : C.tx3)
        icon.set(path, size: iconSize, stroke: 1.7, color: col, fill: on && path === P.pin)
        icon.frame.origin = CGPoint(x: (bounds.width - iconSize) / 2, y: (bounds.height - iconSize) / 2)
        bgL.bg(on ? C.accSoft : (hovering ? C.sunkHover : (bounds.width >= DS.Control.sm ? C.sunk : nil)))
        bgL.borderColor = on ? C.accSoft : (hovering || bounds.width >= DS.Control.sm ? C.cardSubtle : nil)
    }
}

/// 文字玻璃按钮（去对话 / 看过了 / 稍后：高度收敛至 size.control.md = 36pt，圆角 radius.sm = 10pt 连续曲率）
final class Btn: Hot {
    let bgL = L(), label = TextLayer(), icon = Icon(), chev = Icon()
    let primary: Bool
    var iconPath: CGPath?
    var title = ""
    var hasChev = false
    var open = false { didSet { refresh(); rotateChev() } }

    init(primary: Bool) {
        self.primary = primary
        super.init()
        press = DS.MotionSpec.pressScale
        bgL.cornerRadius = DS.Radius.sm
        bgL.cornerCurve = .continuous
        bgL.borderWidth = primary ? 0 : 0.5
        addSublayer(bgL); addSublayer(icon); addSublayer(label); addSublayer(chev)
        onHover = { [weak self] on in
            guard let s = self else { return }
            s.refresh()
            if !DS.reduceMotion {
                s.pressScale(on ? DS.MotionSpec.hoverScale : 1.0)
            }
        }
    }
    override init(layer: Any) { primary = false; super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError() }

    /// 返回按钮自然宽度
    @discardableResult
    func set(_ title: String, icon: CGPath?, chev: Bool) -> CGFloat {
        self.title = title; iconPath = icon; hasChev = chev
        let sz = label.set(title, F.s(primary ? 13 : 12.5, primary ? .semibold : .medium), C.tx, lh: 18)
        return 12 + (icon != nil ? 13 + 6 : 0) + sz.width + (chev ? 6 + 10 : 0) + 12
    }

    func layout(width: CGFloat) {
        bounds = CGRect(x: 0, y: 0, width: width, height: DS.Control.md)
        bgL.frame = bounds
        refresh()
    }

    func refresh() {
        let fg: CGColor = primary ? C.priTx : (open ? C.accInk : C.tx)
        label.set(title, F.s(primary ? 13 : 12.5, primary ? .semibold : .medium), fg, lh: 18)
        let cw = (iconPath != nil ? 13 + 6 : 0) + label.size.width + (hasChev ? 6 + 10 : 0)
        var x = (bounds.width - cw) / 2
        if let p = iconPath {
            icon.isHidden = false
            icon.set(p, size: 13, stroke: 1.9, color: fg)
            icon.frame.origin = CGPoint(x: x, y: (DS.Control.md - 13) / 2); x += 19
        } else { icon.isHidden = true }
        label.frame.origin = CGPoint(x: x, y: (DS.Control.md - 18) / 2); x += label.size.width + 6
        chev.isHidden = !hasChev
        if hasChev {
            let t = chev.transform
            chev.transform = CATransform3DIdentity
            chev.set(P.down, size: 10, stroke: 1.9, color: fg)
            chev.frame.origin = CGPoint(x: x, y: (DS.Control.md - 10) / 2)
            chev.transform = t
        }
        let b: CGColor? = primary ? (hovering ? C.priBgHover : C.priBg) : (open ? C.accSoft : (hovering ? C.sunkHover : C.sunk))
        bgL.bg(b, DS.MotionSpec.hoverDuration)
        bgL.borderColor = primary ? nil : (open ? C.accSoft : C.cardSubtle)
        // Primary Glass Button 柔光投影（components.md §1）
        if primary {
            bgL.shadowColor = Theme.dark ? DS.white(1) : DS.black(1)
            bgL.shadowOpacity = Theme.dark ? (hovering ? 0.24 : 0.14) : (hovering ? 0.16 : 0.10)
            bgL.shadowRadius = 10
            bgL.shadowOffset = CGSize(width: 0, height: 3)
        } else {
            bgL.shadowOpacity = 0
        }
    }

    private func rotateChev() {
        let from = (chev.presentation()?.value(forKeyPath: "transform.rotation.z") as? CGFloat) ?? 0
        let to: CGFloat = open ? .pi : 0
        chev.removeAnimation(forKey: "rot")
        chev.transform = CATransform3DMakeRotation(to, 0, 0, 1)
        guard !DS.reduceMotion else { return }
        let a = CABasicAnimation(keyPath: "transform.rotation.z")
        a.fromValue = from; a.toValue = to; a.duration = DS.MotionSpec.disclosureDuration; a.timingFunction = DS.MotionSpec.curve
        chev.add(a, forKey: "rot")
    }
}

/// 稍后的时间小圆片（高度收敛至 size.control.sm = 28pt，胶囊圆角）
final class Chip: Hot {
    let label = TextLayer()
    let isDefault: Bool
    let value: Int
    init(_ title: String, value: Int, isDefault: Bool) {
        self.isDefault = isDefault; self.value = value
        super.init()
        press = DS.MotionSpec.pressScale
        let sz = label.set(title, F.s(12, .medium), C.tx, lh: 18)
        bounds = CGRect(x: 0, y: 0, width: sz.width + 20, height: DS.Control.sm)
        cornerRadius = DS.Control.sm / 2
        cornerCurve = .continuous
        borderWidth = 0.5
        backgroundColor = C.chipBg
        label.frame.origin = CGPoint(x: 10, y: (DS.Control.sm - 18) / 2)
        addSublayer(label)
        onHover = { [weak self] _ in self?.refresh() }
        refresh()
    }
    override init(layer: Any) { isDefault = false; value = 0; super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError() }
    func refresh() {
        let hot = hovering
        borderColor = hot ? C.acc : (isDefault ? C.chipDef : C.chipBorder)
        label.set(label.attr?.string ?? "", F.s(12), (hot || isDefault) ? C.accInk : C.tx, lh: 18)
    }
}
