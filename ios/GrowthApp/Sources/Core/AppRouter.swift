import Foundation
import Observation

/// 打开副驾时固定提问对象，避免会话期间页面切换串用上下文。
struct AIRequestObject: Equatable, Encodable, Sendable {
    var page: String?
    var projectId: Int?
    var year: Int?
    var quarter: String?
    var channelId: Int?
    var productId: Int?
    var reportId: Int?
    var label: String?

    func toJSONDictionary() -> [String: Any] {
        var result: [String: Any] = [:]
        result["page"] = page
        result["projectId"] = projectId
        result["year"] = year
        result["quarter"] = quarter
        result["channelId"] = channelId
        result["productId"] = productId
        result["reportId"] = reportId
        result["label"] = label
        return result
    }
}

/// 站内通知 `link` 与推送 payload `link` 共用的路由表。
///
/// 后端写的是 **Web 前端路由**（notificationService 的 event.link），实际出现过的值：
/// `/forecast`、`/cps`、`/cps?tab=alerts|forecast|research`、`/week`、`/weekly-reports`、
/// `/projects?focus=<id>`、`/action-items`、`/`。iOS 按同一字符串解析到原生页面；
/// 认不出的链接返回 nil，调用方退回通知中心，不瞎跳。
enum DeepLink: Equatable, Hashable, Identifiable {
    case dashboard
    case forecast
    case metrics
    case cps(tab: String?)
    case aso
    case asoTab(String)
    case projects
    case project(id: Int)
    case today
    case weeklyReports
    case actionItems
    case risks
    case monthlyTasks
    case achievements
    case insights
    case notifications
    case archives

    var id: String {
        switch self {
        case .dashboard: return "dashboard"
        case .forecast: return "forecast"
        case .metrics: return "metrics"
        case .cps(let t): return "cps:\(t ?? "")"
        case .aso: return "aso"
        case .asoTab(let t): return "aso:\(t)"
        case .projects: return "projects"
        case .project(let id): return "project:\(id)"
        case .today: return "today"
        case .weeklyReports: return "weekly-reports"
        case .actionItems: return "action-items"
        case .risks: return "risks"
        case .monthlyTasks: return "monthly-tasks"
        case .achievements: return "achievements"
        case .insights: return "insights"
        case .notifications: return "notifications"
        case .archives: return "archives"
        }
    }

    var pageKey: String {
        if case .project = self { return "projects" }
        return id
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
        case "/kpis", "/metrics", "/performances": return .metrics
        case "/cps": return .cps(tab: q("tab"))
        case "/aso":
            if let t = q("tab"), !t.isEmpty { return .asoTab(t) }
            return .aso
        case "/projects":
            if let f = q("focus").flatMap(Int.init), f > 0 { return .project(id: f) }
            return .projects
        case "/today", "/week": return .today          // Web「本周管理」在 iOS 由今日更新队列承接
        case "/weekly-reports": return .weeklyReports
        case "/action-items": return .actionItems
        case "/risks", "/risk-register": return .risks
        case "/monthly-tasks": return .monthlyTasks
        case "/achievements": return .achievements
        case "/insights": return .insights
        case "/notifications": return .notifications
        case "/archives": return .archives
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
    /// CPS 子页签深链目标（"war-room" / "overview" / "forecast" / "metrics" / "alerts" / "research" / "admin"）
    var cpsSubTab: String?
    /// ASO 子页签深链目标（"dashboard" / "keywords" / "analysis" / "coverage" / "coverage-analysis" / "import"）
    var asoSubTab: String?
    /// CPS 投流研究内部子页签目标（"sentinel" / "flow" / "scorecard" / "renewal" / "complaints" / "pay-channels" / "intel"）
    var cpsResearchSubTab: String?
    /// 当前页面上下文标识（供 AI 副驾感知当前页面）
    var activePage: String = "dashboard"
    /// 站内未读通知数量（供顶栏角标和侧栏展示）
    var unreadNotifications: Int = 0

    func refreshUnreadCount() async {
        if let n = try? await API.unreadNotificationCount() {
            unreadNotifications = max(0, n)
        }
    }

    /// 返回 true = 认得这个链接并已排队跳转
    @discardableResult
    func open(_ link: String?) -> Bool {
        guard let target = DeepLink.parse(link) else { return false }
        pending = target
        return true
    }

    func open(_ target: DeepLink) { pending = target }
}
