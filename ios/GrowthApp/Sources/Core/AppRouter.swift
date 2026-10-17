import Foundation
import Observation

/// 站内通知 `link` 与推送 payload `link` 共用的路由表。
///
/// 后端写的是 **Web 前端路由**（notificationService 的 event.link），实际出现过的值：
/// `/forecast`、`/cps`、`/cps?tab=alerts|forecast|research`、`/week`、`/weekly-reports`、
/// `/projects?focus=<id>`、`/action-items`、`/`。iOS 按同一字符串解析到原生页面；
/// 认不出的链接返回 nil，调用方退回通知中心，不瞎跳。
enum DeepLink: Equatable, Hashable, Identifiable {
    case dashboard
    case forecast
    case cps(tab: String?)
    case projects
    case project(id: Int)
    case today
    case weeklyReports
    case actionItems
    case notifications

    var id: String {
        switch self {
        case .dashboard: return "dashboard"
        case .forecast: return "forecast"
        case .cps(let t): return "cps:\(t ?? "")"
        case .projects: return "projects"
        case .project(let id): return "project:\(id)"
        case .today: return "today"
        case .weeklyReports: return "weekly-reports"
        case .actionItems: return "action-items"
        case .notifications: return "notifications"
        }
    }

    /// 解析 Web 路由。接受相对路径（"/cps?tab=alerts"）或完整 URL（取 path + query）。
    static func parse(_ raw: String?) -> DeepLink? {
        guard var text = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        if !text.hasPrefix("/") {
            guard let u = URL(string: text), u.scheme != nil else { return nil }
            text = u.path.isEmpty ? "/" : u.path
            if let q = u.query { text += "?" + q }
        }
        guard let comps = URLComponents(string: text) else { return nil }
        let path = comps.path.count > 1 && comps.path.hasSuffix("/") ? String(comps.path.dropLast()) : comps.path
        let q: (String) -> String? = { name in comps.queryItems?.first { $0.name == name }?.value }
        switch path {
        case "", "/", "/dashboard": return .dashboard
        case "/forecast": return .forecast
        case "/cps": return .cps(tab: q("tab"))
        case "/projects":
            if let f = q("focus").flatMap(Int.init), f > 0 { return .project(id: f) }
            return .projects
        case "/today", "/week": return .today          // Web「本周管理」在 iOS 由今日更新队列承接
        case "/weekly-reports": return .weeklyReports
        case "/action-items": return .actionItems
        case "/notifications": return .notifications
        default:
            // /projects/123 形式也认
            let parts = path.split(separator: "/")
            if parts.count == 2, parts[0] == "projects", let id = Int(parts[1]), id > 0 { return .project(id: id) }
            return nil
        }
    }

    /// 推送 payload：后端 notificationService 把 event.data 平铺进 payload 顶层，
    /// link 可能在顶层或 data 里（notify 流改造中）。两处都认。
    static func fromPushPayload(_ userInfo: [AnyHashable: Any]) -> DeepLink? {
        if let l = userInfo["link"] as? String { return parse(l) }
        if let d = userInfo["data"] as? [String: Any], let l = d["link"] as? String { return parse(l) }
        return nil
    }
}

/// 全局路由：通知点击 / 推送点击 → `open(link)`，MainTabView 观察 `pending` 执行跳转。
@MainActor
@Observable
final class AppRouter {
    static let shared = AppRouter()
    /// 待执行的跳转（MainTabView 消费后置 nil）
    var pending: DeepLink?
    /// 要打开站内通知中心（推送里没有可识别 link 时的退路）
    var openInbox = false
    /// 业务页要切到的分段（"cps" / "aso"），BusinessView 消费后置 nil
    var businessSegment: String?

    /// 返回 true = 认得这个链接并已排队跳转
    @discardableResult
    func open(_ link: String?) -> Bool {
        guard let target = DeepLink.parse(link) else { return false }
        pending = target
        return true
    }

    func open(_ target: DeepLink) { pending = target }
}
