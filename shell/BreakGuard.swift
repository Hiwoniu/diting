// 久坐提醒：连续用电脑太久，就满屏提醒你起来走走。
//
// 怎么算"坐着"：
//   - 看系统记录的"距离上次按键/动鼠标多少秒"（不需要任何权限）。
//   - 没碰电脑的时间也算坐着：人可能还在椅子上刷手机。拿不准就当你还坐着。
//   - 离开超过 5 分钟再回来，角落冒一个小气泡问"刚才起来走动了吗"，点「起来了」才清零。
//   - 直接清零的只有：走完满屏提醒的休息倒计时；锁屏 / 睡眠 / 一直没碰电脑超过 15 分钟（基本确定人走开了）。
//
// 提醒分三级：到点前 5 分钟菜单栏多一行小字 → 到点满屏（可推迟一次 10 分钟）→ 推迟到点再满屏（不能再推）。
// 开会（麦克风在用）、全屏看视频时不弹，等结束后的第一个空当；正在打字也不弹，等停手 2 秒。
//
// 设置在 ~/谛听/设置.json 的 breakReminder：{"enabled": true, "minutes": 50, "breakMinutes": 3}
// 只写 UserDefaults（今天不提醒、菜单里的开关），不写别的文件。
import Cocoa
import CoreAudio
import IOKit.pwr_mgt

struct BreakConf: Equatable {
    var enabled = true
    var minutes = 50
    var breakMinutes = 3
    static func from(_ j: [String: Any]) -> BreakConf {
        var c = BreakConf()
        guard let b = j["breakReminder"] as? [String: Any] else { return c }
        if let e = b["enabled"] as? Bool { c.enabled = e }
        if let m = b["minutes"] as? Int { c.minutes = max(10, min(240, m)) }
        if let r = b["breakMinutes"] as? Int { c.breakMinutes = max(1, min(30, r)) }
        return c
    }
}

// ---- 系统信号 ----

/// 距离上次键盘/鼠标/触控板操作过去了多少秒
func secondsSinceInput() -> Double {
    CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!)
}

/// 默认麦克风是不是正被某个程序用着（开会、语音通话）
func micInUse() -> Bool {
    var dev = AudioDeviceID(0)
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    var addr = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultInputDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &dev) == noErr, dev != 0 else { return false }
    var running: UInt32 = 0
    size = UInt32(MemoryLayout<UInt32>.size)
    addr.mSelector = kAudioDevicePropertyDeviceIsRunningSomewhere
    guard AudioObjectGetPropertyData(dev, &addr, 0, nil, &size, &running) == noErr else { return false }
    return running != 0
}

/// 有没有程序拦着不让屏幕变暗（放视频时浏览器、播放器会这么做）
func somethingKeepsDisplayAwake() -> Bool {
    var dict: Unmanaged<CFDictionary>?
    guard IOPMCopyAssertionsByProcess(&dict) == kIOReturnSuccess, let d = dict?.takeRetainedValue() as? [AnyHashable: Any] else { return false }
    for (_, v) in d {
        for a in (v as? [[String: Any]]) ?? [] {
            let t = a["AssertType"] as? String ?? ""
            if t == "PreventUserIdleDisplaySleep" || t == "NoDisplaySleepAssertion" { return true }
        }
    }
    return false
}

/// 最前面的程序是不是有一个铺满整块屏幕的窗口（全屏）
func frontAppIsFullscreen() -> Bool {
    guard let front = NSWorkspace.shared.frontmostApplication else { return false }
    let pid = front.processIdentifier
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return false }
    let sizes = NSScreen.screens.map { $0.frame.size }
    for w in list where (w[kCGWindowOwnerPID as String] as? Int32) == pid && (w[kCGWindowLayer as String] as? Int) == 0 {
        guard let b = w[kCGWindowBounds as String] as? [String: Any], let bw = b["Width"] as? CGFloat, let bh = b["Height"] as? CGFloat else { continue }
        if sizes.contains(where: { abs($0.width - bw) < 2 && abs($0.height - bh) < 2 }) { return true }
    }
    return false
}

func durationText(_ s: TimeInterval) -> String {
    let m = Int(s / 60)
    if m < 60 { return "\(m) 分钟" }
    return "\(m / 60) 小时 \(String(format: "%02d", m % 60)) 分钟"
}

// ---- 计时 ----

final class BreakGuard: NSObject {
    var conf = BreakConf()
    /// 现在有几件事在等你（休息完那句话用）
    var waitingCount: () -> Int = { 0 }
    var log: (String) -> Void = { _ in }
    /// 状态变了，菜单栏要不要重画
    var changed: () -> Void = {}

    private(set) var sitStart = Date()
    private var awayStart: Date?
    private var lockedDuringAway = false
    private var locked = false
    private var lockedAt: Date?
    private var lastTick = Date()
    private var timer: Timer?
    private var retry: Timer?
    /// 这一轮推迟过了吗；推迟到什么时候
    private var snoozedOnce = false
    private var snoozeUntil: Date?
    /// 因为开会 / 看视频，在等空当
    private(set) var deferredReason: String?
    private var idleResetDone = false

    let overlay = BreakOverlay()
    let ask = AskBubble()
    private var hint: NSStatusItem?

    var menuOff: Bool {
        get { UserDefaults.standard.bool(forKey: "diting.breakOff") }
        set { UserDefaults.standard.set(newValue, forKey: "diting.breakOff"); retry?.invalidate(); retry = nil; tick() }
    }
    var offToday: Bool {
        guard let d = UserDefaults.standard.object(forKey: "diting.breakOffUntil") as? Date else { return false }
        return d > Date()
    }
    var active: Bool { conf.enabled && !menuOff && !offToday }
    var sitting: TimeInterval { Date().timeIntervalSince(sitStart) }

    func start() {
        let t = Timer(timeInterval: 5, repeats: true) { [weak self] _ in self?.tick() }
        t.tolerance = 1
        RunLoop.main.add(t, forMode: .common)
        timer = t
        let dc = DistributedNotificationCenter.default()
        dc.addObserver(self, selector: #selector(didLock), name: .init("com.apple.screenIsLocked"), object: nil)
        dc.addObserver(self, selector: #selector(didUnlock), name: .init("com.apple.screenIsUnlocked"), object: nil)
        let wc = NSWorkspace.shared.notificationCenter
        wc.addObserver(self, selector: #selector(didLock), name: NSWorkspace.willSleepNotification, object: nil)
        wc.addObserver(self, selector: #selector(didLock), name: NSWorkspace.screensDidSleepNotification, object: nil)
        wc.addObserver(self, selector: #selector(didUnlock), name: NSWorkspace.didWakeNotification, object: nil)
        wc.addObserver(self, selector: #selector(didUnlock), name: NSWorkspace.screensDidWakeNotification, object: nil)
        overlay.onGo = { [weak self] in self?.log("久坐：开始休息") }
        overlay.onSnooze = { [weak self] in self?.snooze() }
        overlay.onRested = { [weak self] in self?.reset("走完休息倒计时") }
        overlay.onUrgent = { [weak self] in
            // 有急事先回去：不算休息过，15 分钟后再提醒（不能再推）
            self?.snoozedOnce = true; self?.snoozeUntil = Date().addingTimeInterval(15 * 60); self?.log("久坐：有急事，15 分钟后再提醒")
        }
        overlay.onOffToday = { [weak self] in
            let cal = Calendar.current
            let tm = cal.date(byAdding: .day, value: 1, to: cal.startOfDay(for: Date())) ?? Date().addingTimeInterval(86400)
            UserDefaults.standard.set(tm, forKey: "diting.breakOffUntil")
            self?.log("久坐：今天不提醒了"); self?.tick()
        }
        ask.onAnswer = { [weak self] rose in
            if rose { self?.reset("说刚才起来了") } else { self?.log("久坐：说没起来，接着算") }
        }
        tick()
    }

    @objc private func didLock() { if !locked { locked = true; lockedAt = Date() } }
    @objc private func didUnlock() {
        if let at = lockedAt, Date().timeIntervalSince(at) >= 15 * 60 { reset("锁屏 / 睡眠超过 15 分钟") }
        locked = false; lockedAt = nil
    }

    func reset(_ why: String) {
        retry?.invalidate(); retry = nil
        sitStart = Date()
        awayStart = nil; lockedDuringAway = false
        snoozedOnce = false; snoozeUntil = nil; deferredReason = nil
        ask.hide()
        log("久坐：清零（\(why)）")
        updateHint()
        changed()
    }

    func snooze() {
        retry?.invalidate(); retry = nil
        snoozedOnce = true
        snoozeUntil = Date().addingTimeInterval(10 * 60)
        log("久坐：推迟 10 分钟")
        tick()
    }

    /// 菜单里的「现在休息一下」
    func restNow() { show(force: true) }

    func tick() {
        let now = Date()
        // 睡眠时计时器不走：两次之间隔了 15 分钟以上，就是电脑睡过一觉，人肯定走开了
        if now.timeIntervalSince(lastTick) >= 15 * 60 { lastTick = now; reset("电脑睡过一觉"); return }
        lastTick = now

        let idle = secondsSinceInput()
        if idle >= 5 * 60 {
            if awayStart == nil { awayStart = now.addingTimeInterval(-idle) }
            if locked { lockedDuringAway = true }
            if idle >= 15 * 60 && !overlay.isShown {
                if !idleResetDone {
                    idleResetDone = true
                    reset("一直没碰电脑超过 15 分钟")
                } else {
                    sitStart = now
                    updateHint()
                    changed()
                }
                return
            }
        } else {
            idleResetDone = false
            if idle < 30, let a = awayStart {
                // 回来了
                let away = now.timeIntervalSince(a)
                awayStart = nil
                let wasLocked = lockedDuringAway; lockedDuringAway = false
                if !overlay.isShown && active {
                    if wasLocked && away >= 15 * 60 { reset("锁屏离开 \(durationText(away))"); return }
                    log("久坐：离开了 \(durationText(away))，问一句")
                    ask.show(away: away)
                }
            }
        }

        updateHint()
        changed()
        guard active, !overlay.isShown else { return }
        if sitting < Double(conf.minutes) * 60 { return }
        if let s = snoozeUntil, s > now { return }
        show(force: false)
    }

    private func show(force: Bool) {
        if overlay.isShown { return }
        if !force {
            guard active, sitting >= Double(conf.minutes) * 60, (snoozeUntil ?? .distantPast) <= Date() else {
                retry?.invalidate(); retry = nil
                return
            }
            if micInUse() { deferIt("麦克风在用，像是在开会"); return }
            if frontAppIsFullscreen() && somethingKeepsDisplayAwake() { deferIt("在全屏看视频"); return }
            // 正在打字 / 拖东西：等停手 2 秒再弹，别把一句话打断在半截
            let idle = secondsSinceInput()
            if idle < 2 {
                retry?.invalidate()
                retry = Timer.scheduledTimer(withTimeInterval: 1, repeats: false) { [weak self] _ in self?.show(force: false) }
                return
            }
            // 人不在电脑前：等回来再弹（回来时会先问一句）
            if idle >= 60 { return }
        }
        if deferredReason != nil { log("久坐：\(deferredReason!)，结束了") }
        deferredReason = nil
        ask.hide()
        let firm = snoozedOnce
        log("久坐：满屏提醒，已经坐了 \(durationText(sitting))\(firm ? "（推迟过一次）" : "")")
        overlay.show(sat: sitting, firm: firm || force, manual: force, rest: conf.breakMinutes, waiting: waitingCount)
    }

    private func deferIt(_ why: String) {
        if deferredReason != why { log("久坐：到点了，但\(why)，等结束") }
        deferredReason = why
    }

    // 到点前 5 分钟：菜单栏多一行小字
    private func updateHint() {
        let soft = Double(max(conf.minutes - 5, 1)) * 60
        let want = active && sitting >= soft && !overlay.isShown
        if !want { if let h = hint { NSStatusBar.system.removeStatusItem(h); hint = nil }; return }
        if hint == nil {
            let key = "NSStatusItem Preferred Position diting-break"
            if UserDefaults.standard.object(forKey: key) == nil { UserDefaults.standard.set(330.0, forKey: key) }
            let h = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
            h.autosaveName = "diting-break"
            h.button?.target = self
            h.button?.action = #selector(hintClicked)
            hint = h
        }
        let late = sitting >= Double(conf.minutes) * 60
        let text = "坐了 \(durationText(sitting))"
        hint?.button?.attributedTitle = NSAttributedString(string: text, attributes: [
            .font: NSFont.systemFont(ofSize: 12, weight: .medium),
            .foregroundColor: late ? NSColor.systemOrange : NSColor.secondaryLabelColor,
        ])
        hint?.button?.toolTip = deferredReason.map { "到点了，但\($0)。结束后再提醒你。点一下现在就休息" } ?? "点一下现在就休息"
    }
    @objc private func hintClicked() { restNow() }

    /// 菜单第一行用
    var statusLine: String {
        if !conf.enabled { return "久坐提醒：设置里关着" }
        if menuOff { return "久坐提醒：关着" }
        if offToday { return "久坐提醒：今天不提醒了" }
        let left = Double(conf.minutes) * 60 - sitting
        let base = "已经连续坐了 \(durationText(sitting))"
        if let r = deferredReason { return "\(base) · \(r)，结束后提醒" }
        if let s = snoozeUntil, s > Date() { return "\(base) · 推迟到 \(Int(s.timeIntervalSinceNow / 60) + 1) 分钟后" }
        return left > 0 ? "\(base) · 还有 \(Int(left / 60) + 1) 分钟提醒" : base
    }

    /// 自测：假装已经坐了这么久
    func debugSit(minutes: Double) { sitStart = Date().addingTimeInterval(-minutes * 60); snoozeUntil = nil; tick() }

    func debugState() -> String {
        "久坐：\(statusLine)｜没碰电脑 \(Int(secondsSinceInput())) 秒｜麦克风\(micInUse() ? "在用" : "没用")｜全屏\(frontAppIsFullscreen() ? "是" : "否")｜防暗屏\(somethingKeepsDisplayAwake() ? "有" : "无")｜满屏\(overlay.isShown ? "开着（\(overlay.phaseName)）" : "关着")｜气泡\(ask.isShown ? "开着" : "关着")"
    }
}

// ---- 能拿键盘的无边框窗口 ----

final class BreakWindow: NSWindow {
    var onKey: ((NSEvent) -> Bool)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
    override func keyDown(with e: NSEvent) { if onKey?(e) != true { super.keyDown(with: e) } }
}

// ---- 液态玻璃按钮（对齐 components.md §1：44/36/28pt 四档高度、连续曲率、白染 + 柔光投影） ----

final class PillButton: NSView {
    enum Kind { case primary, secondary, link }
    let kind: Kind
    var action: () -> Void = {}
    private let label = NSTextField(labelWithString: "")
    private var tracking: NSTrackingArea?
    private var hover = false { didSet { paint(); animateScale(hover ? DS.MotionSpec.hoverScale : 1.0, DS.MotionSpec.hoverDuration) } }
    private var pressed = false { didSet { paint(); animateScale(pressed ? DS.MotionSpec.pressScale : (hover ? DS.MotionSpec.hoverScale : 1.0), DS.MotionSpec.pressDuration) } }

    init(_ title: String, _ kind: Kind, small: Bool = false) {
        self.kind = kind
        super.init(frame: .zero)
        wantsLayer = true
        label.stringValue = title
        label.font = kind == .link
            ? .systemFont(ofSize: 12, weight: .medium)
            : .systemFont(ofSize: small ? 13 : 14, weight: kind == .primary ? .semibold : .medium)
        label.alignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        addSubview(label)
        translatesAutoresizingMaskIntoConstraints = false
        let padX: CGFloat = kind == .link ? 10 : small ? 16 : 24
        let h: CGFloat = kind == .link ? DS.Control.sm : small ? DS.Control.md : DS.Control.lg
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: centerXAnchor),
            label.centerYAnchor.constraint(equalTo: centerYAnchor),
            widthAnchor.constraint(equalTo: label.widthAnchor, constant: padX * 2),
            heightAnchor.constraint(equalToConstant: h),
        ])
        layer?.cornerRadius = kind == .link ? DS.Radius.xs : (small ? DS.Radius.sm : DS.Radius.lg)
        layer?.cornerCurve = .continuous
        if kind == .secondary {
            layer?.borderWidth = 0.5
        }
        setAccessibilityRole(.button)
        setAccessibilityLabel(title)
        paint()
    }
    required init?(coder: NSCoder) { fatalError() }

    private func animateScale(_ s: CGFloat, _ dur: Double) {
        guard !DS.reduceMotion, kind != .link, let l = layer else { return }
        let mid = CGPoint(x: bounds.midX, y: bounds.midY)
        var t = CATransform3DIdentity
        t = CATransform3DTranslate(t, mid.x, mid.y, 0)
        t = CATransform3DScale(t, s, s, 1)
        t = CATransform3DTranslate(t, -mid.x, -mid.y, 0)
        CATransaction.begin()
        CATransaction.setAnimationDuration(dur)
        CATransaction.setAnimationTimingFunction(DS.MotionSpec.easeOut)
        l.transform = t
        CATransaction.commit()
    }

    private func paint() {
        switch kind {
        case .primary:
            let alpha = pressed ? DS.GlassTint.primaryPressed : (hover ? DS.GlassTint.primaryHover : DS.GlassTint.primaryRest)
            layer?.backgroundColor = DS.white(DS.reduceTransparency ? 1.0 : alpha)
            label.textColor = DS.DarkInk.onPrimaryGlassButtonNS
            layer?.shadowColor = DS.white(1)
            layer?.shadowOpacity = Float(hover ? 0.24 : 0.14)
            layer?.shadowRadius = 16
            layer?.shadowOffset = CGSize(width: 0, height: -4)
        case .secondary:
            let alpha = pressed ? DS.GlassTint.secondaryPressed : (hover ? DS.GlassTint.secondaryHover : DS.GlassTint.secondaryRest)
            layer?.backgroundColor = DS.white(DS.reduceTransparency ? (hover ? 0.22 : 0.14) : alpha)
            layer?.borderColor = DS.increaseContrast ? DS.DarkBorder.highContrastStroke : DS.white(hover ? 0.18 : 0.10)
            label.textColor = NSColor(white: 1, alpha: hover ? 1.0 : 0.88)
        case .link:
            layer?.backgroundColor = DS.white(hover ? 0.08 : 0)
            label.textColor = NSColor(white: 1, alpha: hover ? 0.82 : 0.48)
        }
    }
    override func updateTrackingAreas() {
        if let t = tracking { removeTrackingArea(t) }
        let t = NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self)
        addTrackingArea(t); tracking = t
        super.updateTrackingAreas()
    }
    override func mouseEntered(with e: NSEvent) { hover = true }
    override func mouseExited(with e: NSEvent) { hover = false; pressed = false }
    override func mouseDown(with e: NSEvent) { pressed = true }
    override func mouseUp(with e: NSEvent) {
        pressed = false
        if bounds.contains(convert(e.locationInWindow, from: nil)) { action() }
    }
    override func accessibilityPerformPress() -> Bool { action(); return true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .pointingHand) }
}

func label(_ s: String, size: CGFloat, weight: NSFont.Weight = .regular, alpha: CGFloat = 1, mono: Bool = false) -> NSTextField {
    let l = NSTextField(wrappingLabelWithString: s)
    l.font = mono ? .monospacedDigitSystemFont(ofSize: size, weight: weight) : .systemFont(ofSize: size, weight: weight)
    l.textColor = NSColor(white: 1, alpha: alpha)
    l.alignment = .center
    l.isSelectable = false
    l.translatesAutoresizingMaskIntoConstraints = false
    return l
}

// ---- 满屏提醒 ----

final class BreakOverlay {
    enum Phase: String { case prompt = "提醒", countdown = "倒计时", back = "回来了" }
    var onGo: () -> Void = {}
    var onSnooze: () -> Void = {}
    var onRested: () -> Void = {}
    var onUrgent: () -> Void = {}
    var onOffToday: () -> Void = {}

    private var windows: [BreakWindow] = []
    private var stage: NSView?          // 主屏幕上放内容的那块
    private var content: NSView?        // 当前这一屏的文字和按钮
    private var phase = Phase.prompt
    private var timer: Timer?
    private var endAt = Date()
    private var restMinutes = 3
    private var waiting: () -> Int = { 0 }
    private var prevApp: NSRunningApplication?
    private var primary: (() -> Void)?
    private var digits: NSTextField?
    private var tipLabel: NSTextField?
    private var tipIndex = 0

    var isShown: Bool { !windows.isEmpty }
    var phaseName: String { phase.rawValue }

    static let tips = [
        "站起来，双手举过头顶，往后仰 10 秒",
        "转转脖子，左右各 5 圈",
        "看窗外最远的地方，20 秒",
        "去倒杯水",
        "双手叉腰，慢慢往左右各扭 5 下",
        "耸肩到耳朵，停 3 秒，放下，来 5 次",
        "原地走两圈，让腿上的血流一流",
        "闭上眼，深呼吸三次",
        "靠墙站直，后脑勺、肩膀、屁股都贴墙，停 20 秒",
    ]

    func show(sat: TimeInterval, firm: Bool, manual: Bool, rest: Int, waiting: @escaping () -> Int) {
        guard !isShown else { return }
        restMinutes = rest
        self.waiting = waiting
        if let f = NSWorkspace.shared.frontmostApplication, f.processIdentifier != getpid() { prevApp = f }
        let main = NSScreen.main ?? NSScreen.screens.first
        for s in NSScreen.screens {
            let w = BreakWindow(contentRect: s.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            w.level = .screenSaver
            w.isOpaque = false
            w.backgroundColor = .clear
            w.hasShadow = false
            w.isReleasedWhenClosed = false
            w.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            w.animationBehavior = .none
            w.alphaValue = 0
            let v = NSView(frame: NSRect(origin: .zero, size: s.frame.size))
            v.wantsLayer = true
            // 暗色微极光全屏底幕（遵循 liquid-glass.md 光学分层 + 降透明回退）
            if !DS.reduceTransparency {
                let fx = NSVisualEffectView(frame: v.bounds)
                fx.material = .hudWindow
                fx.blendingMode = .behindWindow
                fx.state = .active
                fx.appearance = NSAppearance(named: .darkAqua)
                fx.autoresizingMask = [.width, .height]
                v.addSubview(fx)
            }
            let scrim = CAGradientLayer()
            scrim.frame = v.bounds
            scrim.colors = [DS.DarkSurface.scrimTop, DS.DarkSurface.scrimBottom]
            scrim.startPoint = CGPoint(x: 0.5, y: 1); scrim.endPoint = CGPoint(x: 0.5, y: 0)
            v.layer?.addSublayer(scrim)
            if !DS.reduceTransparency {
                let (s0, s1, s2, radCol) = (firm ? DS.AuroraPreset.warningAmber : DS.AuroraPreset.brandBlue).stops
                let aurora = CAGradientLayer()
                aurora.frame = v.bounds
                aurora.colors = [s0, s1, s2, DS.black(0)]
                aurora.locations = [0, 0.35, 0.7, 1]
                aurora.startPoint = CGPoint(x: 0.15, y: 1.0); aurora.endPoint = CGPoint(x: 0.85, y: 0.1)
                aurora.opacity = 0.55
                v.layer?.addSublayer(aurora)
                let radial = CAGradientLayer()
                radial.type = .radial
                radial.frame = v.bounds
                radial.colors = [radCol, DS.black(0)]
                radial.startPoint = CGPoint(x: 0.5, y: 1.0); radial.endPoint = CGPoint(x: 0.5, y: 0.15)
                v.layer?.addSublayer(radial)
            }
            w.contentView = v
            w.onKey = { [weak self] e in
                if e.keyCode == 36 || e.keyCode == 76 { self?.primary?(); return true }   // 回车
                return true   // 别的键都吞掉，不让它漏到后面的程序
            }
            w.setFrame(s.frame, display: false)
            if s == main {
                stage = v
                let off = PillButton("今天不提醒了", .link)
                off.action = { [weak self] in self?.onOffToday(); self?.dismiss() }
                v.addSubview(off)
                NSLayoutConstraint.activate([off.topAnchor.constraint(equalTo: v.topAnchor, constant: 34), off.trailingAnchor.constraint(equalTo: v.trailingAnchor, constant: -34)])
            } else {
                let l = label("起来走走", size: 22, weight: .medium, alpha: 0.5)
                v.addSubview(l)
                NSLayoutConstraint.activate([l.centerXAnchor.constraint(equalTo: v.centerXAnchor), l.centerYAnchor.constraint(equalTo: v.centerYAnchor)])
            }
            windows.append(w)
            w.orderFrontRegardless()
        }
        bringAppFront()
        stage?.window?.makeKeyAndOrderFront(nil)
        NSAnimationContext.runAnimationGroup { c in
            c.duration = 0.5
            c.timingFunction = Motion.ease
            for w in windows { w.animator().alphaValue = 1 }
        }
        if manual { setPrompt(title: "休息一下", sub: sat >= 10 * 60 ? "已经连续坐了 \(durationText(sat))。站起来走 \(rest) 分钟。" : "站起来走 \(rest) 分钟，让腰歇一歇。", snooze: false) }
        else if firm { setPrompt(title: "已经 \(durationText(sat)) 没离开椅子了", sub: "刚才推过一次。这回真得站起来了。", snooze: false) }
        else { setPrompt(title: "坐了 \(durationText(sat))了，起来走走", sub: "腰比手上这点活重要。Agent 们还在跑，有事谛听替你记着。", snooze: true) }
    }

    private func setPrompt(title: String, sub: String, snooze: Bool) {
        phase = .prompt
        let go = PillButton("好，我去", .primary)
        go.action = { [weak self] in self?.startCountdown() }
        var buttons: [NSView] = [go]
        if snooze {
            let later = PillButton("再给我 10 分钟", .secondary)
            later.action = { [weak self] in self?.onSnooze(); self?.dismiss() }
            buttons.append(later)
        }
        primary = { [weak self] in self?.startCountdown() }
        swap(to: column([label(title, size: 44, weight: .bold), gap(14), label(sub, size: 19, alpha: 0.62), gap(44), row(buttons)]))
    }

    private func startCountdown() {
        onGo()
        phase = .countdown
        endAt = Date().addingTimeInterval(Double(restMinutes) * 60)
        tipIndex = Int.random(in: 0..<Self.tips.count)
        let d = label(clock(Double(restMinutes) * 60), size: 120, weight: .light, mono: true)
        let t = label(Self.tips[tipIndex], size: 22, weight: .medium, alpha: 0.85)
        t.wantsLayer = true
        digits = d; tipLabel = t
        let urgent = PillButton("有急事，先回去", .link)
        urgent.action = { [weak self] in self?.onUrgent(); self?.dismiss() }
        primary = nil
        swap(to: column([d, gap(10), t, gap(56), urgent]))
        timer?.invalidate()
        let tm = Timer(timeInterval: 1, repeats: true) { [weak self] _ in self?.second() }
        RunLoop.main.add(tm, forMode: .common)
        timer = tm
    }

    private func second() {
        let left = endAt.timeIntervalSinceNow
        if left <= 0 { timer?.invalidate(); timer = nil; showBack(); return }
        digits?.stringValue = clock(left)
        // 每 20 秒换一个动作：先淡出、换字、再淡入，不叠字
        let elapsed = Double(restMinutes) * 60 - left
        if Int(elapsed) > 0 && Int(elapsed) % 20 == 0, let t = tipLabel {
            tipIndex = (tipIndex + 1) % Self.tips.count
            let next = Self.tips[tipIndex]
            NSAnimationContext.runAnimationGroup({ c in c.duration = 0.18; t.animator().alphaValue = 0 }) {
                t.stringValue = next
                NSAnimationContext.runAnimationGroup { c in c.duration = 0.32; c.timingFunction = Motion.ease; t.animator().alphaValue = 1 }
            }
        }
    }

    private func showBack() {
        phase = .back
        let n = waiting()
        let sub = n > 0 ? "离开这 \(restMinutes) 分钟，有 \(n) 件事在等你。" : "离开这 \(restMinutes) 分钟，没有事在等你。"
        let ok = PillButton("接着干", .primary)
        ok.action = { [weak self] in self?.dismiss() }
        primary = { [weak self] in self?.dismiss() }
        onRested()
        swap(to: column([label("回来了", size: 44, weight: .bold), gap(14), label(sub, size: 19, alpha: 0.62), gap(44), ok]))
    }

    /// 换一屏：旧的先淡出（不和新字叠在一起），新的从下面一点淡入上浮
    private func swap(to next: NSView) {
        guard let stage = stage else { return }
        let old = content
        content = next
        next.alphaValue = 0
        stage.addSubview(next)
        let y = next.centerYAnchor.constraint(equalTo: stage.centerYAnchor, constant: -10)
        NSLayoutConstraint.activate([next.centerXAnchor.constraint(equalTo: stage.centerXAnchor), y, next.widthAnchor.constraint(lessThanOrEqualToConstant: 900)])
        stage.layoutSubtreeIfNeeded()
        let inDelay = old == nil ? 0.12 : 0.16
        if let o = old {
            NSAnimationContext.runAnimationGroup({ c in c.duration = 0.16; c.timingFunction = Motion.ease; o.animator().alphaValue = 0 }) { o.removeFromSuperview() }
        }
        y.constant = 14
        stage.layoutSubtreeIfNeeded()
        DispatchQueue.main.asyncAfter(deadline: .now() + inDelay) {
            NSAnimationContext.runAnimationGroup { c in
                c.duration = 0.44
                c.timingFunction = Motion.morph
                c.allowsImplicitAnimation = true
                y.animator().constant = 0
                next.animator().alphaValue = 1
                stage.layoutSubtreeIfNeeded()
            }
        }
    }

    func dismiss() {
        timer?.invalidate(); timer = nil
        let ws = windows
        windows = []; stage = nil; content = nil; primary = nil; digits = nil; tipLabel = nil
        NSAnimationContext.runAnimationGroup({ c in
            c.duration = 0.36
            c.timingFunction = Motion.ease
            for w in ws { w.animator().alphaValue = 0 }
        }) {
            for w in ws { w.orderOut(nil) }
        }
        prevApp?.activate()
        prevApp = nil
    }

    private func clock(_ s: Double) -> String { let n = Int(ceil(s)); return "\(n / 60):\(String(format: "%02d", n % 60))" }
    private func gap(_ h: CGFloat) -> NSView {
        let v = NSView(); v.translatesAutoresizingMaskIntoConstraints = false
        v.heightAnchor.constraint(equalToConstant: h).isActive = true
        return v
    }
    private func column(_ views: [NSView]) -> NSView {
        let s = NSStackView(views: views)
        s.orientation = .vertical
        s.alignment = .centerX
        s.spacing = 0
        s.wantsLayer = true
        s.translatesAutoresizingMaskIntoConstraints = false
        return s
    }
    private func row(_ views: [NSView]) -> NSView {
        let s = NSStackView(views: views)
        s.orientation = .horizontal
        s.spacing = 14
        s.translatesAutoresizingMaskIntoConstraints = false
        return s
    }

    /// 自测：把主屏幕那块存成图片
    func snapshot(to url: URL) -> Bool {
        guard let v = stage, let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) else { return false }
        v.cacheDisplay(in: v.bounds, to: rep)
        try? rep.representation(using: .png, properties: [:])?.write(to: url)
        return true
    }
    func debugSkip() { endAt = Date().addingTimeInterval(1) }
    func debugGo() { if phase == .prompt { startCountdown() } }
}

// ---- 回来时问一句 ----

final class AskBubble {
    var onAnswer: (Bool) -> Void = { _ in }
    private var panel: NSPanel?
    private var autoHide: DispatchWorkItem?
    var isShown: Bool { panel != nil }

    func show(away: TimeInterval) {
        hide()
        guard let s = NSScreen.main ?? NSScreen.screens.first else { return }
        let size = NSSize(width: 316, height: 126)
        let p = NSPanel(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.level = .floating
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = !DS.useNativeLiquidGlass
        p.isReleasedWhenClosed = false
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        p.hidesOnDeactivate = false

        // 升级为 Floating Aurora Shell（radius.2xl = 22pt + 微极光 + 0.75pt 顶部受光边）
        let shell = AuroraShellView(frame: NSRect(origin: .zero, size: size), radius: DS.Radius.xl2, preset: .brandBlue)
        p.contentView = shell

        let q = label("刚才起来走动了吗？", size: 14, weight: .semibold, alpha: 0.96)
        let sub = label("离开了 \(durationText(away))", size: 12, alpha: 0.62)
        let yes = PillButton("起来了", .primary, small: true)
        let no = PillButton("没有，在刷手机", .secondary, small: true)
        yes.action = { [weak self] in self?.answer(true) }
        no.action = { [weak self] in self?.answer(false) }
        let btns = NSStackView(views: [yes, no]); btns.spacing = DS.GlassTint.groupSpacing; btns.translatesAutoresizingMaskIntoConstraints = false
        let col = NSStackView(views: [q, sub, btns]); col.orientation = .vertical; col.alignment = .leading; col.spacing = DS.Space.s1
        col.setCustomSpacing(DS.Space.s3, after: sub)
        col.translatesAutoresizingMaskIntoConstraints = false
        shell.addSubview(col)
        NSLayoutConstraint.activate([
            col.leadingAnchor.constraint(equalTo: shell.leadingAnchor, constant: DS.Space.s4),
            col.trailingAnchor.constraint(lessThanOrEqualTo: shell.trailingAnchor, constant: -DS.Space.s4),
            col.topAnchor.constraint(equalTo: shell.topAnchor, constant: DS.Space.s4),
        ])
        q.alignment = .left; sub.alignment = .left

        let vf = s.visibleFrame
        let end = NSPoint(x: vf.maxX - size.width - 16, y: vf.maxY - size.height - 12)
        if DS.reduceMotion {
            p.setFrameOrigin(end)
            p.alphaValue = 1
            p.orderFrontRegardless()
        } else {
            p.setFrameOrigin(NSPoint(x: end.x, y: end.y + 14))
            p.alphaValue = 0
            p.orderFrontRegardless()
            NSAnimationContext.runAnimationGroup { c in
                c.duration = DS.MotionSpec.stageDuration
                c.timingFunction = DS.MotionSpec.curve
                p.animator().setFrameOrigin(end)
                p.animator().alphaValue = 1
            }
        }
        panel = p
        // 不理它就当没起来：45 秒后自己收起
        let w = DispatchWorkItem { [weak self] in self?.answer(false) }
        autoHide = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 45, execute: w)
    }

    private func answer(_ rose: Bool) {
        guard panel != nil else { return }
        hide()
        onAnswer(rose)
    }

    func hide() {
        autoHide?.cancel(); autoHide = nil
        guard let p = panel else { return }
        panel = nil
        NSAnimationContext.runAnimationGroup({ c in
            c.duration = 0.24
            c.timingFunction = Motion.ease
            p.animator().alphaValue = 0
            p.animator().setFrameOrigin(NSPoint(x: p.frame.minX, y: p.frame.minY + 10))
        }) { p.orderOut(nil) }
    }

    func snapshot(to url: URL) -> Bool {
        guard let v = panel?.contentView, let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) else { return false }
        v.cacheDisplay(in: v.bounds, to: rep)
        try? rep.representation(using: .png, properties: [:])?.write(to: url)
        return true
    }
}
