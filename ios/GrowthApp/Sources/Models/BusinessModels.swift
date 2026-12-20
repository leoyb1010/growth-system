import Foundation

// MARK: - ASO
struct AsoDashboard: Decodable {
    let mode: String?
    let selected_date: String?
    let compare_date: String?
    let start_date: String?
    let end_date: String?
    let summary: AsoSummary?
    let current: AsoDateMetrics?
    let compare: AsoDateMetrics?
    let delta: AsoDeltaMetrics?
    let monthly: AsoMonthlySummary?
    let rank_buckets: AsoRankBuckets?
    let trend: [AsoTrendPoint]?
    let keyword_changes: AsoKeywordChanges?
    var hasKeywordObservations: Bool {
        if current?.has_keyword_data == true { return true }
        return (summary?.optimized_keywords ?? 0) > 0
            || (current?.optimized_keywords ?? 0) > 0
            || (trend ?? []).contains { $0.has_keyword_data == true || ($0.has_keyword_data == nil && $0.t3_keywords > 0) }
    }
}
/// 到榜率一律是**比值**（0–1，后端 asoDashboardService.ratio() 保留 4 位小数），分母为 0 时是 null。
/// null 必须保持 nil → 界面显示「—」，不能兜成 0%（「一个词都没优化」≠「优化了但没到榜」）。
/// v1.91 起主口径是 T1（`t1_keywords`/`t1_rate`）；`t1_2_*` 是历史字段（排名 1~2 档），只作兜底展示。
struct AsoSummary: Decodable {
    @FlexibleInt var optimized_keywords: Int
    @FlexibleInt var t3_keywords: Int
    let t3_rate: Double?
    let t1_keywords: Int?
    let t1_rate: Double?
    @FlexibleInt var t1_2_keywords: Int
    let t1_2_rate: Double?
    @FlexibleInt var total_volume: Int
    @FlexibleDouble var total_cost: Double
    enum CodingKeys: String, CodingKey { case optimized_keywords, t3_keywords, t3_rate, t1_keywords, t1_rate, t1_2_keywords, t1_2_rate, total_volume, total_cost }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        _optimized_keywords = (try? c.decode(FlexibleInt.self, forKey: .optimized_keywords)) ?? .init(wrappedValue: 0)
        _t3_keywords = (try? c.decode(FlexibleInt.self, forKey: .t3_keywords)) ?? .init(wrappedValue: 0)
        t3_rate = c.decodeFiniteDoubleOptional(.t3_rate)
        t1_keywords = c.decodeFiniteDoubleOptional(.t1_keywords).map { Int($0) }
        t1_rate = c.decodeFiniteDoubleOptional(.t1_rate)
        _t1_2_keywords = (try? c.decode(FlexibleInt.self, forKey: .t1_2_keywords)) ?? .init(wrappedValue: 0)
        t1_2_rate = c.decodeFiniteDoubleOptional(.t1_2_rate)
        _total_volume = (try? c.decode(FlexibleInt.self, forKey: .total_volume)) ?? .init(wrappedValue: 0)
        _total_cost = (try? c.decode(FlexibleDouble.self, forKey: .total_cost)) ?? .init(wrappedValue: 0)
    }
    /// 卡片展示文案（比值 ×100，缺分母显示「—」）
    var t3RateText: String { Ratio.pctText(t3_rate) }
    var t1RateText: String { Ratio.pctText(t1_rate) }
    var t1KeywordsText: String { t1_keywords.map(String.init) ?? "—" }
}
struct AsoTrendPoint: Decodable, Identifiable {
    let has_keyword_data: Bool?
    let date: String?
    @FlexibleInt var optimized_keywords: Int
    @FlexibleInt var t3_keywords: Int
    let t3_rate: Double?
    @FlexibleInt var t1_keywords: Int
    let t1_rate: Double?
    @FlexibleInt var total_volume: Int
    let avg_rank: Double?
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    enum CodingKeys: String, CodingKey {
        case date, has_keyword_data, optimized_keywords, t3_keywords, t3_rate, t1_keywords, t1_rate, total_volume, avg_rank
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        date = try? c.decode(String.self, forKey: .date)
        has_keyword_data = try? c.decode(Bool.self, forKey: .has_keyword_data)
        _optimized_keywords = (try? c.decode(FlexibleInt.self, forKey: .optimized_keywords)) ?? .init(wrappedValue: 0)
        _t3_keywords = (try? c.decode(FlexibleInt.self, forKey: .t3_keywords)) ?? .init(wrappedValue: 0)
        t3_rate = c.decodeFiniteDoubleOptional(.t3_rate)
        _t1_keywords = (try? c.decode(FlexibleInt.self, forKey: .t1_keywords)) ?? .init(wrappedValue: 0)
        t1_rate = c.decodeFiniteDoubleOptional(.t1_rate)
        _total_volume = (try? c.decode(FlexibleInt.self, forKey: .total_volume)) ?? .init(wrappedValue: 0)
        avg_rank = c.decodeFiniteDoubleOptional(.avg_rank)
        id = date ?? UUID().uuidString
    }
}
struct AsoKeywordChanges: Decodable {
    let new_t1: [String]?
    let new_t3: [String]?
    let lost_t1: [String]?
    let lost_t3: [String]?
    let has_data: Bool?
    let partial: Bool?
    let reason: String?
    var canShowChanges: Bool { has_data != false }
}

// MARK: - CPS
struct CpsFixedRanges: Decodable {
    struct DailyAnchor: Decodable { let date: String? }
    let daily: DailyAnchor?
}

struct CpsDashboard: Decodable {
    /// 请求窗口（start_date..end_date）内的聚合；不传窗口时等于全量。
    let period: CpsMetrics?
    /// 本年 / 本季（服务端按当天自然年、自然季算，与请求窗口无关）。
    let yearly: CpsMetrics?
    let quarterly: CpsMetrics?
    /// ⚠️ 历史全量累计，不是任何经营期间的数字。界面不得直接把它当「实收」展示。
    let total: CpsMetrics?
    let daily: CpsMetrics?
    let day_over_day: CpsDoD?
    let trend: [CpsTrendPoint]?
    let top_channels: [CpsChannelRank]?
    let fixed_ranges: CpsFixedRanges?
    @FlexibleInt var alert_count: Int
    @FlexibleInt var channel_count: Int
    enum CodingKeys: String, CodingKey {
        case period, yearly, quarterly, total, daily, day_over_day, trend, top_channels, fixed_ranges, alert_count, channel_count
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        period = try? c.decode(CpsMetrics.self, forKey: .period)
        yearly = try? c.decode(CpsMetrics.self, forKey: .yearly)
        quarterly = try? c.decode(CpsMetrics.self, forKey: .quarterly)
        total = try? c.decode(CpsMetrics.self, forKey: .total)
        daily = try? c.decode(CpsMetrics.self, forKey: .daily)
        day_over_day = try? c.decode(CpsDoD.self, forKey: .day_over_day)
        trend = (try? c.decode(LossyArray<CpsTrendPoint>.self, forKey: .trend))?.items
        top_channels = (try? c.decode(LossyArray<CpsChannelRank>.self, forKey: .top_channels))?.items
        fixed_ranges = try? c.decode(CpsFixedRanges.self, forKey: .fixed_ranges)
        _alert_count = (try? c.decode(FlexibleInt.self, forKey: .alert_count)) ?? .init(wrappedValue: 0)
        _channel_count = (try? c.decode(FlexibleInt.self, forKey: .channel_count)) ?? .init(wrappedValue: 0)
    }

    /// 业务「昨日」锚点（服务端优先，缺失则按北京时区回退昨天）
    var cutoffDate: String {
        if let s = fixed_ranges?.daily?.date, !s.isEmpty { return s }
        return Self.beijingYesterday()
    }

    /// cutoffDate 会在 DashboardView body 里反复求值；只读复用日历与格式化器（本文件也被契约测试单独编译，不依赖 CpsDatePreset）。
    private static let beijingCal: Calendar = {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Asia/Shanghai") ?? .current
        return cal
    }()
    private static let beijingYmd: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "Asia/Shanghai") ?? .current
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    static func beijingYesterday(now: Date = Date()) -> String {
        let yest = beijingCal.date(byAdding: .day, value: -1, to: now) ?? now
        return beijingYmd.string(from: yest)
    }
}
extension CpsDashboard {
    /// 期间卡片的数据：本季 / 本年。旧后端没有 quarterly/yearly 时退回请求窗口 period（iOS 会按同一期间传窗口）。
    /// 绝不退回 total —— 那是历史全量。
    func metrics(for period: CpsPeriod) -> CpsMetrics? {
        switch period {
        case .quarter: return quarterly ?? self.period
        case .year: return yearly ?? self.period
        }
    }
}

/// CPS 看板期间。默认本季。
enum CpsPeriod: String, CaseIterable, Identifiable {
    case quarter, year
    var id: String { rawValue }
    var title: String { self == .quarter ? "本季" : "本年" }

    /// 自然季 / 自然年的起止日（yyyy-MM-dd，本地时区），用于请求窗口与卡片标注。
    func range(now: Date = Date(), calendar: Calendar = .current) -> (start: String, end: String) {
        let y = calendar.component(.year, from: now)
        let m = calendar.component(.month, from: now)
        let startMonth = self == .year ? 1 : ((m - 1) / 3) * 3 + 1
        let endMonth = self == .year ? 12 : startMonth + 2
        let endDay = calendar.range(of: .day, in: .month,
                                    for: calendar.date(from: DateComponents(year: y, month: endMonth, day: 1)) ?? now)?.count ?? 30
        return (String(format: "%04d-%02d-01", y, startMonth), String(format: "%04d-%02d-%02d", y, endMonth, endDay))
    }

    /// 卡片上的期间标注，如「本季 2026 Q4 · 10/01–12/31」。
    func label(now: Date = Date(), calendar: Calendar = .current) -> String {
        let r = range(now: now, calendar: calendar)
        let y = calendar.component(.year, from: now)
        let q = (calendar.component(.month, from: now) - 1) / 3 + 1
        let span = "\(r.start.dropFirst(5).replacingOccurrences(of: "-", with: "/"))–\(r.end.dropFirst(5).replacingOccurrences(of: "-", with: "/"))"
        return self == .quarter ? "本季 \(y) Q\(q) · \(span)" : "本年 \(y) · \(span)"
    }
}

struct CpsMetrics: Decodable {
    let recorded_rows: Int?
    let new_sign_amount: Double?
    let renewal_amount: Double?
    @FlexibleInt var after_sale_refund: Int
    @FlexibleInt var actual_count: Int
    /// nil = 服务端脱敏后不返回（渠道只读观察者）。别兜 0。
    let actual_amount: Double?
    @FlexibleInt var effective_count: Int
    let effective_amount: Double?
    @FlexibleInt var new_sign: Int
    @FlexibleInt var renewal: Int
    /// 比值（0–1）。后端 cpsDashboardService.aggregate()：refunds / totalDeals，分母为 0 时给 0。
    let refund_rate: Double?
    let complaint_rate: Double?
    @FlexibleInt var complaints: Int
    enum CodingKeys: String, CodingKey {
        case recorded_rows, new_sign_amount, renewal_amount, after_sale_refund
        case actual_count, actual_amount, effective_count, effective_amount, new_sign, renewal, refund_rate, complaint_rate, complaints
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        recorded_rows = c.decodeFiniteDoubleOptional(.recorded_rows).map { Int($0) }
        new_sign_amount = c.decodeFlexDoubleOptional(.new_sign_amount)
        renewal_amount = c.decodeFlexDoubleOptional(.renewal_amount)
        _after_sale_refund = (try? c.decode(FlexibleInt.self, forKey: .after_sale_refund)) ?? .init(wrappedValue: 0)
        _actual_count = (try? c.decode(FlexibleInt.self, forKey: .actual_count)) ?? .init(wrappedValue: 0)
        actual_amount = c.decodeFlexDoubleOptional(.actual_amount)
        _effective_count = (try? c.decode(FlexibleInt.self, forKey: .effective_count)) ?? .init(wrappedValue: 0)
        effective_amount = c.decodeFlexDoubleOptional(.effective_amount)
        _new_sign = (try? c.decode(FlexibleInt.self, forKey: .new_sign)) ?? .init(wrappedValue: 0)
        _renewal = (try? c.decode(FlexibleInt.self, forKey: .renewal)) ?? .init(wrappedValue: 0)
        refund_rate = c.decodeFiniteDoubleOptional(.refund_rate)
        complaint_rate = c.decodeFiniteDoubleOptional(.complaint_rate)
        _complaints = (try? c.decode(FlexibleInt.self, forKey: .complaints)) ?? .init(wrappedValue: 0)
    }
    /// 签约 GMV = 新签金额 + 续费金额；任一脱敏或缺失返回 nil
    var signingGmv: Double? {
        guard let ns = new_sign_amount, let rn = renewal_amount else { return nil }
        return ns + rn
    }
    var hasRecordedRows: Bool { (recorded_rows ?? (actual_count > 0 || new_sign > 0 || renewal > 0 ? 1 : 0)) > 0 }
    /// 比率的分母（新签 + 续费）。为 0 时后端的 0 不是「零退款」，是「没有成交可算」。
    var totalDeals: Int { new_sign + renewal }
    /// 展示文案：比值 ×100，一位小数；分母为 0 显示「—」。
    var refundRateText: String { totalDeals > 0 ? Ratio.pctText(refund_rate) : "—" }
    var complaintRateText: String { totalDeals > 0 ? Ratio.pctText(complaint_rate) : "—" }
}
struct CpsDoD: Decodable {
    let current_date: String?
    let compare_date: String?
    let actual_amount_delta: Double?
    let actual_amount_delta_pct: Double?
    @FlexibleInt var actual_count_delta: Int
    enum CodingKeys: String, CodingKey { case current_date, compare_date, actual_amount_delta, actual_amount_delta_pct, actual_count_delta }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        current_date = try? c.decode(String.self, forKey: .current_date)
        compare_date = try? c.decode(String.self, forKey: .compare_date)
        actual_amount_delta = c.decodeFlexDoubleOptional(.actual_amount_delta)
        actual_amount_delta_pct = c.decodeFiniteDoubleOptional(.actual_amount_delta_pct)
        _actual_count_delta = (try? c.decode(FlexibleInt.self, forKey: .actual_count_delta)) ?? .init(wrappedValue: 0)
    }
}
struct CpsTrendPoint: Decodable, Identifiable {
    // 后端 CPS trend 字段为 date / amount（不是 stat_date / actual_amount）
    let date: String?
    let recorded_rows: Int?
    let new_sign_amount: Double?
    let renewal_amount: Double?
    let amount: Double?
    @FlexibleInt var count: Int
    @FlexibleInt var new_sign: Int
    @FlexibleInt var renewal: Int
    @FlexibleInt var refund: Int
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    enum CodingKeys: String, CodingKey { case date, recorded_rows, new_sign_amount, renewal_amount, amount, count, new_sign, renewal, refund }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        date = try? c.decode(String.self, forKey: .date)
        recorded_rows = c.decodeFiniteDoubleOptional(.recorded_rows).map { Int($0) }
        new_sign_amount = c.decodeFlexDoubleOptional(.new_sign_amount)
        renewal_amount = c.decodeFlexDoubleOptional(.renewal_amount)
        amount = c.decodeFlexDoubleOptional(.amount)
        _count = (try? c.decode(FlexibleInt.self, forKey: .count)) ?? .init(wrappedValue: 0)
        _new_sign = (try? c.decode(FlexibleInt.self, forKey: .new_sign)) ?? .init(wrappedValue: 0)
        _renewal = (try? c.decode(FlexibleInt.self, forKey: .renewal)) ?? .init(wrappedValue: 0)
        _refund = (try? c.decode(FlexibleInt.self, forKey: .refund)) ?? .init(wrappedValue: 0)
        id = date ?? UUID().uuidString
    }
    var signingGmv: Double? {
        guard let ns = new_sign_amount, let rn = renewal_amount else { return nil }
        return ns + rn
    }
}
struct CpsChannelRank: Decodable, Identifiable {
    let channel_id: Int?
    let channel_name: String?
    /// 后端实际返回 `amount`，同时兼容旧 `actual_amount`（此前只解 actual_amount 导致渠道排行恒为空！）
    let actual_amount: Double?
    let count: Int?
    let new_sign: Int?
    let renewal: Int?
    let refund_rate: Double?
    let amount_delta: Double?
    let amount_delta_pct: Double?
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    enum CodingKeys: String, CodingKey {
        case channel_id, channel_name, actual_amount, amount, count, new_sign, renewal, refund_rate, amount_delta, amount_delta_pct
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        channel_id = try? c.decode(Int.self, forKey: .channel_id)
        channel_name = try? c.decode(String.self, forKey: .channel_name)
        actual_amount = c.decodeFlexDoubleOptional(.actual_amount) ?? c.decodeFlexDoubleOptional(.amount)
        count = c.decodeFiniteDoubleOptional(.count).map { Int($0) }
        new_sign = c.decodeFiniteDoubleOptional(.new_sign).map { Int($0) }
        renewal = c.decodeFiniteDoubleOptional(.renewal).map { Int($0) }
        refund_rate = c.decodeFiniteDoubleOptional(.refund_rate)
        amount_delta = c.decodeFlexDoubleOptional(.amount_delta)
        amount_delta_pct = c.decodeFiniteDoubleOptional(.amount_delta_pct)
        id = channel_id.map(String.init) ?? "name:\(channel_name ?? "?")"
    }
}
