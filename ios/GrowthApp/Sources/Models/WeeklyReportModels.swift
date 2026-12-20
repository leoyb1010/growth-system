import Foundation

struct WeeklyReportSummary: Decodable, Identifiable {
    let id: Int
    let week_start: String?
    let week_end: String?
    let generated_at: String?
}

/// 线上 PUT 返回 content_json，部分旧版将同一内容平铺。行 id 和版本以外层为准。
struct WeeklyReportSaveResult: Decodable {
    let id: Int
    let content_json: WeeklyReportContent
    let content_rev: Int

    enum CodingKeys: String, CodingKey { case id, content_json, content_rev }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        var content = try c.decodeIfPresent(WeeklyReportContent.self, forKey: .content_json)
            ?? WeeklyReportContent(from: decoder)
        guard let rowID = c.decodeBoundedIntOptional(forKey: .id),
              let revision = c.decodeBoundedIntOptional(forKey: .content_rev) ?? content.content_rev,
              revision >= 0 else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "周报缺少有效编号或版本"))
        }
        id = rowID
        content_rev = revision
        content.id = rowID
        content.content_rev = revision
        content_json = content
    }
}

/// 周报完整内容（content_json）—— 完整解码部门 KPI 计分卡、ASO/CPS 重点业务速览、本周关注、风险预警、下周重点、项目进展与新增成果。
struct WeeklyReportContent: Decodable {
    fileprivate(set) var id: Int?
    let preview: Bool
    let week_start: String?
    let week_end: String?
    let generated_at: String?
    let week_conclusion: String?
    let management_conclusion: String?
    fileprivate(set) var content_rev: Int?
    let kpi_dept_summary: ReportKpiDeptSummary?
    let kpi_summary: [ReportKpiRow]?
    let business_summary: ReportBusinessSummary?
    let week_attention: [ReportAttentionItem]?
    let risk_and_warnings: ReportRiskAndWarnings?
    let next_week_key_work: [ReportProject]?
    let project_progress: [ReportProject]?
    let new_achievements: [ReportAchievement]?

    var displayConclusion: String? {
        let candidates = [week_conclusion, management_conclusion]
        return candidates.compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty }
    }

    enum CodingKeys: String, CodingKey {
        case id, preview, content, content_json, week_start, week_end, generated_at, week_conclusion, management_conclusion
        case content_rev, kpi_dept_summary, kpi_summary, business_summary, week_attention
        case risk_and_warnings, next_week_key_work, project_progress, new_achievements
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let inner = (try? c.decode(WeeklyReportContent.self, forKey: .content))
            ?? (try? c.decode(WeeklyReportContent.self, forKey: .content_json))
        id = try? c.decode(Int.self, forKey: .id)
        preview = (try? c.decode(Bool.self, forKey: .preview)) ?? false
        week_start = (try? c.decode(String.self, forKey: .week_start)) ?? inner?.week_start
        week_end = (try? c.decode(String.self, forKey: .week_end)) ?? inner?.week_end
        generated_at = (try? c.decode(String.self, forKey: .generated_at)) ?? inner?.generated_at
        week_conclusion = (try? c.decode(String.self, forKey: .week_conclusion)) ?? inner?.week_conclusion
        management_conclusion = (try? c.decode(String.self, forKey: .management_conclusion)) ?? inner?.management_conclusion
        content_rev = c.decodeBoundedIntOptional(forKey: .content_rev) ?? inner?.content_rev
        kpi_dept_summary = (try? c.decode(ReportKpiDeptSummary.self, forKey: .kpi_dept_summary)) ?? inner?.kpi_dept_summary
        kpi_summary = (try? c.decode(LossyArray<ReportKpiRow>.self, forKey: .kpi_summary))?.items ?? inner?.kpi_summary
        business_summary = (try? c.decode(ReportBusinessSummary.self, forKey: .business_summary)) ?? inner?.business_summary
        week_attention = (try? c.decode(LossyArray<ReportAttentionItem>.self, forKey: .week_attention))?.items ?? inner?.week_attention
        risk_and_warnings = (try? c.decode(ReportRiskAndWarnings.self, forKey: .risk_and_warnings)) ?? inner?.risk_and_warnings
        next_week_key_work = (try? c.decode(LossyArray<ReportProject>.self, forKey: .next_week_key_work))?.items ?? inner?.next_week_key_work
        project_progress = (try? c.decode([ReportProject].self, forKey: .project_progress)) ?? inner?.project_progress
        new_achievements = (try? c.decode([ReportAchievement].self, forKey: .new_achievements)) ?? inner?.new_achievements
    }
}

struct ReportKpiDeptSummary: Decodable {
    struct MetricStat: Decodable {
        let target: Double?
        let actual: Double?
        let rate: Double?
        let progress_status: String?
        let wow_actual_delta: Double?
        enum CodingKeys: String, CodingKey { case target, actual, rate, progress_status, wow_actual_delta }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            target = c.decodeFlexDoubleOptional(.target)
            actual = c.decodeFlexDoubleOptional(.actual)
            rate = c.decodeFiniteDoubleOptional(.rate)
            progress_status = try? c.decode(String.self, forKey: .progress_status)
            wow_actual_delta = c.decodeFiniteDoubleOptional(.wow_actual_delta)
        }
    }
    struct DeptRow: Decodable, Identifiable {
        struct OtherMetric: Decodable, Identifiable {
            let indicator: String
            let rate: Double?
            let unit: String?
            let progress_status: String?
            let wow_actual_delta: Double?
            var id: String { indicator }
            enum CodingKeys: String, CodingKey { case indicator, rate, unit, progress_status, wow_actual_delta }
            init(from d: Decoder) throws {
                let c = try d.container(keyedBy: CodingKeys.self)
                indicator = (try? c.decode(String.self, forKey: .indicator)) ?? "指标"
                rate = c.decodeFiniteDoubleOptional(.rate)
                unit = try? c.decode(String.self, forKey: .unit)
                progress_status = try? c.decode(String.self, forKey: .progress_status)
                wow_actual_delta = c.decodeFiniteDoubleOptional(.wow_actual_delta)
            }
        }
        let dept_id: Int
        let dept_name: String
        let gmv: MetricStat?
        let others: [OtherMetric]?
        var id: Int { dept_id }
        enum CodingKeys: String, CodingKey { case dept_id, dept_name, gmv, others }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            dept_id = c.decodeFlexInt(.dept_id)
            dept_name = (try? c.decode(String.self, forKey: .dept_name)) ?? "部门"
            gmv = try? c.decode(MetricStat.self, forKey: .gmv)
            others = (try? c.decode(LossyArray<OtherMetric>.self, forKey: .others))?.items
        }
    }
    let time_progress: Double?
    let total_gmv: MetricStat?
    let departments: [DeptRow]?
    enum CodingKeys: String, CodingKey { case time_progress, total_gmv, departments }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        time_progress = c.decodeFiniteDoubleOptional(.time_progress)
        total_gmv = try? c.decode(MetricStat.self, forKey: .total_gmv)
        departments = (try? c.decode(LossyArray<DeptRow>.self, forKey: .departments))?.items
    }
}

struct ReportKpiRow: Decodable, Identifiable {
    let dept_name: String?
    let indicator: String
    let target: Double?
    let actual: Double?
    let unit: String?
    let completion_rate: Double?
    let id: String
    enum CodingKeys: String, CodingKey { case dept_name, indicator, indicator_name, target, actual, unit, completion_rate }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        dept_name = try? c.decode(String.self, forKey: .dept_name)
        indicator = (try? c.decode(String.self, forKey: .indicator)) ?? (try? c.decode(String.self, forKey: .indicator_name)) ?? "指标"
        target = c.decodeFlexDoubleOptional(.target)
        actual = c.decodeFlexDoubleOptional(.actual)
        unit = try? c.decode(String.self, forKey: .unit)
        completion_rate = c.decodeFiniteDoubleOptional(.completion_rate)
        id = "\(dept_name ?? "")|\(indicator)"
    }
}

struct ReportBusinessSummary: Decodable {
    struct AsoSection: Decodable {
        struct Current: Decodable {
            let optimized_keywords: Int?
            let t1_keywords: Int?
            let t3_keywords: Int?
            let total_cost: Double?
            enum CodingKeys: String, CodingKey { case optimized_keywords, t1_keywords, t3_keywords, total_cost }
            init(from d: Decoder) throws {
                let c = try d.container(keyedBy: CodingKeys.self)
                optimized_keywords = c.decodeBoundedIntOptional(forKey: .optimized_keywords)
                t1_keywords = c.decodeBoundedIntOptional(forKey: .t1_keywords)
                t3_keywords = c.decodeBoundedIntOptional(forKey: .t3_keywords)
                total_cost = c.decodeFlexDoubleOptional(.total_cost)
            }
        }
        let enabled: Bool?
        let has_data: Bool?
        let current: Current?
        let keyword_changes: AsoKeywordChanges?
    }
    struct CpsSection: Decodable {
        struct Current: Decodable {
            let actual_amount: Double?
            let actual_count: Int?
            let new_sign: Int?
            let renewal: Int?
            let alert_count: Int?
            enum CodingKeys: String, CodingKey { case actual_amount, actual_count, new_sign, renewal, alert_count }
            init(from d: Decoder) throws {
                let c = try d.container(keyedBy: CodingKeys.self)
                actual_amount = c.decodeFlexDoubleOptional(.actual_amount)
                actual_count = c.decodeBoundedIntOptional(forKey: .actual_count)
                new_sign = c.decodeBoundedIntOptional(forKey: .new_sign)
                renewal = c.decodeBoundedIntOptional(forKey: .renewal)
                alert_count = c.decodeBoundedIntOptional(forKey: .alert_count)
            }
        }
        let enabled: Bool?
        let has_data: Bool?
        let current: Current?
        let day_over_day: CpsDoD?
    }
    let aso: AsoSection?
    let cps: CpsSection?
}

struct ReportAttentionItem: Decodable, Identifiable {
    let name: String
    let dept_name: String?
    let status: String?
    let priority: String?
    let risk_desc: String?
    let decision_needed: Bool?
    let management_mode: String?
    let project_progress_text: String?
    let id: String
    enum CodingKeys: String, CodingKey {
        case name, dept_name, status, priority, risk_desc, decision_needed, management_mode, project_progress_text
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        name = (try? c.decode(String.self, forKey: .name)) ?? "关注项"
        dept_name = try? c.decode(String.self, forKey: .dept_name)
        status = try? c.decode(String.self, forKey: .status)
        priority = try? c.decode(String.self, forKey: .priority)
        risk_desc = try? c.decode(String.self, forKey: .risk_desc)
        decision_needed = try? c.decode(Bool.self, forKey: .decision_needed)
        management_mode = try? c.decode(String.self, forKey: .management_mode)
        project_progress_text = try? c.decode(String.self, forKey: .project_progress_text)
        id = "\(dept_name ?? "")|\(name)"
    }
}

struct ReportRiskAndWarnings: Decodable {
    struct RiskProject: Decodable, Identifiable {
        let dept_name: String?
        let name: String
        let risk_desc: String?
        var id: String { "\(dept_name ?? "")|\(name)" }
    }
    struct SevereWarning: Decodable, Identifiable {
        let dept_name: String?
        let business_type: String?
        let indicator: String
        let completion_rate: Double?
        let gap: String?
        var id: String { "\(dept_name ?? "")|\(indicator)" }
        enum CodingKeys: String, CodingKey { case dept_name, business_type, indicator, completion_rate, gap }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            dept_name = try? c.decode(String.self, forKey: .dept_name)
            business_type = try? c.decode(String.self, forKey: .business_type)
            indicator = (try? c.decode(String.self, forKey: .indicator)) ?? "指标"
            completion_rate = c.decodeFiniteDoubleOptional(.completion_rate)
            if let s = try? c.decode(String.self, forKey: .gap) { gap = s }
            else if let n = c.decodeFiniteDoubleOptional(.gap) { gap = Fmt.decimal(n) }
            else { gap = nil }
        }
    }
    let risk_projects: [RiskProject]?
    let severe_warnings: [SevereWarning]?
}

struct ReportProject: Decodable, Identifiable {
    let id: Int
    let dept_name: String?
    let name: String?
    let weekly_progress: String?
    let next_week_focus: String?
    @FlexibleInt var progress_pct: Int
    let status: String?
    let management_mode: String?
    let operating_status: String?
    let project_progress_text: String?
    var displayStatus: String { operating_status ?? status ?? "—" }
    var progressText: String {
        if let text = project_progress_text, !text.isEmpty { return text }
        return management_mode == "continuous" ? "本期目标未记录 · 待评估" : "历史进度 \(progress_pct)%"
    }

    enum CodingKeys: String, CodingKey {
        case id, dept_name, name, weekly_progress, next_week_focus, progress_pct, status, management_mode, operating_status, project_progress_text
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        dept_name = try? c.decode(String.self, forKey: .dept_name)
        name = try? c.decode(String.self, forKey: .name)
        weekly_progress = try? c.decode(String.self, forKey: .weekly_progress)
        next_week_focus = try? c.decode(String.self, forKey: .next_week_focus)
        _progress_pct = (try? c.decode(FlexibleInt.self, forKey: .progress_pct)) ?? FlexibleInt(wrappedValue: 0)
        status = try? c.decode(String.self, forKey: .status)
        management_mode = try? c.decode(String.self, forKey: .management_mode)
        operating_status = try? c.decode(String.self, forKey: .operating_status)
        project_progress_text = try? c.decode(String.self, forKey: .project_progress_text)
    }
}

struct ReportAchievement: Decodable, Identifiable {
    var id: String { (project_name ?? "") + (quantified_result ?? "") }
    let dept_name: String?
    let project_name: String?
    let achievement_type: String?
    let quantified_result: String?
    let priority: String?
}

/// 周报附件（report_assets）
struct ReportAsset: Decodable, Identifiable {
    let id: Int
    let report_id: Int
    let project_id: Int?
    let section: String?
    let caption: String?
    @FlexibleInt var byte_size: Int
    let width: Int?
    let height: Int?
    let include_in_export: Bool?
    let url: String   // 形如 /api/weekly-reports/:id/assets/:assetId/raw

    enum CodingKeys: String, CodingKey {
        case id, report_id, project_id, section, caption, byte_size, width, height, include_in_export, url
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        report_id = c.decodeFlexInt(.report_id)
        project_id = try? c.decode(Int.self, forKey: .project_id)
        section = try? c.decode(String.self, forKey: .section)
        caption = try? c.decode(String.self, forKey: .caption)
        _byte_size = (try? c.decode(FlexibleInt.self, forKey: .byte_size)) ?? FlexibleInt(wrappedValue: 0)
        width = try? c.decode(Int.self, forKey: .width)
        height = try? c.decode(Int.self, forKey: .height)
        include_in_export = try? c.decode(Bool.self, forKey: .include_in_export)
        url = (try? c.decode(String.self, forKey: .url)) ?? ""
    }
}
