// 把会话登记进系统的聚焦搜索（⌘空格）。显示的是标题、来源·项目、一小段你说过的话；
// 谛听自己搜索时查的全部文字写进 textContent，只用于检索，保证 ⌘空格 搜得和谛听里一样全。
// 每隔一会儿问服务要一份指纹清单（/api/sessions/spotlight?lite=1），只取变了的全文重新登记，删消失了的。
// 点结果 → AppDelegate 收到 CSSearchableItemActionType；点「在谛听里搜索」→ CSQueryContinuationActionType。
import Foundation
import CoreSpotlight
import UniformTypeIdentifiers

final class SpotlightIndex {
    static let domain = "local.diting.session"
    private let index = CSSearchableIndex(name: "diting")
    private var sigs: [String: String]? = nil   // 已登记的：会话 key → 指纹。nil = 还没做过第一次全量
    private var busy = false
    var log: ((String) -> Void)?

    /// 关掉时把登记过的全删掉
    func clear() {
        sigs = nil
        index.deleteAllSearchableItems { [weak self] e in self?.log?(e == nil ? "聚焦搜索：已清空" : "聚焦搜索：清空出错 \(e!.localizedDescription)") }
    }

    func sync(base: String, session: URLSession) {
        if busy { return }
        guard let u = URL(string: base + "/api/sessions/spotlight?lite=1") else { return }
        busy = true
        var rq = URLRequest(url: u); rq.timeoutInterval = 8
        // 先只要 key 和指纹，比出变了的，再分批取这些的全文（全部全文有几 MB，没必要每次都传）
        session.dataTask(with: rq) { [weak self] d, _, _ in
            guard let self = self else { return }
            guard let d = d, let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                  (j["ready"] as? Bool) == true, let list = j["items"] as? [[String: Any]] else {
                DispatchQueue.main.async { self.busy = false }; return
            }
            DispatchQueue.main.async {
                let known = self.sigs ?? [:]
                var all: [String: String] = [:]
                var changed: [String] = []
                for it in list {
                    guard let k = it["key"] as? String, !k.isEmpty else { continue }
                    let sig = (it["sig"] as? String) ?? ""
                    all[k] = sig
                    if known[k] != sig { changed.append(k) }
                }
                self.fetch(base: base, session: session, keys: changed, got: []) { full in self.apply(all: all, full: full) }
            }
        }.resume()
    }

    // 分批 POST 取全文，每批 80 条
    private func fetch(base: String, session: URLSession, keys: [String], got: [[String: Any]], done: @escaping ([[String: Any]]) -> Void) {
        if keys.isEmpty { done(got); return }
        guard let u = URL(string: base + "/api/sessions/spotlight") else { busy = false; return }
        let batch = Array(keys.prefix(80)), rest = Array(keys.dropFirst(80))
        var rq = URLRequest(url: u); rq.timeoutInterval = 15; rq.httpMethod = "POST"
        rq.setValue("application/json", forHTTPHeaderField: "Content-Type")
        rq.httpBody = try? JSONSerialization.data(withJSONObject: ["keys": batch])
        session.dataTask(with: rq) { [weak self] d, _, _ in
            guard let self = self else { return }
            guard let d = d, let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                  let items = j["items"] as? [[String: Any]] else {
                DispatchQueue.main.async { self.busy = false }; return
            }
            DispatchQueue.main.async { self.fetch(base: base, session: session, keys: rest, got: got + items, done: done) }
        }.resume()
    }

    // all：现在该有的全部 key → 指纹；full：变了的那些的全文
    private func apply(all: [String: String], full: [[String: Any]]) {
        let first = sigs == nil
        let old = sigs ?? [:]
        var next: [String: String] = [:]
        // 没变的照旧；变了的以取回来的为准（取的过程中又变了也没关系，下一轮会再比出来）
        for (k, v) in all where old[k] == v { next[k] = v }
        var items: [CSSearchableItem] = []
        for it in full {
            guard let key = it["key"] as? String, !key.isEmpty, all[key] != nil else { continue }
            next[key] = (it["sig"] as? String) ?? ""
            let a = CSSearchableItemAttributeSet(contentType: UTType.text)
            a.title = (it["title"] as? String) ?? "会话"
            a.displayName = a.title
            a.contentDescription = it["desc"] as? String
            a.textContent = it["text"] as? String   // 全部可检索的文字，不显示
            a.keywords = (it["keywords"] as? [String] ?? []) + ["谛听", "会话"]
            if let ts = it["ts"] as? Double, ts > 0 {
                let dt = Date(timeIntervalSince1970: ts / 1000)
                a.contentModificationDate = dt; a.lastUsedDate = dt
            }
            let item = CSSearchableItem(uniqueIdentifier: key, domainIdentifier: Self.domain, attributeSet: a)
            item.expirationDate = Date().addingTimeInterval(60 * 86400)
            items.append(item)
        }
        let gone = old.keys.filter { all[$0] == nil }
        let done: () -> Void = { [weak self] in
            guard let self = self else { return }
            let finish = { (e: Error?) in
                DispatchQueue.main.async {
                    self.busy = false
                    if let e = e { self.log?("聚焦搜索：登记出错 \(e.localizedDescription)"); return }
                    self.sigs = next
                    if first || !items.isEmpty || !gone.isEmpty { self.log?("聚焦搜索：登记 \(items.count) 条，删掉 \(gone.count) 条，共 \(next.count) 条") }
                }
            }
            if items.isEmpty { finish(nil) } else { self.index.indexSearchableItems(items, completionHandler: finish) }
        }
        // 第一次：先把上次留下的整个清掉，免得残留已经不在的会话
        if first { index.deleteSearchableItems(withDomainIdentifiers: [Self.domain]) { _ in done() } }
        else if !gone.isEmpty { index.deleteSearchableItems(withIdentifiers: gone) { _ in done() } }
        else { done() }
    }
}
