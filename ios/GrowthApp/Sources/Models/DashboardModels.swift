import Foundation

struct DashboardData: Decodable {
    let current_quarter: String?
    let effective_quarter: String?
    let quarter_fallback: Bool?
    let view_mode: String?
    @FlexibleDouble var time_progress: Double
    let kpi_cards: KpiCards?
    let project_status_distribution: [StatusCount]?
    let recent_projects: [ProjectBrief]?
    let due_soon_projects: [ProjectBrief]?
    let today_changes: [TodayChange]?
    /// 后端返回的是**数组**（dashboardController.js:301 建 `const weekFocus = []`，:369 直接返回）。
    /// 曾误建模成对象 `WeekFocus { items }`，`try?` 吞掉类型错误 → 恒为 nil → 本周关注卡从来没渲染过。
    let week_focus: [WeekFocusItem]?

    enum CodingKeys: String, CodingKey {
        case current_quarter, effective_quarter, quarter_fallback, view_mode, time_progress
        case kpi_cards, project_status_distribution, recent_projects, due_soon_projects, today_changes, week_focus
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        current_quarter = try? c.decode(String.self, forKey: .current_quarter)
        effective_quarter = try? c.decode(String.self, forKey: .effective_quarter)
        quarter_fallback = try? c.decode(Bool.self, forKey: .quarter_fallback)
        view_mode = try? c.decode(String.self, forKey: .view_mode)
        _time_progress = (try? c.decode(FlexibleDouble.self, forKey: .time_progress)) ?? FlexibleDouble(wrappedValue: 0)
        kpi_cards = try? c.decode(KpiCards.self, forKey: .kpi_cards)
        project_status_distribution = try? c.decode([StatusCount].self, forKey: .project_status_distribution)
        recent_projects = try? c.decode([ProjectBrief].self, forKey: .recent_projects)
        due_soon_projects = try? c.decode([ProjectBrief].self, forKey: .due_soon_projects)
        today_changes = try? c.decode([TodayChange].self, forKey: .today_changes)
        week_focus = try? c.decode([WeekFocusItem].self, forKey: .week_focus)
    }
}

struct KpiCards: Decodable {
    /// 完成率（已是百分数 0–100）。后端目前兜 0，但以后改 null 不能被吞成 0。
    let total_gmv_rate: Double?
    @FlexibleDouble var total_gmv_target: Double
    @FlexibleDouble var total_gmv_actual: Double
    /// ⚠️ 本视角一行净利润 KPI 都没有时后端给 null + status:'none'（dashboardController.js:176）。
    /// 那是「这个部门不承担这项指标」，不是「利润是 0」——必须显示「—」、不着色。
    let total_profit_rate: Double?
    let total_profit_target: Double?
    let total_profit_actual: Double?
    @FlexibleInt var risk_project_count: Int
    @FlexibleInt var due_this_week_count: Int
    let total_gmv_status: String?
    let total_profit_status: String?
    /// 首页「重点业务指标」(CPS / 学习会员 / 私域)，后端 v1.29.1 起返回，替代原「各组指标」。
    let business_cards: [BusinessCard]?
    /// 后端仍返回，首页不再作为主展示（与 Web 对齐）。
    let dept_cards: [DeptCard]?

    /// 利润卡是否有数据（status none 或 rate null 都算没有）
    var hasProfit: Bool { total_profit_rate != nil && total_profit_status != "none" }

    enum CodingKeys: String, CodingKey {
        case total_gmv_rate, total_gmv_target, total_gmv_actual, total_gmv_status
        case total_profit_rate, total_profit_target, total_profit_actual, total_profit_status
        case risk_project_count, due_this_week_count, business_cards, dept_cards
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        total_gmv_rate = c.decodeFiniteDoubleOptional(.total_gmv_rate)
        _total_gmv_target = .init(wrappedValue: c.decodeFlexDouble(.total_gmv_target))
        _total_gmv_actual = .init(wrappedValue: c.decodeFlexDouble(.total_gmv_actual))
        total_profit_rate = c.decodeFiniteDoubleOptional(.total_profit_rate)
        total_profit_target = c.decodeFiniteDoubleOptional(.total_profit_target)
        total_profit_actual = c.decodeFiniteDoubleOptional(.total_profit_actual)
        _risk_project_count = .init(wrappedValue: c.decodeFlexInt(.risk_project_count))
        _due_this_week_count = .init(wrappedValue: c.decodeFlexInt(.due_this_week_count))
        total_gmv_status = try? c.decode(String.self, forKey: .total_gmv_status)
        total_profit_status = try? c.decode(String.self, forKey: .total_profit_status)
        business_cards = (try? c.decode(LossyArray<BusinessCard>.self, forKey: .business_cards))?.items
        dept_cards = (try? c.decode(LossyArray<DeptCard>.self, forKey: .dept_cards))?.items
    }
}

/// 重点业务指标卡。`reference == true`（学习会员）表示只背参考目标、不背考核目标，
/// 后端此时把 `rate` 置为 null —— 展示实际值而非完成率，与 Web DashboardPage 一致。
struct BusinessCard: Decodable, Identifiable {
    let key: String
    let title: String
    let indicator: String?
    @FlexibleDouble var target: Double
    @FlexibleDouble var actual: Double
    let unit: String?
    let reference: Bool?
    let rate: Double?
    let status: String?
    var id: String { key }

    /// 参考指标（不背目标）：后端 rate 为 null。两者任一成立都按参考口径展示。
    var isReference: Bool { (reference ?? false) || rate == nil }
    var unitText: String { unit ?? "万元" }

    enum CodingKeys: String, CodingKey {
        case key, title, indicator, target, actual, unit, reference, rate, status
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        key = (try? c.decode(String.self, forKey: .key)) ?? UUID().uuidString
        title = (try? c.decode(String.self, forKey: .title)) ?? "—"
        indicator = try? c.decode(String.self, forKey: .indicator)
        _target = (try? c.decode(FlexibleDouble.self, forKey: .target)) ?? .init(wrappedValue: 0)
        _actual = (try? c.decode(FlexibleDouble.self, forKey: .actual)) ?? .init(wrappedValue: 0)
        unit = try? c.decode(String.self, forKey: .unit)
        reference = try? c.decode(Bool.self, forKey: .reference)
        // rate 为 null 表示「参考指标、不背目标」，必须与 0% 区分开。
        // FlexibleDouble 解不出时会兜底成 0，所以这里先显式判 null。
        if (try? c.decodeNil(forKey: .rate)) == true {
            rate = nil
        } else {
            rate = (try? c.decode(FlexibleDouble.self, forKey: .rate))?.wrappedValue
        }
        status = try? c.decode(String.self, forKey: .status)
    }
}

struct DeptCard: Decodable, Identifiable {
    let dept_id: Int
    let dept_name: String
    @FlexibleDouble var gmv_rate: Double
    @FlexibleDouble var gmv_target: Double
    @FlexibleDouble var gmv_actual: Double
    @FlexibleDouble var profit_rate: Double
    @FlexibleDouble var profit_target: Double
    @FlexibleDouble var profit_actual: Double
    var id: Int { dept_id }
}

struct StatusCount: Decodable, Identifiable {
    let status: String
    @FlexibleInt var count: Int
    var id: String { status }
}

struct ProjectBrief: Decodable, Identifiable {
    let id: Int
    let name: String?
    let owner_name: String?
    let status: String?
    @FlexibleInt var progress_pct: Int
    let dept_id: Int?
    let due_date: String?
    let days_until: Int?
    let updated_at: String?

    enum CodingKeys: String, CodingKey {
        case id, name, owner_name, status, progress_pct, dept_id, due_date, days_until, updated_at
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        name = try? c.decode(String.self, forKey: .name)
        owner_name = try? c.decode(String.self, forKey: .owner_name)
        status = try? c.decode(String.self, forKey: .status)
        _progress_pct = (try? c.decode(FlexibleInt.self, forKey: .progress_pct)) ?? FlexibleInt(wrappedValue: 0)
        dept_id = try? c.decode(Int.self, forKey: .dept_id)
        due_date = try? c.decode(String.self, forKey: .due_date)
        days_until = try? c.decode(Int.self, forKey: .days_until)
        updated_at = try? c.decode(String.self, forKey: .updated_at)
    }
}

struct TodayChange: Decodable, Identifiable {
    let id: Int
    let table_name: String?
    let action: String?
    let operator_name: String?
    let created_at: String?
}

/// 本周关注条目。后端形如 `{type, text, count}`（dashboardController.js:314/319/327）。
struct WeekFocusItem: Decodable, Identifiable {
    /// 解码时定死一次。原实现是计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    let type: String?
    let text: String?
    let count: Int?

    enum CodingKeys: String, CodingKey { case type, text, count }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        type = try? c.decode(String.self, forKey: .type)
        text = try? c.decode(String.self, forKey: .text)
        count = try? c.decode(Int.self, forKey: .count)
        id = (type ?? "") + "|" + (text ?? "")
    }
}
