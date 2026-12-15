// 通知旁听器：借辅助功能看通知中心（com.apple.notificationcenterui）里新出现的横幅，取出应用名、标题、正文，
// POST 给本机服务的 /api/notice；每半分钟报一次心跳和有没有辅助功能权限。
// 只读属性：不点、不关、不展开通知，不改系统通知设置。没有权限时不弹窗，只把"没权限"报给服务。
// 先按名单筛：启动和每次心跳时从服务的 /api/notice/apps 拉一份名单（注册表里声明了 notice 的包标识和应用名，已归一化），
// 只把名单内应用的通知发出去；名单还没拉到时一条都不发（宁可漏，不把别的应用的通知原文外传）。
// "新的一条"按看得见的横幅算：一个内容从看不见变成看得见就报一次，一直挂在屏幕上的不重复报。
// 你打开通知中心面板翻旧通知时一条都不报，只记进"看得见"（关面板后还挂着的横幅也不重报）。已知取舍：面板开着时新到的通知不报。
//
// 横幅的辅助功能结构（macOS 26 实测）：
//   窗口（子角色 AXSystemDialog）→ 组（子角色 AXNotificationCenterBanner，描述是"应用名 标题, 副标题, 正文"）→ 标题 / 副标题 / 正文三段静态文字
// 面板打开时（同一个进程，子角色 AXSystemDialog、标题 "Notification Center" 的窗口）：
//   条目同样是子角色 AXNotificationCenter… 的组（Banner / BannerStack / Alert / AlertStack），多一段时间文字（"24分钟前"、"昨天 20:21"）；
//   条目之外还有 AXButton（编辑小组件）和 AXMenuButton（清除通知…），只有横幅时没有。按这个结构认面板，不按文字（跟系统语言走）；
//   横幅自己的操作按钮在条目组里面，不算。兜底：一屏超过 4 条也当面板；判成面板后 1 秒内仍按面板算（关面板的动画）
// 别的系统版本可能不一样，所以留了容错：
//   子角色以 AXNotificationCenter 开头的组都认（Banner / Alert / …Stack）；
//   静态文字带 AXIdentifier（title / subtitle / body）时按它取，没有就按顺序取；
//   包标识先看 AXStackingIdentifier，应用名由包标识反查，查不到再从组的描述里拆。
// 调试开关：环境变量 DITING_NOTICE_DEBUG=1，或 defaults write local.diting.shell noticeDebug -bool true。
// 打开后把看到的树写进 ~/谛听/.cache/通知旁听.log（里面会有各应用的通知原文，查完记得关掉）。
import Cocoa
import ApplicationServices

private func noticeTapCallback(_ obs: AXObserver, _ el: AXUIElement, _ note: CFString, _ refcon: UnsafeMutableRawPointer?) {
    guard let r = refcon else { return }
    Unmanaged<NoticeTap>.fromOpaque(r).takeUnretainedValue().kick()
}

final class NoticeTap {
    static let ncBundle = "com.apple.notificationcenterui"
    let log: (String) -> Void
    var pid: pid_t = 0
    var app: AXUIElement?
    var observer: AXObserver?
    var registeredNotes: [String] = []
    var visible: [String: Date] = [:]   // 当前看得见的横幅内容 → 最近一次看见的时间
    var allow: (bundles: Set<String>, names: Set<String>)?   // 服务给的名单；nil = 还没拉到
    var timers: [Timer] = []
    var kicked = false
    var lastBeat = Date.distantPast
    var lastTrusted: Bool?
    var lastDump = ""
    var lastPanel = Date.distantPast   // 最近一次判成通知中心面板（按按钮或条数）的时间
    let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 5; c.connectionProxyDictionary = [:]
        return URLSession(configuration: c)
    }()
    var debug: Bool { ProcessInfo.processInfo.environment["DITING_NOTICE_DEBUG"] == "1" || UserDefaults.standard.bool(forKey: "noticeDebug") }

    init(log: @escaping (String) -> Void) { self.log = log }
    deinit { stop() }

    func start() {
        // 每 5 秒看一眼权限和通知中心进程（重启过就重新挂上）；每 30 秒报一次心跳、拉一次名单（还没拉到时每 5 秒试一次）
        let t1 = Timer(timeInterval: 5, repeats: true) { [weak self] _ in self?.tick() }
        // 兜底：通知中心的辅助功能事件不一定每次都发，有窗口时每 2 秒看一眼
        let t2 = Timer(timeInterval: 2, repeats: true) { [weak self] _ in self?.scan(reason: "定时") }
        for t in [t1, t2] { t.tolerance = 0.5; RunLoop.main.add(t, forMode: .common); timers.append(t) }
        tick()
    }

    func stop() {
        for t in timers { t.invalidate() }
        timers = []
        detach()
    }

    func tick() {
        let trusted = AXIsProcessTrusted()
        if trusted != lastTrusted { log(trusted ? "有辅助功能权限，开始旁听通知" : "没有辅助功能权限，旁听不了通知（只报给服务，不弹窗）"); lastTrusted = trusted; lastBeat = .distantPast }
        if trusted { attach() } else { detach() }
        if Date().timeIntervalSince(lastBeat) >= 30 { lastBeat = Date(); post(["beat": true, "trusted": trusted]); fetchAllow() }
        else if allow == nil { fetchAllow() }
    }

    func attach() {
        guard let nc = NSRunningApplication.runningApplications(withBundleIdentifier: NoticeTap.ncBundle).first else { detach(); return }
        if nc.processIdentifier == pid && app != nil { return }
        detach()
        pid = nc.processIdentifier
        let a = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(a, 0.5)
        app = a
        var obs: AXObserver?
        if AXObserverCreate(pid, noticeTapCallback, &obs) == .success, let o = obs {
            let me = Unmanaged.passUnretained(self).toOpaque()
            var ok = 0
            for n in [kAXWindowCreatedNotification, kAXCreatedNotification, kAXLayoutChangedNotification, kAXUIElementDestroyedNotification, kAXValueChangedNotification, kAXTitleChangedNotification] {
                if AXObserverAddNotification(o, a, n as CFString, me) == .success { registeredNotes.append(n); ok += 1 }
            }
            CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(o), .commonModes)
            observer = o
            log("挂上通知中心（pid \(pid)），订上 \(ok) 种事件")
        } else { log("挂不上通知中心的辅助功能事件，只靠定时看") }
        // 刚挂上时已经在屏幕上的横幅照样报（看得见的集合在 detach 时清空了）
        scan(reason: "挂上")
    }

    func detach() {
        if let o = observer {
            if let a = app {
                for n in registeredNotes { AXObserverRemoveNotification(o, a, n as CFString) }
            }
            CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(o), .commonModes)
        }
        registeredNotes = []
        observer = nil; app = nil; pid = 0
        visible = [:]
    }

    // 事件来得很密（一个横幅进场会连发好几个），攒 0.3 秒再看
    func kick() {
        if kicked { return }
        kicked = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.kicked = false; self?.scan(reason: "事件") }
    }

    // ---- 读属性 ----
    func attr(_ e: AXUIElement, _ n: String) -> AnyObject? {
        var v: AnyObject?
        return AXUIElementCopyAttributeValue(e, n as CFString, &v) == .success ? v : nil
    }
    func str(_ e: AXUIElement, _ n: String) -> String {
        guard let v = attr(e, n) else { return "" }
        if let s = v as? String { return s.trimmingCharacters(in: .whitespacesAndNewlines) }
        if let s = v as? NSAttributedString { return s.string.trimmingCharacters(in: .whitespacesAndNewlines) }
        return ""
    }
    func kids(_ e: AXUIElement) -> [AXUIElement] { (attr(e, "AXChildren") as? [AXUIElement]) ?? [] }
    func isNotice(_ e: AXUIElement) -> Bool { str(e, "AXSubrole").hasPrefix("AXNotificationCenter") }

    struct Seen { let bundle: String; let app: String; let title: String; let body: String; var key: String { "\(bundle)|\(app)|\(title)|\(body)" } }

    func scan(reason: String) {
        guard let a = app, AXIsProcessTrusted() else { return }
        let all = (attr(a, "AXWindows") as? [AXUIElement]) ?? []
        // 桌面小组件（日历、天气…）也是通知中心进程的窗口，一直都在；横幅在子角色是 AXSystemDialog 的那个窗口里（macOS 26 实测）。
        // 没有横幅时那个窗口不在列表里，只剩小组件窗口（子角色 AXUnknown），这时不用看。
        // 认得出横幅窗口就只看它；认不出（别的系统版本）就看小组件以外的窗口
        let dialogs = all.filter { str($0, "AXSubrole") == "AXSystemDialog" }
        let wins = dialogs.isEmpty ? all.filter { str($0, "AXSubrole") != "AXUnknown" } : dialogs
        if wins.isEmpty { markVisible([], at: Date()); return }
        var found: [AXUIElement] = []
        var groups: [AXUIElement] = []   // 没有认得出的子角色时的退路：带两段以上文字的组
        var chrome = ""                  // 通知条目之外的按钮（面板才有：编辑小组件、清除通知…）
        var budget = 3000
        func walk(_ e: AXUIElement, _ depth: Int, _ inNotice: Bool) {
            budget -= 1
            if budget <= 0 || depth > 14 { return }
            if isNotice(e) {
                // 折叠成一叠的：里面摊开了单条就看单条，没摊开就看这一叠最上面那条
                let before = found.count
                for c in kids(e) { walk(c, depth + 1, true) }
                if found.count == before { found.append(e) }
                return
            }
            let role = str(e, "AXRole")
            // 横幅自己的操作按钮在条目组里面，不算
            if !inNotice, chrome.isEmpty, role == "AXButton" || role == "AXMenuButton" { chrome = role }
            let cs = kids(e)
            if role == "AXGroup" && cs.filter({ str($0, "AXRole") == "AXStaticText" }).count >= 2 { groups.append(e) }
            for c in cs { walk(c, depth + 1, inNotice) }
        }
        for w in wins { walk(w, 0, false) }
        // 按钮规则只在认得出通知条目时用：认不出子角色（别的系统版本）时横幅的按钮也在"条目之外"，会误判
        if found.isEmpty { found = groups; chrome = "" }
        if debug { dumpTree(wins, reason: reason) }
        let items = found.compactMap(parse)
        let now = Date()
        // 判成通知中心面板（你打开了面板在翻旧通知，不是新横幅）：只记进"看得见"，一条都不报。任一条成立就算：
        //   通知条目之外有按钮（面板独有的编辑小组件、清除通知…；按结构认，不按文字，文字跟系统语言走）；
        //   一屏超过 4 条（兜底）；
        //   刚判成面板不到 1 秒（关面板的动画里按钮可能先没了，条目还在）。
        // 已知取舍：面板开着的这段时间里新到的通知不报
        var why = ""
        if !chrome.isEmpty { why = "条目之外有 \(chrome)" }
        else if items.count > 4 { why = "一屏 \(items.count) 条" }
        else if now.timeIntervalSince(lastPanel) < 1 { why = "面板刚关不到 1 秒" }
        let panel = !why.isEmpty
        if panel {
            if !chrome.isEmpty || items.count > 4 { lastPanel = now }
            // 面板开着时"看得见"里的旧内容一律不过期：开面板前就挂着的横幅，关面板后还在也不算新的一条
            for k in visible.keys { visible[k] = now }
        }
        // 名单还没拉到：一条都不报，也先不记进"看得见"，等名单到了还挂在屏幕上的照样能报
        guard let allow = allow else { return }
        var keys: [String] = []
        for it in items {
            keys.append(it.key)
            let fresh = visible[it.key] == nil
            if !fresh || panel { continue }
            guard NoticeTap.allowed(bundle: it.bundle, app: it.app, allow) else { continue }
            if debug { log("看到通知：\(it.app)[\(it.bundle)] ·\(it.title) · \(it.body.prefix(60))") }
            post(["at": Int(now.timeIntervalSince1970 * 1000), "bundle": it.bundle, "app": it.app, "title": it.title, "body": it.body])
        }
        if panel && debug { log("当成通知中心面板（\(why)），\(items.count) 条只记不报") }
        markVisible(keys, at: now)
    }

    // 记下这一轮看得见的内容。没看见的不马上算消失：辅助功能偶尔会漏读一轮，
    // 连续 3 秒以上都没看见才当它从屏幕上下去了，之后再出现就是新的一条
    static let goneAfter: TimeInterval = 3
    func markVisible(_ keys: [String], at now: Date) {
        for k in keys { visible[k] = now }
        visible = visible.filter { now.timeIntervalSince($0.value) < NoticeTap.goneAfter }
    }

    // 名单比较和服务的 noticeNorm 一致：去掉所有空白、转小写
    static func norm(_ s: String) -> String {
        s.components(separatedBy: .whitespacesAndNewlines).joined().lowercased()
    }
    static func allowed(bundle: String, app: String, _ allow: (bundles: Set<String>, names: Set<String>)) -> Bool {
        let b = norm(bundle), a = norm(app)
        return (!b.isEmpty && allow.bundles.contains(b)) || (!a.isEmpty && allow.names.contains(a))
    }

    // 时间戳之类的短字（"现在"、"2分钟前"、"now"、"10:32"）不算标题正文
    func isTimeLike(_ s: String) -> Bool {
        let t = s.lowercased()
        // 面板里还有"昨天 20:21"这种带日子的，一样不算（不然同一条在面板和横幅上拼出来的内容不一样）
        if t.count <= 16, t.range(of: #"^(现在|刚刚|now|昨天|yesterday|\d+\s*(秒|分钟|小时|天|s|m|h|d|min|mins|hr|hrs)\s*(前|ago)?|((昨天|前天|yesterday|星期.|周.)\s*)?\d{1,2}:\d{2}( ?[ap]m)?)$"#, options: .regularExpression) != nil { return true }
        return false
    }

    func bundleOf(_ e: AXUIElement) -> String {
        for n in ["AXStackingIdentifier", "AXBundleIdentifier"] {
            let s = str(e, n)
            if s.isEmpty { continue }
            if let r = s.range(of: #"bundleIdentifier=([A-Za-z0-9.\-_]+)"#, options: .regularExpression) { return String(s[r]).replacingOccurrences(of: "bundleIdentifier=", with: "") }
            if s.range(of: #"^[A-Za-z0-9\-_]+(\.[A-Za-z0-9\-_]+)+$"#, options: .regularExpression) != nil { return s }
        }
        return ""
    }
    func appName(bundle: String) -> String {
        guard !bundle.isEmpty, let u = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) else { return "" }
        let info = Bundle(url: u)?.infoDictionary
        let n = (info?["CFBundleDisplayName"] as? String) ?? (info?["CFBundleName"] as? String) ?? FileManager.default.displayName(atPath: u.path)
        return n.replacingOccurrences(of: ".app", with: "")
    }

    func parse(_ e: AXUIElement) -> Seen? {
        var byId: [String: String] = [:]
        var texts: [String] = []
        var budget = 200
        func walk(_ x: AXUIElement, _ depth: Int) {
            budget -= 1
            if budget <= 0 || depth > 6 { return }
            if str(x, "AXRole") == "AXStaticText" {
                let v = [str(x, "AXValue"), str(x, "AXTitle"), str(x, "AXDescription")].first { !$0.isEmpty } ?? ""
                if !v.isEmpty {
                    let id = str(x, "AXIdentifier").lowercased()
                    if ["title", "subtitle", "body"].contains(id), byId[id] == nil { byId[id] = v }
                    else if !isTimeLike(v) { texts.append(v) }
                }
            }
            for c in kids(x) { walk(c, depth + 1) }
        }
        walk(e, 0)
        var bundle = bundleOf(e)
        var app = appName(bundle: bundle)
        var title = "", body = ""
        if byId["title"] != nil || byId["body"] != nil {
            title = byId["title"] ?? ""
            body = [byId["subtitle"], byId["body"]].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
        } else {
            title = texts.first ?? ""
            body = texts.dropFirst().joined(separator: " ")
        }
        // 应用名还没有：从组的描述里拆。macOS 26 实测描述是"应用名 标题, 副标题, 正文"，标题前面那段就是应用名
        if app.isEmpty {
            let d = str(e, "AXDescription")
            if !title.isEmpty, let r = d.range(of: title), r.lowerBound > d.startIndex {
                app = String(d[d.startIndex..<r.lowerBound]).trimmingCharacters(in: CharacterSet(charactersIn: " ,，\n\t"))
            }
            if app.isEmpty {
                let parts = d.components(separatedBy: ", ")
                if parts.count >= 2, let f = parts.first, !f.isEmpty, f != title { app = f }
            }
        }
        if title.isEmpty && body.isEmpty {
            // 文字一段都没读到，退回整段描述
            let d = str(e, "AXDescription")
            if d.isEmpty { return nil }
            title = d
        }
        if app.isEmpty && bundle.isEmpty { return nil }
        // macOS 26 的横幅上没有包标识，只有显示出来的应用名（跟着系统语言走）。
        // 发通知的程序多半开着：按显示名在正在跑的程序里找它的包标识，服务那边就不用靠名字猜
        if bundle.isEmpty, !app.isEmpty {
            let hits = NSWorkspace.shared.runningApplications.filter { $0.localizedName == app && $0.bundleIdentifier != nil }
            if let b = hits.first?.bundleIdentifier, Set(hits.compactMap { $0.bundleIdentifier }).count == 1 { bundle = b }
        }
        return Seen(bundle: bundle, app: String(app.prefix(80)), title: String(title.prefix(300)), body: String(body.prefix(1500)))
    }

    // ---- 调试：把树写进日志（只在开关打开、树变了时写）----
    func dumpTree(_ wins: [AXUIElement], reason: String) {
        var lines: [String] = []
        var budget = 1500
        func walk(_ e: AXUIElement, _ depth: Int) {
            budget -= 1
            if budget <= 0 || depth > 16 { return }
            var s = String(repeating: "  ", count: depth) + str(e, "AXRole")
            let sub = str(e, "AXSubrole"); if !sub.isEmpty { s += "/" + sub }
            for n in ["AXIdentifier", "AXTitle", "AXValue", "AXDescription", "AXStackingIdentifier"] {
                let v = str(e, n); if !v.isEmpty { s += " \(n)=\"\(v.prefix(80))\"" }
            }
            var acts: CFArray?
            if AXUIElementCopyActionNames(e, &acts) == .success, let a = acts as? [String], !a.isEmpty { s += " actions=\(a.joined(separator: ","))" }
            lines.append(s)
            for c in kids(e) { walk(c, depth + 1) }
        }
        for w in wins { walk(w, 0) }
        let text = lines.joined(separator: "\n")
        if text == lastDump { return }
        lastDump = text
        let url = cacheDir.appendingPathComponent("通知旁听.log")
        // 超过 1 MB 从头写
        if let sz = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? Int, sz > 1_000_000 { try? FileManager.default.removeItem(at: url) }
        let f = DateFormatter(); f.dateFormat = "HH:mm:ss"
        let block = "---- \(f.string(from: Date())) \(reason) ----\n\(text)\n"
        if let data = block.data(using: .utf8), let h = try? FileHandle(forWritingTo: url) {
            _ = try? h.seekToEnd()
            try? h.write(contentsOf: data)
            try? h.close()
        } else {
            try? block.write(to: url, atomically: true, encoding: .utf8)
        }
    }

    // ---- 和服务说话：端口和口令每次从设置里读（改了设置不用重开）----
    func endpoint(_ path: String) -> (URL, String)? {
        var port = 4517, token = ""
        if let d = try? Data(contentsOf: dataDir.appendingPathComponent("设置.json")), let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
            if let p = j["port"] as? Int, p > 0, p < 65536 { port = p }
            token = (j["token"] as? String) ?? ""
        }
        guard !token.isEmpty, let u = URL(string: "http://127.0.0.1:\(port)\(path)") else { return nil }
        return (u, token)
    }

    // 拉名单：拉不到（服务没起、旧版服务没这个接口）就沿用上一份；从没拉到过就一直不发通知原文
    func fetchAllow() {
        guard let (u, token) = endpoint("/api/notice/apps") else { return }
        var req = URLRequest(url: u)
        req.setValue(token, forHTTPHeaderField: "X-Diting-Token")
        session.dataTask(with: req) { [weak self] data, resp, _ in
            guard (resp as? HTTPURLResponse)?.statusCode == 200, let d = data,
                  let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                  let bs = j["bundles"] as? [String], let ns = j["names"] as? [String] else { return }
            let next = (bundles: Set(bs.map(NoticeTap.norm).filter { !$0.isEmpty }), names: Set(ns.map(NoticeTap.norm).filter { !$0.isEmpty }))
            DispatchQueue.main.async {
                guard let me = self else { return }
                let first = me.allow == nil
                me.allow = next
                if first { me.log("拿到通知名单：\(next.bundles.count) 个包标识、\(next.names.count) 个应用名") }
            }
        }.resume()
    }

    func post(_ body: [String: Any]) {
        guard let (u, token) = endpoint("/api/notice"), let data = try? JSONSerialization.data(withJSONObject: body) else { return }
        var req = URLRequest(url: u)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(token, forHTTPHeaderField: "X-Diting-Token")
        req.httpBody = data
        session.dataTask(with: req) { [weak self] _, resp, err in
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            if code != 200, body["beat"] == nil { DispatchQueue.main.async { self?.log("通知没送到服务（\(code == 0 ? (err?.localizedDescription ?? "连不上") : "HTTP \(code)")）") } }
        }.resume()
    }
}
