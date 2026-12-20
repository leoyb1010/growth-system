import Foundation

// ============================================================================
// CPS 作战室（v1.110.0）+ 异动哨兵 + 预警中心 + 日报明细 模型
// 字段逐一对齐 backend/src/controllers/cpsWarRoomController.js、
// cpsSentinelService.js 与 cpsController.js。
// ============================================================================

struct CpsWarRoomData: Decodable {
    let brief: CpsWarRoomBrief?
    let kpis: CpsWarRoomKpis?
    let coverage: [CpsCoverageItem]?
    let scenarios: [CpsWarRoomScenario]?
    let unit_economics: CpsUnitEconomics?
    let problems: [CpsWarRoomInsight]?
    let opportunities: [CpsWarRoomInsight]?
    let questions: [CpsWarRoomInsight]?
    let actions: [CpsWarRoomAction]?
    let can_admin: Bool?
    let can_see_sensitive: Bool?

    enum CodingKeys: String, CodingKey {
        case brief, kpis, coverage, scenarios, unit_economics, problems, opportunities, questions, actions, can_admin, can_see_sensitive
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        brief = try? c.decode(CpsWarRoomBrief.self, forKey: .brief)
        kpis = try? c.decode(CpsWarRoomKpis.self, forKey: .kpis)
        coverage = (try? c.decode(LossyArray<CpsCoverageItem>.self, forKey: .coverage))?.items
        scenarios = (try? c.decode(LossyArray<CpsWarRoomScenario>.self, forKey: .scenarios))?.items
        unit_economics = try? c.decode(CpsUnitEconomics.self, forKey: .unit_economics)
        problems = (try? c.decode(LossyArray<CpsWarRoomInsight>.self, forKey: .problems))?.items
        opportunities = (try? c.decode(LossyArray<CpsWarRoomInsight>.self, forKey: .opportunities))?.items
        questions = (try? c.decode(LossyArray<CpsWarRoomInsight>.self, forKey: .questions))?.items
        actions = (try? c.decode(LossyArray<CpsWarRoomAction>.self, forKey: .actions))?.items
        can_admin = try? c.decode(Bool.self, forKey: .can_admin)
        can_see_sensitive = try? c.decode(Bool.self, forKey: .can_see_sensitive)
    }
}

struct CpsWarRoomBrief: Decodable {
    let brief_date: String?
    let mode: String?
    let ai_error: String?
    let headline: String?
    let body: String?
    let model_version: String?
    let generated_at: String?
}

struct CpsWarRoomKpis: Decodable {
    struct QuarterBand: Decodable {
        let label: String?
        let p25: Double?
        let p50: Double?
        let p75: Double?
        let realized_pct: Double?
        enum CodingKeys: String, CodingKey { case label, p25, p50, p75, realized_pct }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            label = try? c.decode(String.self, forKey: .label)
            p25 = c.decodeFiniteDoubleOptional(.p25)
            p50 = c.decodeFiniteDoubleOptional(.p50)
            p75 = c.decodeFiniteDoubleOptional(.p75)
            realized_pct = c.decodeFiniteDoubleOptional(.realized_pct)
        }
    }
    let actual_amount: Double?
    let actual_amount_vs_7d_pct: Double?
    let new_sign: Double?
    let new_sign_vs_7d_pct: Double?
    let new_sign_prev7_avg: Double?
    let terminate: Double?
    let terminate_per_new_pct: Double?
    let quarter: QuarterBand?

    enum CodingKeys: String, CodingKey {
        case actual_amount, actual_amount_vs_7d_pct, new_sign, new_sign_vs_7d_pct, new_sign_prev7_avg
        case terminate, terminate_per_new_pct, quarter
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        actual_amount = c.decodeFiniteDoubleOptional(.actual_amount)
        actual_amount_vs_7d_pct = c.decodeFiniteDoubleOptional(.actual_amount_vs_7d_pct)
        new_sign = c.decodeFiniteDoubleOptional(.new_sign)
        new_sign_vs_7d_pct = c.decodeFiniteDoubleOptional(.new_sign_vs_7d_pct)
        new_sign_prev7_avg = c.decodeFiniteDoubleOptional(.new_sign_prev7_avg)
        terminate = c.decodeFiniteDoubleOptional(.terminate)
        terminate_per_new_pct = c.decodeFiniteDoubleOptional(.terminate_per_new_pct)
        quarter = try? c.decode(QuarterBand.self, forKey: .quarter)
    }
}

struct CpsCoverageItem: Decodable, Identifiable {
    let name: String?
    let coverage_pct: Double?
    let effect: String?
    let id: String
    enum CodingKeys: String, CodingKey { case name, coverage_pct, effect }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        name = try? c.decode(String.self, forKey: .name)
        coverage_pct = c.decodeFiniteDoubleOptional(.coverage_pct)
        effect = try? c.decode(String.self, forKey: .effect)
        id = name ?? UUID().uuidString
    }
}

struct CpsWarRoomInsight: Decodable, Identifiable {
    let id: Int
    let insight_type: String?
    let priority: String?
    let title: String
    let evidence: String?
    let impact_amount: Double?
    let impact_month: String?
    let impact_basis: String?
    let suggested_action: String?
    let status: String?
    let source: String?
    let seen_days: Int?

    enum CodingKeys: String, CodingKey {
        case id, insight_type, priority, title, evidence, impact_amount, impact_month, impact_basis
        case suggested_action, status, source, seen_days
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        insight_type = try? c.decode(String.self, forKey: .insight_type)
        priority = try? c.decode(String.self, forKey: .priority)
        title = (try? c.decode(String.self, forKey: .title)) ?? "未命名洞察"
        evidence = try? c.decode(String.self, forKey: .evidence)
        impact_amount = c.decodeFiniteDoubleOptional(.impact_amount)
        impact_month = try? c.decode(String.self, forKey: .impact_month)
        impact_basis = try? c.decode(String.self, forKey: .impact_basis)
        suggested_action = try? c.decode(String.self, forKey: .suggested_action)
        status = try? c.decode(String.self, forKey: .status)
        source = try? c.decode(String.self, forKey: .source)
        seen_days = c.decodeBoundedIntOptional(forKey: .seen_days)
    }
}

struct CpsWarRoomScenario: Decodable, Identifiable {
    let ref: String
    let label: String
    let target_month: String?
    let base: Double?
    let value: Double?
    let delta: Double?
    let basis: String?
    var id: String { ref }
    enum CodingKeys: String, CodingKey { case ref, label, target_month, base, value, delta, basis }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        ref = (try? c.decode(String.self, forKey: .ref)) ?? UUID().uuidString
        label = (try? c.decode(String.self, forKey: .label)) ?? "情景"
        target_month = try? c.decode(String.self, forKey: .target_month)
        base = c.decodeFiniteDoubleOptional(.base)
        value = c.decodeFiniteDoubleOptional(.value)
        delta = c.decodeFiniteDoubleOptional(.delta)
        basis = try? c.decode(String.self, forKey: .basis)
    }
}

struct CpsWarRoomScenarioResult: Decodable {
    struct Target: Decodable {
        let month: String?
        let base: Double?
        let scenario: Double?
        let delta: Double?
        enum CodingKeys: String, CodingKey { case month, base, scenario, delta }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            month = try? c.decode(String.self, forKey: .month)
            base = c.decodeFiniteDoubleOptional(.base)
            scenario = c.decodeFiniteDoubleOptional(.scenario)
            delta = c.decodeFiniteDoubleOptional(.delta)
        }
    }
    let ok: Bool?
    let reason: String?
    let target: Target?
    let basis: String?
}

struct CpsUnitEconomics: Decodable {
    let ok: Bool?
    let ltv_gross: Double?
    let ltv_net: Double?
    let channel_value: Double?
    let our_value: Double?
    let share_masked: Bool?
    let formula: String?
    let share_note: String?
    let after_sale_source: String?
    enum CodingKeys: String, CodingKey {
        case ok, ltv_gross, ltv_net, channel_value, our_value, share_masked, formula, share_note, after_sale_source
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        ok = try? c.decode(Bool.self, forKey: .ok)
        ltv_gross = c.decodeFiniteDoubleOptional(.ltv_gross)
        ltv_net = c.decodeFiniteDoubleOptional(.ltv_net)
        channel_value = c.decodeFiniteDoubleOptional(.channel_value)
        our_value = c.decodeFiniteDoubleOptional(.our_value)
        share_masked = try? c.decode(Bool.self, forKey: .share_masked)
        formula = try? c.decode(String.self, forKey: .formula)
        share_note = try? c.decode(String.self, forKey: .share_note)
        after_sale_source = try? c.decode(String.self, forKey: .after_sale_source)
    }
}

struct CpsWarRoomAction: Decodable, Identifiable {
    let id: Int
    let title: String
    let owner_name: String?
    let status: String
    let expected_impact: Double?
    let expected_impact_note: String?
    let review_date: String?
    let review_conclusion: String?
    enum CodingKeys: String, CodingKey {
        case id, title, owner_name, status, expected_impact, expected_impact_note, review_date, review_conclusion
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        title = (try? c.decode(String.self, forKey: .title)) ?? "未命名事项"
        owner_name = try? c.decode(String.self, forKey: .owner_name)
        status = (try? c.decode(String.self, forKey: .status)) ?? "open"
        expected_impact = c.decodeFiniteDoubleOptional(.expected_impact)
        expected_impact_note = try? c.decode(String.self, forKey: .expected_impact_note)
        review_date = try? c.decode(String.self, forKey: .review_date)
        review_conclusion = try? c.decode(String.self, forKey: .review_conclusion)
    }
}

struct CpsFeedParseResult: Decodable {
    let mode: String?
    let ai_error: String?
    let dropped_quotes: [String]?
    let draft: CpsFeedDraft
}

struct CpsFeedDraft: Codable {
    struct Magnitude: Codable { let text: String? }
    var title: String
    var intel_type: String
    var impact_level: String
    var channel_id: Int?
    var pay_channel_id: Int?
    var product_id: Int?
    var effective_date: String?
    var time_quote: String?
    var magnitude: Magnitude?
    var confidence: String?
    var confidence_reason: String?
    var content: String?
    var source_url: String?

    enum CodingKeys: String, CodingKey {
        case title, intel_type, impact_level, channel_id, pay_channel_id, product_id
        case effective_date, time_quote, magnitude, confidence, confidence_reason, content, source_url
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        title = (try? c.decode(String.self, forKey: .title)) ?? ""
        intel_type = (try? c.decode(String.self, forKey: .intel_type)) ?? "industry"
        impact_level = (try? c.decode(String.self, forKey: .impact_level)) ?? "medium"
        channel_id = c.decodeBoundedIntOptional(forKey: .channel_id)
        pay_channel_id = c.decodeBoundedIntOptional(forKey: .pay_channel_id)
        product_id = c.decodeBoundedIntOptional(forKey: .product_id)
        effective_date = try? c.decode(String.self, forKey: .effective_date)
        time_quote = try? c.decode(String.self, forKey: .time_quote)
        magnitude = try? c.decode(Magnitude.self, forKey: .magnitude)
        confidence = try? c.decode(String.self, forKey: .confidence)
        confidence_reason = try? c.decode(String.self, forKey: .confidence_reason)
        content = try? c.decode(String.self, forKey: .content)
        source_url = try? c.decode(String.self, forKey: .source_url)
    }
}

struct CpsResearchMeta: Decodable {
    let channels: [CpsDictItem]?
    let products: [CpsDictItem]?
    let pay_channels: [CpsDictItem]?
    let can_write: Bool?
    let can_see_sensitive: Bool?
}

struct CpsWarRoomRunResult: Decodable {
    let mode: String?
    let items: Int?
    let date: String?
}

// MARK: - CPS 异动哨兵（/cps/sentinel）

struct CpsSentinelData: Decodable {
    let date: String?
    let baseline_days: Int?
    let no_data: Bool?
    let last_data_date: String?
    let anomalies: [CpsSentinelAnomaly]?
    let stale_channels: [CpsStaleChannel]?
    let blank_fields: [CpsBlankField]?
    let redline: CpsRedlineData?
    let upcoming_intel: [CpsUpcomingIntel]?
    let report_text: String?

    enum CodingKeys: String, CodingKey {
        case date, baseline_days, no_data, last_data_date, anomalies, stale_channels, blank_fields, redline, upcoming_intel, report_text
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        date = try? c.decode(String.self, forKey: .date)
        baseline_days = c.decodeBoundedIntOptional(forKey: .baseline_days)
        no_data = try? c.decode(Bool.self, forKey: .no_data)
        last_data_date = try? c.decode(String.self, forKey: .last_data_date)
        anomalies = (try? c.decode(LossyArray<CpsSentinelAnomaly>.self, forKey: .anomalies))?.items
        stale_channels = (try? c.decode(LossyArray<CpsStaleChannel>.self, forKey: .stale_channels))?.items
        blank_fields = (try? c.decode(LossyArray<CpsBlankField>.self, forKey: .blank_fields))?.items
        redline = try? c.decode(CpsRedlineData.self, forKey: .redline)
        upcoming_intel = (try? c.decode(LossyArray<CpsUpcomingIntel>.self, forKey: .upcoming_intel))?.items
        report_text = try? c.decode(String.self, forKey: .report_text)
    }
}

struct CpsSentinelAnomaly: Decodable, Identifiable {
    struct Attribution: Decodable, Identifiable {
        let name: String
        let delta: Double
        let share_pct: Int?
        var id: String { name }
        enum CodingKeys: String, CodingKey { case name, delta, share_pct }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            name = (try? c.decode(String.self, forKey: .name)) ?? "—"
            delta = c.decodeFlexDouble(.delta)
            share_pct = c.decodeBoundedIntOptional(forKey: .share_pct)
        }
    }
    let scope: String
    let kind: String?
    let channel_id: Int?
    let product_id: Int?
    let metric: String
    let metric_label: String
    let value: Double?
    let baseline: Double?
    let pct_change: Double?
    let shift_pp: Double?
    let persist_days: Int?
    let since: String?
    let direction: String?
    let is_bad: Bool
    let by_channel: [Attribution]?
    let by_product: [Attribution]?
    let id: String

    var scopeType: String {
        if channel_id != nil { return "channel" }
        if product_id != nil { return "product" }
        return "all"
    }
    var isAmountMetric: Bool { metric.hasSuffix("_amount") }

    enum CodingKeys: String, CodingKey {
        case scope, kind, channel_id, product_id, metric, metric_label, value, baseline
        case pct_change, shift_pp, persist_days, since, direction, is_bad, by_channel, by_product
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        scope = (try? c.decode(String.self, forKey: .scope)) ?? "整体"
        kind = try? c.decode(String.self, forKey: .kind)
        channel_id = c.decodeBoundedIntOptional(forKey: .channel_id)
        product_id = c.decodeBoundedIntOptional(forKey: .product_id)
        metric = (try? c.decode(String.self, forKey: .metric)) ?? ""
        metric_label = (try? c.decode(String.self, forKey: .metric_label)) ?? metric
        value = c.decodeFiniteDoubleOptional(.value)
        baseline = c.decodeFiniteDoubleOptional(.baseline)
        pct_change = c.decodeFiniteDoubleOptional(.pct_change)
        shift_pp = c.decodeFiniteDoubleOptional(.shift_pp)
        persist_days = c.decodeBoundedIntOptional(forKey: .persist_days)
        since = try? c.decode(String.self, forKey: .since)
        direction = try? c.decode(String.self, forKey: .direction)
        is_bad = (try? c.decode(Bool.self, forKey: .is_bad)) ?? true
        by_channel = (try? c.decode(LossyArray<Attribution>.self, forKey: .by_channel))?.items
        by_product = (try? c.decode(LossyArray<Attribution>.self, forKey: .by_product))?.items
        id = "\(scope)|\(metric)|\(kind ?? "spike")|\(since ?? "")"
    }
}

struct CpsStaleChannel: Decodable, Identifiable {
    let channel: String
    let last_date: String?
    let days: Int?
    var id: String { channel }
    enum CodingKeys: String, CodingKey { case channel, last_date, days }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        channel = (try? c.decode(String.self, forKey: .channel)) ?? "未知渠道"
        last_date = try? c.decode(String.self, forKey: .last_date)
        days = c.decodeBoundedIntOptional(forKey: .days)
    }
}

struct CpsBlankField: Decodable, Identifiable {
    let metric: String
    let metric_label: String
    let days: Int?
    var id: String { metric }
    enum CodingKeys: String, CodingKey { case metric, metric_label, days }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        metric = (try? c.decode(String.self, forKey: .metric)) ?? UUID().uuidString
        metric_label = (try? c.decode(String.self, forKey: .metric_label)) ?? metric
        days = c.decodeBoundedIntOptional(forKey: .days)
    }
}

struct CpsRedlineData: Decodable {
    struct Summary: Decodable {
        let total: Int?
        let over: Int?
        let near: Int?
    }
    struct Channel: Decodable, Identifiable {
        struct Contributor: Decodable, Identifiable {
            let name: String
            let complaints: Int
            var id: String { name }
            enum CodingKeys: String, CodingKey { case name, complaints }
            init(from d: Decoder) throws {
                let c = try d.container(keyedBy: CodingKeys.self)
                name = (try? c.decode(String.self, forKey: .name)) ?? "—"
                complaints = c.decodeFlexInt(.complaints)
            }
        }
        let pay_channel_id: Int
        let pay_channel: String
        let status: String
        let rolling_rate_bp: Double?
        let redline_bp: Double?
        let days_to_redline: Int?
        let basis_note: String?
        let window_complaints: Int?
        let redline_action: String?
        let top_contributors: [Contributor]?
        var id: Int { pay_channel_id }
        enum CodingKeys: String, CodingKey {
            case pay_channel_id, pay_channel, status, rolling_rate_bp, redline_bp, days_to_redline
            case basis_note, window_complaints, redline_action, top_contributors
        }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            pay_channel_id = c.decodeFlexInt(.pay_channel_id)
            pay_channel = (try? c.decode(String.self, forKey: .pay_channel)) ?? "支付通道"
            status = (try? c.decode(String.self, forKey: .status)) ?? "unknown"
            rolling_rate_bp = c.decodeFiniteDoubleOptional(.rolling_rate_bp)
            redline_bp = c.decodeFiniteDoubleOptional(.redline_bp)
            days_to_redline = c.decodeBoundedIntOptional(forKey: .days_to_redline)
            basis_note = try? c.decode(String.self, forKey: .basis_note)
            window_complaints = c.decodeBoundedIntOptional(forKey: .window_complaints)
            redline_action = try? c.decode(String.self, forKey: .redline_action)
            top_contributors = (try? c.decode(LossyArray<Contributor>.self, forKey: .top_contributors))?.items
        }
    }
    let rolling_days: Int?
    let summary: Summary?
    let channels: [Channel]?
}

struct CpsUpcomingIntel: Decodable, Identifiable {
    let id: Int
    let title: String
    let type_label: String?
    let effective_date: String?
    let days_left: Int
    let impact_level: String?
    enum CodingKeys: String, CodingKey { case id, title, type_label, effective_date, days_left, impact_level }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        title = (try? c.decode(String.self, forKey: .title)) ?? "情报"
        type_label = try? c.decode(String.self, forKey: .type_label)
        effective_date = try? c.decode(String.self, forKey: .effective_date)
        days_left = c.decodeFlexInt(.days_left)
        impact_level = try? c.decode(String.self, forKey: .impact_level)
    }
}

// MARK: - CPS 预警与日报明细

struct CpsAlertItem: Decodable, Identifiable {
    struct RefName: Decodable { let name: String? }
    let id: Int
    let level: String?
    let title: String
    let message: String?
    let suggestion: String?
    let stat_date: String?
    let metric: String?
    let threshold_value: Double?
    let metric_value: Double?
    let status: String
    let channel: RefName?
    let product: RefName?
    /// 兼容旧名，统一读取后端 CpsAlertEvent.metric_value
    var current_value: Double? { metric_value }
    enum CodingKeys: String, CodingKey {
        case id, level, title, message, suggestion, stat_date, metric, threshold_value, metric_value, current_value, status, channel, product
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        level = try? c.decode(String.self, forKey: .level)
        let rawTitle = try? c.decode(String.self, forKey: .title)
        message = try? c.decode(String.self, forKey: .message)
        suggestion = try? c.decode(String.self, forKey: .suggestion)
        title = (rawTitle?.isEmpty == false ? rawTitle : nil) ?? (message?.isEmpty == false ? message : nil) ?? "CPS 预警"
        stat_date = try? c.decode(String.self, forKey: .stat_date)
        metric = try? c.decode(String.self, forKey: .metric)
        threshold_value = c.decodeFiniteDoubleOptional(.threshold_value)
        metric_value = c.decodeFiniteDoubleOptional(.metric_value) ?? c.decodeFiniteDoubleOptional(.current_value)
        status = (try? c.decode(String.self, forKey: .status)) ?? "open"
        channel = try? c.decode(RefName.self, forKey: .channel)
        product = try? c.decode(RefName.self, forKey: .product)
    }
    var isRateMetric: Bool {
        ["new_refund_rate", "renewal_refund_rate", "after_sale_refund_rate", "new_terminate_rate"].contains(metric ?? "")
    }
    var thresholdText: String {
        guard let v = threshold_value else { return "—" }
        return isRateMetric ? Ratio.pctText(v) : Fmt.decimal(v, digits: 1)
    }
}

struct CpsAlertCheckResult: Decodable {
    let date: String?
    let events_count: Int?
}

struct CpsMetricsPage: Decodable {
    let rows: [CpsMetricRow]
    let total: Int?
    enum CodingKeys: String, CodingKey { case rows, total }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        rows = (try? c.decode(LossyArray<CpsMetricRow>.self, forKey: .rows))?.items ?? []
        total = c.decodeBoundedIntOptional(forKey: .total)
    }
}

struct CpsMetricRow: Decodable, Identifiable {
    struct RefName: Decodable { let id: Int?; let name: String?; let code: String?; let unit_price: Double?
        enum CodingKeys: String, CodingKey { case id, name, code, unit_price }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            id = c.decodeBoundedIntOptional(forKey: .id)
            name = try? c.decode(String.self, forKey: .name)
            code = try? c.decode(String.self, forKey: .code)
            unit_price = c.decodeFlexDoubleOptional(.unit_price)
        }
    }
    let id: Int
    let stat_date: String
    let channel_id: Int?
    let product_id: Int?
    let channel: RefName?
    let product: RefName?
    let channel_name: String?
    let product_name: String?
    let unit_price: Double?
    let new_sign_count: Int
    let new_sign_amount: Double?
    let new_terminate_count: Int
    let new_terminate_rate: Double?
    let new_refund_count: Int
    let new_refund_amount: Double?
    let new_refund_rate: Double?
    let renewal_count: Int
    let renewal_amount: Double?
    let renewal_refund_count: Int
    let renewal_refund_amount: Double?
    let renewal_refund_rate: Double?
    let after_sale_refund_count: Int
    let after_sale_refund_rate: Double?
    let complaint_count: Int
    let complaint_rate: Double?
    let effective_count: Int
    let effective_amount: Double?
    let actual_count: Int
    let actual_amount: Double?
    let version: Int?
    let source: String?
    let status: String?
    let remark: String?
    let uploader_name: String?
    let pay_channel_id: Int?
    let spend_amount: Double?
    let boost_order_count: Int?
    let boost_cost: Double?

    var displayChannel: String { channel?.name ?? channel_name ?? "—" }
    var displayProduct: String { product?.name ?? product_name ?? "—" }
    var isHighNewRefund: Bool { (new_refund_rate ?? 0) >= 0.25 }

    enum CodingKeys: String, CodingKey {
        case id, stat_date, channel_id, product_id, channel, product, channel_name, product_name, unit_price
        case new_sign_count, new_sign_amount, new_terminate_count, new_terminate_rate
        case new_refund_count, new_refund_amount, new_refund_rate
        case renewal_count, renewal_amount, renewal_refund_count, renewal_refund_amount, renewal_refund_rate
        case after_sale_refund_count, after_sale_refund_rate, complaint_count, complaint_rate
        case effective_count, effective_amount, actual_count, actual_amount
        case version, source, status, remark, uploader_name
        case pay_channel_id, spend_amount, boost_order_count, boost_cost
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        stat_date = (try? c.decode(String.self, forKey: .stat_date)) ?? "—"
        channel_id = c.decodeBoundedIntOptional(forKey: .channel_id)
        product_id = c.decodeBoundedIntOptional(forKey: .product_id)
        channel = try? c.decode(RefName.self, forKey: .channel)
        product = try? c.decode(RefName.self, forKey: .product)
        channel_name = try? c.decode(String.self, forKey: .channel_name)
        product_name = try? c.decode(String.self, forKey: .product_name)
        unit_price = c.decodeFlexDoubleOptional(.unit_price)
        new_sign_count = c.decodeFlexInt(.new_sign_count)
        new_sign_amount = c.decodeFlexDoubleOptional(.new_sign_amount)
        new_terminate_count = c.decodeFlexInt(.new_terminate_count)
        new_terminate_rate = c.decodeFiniteDoubleOptional(.new_terminate_rate)
        new_refund_count = c.decodeFlexInt(.new_refund_count)
        new_refund_amount = c.decodeFlexDoubleOptional(.new_refund_amount)
        new_refund_rate = c.decodeFiniteDoubleOptional(.new_refund_rate)
        renewal_count = c.decodeFlexInt(.renewal_count)
        renewal_amount = c.decodeFlexDoubleOptional(.renewal_amount)
        renewal_refund_count = c.decodeFlexInt(.renewal_refund_count)
        renewal_refund_amount = c.decodeFlexDoubleOptional(.renewal_refund_amount)
        renewal_refund_rate = c.decodeFiniteDoubleOptional(.renewal_refund_rate)
        after_sale_refund_count = c.decodeFlexInt(.after_sale_refund_count)
        after_sale_refund_rate = c.decodeFiniteDoubleOptional(.after_sale_refund_rate)
        complaint_count = c.decodeFlexInt(.complaint_count)
        complaint_rate = c.decodeFiniteDoubleOptional(.complaint_rate)
        effective_count = c.decodeFlexInt(.effective_count)
        effective_amount = c.decodeFlexDoubleOptional(.effective_amount)
        actual_count = c.decodeFlexInt(.actual_count)
        actual_amount = c.decodeFlexDoubleOptional(.actual_amount)
        version = c.decodeBoundedIntOptional(forKey: .version).flatMap { value in
            value > 0 && c.decodeFiniteDoubleOptional(.version) == Double(value) ? value : nil
        }
        source = try? c.decode(String.self, forKey: .source)
        status = try? c.decode(String.self, forKey: .status)
        remark = try? c.decode(String.self, forKey: .remark)
        uploader_name = try? c.decode(String.self, forKey: .uploader_name)
        pay_channel_id = c.decodeBoundedIntOptional(forKey: .pay_channel_id)
        spend_amount = c.decodeFlexDoubleOptional(.spend_amount)
        boost_order_count = c.decodeBoundedIntOptional(forKey: .boost_order_count)
        boost_cost = c.decodeFlexDoubleOptional(.boost_cost)
    }
}

struct CpsMetricSnapshot: Decodable, Identifiable {
    let id: Int
    let version: Int?
    let changed_by_name: String?
    let change_reason: String?
    let created_at: String?
    let payload_json: String?
    enum CodingKeys: String, CodingKey { case id, version, changed_by_name, change_reason, created_at, payload_json }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        version = c.decodeBoundedIntOptional(forKey: .version)
        changed_by_name = try? c.decode(String.self, forKey: .changed_by_name)
        change_reason = try? c.decode(String.self, forKey: .change_reason)
        created_at = try? c.decode(String.self, forKey: .created_at)
        payload_json = try? c.decode(String.self, forKey: .payload_json)
    }
}

struct AiTextInsight: Decodable {
    let summary: String?
    let insight: String?
    let content: String?
    let conclusion: String?
    let text: String?
    let highlights: [String]?
    let recommendations: [String]?
    let risks: [String]?
    var displayBody: String {
        [conclusion, summary, insight, content, text]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty } ?? "已完成分析"
    }
}
