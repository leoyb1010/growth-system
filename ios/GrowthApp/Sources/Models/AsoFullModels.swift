import Foundation

// ============================================================================
// ASO 苹果商店优化完整数据模型（对齐 Web 6 页签 + asoController / asoDashboardService / asoAnalysisService）
// ============================================================================

struct AsoProduct: Decodable, Identifiable, Hashable {
    let id: Int
    let code: String?
    let name: String
    let bundle_id: String?
    let status: String?
    enum CodingKeys: String, CodingKey { case id, code, name, bundle_id, status }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        code = try? c.decode(String.self, forKey: .code)
        name = (try? c.decode(String.self, forKey: .name)) ?? "产品\(id)"
        bundle_id = try? c.decode(String.self, forKey: .bundle_id)
        status = try? c.decode(String.self, forKey: .status)
    }
}

struct AsoKeywordOption: Decodable, Identifiable, Hashable {
    let id: Int
    let product_id: Int?
    let keyword: String
    let keyword_type: String?
    let keyword_group: String?
    enum CodingKeys: String, CodingKey { case id, product_id, keyword, keyword_type, keyword_group }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        product_id = c.decodeBoundedIntOptional(forKey: .product_id)
        keyword = (try? c.decode(String.self, forKey: .keyword)) ?? "词#\(id)"
        keyword_type = try? c.decode(String.self, forKey: .keyword_type)
        keyword_group = try? c.decode(String.self, forKey: .keyword_group)
    }
}

/// 单日对比快照指标（GET /aso/dashboard?date=...&compare_date=...）
struct AsoDateMetrics: Decodable {
    let optimized_keywords: Int
    let t1_keywords: Int
    let t3_keywords: Int
    let t1_rate: Double?
    let t3_rate: Double?
    let total_volume: Int
    let total_cost: Double
    let overall_rank: Int?
    let category_rank: Int?
    let has_data: Bool
    let has_keyword_data: Bool

    var t1RateText: String { has_keyword_data ? Ratio.pctText(t1_rate) : "—" }
    var t3RateText: String { has_keyword_data ? Ratio.pctText(t3_rate) : "—" }

    enum CodingKeys: String, CodingKey {
        case optimized_keywords, t1_keywords, t3_keywords, t1_rate, t3_rate
        case total_volume, total_cost, overall_rank, category_rank, has_data, has_keyword_data
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        optimized_keywords = c.decodeFlexInt(.optimized_keywords)
        t1_keywords = c.decodeFlexInt(.t1_keywords)
        t3_keywords = c.decodeFlexInt(.t3_keywords)
        t1_rate = c.decodeFiniteDoubleOptional(.t1_rate)
        t3_rate = c.decodeFiniteDoubleOptional(.t3_rate)
        total_volume = c.decodeFlexInt(.total_volume)
        total_cost = c.decodeFlexDouble(.total_cost)
        overall_rank = c.decodeBoundedIntOptional(forKey: .overall_rank)
        category_rank = c.decodeBoundedIntOptional(forKey: .category_rank)
        has_data = (try? c.decode(Bool.self, forKey: .has_data)) ?? (optimized_keywords > 0)
        has_keyword_data = (try? c.decode(Bool.self, forKey: .has_keyword_data)) ?? false
    }
}

/// 日环比差值（delta）
struct AsoDeltaMetrics: Decodable {
    let optimized_keywords: Int?
    let t1_keywords: Int?
    let t3_keywords: Int?
    let overall_rank: Int?
    let category_rank: Int?
    let total_volume: Int?
    let total_cost: Double?
    let t1_rate: Double?
    let t3_rate: Double?

    enum CodingKeys: String, CodingKey {
        case optimized_keywords, t1_keywords, t3_keywords, overall_rank, category_rank
        case total_volume, total_cost, t1_rate, t3_rate
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        optimized_keywords = c.decodeBoundedIntOptional(forKey: .optimized_keywords)
        t1_keywords = c.decodeBoundedIntOptional(forKey: .t1_keywords)
        t3_keywords = c.decodeBoundedIntOptional(forKey: .t3_keywords)
        overall_rank = c.decodeBoundedIntOptional(forKey: .overall_rank)
        category_rank = c.decodeBoundedIntOptional(forKey: .category_rank)
        total_volume = c.decodeBoundedIntOptional(forKey: .total_volume)
        total_cost = c.decodeFiniteDoubleOptional(.total_cost)
        t1_rate = c.decodeFiniteDoubleOptional(.t1_rate)
        t3_rate = c.decodeFiniteDoubleOptional(.t3_rate)
    }
}

/// 看板月度汇总块（当前自然月固定口径）
struct AsoMonthlySummary: Decodable {
    let month: String
    let month_start: String?
    let month_end: String?
    let new_keywords: Int
    let new_kw_t3_count: Int
    let new_kw_t3_rate: Double?
    let new_kw_t1_count: Int
    let new_kw_t1_rate: Double?
    let opt_days: Int
    let total_volume: Int
    let avg_volume: Double?

    enum CodingKeys: String, CodingKey {
        case month, month_start, month_end, new_keywords, new_kw_t3_count, new_kw_t3_rate
        case new_kw_t1_count, new_kw_t1_rate, opt_days, total_volume, avg_volume
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        month = (try? c.decode(String.self, forKey: .month)) ?? ""
        month_start = try? c.decode(String.self, forKey: .month_start)
        month_end = try? c.decode(String.self, forKey: .month_end)
        new_keywords = c.decodeFlexInt(.new_keywords)
        new_kw_t3_count = c.decodeFlexInt(.new_kw_t3_count)
        new_kw_t3_rate = c.decodeFiniteDoubleOptional(.new_kw_t3_rate)
        new_kw_t1_count = c.decodeFlexInt(.new_kw_t1_count)
        new_kw_t1_rate = c.decodeFiniteDoubleOptional(.new_kw_t1_rate)
        opt_days = c.decodeFlexInt(.opt_days)
        total_volume = c.decodeFlexInt(.total_volume)
        avg_volume = c.decodeFiniteDoubleOptional(.avg_volume)
    }
}

/// 单日排名档位分布（T1 / T2-3 / T4-10 / T11-30 / T31-100 / 榜外）
struct AsoRankBuckets: Decodable {
    let date: String?
    let total: Int
    let t1: Int
    let t2_3: Int
    let t4_10: Int
    let t11_30: Int
    let t31_100: Int
    let unranked: Int

    struct Segment: Identifiable {
        let key: String
        let label: String
        let count: Int
        var id: String { key }
    }

    var segments: [Segment] {
        [
            Segment(key: "t1", label: "T1", count: t1),
            Segment(key: "t2_3", label: "2-3", count: t2_3),
            Segment(key: "t4_10", label: "4-10", count: t4_10),
            Segment(key: "t11_30", label: "11-30", count: t11_30),
            Segment(key: "t31_100", label: "31-100", count: t31_100),
            Segment(key: "unranked", label: "榜外", count: unranked),
        ]
    }

    enum CodingKeys: String, CodingKey { case date, total, t1, t2_3, t4_10, t11_30, t31_100, unranked }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        date = try? c.decode(String.self, forKey: .date)
        total = c.decodeFlexInt(.total)
        t1 = c.decodeFlexInt(.t1)
        t2_3 = c.decodeFlexInt(.t2_3)
        t4_10 = c.decodeFlexInt(.t4_10)
        t11_30 = c.decodeFlexInt(.t11_30)
        t31_100 = c.decodeFlexInt(.t31_100)
        unranked = c.decodeFlexInt(.unranked)
    }
}

/// ASO 关键词日报明细（GET /aso/daily-metrics）
struct AsoDailyMetricsPage: Decodable {
    let rows: [AsoDailyMetricRow]
    let total: Int
    let page: Int
    let pageSize: Int
    enum CodingKeys: String, CodingKey { case rows, total, page, pageSize }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        rows = (try? c.decode(LossyArray<AsoDailyMetricRow>.self, forKey: .rows))?.items ?? []
        total = c.decodeFlexInt(.total)
        page = max(1, c.decodeFlexInt(.page))
        pageSize = max(1, c.decodeFlexInt(.pageSize))
    }
}

struct AsoDailyMetricRow: Decodable, Identifiable {
    struct ProdRef: Decodable { let id: Int?; let name: String?; let code: String? }
    struct KwRef: Decodable { let id: Int?; let keyword: String?; let keyword_type: String?; let keyword_group: String? }
    let id: Int
    let stat_date: String
    let product_id: Int?
    let keyword_id: Int?
    let product: ProdRef?
    let keyword: KwRef?
    let keyword_status: String?
    let search_index: Int?
    let popularity: Int?
    let initial_rank: Int?
    let yesterday_rank: Int?
    let current_rank: Int?
    let best_rank: Int?
    let rank_delta: Int?
    let yesterday_volume: Int
    let planned_volume: Int
    let today_volume: Int
    let cost_amount: Double
    let source: String?
    let remark: String?
    let version: Int?

    var productName: String { product?.name ?? "产品" }
    var keywordText: String { keyword?.keyword ?? "关键词" }
    var keywordCategory: String? { keyword?.keyword_group ?? keyword?.keyword_type }

    enum CodingKeys: String, CodingKey {
        case id, stat_date, product_id, keyword_id, product, keyword, keyword_status
        case search_index, popularity, initial_rank, yesterday_rank, current_rank, best_rank, rank_delta
        case yesterday_volume, planned_volume, today_volume, cost_amount, source, remark, version
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        stat_date = (try? c.decode(String.self, forKey: .stat_date)) ?? "—"
        product_id = c.decodeBoundedIntOptional(forKey: .product_id)
        keyword_id = c.decodeBoundedIntOptional(forKey: .keyword_id)
        product = try? c.decode(ProdRef.self, forKey: .product)
        keyword = try? c.decode(KwRef.self, forKey: .keyword)
        keyword_status = try? c.decode(String.self, forKey: .keyword_status)
        search_index = c.decodeBoundedIntOptional(forKey: .search_index)
        popularity = c.decodeBoundedIntOptional(forKey: .popularity)
        initial_rank = c.decodeBoundedIntOptional(forKey: .initial_rank)
        yesterday_rank = c.decodeBoundedIntOptional(forKey: .yesterday_rank)
        current_rank = c.decodeBoundedIntOptional(forKey: .current_rank)
        best_rank = c.decodeBoundedIntOptional(forKey: .best_rank)
        rank_delta = c.decodeBoundedIntOptional(forKey: .rank_delta)
        yesterday_volume = c.decodeFlexInt(.yesterday_volume)
        planned_volume = c.decodeFlexInt(.planned_volume)
        today_volume = c.decodeFlexInt(.today_volume)
        cost_amount = c.decodeFlexDouble(.cost_amount)
        source = try? c.decode(String.self, forKey: .source)
        remark = try? c.decode(String.self, forKey: .remark)
        version = c.decodeBoundedIntOptional(forKey: .version).flatMap { value in
            value > 0 && c.decodeFiniteDoubleOptional(.version) == Double(value) ? value : nil
        }
    }
}

/// 关键词排名历史（GET /aso/analysis/keyword-history）
struct AsoKeywordHistoryResponse: Decodable {
    let product_id: Int?
    let keyword_id: Int?
    let keyword: String
    let start_date: String?
    let end_date: String?
    let points: [AsoKeywordHistoryPoint]
    enum CodingKeys: String, CodingKey { case product_id, keyword_id, keyword, start_date, end_date, points }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        product_id = c.decodeBoundedIntOptional(forKey: .product_id)
        keyword_id = c.decodeBoundedIntOptional(forKey: .keyword_id)
        keyword = (try? c.decode(String.self, forKey: .keyword)) ?? "关键词"
        start_date = try? c.decode(String.self, forKey: .start_date)
        end_date = try? c.decode(String.self, forKey: .end_date)
        points = (try? c.decode(LossyArray<AsoKeywordHistoryPoint>.self, forKey: .points))?.items ?? []
    }
}

struct AsoKeywordHistoryPoint: Decodable, Identifiable {
    let date: String
    let rank: Int?
    let search_index: Int?
    let popularity: Int?
    var id: String { date }
    enum CodingKeys: String, CodingKey { case date, rank, search_index, popularity }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        date = (try? c.decode(String.self, forKey: .date)) ?? UUID().uuidString
        rank = c.decodeBoundedIntOptional(forKey: .rank)
        search_index = c.decodeBoundedIntOptional(forKey: .search_index)
        popularity = c.decodeBoundedIntOptional(forKey: .popularity)
    }
}

/// 关键词覆盖基础表（GET /aso/baseline-metrics）
struct AsoBaselineMetricRow: Decodable, Identifiable {
    struct ProdRef: Decodable { let id: Int?; let name: String?; let code: String? }
    let id: Int
    let product_id: Int?
    let product: ProdRef?
    let stat_date: String
    let keyword_coverage: Int?
    let effective_keyword_coverage: Int?
    let effective_t3_keywords: Int?
    let effective_t10_keywords: Int?
    let overall_rank: Int?
    let category_rank: Int?
    let rating: Double?
    let rating_count: Int?
    let source: String?
    let remark: String?

    var productName: String { product?.name ?? "产品" }

    enum CodingKeys: String, CodingKey {
        case id, product_id, product, stat_date, keyword_coverage, effective_keyword_coverage
        case effective_t3_keywords, effective_t10_keywords, overall_rank, category_rank
        case rating, rating_count, source, remark
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        product_id = c.decodeBoundedIntOptional(forKey: .product_id)
        product = try? c.decode(ProdRef.self, forKey: .product)
        stat_date = (try? c.decode(String.self, forKey: .stat_date)) ?? "—"
        keyword_coverage = c.decodeBoundedIntOptional(forKey: .keyword_coverage)
        effective_keyword_coverage = c.decodeBoundedIntOptional(forKey: .effective_keyword_coverage)
        effective_t3_keywords = c.decodeBoundedIntOptional(forKey: .effective_t3_keywords)
        effective_t10_keywords = c.decodeBoundedIntOptional(forKey: .effective_t10_keywords)
        overall_rank = c.decodeBoundedIntOptional(forKey: .overall_rank)
        category_rank = c.decodeBoundedIntOptional(forKey: .category_rank)
        rating = c.decodeFiniteDoubleOptional(.rating)
        rating_count = c.decodeBoundedIntOptional(forKey: .rating_count)
        source = try? c.decode(String.self, forKey: .source)
        remark = try? c.decode(String.self, forKey: .remark)
    }
}

/// 关键词覆盖分析（GET /aso/analysis/coverage）
struct AsoCoveragePoint: Decodable, Identifiable {
    let date: String
    let covered: Int
    let t1: Int
    let t3: Int
    let t10: Int
    let total: Int
    let has_data: Bool
    var id: String { date }
    enum CodingKeys: String, CodingKey { case date, covered, t1, t3, t10, total, has_data }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        date = (try? c.decode(String.self, forKey: .date)) ?? UUID().uuidString
        covered = c.decodeFlexInt(.covered)
        t1 = c.decodeFlexInt(.t1)
        t3 = c.decodeFlexInt(.t3)
        t10 = c.decodeFlexInt(.t10)
        total = c.decodeFlexInt(.total)
        has_data = (try? c.decode(Bool.self, forKey: .has_data)) ?? true
    }
}

struct AsoCoverageDelta: Decodable {
    let covered: Int
    let t1: Int
    let t3: Int
    let t10: Int
    let total: Int
    enum CodingKeys: String, CodingKey { case covered, t1, t3, t10, total }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        covered = c.decodeFlexInt(.covered)
        t1 = c.decodeFlexInt(.t1)
        t3 = c.decodeFlexInt(.t3)
        t10 = c.decodeFlexInt(.t10)
        total = c.decodeFlexInt(.total)
    }
}

struct AsoCoverageAnalysisResponse: Decodable {
    struct Compare: Decodable {
        let start: AsoCoveragePoint?
        let end: AsoCoveragePoint?
        let delta: AsoCoverageDelta?
    }
    let product_id: Int?
    let start_date: String?
    let end_date: String?
    let detail: [AsoCoveragePoint]
    let compare: Compare?
    enum CodingKeys: String, CodingKey { case product_id, start_date, end_date, detail, compare }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        product_id = c.decodeBoundedIntOptional(forKey: .product_id)
        start_date = try? c.decode(String.self, forKey: .start_date)
        end_date = try? c.decode(String.self, forKey: .end_date)
        detail = (try? c.decode(LossyArray<AsoCoveragePoint>.self, forKey: .detail))?.items ?? []
        compare = try? c.decode(Compare.self, forKey: .compare)
    }
}

/// ASO 日报导入预览与提交结果（对齐 backend/src/services/asoImportService.js）
struct AsoImportPreviewResult: Decodable {
    struct SampleRow: Decodable, Identifiable {
        let row_num: Int?
        let stat_date: String?
        let product: String?
        let keyword: String?
        let current_rank: Int?
        let today_volume: Int?
        let action: String?
        let id: String
        enum CodingKeys: String, CodingKey { case row, row_num, date, stat_date, product, keyword, current_rank, today_volume, action }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            row_num = c.decodeBoundedIntOptional(forKey: .row) ?? c.decodeBoundedIntOptional(forKey: .row_num)
            stat_date = (try? c.decode(String.self, forKey: .date)) ?? (try? c.decode(String.self, forKey: .stat_date))
            product = try? c.decode(String.self, forKey: .product)
            keyword = try? c.decode(String.self, forKey: .keyword)
            current_rank = c.decodeBoundedIntOptional(forKey: .current_rank)
            today_volume = c.decodeBoundedIntOptional(forKey: .today_volume)
            action = try? c.decode(String.self, forKey: .action)
            id = "\(row_num ?? 0)-\(stat_date ?? "")-\(keyword ?? UUID().uuidString)"
        }
    }
    struct ErrorRow: Decodable, Identifiable {
        let row: Int?
        let message: String
        let id: String
        enum CodingKeys: String, CodingKey { case row, message, reason }
        init(row: Int?, message: String) {
            self.row = row; self.message = message; self.id = "\(row ?? 0)-\(message)"
        }
        init(from d: Decoder) throws {
            if let text = try? d.singleValueContainer().decode(String.self) {
                row = nil; message = text; id = text; return
            }
            let c = try d.container(keyedBy: CodingKeys.self)
            row = c.decodeBoundedIntOptional(forKey: .row)
            message = (try? c.decode(String.self, forKey: .message)) ?? (try? c.decode(String.self, forKey: .reason)) ?? "格式错误"
            id = "\(row ?? 0)-\(message)"
        }
    }
    let total_rows: Int
    let create: Int
    let update: Int
    let skip: Int
    let ignored_rows: Int
    let can_commit: Bool
    let errors: [ErrorRow]
    let sample: [SampleRow]
    enum CodingKeys: String, CodingKey { case total, total_rows, create, update, skip, ignored_count, ignored_rows, can_commit, errors, sample }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        total_rows = c.decodeBoundedIntOptional(forKey: .total) ?? c.decodeFlexInt(.total_rows)
        create = c.decodeFlexInt(.create)
        update = c.decodeFlexInt(.update)
        skip = c.decodeFlexInt(.skip)
        if let ic = c.decodeBoundedIntOptional(forKey: .ignored_count) {
            ignored_rows = ic
        } else if let arr = try? c.decode(LossyArray<AnyDecodableSkip>.self, forKey: .ignored_rows) {
            ignored_rows = arr.items.count
        } else {
            ignored_rows = c.decodeFlexInt(.ignored_rows)
        }
        errors = (try? c.decode(LossyArray<ErrorRow>.self, forKey: .errors))?.items ?? []
        sample = (try? c.decode(LossyArray<SampleRow>.self, forKey: .sample))?.items ?? []
        can_commit = (try? c.decode(Bool.self, forKey: .can_commit)) ?? (errors.isEmpty && (create + update) > 0)
    }
}

struct AsoImportCommitResult: Decodable {
    let success: Int
    let skip: Int
    let ignored_count: Int
    let total: Int
    let error: Int
    let errors: [String]
    var imported: Int { success }
    var skipped: Int { skip }
    enum CodingKeys: String, CodingKey { case success, imported, skip, skipped, ignored_count, total, error, errors }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        success = c.decodeBoundedIntOptional(forKey: .success) ?? c.decodeFlexInt(.imported)
        skip = c.decodeBoundedIntOptional(forKey: .skip) ?? c.decodeFlexInt(.skipped)
        ignored_count = c.decodeFlexInt(.ignored_count)
        total = c.decodeBoundedIntOptional(forKey: .total) ?? (success + skip)
        error = c.decodeFlexInt(.error)
        errors = (try? c.decode([String].self, forKey: .errors)) ?? []
    }
}

/// ASO 结构化 AI 每日洞察（POST /aso/ai/daily-insight）
struct AsoAiDailyInsight: Decodable {
    struct Finding: Decodable, Identifiable {
        let type: String?
        let metric: String?
        let detail: String
        let id: String
        enum CodingKeys: String, CodingKey { case type, metric, detail }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            type = try? c.decode(String.self, forKey: .type)
            metric = try? c.decode(String.self, forKey: .metric)
            detail = (try? c.decode(String.self, forKey: .detail)) ?? ""
            id = "\(metric ?? "")-\(detail)"
        }
    }
    struct KeywordFocus: Decodable, Identifiable {
        let keyword: String
        let status: String?
        let suggestion: String?
        var id: String { "\(keyword)-\(status ?? "")" }
    }
    struct RiskItem: Decodable, Identifiable {
        let level: String?
        let reason: String?
        let suggestion: String?
        var id: String { "\(level ?? "")-\(reason ?? "")" }
    }
    struct ActionItem: Decodable, Identifiable {
        let owner: String?
        let action: String
        let expected_effect: String?
        var id: String { "\(owner ?? "")-\(action)" }
    }

    let headline: String?
    let risk_level: String?
    let summary: String?
    let key_findings: [Finding]?
    let keyword_focus: [KeywordFocus]?
    let risks: [RiskItem]?
    let actions: [ActionItem]?
    let isMock: Bool?
    let cached: Bool?
    let degraded: Bool?
}
