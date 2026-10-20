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

/// 预测 v10 的展示口径（与 Web ForecastPage 的 STATE_TEXT / METHOD_TEXT / intervalText 同表同文案）。
/// 纯 Foundation，便于契约测试直接断言。
enum ForecastPresentation {
    static let lockedText = "目标已达成 · 预测继续更新"
    static let stateText: [String: String] = ["locked": "已达成", "pending_entry": "待录入", "insufficient": "数据不足"]
    static let stateTip: [String: String] = [
        "locked": "累计实际已达目标；预计收官与预测区间仍会随实际录入和情景调整更新",
        "pending_entry": "本季还没有录入，暂按先验；录入后自动更新",
        "insufficient": "本季观测不足两周，暂不给达成概率",
    ]
    static let methodText: [String: String] = ["target": "目标节奏", "pace": "流速", "prior": "先验混合", "manual": "手工", "actual": "实际"]

    /// 概率位上显示什么：已锁定 → 「目标已达成 · 预测继续更新」；没有概率 → 「—」
    static func probabilityText(_ band: DashAchieveBand?) -> String {
        guard let band else { return "—" }
        if band.isLocked { return lockedText }
        return "\(Int(band.prob_pct.rounded()))%"
    }

    /// 本季没有概率时给出原因（待录入 / 观测不足），已锁定时给锁定说明
    static func quarterNote(_ ind: DashIndicator) -> String? {
        if let band = ind.achievement?.current_quarter, band.isLocked { return "本季目标已达成 · 预测继续更新" }
        if let note = ind.achievement?.current_quarter_state {
            return note.reason ?? note.state.flatMap { stateTip[$0] }
        }
        return nil
    }

    /// 「80% 区间 a – b」；没有 p10/p90 时退回 50% 区间；都没有返回 nil
    static func intervalText(_ h: DashHorizon?, unit: String?) -> String? {
        guard let h else { return nil }
        if let lo = h.p10, let hi = h.p90 { return "80% 区间 \(DashPresentation.amount(lo, unit)) – \(DashPresentation.amount(hi, unit))" }
        if let lo = h.p25, let hi = h.p75 { return "50% 区间 \(DashPresentation.amount(lo, unit)) – \(DashPresentation.amount(hi, unit))" }
        return nil
    }

    /// 方法与数据新鲜度：「流速 · 数据截至 2026-11-15 · 3 天未更新」
    static func methodLine(_ b: DashBasis?) -> String? {
        guard let b else { return nil }
        var parts: [String] = []
        if let m = b.method_label ?? b.method.flatMap({ methodText[$0] }) { parts.append("方法 \(m)") }
        if let asOf = b.data_as_of { parts.append("数据截至 \(asOf)") }
        if let days = b.stale_days, days >= 7 { parts.append("\(days) 天未更新") }
        if b.insufficient_data == true { parts.append("观测不足") }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// 断更（≥7 天未更新）才单独提示，与 Web 同阈值
    static func isStale(_ b: DashBasis?) -> Bool { (b?.stale_days ?? 0) >= 7 && b?.data_as_of != nil }

    static func intervalSourceText(_ source: String?) -> String? {
        switch source {
        case "empirical": return "区间来自历史回放残差"
        case "fallback": return "区间为经验常数（回放样本不足）"
        default: return nil
        }
    }

    /// 「Q3 回测：误差 3.6%，区间覆盖 52%」
    static func backtestLine(_ bt: DashBacktest?) -> String? {
        guard let bt, let mape = bt.mape_pct else { return nil }
        var s = "\(bt.quarter.map { "\($0) " } ?? "")回测：误差 \(String(format: "%.1f", mape))%"
        if let c = bt.cover50_pct { s += "，区间覆盖 \(Int(c.rounded()))%" }
        if let n = bt.samples { s += "（\(n) 个样本）" }
        return s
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
    /// v10：模型版本与区间来源（empirical 回放残差 / fallback 经验常数）
    let model: DashModelInfo?
    /// 季初两周的口径切换说明
    let quarter_switch_note: String?
    enum CodingKeys: String, CodingKey { case as_of, current_quarter, quarter_time_progress_pct, year_time_progress_pct, indicators, dept_groups, cps_linkage, model, quarter_switch }
    private struct QuarterSwitch: Decodable { let note: String? }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        as_of = try? c.decode(String.self, forKey: .as_of)
        current_quarter = try? c.decode(String.self, forKey: .current_quarter)
        quarter_time_progress_pct = c.decodeFlexDouble(.quarter_time_progress_pct)
        year_time_progress_pct = c.decodeFlexDouble(.year_time_progress_pct)
        indicators = try? c.decode([DashIndicator].self, forKey: .indicators)
        dept_groups = try? c.decode([DashDeptGroup].self, forKey: .dept_groups)
        cps_linkage = try? c.decode(DashCpsLinkage.self, forKey: .cps_linkage)
        model = try? c.decode(DashModelInfo.self, forKey: .model)
        quarter_switch_note = (try? c.decode(QuarterSwitch.self, forKey: .quarter_switch))?.note
    }
}

struct DashModelInfo: Decodable {
    let version: String?
    let interval_source: String?
    let backtest_as_of: String?
}

struct DashQuarterPoint: Decodable, Identifiable {
    let quarter: String?
    var value: Double
    /// 置信区间上下沿。已完成季度后端返回 null（实际值没有区间），所以是可选。
    let p25: Double?
    let p75: Double?
    /// v10：80% 区间
    let p10: Double?
    let p90: Double?
    var target: Double
    let is_actual: Bool?
    let is_current: Bool?
    /// 上季补录中：这个季度的值是外推的，不是最终实际
    let backfill_pending: Bool?
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    enum CodingKeys: String, CodingKey { case quarter, value, p25, p75, p10, p90, target, is_actual, is_current, backfill_pending }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        quarter = try? c.decode(String.self, forKey: .quarter)
        value = c.decodeFlexDouble(.value)
        p25 = c.decodeFlexDoubleOptional(.p25)
        p75 = c.decodeFlexDoubleOptional(.p75)
        p10 = c.decodeFiniteDoubleOptional(.p10)
        p90 = c.decodeFiniteDoubleOptional(.p90)
        target = c.decodeFlexDouble(.target)
        is_actual = try? c.decode(Bool.self, forKey: .is_actual)
        is_current = try? c.decode(Bool.self, forKey: .is_current)
        backfill_pending = try? c.decode(Bool.self, forKey: .backfill_pending)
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
    /// locked 仅标记累计实际已达目标；收官预测和区间继续更新（后端达成概率为 100）。
    let state: String?
    /// 全年：已确认的累计实际
    let actual_ytd: Double?
    var isLocked: Bool { state == "locked" }
    enum CodingKeys: String, CodingKey { case target, prob_pct, gap, state, actual_ytd }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        target = c.decodeFlexDouble(.target)
        prob_pct = c.decodeFlexDouble(.prob_pct)
        gap = c.decodeFlexDouble(.gap)
        state = try? c.decode(String.self, forKey: .state)
        actual_ytd = c.decodeFiniteDoubleOptional(.actual_ytd)
    }
}

/// v10：本季概率为空时的原因（待录入 / 观测不足）。后端把 current_quarter 置 null，原因放这里。
struct DashQuarterStateNote: Decodable {
    let state: String?
    let target: Double?
    let reason: String?
    enum CodingKeys: String, CodingKey { case state, target, reason }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        state = try? c.decode(String.self, forKey: .state)
        target = c.decodeFiniteDoubleOptional(.target)
        reason = try? c.decode(String.self, forKey: .reason)
    }
}

struct DashAchievement: Decodable {
    let current_quarter: DashAchieveBand?
    let current_quarter_state: DashQuarterStateNote?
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
    /// v10：本季回测摘要（按当时录入逐日重算，与最终实际对账）
    let backtest: DashBacktest?
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    enum CodingKeys: String, CodingKey { case name, unit, basis, horizons, quarter_projection, achievement, path_to_target, annual_outcome, backtest }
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
        backtest = try? c.decode(DashBacktest.self, forKey: .backtest)
        id = name ?? UUID().uuidString
    }

    /// 某个周期的 horizon（按 key 找，不按下标）
    func horizon(_ key: String) -> DashHorizon? { (horizons ?? []).first { $0.key == key } }
    /// 回测：优先指标级完整摘要，退回 basis 里的精简版
    var backtestSummary: DashBacktest? { backtest ?? basis?.backtest }
}

/// 回测摘要：MAPE（越小越准）、样本数、所属季度、50% 区间覆盖率
struct DashBacktest: Decodable {
    let mape_pct: Double?
    let samples: Int?
    let quarter: String?
    let cover50_pct: Double?
    enum CodingKeys: String, CodingKey { case mape_pct, samples, quarter, cover50_pct }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        mape_pct = c.decodeFiniteDoubleOptional(.mape_pct)
        samples = c.decodeFiniteDoubleOptional(.samples).map { Int($0) }
        quarter = try? c.decode(String.self, forKey: .quarter)
        cover50_pct = c.decodeFiniteDoubleOptional(.cover50_pct)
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
    /// v10：false = 剩余季度怎么涨都追不回（解不出所需环比）；nil = 已是最后一季
    let feasible: Bool?
    /// v10：全年已锁定（已达成），路径不再有意义
    let locked: Bool?
    enum CodingKeys: String, CodingKey {
        case year_target, projected_total, gap, required_qoq_pct, applied_qoq_pct,
             required_current_quarter, required_daily_uplift, cps_daily_uplift_ref,
             days_left, model, needed_quarters, line_contributions, feasible, locked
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
        feasible = try? c.decode(Bool.self, forKey: .feasible)
        locked = try? c.decode(Bool.self, forKey: .locked)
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
    // ── v10 ──
    /// 本季实际最后一次变化的业务日（yyyy-MM-dd）
    let data_as_of: String?
    /// 距 data_as_of 的天数（季度已结束或无观测时为 null）
    let stale_days: Int?
    let insufficient_data: Bool?
    /// empirical（回放残差）/ fallback（经验常数）
    let interval_source: String?
    /// target / pace / prior / manual / actual
    let method: String?
    let method_label: String?
    /// locked / pending_entry / insufficient / normal
    let quarter_state: String?
    let year_state: String?
    let backtest: DashBacktest?
    /// 上季补录中：{quarter, recorded, projected, as_of}
    let backfill: DashBackfill?
    enum CodingKeys: String, CodingKey {
        case current_actual, current_target, applied_growth_pct, time_progress_pct, attainment_pct, applied_model, season_source
        case data_as_of, stale_days, insufficient_data, interval_source, method, method_label, quarter_state, year_state, backtest, backfill
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        current_actual = c.decodeFlexDouble(.current_actual)
        current_target = c.decodeFlexDouble(.current_target)
        applied_growth_pct = c.decodeFlexDouble(.applied_growth_pct)
        time_progress_pct = c.decodeFlexDouble(.time_progress_pct)
        attainment_pct = c.decodeFiniteDoubleOptional(.attainment_pct)
        applied_model = try? c.decode(String.self, forKey: .applied_model)
        season_source = try? c.decode(String.self, forKey: .season_source)
        data_as_of = try? c.decode(String.self, forKey: .data_as_of)
        stale_days = c.decodeFiniteDoubleOptional(.stale_days).map { Int($0) }
        insufficient_data = try? c.decode(Bool.self, forKey: .insufficient_data)
        interval_source = try? c.decode(String.self, forKey: .interval_source)
        method = try? c.decode(String.self, forKey: .method)
        method_label = try? c.decode(String.self, forKey: .method_label)
        quarter_state = try? c.decode(String.self, forKey: .quarter_state)
        year_state = try? c.decode(String.self, forKey: .year_state)
        backtest = try? c.decode(DashBacktest.self, forKey: .backtest)
        backfill = try? c.decode(DashBackfill.self, forKey: .backfill)
    }
}

struct DashBackfill: Decodable {
    let quarter: String?
    let recorded: Double?
    let projected: Double?
    let as_of: String?
    enum CodingKeys: String, CodingKey { case quarter, recorded, projected, as_of }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        quarter = try? c.decode(String.self, forKey: .quarter)
        recorded = c.decodeFiniteDoubleOptional(.recorded)
        projected = c.decodeFiniteDoubleOptional(.projected)
        as_of = try? c.decode(String.self, forKey: .as_of)
    }
}

struct DashHorizon: Decodable, Identifiable {
    let key: String?
    let label: String?
    let p25: Double?
    var p50: Double
    let p75: Double?
    /// v10：80% 区间
    let p10: Double?
    let p90: Double?
    let is_partial: Bool?
    let is_actual: Bool?
    let outcome_status: String?
    let confidence: String?
    /// v10：locked / pending_entry / insufficient / normal
    let state: String?
    let method: String?
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    var isLocked: Bool { state == "locked" }
    enum CodingKeys: String, CodingKey { case key, label, p25, p50, p75, p10, p90, confidence, is_partial, is_actual, outcome_status, state, method }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        key = try? c.decode(String.self, forKey: .key)
        label = try? c.decode(String.self, forKey: .label)
        p25 = c.decodeFiniteDoubleOptional(.p25)
        p50 = c.decodeFlexDouble(.p50)
        p75 = c.decodeFiniteDoubleOptional(.p75)
        p10 = c.decodeFiniteDoubleOptional(.p10)
        p90 = c.decodeFiniteDoubleOptional(.p90)
        state = try? c.decode(String.self, forKey: .state)
        method = try? c.decode(String.self, forKey: .method)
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
