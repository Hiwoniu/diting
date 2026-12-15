// 原生悬浮窗的颜色、字体和数据模型。颜色照 design/mobbin/v2/float.html 抄过来。
// 颜色按「语义」取名（tx 正文、tx2 次要……），浅色值和网页一致，深色值是补的，跟随系统外观切换。
import AppKit
import ImageIO
import CoreImage

/// 悬浮窗可选主题（4 套 Apple 液态彩色流动背景 + 1 套纯液态玻璃）
enum FloatTheme: String, CaseIterable {
    case auroraOcean = "aurora-ocean"
    case sunsetSilk = "sunset-silk"
    case iridescentPrism = "iridescent-prism"
    case midnightEmerald = "midnight-emerald"
    case pureGlass = "pure-glass"

    var title: String {
        switch self {
        case .auroraOcean: return "极光深海（液态流动）"
        case .sunsetSilk: return "日落熔金（液态流动）"
        case .iridescentPrism: return "虹彩琉璃（浅色流动）"
        case .midnightEmerald: return "午夜翡翠（液态流动）"
        case .pureGlass: return "纯液态玻璃（暗色极光）"
        }
    }

    var isDark: Bool { self != .iridescentPrism }
    var hasImage: Bool { self != .pureGlass }

    private static var cache: [String: CGImage] = [:]

    func loadCGImage() -> CGImage? {
        guard hasImage else { return nil }
        if let hit = Self.cache[rawValue] { return hit }
        guard let url = Bundle.main.resourceURL?.appendingPathComponent("themes/\(rawValue).jpg"),
              let src = CGImageSourceCreateWithURL(url as CFURL, nil),
              let raw = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return nil }
        let img = Self.lowFrequency(raw, dark: isDark) ?? raw
        Self.cache[rawValue] = img
        return img
    }

    /// 把主题图压成「低频氛围光」（liquid-glass.md §1 Layer 2）：
    /// 大半径高斯模糊抹掉丝带的锐利高光边，再略降饱和；深色主题顺带压一点亮度，避免亮带压在文字后面。
    private static func lowFrequency(_ img: CGImage, dark: Bool) -> CGImage? {
        let ci = CIImage(cgImage: img)
        let extent = ci.extent
        let radius = max(extent.width, extent.height) * 0.035   // 1200px 图约 42px
        guard let blur = CIFilter(name: "CIGaussianBlur") else { return nil }
        blur.setValue(ci.clampedToExtent(), forKey: kCIInputImageKey)
        blur.setValue(radius, forKey: kCIInputRadiusKey)
        guard var out = blur.outputImage?.cropped(to: extent) else { return nil }
        if let cc = CIFilter(name: "CIColorControls") {
            cc.setValue(out, forKey: kCIInputImageKey)
            cc.setValue(dark ? 0.82 : 0.9, forKey: kCIInputSaturationKey)
            cc.setValue(dark ? -0.05 : 0, forKey: kCIInputBrightnessKey)
            if let o = cc.outputImage { out = o }
        }
        return CIContext(options: [.cacheIntermediates: false]).createCGImage(out, from: extent)
    }
}

enum Theme {
    static let prefKey = "diting.floatTheme"
    /// 当前选中的悬浮窗主题（默认「极光深海」，持久化在 UserDefaults）
    static var current: FloatTheme {
        get {
            if let raw = UserDefaults.standard.string(forKey: prefKey), let t = FloatTheme(rawValue: raw) { return t }
            return .auroraOcean
        }
        set {
            UserDefaults.standard.set(newValue.rawValue, forKey: prefKey)
            dark = newValue.isDark
        }
    }
    /// 当前是否深色文字体系（由所选主题决定，确保高对比）
    static var dark = true
    /// 用 macOS 26 的液态玻璃（否则是老的毛玻璃；开启「降低透明度」时自动降级为实心）
    static var liquid = false
    static var scale: CGFloat = 2
    /// 当前是否真正在用原生液态玻璃（受系统无障碍「降低透明度」约束）
    static var activeLiquid: Bool { liquid && !DS.reduceTransparency }

    static func resolveDark(appearance: NSAppearance) -> Bool {
        current.isDark
    }
}

func rgb(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255,
            green: CGFloat((hex >> 8) & 0xff) / 255,
            blue: CGFloat(hex & 0xff) / 255, alpha: a)
}
private func dyn(_ l: CGColor, _ d: CGColor) -> CGColor { Theme.dark ? d : l }

/// 语义色表（严格对齐 Liquid Glass Design Spec tokens.json：高对比、通透、零发灰）
enum C {
    static var tx: CGColor { dyn(rgb(0x111216), DS.DarkInk.primary) }
    // 暗色只用 tokens.json darkInk 三档：primary 0.96 / secondary 0.62 / tertiary 0.46
    static var tx2: CGColor { dyn(rgb(0x3D404A), DS.DarkInk.secondary) }
    static var tx3: CGColor { dyn(rgb(0x606573), DS.DarkInk.secondary) }
    static var tx4: CGColor { dyn(rgb(0x9BA0AE), DS.DarkInk.tertiary) }
    static var line: CGColor {
        dyn(rgb(0, DS.increaseContrast ? 0.20 : 0.09), DS.white(DS.increaseContrast ? 0.22 : 0.09))
    }
    static var cardSubtle: CGColor {
        dyn(rgb(0, DS.increaseContrast ? 0.18 : 0.08), DS.white(DS.increaseContrast ? 0.28 : 0.10))
    }
    static var sunk: CGColor {
        if DS.reduceTransparency { return dyn(rgb(0xE8EAF0), DS.white(0.14)) }
        return dyn(rgb(0, 0.06), DS.white(0.10))
    }
    static var sunkHover: CGColor {
        if DS.reduceTransparency { return dyn(rgb(0xDCDFE8), DS.white(0.22)) }
        return dyn(rgb(0, 0.11), DS.white(0.17))
    }
    /// Luminous Pastels 语义强调色（暗色表面柔和发光、浅色表面清晰锐利）
    static var acc: CGColor { dyn(rgb(0x3F62EB), DS.Accent.blue) }
    static var accSoft: CGColor { dyn(rgb(0x3F62EB, 0.13), DS.rgba(0.36, 0.58, 0.98, 0.24)) }
    static var accInk: CGColor { dyn(rgb(0x2A4BC7), rgb(0x9AC0FF)) }
    static var p0: CGColor { dyn(rgb(0xD9383D), DS.Accent.coral) }
    static var ok: CGColor { dyn(rgb(0x228E58), DS.Accent.emerald) }
    static var warn: CGColor { dyn(rgb(0xC67118), DS.Accent.amber) }
    /// 外框底色：有液态彩色背景图时只叠轻度护字幕，既显流动色彩又保极致对比度
    static var tint: CGColor {
        if Theme.current.hasImage {
            if DS.reduceTransparency {
                return dyn(rgb(0xFFFFFF, 0.56), DS.rgba(0.05, 0.06, 0.09, 0.62))
            }
            return dyn(rgb(0xFFFFFF, 0.30), DS.rgba(0.04, 0.05, 0.08, 0.36))
        }
        if DS.reduceTransparency {
            return dyn(rgb(0xF9FAFC, 0.98), rgb(0x14161C, 0.97))
        }
        return Theme.activeLiquid
            ? dyn(rgb(0xFFFFFF, 0.72), DS.rgba(0.055, 0.062, 0.082, 0.62))
            : dyn(rgb(0xFFFFFF, 0.84), DS.rgba(0.065, 0.072, 0.095, 0.78))
    }
    /// macOS 26 液态玻璃自身的着色：暗色轻染保留清透折射，浅色保底高亮度
    static var glassTint: NSColor {
        if DS.reduceTransparency {
            return Theme.dark
                ? NSColor(srgbRed: 20 / 255, green: 22 / 255, blue: 28 / 255, alpha: 0.98)
                : NSColor(srgbRed: 250 / 255, green: 251 / 255, blue: 253 / 255, alpha: 0.98)
        }
        return Theme.dark
            ? NSColor(srgbRed: 14 / 255, green: 16 / 255, blue: 22 / 255, alpha: 0.30)
            : NSColor(srgbRed: 255 / 255, green: 255 / 255, blue: 255 / 255, alpha: 0.78)
    }
    /// 阴影层的实心底色（被毛玻璃盖住，只为投影）
    static var shadowFill: CGColor { dyn(rgb(0xF4F5F8), rgb(0x111318)) }
    static var alertTint: CGColor { dyn(rgb(0xDF3F44, 0.92), DS.rgba(0.86, 0.28, 0.28, 0.90)) }
    static var hair: CGColor {
        if DS.increaseContrast { return dyn(rgb(0, 0.28), DS.DarkBorder.highContrastStroke) }
        return dyn(rgb(0, 0.12), DS.white(0.16))
    }
    /// 单层内嵌卡（暗色严格遵循 tokens.json darkSurface.insetCard，浅色用极淡柔灰避免黄膏药感）
    /// 阅读区单层内嵌卡（components.md §4：暗色 insetCard 0.22 + 0.5pt cardSubtle 0.07）
    static var insetCard: CGColor { dyn(rgb(0x000000, 0.045), DS.DarkSurface.insetCard) }
    static var insetCardRing: CGColor { dyn(rgb(0, DS.increaseContrast ? 0.20 : 0.07), DS.DarkBorder.cardSubtle) }
    static var decBg: CGColor { dyn(rgb(0x000000, 0.042), DS.rgba(0, 0, 0, DS.reduceTransparency ? 0.42 : 0.28)) }
    static var decLabel: CGColor { dyn(rgb(0xB26A09), DS.Accent.amber) }
    static var decText: CGColor { dyn(rgb(0x262930), DS.white(0.90)) }
    /// Primary Glass Button（components.md §1：暗色白染 0.94/1.0 配 #0F0F0F 墨水）
    static var priBg: CGColor { dyn(rgb(0x141518), DS.white(0.94)) }
    static var priBgHover: CGColor { dyn(rgb(0x000000), DS.white(1.0)) }
    static var priTx: CGColor { dyn(rgb(0xFFFFFF), DS.DarkInk.onPrimaryGlassButton) }
    static var undoBg: CGColor { dyn(rgb(0x18191D, 0.94), rgb(0x232630, 0.96)) }
    static var undoTx: CGColor { DS.DarkInk.primary }
    static var undoBtn: CGColor { DS.Accent.blue }
    static var undoOk: CGColor { DS.Accent.emerald }
    static var chipBg: CGColor { dyn(rgb(0xFFFFFF, 0.85), DS.white(0.08)) }
    static var chipBorder: CGColor { dyn(rgb(0, 0.11), DS.white(0.12)) }
    static var chipDef: CGColor { dyn(rgb(0x3F62EB, 0.50), DS.rgba(0.36, 0.58, 0.98, 0.65)) }
    static var qbBg: CGColor { dyn(rgb(0xFFFFFF, 0.88), DS.white(0.10)) }
    static var qbBgHover: CGColor { dyn(rgb(0xFFFFFF), DS.white(0.18)) }
    static var qbRing: CGColor { dyn(rgb(0, 0.12), DS.white(0.14)) }
    static var curRow: CGColor { dyn(rgb(0x3F62EB, 0.10), DS.rgba(0.36, 0.58, 0.98, 0.20)) }
    static var flashRow: CGColor { dyn(rgb(0x3F62EB, 0.22), DS.rgba(0.36, 0.58, 0.98, 0.34)) }
    static var stack1: CGColor { dyn(rgb(0xFFFFFF, 0.72), DS.rgba(0.09, 0.10, 0.14, 0.72)) }
    static var stack2: CGColor { dyn(rgb(0xFFFFFF, 0.48), DS.rgba(0.09, 0.10, 0.14, 0.48)) }
    static var stackHover: CGColor { dyn(rgb(0xFFFFFF, 0.92), DS.rgba(0.14, 0.16, 0.22, 0.90)) }
    static var stackRing: CGColor { dyn(rgb(0, 0.10), DS.white(0.12)) }
    static var doneRing: CGColor { dyn(rgb(0xE6F6EE), DS.Accent.emeraldGlassTint) }
    static var kbdBorder: CGColor { dyn(rgb(0, 0.15), DS.white(0.18)) }
    static var kbdBg: CGColor { dyn(rgb(0xFFFFFF, 0.75), DS.white(0.08)) }
    static var sep: CGColor { dyn(rgb(0, 0.14), DS.white(0.18)) }
    static var white: CGColor { rgb(0xFFFFFF) }

    static func why(_ w: String) -> CGColor {
        switch w {
        case "ask": return accInk
        case "err": return p0
        case "chk": return dyn(rgb(0x1C7A49), DS.Accent.emerald)
        case "cut": return dyn(rgb(0xB5541A), DS.Accent.amber)
        default: return tx2
        }
    }
}

enum F {
    static func s(_ size: CGFloat, _ w: NSFont.Weight = .regular) -> NSFont { .systemFont(ofSize: size, weight: w) }
    /// 等宽数字（font-variant-numeric: tabular-nums）
    static func num(_ size: CGFloat, _ w: NSFont.Weight = .regular) -> NSFont { .monospacedDigitSystemFont(ofSize: size, weight: w) }
    static func mono(_ size: CGFloat, _ w: NSFont.Weight = .medium) -> NSFont { .monospacedSystemFont(ofSize: size, weight: w) }
}

// MARK: - 数据模型（对应 web/panel.js 的 model(e)）

struct FItem: Equatable {
    var key: String
    var p: Int?          // 0–3；nil = 没设优先级（自动算出 0 格时也是 nil）
    var auto = false     // p 是按内容自动算的，不是手动设的
    var proj: String
    var src: String
    var why: String
    var since: Double    // 毫秒
    var agent: Bool
    var title: String
    var need: String
    var g: Int { p ?? 4 }
}

/// 一条 /api/state 的 waiting 记录 → FItem
func fitem(_ e: [String: Any]) -> FItem? {
    guard let key = e["key"] as? String else { return nil }
    let proj = (e["projectName"] as? String) ?? ""
    var t = (e["title"] as? String) ?? ""
    if !proj.isEmpty, t.hasPrefix(proj + " · ") { t = String(t.dropFirst(proj.count + 3)) }
    // prio：实际档位（手动设了就是它，没设就是服务端按内容自动算的）；旧服务没有这个字段时退回 priority
    let pr = (e["prio"] as? String) ?? (e["priority"] as? String) ?? ""
    let auto = (e["prioAuto"] as? Bool) == true
    var p: Int? = nil
    if pr.count == 2, pr.hasPrefix("P"), let n = Int(pr.dropFirst()), (0...3).contains(n) { p = n }
    let agent = (e["type"] as? String) == "session"
    let tag = (e["tag"] as? String) ?? ""
    let tagIsMeta = tag.hasSuffix("前") || tag == "今天" || (tag.count == 2 && tag.hasPrefix("P") && Int(tag.dropFirst()).map { (0...3).contains($0) } == true)
    let src = agent ? (((e["agent"] as? String).flatMap { $0.isEmpty ? nil : $0 }) ?? "会话") : (!tag.isEmpty && !tagIsMeta ? tag : "待办")
    let c = (e["card"] as? [String: Any]) ?? [:]
    let need = ((c["need"] as? String).flatMap { $0.isEmpty ? nil : $0 }) ?? ((c["asked"] as? String) ?? "")
    // 为什么在等（web/core.js 的 whyOf）
    var why = "info"
    if !agent {
        why = tag.hasSuffix("前") ? "due" : (tag.isEmpty || tagIsMeta ? "todo" : "reply")
    } else {
        let w = (c["why"] as? String) ?? ""
        if w.contains("问题") || w.contains("回话") { why = "ask" }
        else if w.contains("验收") { why = "chk" }
        else if w.contains("出错") { why = "err" }
        else if w.contains("打断") { why = "cut" }
    }
    let since = (e["since"] as? NSNumber)?.doubleValue ?? 0
    return FItem(key: key, p: p, auto: auto, proj: proj.isEmpty ? (agent ? "" : "自己的事") : proj, src: src, why: why, since: since,
                 agent: agent, title: t.isEmpty ? "（没有标题）" : t, need: need)
}

/// 一条在跑的会话（/api/state 的 running）
struct RItem: Equatable {
    var key: String
    var title: String
    var proj: String
    var src: String
    var detail: String
    var mayBlock: Bool
}

func ritem(_ e: [String: Any]) -> RItem? {
    guard let key = e["key"] as? String else { return nil }
    let proj = (e["projectName"] as? String) ?? ""
    var t = (e["title"] as? String) ?? ""
    if !proj.isEmpty, t.hasPrefix(proj + " · ") { t = String(t.dropFirst(proj.count + 3)) }
    let src = ((e["agent"] as? String).flatMap { $0.isEmpty ? nil : $0 }) ?? "会话"
    return RItem(key: key, title: t.isEmpty ? "（没有标题）" : t, proj: proj, src: src,
                 detail: (e["detail"] as? String) ?? "", mayBlock: e["mayBlock"] as? Bool == true)
}

/// 来源颜色和字母（web/core.js 的 SRCS）
func srcStyle(_ name: String) -> (UInt32, String) {
    if name.isEmpty { return (0x8E8E88, "✓") }
    let n = name.lowercased()
    let table: [([String], UInt32, String)] = [
        (["claude"], 0xD97757, "C"), (["codex"], 0x111111, "X"), (["antigravity", "gemini"], 0x4F7BF7, "A"),
        (["豆包", "doubao"], 0x3C8CFF, "豆"), (["chatgpt", "openai"], 0x10A37F, "G"), (["opencode"], 0x6B6BF0, "O"),
        (["cursor"], 0x222222, "Cu"), (["微信", "wechat"], 0x2BAE66, "微"), (["飞书", "feishu"], 0x3370FF, "飞"),
    ]
    for (keys, hex, ch) in table where keys.contains(where: { n.contains($0) }) { return (hex, ch) }
    if name == "待办" { return (0x8E8E88, "✓") }
    return (0x8E8E88, String(name.prefix(1)))
}

let WHY = ["ask": "在问你", "chk": "等验收", "err": "出错停下", "cut": "被打断", "info": "告诉你一声",
           "due": "今天到期", "todo": "今天要做", "reply": "等你回"]
func pName(_ p: Int?, auto: Bool = false) -> String {
    let n = p.map { [0: "紧急", 1: "高", 2: "中", 3: "低"][$0] ?? "未设" }
    if auto { return n.map { "自动 · \($0)" } ?? "不急" }
    return n ?? "未设"
}

/// 「4 分钟」「2 小时」（web/panel.js 的 agoLong）
func agoLong(_ ms: Double) -> String {
    guard ms > 0 else { return "" }
    let m = max(0, Int((Date().timeIntervalSince1970 * 1000 - ms) / 60000 + 0.5))
    if m < 1 { return "刚刚" }
    if m < 60 { return "\(m) 分钟" }
    if m < 1440 { return "\(m / 60) 小时" }
    return "\(Int((Double(m) / 1440).rounded())) 天"
}

/// 稍后的几个选项（web/core.js 的 snoozeOpts，取前 5 个）
struct Snz { let k: String; let short: String; let when: String; let h: Double; let def: Bool }
func snoozeOpts() -> [Snz] {
    let now = Date(), cal = Calendar.current
    func hm(_ d: Date) -> String { let c = cal.dateComponents([.hour, .minute], from: d); return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0) }
    func at(_ d: Date) -> Double { max(0.05, d.timeIntervalSince(now) / 3600) }
    let tonight = cal.date(bySettingHour: 21, minute: 0, second: 0, of: now)
    let nextDay = cal.date(byAdding: .day, value: 1, to: now) ?? now.addingTimeInterval(86400)
    let tmr = cal.date(bySettingHour: 9, minute: 0, second: 0, of: nextDay) ?? nextDay
    let wd = cal.component(.weekday, from: now) - 1          // 0 = 周日
    let toMon = (8 - wd) % 7 == 0 ? 7 : (8 - wd) % 7
    let nextMonBase = cal.date(byAdding: .day, value: toMon, to: now) ?? now.addingTimeInterval(Double(toMon) * 86400)
    let mon = cal.date(bySettingHour: 9, minute: 0, second: 0, of: nextMonBase) ?? nextMonBase
    let wk = Array("日一二三四五六")
    let tmrIdx = cal.component(.weekday, from: tmr) - 1
    let tmrDay = wk.indices.contains(tmrIdx) ? String(wk[tmrIdx]) : ""
    let mc = cal.dateComponents([.month, .day], from: mon)
    var L: [Snz] = [
        Snz(k: "30m", short: "30 分钟", when: hm(now.addingTimeInterval(1800)), h: 0.5, def: false),
        Snz(k: "2h", short: "2 小时", when: hm(now.addingTimeInterval(7200)), h: 2, def: true),
    ]
    if let tonight, tonight > now { L.append(Snz(k: "tonight", short: "今晚", when: "21:00", h: at(tonight), def: false)) }
    L.append(Snz(k: "tmr", short: "明天", when: (tmrDay.isEmpty ? "" : "周\(tmrDay) ") + "09:00", h: at(tmr), def: false))
    L.append(Snz(k: "mon", short: "下周一", when: "\(mc.month ?? 0)/\(mc.day ?? 0) 09:00", h: at(mon), def: false))
    L.append(Snz(k: "30d", short: "30 天", when: "30 天后", h: 720, def: false))
    return Array(L.prefix(5))
}
