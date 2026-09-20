import Foundation

// MARK: - ASO
struct AsoDashboard: Decodable {
    let mode: String?
    let summary: AsoSummary?
    let trend: [AsoTrendPoint]?
    let keyword_changes: AsoKeywordChanges?
    var hasKeywordObservations: Bool {
        (summary?.optimized_keywords ?? 0) > 0 || (trend ?? []).contains { $0.has_keyword_data == true || ($0.has_keyword_data == nil && $0.t3_keywords > 0) }
    }
}
struct AsoSummary: Decodable {
    @FlexibleInt var optimized_keywords: Int
    @FlexibleInt var t3_keywords: Int
    @FlexibleDouble var t3_rate: Double
    @FlexibleInt var t1_2_keywords: Int
    @FlexibleDouble var t1_2_rate: Double
    @FlexibleInt var total_volume: Int
    @FlexibleDouble var total_cost: Double
    enum CodingKeys: String, CodingKey { case optimized_keywords, t3_keywords, t3_rate, t1_2_keywords, t1_2_rate, total_volume, total_cost }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        _optimized_keywords = (try? c.decode(FlexibleInt.self, forKey: .optimized_keywords)) ?? .init(wrappedValue: 0)
        _t3_keywords = (try? c.decode(FlexibleInt.self, forKey: .t3_keywords)) ?? .init(wrappedValue: 0)
        _t3_rate = (try? c.decode(FlexibleDouble.self, forKey: .t3_rate)) ?? .init(wrappedValue: 0)
        _t1_2_keywords = (try? c.decode(FlexibleInt.self, forKey: .t1_2_keywords)) ?? .init(wrappedValue: 0)
        _t1_2_rate = (try? c.decode(FlexibleDouble.self, forKey: .t1_2_rate)) ?? .init(wrappedValue: 0)
        _total_volume = (try? c.decode(FlexibleInt.self, forKey: .total_volume)) ?? .init(wrappedValue: 0)
        _total_cost = (try? c.decode(FlexibleDouble.self, forKey: .total_cost)) ?? .init(wrappedValue: 0)
    }
}
struct AsoTrendPoint: Decodable, Identifiable {
    let has_keyword_data: Bool?
    let date: String?
    @FlexibleInt var t3_keywords: Int
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    enum CodingKeys: String, CodingKey { case date, t3_keywords, has_keyword_data }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        date = try? c.decode(String.self, forKey: .date)
        has_keyword_data = try? c.decode(Bool.self, forKey: .has_keyword_data)
        _t3_keywords = (try? c.decode(FlexibleInt.self, forKey: .t3_keywords)) ?? .init(wrappedValue: 0)
        id = date ?? UUID().uuidString
    }
}
struct AsoKeywordChanges: Decodable {
    let new_t1: [String]?
    let new_t3: [String]?
    let has_data: Bool?
    let partial: Bool?
    let reason: String?
    var canShowChanges: Bool { has_data != false }
}

// MARK: - CPS
struct CpsDashboard: Decodable {
    let total: CpsMetrics?
    let daily: CpsMetrics?
    let day_over_day: CpsDoD?
    let trend: [CpsTrendPoint]?
    let top_channels: [CpsChannelRank]?
    @FlexibleInt var alert_count: Int
    @FlexibleInt var channel_count: Int
    enum CodingKeys: String, CodingKey { case total, daily, day_over_day, trend, top_channels, alert_count, channel_count }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        total = try? c.decode(CpsMetrics.self, forKey: .total)
        daily = try? c.decode(CpsMetrics.self, forKey: .daily)
        day_over_day = try? c.decode(CpsDoD.self, forKey: .day_over_day)
        trend = try? c.decode([CpsTrendPoint].self, forKey: .trend)
        top_channels = try? c.decode([CpsChannelRank].self, forKey: .top_channels)
        _alert_count = (try? c.decode(FlexibleInt.self, forKey: .alert_count)) ?? .init(wrappedValue: 0)
        _channel_count = (try? c.decode(FlexibleInt.self, forKey: .channel_count)) ?? .init(wrappedValue: 0)
    }
}
struct CpsMetrics: Decodable {
    @FlexibleInt var actual_count: Int
    /// nil = 服务端脱敏后不返回（渠道只读观察者）。别兜 0。
    let actual_amount: Double?
    @FlexibleInt var effective_count: Int
    let effective_amount: Double?
    @FlexibleInt var new_sign: Int
    @FlexibleInt var renewal: Int
    @FlexibleDouble var refund_rate: Double
    @FlexibleDouble var complaint_rate: Double
    @FlexibleInt var complaints: Int
    enum CodingKeys: String, CodingKey { case actual_count, actual_amount, effective_count, effective_amount, new_sign, renewal, refund_rate, complaint_rate, complaints }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        _actual_count = (try? c.decode(FlexibleInt.self, forKey: .actual_count)) ?? .init(wrappedValue: 0)
        actual_amount = c.decodeFlexDoubleOptional(.actual_amount)
        _effective_count = (try? c.decode(FlexibleInt.self, forKey: .effective_count)) ?? .init(wrappedValue: 0)
        effective_amount = c.decodeFlexDoubleOptional(.effective_amount)
        _new_sign = (try? c.decode(FlexibleInt.self, forKey: .new_sign)) ?? .init(wrappedValue: 0)
        _renewal = (try? c.decode(FlexibleInt.self, forKey: .renewal)) ?? .init(wrappedValue: 0)
        _refund_rate = (try? c.decode(FlexibleDouble.self, forKey: .refund_rate)) ?? .init(wrappedValue: 0)
        _complaint_rate = (try? c.decode(FlexibleDouble.self, forKey: .complaint_rate)) ?? .init(wrappedValue: 0)
        _complaints = (try? c.decode(FlexibleInt.self, forKey: .complaints)) ?? .init(wrappedValue: 0)
    }
}
struct CpsDoD: Decodable {
    let current_date: String?
    let compare_date: String?
    let actual_amount_delta: Double?
    @FlexibleInt var actual_count_delta: Int
    enum CodingKeys: String, CodingKey { case current_date, compare_date, actual_amount_delta, actual_count_delta }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        current_date = try? c.decode(String.self, forKey: .current_date)
        compare_date = try? c.decode(String.self, forKey: .compare_date)
        actual_amount_delta = c.decodeFlexDoubleOptional(.actual_amount_delta)
        _actual_count_delta = (try? c.decode(FlexibleInt.self, forKey: .actual_count_delta)) ?? .init(wrappedValue: 0)
    }
}
struct CpsTrendPoint: Decodable, Identifiable {
    // 后端 CPS trend 字段为 date / amount（不是 stat_date / actual_amount）
    let date: String?
    let amount: Double?
    @FlexibleInt var count: Int
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    enum CodingKeys: String, CodingKey { case date, amount, count }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        date = try? c.decode(String.self, forKey: .date)
        amount = c.decodeFlexDoubleOptional(.amount)
        _count = (try? c.decode(FlexibleInt.self, forKey: .count)) ?? .init(wrappedValue: 0)
        id = date ?? UUID().uuidString
    }
}
struct CpsChannelRank: Decodable, Identifiable {
    let channel_id: Int?
    let channel_name: String?
    let actual_amount: Double?
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    enum CodingKeys: String, CodingKey { case channel_id, channel_name, actual_amount }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        channel_id = try? c.decode(Int.self, forKey: .channel_id)
        channel_name = try? c.decode(String.self, forKey: .channel_name)
        actual_amount = c.decodeFlexDoubleOptional(.actual_amount)
        // 用字符串复合键：原来的 Int.random 兜底会与真实 channel_id 碰撞，
        // 碰撞后 ForEach 会把两行当成同一行，直接少渲染一条。
        id = channel_id.map(String.init) ?? "name:\(channel_name ?? "?")"
    }
}
