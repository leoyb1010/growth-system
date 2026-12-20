import Foundation

// ============================================================================
// 全局搜索、项目体检 2.0、闭环洞察、ASO 分析与轻量用户选项 模型
// ============================================================================

struct GlobalSearchItem: Decodable, Identifiable {
    let type: String
    let typeLabel: String
    let id: Int
    let title: String
    let subtitle: String?
    let meta: String?
    let url: String?
    let updated_at: String?
    var uniqueId: String { "\(type):\(id)" }
    enum CodingKeys: String, CodingKey { case type, typeLabel, id, title, subtitle, meta, url, updated_at }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        type = (try? c.decode(String.self, forKey: .type)) ?? "other"
        typeLabel = (try? c.decode(String.self, forKey: .typeLabel)) ?? "条目"
        id = c.decodeFlexInt(.id)
        title = (try? c.decode(String.self, forKey: .title)) ?? "—"
        subtitle = try? c.decode(String.self, forKey: .subtitle)
        meta = try? c.decode(String.self, forKey: .meta)
        url = try? c.decode(String.self, forKey: .url)
        updated_at = try? c.decode(String.self, forKey: .updated_at)
    }
}

struct UserOption: Decodable, Identifiable, Hashable {
    let id: Int
    let name: String
    let username: String?
    let dept_id: Int?
    enum CodingKeys: String, CodingKey { case id, name, username, dept_id }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        name = (try? c.decode(String.self, forKey: .name)) ?? "—"
        username = try? c.decode(String.self, forKey: .username)
        dept_id = c.decodeFiniteDoubleOptional(.dept_id).map { Int($0) }
    }
}

// MARK: - 项目体检 2.0（/projects/:id/health-check）

struct ProjectHealthCheckData: Decodable, Identifiable {
    struct Followthrough: Decodable {
        let last_next_action: String?
        let fulfilled: Bool?
        let note: String?
    }
    struct ExtensionInfo: Decodable {
        let next_steps: [String]?
        let knock_on: [String]?
        let dependencies: [String]?
        let risks: [String]?
    }
    struct GapContribution: Decodable {
        let amount_wan: Double?
        let note: String?
        enum CodingKeys: String, CodingKey { case amount_wan, note }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            amount_wan = c.decodeFiniteDoubleOptional(.amount_wan)
            note = try? c.decode(String.self, forKey: .note)
        }
    }
    struct Suggestion: Decodable, Identifiable {
        let title: String
        let owner_user_id: Int?
        let owner_name: String?
        let due_date: String?
        let action_item_id: Int?
        let id: String
        enum CodingKeys: String, CodingKey { case title, owner_user_id, owner_name, due_date, action_item_id }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            title = (try? c.decode(String.self, forKey: .title)) ?? "建议动作"
            owner_user_id = c.decodeFiniteDoubleOptional(.owner_user_id).map { Int($0) }
            owner_name = try? c.decode(String.self, forKey: .owner_name)
            due_date = try? c.decode(String.self, forKey: .due_date)
            action_item_id = c.decodeFiniteDoubleOptional(.action_item_id).map { Int($0) }
            id = "\(title)|\(due_date ?? "")"
        }
    }
    let id: Int
    let project_id: Int
    let created_at: String?
    let model: String?
    let generated_by: String?
    let confidence: String
    let root_cause: String
    let followthrough: Followthrough?
    let `extension`: ExtensionInfo?
    let gap_contribution: GapContribution?
    let suggestions: [Suggestion]
    let feedback: String?
    let stale: Bool

    enum CodingKeys: String, CodingKey {
        case id, project_id, created_at, model, generated_by, confidence, root_cause
        case followthrough, `extension`, gap_contribution, suggestions, feedback, stale
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        project_id = c.decodeFlexInt(.project_id)
        created_at = try? c.decode(String.self, forKey: .created_at)
        model = try? c.decode(String.self, forKey: .model)
        generated_by = try? c.decode(String.self, forKey: .generated_by)
        confidence = (try? c.decode(String.self, forKey: .confidence)) ?? "低"
        root_cause = (try? c.decode(String.self, forKey: .root_cause)) ?? ""
        followthrough = try? c.decode(Followthrough.self, forKey: .followthrough)
        `extension` = try? c.decode(ExtensionInfo.self, forKey: .`extension`)
        gap_contribution = try? c.decode(GapContribution.self, forKey: .gap_contribution)
        suggestions = (try? c.decode(LossyArray<Suggestion>.self, forKey: .suggestions))?.items ?? []
        feedback = try? c.decode(String.self, forKey: .feedback)
        stale = (try? c.decode(Bool.self, forKey: .stale)) ?? false
    }
}

// MARK: - 闭环洞察（/insights/loop、/insights/reminder-stats、/insights/weekly）

struct InsightsLoopData: Decodable {
    struct Stage: Decodable, Identifiable {
        let key: String
        let label: String
        let value: Int
        var id: String { key }
        enum CodingKeys: String, CodingKey { case key, label, value }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            key = (try? c.decode(String.self, forKey: .key)) ?? UUID().uuidString
            label = (try? c.decode(String.self, forKey: .label)) ?? key
            value = c.decodeFlexInt(.value)
        }
    }
    struct SourceStat: Decodable, Identifiable {
        let source: String
        let label: String
        let actions: Int
        let done: Int
        let open: Int
        let cancelled: Int
        var id: String { source }
        enum CodingKeys: String, CodingKey { case source, label, actions, done, open, cancelled }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            source = (try? c.decode(String.self, forKey: .source)) ?? UUID().uuidString
            label = (try? c.decode(String.self, forKey: .label)) ?? source
            actions = c.decodeFlexInt(.actions)
            done = c.decodeFlexInt(.done)
            open = c.decodeFlexInt(.open)
            cancelled = c.decodeFlexInt(.cancelled)
        }
    }
    struct MetricChange: Decodable {
        let from: Double?
        let to: Double?
        let unit: String?
        enum CodingKeys: String, CodingKey { case from, to, unit }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            from = c.decodeFiniteDoubleOptional(.from)
            to = c.decodeFiniteDoubleOptional(.to)
            unit = try? c.decode(String.self, forKey: .unit)
        }
    }
    struct LoopItem: Decodable, Identifiable {
        let id: Int
        let title: String
        let status: String
        let source_label: String?
        let owner_name: String?
        let due_date: String?
        let metric_change: MetricChange?
        enum CodingKeys: String, CodingKey { case id, title, status, source_label, owner_name, due_date, metric_change }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            id = c.decodeFlexInt(.id)
            title = (try? c.decode(String.self, forKey: .title)) ?? "—"
            status = (try? c.decode(String.self, forKey: .status)) ?? "pending"
            source_label = try? c.decode(String.self, forKey: .source_label)
            owner_name = try? c.decode(String.self, forKey: .owner_name)
            due_date = try? c.decode(String.self, forKey: .due_date)
            metric_change = try? c.decode(MetricChange.self, forKey: .metric_change)
        }
    }
    let days: Int
    let stages: [Stage]
    let by_source: [SourceStat]
    let items: [LoopItem]
    enum CodingKeys: String, CodingKey { case days, stages, by_source, items }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        days = c.decodeFlexInt(.days)
        stages = (try? c.decode(LossyArray<Stage>.self, forKey: .stages))?.items ?? []
        by_source = (try? c.decode(LossyArray<SourceStat>.self, forKey: .by_source))?.items ?? []
        items = (try? c.decode(LossyArray<LoopItem>.self, forKey: .items))?.items ?? []
    }
}

struct ReminderStatsData: Decodable {
    struct Row: Decodable, Identifiable {
        let type: String?
        let label: String
        let sent: Int
        let read: Int
        let useful: Int
        let false_alarm: Int
        var id: String { type ?? label }
        enum CodingKeys: String, CodingKey { case type, label, sent, read, useful, false_alarm }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            type = try? c.decode(String.self, forKey: .type)
            label = (try? c.decode(String.self, forKey: .label)) ?? (type ?? "提醒")
            sent = c.decodeFlexInt(.sent)
            read = c.decodeFlexInt(.read)
            useful = c.decodeFlexInt(.useful)
            false_alarm = c.decodeFlexInt(.false_alarm)
        }
    }
    let days: Int
    let rows: [Row]
    enum CodingKeys: String, CodingKey { case days, rows }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        days = c.decodeFlexInt(.days)
        rows = (try? c.decode(LossyArray<Row>.self, forKey: .rows))?.items ?? []
    }
}

struct WeeklyInsightItem: Decodable, Identifiable {
    struct ActionSuggestion: Decodable, Identifiable {
        let title: String
        let owner_name: String?
        let id: String
        enum CodingKeys: String, CodingKey { case title, owner_name }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            title = (try? c.decode(String.self, forKey: .title)) ?? "建议动作"
            owner_name = try? c.decode(String.self, forKey: .owner_name)
            id = title
        }
    }
    let id: Int
    let week_start: String?
    let status: String
    let summary: String?
    let title: String?
    let highlights: [String]?
    let actions: [ActionSuggestion]?
    enum CodingKeys: String, CodingKey { case id, week_start, status, summary, title, highlights, actions }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        week_start = try? c.decode(String.self, forKey: .week_start)
        status = (try? c.decode(String.self, forKey: .status)) ?? "draft"
        summary = try? c.decode(String.self, forKey: .summary)
        title = try? c.decode(String.self, forKey: .title)
        highlights = try? c.decode([String].self, forKey: .highlights)
        actions = (try? c.decode(LossyArray<ActionSuggestion>.self, forKey: .actions))?.items
    }
}

// MARK: - ASO 扩展分析（关键词表现 / 活动 / 元数据）

struct AsoKeywordAnalysisRow: Decodable, Identifiable {
    let keyword_id: Int?
    let keyword: String
    let category: String?
    let rank: Int?
    let start_rank: Int?
    let end_rank: Int?
    let rank_delta: Int?
    let search_index: Int?
    let popularity: Int?
    // 兼容旧字段名
    var latest_rank: Int? { rank ?? end_rank }
    var initial_rank: Int? { start_rank }
    var rank_change: Int? { rank_delta }
    let total_cost: Double?
    let t3_days: Int?
    let id: String
    enum CodingKeys: String, CodingKey {
        case keyword_id, keyword, category, rank, start_rank, end_rank, rank_delta, search_index, popularity
        case latest_rank, initial_rank, rank_change, total_cost, t3_days
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        keyword_id = c.decodeFiniteDoubleOptional(.keyword_id).map { Int($0) }
        keyword = (try? c.decode(String.self, forKey: .keyword)) ?? "—"
        category = try? c.decode(String.self, forKey: .category)
        let r = c.decodeFiniteDoubleOptional(.rank).map { Int($0) }
        let er = c.decodeFiniteDoubleOptional(.end_rank).map { Int($0) }
        let lr = c.decodeFiniteDoubleOptional(.latest_rank).map { Int($0) }
        rank = r ?? er ?? lr
        end_rank = er ?? r ?? lr
        start_rank = c.decodeFiniteDoubleOptional(.start_rank).map { Int($0) }
            ?? c.decodeFiniteDoubleOptional(.initial_rank).map { Int($0) }
        rank_delta = c.decodeFiniteDoubleOptional(.rank_delta).map { Int($0) }
            ?? c.decodeFiniteDoubleOptional(.rank_change).map { Int($0) }
        search_index = c.decodeFiniteDoubleOptional(.search_index).map { Int($0) }
        popularity = c.decodeFiniteDoubleOptional(.popularity).map { Int($0) }
        total_cost = c.decodeFiniteDoubleOptional(.total_cost)
        t3_days = c.decodeFiniteDoubleOptional(.t3_days).map { Int($0) }
        id = keyword_id.map(String.init) ?? keyword
    }
}

struct AsoCampaignItem: Decodable, Identifiable {
    let id: Int
    let name: String
    let status: String?
    let start_date: String?
    let end_date: String?
    let budget: Double?
    enum CodingKeys: String, CodingKey { case id, name, status, start_date, end_date, budget }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        name = (try? c.decode(String.self, forKey: .name)) ?? "活动"
        status = try? c.decode(String.self, forKey: .status)
        start_date = try? c.decode(String.self, forKey: .start_date)
        end_date = try? c.decode(String.self, forKey: .end_date)
        budget = c.decodeFiniteDoubleOptional(.budget)
    }
}
