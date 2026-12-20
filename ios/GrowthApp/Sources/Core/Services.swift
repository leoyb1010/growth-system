import Foundation

/// 新服务在 data 同级返回完整更新集合。旧服务仅提供截断的时间轴。
struct TodayChangesResult: WholeResponseDecodable {
    let changes: [TodayChange]
    let updatedProjectIds: [Int]?

    enum CodingKeys: String, CodingKey { case data, changes, updatedProjectIds = "updated_project_ids" }

    init(from decoder: Decoder) throws {
        let c = try? decoder.container(keyedBy: CodingKeys.self)
        let ids = try c?.decodeIfPresent([Int].self, forKey: .updatedProjectIds)
        if let c, c.contains(.data) {
            let payload = try c.decode(TodayChangesResult.self, forKey: .data)
            changes = payload.changes
            updatedProjectIds = ids ?? payload.updatedProjectIds
        } else {
            if let c, c.contains(.changes) {
                changes = try c.decode(LossyArray<TodayChange>.self, forKey: .changes).items
            } else {
                changes = try ListWrap<TodayChange>(from: decoder).items
            }
            updatedProjectIds = ids
        }
    }
}

typealias Services = API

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
        try await todayChangesResult().changes
    }
    static func todayChangesResult() async throws -> TodayChangesResult {
        try await APIClient.shared.request("/dashboard/today-changes", as: TodayChangesResult.self)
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
    /// 首页主动经营脉冲（v1.112.0，纯只读聚合）
    static func proactivePulse(refresh: Bool = false) async throws -> ProactivePulseData {
        try await APIClient.shared.request("/dashboard/proactive-pulse", query: refresh ? ["refresh": "1"] : nil, as: ProactivePulseData.self)
    }
    /// 每日提醒（按当前用户归属）
    static func dailyReminders() async throws -> DailyReminders {
        try await APIClient.shared.request("/me/daily-reminders", as: DailyReminders.self)
    }

    // MARK: 指标 KPI / 业绩
    /// 默认拉取「当前季度 + 当前年」，与 Web 一致；传 `allQuarters: true` 时仅带 year 拉全年四季汇总。
    static func kpis(quarter: String? = nil, year: Int? = nil, allQuarters: Bool = false) async throws -> [KpiItem] {
        let cal = Calendar.current
        let now = Date()
        let y = year ?? cal.component(.year, from: now)
        var q: [String: String] = ["year": String(y)]
        if !allQuarters {
            q["quarter"] = quarter ?? "Q\((cal.component(.month, from: now) - 1) / 3 + 1)"
        }
        return try await APIClient.shared.request("/kpis", query: q, as: ListWrap<KpiItem>.self).items
    }
    static func kpiQuarterGmvSummary(year: Int) async throws -> [KpiQuarterGmvCard] {
        try await APIClient.shared.request("/kpis/quarter-gmv-summary", query: ["year": String(year)], as: KpiQuarterGmvSummary.self).quarters
    }
    static func kpiWeeklyDelta(quarter: String? = nil, year: Int? = nil) async throws -> KpiWeeklyDeltaResponse {
        var q: [String: String] = [:]
        if let quarter { q["quarter"] = quarter }
        if let year { q["year"] = String(year) }
        return try await APIClient.shared.request("/kpis/weekly-delta", query: q.isEmpty ? nil : q, as: KpiWeeklyDeltaResponse.self)
    }
    static func createKpi(_ body: [String: JSONValue]) async throws -> KpiItem {
        try await APIClient.shared.request("/kpis", method: "POST", body: body, as: KpiItem.self)
    }
    static func createAnnualKpis(_ body: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/kpis/annual", method: "POST", body: body)
    }
    static func deleteKpi(_ id: Int) async throws {
        _ = try await APIClient.shared.send("/kpis/\(id)", method: "DELETE")
    }
    static func performances() async throws -> [PerformanceItem] {
        try await APIClient.shared.request("/performances", as: ListWrap<PerformanceItem>.self).items
    }
    static func createPerformance(_ body: [String: JSONValue]) async throws -> PerformanceItem {
        try await APIClient.shared.request("/performances", method: "POST", body: body, as: PerformanceItem.self)
    }
    static func updatePerformance(_ id: Int, body: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/performances/\(id)", method: "PUT", body: body)
    }
    static func deletePerformance(_ id: Int) async throws {
        _ = try await APIClient.shared.send("/performances/\(id)", method: "DELETE")
    }

    // MARK: 业务 ASO（完整 6 页签）
    static func asoProducts() async throws -> [AsoProduct] {
        try await APIClient.shared.request("/aso/products", as: ListWrap<AsoProduct>.self).items
    }
    static func asoKeywords(productId: Int? = nil) async throws -> [AsoKeywordOption] {
        var q: [String: String] = [:]
        if let productId { q["product_id"] = String(productId) }
        return try await APIClient.shared.request("/aso/keywords", query: q.isEmpty ? nil : q, as: ListWrap<AsoKeywordOption>.self).items
    }
    static func asoDashboard() async throws -> AsoDashboard {
        try await APIClient.shared.request("/aso/dashboard", as: AsoDashboard.self)
    }
    static func asoDashboardCompare(date: String, compareDate: String, productIds: [Int] = []) async throws -> AsoDashboard {
        var q: [String: String] = ["date": date, "compare_date": compareDate]
        if !productIds.isEmpty { q["product_ids"] = productIds.map(String.init).joined(separator: ",") }
        return try await APIClient.shared.request("/aso/dashboard", query: q, as: AsoDashboard.self)
    }
    static func asoDashboardRange(startDate: String, endDate: String, productIds: [Int] = []) async throws -> AsoDashboard {
        var q: [String: String] = ["start_date": startDate, "end_date": endDate]
        if !productIds.isEmpty { q["product_ids"] = productIds.map(String.init).joined(separator: ",") }
        return try await APIClient.shared.request("/aso/dashboard", query: q, as: AsoDashboard.self)
    }
    static func asoDailyMetrics(page: Int = 1, pageSize: Int = 40, startDate: String? = nil, endDate: String? = nil, productIds: [Int] = [], keywordIds: [Int] = []) async throws -> AsoDailyMetricsPage {
        var q: [String: String] = ["page": String(page), "pageSize": String(pageSize)]
        if let startDate { q["start_date"] = startDate }
        if let endDate { q["end_date"] = endDate }
        if !productIds.isEmpty { q["product_ids"] = productIds.map(String.init).joined(separator: ",") }
        if !keywordIds.isEmpty { q["keyword_ids"] = keywordIds.map(String.init).joined(separator: ",") }
        return try await APIClient.shared.request("/aso/daily-metrics", query: q, as: AsoDailyMetricsPage.self)
    }
    static func asoCreateDailyMetric(_ body: [String: JSONValue]) async throws -> AsoDailyMetricRow {
        try await APIClient.shared.request("/aso/daily-metrics", method: "POST", body: body, as: AsoDailyMetricRow.self)
    }
    static func asoUpdateDailyMetric(_ id: Int, body: [String: JSONValue]) async throws -> AsoDailyMetricRow {
        try await APIClient.shared.request("/aso/daily-metrics/\(id)", method: "PUT", body: body, as: AsoDailyMetricRow.self)
    }
    static func asoDeleteDailyMetric(_ id: Int) async throws {
        _ = try await APIClient.shared.send("/aso/daily-metrics/\(id)", method: "DELETE")
    }
    static func asoBatchDeleteDailyMetrics(ids: [Int]) async throws {
        _ = try await APIClient.shared.send("/aso/daily-metrics/batch-delete", method: "POST", body: ["ids": JSONValue.array(ids.map { .int($0) })])
    }
    static func asoKeywordAnalysis(productId: Int? = nil, startDate: String? = nil, endDate: String? = nil) async throws -> [AsoKeywordAnalysisRow] {
        struct Wrap: Decodable {
            let rows: [AsoKeywordAnalysisRow]
            enum K: String, CodingKey { case rows, list, keywords, items }
            init(from d: Decoder) throws {
                if let arr = try? d.singleValueContainer().decode(LossyArray<AsoKeywordAnalysisRow>.self) {
                    rows = arr.items; return
                }
                let c = try d.container(keyedBy: K.self)
                rows = (try? c.decode(LossyArray<AsoKeywordAnalysisRow>.self, forKey: .rows))?.items
                    ?? (try? c.decode(LossyArray<AsoKeywordAnalysisRow>.self, forKey: .keywords))?.items
                    ?? (try? c.decode(LossyArray<AsoKeywordAnalysisRow>.self, forKey: .list))?.items
                    ?? (try? c.decode(LossyArray<AsoKeywordAnalysisRow>.self, forKey: .items))?.items
                    ?? []
            }
        }
        var q: [String: String] = [:]
        if let productId { q["product_id"] = String(productId) }
        if let startDate { q["start_date"] = startDate }
        if let endDate { q["end_date"] = endDate }
        return try await APIClient.shared.request("/aso/analysis/keywords", query: q.isEmpty ? nil : q, as: Wrap.self).rows
    }
    static func asoKeywordHistory(productId: Int, keywordId: Int, startDate: String, endDate: String) async throws -> AsoKeywordHistoryResponse {
        try await APIClient.shared.request("/aso/analysis/keyword-history", query: [
            "product_id": String(productId),
            "keyword_id": String(keywordId),
            "start_date": startDate,
            "end_date": endDate,
        ], as: AsoKeywordHistoryResponse.self)
    }
    static func asoBaselineMetrics(productIds: [Int] = [], statDate: String? = nil) async throws -> [AsoBaselineMetricRow] {
        var q: [String: String] = [:]
        if !productIds.isEmpty { q["product_ids"] = productIds.map(String.init).joined(separator: ",") }
        if let statDate, !statDate.isEmpty { q["stat_date"] = statDate }
        return try await APIClient.shared.request("/aso/baseline-metrics", query: q.isEmpty ? nil : q, as: ListWrap<AsoBaselineMetricRow>.self).items
    }
    static func asoUpsertBaselineMetric(_ body: [String: JSONValue]) async throws -> AsoBaselineMetricRow {
        try await APIClient.shared.request("/aso/baseline-metrics", method: "POST", body: body, as: AsoBaselineMetricRow.self)
    }
    static func asoCoverageAnalysis(productId: Int, startDate: String, endDate: String) async throws -> AsoCoverageAnalysisResponse {
        try await APIClient.shared.request("/aso/analysis/coverage", query: [
            "product_id": String(productId),
            "start_date": startDate,
            "end_date": endDate,
        ], as: AsoCoverageAnalysisResponse.self)
    }
    static func asoPreviewDailyImport(fileName: String, mimeType: String, fileData: Data, defaultProductId: Int?) async throws -> AsoImportPreviewResult {
        var fields: [String: String] = [:]
        if let pid = defaultProductId { fields["default_product_id"] = String(pid) }
        return try await APIClient.shared.uploadMultipart("/aso/import/daily-metrics/preview", fileName: fileName, mimeType: mimeType, fileData: fileData, fields: fields, as: AsoImportPreviewResult.self)
    }
    static func asoCommitDailyImport(fileName: String, mimeType: String, fileData: Data, defaultProductId: Int?) async throws -> AsoImportCommitResult {
        var fields: [String: String] = [:]
        if let pid = defaultProductId { fields["default_product_id"] = String(pid) }
        return try await APIClient.shared.uploadMultipart("/aso/import/daily-metrics", fileName: fileName, mimeType: mimeType, fileData: fileData, fields: fields, as: AsoImportCommitResult.self)
    }
    static func asoCampaigns() async throws -> [AsoCampaignItem] {
        try await APIClient.shared.request("/aso/campaigns", as: ListWrap<AsoCampaignItem>.self).items
    }
    static func asoAiDailyInsight() async throws -> AiTextInsight {
        try await APIClient.shared.request("/aso/ai/daily-insight", method: "POST", body: EmptyBody(), as: AiTextInsight.self)
    }
    static func asoAiDailyInsightDetail(date: String, compareDate: String, productIds: [Int] = []) async throws -> AsoAiDailyInsight {
        var body: [String: JSONValue] = ["date": JSONValue(date), "compare_date": JSONValue(compareDate)]
        if !productIds.isEmpty { body["product_ids"] = JSONValue(productIds.map(String.init).joined(separator: ",")) }
        return try await APIClient.shared.request("/aso/ai/daily-insight", method: "POST", body: body, as: AsoAiDailyInsight.self)
    }

    // MARK: 业务 CPS（完整 7 页签 + 研究台 + 队列预测 + 字典管理）
    /// CPS 看板。必须带窗口：不带时 `total`/趋势/渠道排行都是历史全量累计，没有任何期间含义。
    static func cpsDashboard(startDate: String, endDate: String, channelIds: [Int] = [], productIds: [Int] = []) async throws -> CpsDashboard {
        var q: [String: String] = ["start_date": startDate, "end_date": endDate, "granularity": "day"]
        if !channelIds.isEmpty { q["channel_ids"] = channelIds.map(String.init).joined(separator: ",") }
        if !productIds.isEmpty { q["product_ids"] = productIds.map(String.init).joined(separator: ",") }
        return try await APIClient.shared.request("/cps/dashboard", query: q, as: CpsDashboard.self)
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
    // MARK: CPS 作战室 / 哨兵 / 预警 / 明细（v1.110+）
    static func cpsWarRoom(date: String? = nil) async throws -> CpsWarRoomData {
        var q: [String: String] = [:]
        if let date { q["date"] = date }
        return try await APIClient.shared.request("/cps/war-room", query: q.isEmpty ? nil : q, as: CpsWarRoomData.self)
    }
    static func cpsWarRoomScenario(daily: Int) async throws -> CpsWarRoomScenarioResult {
        try await APIClient.shared.request("/cps/war-room/scenario", query: ["type": "total_daily", "daily": String(daily)], as: CpsWarRoomScenarioResult.self)
    }
    static func cpsWarRoomUpdateInsight(_ id: Int, status: String) async throws {
        _ = try await APIClient.shared.send("/cps/war-room/insights/\(id)", method: "PATCH", body: ["status": JSONValue(status)])
    }
    static func cpsWarRoomConvertInsight(_ id: Int, title: String, ownerName: String?, reviewDate: String?) async throws {
        var body: [String: JSONValue] = ["title": JSONValue(title)]
        if let o = ownerName, !o.isEmpty { body["owner_name"] = JSONValue(o) }
        if let r = reviewDate, !r.isEmpty { body["review_date"] = JSONValue(r) }
        _ = try await APIClient.shared.send("/cps/war-room/insights/\(id)/convert", method: "POST", body: body)
    }
    static func cpsWarRoomCreateAction(title: String, ownerName: String?, reviewDate: String?) async throws {
        var body: [String: JSONValue] = ["title": JSONValue(title)]
        if let o = ownerName, !o.isEmpty { body["owner_name"] = JSONValue(o) }
        if let r = reviewDate, !r.isEmpty { body["review_date"] = JSONValue(r) }
        _ = try await APIClient.shared.send("/cps/war-room/actions", method: "POST", body: body)
    }
    static func cpsWarRoomUpdateAction(_ id: Int, patch: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/cps/war-room/actions/\(id)", method: "PUT", body: patch)
    }
    static func cpsWarRoomParseFeed(text: String, url: String?) async throws -> CpsFeedParseResult {
        var body: [String: JSONValue] = ["text": JSONValue(text)]
        if let url, !url.isEmpty { body["url"] = JSONValue(url) }
        return try await APIClient.shared.request("/cps/war-room/feed/parse", method: "POST", body: body, as: CpsFeedParseResult.self)
    }
    static func cpsWarRoomConfirmFeed(_ draft: CpsFeedDraft) async throws {
        struct Wrap: Encodable { let draft: CpsFeedDraft }
        _ = try await APIClient.shared.send("/cps/war-room/feed/confirm", method: "POST", body: Wrap(draft: draft))
    }
    static func cpsWarRoomRunNow() async throws -> CpsWarRoomRunResult {
        try await APIClient.shared.request("/cps/war-room/run", method: "POST", body: EmptyBody(), as: CpsWarRoomRunResult.self)
    }
    static func cpsResearchMeta() async throws -> CpsResearchMeta {
        try await APIClient.shared.request("/cps/research/meta", as: CpsResearchMeta.self)
    }
    static func cpsSentinel(date: String? = nil) async throws -> CpsSentinelData {
        var q: [String: String] = [:]
        if let date { q["date"] = date }
        return try await APIClient.shared.request("/cps/sentinel", query: q.isEmpty ? nil : q, as: CpsSentinelData.self)
    }
    static func cpsAlerts(status: String = "open") async throws -> [CpsAlertItem] {
        try await APIClient.shared.request("/cps/alerts", query: ["status": status, "limit": "200"], as: ListWrap<CpsAlertItem>.self).items
    }
    static func cpsAckAlert(_ id: Int) async throws {
        _ = try await APIClient.shared.send("/cps/alerts/\(id)/ack", method: "POST", body: EmptyBody())
    }
    static func cpsCheckAlertsNow() async throws -> CpsAlertCheckResult {
        try await APIClient.shared.request("/cps/alerts/check", method: "POST", body: EmptyBody(), as: CpsAlertCheckResult.self)
    }
    static func cpsMetrics(page: Int = 1, pageSize: Int = 30, startDate: String? = nil, endDate: String? = nil, channelIds: [Int] = [], productIds: [Int] = []) async throws -> CpsMetricsPage {
        var q: [String: String] = ["page": String(page), "pageSize": String(pageSize)]
        if let startDate { q["start_date"] = startDate }
        if let endDate { q["end_date"] = endDate }
        if !channelIds.isEmpty { q["channel_ids"] = channelIds.map(String.init).joined(separator: ",") }
        if !productIds.isEmpty { q["product_ids"] = productIds.map(String.init).joined(separator: ",") }
        return try await APIClient.shared.request("/cps/metrics", query: q, as: CpsMetricsPage.self)
    }
    static func cpsUpsertMetric(_ body: [String: JSONValue]) async throws -> CpsMetricRow {
        try await APIClient.shared.request("/cps/metrics", method: "POST", body: body, as: CpsMetricRow.self)
    }
    static func cpsCreateMetric(_ body: [String: JSONValue]) async throws -> CpsMetricRow {
        var payload = body
        payload["create_only"] = .bool(true)
        return try await cpsUpsertMetric(payload)
    }
    // 兼容 Foundation 字典，转换失败时不发送部分字段。
    private static func metricPayload(_ body: [String: Any]) throws -> [String: JSONValue] {
        try JSONDecoder().decode([String: JSONValue].self, from: JSONSerialization.data(withJSONObject: body))
    }
    static func cpsUpsertMetric(_ body: [String: Any]) async throws -> CpsMetricRow {
        try await cpsUpsertMetric(metricPayload(body))
    }
    static func cpsCreateMetric(_ body: [String: Any]) async throws -> CpsMetricRow {
        try await cpsCreateMetric(metricPayload(body))
    }
    static func cpsUpdateMetric(_ id: Int, body: [String: JSONValue]) async throws -> CpsMetricRow {
        try await APIClient.shared.request("/cps/metrics/\(id)", method: "PUT", body: body, as: CpsMetricRow.self)
    }
    static func cpsDeleteMetric(_ id: Int) async throws {
        _ = try await APIClient.shared.send("/cps/metrics/\(id)", method: "DELETE")
    }
    static func cpsMetricSnapshots(_ id: Int) async throws -> [CpsMetricSnapshot] {
        try await APIClient.shared.request("/cps/metrics/\(id)/snapshots", as: ListWrap<CpsMetricSnapshot>.self).items
    }
    static func cpsUpdateFlowDims(_ id: Int, body: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/cps/metrics/\(id)/flow-dims", method: "PATCH", body: body)
    }
    static func cpsImportExcel(fileName: String, mimeType: String, fileData: Data, statDate: String? = nil) async throws -> CpsImportResult {
        var fields: [String: String] = [:]
        if let statDate, !statDate.isEmpty { fields["stat_date"] = statDate }
        return try await APIClient.shared.uploadMultipart("/cps/import", fileName: fileName, mimeType: mimeType, fileData: fileData, fields: fields, as: CpsImportResult.self)
    }
    static func cpsCohortForecast(query: [String: String]) async throws -> CpsCohortForecast {
        try await APIClient.shared.request("/cps/forecast/cohort", query: query.isEmpty ? nil : query, as: CpsCohortForecast.self)
    }
    static func cpsAiPeriodAnalysis(startDate: String, endDate: String) async throws -> AiTextInsight {
        try await APIClient.shared.request("/cps/ai/period-analysis", method: "POST", body: ["start_date": JSONValue(startDate), "end_date": JSONValue(endDate)], as: AiTextInsight.self)
    }
    static func cpsAiPeriodAnalysisDetail(startDate: String, endDate: String, channelIds: [Int] = [], productIds: [Int] = []) async throws -> CpsAiPeriodAnalysis {
        var body: [String: JSONValue] = ["start_date": JSONValue(startDate), "end_date": JSONValue(endDate), "granularity": JSONValue("day")]
        if !channelIds.isEmpty { body["channel_ids"] = JSONValue(channelIds.map(String.init).joined(separator: ",")) }
        if !productIds.isEmpty { body["product_ids"] = JSONValue(productIds.map(String.init).joined(separator: ",")) }
        return try await APIClient.shared.request("/cps/ai/period-analysis", method: "POST", body: body, as: CpsAiPeriodAnalysis.self)
    }
    static func cpsAiForecastInsight(_ body: [String: JSONValue]) async throws -> CpsAiForecastInsight {
        try await APIClient.shared.request("/cps/ai/forecast-insight", method: "POST", body: body, as: CpsAiForecastInsight.self)
    }
    // MARK: CPS 投流研究派生 & 台账
    static func cpsResearchEconomics(from: String, to: String) async throws -> CpsShareEconomics {
        try await APIClient.shared.request("/cps/research-view/economics", query: ["from": from, "to": to], as: CpsShareEconomics.self)
    }
    static func cpsResearchFlowDaily(from: String, to: String, channelId: Int? = nil) async throws -> CpsFlowDailyResponse {
        var q: [String: String] = ["from": from, "to": to]
        if let channelId { q["channel_id"] = String(channelId) }
        return try await APIClient.shared.request("/cps/research-view/flow-daily", query: q, as: CpsFlowDailyResponse.self)
    }
    static func cpsResearchScorecard(from: String, to: String) async throws -> CpsScorecardResponse {
        try await APIClient.shared.request("/cps/research-view/scorecard", query: ["from": from, "to": to], as: CpsScorecardResponse.self)
    }
    static func cpsResearchRenewal(from: String, to: String) async throws -> CpsRenewalOverviewResponse {
        try await APIClient.shared.request("/cps/research-view/renewal", query: ["from": from, "to": to], as: CpsRenewalOverviewResponse.self)
    }
    static func cpsResearchComplaints(from: String? = nil, to: String? = nil) async throws -> [CpsComplaintRow] {
        var q: [String: String] = ["limit": "200"]
        if let from { q["from"] = from }
        if let to { q["to"] = to }
        return try await APIClient.shared.request("/cps/research/complaints", query: q, as: CpsResearchRowsWrap<CpsComplaintRow>.self).rows
    }
    static func cpsResearchPayChannels() async throws -> [CpsPayChannelRow] {
        try await APIClient.shared.request("/cps/research/pay-channels", query: ["limit": "200"], as: CpsResearchRowsWrap<CpsPayChannelRow>.self).rows
    }
    static func cpsResearchIntel(from: String? = nil, to: String? = nil) async throws -> [CpsIntelRow] {
        var q: [String: String] = ["limit": "200"]
        if let from { q["from"] = from }
        if let to { q["to"] = to }
        return try await APIClient.shared.request("/cps/research/intel", query: q, as: CpsResearchRowsWrap<CpsIntelRow>.self).rows
    }
    static func cpsResearchCreate(resource: String, body: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/cps/research/\(resource)", method: "POST", body: body)
    }
    static func cpsResearchUpdate(resource: String, id: Int, body: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/cps/research/\(resource)/\(id)", method: "PUT", body: body)
    }
    static func cpsResearchDelete(resource: String, id: Int) async throws {
        _ = try await APIClient.shared.send("/cps/research/\(resource)/\(id)", method: "DELETE")
    }
    // MARK: CPS 字典管理（cps.admin）
    static func cpsAdminChannels() async throws -> [CpsChannelAdmin] {
        try await APIClient.shared.request("/cps/channels", as: ListWrap<CpsChannelAdmin>.self).items
    }
    static func cpsCreateChannel(_ body: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/cps/channels", method: "POST", body: body)
    }
    static func cpsUpdateChannel(_ id: Int, body: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/cps/channels/\(id)", method: "PUT", body: body)
    }
    static func cpsAdminProducts() async throws -> [CpsProductAdmin] {
        try await APIClient.shared.request("/cps/products", as: ListWrap<CpsProductAdmin>.self).items
    }
    static func cpsCreateProduct(_ body: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/cps/products", method: "POST", body: body)
    }
    static func cpsUpdateProduct(_ id: Int, body: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/cps/products/\(id)", method: "PUT", body: body)
    }
    static func cpsAlertRules() async throws -> [CpsAlertRule] {
        try await APIClient.shared.request("/cps/alert-rules", as: ListWrap<CpsAlertRule>.self).items
    }
    static func cpsUpsertAlertRule(_ body: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/cps/alert-rules", method: "POST", body: body)
    }
    static func cpsDeleteAlertRule(_ id: Int) async throws {
        _ = try await APIClient.shared.send("/cps/alert-rules/\(id)", method: "DELETE")
    }

    // MARK: 通知中枢（站内通知 + 偏好，v1.36.0）
    /// 后端默认排除「稍后」未到期与已归档；已归档筛选用 archived_only=1。
    static func notifications(filter: InboxFilter = .all, type: String? = nil, beforeId: Int? = nil) async throws -> NotificationList {
        var q = ["limit": "50"]
        if let beforeId { q["before_id"] = String(beforeId) }
        switch filter {
        case .all: q["unread_only"] = "0"
        case .unread: q["unread_only"] = "1"
        case .archived: q["archived_only"] = "1"
        }
        if let type, !type.isEmpty { q["type"] = type }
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

    // MARK: 月度 / 成果 / 归档
    static func monthlyTasks(month: String? = nil, year: Int? = nil) async throws -> [MonthlyTaskItem] {
        var q: [String: String] = [:]
        if let month, !month.isEmpty { q["month"] = month }
        if let year { q["year"] = String(year) }
        return try await APIClient.shared.request("/monthly-tasks", query: q.isEmpty ? nil : q, as: ListWrap<MonthlyTaskItem>.self).items
    }
    static func createMonthlyTask(_ body: [String: JSONValue]) async throws -> MonthlyTaskItem {
        try await APIClient.shared.request("/monthly-tasks", method: "POST", body: body, as: MonthlyTaskItem.self)
    }
    static func updateMonthlyTask(_ id: Int, body: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/monthly-tasks/\(id)", method: "PUT", body: body)
    }
    static func deleteMonthlyTask(_ id: Int) async throws {
        _ = try await APIClient.shared.send("/monthly-tasks/\(id)", method: "DELETE")
    }
    static func achievements(quarter: String? = nil, year: Int? = nil) async throws -> [AchievementFull] {
        var q: [String: String] = [:]
        if let quarter, !quarter.isEmpty { q["quarter"] = quarter }
        if let year { q["year"] = String(year) }
        return try await APIClient.shared.request("/achievements", query: q.isEmpty ? nil : q, as: ListWrap<AchievementFull>.self).items
    }
    static func createAchievement(_ body: [String: JSONValue]) async throws -> AchievementFull {
        try await APIClient.shared.request("/achievements", method: "POST", body: body, as: AchievementFull.self)
    }
    static func updateAchievement(_ id: Int, body: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/achievements/\(id)", method: "PUT", body: body)
    }
    static func deleteAchievement(_ id: Int) async throws {
        _ = try await APIClient.shared.send("/achievements/\(id)", method: "DELETE")
    }
    static func archives() async throws -> [ArchiveItem] {
        try await APIClient.shared.request("/archives", as: ListWrap<ArchiveItem>.self).items
    }
    static func createArchive(_ body: [String: JSONValue]) async throws -> ArchiveItem {
        try await APIClient.shared.request("/archives", method: "POST", body: body, as: ArchiveItem.self)
    }
    static func deleteArchive(_ id: Int) async throws {
        _ = try await APIClient.shared.send("/archives/\(id)", method: "DELETE")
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

    // MARK: Action items / Risk / Projects CRUD / Search / Insights
    static func actionItems(page: Int = 1, pageSize: Int = 100, status: String? = nil, overdue: Bool = false) async throws -> PaginatedWrap<ActionItem> {
        var q: [String: String] = ["page": String(page), "pageSize": String(min(100, max(1, pageSize)))]
        if let status, !status.isEmpty { q["status"] = status }
        if overdue { q["overdue"] = "true" }
        return try await APIClient.shared.request("/action-items", query: q, as: PaginatedWrap<ActionItem>.self)
    }
    static func createActionItem(_ body: [String: JSONValue]) async throws -> ActionItem {
        try await APIClient.shared.request("/action-items", method: "POST", body: body, as: ActionItem.self)
    }
    static func updateActionItem(_ id: Int, body: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/action-items/\(id)", method: "PATCH", body: body)
    }
    static func deleteActionItem(_ id: Int) async throws {
        _ = try await APIClient.shared.send("/action-items/\(id)", method: "DELETE")
    }
    static func risks(page: Int = 1, pageSize: Int = 100, status: String? = nil) async throws -> PaginatedWrap<RiskItem> {
        var q: [String: String] = ["page": String(page), "pageSize": String(min(100, max(1, pageSize)))]
        if let status, !status.isEmpty { q["status"] = status }
        return try await APIClient.shared.request("/risk-register", query: q, as: PaginatedWrap<RiskItem>.self)
    }
    static func createRisk(_ body: [String: JSONValue]) async throws -> RiskItem {
        try await APIClient.shared.request("/risk-register", method: "POST", body: body, as: RiskItem.self)
    }
    static func updateRisk(_ id: Int, body: [String: JSONValue]) async throws {
        _ = try await APIClient.shared.send("/risk-register/\(id)", method: "PATCH", body: body)
    }
    static func userOptions() async throws -> [UserOption] {
        try await APIClient.shared.request("/users/options", as: ListWrap<UserOption>.self).items
    }
    static func createProject(_ body: [String: JSONValue]) async throws -> Project {
        try await APIClient.shared.request("/projects", method: "POST", body: body, as: Project.self)
    }
    static func updateProject(_ id: Int, body: [String: JSONValue], updatedAt: String?) async throws {
        var payload = body
        if let updatedAt { payload["updated_at"] = JSONValue(updatedAt) }
        _ = try await APIClient.shared.send("/projects/\(id)", method: "PUT", body: payload)
    }
    static func projectHealthCheckLatest(_ id: Int) async throws -> ProjectHealthCheckData? {
        try? await APIClient.shared.request("/projects/\(id)/health-check/latest", as: ProjectHealthCheckData.self)
    }
    static func runProjectHealthCheck(_ id: Int) async throws -> ProjectHealthCheckData {
        try await APIClient.shared.request("/projects/\(id)/health-check", method: "POST", body: EmptyBody(), as: ProjectHealthCheckData.self)
    }
    static func feedbackProjectHealthCheck(projectId: Int, checkId: Int, useful: Bool) async throws -> ProjectHealthCheckData {
        try await APIClient.shared.request("/projects/\(projectId)/health-check/\(checkId)/feedback", method: "POST", body: ["useful": JSONValue.bool(useful)], as: ProjectHealthCheckData.self)
    }
    static func adoptHealthCheckSuggestion(projectId: Int, checkId: Int, index: Int) async throws {
        _ = try await APIClient.shared.send("/projects/\(projectId)/health-check/\(checkId)/actions", method: "POST", body: ["suggestion_index": JSONValue.int(index)])
    }
    static func updateKpi(_ id: Int, body: [String: JSONValue], updatedAt: String?) async throws {
        var payload = body
        if let updatedAt { payload["updated_at"] = JSONValue(updatedAt) }
        _ = try await APIClient.shared.send("/kpis/\(id)", method: "PUT", body: payload)
    }
    @discardableResult
    static func saveWeeklyReportContent(_ id: Int, conclusion: String, baseRev: Int? = nil) async throws -> WeeklyReportSaveResult {
        var body: [String: JSONValue] = ["content_json": .object(["week_conclusion": .string(conclusion)])]
        if let baseRev { body["base_rev"] = JSONValue(baseRev) }
        return try await APIClient.shared.request("/weekly-reports/\(id)/content", method: "PUT", body: body,
                                                  as: WeeklyReportSaveResult.self)
    }
    /// 搜索覆盖历史季度，结果只带 id。列表无期间参数时返回当前账号可见的全部季度。
    static func searchKpi(id: Int) async throws -> KpiItem {
        let response = try await APIClient.shared.request("/kpis", as: ListWrap<KpiItem>.self)
        guard let item = response.items.first(where: { $0.id == id }) else {
            throw APIError.local("该指标已移除或不可见")
        }
        return item
    }

    static func globalSearch(_ query: String) async throws -> [GlobalSearchItem] {
        try await APIClient.shared.request("/search", query: ["q": query], as: ListWrap<GlobalSearchItem>.self).items
    }
    static func insightsLoop(days: Int = 30) async throws -> InsightsLoopData {
        try await APIClient.shared.request("/insights/loop", query: ["days": String(days)], as: InsightsLoopData.self)
    }
    static func insightsReminderStats(days: Int = 7) async throws -> ReminderStatsData {
        try await APIClient.shared.request("/insights/reminder-stats", query: ["days": String(days)], as: ReminderStatsData.self)
    }
    static func weeklyInsights() async throws -> [WeeklyInsightItem] {
        try await APIClient.shared.request("/insights/weekly", as: ListWrap<WeeklyInsightItem>.self).items
    }
    static func runWeeklyInsight() async throws -> WeeklyInsightItem {
        try await APIClient.shared.request("/insights/weekly/run", method: "POST", body: EmptyBody(), as: WeeklyInsightItem.self)
    }
    static func confirmWeeklyInsight(_ id: Int) async throws {
        _ = try await APIClient.shared.send("/insights/weekly/\(id)/confirm", method: "POST", body: EmptyBody())
    }
    static func dismissWeeklyInsight(_ id: Int) async throws {
        _ = try await APIClient.shared.send("/insights/weekly/\(id)/dismiss", method: "POST", body: EmptyBody())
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

/// 兼容后端分页返回 `{ data: [...], pagination: { page, pageSize, total } }` 以及裸数组/普通列表。
struct PaginatedWrap<T: Decodable>: Decodable {
    struct Pagination: Decodable {
        let page: Int?
        let pageSize: Int?
        let total: Int?
    }
    let items: [T]
    let total: Int

    enum K: String, CodingKey { case data, list, items, pagination, total }
    init(from decoder: Decoder) throws {
        if let arr = try? decoder.singleValueContainer().decode(LossyArray<T>.self) {
            items = arr.items
            total = arr.items.count
            return
        }
        let c = try decoder.container(keyedBy: K.self)
        let arr = (try? c.decode(LossyArray<T>.self, forKey: .data))
            ?? (try? c.decode(LossyArray<T>.self, forKey: .list))
            ?? (try? c.decode(LossyArray<T>.self, forKey: .items))
            ?? LossyArray(items: [])
        items = arr.items
        let pag = try? c.decode(Pagination.self, forKey: .pagination)
        total = pag?.total ?? (try? c.decode(Int.self, forKey: .total)) ?? arr.items.count
    }
}

// AnyCodable 已被 Core/JSONValue.swift 取代：它内部是 `Any`（非 Sendable），
// 且遇到不认识的类型会静默 encodeNil()，等于把数组/字典变成 null 发给服务端。
