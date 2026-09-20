import Foundation

struct DashAnnualOutcome: Decodable {
    let status: String?
    let complete: Bool?
    let direction: String?
    let actual: Double?
    let target: Double?
    let gap: Double?
    let reason: String?
    var isKnown: Bool { complete == true && actual != nil && target != nil && ["achieved", "not_achieved"].contains(status ?? "") }
    var title: String { !isKnown ? "全年资料待补齐" : status == "achieved" ? "全年已达成" : "全年未达成" }
    enum CodingKeys: String, CodingKey { case status, complete, direction, actual, target, gap, reason }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        status = try? c.decode(String.self, forKey: .status)
        complete = try? c.decode(Bool.self, forKey: .complete)
        direction = try? c.decode(String.self, forKey: .direction)
        actual = c.decodeFiniteDoubleOptional(.actual)
        target = c.decodeFiniteDoubleOptional(.target)
        gap = c.decodeFiniteDoubleOptional(.gap)
        reason = try? c.decode(String.self, forKey: .reason)
    }
}

enum DashPresentation {
    static func amount(_ value: Double, _ unit: String?) -> String {
        guard value.isFinite else { return "—" }
        let u = unit ?? ""
        if !u.hasPrefix("万"), abs(value) >= 10000 { return String(format: "%.1f万%@", value / 10000, u) }
        return value.formatted(.number.precision(.fractionLength(0...2))) + u
    }
}

// 驾驶舱经营预测（自然季度 run-rate + 因子，接 POST /dashboard/forecast）

struct DashForecast: Decodable {
    let as_of: String?
    let current_quarter: String?
    var quarter_time_progress_pct: Double
    var year_time_progress_pct: Double
    let indicators: [DashIndicator]?
    let dept_groups: [DashDeptGroup]?
    let cps_linkage: DashCpsLinkage?
    enum CodingKeys: String, CodingKey { case as_of, current_quarter, quarter_time_progress_pct, year_time_progress_pct, indicators, dept_groups, cps_linkage }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        as_of = try? c.decode(String.self, forKey: .as_of)
        current_quarter = try? c.decode(String.self, forKey: .current_quarter)
        quarter_time_progress_pct = c.decodeFlexDouble(.quarter_time_progress_pct)
        year_time_progress_pct = c.decodeFlexDouble(.year_time_progress_pct)
        indicators = try? c.decode([DashIndicator].self, forKey: .indicators)
        dept_groups = try? c.decode([DashDeptGroup].self, forKey: .dept_groups)
        cps_linkage = try? c.decode(DashCpsLinkage.self, forKey: .cps_linkage)
    }
}

struct DashQuarterPoint: Decodable, Identifiable {
    let quarter: String?
    var value: Double
    /// 置信区间上下沿。已完成季度后端返回 null（实际值没有区间），所以是可选。
    let p25: Double?
    let p75: Double?
    var target: Double
    let is_actual: Bool?
    let is_current: Bool?
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    enum CodingKeys: String, CodingKey { case quarter, value, p25, p75, target, is_actual, is_current }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        quarter = try? c.decode(String.self, forKey: .quarter)
        value = c.decodeFlexDouble(.value)
        p25 = c.decodeFlexDoubleOptional(.p25)
        p75 = c.decodeFlexDoubleOptional(.p75)
        target = c.decodeFlexDouble(.target)
        is_actual = try? c.decode(Bool.self, forKey: .is_actual)
        is_current = try? c.decode(Bool.self, forKey: .is_current)
        id = quarter ?? UUID().uuidString
    }
}

/// 目标达成概率（v1.31.0）。后端 achieveProb() 正态近似：σ = p50·u/0.674。
/// target<=0 时后端整个返回 null，所以两个周期都是可选。
struct DashAchieveBand: Decodable {
    var target: Double
    var prob_pct: Double
    /// >0 是预计缺口，<0 是预计富余（与后端注释同向）。
    var gap: Double
    enum CodingKeys: String, CodingKey { case target, prob_pct, gap }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        target = c.decodeFlexDouble(.target)
        prob_pct = c.decodeFlexDouble(.prob_pct)
        gap = c.decodeFlexDouble(.gap)
    }
}

struct DashAchievement: Decodable {
    let current_quarter: DashAchieveBand?
    /// 后端 v5 口径：目标没覆盖全年时这里是 nil，改由 full_year_target_note 说明原因。
    /// 直接 compactMap 掉会让 CPS GMV 这类指标从列表里静默消失，用户不知道为什么少了。
    let full_year: DashAchieveBand?
    let full_year_target_note: DashTargetNote?
}

/// 「目标没覆盖全年，不作全年达成判断」的说明（与 Web 端同一份文案）
struct DashTargetNote: Decodable {
    let target_quarters: Int?
    let target_partial: Double?
    let actual_ytd: Double?
    let reason: String?
}

struct DashDeptGroup: Decodable, Identifiable {
    let dept_id: Int?
    let dept_name: String?
    let indicators: [DashDeptIndicator]?
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    enum CodingKeys: String, CodingKey { case dept_id, dept_name, indicators }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        dept_id = try? c.decode(Int.self, forKey: .dept_id)
        dept_name = try? c.decode(String.self, forKey: .dept_name)
        indicators = try? c.decode([DashDeptIndicator].self, forKey: .indicators)
        // 同上：避免随机兜底与真实 dept_id 碰撞。
        id = dept_id.map(String.init) ?? "name:\(dept_name ?? "?")"
    }
}

struct DashDeptIndicator: Decodable, Identifiable {
    let annual_outcome: DashAnnualOutcome?
    let name: String?
    let unit: String?
    /// 本季收官 P50（horizons[0]）。指标页「预计收官」标签用的就是这个，
    /// 不是 full_year —— KPI 行是季度口径，拿全年值去比季度目标会得出荒谬结论。
    var current_quarter_close: Double
    var full_year: Double
    let confidence: String?
    let attainment_pct: Double?
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    enum CodingKeys: String, CodingKey { case name, unit, current_quarter_close, full_year, confidence, attainment_pct, annual_outcome }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        name = try? c.decode(String.self, forKey: .name)
        unit = try? c.decode(String.self, forKey: .unit)
        current_quarter_close = c.decodeFlexDouble(.current_quarter_close)
        annual_outcome = try? c.decode(DashAnnualOutcome.self, forKey: .annual_outcome)
        full_year = c.decodeFlexDouble(.full_year)
        confidence = try? c.decode(String.self, forKey: .confidence)
        attainment_pct = c.decodeFlexDoubleOptional(.attainment_pct)
        id = name ?? UUID().uuidString
    }
}

struct DashIndicator: Decodable, Identifiable {
    let annual_outcome: DashAnnualOutcome?
    let name: String?
    let unit: String?
    let basis: DashBasis?
    let horizons: [DashHorizon]?
    let quarter_projection: [DashQuarterPoint]?
    let achievement: DashAchievement?
    /// 达标路径反解（v1.37.0：有全年目标的正向指标才有）
    let path_to_target: DashPathToTarget?
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    enum CodingKeys: String, CodingKey { case name, unit, basis, horizons, quarter_projection, achievement, path_to_target, annual_outcome }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        name = try? c.decode(String.self, forKey: .name)
        unit = try? c.decode(String.self, forKey: .unit)
        basis = try? c.decode(DashBasis.self, forKey: .basis)
        annual_outcome = try? c.decode(DashAnnualOutcome.self, forKey: .annual_outcome)
        horizons = try? c.decode([DashHorizon].self, forKey: .horizons)
        quarter_projection = try? c.decode([DashQuarterPoint].self, forKey: .quarter_projection)
        achievement = try? c.decode(DashAchievement.self, forKey: .achievement)
        path_to_target = try? c.decode(DashPathToTarget.self, forKey: .path_to_target)
        id = name ?? UUID().uuidString
    }
}

/// 达标路径（v1.37.0）：反解"要达标需要什么"。gap>0 才有展示价值。
struct DashPathToTarget: Decodable {
    var year_target: Double
    var projected_total: Double
    var gap: Double
    let required_qoq_pct: Double?
    let applied_qoq_pct: Double?
    let required_current_quarter: Double?
    let required_daily_uplift: Double?
    let cps_daily_uplift_ref: Double?
    let days_left: Int?
    let model: String?
    let needed_quarters: [DashNeededQuarter]?
    let line_contributions: [DashLineContribution]?
    enum CodingKeys: String, CodingKey {
        case year_target, projected_total, gap, required_qoq_pct, applied_qoq_pct,
             required_current_quarter, required_daily_uplift, cps_daily_uplift_ref,
             days_left, model, needed_quarters, line_contributions
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        year_target = c.decodeFlexDouble(.year_target)
        projected_total = c.decodeFlexDouble(.projected_total)
        gap = c.decodeFlexDouble(.gap)
        required_qoq_pct = c.decodeFlexDoubleOptional(.required_qoq_pct)
        applied_qoq_pct = c.decodeFlexDoubleOptional(.applied_qoq_pct)
        required_current_quarter = c.decodeFlexDoubleOptional(.required_current_quarter)
        required_daily_uplift = c.decodeFlexDoubleOptional(.required_daily_uplift)
        cps_daily_uplift_ref = c.decodeFlexDoubleOptional(.cps_daily_uplift_ref)
        days_left = try? c.decode(Int.self, forKey: .days_left)
        model = try? c.decode(String.self, forKey: .model)
        needed_quarters = try? c.decode([DashNeededQuarter].self, forKey: .needed_quarters)
        line_contributions = try? c.decode([DashLineContribution].self, forKey: .line_contributions)
    }
}

struct DashNeededQuarter: Decodable, Identifiable {
    let quarter: String?
    var value: Double
    let id: String
    enum CodingKeys: String, CodingKey { case quarter, value }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        quarter = try? c.decode(String.self, forKey: .quarter)
        value = c.decodeFlexDouble(.value)
        id = quarter ?? UUID().uuidString
    }
}

struct DashLineContribution: Decodable, Identifiable {
    let name: String?
    var share_pct: Double
    var needed_extra: Double
    let id: String
    enum CodingKeys: String, CodingKey { case name, share_pct, needed_extra }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        name = try? c.decode(String.self, forKey: .name)
        share_pct = c.decodeFlexDouble(.share_pct)
        needed_extra = c.decodeFlexDouble(.needed_extra)
        id = name ?? UUID().uuidString
    }
}

// AI 经营诊断（接 POST /ai/forecast-diagnosis）
struct ForecastDiagnosis: Decodable {
    let conclusion: String?
    let causes: [String]?
    let actions: [DiagnosisAction]?
    let generated_by: String?
    enum CodingKeys: String, CodingKey { case conclusion, causes, actions, generated_by }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        conclusion = try? c.decode(String.self, forKey: .conclusion)
        causes = try? c.decode([String].self, forKey: .causes)
        actions = try? c.decode([DiagnosisAction].self, forKey: .actions)
        generated_by = try? c.decode(String.self, forKey: .generated_by)
    }
}

struct DiagnosisAction: Decodable, Identifiable {
    let title: String?
    let description: String?
    let priority: String?
    let id: String
    enum CodingKeys: String, CodingKey { case title, description, priority }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        title = try? c.decode(String.self, forKey: .title)
        description = try? c.decode(String.self, forKey: .description)
        priority = try? c.decode(String.self, forKey: .priority)
        id = title ?? UUID().uuidString
    }
}

struct DashBasis: Decodable {
    var current_actual: Double
    var current_target: Double
    var applied_growth_pct: Double
    var time_progress_pct: Double
    let attainment_pct: Double?
    /// v1.37.0:qoq(默认) / cps_daily(日流速模型覆盖)
    let applied_model: String?
    /// v1.37.0:none / prev_year_actual(上年同季推导季节系数)
    let season_source: String?
    enum CodingKeys: String, CodingKey { case current_actual, current_target, applied_growth_pct, time_progress_pct, attainment_pct, applied_model, season_source }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        current_actual = c.decodeFlexDouble(.current_actual)
        current_target = c.decodeFlexDouble(.current_target)
        applied_growth_pct = c.decodeFlexDouble(.applied_growth_pct)
        time_progress_pct = c.decodeFlexDouble(.time_progress_pct)
        attainment_pct = try? c.decode(Double.self, forKey: .attainment_pct)
        applied_model = try? c.decode(String.self, forKey: .applied_model)
        season_source = try? c.decode(String.self, forKey: .season_source)
    }
}

struct DashHorizon: Decodable, Identifiable {
    let key: String?
    let label: String?
    let p25: Double?
    var p50: Double
    let p75: Double?
    let is_partial: Bool?
    let is_actual: Bool?
    let outcome_status: String?
    let confidence: String?
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    enum CodingKeys: String, CodingKey { case key, label, p25, p50, p75, confidence, is_partial, is_actual, outcome_status }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        key = try? c.decode(String.self, forKey: .key)
        label = try? c.decode(String.self, forKey: .label)
        p25 = c.decodeFiniteDoubleOptional(.p25)
        p50 = c.decodeFlexDouble(.p50)
        p75 = c.decodeFiniteDoubleOptional(.p75)
        is_partial = try? c.decode(Bool.self, forKey: .is_partial)
        is_actual = try? c.decode(Bool.self, forKey: .is_actual)
        outcome_status = try? c.decode(String.self, forKey: .outcome_status)
        confidence = try? c.decode(String.self, forKey: .confidence)
        id = key ?? UUID().uuidString
    }
}

struct DashCpsLinkage: Decodable {
    let as_of: String?
    var renewal_daily: Double
    var newsign_daily: Double
    let horizons: [DashHorizon]?
    enum CodingKeys: String, CodingKey { case as_of, renewal_daily, newsign_daily, horizons }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        as_of = try? c.decode(String.self, forKey: .as_of)
        renewal_daily = c.decodeFlexDouble(.renewal_daily)
        newsign_daily = c.decodeFlexDouble(.newsign_daily)
        horizons = try? c.decode([DashHorizon].self, forKey: .horizons)
    }
}

// 请求体（factors 为嵌套对象，用 Encodable 结构体）
struct DashFactors: Encodable {
    var scenario: String
    /// ⚠️ 必须可空。后端 normalizeFactors 把 null 当作「不覆盖，用历史 QoQ 增速」，
    /// 而 0 是「强制季度环比 = 0%」——两者结果差很远。
    /// Web 传的是 `growth === 0 ? null : growth`，iOS 早先无条件传 0，
    /// 等于滑块没动就已经把历史增长抹平，两端数字对不上。nil 时 Swift 会省略该键。
    var global_growth: Double?
    var season_factor: Double
    var event_pct: Double

    /// 驾驶舱速览用的默认因子：与 web `api.post('/dashboard/forecast', { factors: {} })` 等价。
    static let neutral = DashFactors(scenario: "neutral", global_growth: nil, season_factor: 1, event_pct: 0)
}
struct DashForecastBody: Encodable { let factors: DashFactors }
