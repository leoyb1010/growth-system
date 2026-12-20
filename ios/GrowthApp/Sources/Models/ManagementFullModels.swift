import Foundation

// ============================================================================
// 经营脉冲（v1.112.0）/ KPI 四季 GMV 汇总 & 周环比 / 归档管理 模型
// ============================================================================

/// 首页主动经营脉冲（GET /api/dashboard/proactive-pulse）
struct ProactivePulseData: Decodable {
    struct Item: Decodable, Identifiable {
        let id: String
        let source_type: String
        let source_id: Int?
        let category: String?
        let priority: String
        let title: String
        let summary: String?
        let owner_name: String?
        let dept_name: String?
        let stale_days: Int?
        let due_date: String?
        let impact_amount: Double?
        let can_quick_update: Bool
        let action_label: String?
        let action_url: String?

        enum CodingKeys: String, CodingKey {
            case id, source_type, source_id, category, priority, title, summary
            case owner_name, dept_name, stale_days, due_date, impact_amount, can_quick_update, action_label, action_url
        }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            source_type = (try? c.decode(String.self, forKey: .source_type)) ?? "other"
            source_id = c.decodeFlexIntOptional(.source_id)
            id = (try? c.decode(String.self, forKey: .id)) ?? "\(source_type):\(source_id ?? 0)"
            category = try? c.decode(String.self, forKey: .category)
            priority = (try? c.decode(String.self, forKey: .priority)) ?? "medium"
            title = (try? c.decode(String.self, forKey: .title)) ?? "待关注事项"
            summary = try? c.decode(String.self, forKey: .summary)
            owner_name = try? c.decode(String.self, forKey: .owner_name)
            dept_name = try? c.decode(String.self, forKey: .dept_name)
            stale_days = c.decodeFlexIntOptional(.stale_days)
            due_date = try? c.decode(String.self, forKey: .due_date)
            impact_amount = c.decodeFiniteDoubleOptional(.impact_amount)
            can_quick_update = (try? c.decode(Bool.self, forKey: .can_quick_update)) ?? false
            action_label = try? c.decode(String.self, forKey: .action_label)
            action_url = try? c.decode(String.self, forKey: .action_url)
        }
    }

    struct Sections: Decodable {
        struct Projects: Decodable {
            let status: String?
            let risk_count: Int?
            let stale_count: Int?
            let due_count: Int?
            let total_active: Int?
        }
        struct ForecastAlerts: Decodable {
            let status: String?
            let open_count: Int?
        }
        struct CpsWarRoom: Decodable {
            let status: String?
            let brief_date: String?
            let headline: String?
            let p0_count: Int?
            let p1_count: Int?
            let trust_warning: String?
        }
        struct WeeklyInsights: Decodable {
            let status: String?
            let draft_count: Int?
            let latest_week: String?
        }
        struct PersonalDigest: Decodable {
            let status: String?
            let digest_date: String?
            let summary: String?
            let unread_count: Int?
        }
        let projects: Projects?
        let forecast_alerts: ForecastAlerts?
        let cps_war_room: CpsWarRoom?
        let weekly_insights: WeeklyInsights?
        let personal_digest: PersonalDigest?
    }

    struct Freshness: Decodable {
        struct SourceFreshness: Decodable {
            let status: String?
            let latest_date: String?
            let lag_days: Int?
            let stale: Bool?
        }
        struct SystemHealth: Decodable {
            struct Runs: Decodable { let failed_7d: Int?; let last_run_key: String?; let last_run_status: String? }
            struct Llm: Decodable { let total: Int?; let failed: Int?; let fallback_count: Int? }
            struct Backup: Decodable { let status: String?; let latest_at: String?; let age_hours: Double? }
            let status: String?
            let scheduled_runs: Runs?
            let llm_7d: Llm?
            let backup: Backup?
        }
        let data_as_of: String?
        let cps: SourceFreshness?
        let aso: SourceFreshness?
        let system_health: SystemHealth?
    }

    let generated_at: String?
    let today: String?
    let yesterday: String?
    let cached: Bool
    let overall_state: String   // clear / attention / stale / degraded
    let stale_warnings: [String]
    let items: [Item]
    let sections: Sections?
    let freshness: Freshness?

    enum CodingKeys: String, CodingKey {
        case generated_at, today, yesterday, cached, overall_state, stale_warnings, items, sections, freshness
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        generated_at = try? c.decode(String.self, forKey: .generated_at)
        today = try? c.decode(String.self, forKey: .today)
        yesterday = try? c.decode(String.self, forKey: .yesterday)
        cached = (try? c.decode(Bool.self, forKey: .cached)) ?? false
        overall_state = (try? c.decode(String.self, forKey: .overall_state)) ?? "clear"
        stale_warnings = (try? c.decode([String].self, forKey: .stale_warnings)) ?? []
        items = (try? c.decode(LossyArray<Item>.self, forKey: .items))?.items ?? []
        sections = try? c.decode(Sections.self, forKey: .sections)
        freshness = try? c.decode(Freshness.self, forKey: .freshness)
    }
}

/// 四季度部门 GMV 汇总卡（GET /kpis/quarter-gmv-summary?year=）
struct KpiQuarterGmvCard: Decodable, Identifiable {
    let quarter: String
    let target: Double
    let actual: Double
    let rate: Double?
    let has_data: Bool
    var id: String { quarter }
    enum CodingKeys: String, CodingKey { case quarter, target, actual, rate, has_data }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        quarter = (try? c.decode(String.self, forKey: .quarter)) ?? "Q1"
        target = c.decodeFlexDouble(.target)
        actual = c.decodeFlexDouble(.actual)
        if let r = c.decodeFiniteDoubleOptional(.rate) {
            rate = r
        } else if target > 0 {
            rate = (actual / target) * 100.0
        } else {
            rate = nil
        }
        has_data = (try? c.decode(Bool.self, forKey: .has_data)) ?? (target > 0 || actual > 0)
    }
}

struct KpiQuarterGmvSummary: Decodable {
    let quarters: [KpiQuarterGmvCard]
    enum CodingKeys: String, CodingKey { case quarters, list, data }
    init(from d: Decoder) throws {
        if let arr = try? d.singleValueContainer().decode(LossyArray<KpiQuarterGmvCard>.self) {
            quarters = arr.items; return
        }
        let c = try d.container(keyedBy: CodingKeys.self)
        quarters = (try? c.decode(LossyArray<KpiQuarterGmvCard>.self, forKey: .quarters))?.items
            ?? (try? c.decode(LossyArray<KpiQuarterGmvCard>.self, forKey: .list))?.items
            ?? (try? c.decode(LossyArray<KpiQuarterGmvCard>.self, forKey: .data))?.items
            ?? []
    }
}

/// KPI 本周环比（GET /kpis/weekly-delta）
struct KpiWeeklyDeltaResponse: Decodable {
    let week_start: String?
    let week_end: String?
    let deltas: [String: Double]
    enum CodingKeys: String, CodingKey { case week_start, week_end, deltas }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        week_start = try? c.decode(String.self, forKey: .week_start)
        week_end = try? c.decode(String.self, forKey: .week_end)
        if let raw = try? c.decode([String: Double?].self, forKey: .deltas) {
            var clean: [String: Double] = [:]
            for (k, v) in raw { if let v, v.isFinite { clean[k] = v } }
            deltas = clean
        } else {
            deltas = [:]
        }
    }
    func delta(for kpiId: Int) -> Double? { deltas[String(kpiId)] }
}

/// 季度归档管理（GET/POST/DELETE /archives）
struct ArchiveItem: Decodable, Identifiable {
    let id: Int
    let module: String
    let quarter: String
    let year: Int
    let note: String?
    let archived_at: String?
    enum CodingKeys: String, CodingKey { case id, module, quarter, year, note, archived_at }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        module = (try? c.decode(String.self, forKey: .module)) ?? ""
        quarter = (try? c.decode(String.self, forKey: .quarter)) ?? ""
        year = c.decodeFlexInt(.year)
        note = try? c.decode(String.self, forKey: .note)
        archived_at = try? c.decode(String.self, forKey: .archived_at)
    }

    var moduleLabel: String {
        switch module {
        case "kpis": return "核心指标"
        case "projects": return "重点工作"
        case "monthly_tasks": return "月度工作"
        case "achievements": return "季度成果"
        default: return module
        }
    }
}
