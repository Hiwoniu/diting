// diting-ax：借 macOS 辅助功能，在某个程序的窗口里找到指向某条对话的链接并按下去。
// 给没有"打开某条对话"链接的程序用（目前是 Antigravity）：它左侧栏每条对话都是一个链接，地址以 /c/<对话编号> 结尾。
// 只读界面树、按那条链接；左侧栏没有时往它自己的搜索框里填标题再按结果。不动别的。
//
// 左侧栏只列每个项目最近几条，归档的也不在；找不到时退一步：把它调到前面，点"搜索对话"，填标题，选中结果里那一条按回车。
// 回车之前确认焦点在搜索框或那条结果上（不会落进聊天输入框把草稿发出去）；按完看网页标题换成这条才算数。
//
// --row：左侧栏每条对话不是链接、而是一行（AXRow，名字是"标题 相对时间"，比如 DeepSeek Harness）。按标题认那一行按下去，
// 按完看窗口标题换成"标题 — 程序名"才算数；没有搜索可退，找不到就算没找到。
//
// 用法：diting-ax --bundle <bundle id> [--url-suffix /c/<编号>] [--title <标题>] [--project <项目名>] [--row] [--prompt]
// 退出码：0 按到了；2 没有辅助功能权限；3 程序没开；4 没找到这条对话；64 参数不对
import AppKit
import ApplicationServices

var bundle = "", suffix = "", title = "", project = "", prompt = false, rowMode = false
var it = CommandLine.arguments.dropFirst().makeIterator()
while let a = it.next() {
    switch a {
    case "--bundle": bundle = it.next() ?? ""
    case "--url-suffix": suffix = it.next() ?? ""
    case "--title": title = it.next() ?? ""
    case "--project": project = it.next() ?? ""
    case "--prompt": prompt = true
    case "--row": rowMode = true
    default: break
    }
}
let t0 = Date()
/// 退出前要做的事（把辅助功能开关恢复原样）
var cleanup: () -> Void = {}
func out(_ code: Int32, _ msg: String) -> Never {
    cleanup()
    print("\(msg)（\(Int(Date().timeIntervalSince(t0) * 1000))ms）")
    exit(code)
}
if bundle.isEmpty || (suffix.isEmpty && title.isEmpty) || (rowMode && title.isEmpty) { out(64, "参数不对") }

// 权限算在拉起这个程序的那个 App 头上（谛听.app 拉起服务、服务再调这里，算谛听的）
let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt] as CFDictionary
if !AXIsProcessTrustedWithOptions(opts) { out(2, "没有辅助功能权限") }

guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first else { out(3, "程序没开") }
let root = AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetMessagingTimeout(root, 1.0)
// Electron 程序默认不给网页内容建辅助功能树，要先打开这个开关。
// 这个开关一直开着，Chromium 每次界面变化都要同步更新整棵树：切对话、长对话滚动、流式输出都会明显变卡。
// 所以用完关回去。读屏（旁白）走的是 AXEnhancedUserInterface，不靠这个开关；旁白开着时保守点不动它。
AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue)
if !NSWorkspace.shared.isVoiceOverEnabled {
    cleanup = {
        // 按下之后给它一点时间把点击派发出去，再拆树
        Thread.sleep(forTimeInterval: 0.05)
        AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanFalse)
    }
}

func attr(_ e: AXUIElement, _ n: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(e, n as CFString, &v) == .success ? v : nil
}
func str(_ e: AXUIElement, _ n: String) -> String {
    (attr(e, n) as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
}
func urlOf(_ e: AXUIElement) -> String {
    if let u = attr(e, "AXURL") as? URL { return u.absoluteString }
    if let u = attr(e, "AXURL") { return "\(u)" }
    return ""
}

// 先按编号找（最准）；编号对不上再按标题找，标题要整条相等，而且只能有一条，免得按错
func find() -> AXUIElement? {
    var byTitle: [AXUIElement] = []
    var seen = 0
    func walk(_ e: AXUIElement, _ depth: Int) -> AXUIElement? {
        seen += 1
        if seen > 30000 || depth > 60 { return nil }
        if str(e, "AXRole") == "AXLink" {
            if !suffix.isEmpty {
                let u = urlOf(e)
                // 编号后面要么结束，要么紧跟 / ? #，免得 /c/abc 撞上 /c/abcdef
                if let r = u.range(of: suffix), u[r.upperBound...].first.map({ "/?#".contains($0) }) ?? true { return e }
            }
            if !title.isEmpty {
                let names = [str(e, "AXDescription"), str(e, "AXTitle"), str(e, "AXValue")]
                if names.contains(title) { byTitle.append(e) }
            }
        }
        for c in (attr(e, "AXChildren") as? [AXUIElement]) ?? [] {
            if let hit = walk(c, depth + 1) { return hit }
        }
        return nil
    }
    let wins = (attr(root, "AXWindows") as? [AXUIElement]) ?? []
    for w in wins { if let hit = walk(w, 0) { return hit } }
    return byTitle.count == 1 ? byTitle[0] : nil
}

// 网页标题换到这条对话后才会变，拿这个确认真的打开了：Antigravity 是"对话标题 - 项目 - Antigravity"，DeepSeek 是"对话标题 — DeepSeek Harness"
func titled(_ t: String) -> Bool { t == title || t.hasPrefix(title + " - ") || t.hasPrefix(title + " — ") }
func opened() -> Bool {
    var hit = false
    // 窗口标题不靠网页的辅助功能树，最便宜，先看它
    for w in (attr(root, "AXWindows") as? [AXUIElement]) ?? [] where titled(str(w, "AXTitle")) { return true }
    func walk(_ e: AXUIElement, _ depth: Int) {
        if hit || depth > 12 { return }
        if str(e, "AXRole") == "AXWebArea" {
            let t = str(e, "AXTitle")
            if titled(t) { hit = true }
            return
        }
        for c in (attr(e, "AXChildren") as? [AXUIElement]) ?? [] { walk(c, depth + 1) }
    }
    for w in (attr(root, "AXWindows") as? [AXUIElement]) ?? [] { walk(w, 0) }
    return hit
}
func waitOpened(_ tries: Int) -> Bool { poll(tries) { opened() ? true : nil } ?? false }

// ---- 按左侧栏的一行 ----
// 行的名字是"标题 相对时间"（"企业微信分享只能WorkBuddy原因 2分钟"）。标题后面只许再跟一个不带空格的短词，
// 免得"X"撞上"X (1) 2分钟"。同名的多条用它上面那个项目分组行（名字就是项目名）再分，还分不开就不按。
func rowLabel(_ e: AXUIElement) -> String { let t = str(e, "AXTitle"); return t.isEmpty ? str(e, "AXDescription") : t }
func rowMatches(_ l: String) -> Bool {
    if l == title { return true }
    guard l.hasPrefix(title + " ") else { return false }
    let rest = l.dropFirst(title.count + 1)
    return !rest.isEmpty && rest.count <= 16 && !rest.contains(where: { $0.isWhitespace })
}
func findRow() -> (AXUIElement?, String) {
    var hits: [(AXUIElement, String)] = []   // 那一行和它所在的分组
    var seen = 0
    func walk(_ e: AXUIElement, _ depth: Int) {
        seen += 1
        if seen > 30000 || depth > 60 { return }
        let kids = (attr(e, "AXChildren") as? [AXUIElement]) ?? []
        var group = ""
        for c in kids {
            if str(c, "AXRole") == "AXRow" {
                let l = rowLabel(c)
                if rowMatches(l) { hits.append((c, group)) }
                else if !l.contains(" ") || l == project { group = l }   // 分组行：名字就是项目名，不带相对时间
                continue
            }
            walk(c, depth + 1)
        }
    }
    for w in (attr(root, "AXWindows") as? [AXUIElement]) ?? [] { walk(w, 0) }
    if hits.count == 1 { return (hits[0].0, "") }
    if hits.count > 1, !project.isEmpty {
        let p = hits.filter { $0.1 == project }
        if p.count == 1 { return (p[0].0, "") }
    }
    return (nil, hits.isEmpty ? "左侧栏没有这一条" : "左侧栏有 \(hits.count) 条同名的，分不开（分组：\(hits.map { $0.1 })）")
}
if rowMode {
    var why = ""
    var rounds = 0
    while Date().timeIntervalSince(t0) < 1.5 {
        rounds += 1
        if opened() { out(0, "本来就开着这条（第 \(rounds) 轮）") }
        let (row, w) = findRow()
        why = w
        if let row {
            let r = AXUIElementPerformAction(row, kAXPressAction as CFString)
            if r != .success { out(4, "按不下去（\(r.rawValue)）") }
            // 按下去是网页里的点击，切过去要一小会儿；窗口标题换了才算
            for _ in 0..<15 { if opened() { out(0, "按到了（第 \(rounds) 轮）") }; Thread.sleep(forTimeInterval: 0.1) }
            out(4, "按了那一行，但窗口标题没换成这条")
        }
        Thread.sleep(forTimeInterval: 0.1)
    }
    out(4, why.isEmpty ? "没找到这条对话" : why)
}

// 刚打开开关时网页的树是慢慢建出来的，多等几轮
var hit: AXUIElement? = nil
var rounds = 0
// 左侧栏的链接一般第一轮就在；最多等 1.5 秒，再不行就走搜索，别让人干等
while Date().timeIntervalSince(t0) < 1.5 {
    rounds += 1
    // 本来就开着这条（左侧栏折叠时常见），不用再找
    if !title.isEmpty, opened() { out(0, "本来就开着这条（第 \(rounds) 轮）") }
    hit = find()
    if hit != nil { break }
    Thread.sleep(forTimeInterval: 0.1)
}
if let link = hit {
    let r = AXUIElementPerformAction(link, kAXPressAction as CFString)
    if r != .success { out(4, "按不下去（\(r.rawValue)）") }
    out(0, "按到了（第 \(rounds) 轮）")
}

// ---- 退一步：用它自己的"搜索对话" ----
func all(_ match: (AXUIElement) -> Bool) -> [AXUIElement] {
    var found: [AXUIElement] = []
    var seen = 0
    func walk(_ e: AXUIElement, _ depth: Int) {
        seen += 1
        if seen > 30000 || depth > 60 { return }
        if match(e) { found.append(e) }
        for c in (attr(e, "AXChildren") as? [AXUIElement]) ?? [] { walk(c, depth + 1) }
    }
    for w in (attr(root, "AXWindows") as? [AXUIElement]) ?? [] { walk(w, 0) }
    return found
}
func poll<T>(_ tries: Int = 8, _ f: () -> T?) -> T? {
    for i in 0..<tries { if let v = f() { return v }; if i < tries - 1 { Thread.sleep(forTimeInterval: 0.2) } }
    return nil
}
if title.isEmpty { out(4, "没找到这条对话") }
let isSearchBtn: (AXUIElement) -> Bool = { e in
    // 新版叫"搜索会话"，旧版叫"搜索对话"/"Search Conversations"
    guard str(e, "AXRole") == "AXButton" else { return false }
    let n = (str(e, "AXDescription").isEmpty ? str(e, "AXTitle") : str(e, "AXDescription")).lowercased()
    return ["search conversations", "search sessions", "搜索对话", "搜索会话"].contains(n)
}
let isSearchBox: (AXUIElement) -> Bool = { e in
    let role = str(e, "AXRole")
    guard role == "AXComboBox" || role == "AXTextField" || role == "AXSearchField" else { return false }
    let ph = str(e, "AXPlaceholderValue").lowercased()
    return ph.contains("search for conversations") || ph.contains("search conversations") || ph.contains("search sessions") || ph.contains("搜索对话") || ph.contains("搜索会话")
}
// 它在后台时网页的计时器被放慢，搜索结果出不来；先调到前面（谛听本来也要把它调到前面）。
// 新系统里后台进程调 activate() 不一定管用，借 open
let op = Process(); op.executableURL = URL(fileURLWithPath: "/usr/bin/open"); op.arguments = ["-b", bundle]
try? op.run(); op.waitUntilExit()
_ = poll(10) { NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier ? true : nil }
// 搜索框可能已经开着；没开就点那个放大镜
var box = all(isSearchBox).first
if box == nil {
    guard let btn = all(isSearchBtn).first else { out(4, "没找到这条对话，也没找到搜索按钮") }
    AXUIElementPerformAction(btn, kAXPressAction as CFString)
    box = poll { all(isSearchBox).first }
}
guard let field = box else { out(4, "搜索框没打开") }
AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue)
AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, title as CFString)

// 结果一行的文字是"标题 项目名 [Unarchive] 3d"。一行是搜索列表下面的一个子元素（多半是 AXGroup），字散在它的子孙里，拼起来比。
// 标题后面紧跟空格才算；同名的多条再用项目名分，还分不开就不按
func rowText(_ e: AXUIElement) -> String {
    for n in ["AXValue", "AXDescription", "AXTitle"] { let v = str(e, n); if !v.isEmpty { return v } }
    return ""
}
func deepText(_ e: AXUIElement, _ depth: Int = 0) -> String {
    let own = rowText(e)
    if !own.isEmpty || depth > 6 { return own }
    return ((attr(e, "AXChildren") as? [AXUIElement]) ?? []).map { deepText($0, depth + 1) }.filter { !$0.isEmpty }.joined(separator: " ")
}
let pick: AXUIElement? = poll(20) {
    // 只看搜索那个列表：对话正文里的列表（AXContentList）不算
    let lists = all { str($0, "AXRole") == "AXList" && str($0, "AXSubrole") != "AXContentList" }
    let rows = lists.flatMap { (attr($0, "AXChildren") as? [AXUIElement]) ?? [] }.filter { e in
        let t = deepText(e)
        return t == title || t.hasPrefix(title + " ")
    }
    if rows.count == 1 { return rows[0] }
    if rows.count > 1, !project.isEmpty {
        let byProj = rows.filter { let t = deepText($0); return t == title + " " + project || t.hasPrefix(title + " " + project + " ") }
        if byProj.count == 1 { return byProj[0] }
    }
    return nil
}
guard let row = pick else {
    let lists = all { str($0, "AXRole") == "AXList" && str($0, "AXSubrole") != "AXContentList" }
    let seen = lists.flatMap { (attr($0, "AXChildren") as? [AXUIElement]) ?? [] }.prefix(6).map { deepText($0).prefix(60) }
    out(4, "搜索里没找到唯一的一条（框里是「\(str(field, "AXValue"))」，列表里有 \(seen)）")
}

// 结果行按 AXPress 会报成功却不跳；先试一下，不行就把它调到前面、在搜索框里按回车（第一条已经选中）
AXUIElementPerformAction(row, kAXPressAction as CFString)
if waitOpened(4) { out(0, "按到了（经搜索）") }
_ = poll(10) { NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier ? true : nil }
AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue)
Thread.sleep(forTimeInterval: 0.15)
// 回车只能落在搜索框里：焦点要是在聊天输入框，回车会把那里的字发出去
func asAXElement(_ o: AnyObject?) -> AXUIElement? {
    guard let o, CFGetTypeID(o) == AXUIElementGetTypeID() else { return nil }
    return unsafeBitCast(o, to: AXUIElement.self)
}
var focused: AnyObject?
let fe: AXUIElement? = AXUIElementCopyAttributeValue(root, kAXFocusedUIElementAttribute as CFString, &focused) == .success ? asAXElement(focused) : nil
// 焦点在搜索框，或者在刚才那条结果上（按过它之后焦点会落到它身上），回车都只会打开这条
func within(_ e: AXUIElement?, _ target: AXUIElement) -> Bool {
    var p = e
    for _ in 0..<8 { guard let q = p else { return false }; if CFEqual(q, target) { return true }; p = asAXElement(attr(q, "AXParent")) }
    return false
}
let boxFocused = (attr(field, "AXFocused") as? Bool) == true || within(fe, field) || within(fe, row)
let fdesc = fe.map { "\(str($0, "AXRole")) 占位「\(str($0, "AXPlaceholderValue"))」值「\(str($0, "AXValue").prefix(20))」" } ?? "无"
guard boxFocused, str(field, "AXValue") == title else { out(4, "搜索里找到了，但焦点不在搜索框，没敢按回车（焦点在 \(fdesc)）") }
let src = CGEventSource(stateID: .hidSystemState)
for down in [true, false] { CGEvent(keyboardEventSource: src, virtualKey: 36, keyDown: down)?.post(tap: .cghidEventTap) }
if waitOpened(10) { out(0, "按到了（经搜索，回车）") }
out(4, "搜索里找到了，但没打开（标题已经填进搜索框）")
