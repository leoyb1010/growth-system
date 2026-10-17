import Foundation

/// 业务 API 封装，按域分组。全部走 APIClient（自动 Bearer + 401 刷新 + 封装解析）。
enum API {
    // MARK: Auth
    static func login(username: String, password: String) async throws -> LoginResponse {
        try await APIClient.shared.request("/auth/login", method: "POST",
            body: ["username": username, "password": password], as: LoginResponse.self)
    }
    static func me() async throws -> CurrentUser {
        try await APIClient.shared.request("/auth/me", as: CurrentUser.self)
    }
    static func changePassword(old: String, new: String) async throws {
        _ = try await APIClient.shared.send("/auth/change-password", method: "POST",
            body: ["old_password": old, "new_password": new])
    }
    static func logout() async {
        _ = try? await APIClient.shared.send("/auth/logout", method: "POST")
    }

    // MARK: Dashboard
    /// 主控台。期间参数与 Web 一致：mode=quarter|year、year、quarter（v1.105）。
    static func dashboard(period: ReportingPeriod) async throws -> DashboardData {
        try await APIClient.shared.request("/dashboard", query: period.query, as: DashboardData.self)
    }
    /// 今日变更（含 record_id 与可读 diffs）。今日更新队列用它判断「今天更没更」。
    static func todayChanges() async throws -> [TodayChange] {
        try await APIClient.shared.request("/dashboard/today-changes", as: ListWrap<TodayChange>.self).items
    }
    static func badge() async throws -> BadgeSummary {
        try await APIClient.shared.request("/ai/badge-summary", as: BadgeSummary.self)
    }
    /// 驾驶舱经营预测（自然季度 run-rate + 因子）
    static func dashboardForecast(_ factors: DashFactors) async throws -> DashForecast {
        try await APIClient.shared.request("/dashboard/forecast", method: "POST", body: DashForecastBody(factors: factors), as: DashForecast.self)
    }
    /// AI 经营诊断（v1.37.0：结论+归因+行动建议,AI 不可用时后端回退规则诊断）
    static func forecastDiagnosis(_ factors: DashFactors) async throws -> ForecastDiagnosis {
        try await APIClient.shared.request("/ai/forecast-diagnosis", method: "POST", body: DashForecastBody(factors: factors), as: ForecastDiagnosis.self)
    }
    /// 每日提醒（按当前用户归属）
    static func dailyReminders() async throws -> DailyReminders {
        try await APIClient.shared.request("/me/daily-reminders", as: DailyReminders.self)
    }

    // MARK: 指标 KPI / 业绩
    /// 默认拉取「当前季度 + 当前年」，与 Web 一致；不带参数会把四个季度混排(含 GMV 重复多次)。
    /// 调用方可显式传 quarter/year 查看其他周期。
    static func kpis(quarter: String? = nil, year: Int? = nil) async throws -> [KpiItem] {
        let cal = Calendar.current
        let now = Date()
        let q = quarter ?? "Q\((cal.component(.month, from: now) - 1) / 3 + 1)"
        let y = year ?? cal.component(.year, from: now)
        return try await APIClient.shared.request("/kpis", query: ["quarter": q, "year": String(y)], as: ListWrap<KpiItem>.self).items
    }
    static func performances() async throws -> [PerformanceItem] {
        try await APIClient.shared.request("/performances", as: ListWrap<PerformanceItem>.self).items
    }

    // MARK: 业务 ASO / CPS
    static func asoDashboard() async throws -> AsoDashboard {
        try await APIClient.shared.request("/aso/dashboard", as: AsoDashboard.self)
    }
    /// CPS 看板。必须带窗口：不带时 `total`/趋势/渠道排行都是历史全量累计，没有任何期间含义。
    static func cpsDashboard(startDate: String, endDate: String) async throws -> CpsDashboard {
        try await APIClient.shared.request("/cps/dashboard", query: ["start_date": startDate, "end_date": endDate], as: CpsDashboard.self)
    }
    /// CPS 经营预测（含新签 What-if 情景）。query 透传维度与情景参数。
    static func cpsForecast(query: [String: String]) async throws -> CpsForecast {
        try await APIClient.shared.request("/cps/forecast", query: query.isEmpty ? nil : query, as: CpsForecast.self)
    }
    static func cpsChannels() async throws -> [CpsDictItem] {
        try await APIClient.shared.request("/cps/channels", as: ListWrap<CpsDictItem>.self).items
    }
    static func cpsProducts() async throws -> [CpsDictItem] {
        try await APIClient.shared.request("/cps/products", as: ListWrap<CpsDictItem>.self).items
    }
    /// 渠道日报录入（channel_id 由后端按数据范围强制注入，无需前端传）
    static func cpsChannelEntry(_ body: [String: JSONValue]) async throws -> CpsEntryResult {
        try await APIClient.shared.request("/cps/channel-entry", method: "POST", body: body, as: CpsEntryResult.self)
    }

    // MARK: 通知中枢（站内通知 + 偏好，v1.36.0）
    /// 后端默认排除「稍后」未到期与已归档；已归档筛选用 archived_only=1。
    static func notifications(filter: InboxFilter = .all) async throws -> NotificationList {
        var q = ["limit": "50"]
        switch filter {
        case .all: q["unread_only"] = "0"
        case .unread: q["unread_only"] = "1"
        case .archived: q["archived_only"] = "1"
        }
        return try await APIClient.shared.request("/notifications", query: q, as: NotificationList.self)
    }
    static func snoozeNotification(_ id: Int, _ option: SnoozeOption) async throws {
        _ = try await APIClient.shared.send("/notifications/\(id)/snooze", method: "POST", body: option.body())
    }
    static func setNotificationArchived(_ id: Int, archived: Bool) async throws {
        _ = try await APIClient.shared.send("/notifications/\(id)/\(archived ? "archive" : "unarchive")", method: "POST", body: EmptyBody())
    }
    /// POST /notifications/:id/feedback { kind: useful | false_alarm | snooze }
    static func notificationFeedback(_ id: Int, _ kind: NotificationFeedback) async throws {
        _ = try await APIClient.shared.send("/notifications/\(id)/feedback", method: "POST", body: ["kind": JSONValue(kind.rawValue)])
    }
    static func unreadNotificationCount() async throws -> Int {
        try await APIClient.shared.request("/notifications/unread-count", as: UnreadCountData.self).count
    }
    static func markNotificationRead(_ id: Int) async throws {
        _ = try await APIClient.shared.send("/notifications/\(id)/read", method: "POST", body: EmptyBody())
    }
    static func markAllNotificationsRead() async throws {
        _ = try await APIClient.shared.send("/notifications/read-all", method: "POST", body: EmptyBody())
    }
    static func notificationPreference() async throws -> NotificationPreferenceData {
        try await APIClient.shared.request("/me/notification-preference", as: NotificationPreferenceData.self)
    }
    @discardableResult
    static func updateNotificationPreference(_ body: [String: JSONValue]) async throws -> NotificationPreferenceData {
        try await APIClient.shared.request("/me/notification-preference", method: "PUT", body: body, as: NotificationPreferenceData.self)
    }

    // MARK: 推送（APNs 设备注册）
    static func registerDevice(token: String, bundleId: String?, env: String) async throws {
        var body: [String: JSONValue] = ["token": JSONValue(token), "platform": .string("ios"), "app_env": JSONValue(env)]
        if let bundleId { body["bundle_id"] = JSONValue(bundleId) }
        _ = try await APIClient.shared.send("/push/devices", method: "POST", body: body)
    }
    static func unregisterDevice(token: String) async throws {
        _ = try await APIClient.shared.send("/push/devices", method: "DELETE", body: ["token": JSONValue(token)])
    }

    // MARK: 月度 / 成果
    static func monthlyTasks() async throws -> [MonthlyTaskItem] {
        try await APIClient.shared.request("/monthly-tasks", as: ListWrap<MonthlyTaskItem>.self).items
    }
    static func achievements() async throws -> [AchievementFull] {
        try await APIClient.shared.request("/achievements", as: ListWrap<AchievementFull>.self).items
    }

    // MARK: Projects
    /// 项目列表。**始终带期间**（默认当季当年，与 Web ProjectPage 一致）：
    /// 后端 projectController.getProjects 在不带 quarter 时返回全库，往季已完成项目会混进来。
    /// 带季度时后端额外返回往季未完成的承接项目（carried_over = true）；全年视图只带 year。
    static func projects(period: ReportingPeriod = .current(), sort: String? = nil) async throws -> [Project] {
        var q: [String: String] = ["year": String(period.year)]
        if !period.isYear { q["quarter"] = period.quarter }
        if let sort { q["sort"] = sort }
        let resp = try await APIClient.shared.request("/projects", query: q, as: ProjectListResponse.self)
        return resp.list
    }
    static func projectRelations(_ id: Int) async throws -> ProjectRelations {
        try await APIClient.shared.request("/projects/\(id)/relations", as: ProjectRelations.self)
    }
    /// 快速更新项目。
    /// ⚠️ `updatedAt` 必须原样回传服务端给的值：后端 projectController.js:493-496 用它做乐观锁，
    /// 缺这个字段直接 400（「缺少 updated_at 参数，无法验证数据版本」）。
    /// Web 端同样从记录里取原值回传（frontend/src/pages/ProjectPage.js:203）。
    static func quickUpdateProject(_ id: Int, fields: [String: JSONValue], updatedAt: String?) async throws {
        var body = fields
        if let updatedAt { body["updated_at"] = JSONValue(updatedAt) }
        _ = try await APIClient.shared.send("/projects/\(id)/quick-update", method: "PUT", body: body)
    }

    // MARK: Weekly Reports
    static func weeklyReports() async throws -> [WeeklyReportSummary] {
        try await APIClient.shared.request("/weekly-reports", as: ListWrap<WeeklyReportSummary>.self).items
    }
    static func latestReport() async throws -> WeeklyReportContent {
        try await APIClient.shared.request("/weekly-reports/latest", as: WeeklyReportContent.self)
    }
    static func report(_ id: Int) async throws -> WeeklyReportContent {
        try await APIClient.shared.request("/weekly-reports/\(id)", as: WeeklyReportContent.self)
    }
    static func generateReport() async throws -> WeeklyReportContent {
        try await APIClient.shared.request("/weekly-reports/generate", method: "POST", body: EmptyBody(), as: WeeklyReportContent.self)
    }
    static func reportAssets(_ id: Int) async throws -> [ReportAsset] {
        try await APIClient.shared.request("/weekly-reports/\(id)/assets", as: ListWrap<ReportAsset>.self).items
    }
    static func uploadAsset(reportId: Int, projectId: Int?, section: String, base64: String, mime: String, caption: String?) async throws -> ReportAsset {
        var body: [String: JSONValue] = [
            "section": JSONValue(section),
            "data_base64": JSONValue(base64),
            "mime_type": JSONValue(mime),
        ]
        if let projectId { body["project_id"] = JSONValue(projectId) }
        if let caption { body["caption"] = JSONValue(caption) }
        return try await APIClient.shared.request("/weekly-reports/\(reportId)/assets", method: "POST", body: body, as: ReportAsset.self)
    }
    static func deleteAsset(reportId: Int, assetId: Int) async throws {
        _ = try await APIClient.shared.send("/weekly-reports/\(reportId)/assets/\(assetId)", method: "DELETE")
    }

    // MARK: 管理（admin）
    static func users() async throws -> [ManagedUser] {
        try await APIClient.shared.request("/users", as: ListWrap<ManagedUser>.self).items
    }
    static func departments() async throws -> [DeptFull] {
        try await APIClient.shared.request("/departments", as: ListWrap<DeptFull>.self).items
    }
    static func auditLogs() async throws -> [AuditLogItem] {
        try await APIClient.shared.request("/audit-logs", as: ListWrap<AuditLogItem>.self).items
    }
    static func toggleUser(_ id: Int, enable: Bool) async throws {
        _ = try await APIClient.shared.send("/users/\(id)/\(enable ? "enable" : "disable")", method: "POST")
    }
    static func resetUserPassword(_ id: Int) async throws -> String? {
        struct R: Decodable { let new_password: String? }
        let r: R = try await APIClient.shared.request("/users/\(id)/reset-password", method: "POST", body: EmptyBody(), as: R.self)
        return r.new_password
    }

    // MARK: Action items / Risk
    static func actionItems() async throws -> [ActionItem] {
        try await APIClient.shared.request("/action-items", as: ListWrap<ActionItem>.self).items
    }
    static func risks() async throws -> [RiskItem] {
        try await APIClient.shared.request("/risk-register", as: ListWrap<RiskItem>.self).items
    }
}

/// 兼容「数组 或 {list/data/items,total}」几种列表返回；逐行解码，坏行丢弃并计数（见 LossyArray）。
struct ListWrap<T: Decodable>: Decodable {
    let items: [T]
    let droppedCount: Int
    let isBareArray: Bool
    init(from decoder: Decoder) throws {
        if let arr = try? decoder.singleValueContainer().decode(LossyArray<T>.self) {
            items = arr.items; droppedCount = arr.droppedCount; isBareArray = true; return
        }
        let c = try decoder.container(keyedBy: K.self)
        let arr = (try? c.decode(LossyArray<T>.self, forKey: .list))
            ?? (try? c.decode(LossyArray<T>.self, forKey: .data))
            ?? (try? c.decode(LossyArray<T>.self, forKey: .items))
            ?? LossyArray(items: [])
        items = arr.items; droppedCount = arr.droppedCount; isBareArray = false
    }
    enum K: String, CodingKey { case list, data, items }
}

struct EmptyBody: Encodable {}

// AnyCodable 已被 Core/JSONValue.swift 取代：它内部是 `Any`（非 Sendable），
// 且遇到不认识的类型会静默 encodeNil()，等于把数组/字典变成 null 发给服务端。
