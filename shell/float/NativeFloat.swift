// 原生悬浮窗的控制器：窗口、定位、拉数据、发操作，和外壳（AppDelegate）之间的接口。
// 窗口固定 440×620、透明；外框只是里面的一块，贴着窗口的某个角（tr/tl/br/bl），
// 把窗口摆到「外框那个角正好落在屏幕上的锚点」就行。
import AppKit
import QuartzCore

final class FloatPanel: NSPanel {
    var onEscape: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    // 下面两个角时窗口会伸出屏幕底边一截（透明的阴影留白），别让系统把它推回来
    override func constrainFrameRect(_ r: NSRect, to screen: NSScreen?) -> NSRect { r }
}

final class NativeFloat {
    let panel: FloatPanel
    let view: FloatView
    let base: () -> String
    var pinned = false
    var onClose: (() -> Void)?
    var onOpenMain: (() -> Void)?
    var onOpenSearch: (() -> Void)?
    var onTogglePin: (() -> Void)?
    var onAxGuide: (() -> Void)?
    /// 钉住时拖完吸到了哪个角、在哪块屏幕上（外壳存起来，下次打开还在那里）
    var onSnapped: ((String, NSRect) -> Void)?
    var note: ((String) -> Void)?
    private var timer: Timer?
    private var loading = false
    private var gen = 0
    private let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.connectionProxyDictionary = [:]
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: c)
    }()

    var isVisible: Bool { panel.isVisible }

    init(base: @escaping () -> String) {
        self.base = base
        AppIcons.shared.base = base
        panel = FloatPanel(contentRect: CGRect(x: 0, y: 0, width: WIN_W, height: WIN_H),
                           styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.animationBehavior = .none
        panel.isMovable = false
        panel.isFloatingPanel = true

        let container = NSView(frame: CGRect(x: 0, y: 0, width: WIN_W, height: WIN_H))
        container.wantsLayer = true
        let backHost = GlassHost(frame: container.bounds)
        let backRoot = CALayer()
        backRoot.frame = container.bounds
        backHost.layer = backRoot
        backHost.wantsLayer = true
        let glass = GlassHost(frame: container.bounds)
        glass.wantsLayer = true
        // macOS 26 起用液态玻璃：它的折射和高光长在视图自己的边上，所以不能整窗铺开再裁，
        // 由 FloatView 每帧把它摆到外框的位置；旧系统或 diting.glass=blur 时退回整窗毛玻璃 + 遮罩
        var liquid: NSView?
        if #available(macOS 26.0, *), !DS.glassPrefDisabled {
            let g = NSGlassEffectView(frame: .zero)
            g.style = .clear
            g.isHidden = DS.reduceTransparency
            glass.addSubview(g)
            liquid = g
            Theme.liquid = true
        } else {
            let fx = NSVisualEffectView(frame: glass.bounds)
            fx.material = .hudWindow
            fx.blendingMode = .behindWindow
            fx.state = .active
            fx.autoresizingMask = [.width, .height]
            glass.addSubview(fx)
        }
        Theme.scale = NSScreen.main?.backingScaleFactor ?? 2
        view = FloatView(backRoot: backRoot, glassHost: glass, liquid: liquid)
        container.addSubview(backHost)
        container.addSubview(glass)
        container.addSubview(view)
        panel.contentView = container
        view.ctl = self
    }

    // MARK: - 显示 / 收起

    /// anchor：外框贴角的那个顶点该在屏幕上的位置（屏幕坐标，y 向上）
    func show(corner: String, anchor: NSPoint, pinned: Bool, focus: Bool, key: Bool, startAsBar: Bool = false) {
        self.pinned = pinned
        view.pinned = pinned
        view.focusMode = focus
        view.setCorner(corner)
        tx { view.setMode(startAsBar && !pinned ? .bar : .card, animated: false) }
        applyLevel()
        place(anchor)
        panel.alphaValue = 0
        if key { panel.makeKeyAndOrderFront(nil) } else { panel.orderFrontRegardless() }
        if key { panel.makeFirstResponder(view) }
        view.resumeGlassSync()
        view.startPolling()
        // 数据到了再淡入，免得先闪一下旧内容
        let g = gen + 1; gen = g
        load(first: true) { [weak self] in
            guard let s = self, s.gen == g, s.panel.isVisible else { return }
            NSAnimationContext.runAnimationGroup { c in c.duration = 0.12; s.panel.animator().alphaValue = 1 }
            if !s.pinned && s.view.mode == .card {
                let p = s.view.viewPoint(s.panel.convertPoint(fromScreen: NSEvent.mouseLocation))
                if !s.view.fwContains(p) { tx { s.view.startAuto() } }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
            guard let s = self, s.gen == g, s.panel.isVisible, s.panel.alphaValue < 1 else { return }
            s.panel.alphaValue = 1
        }
        timer?.invalidate()
        let t = Timer(timeInterval: 3, repeats: true) { [weak self] _ in self?.load() }
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    func hide() {
        gen += 1
        timer?.invalidate(); timer = nil
        view.pauseGlassSync()
        view.stopPolling()
        view.stopAuto()
        panel.orderOut(nil)
    }

    func setPinned(_ p: Bool, focus: Bool) {
        let changed = pinned != p
        pinned = p
        view.pinned = p
        tx {
            view.pinB.on = p
            view.renderHead(animated: false)
            if p {
                view.stopAuto()
                if view.mode == .bar { view.expand(nil) }
            } else if changed {
                view.collapseToBar()
            }
        }
        if view.focusMode != focus {
            view.focusMode = focus
            if p && view.mode != .card { tx { view.setMode(focus || view.items.isEmpty ? .dot : .cap) } }
        }
        applyLevel()
    }

    func applyLevel() {
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    }

    /// 窗口原点：外框的锚点（窗口坐标 y 向下）对上屏幕上的 anchor
    func origin(for anchor: NSPoint) -> NSPoint {
        let a = view.anchor
        return NSPoint(x: (anchor.x - a.x).rounded(), y: (anchor.y + a.y - WIN_H).rounded())
    }
    func place(_ anchor: NSPoint) { panel.setFrame(NSRect(origin: origin(for: anchor), size: panel.frame.size), display: false) }

    /// 外框此刻在屏幕上的位置
    func shellOnScreen() -> NSRect {
        let r = view.shellRect(), f = panel.frame
        return NSRect(x: f.minX + r.minX, y: f.maxY - r.maxY, width: r.width, height: r.height)
    }

    // MARK: - 钉住时拖完松手：看外框中心在屏幕哪一半，吸到最近的角

    static func cornerAnchor(_ c: String, in vf: NSRect) -> NSPoint {
        let m: CGFloat = 12
        return NSPoint(x: c.hasSuffix("l") ? vf.minX + m : vf.maxX - m, y: c.hasPrefix("b") ? vf.minY + m : vf.maxY - m)
    }

    func snap() {
        let r = shellOnScreen(), mid = NSPoint(x: r.midX, y: r.midY)
        guard let scr = NSScreen.screens.first(where: { NSMouseInRect(mid, $0.frame, false) }) ?? panel.screen ?? NSScreen.main else { return }
        let vf = scr.visibleFrame
        let c = (mid.y >= vf.midY ? "t" : "b") + (mid.x >= vf.midX ? "r" : "l")
        // 先换角：外框在窗口里换了位置，窗口同时挪一下，让外框在屏幕上原地不动；再整体滑到角上
        let before = r
        view.setCorner(c)
        let now = view.shellRect()
        panel.setFrameOrigin(NSPoint(x: before.minX - now.minX, y: before.maxY - (WIN_H - now.minY)))
        let to = origin(for: NativeFloat.cornerAnchor(c, in: vf))
        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = 0.34
            ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.22, 0.9, 0.24, 1)
            panel.animator().setFrame(NSRect(origin: to, size: panel.frame.size), display: true)
        }
        onSnapped?(c, scr.frame)
    }

    // MARK: - 给 FloatView 用的

    func close() { DispatchQueue.main.async { self.onClose?() } }
    func openMain() { DispatchQueue.main.async { self.onOpenMain?() } }
    func openSearch() { DispatchQueue.main.async { self.onOpenSearch?() } }
    func togglePin() { DispatchQueue.main.async { self.onTogglePin?() } }
    func axGuide() { DispatchQueue.main.async { self.onAxGuide?() } }

    // MARK: - 接口

    func load(first: Bool = false, force: Bool = false, then: (() -> Void)? = nil) {
        if loading && !first && !force { return }
        loading = true
        get("/api/state") { [weak self] st in
            guard let s = self else { return }
            s.loading = false
            guard let st else { then?(); return }
            let waiting = (st["waiting"] as? [[String: Any]]) ?? []
            let runs = (st["running"] as? [[String: Any]]) ?? []
            let amber = runs.filter { $0["mayBlock"] as? Bool == true }.count
            let list = waiting.compactMap(fitem)
            let rs = runs.compactMap(ritem)
            let rc = ((st["recent"] as? [[String: Any]]) ?? []).compactMap(ritem)
            tx {
                if force { s.view.sig = "" }
                s.view.update(list, runs: rs, recent: rc, amber: amber, first: first)
            }
            then?()
        }
    }

    func get(_ path: String, _ done: @escaping ([String: Any]?) -> Void) {
        guard let u = URL(string: base() + path) else { return done(nil) }
        var rq = URLRequest(url: u); rq.timeoutInterval = 5; rq.cachePolicy = .reloadIgnoringLocalCacheData
        session.dataTask(with: rq) { d, _, _ in
            let j = d.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            DispatchQueue.main.async { done(j) }
        }.resume()
    }

    func post(_ path: String, _ body: [String: Any], _ done: @escaping ([String: Any]) -> Void) {
        guard let u = URL(string: base() + path) else { return done([:]) }
        var rq = URLRequest(url: u)
        rq.httpMethod = "POST"; rq.timeoutInterval = 8
        rq.setValue("application/json", forHTTPHeaderField: "Content-Type")
        rq.httpBody = try? JSONSerialization.data(withJSONObject: body)
        session.dataTask(with: rq) { [weak self] d, r, e in
            let code = (r as? HTTPURLResponse)?.statusCode ?? 0
            let j = d.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
            DispatchQueue.main.async {
                if let e {
                    self?.note?("悬浮窗请求出错 \(path)：\(e.localizedDescription)")
                } else if code != 200 || j.isEmpty {
                    let body = d.flatMap { String(data: $0, encoding: .utf8) }?.prefix(200) ?? ""
                    self?.note?("悬浮窗请求异常 \(path)：HTTP \(code) \(body)")
                }
                if j["ok"] as? Bool == false, let m = j["msg"] as? String { self?.note?("悬浮窗操作没成：\(m)"); tx { self?.view.showUndo(m, canUndo: false) } }
                done(j)
            }
        }.resume()
    }
}

// MARK: - 自测（壳.cmd 里写 nf:xxx 再发 USR1）

extension NativeFloat {
    func debug(_ arg: String, shots: URL) {
        let v = view
        let p = arg.split(separator: ":", maxSplits: 1).map(String.init)
        let a = p.count > 1 ? p[1] : ""
        func say(_ s: String) { note?("悬浮窗 " + s) }
        tx {
            switch p.first ?? "" {
            case "list": if v.mode != .card { v.expand(nil) }; v.openList()
            case "close": v.closeList(nil)
            case "row": v.closeList(Int(a) ?? 0)
            case "card": v.expand(nil)
            case "cap": v.setMode(.cap)
            case "dot": v.setMode(.dot)
            case "bar": v.collapseToBar()
            case "reveal": v.revealFromBar()
            case "next": v.page(1)
            case "prev": v.page(-1)
            case "snz": v.toggleSnz()
            case "run": if v.mode != .card { v.expand(nil) }; v.toggleRun()
            case "rec": if v.mode != .card { v.expand(nil) }; v.toggleDrawer(.recent)
            case "key":
                if let ch = a.first, let e = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                                             windowNumber: panel.windowNumber, context: nil, characters: String(ch), charactersIgnoringModifiers: String(ch), isARepeat: false, keyCode: 0) {
                    v.keyDown(with: e)
                }
            case "shot":
                // 只画图层（毛玻璃画不出来，底下垫一层浅灰），存到 壳截图/悬浮窗-名字.png
                let w = Int(WIN_W * 2), h = Int(WIN_H * 2)
                guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return }
                ctx.setFillColor(rgb(Theme.dark ? 0x1E1E20 : 0xE9E9EC)); ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
                ctx.translateBy(x: 0, y: CGFloat(h)); ctx.scaleBy(x: 2, y: -2)
                v.backRoot.presentation()?.render(in: ctx) ?? v.backRoot.render(in: ctx)
                v.root.presentation()?.render(in: ctx) ?? v.root.render(in: ctx)
                if let img = ctx.makeImage() {
                    let rep = NSBitmapImageRep(cgImage: img)
                    let url = shots.appendingPathComponent("悬浮窗-\(a.isEmpty ? "now" : a).png")
                    try? rep.representation(using: .png, properties: [:])?.write(to: url)
                    say("存了 \(url.lastPathComponent)")
                }
            case "seq":   // seq:动作,毫秒,动作,毫秒…  例：seq:list,0,shot:l1,80,shot:l2,160 —— 每步在起点之后多少毫秒执行
                let f = a.split(separator: ",").map(String.init)
                var i = 0
                while i + 1 < f.count {
                    let cmd = f[i], ms = Double(f[i + 1]) ?? 0
                    DispatchQueue.main.asyncAfter(deadline: .now() + ms / 1000) { [weak self] in self?.debug(cmd, shots: shots) }
                    i += 2
                }
            case "dump":
                let r = shellOnScreen()
                say("形态 \(v.mode) 角 \(v.corner) 列表\(v.listOpen ? "开" : "关") 第 \(v.cur + 1)/\(v.items.count) 件 外框 \(Int(r.minX)),\(Int(r.minY)) \(Int(r.width))×\(Int(r.height)) 在跑 \(v.running) 钉住 \(pinned)")
                for (i, it) in v.items.enumerated() { say("  \(i + 1). [\(it.p.map { "P\($0)" } ?? "-")] \(it.src) · \(it.proj) · \(WHY[it.why] ?? "") · \(it.title)") }
            default: say("不认识 \(arg)")
            }
        }
    }
}
