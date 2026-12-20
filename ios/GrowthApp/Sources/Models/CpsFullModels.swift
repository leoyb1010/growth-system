import Foundation

// ============================================================================
// CPS 连包投流完整模型：日期预设、队列预测、结构化 AI 分析、研究台（留成环/日表/记分卡/续费/客诉/支付通道/情报）、字典管理
// ============================================================================

/// CPS 看板快捷时间窗口（对齐 Web CpsDashboardTab 8 档预设 + 自定义）
enum CpsDatePreset: String, CaseIterable, Identifiable {
    case today, thisWeek, last7, thisMonth, last30, quarter, year, custom
    var id: String { rawValue }
    var title: String {
        switch self {
        case .today:     return "今日"
        case .thisWeek:  return "本周"
        case .last7:     return "近7天"
        case .thisMonth: return "本月"
        case .last30:    return "近30天"
        case .quarter:   return "本季"
        case .year:      return "本年"
        case .custom:    return "自定义"
        }
    }

    static var beijingCalendar: Calendar {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Asia/Shanghai") ?? .current
        cal.firstWeekday = 2 // 周一为一周起点
        return cal
    }

    static var todayEnd: Date {
        let now = Date()
        return beijingCalendar.dateInterval(of: .day, for: now)?.end.addingTimeInterval(-1) ?? now
    }

    static func ymdString(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "Asia/Shanghai") ?? .current
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }

    static func date(from ymd: String) -> Date? {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "Asia/Shanghai") ?? .current
        f.dateFormat = "yyyy-MM-dd"
        return f.date(from: String(ymd.prefix(10)))
    }

    static func addDays(_ ymd: String, _ days: Int) -> String {
        let cal = beijingCalendar
        let base = date(from: ymd) ?? Date()
        let next = cal.date(byAdding: .day, value: days, to: base) ?? base
        return ymdString(next)
    }

    func range(now: Date = Date(), customStart: Date? = nil, customEnd: Date? = nil) -> (start: String, end: String) {
        let cal = Self.beijingCalendar
        let today = Self.ymdString(now)
        let y = cal.component(.year, from: now)
        let m = cal.component(.month, from: now)
        switch self {
        case .today:
            return (today, today)
        case .thisWeek:
            let wd = (cal.component(.weekday, from: now) + 5) % 7
            let start = cal.date(byAdding: .day, value: -wd, to: now) ?? now
            return (Self.ymdString(start), today)
        case .last7:
            let start = cal.date(byAdding: .day, value: -6, to: now) ?? now
            return (Self.ymdString(start), today)
        case .thisMonth:
            return (String(format: "%04d-%02d-01", y, m), today)
        case .last30:
            let start = cal.date(byAdding: .day, value: -29, to: now) ?? now
            return (Self.ymdString(start), today)
        case .quarter:
            let startM = ((m - 1) / 3) * 3 + 1
            let endM = startM + 2
            let endFirst = cal.date(from: DateComponents(year: y, month: endM, day: 1)) ?? now
            let endD = cal.range(of: .day, in: .month, for: endFirst)?.count ?? 30
            return (String(format: "%04d-%02d-01", y, startM), String(format: "%04d-%02d-%02d", y, endM, endD))
        case .year:
            return (String(format: "%04d-01-01", y), String(format: "%04d-12-31", y))
        case .custom:
            let s = customStart ?? cal.date(byAdding: .day, value: -29, to: now) ?? now
            let e = customEnd ?? now
            let sStr = Self.ymdString(min(s, e))
            let eStr = Self.ymdString(max(s, e))
            return (sStr, eStr)
        }
    }
}

// MARK: - CPS 月度队列预测（GET /cps/forecast/cohort）

struct CpsCohortForecast: Decodable {
    let as_of: String?
    let anchor_month: String?
    let anchor_complete: Bool?
    let insufficient_data: Bool?
    let reason: String?
    let message: String?
    let model_version: String?
    let monthly: [CpsCohortMonth]
    let quarters: [CpsCohortQuarter]
    let cohort_gap: CpsCohortGap?
    let params: CpsCohortParams?

    var insufficientReasonText: String {
        let candidates = [reason, message]
        return candidates.compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty }
            ?? "历史数据不足，暂无法生成月度队列预测"
    }

    enum CodingKeys: String, CodingKey {
        case as_of, anchor_month, anchor_complete, insufficient_data, reason, message, model_version
        case monthly, quarters, cohort_gap, params
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        as_of = try? c.decode(String.self, forKey: .as_of)
        anchor_month = try? c.decode(String.self, forKey: .anchor_month)
        anchor_complete = try? c.decode(Bool.self, forKey: .anchor_complete)
        insufficient_data = try? c.decode(Bool.self, forKey: .insufficient_data)
        reason = try? c.decode(String.self, forKey: .reason)
        message = try? c.decode(String.self, forKey: .message)
        model_version = try? c.decode(String.self, forKey: .model_version)
        monthly = (try? c.decode(LossyArray<CpsCohortMonth>.self, forKey: .monthly))?.items ?? []
        quarters = (try? c.decode(LossyArray<CpsCohortQuarter>.self, forKey: .quarters))?.items ?? []
        cohort_gap = try? c.decode(CpsCohortGap.self, forKey: .cohort_gap)
        params = try? c.decode(CpsCohortParams.self, forKey: .params)
    }
}

struct CpsCohortMonth: Decodable, Identifiable {
    let month: String
    let is_actual: Bool
    let is_partial: Bool
    let new_sign_count: Double
    let renewal_count: Double
    let first_month_gmv: Double
    let renewal_gmv: Double
    let total_gmv: Double
    let p25: Double?
    let p75: Double?
    let cohorts_contributing: Int?
    var id: String { month }
    enum CodingKeys: String, CodingKey {
        case month, is_actual, is_partial, new_sign_count, renewal_count
        case first_month_gmv, renewal_gmv, total_gmv, p25, p75, cohorts_contributing
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        month = (try? c.decode(String.self, forKey: .month)) ?? UUID().uuidString
        is_actual = (try? c.decode(Bool.self, forKey: .is_actual)) ?? false
        is_partial = (try? c.decode(Bool.self, forKey: .is_partial)) ?? false
        new_sign_count = c.decodeFlexDouble(.new_sign_count)
        renewal_count = c.decodeFlexDouble(.renewal_count)
        first_month_gmv = c.decodeFlexDouble(.first_month_gmv)
        renewal_gmv = c.decodeFlexDouble(.renewal_gmv)
        total_gmv = c.decodeFlexDouble(.total_gmv)
        p25 = c.decodeFiniteDoubleOptional(.p25)
        p75 = c.decodeFiniteDoubleOptional(.p75)
        cohorts_contributing = c.decodeFiniteDoubleOptional(.cohorts_contributing).map { Int($0) }
    }
}

struct CpsCohortQuarter: Decodable, Identifiable {
    let key: String
    let label: String
    let months_covered: Int
    let months_missing: Int
    let actual_months: Int
    let total_gmv: Double
    let p25: Double?
    let p75: Double?
    let complete: Bool
    var id: String { key }
    enum CodingKeys: String, CodingKey {
        case key, label, months_covered, months_missing, actual_months, total_gmv, p25, p75, complete
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        key = (try? c.decode(String.self, forKey: .key)) ?? UUID().uuidString
        label = (try? c.decode(String.self, forKey: .label)) ?? key
        months_covered = c.decodeFlexInt(.months_covered)
        months_missing = c.decodeFlexInt(.months_missing)
        actual_months = c.decodeFlexInt(.actual_months)
        total_gmv = c.decodeFlexDouble(.total_gmv)
        p25 = c.decodeFiniteDoubleOptional(.p25)
        p75 = c.decodeFiniteDoubleOptional(.p75)
        complete = (try? c.decode(Bool.self, forKey: .complete)) ?? false
    }
}

struct CpsCohortGap: Decodable {
    struct Impact: Decodable, Identifiable {
        let month: String
        let lost_gmv: Double?
        let loss_orders: Double?
        let drop_pct: Double?
        var loss_gmv: Double? { lost_gmv }
        var loss_pct: Double? { drop_pct }
        var id: String { month }
        enum CodingKeys: String, CodingKey { case month, lost_gmv, loss_gmv, loss_orders, drop_pct, loss_pct }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            month = (try? c.decode(String.self, forKey: .month)) ?? UUID().uuidString
            lost_gmv = c.decodeFiniteDoubleOptional(.lost_gmv) ?? c.decodeFiniteDoubleOptional(.loss_gmv)
            loss_orders = c.decodeFiniteDoubleOptional(.loss_orders)
            drop_pct = c.decodeFiniteDoubleOptional(.drop_pct) ?? c.decodeFiniteDoubleOptional(.loss_pct)
        }
    }
    let level: String?
    let severity: String?
    let detected: Bool
    let anchor_month: String?
    let baseline_cohort: Int?
    let current_cohort: Int?
    let headline: String?
    let summary: String?
    let drop_month: String?
    let drop_pct: Double?
    let worst_drop_pct: Double?
    let impacts: [Impact]

    var effectiveLevel: String { level ?? severity ?? "warning" }
    var displayHeadline: String {
        if let h = headline, !h.isEmpty { return h }
        let m = anchor_month ?? drop_month ?? "当月"
        if let dp = drop_pct {
            return "\(m) 新签队列骤降 \(Fmt.decimal(abs(dp)))%，将拉低后续续费盘"
        }
        return "\(m) 新签队列出现断档风险"
    }
    var displaySummary: String? {
        if let s = summary, !s.isEmpty { return s }
        if let b = baseline_cohort, let cur = current_cohort {
            return "当月队列 \(cur) 单 vs 基准 \(b) 单"
        }
        return nil
    }

    enum CodingKeys: String, CodingKey {
        case level, severity, detected, anchor_month, baseline_cohort, current_cohort
        case headline, summary, drop_month, drop_pct, worst_drop_pct, impacts
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        level = try? c.decode(String.self, forKey: .level)
        severity = try? c.decode(String.self, forKey: .severity)
        // 后端 cpsCohortForecastService.js 以非空对象即表示命中断档，不发送 detected 字段，因此缺省为 true
        detected = (try? c.decode(Bool.self, forKey: .detected)) ?? true
        anchor_month = try? c.decode(String.self, forKey: .anchor_month)
        baseline_cohort = c.decodeFlexIntOptional(.baseline_cohort)
        current_cohort = c.decodeFlexIntOptional(.current_cohort)
        headline = try? c.decode(String.self, forKey: .headline)
        summary = try? c.decode(String.self, forKey: .summary)
        drop_month = try? c.decode(String.self, forKey: .drop_month)
        drop_pct = c.decodeFiniteDoubleOptional(.drop_pct)
        worst_drop_pct = c.decodeFiniteDoubleOptional(.worst_drop_pct)
        impacts = (try? c.decode(LossyArray<Impact>.self, forKey: .impacts))?.items ?? []
    }
}

struct CpsCohortParams: Decodable {
    let keep: Double?
    let arpu_new: Double?
    let arpu_ren: Double?
    let retention: Double?
    let after_sale_rate: Double?
    let lifetime_months: Double?
    let source: String?
    let retention_source: String?
    let overrides_applied: [String]
    let pay_channel_coverage_pct: Double?
    let cohort_table_rows: Int
    let newsign_daily_tail14: Double?
    let newsign_daily_tail7: Double?

    enum CodingKeys: String, CodingKey {
        case keep, arpu_new, arpu_ren, retention, after_sale_rate, lifetime_months, source
        case retention_source, overrides_applied, pay_channel_coverage_pct, cohort_table_rows
        case newsign_daily_tail14, newsign_daily_tail7
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        keep = c.decodeFiniteDoubleOptional(.keep)
        arpu_new = c.decodeFiniteDoubleOptional(.arpu_new)
        arpu_ren = c.decodeFiniteDoubleOptional(.arpu_ren)
        retention = c.decodeFiniteDoubleOptional(.retention)
        after_sale_rate = c.decodeFiniteDoubleOptional(.after_sale_rate)
        lifetime_months = c.decodeFiniteDoubleOptional(.lifetime_months)
        source = try? c.decode(String.self, forKey: .source)
        retention_source = try? c.decode(String.self, forKey: .retention_source)
        overrides_applied = (try? c.decode([String].self, forKey: .overrides_applied)) ?? []
        pay_channel_coverage_pct = c.decodeFiniteDoubleOptional(.pay_channel_coverage_pct)
        cohort_table_rows = c.decodeFlexInt(.cohort_table_rows)
        newsign_daily_tail14 = c.decodeFiniteDoubleOptional(.newsign_daily_tail14)
        newsign_daily_tail7 = c.decodeFiniteDoubleOptional(.newsign_daily_tail7)
    }
}

// MARK: - CPS 研究台（三七留成环 / 投流日表 / 渠道记分卡 / 续费概览 / 客诉 / 支付通道 / 情报流）

struct CpsShareEconomics: Decodable {
    struct Coverage: Decodable {
        let boost_cost: Int
        let spend_amount: Int
        let total_rows: Int
        enum CodingKeys: String, CodingKey { case boost_cost, spend_amount, total_rows }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            boost_cost = c.decodeFlexInt(.boost_cost)
            spend_amount = c.decodeFlexInt(.spend_amount)
            total_rows = c.decodeFlexInt(.total_rows)
        }
    }
    let has_data: Bool
    let from: String?
    let to: String?
    let gmv: Double
    let gross_receipt: Double
    let default_share: Double
    let basis: String?
    let our_share_gross: Double
    let channel_share: Double
    let boost_cost: Double
    let boost_orders: Int
    let ad_spend: Double
    let our_share_net: Double
    let erosion_pct: Double
    let effective_share_pct: Double
    let coverage: Coverage?

    enum CodingKeys: String, CodingKey {
        case has_data, from, to, gmv, gross_receipt, default_share, basis
        case our_share_gross, channel_share, boost_cost, boost_orders, ad_spend
        case our_share_net, erosion_pct, effective_share_pct, coverage
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        has_data = (try? c.decode(Bool.self, forKey: .has_data)) ?? false
        from = try? c.decode(String.self, forKey: .from)
        to = try? c.decode(String.self, forKey: .to)
        gmv = c.decodeFlexDouble(.gmv)
        gross_receipt = c.decodeFlexDouble(.gross_receipt)
        default_share = c.decodeFiniteDoubleOptional(.default_share) ?? 0.30
        basis = try? c.decode(String.self, forKey: .basis)
        our_share_gross = c.decodeFlexDouble(.our_share_gross)
        channel_share = c.decodeFlexDouble(.channel_share)
        boost_cost = c.decodeFlexDouble(.boost_cost)
        boost_orders = c.decodeFlexInt(.boost_orders)
        ad_spend = c.decodeFlexDouble(.ad_spend)
        our_share_net = c.decodeFlexDouble(.our_share_net)
        erosion_pct = c.decodeFlexDouble(.erosion_pct)
        effective_share_pct = c.decodeFlexDouble(.effective_share_pct)
        coverage = try? c.decode(Coverage.self, forKey: .coverage)
    }
}

struct CpsFlowDailyResponse: Decodable {
    let rows: [CpsFlowDailyRow]
    let total: Int
    let enriched: Int
    let coverage_pct: Double
    let note: String?
    enum CodingKeys: String, CodingKey { case rows, total, enriched, coverage_pct, note }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        rows = (try? c.decode(LossyArray<CpsFlowDailyRow>.self, forKey: .rows))?.items ?? []
        total = c.decodeFlexInt(.total)
        enriched = c.decodeFlexInt(.enriched)
        coverage_pct = c.decodeFlexDouble(.coverage_pct)
        note = try? c.decode(String.self, forKey: .note)
    }
}

struct CpsFlowDailyRow: Decodable, Identifiable {
    let id: Int
    let stat_date: String
    let channel_id: Int?
    let channel_name: String
    let product_id: Int?
    let product_name: String
    let new_sign: Int
    let renewal: Int
    let order_count: Int
    let gmv_amount: Double?
    let actual_amount: Double?
    let pay_channel_id: Int?
    let pay_channel_name: String?
    let spend_amount: Double?
    let boost_order_count: Int?
    let boost_cost: Double?
    let enriched: Bool
    enum CodingKeys: String, CodingKey {
        case id, stat_date, channel_id, channel_name, product_id, product_name
        case new_sign, renewal, order_count, gmv_amount, actual_amount
        case pay_channel_id, pay_channel_name, spend_amount, boost_order_count, boost_cost, enriched
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        stat_date = (try? c.decode(String.self, forKey: .stat_date)) ?? "—"
        channel_id = c.decodeFiniteDoubleOptional(.channel_id).map { Int($0) }
        channel_name = (try? c.decode(String.self, forKey: .channel_name)) ?? "—"
        product_id = c.decodeFiniteDoubleOptional(.product_id).map { Int($0) }
        product_name = (try? c.decode(String.self, forKey: .product_name)) ?? "—"
        new_sign = c.decodeFlexInt(.new_sign)
        renewal = c.decodeFlexInt(.renewal)
        order_count = c.decodeFlexInt(.order_count)
        gmv_amount = c.decodeFlexDoubleOptional(.gmv_amount)
        actual_amount = c.decodeFlexDoubleOptional(.actual_amount)
        pay_channel_id = c.decodeFiniteDoubleOptional(.pay_channel_id).map { Int($0) }
        pay_channel_name = try? c.decode(String.self, forKey: .pay_channel_name)
        spend_amount = c.decodeFlexDoubleOptional(.spend_amount)
        boost_order_count = c.decodeFiniteDoubleOptional(.boost_order_count).map { Int($0) }
        boost_cost = c.decodeFlexDoubleOptional(.boost_cost)
        enriched = (try? c.decode(Bool.self, forKey: .enriched)) ?? false
    }
}

struct CpsScorecardResponse: Decodable {
    let from: String?
    let to: String?
    let span_days: Int
    let channels: [CpsScorecardRow]
    let note: String?
    enum CodingKeys: String, CodingKey { case from, to, span_days, channels, note }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        from = try? c.decode(String.self, forKey: .from)
        to = try? c.decode(String.self, forKey: .to)
        span_days = c.decodeFlexInt(.span_days)
        channels = (try? c.decode(LossyArray<CpsScorecardRow>.self, forKey: .channels))?.items ?? []
        note = try? c.decode(String.self, forKey: .note)
    }
}

struct CpsScorecardRow: Decodable, Identifiable {
    let channel_id: Int
    let channel: String
    let status: String?
    let has_data: Bool
    let new_sign: Int
    let renewal: Int
    let renew_ratio: Double?
    let refund_rate_pct: Double?
    let terminate_rate_pct: Double?
    let complaint_count: Int?
    let gmv_amount: Double?
    let actual_amount: Double?
    let collect_rate_pct: Double?
    let report_days: Int?
    let report_coverage_pct: Int?
    var id: Int { channel_id }
    enum CodingKeys: String, CodingKey {
        case channel_id, channel, status, has_data, new_sign, renewal, renew_ratio
        case refund_rate_pct, terminate_rate_pct, complaint_count, gmv_amount, actual_amount
        case collect_rate_pct, report_days, report_coverage_pct
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        channel_id = c.decodeFlexInt(.channel_id)
        channel = (try? c.decode(String.self, forKey: .channel)) ?? "渠道\(channel_id)"
        status = try? c.decode(String.self, forKey: .status)
        has_data = (try? c.decode(Bool.self, forKey: .has_data)) ?? false
        new_sign = c.decodeFlexInt(.new_sign)
        renewal = c.decodeFlexInt(.renewal)
        renew_ratio = c.decodeFiniteDoubleOptional(.renew_ratio)
        refund_rate_pct = c.decodeFiniteDoubleOptional(.refund_rate_pct)
        terminate_rate_pct = c.decodeFiniteDoubleOptional(.terminate_rate_pct)
        complaint_count = c.decodeFiniteDoubleOptional(.complaint_count).map { Int($0) }
        gmv_amount = c.decodeFlexDoubleOptional(.gmv_amount)
        actual_amount = c.decodeFlexDoubleOptional(.actual_amount)
        collect_rate_pct = c.decodeFiniteDoubleOptional(.collect_rate_pct)
        report_days = c.decodeFiniteDoubleOptional(.report_days).map { Int($0) }
        report_coverage_pct = c.decodeFiniteDoubleOptional(.report_coverage_pct).map { Int($0) }
    }
}

struct CpsRenewalOverviewResponse: Decodable {
    let months: [CpsRenewalMonthRow]
    let note: String?
    enum CodingKeys: String, CodingKey { case months, note }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        months = (try? c.decode(LossyArray<CpsRenewalMonthRow>.self, forKey: .months))?.items ?? []
        note = try? c.decode(String.self, forKey: .note)
    }
}

struct CpsRenewalMonthRow: Decodable, Identifiable {
    let month: String
    let new_sign: Int
    let renewal: Int
    let renewal_refund: Int
    let terminate: Int
    let renewal_amount: Double?
    let renew_to_new: Double?
    let top_channel: String?
    var id: String { month }
    enum CodingKeys: String, CodingKey {
        case month, new_sign, renewal, renewal_refund, terminate, renewal_amount, renew_to_new, top_channel
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        month = (try? c.decode(String.self, forKey: .month)) ?? UUID().uuidString
        new_sign = c.decodeFlexInt(.new_sign)
        renewal = c.decodeFlexInt(.renewal)
        renewal_refund = c.decodeFlexInt(.renewal_refund)
        terminate = c.decodeFlexInt(.terminate)
        renewal_amount = c.decodeFlexDoubleOptional(.renewal_amount)
        renew_to_new = c.decodeFiniteDoubleOptional(.renew_to_new)
        top_channel = try? c.decode(String.self, forKey: .top_channel)
    }
}

struct CpsResearchRowsWrap<T: Decodable>: Decodable {
    let rows: [T]
    let total: Int
    enum CodingKeys: String, CodingKey { case rows, list, data, total }
    init(from d: Decoder) throws {
        if let arr = try? d.singleValueContainer().decode(LossyArray<T>.self) {
            rows = arr.items; total = arr.items.count; return
        }
        let c = try d.container(keyedBy: CodingKeys.self)
        let arr = (try? c.decode(LossyArray<T>.self, forKey: .rows))
            ?? (try? c.decode(LossyArray<T>.self, forKey: .list))
            ?? (try? c.decode(LossyArray<T>.self, forKey: .data))
            ?? LossyArray(items: [])
        rows = arr.items
        total = c.decodeFiniteDoubleOptional(.total).map { Int($0) } ?? arr.items.count
    }
}

struct CpsComplaintRow: Decodable, Identifiable {
    let id: Int
    let stat_date: String
    let pay_channel_id: Int?
    let channel_id: Int?
    let product_id: Int?
    let complaint_count: Int
    let handled_count: Int?
    let official_rate_bp: Double?
    let base_order_count: Int?
    let source: String?
    let recorder_name: String?
    let remark: String?
    enum CodingKeys: String, CodingKey {
        case id, stat_date, pay_channel_id, channel_id, product_id
        case complaint_count, handled_count, official_rate_bp, base_order_count, source, recorder_name, remark
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        stat_date = (try? c.decode(String.self, forKey: .stat_date)) ?? "—"
        pay_channel_id = c.decodeFiniteDoubleOptional(.pay_channel_id).map { Int($0) }
        channel_id = c.decodeFiniteDoubleOptional(.channel_id).map { Int($0) }
        product_id = c.decodeFiniteDoubleOptional(.product_id).map { Int($0) }
        complaint_count = c.decodeFlexInt(.complaint_count)
        handled_count = c.decodeFiniteDoubleOptional(.handled_count).map { Int($0) }
        official_rate_bp = c.decodeFiniteDoubleOptional(.official_rate_bp)
        base_order_count = c.decodeFiniteDoubleOptional(.base_order_count).map { Int($0) }
        source = try? c.decode(String.self, forKey: .source)
        recorder_name = try? c.decode(String.self, forKey: .recorder_name)
        remark = try? c.decode(String.self, forKey: .remark)
    }
}

struct CpsPayChannelRow: Decodable, Identifiable {
    let id: Int
    let code: String?
    let name: String
    let channel_type: String?
    let settle_cycle: String?
    let complaint_redline_bp: Double?
    let fee_rate: Double?
    let our_share_rate: Double?
    let redline_action: String?
    let status: String?
    let _masked: Bool?
    enum CodingKeys: String, CodingKey {
        case id, code, name, channel_type, settle_cycle, complaint_redline_bp
        case fee_rate, our_share_rate, redline_action, status, _masked
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        code = try? c.decode(String.self, forKey: .code)
        name = (try? c.decode(String.self, forKey: .name)) ?? "支付通道\(id)"
        channel_type = try? c.decode(String.self, forKey: .channel_type)
        settle_cycle = try? c.decode(String.self, forKey: .settle_cycle)
        complaint_redline_bp = c.decodeFiniteDoubleOptional(.complaint_redline_bp)
        fee_rate = c.decodeFiniteDoubleOptional(.fee_rate)
        our_share_rate = c.decodeFiniteDoubleOptional(.our_share_rate)
        redline_action = try? c.decode(String.self, forKey: .redline_action)
        status = try? c.decode(String.self, forKey: .status)
        _masked = try? c.decode(Bool.self, forKey: ._masked)
    }
}

struct CpsIntelRow: Decodable, Identifiable {
    let id: Int
    let happened_at: String?
    let intel_type: String?
    let title: String
    let content: String?
    let pay_channel_id: Int?
    let channel_id: Int?
    let impact_level: String?
    let effective_date: String?
    let source_url: String?
    let author_name: String?
    enum CodingKeys: String, CodingKey {
        case id, happened_at, intel_type, title, content, pay_channel_id, channel_id
        case impact_level, effective_date, source_url, author_name
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        happened_at = try? c.decode(String.self, forKey: .happened_at)
        intel_type = try? c.decode(String.self, forKey: .intel_type)
        title = (try? c.decode(String.self, forKey: .title)) ?? "情报"
        content = try? c.decode(String.self, forKey: .content)
        pay_channel_id = c.decodeFiniteDoubleOptional(.pay_channel_id).map { Int($0) }
        channel_id = c.decodeFiniteDoubleOptional(.channel_id).map { Int($0) }
        impact_level = try? c.decode(String.self, forKey: .impact_level)
        effective_date = try? c.decode(String.self, forKey: .effective_date)
        source_url = try? c.decode(String.self, forKey: .source_url)
        author_name = try? c.decode(String.self, forKey: .author_name)
    }
}

// MARK: - CPS 字典管理（cps.admin）

struct CpsChannelAdmin: Decodable, Identifiable {
    let id: Int
    let code: String?
    let name: String
    let contact_name: String?
    let contact_info: String?
    let commission_rate: Double?
    let status: String?
    enum CodingKeys: String, CodingKey { case id, code, name, contact_name, contact_info, commission_rate, status }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        code = try? c.decode(String.self, forKey: .code)
        name = (try? c.decode(String.self, forKey: .name)) ?? "渠道\(id)"
        contact_name = try? c.decode(String.self, forKey: .contact_name)
        contact_info = try? c.decode(String.self, forKey: .contact_info)
        commission_rate = c.decodeFiniteDoubleOptional(.commission_rate)
        status = try? c.decode(String.self, forKey: .status)
    }
}

struct CpsProductAdmin: Decodable, Identifiable {
    let id: Int
    let code: String?
    let name: String
    let product_type: String?
    let unit_price: Double?
    let status: String?
    enum CodingKeys: String, CodingKey { case id, code, name, product_type, unit_price, status }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        code = try? c.decode(String.self, forKey: .code)
        name = (try? c.decode(String.self, forKey: .name)) ?? "产品\(id)"
        product_type = try? c.decode(String.self, forKey: .product_type)
        unit_price = c.decodeFlexDoubleOptional(.unit_price)
        status = try? c.decode(String.self, forKey: .status)
    }
}

struct CpsAlertRule: Decodable, Identifiable {
    let id: Int
    let code: String
    let name: String
    let level: String
    let metric: String
    let operatorSymbol: String
    let threshold_value: Double
    let min_base_value: Double?
    let scope_type: String?
    let enabled: Bool
    let notify_enabled: Bool
    let notify_emails: String?
    enum CodingKeys: String, CodingKey {
        case id, code, name, level, metric, operatorSymbol = "operator", threshold_value
        case min_base_value, scope_type, enabled, notify_enabled, notify_emails
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        code = (try? c.decode(String.self, forKey: .code)) ?? ""
        name = (try? c.decode(String.self, forKey: .name)) ?? "预警规则"
        level = (try? c.decode(String.self, forKey: .level)) ?? "warning"
        metric = (try? c.decode(String.self, forKey: .metric)) ?? ""
        operatorSymbol = (try? c.decode(String.self, forKey: .operatorSymbol)) ?? ">="
        threshold_value = c.decodeFlexDouble(.threshold_value)
        min_base_value = c.decodeFiniteDoubleOptional(.min_base_value)
        scope_type = try? c.decode(String.self, forKey: .scope_type)
        enabled = (try? c.decode(Bool.self, forKey: .enabled)) ?? true
        notify_enabled = (try? c.decode(Bool.self, forKey: .notify_enabled)) ?? false
        notify_emails = try? c.decode(String.self, forKey: .notify_emails)
    }
}

// MARK: - CPS 结构化 AI 周期分析 & 预测解读 & Excel 导入

struct CpsAiPeriodAnalysis: Decodable {
    struct Diagnosis: Decodable, Identifiable {
        let topic: String?
        let finding: String?
        let evidence: String?
        let impact: String?
        var id: String { "\(topic ?? "")-\(finding ?? "")" }
    }
    struct ChannelRankNote: Decodable, Identifiable {
        let channel: String
        let conclusion: String?
        let reason: String?
        let action: String?
        var id: String { channel }
    }
    struct ProductRankNote: Decodable, Identifiable {
        let product: String
        let conclusion: String?
        let reason: String?
        let action: String?
        var id: String { product }
    }
    struct RiskFocus: Decodable, Identifiable {
        let scope: String?
        let risk: String?
        let evidence: String?
        let suggestion: String?
        var id: String { "\(scope ?? "")-\(risk ?? "")" }
    }
    struct NextAction: Decodable, Identifiable {
        let owner: String?
        let action: String
        let priority: String?
        let check_metric: String?
        var id: String { "\(owner ?? "")-\(action)" }
    }
    let headline: String?
    let risk_level: String?
    let performance: String?
    let summary: String?
    let diagnosis: [Diagnosis]?
    let channel_ranking: [ChannelRankNote]?
    let product_ranking: [ProductRankNote]?
    let risk_focus: [RiskFocus]?
    let next_period_actions: [NextAction]?
    let meeting_questions: [String]?
    let isMock: Bool?
    let cached: Bool?
    let degraded: Bool?
}

struct CpsAiForecastInsight: Decodable {
    struct Driver: Decodable, Identifiable {
        let factor: String
        let reading: String?
        let evidence: String?
        var id: String { factor }
    }
    struct HorizonRead: Decodable, Identifiable {
        let horizon: String
        let read: String?
        let number: String?
        let confidence: String?
        var id: String { horizon }
    }
    struct ActionItem: Decodable, Identifiable {
        let owner: String?
        let action: String
        let priority: String?
        let watch_metric: String?
        var id: String { "\(owner ?? "")-\(action)" }
    }
    let headline: String?
    let confidence_note: String?
    let drivers: [Driver]?
    let horizon_reads: [HorizonRead]?
    let scenario_read: String?
    let risks: [String]?
    let actions: [ActionItem]?
    let isMock: Bool?
    let cached: Bool?
    let degraded: Bool?
}

struct CpsImportResult: Decodable {
    let success: Int
    let skip: Int
    let total: Int
    let error: Int
    let created_channels: Int
    let created_products: Int
    let cohort_rows: Int
    let errors: [String]
    // 兼容字段
    var imported: Int { success }
    var skipped: Int { skip }
    enum CodingKeys: String, CodingKey {
        case success, imported, success_count, skip, skipped, total, error
        case created_channels, created_products, cohort_rows, errors
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        success = c.decodeFlexIntOptional(.success) ?? c.decodeFlexIntOptional(.imported) ?? c.decodeFlexInt(.success_count)
        skip = c.decodeFlexIntOptional(.skip) ?? c.decodeFlexInt(.skipped)
        total = c.decodeFlexIntOptional(.total) ?? (success + skip)
        error = c.decodeFlexInt(.error)
        created_channels = c.decodeFlexInt(.created_channels)
        created_products = c.decodeFlexInt(.created_products)
        cohort_rows = c.decodeFlexInt(.cohort_rows)
        errors = (try? c.decode([String].self, forKey: .errors)) ?? []
    }
}
