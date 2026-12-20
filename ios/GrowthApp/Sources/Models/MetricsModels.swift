import Foundation

struct KpiItem: Decodable, Identifiable {
    let id: Int
    let indicator_name: String
    let unit: String?
    // UI 读取可选观测值；保留原数值访问器，兼容已有导出与解码契约。
    let observedTarget: Double?
    var target: Double { observedTarget ?? 0 }
    let observedActual: Double?
    var actual: Double { observedActual ?? 0 }
    let observedRate: Double?
    var completion_rate: Double { observedRate ?? 0 }
    @FlexibleDouble var time_progress: Double
    let progress_label: String?
    let progress_status: String?
    let quarter: String?
    let year: Int?
    let updated_at: String?
    /// 预测收官标签要按 dept_id||indicator_name 对齐 dept_groups，Department 可能缺失所以单独解。
    let dept_id: Int?
    let Department: Department?

    enum CodingKeys: String, CodingKey {
        case id, indicator_name, unit, target, actual, completion_rate, time_progress, progress_label, progress_status, quarter, year, updated_at, dept_id, Department
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        dept_id = try? c.decode(Int.self, forKey: .dept_id)
        indicator_name = (try? c.decode(String.self, forKey: .indicator_name)) ?? "—"
        unit = try? c.decode(String.self, forKey: .unit)
        observedTarget = c.decodeFiniteDoubleOptional(.target)
        observedActual = c.decodeFiniteDoubleOptional(.actual)
        observedRate = observedTarget.map { $0 > 0 } == true && observedActual != nil
            ? c.decodeFiniteDoubleOptional(.completion_rate) : nil
        _time_progress = (try? c.decode(FlexibleDouble.self, forKey: .time_progress)) ?? .init(wrappedValue: 0)
        progress_label = try? c.decode(String.self, forKey: .progress_label)
        progress_status = try? c.decode(String.self, forKey: .progress_status)
        quarter = try? c.decode(String.self, forKey: .quarter)
        year = c.decodeFlexIntOptional(.year)
        updated_at = try? c.decode(String.self, forKey: .updated_at)
        Department = try? c.decode(GrowthApp.Department.self, forKey: .Department)
    }
    var deptName: String { Department?.name ?? "" }
}

struct PerformanceItem: Decodable, Identifiable {
    let id: Int
    let dept_id: Int?
    let year: Int?
    let business_type: String
    let indicator: String
    let unit: String?
    let q1_target: Double?
    let q1_actual: Double?
    let q2_target: Double?
    let q2_actual: Double?
    let q3_target: Double?
    let q3_actual: Double?
    let q4_target: Double?
    let q4_actual: Double?
    // UI 读取可选观测值；保留原数值访问器，兼容已有导出与解码契约。
    let observedTarget: Double?
    var total_target: Double { observedTarget ?? 0 }
    let observedActual: Double?
    var total_actual: Double { observedActual ?? 0 }
    @FlexibleDouble var gap: Double
    let observedRate: Double?
    var completion_rate: Double { observedRate ?? 0 }
    let warning_status: String?
    let Department: Department?

    enum CodingKeys: String, CodingKey {
        case id, dept_id, year, business_type, indicator, unit
        case q1_target, q1_actual, q2_target, q2_actual, q3_target, q3_actual, q4_target, q4_actual
        case total_target, total_actual, gap, completion_rate, warning_status, Department
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        dept_id = c.decodeFlexIntOptional(.dept_id)
        year = c.decodeFlexIntOptional(.year)
        business_type = (try? c.decode(String.self, forKey: .business_type)) ?? "—"
        indicator = (try? c.decode(String.self, forKey: .indicator)) ?? "—"
        unit = try? c.decode(String.self, forKey: .unit)
        q1_target = c.decodeFlexDoubleOptional(.q1_target)
        q1_actual = c.decodeFlexDoubleOptional(.q1_actual)
        q2_target = c.decodeFlexDoubleOptional(.q2_target)
        q2_actual = c.decodeFlexDoubleOptional(.q2_actual)
        q3_target = c.decodeFlexDoubleOptional(.q3_target)
        q3_actual = c.decodeFlexDoubleOptional(.q3_actual)
        q4_target = c.decodeFlexDoubleOptional(.q4_target)
        q4_actual = c.decodeFlexDoubleOptional(.q4_actual)
        observedTarget = c.decodeFiniteDoubleOptional(.total_target)
        observedActual = c.decodeFiniteDoubleOptional(.total_actual)
        _gap = (try? c.decode(FlexibleDouble.self, forKey: .gap)) ?? .init(wrappedValue: 0)
        observedRate = observedTarget.map { $0 > 0 } == true && observedActual != nil
            ? c.decodeFiniteDoubleOptional(.completion_rate) : nil
        warning_status = try? c.decode(String.self, forKey: .warning_status)
        Department = try? c.decode(GrowthApp.Department.self, forKey: .Department)
    }
    var deptName: String { Department?.name ?? "" }
    var quarters: [(label: String, target: Double?, actual: Double?)] {
        [
            ("Q1", q1_target, q1_actual),
            ("Q2", q2_target, q2_actual),
            ("Q3", q3_target, q3_actual),
            ("Q4", q4_target, q4_actual),
        ]
    }
}

struct MonthlyTaskItem: Decodable, Identifiable {
    let id: Int
    let dept_id: Int?
    let project_id: Int?
    let month: String?
    let year: Int?
    let owner_name: String?
    let category: String?
    let task: String?
    let goal: String?
    let output: String?
    let actual_result: String?
    let highlights: String?
    let next_month_plan: String?
    let needs_followup: Bool
    @FlexibleInt var completion_rate: Int
    let status: String?
    let creator_id: Int?
    let updated_at: String?
    let Department: Department?
    enum CodingKeys: String, CodingKey {
        case id, dept_id, project_id, month, year, owner_name, category, task, goal, output
        case actual_result, highlights, next_month_plan, needs_followup, completion_rate, status
        case creator_id, updated_at, Department
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        dept_id = c.decodeFlexIntOptional(.dept_id)
        project_id = c.decodeFlexIntOptional(.project_id)
        month = try? c.decode(String.self, forKey: .month)
        year = c.decodeFlexIntOptional(.year)
        owner_name = try? c.decode(String.self, forKey: .owner_name)
        category = try? c.decode(String.self, forKey: .category)
        task = try? c.decode(String.self, forKey: .task)
        goal = try? c.decode(String.self, forKey: .goal)
        output = try? c.decode(String.self, forKey: .output)
        actual_result = try? c.decode(String.self, forKey: .actual_result)
        highlights = try? c.decode(String.self, forKey: .highlights)
        next_month_plan = try? c.decode(String.self, forKey: .next_month_plan)
        if let b = try? c.decode(Bool.self, forKey: .needs_followup) { needs_followup = b }
        else if let i = try? c.decode(Int.self, forKey: .needs_followup) { needs_followup = i != 0 }
        else { needs_followup = false }
        _completion_rate = (try? c.decode(FlexibleInt.self, forKey: .completion_rate)) ?? .init(wrappedValue: 0)
        status = try? c.decode(String.self, forKey: .status)
        creator_id = c.decodeFlexIntOptional(.creator_id)
        updated_at = try? c.decode(String.self, forKey: .updated_at)
        Department = try? c.decode(GrowthApp.Department.self, forKey: .Department)
    }
    var deptName: String { Department?.name ?? "" }
}

struct AchievementFull: Decodable, Identifiable {
    let id: Int
    let dept_id: Int?
    let project_id: Int?
    let quarter: String?
    let year: Int?
    let project_name: String?
    let achievement_type: String?
    let description: String?
    let quantified_result: String?
    let business_value: String?
    let priority: String?
    let owner_name: String?
    let completed_at: String?
    let achievement_status: String?
    let include_next_quarter: Bool
    let creator_id: Int?
    let updated_at: String?
    let Department: Department?
    enum CodingKeys: String, CodingKey {
        case id, dept_id, project_id, quarter, year, project_name, achievement_type, description
        case quantified_result, business_value, priority, owner_name, completed_at, achievement_status
        case include_next_quarter, creator_id, updated_at, Department
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        dept_id = c.decodeFlexIntOptional(.dept_id)
        project_id = c.decodeFlexIntOptional(.project_id)
        quarter = try? c.decode(String.self, forKey: .quarter)
        year = c.decodeFlexIntOptional(.year)
        project_name = try? c.decode(String.self, forKey: .project_name)
        achievement_type = try? c.decode(String.self, forKey: .achievement_type)
        description = try? c.decode(String.self, forKey: .description)
        quantified_result = try? c.decode(String.self, forKey: .quantified_result)
        business_value = try? c.decode(String.self, forKey: .business_value)
        priority = try? c.decode(String.self, forKey: .priority)
        owner_name = try? c.decode(String.self, forKey: .owner_name)
        completed_at = try? c.decode(String.self, forKey: .completed_at)
        achievement_status = try? c.decode(String.self, forKey: .achievement_status)
        if let b = try? c.decode(Bool.self, forKey: .include_next_quarter) { include_next_quarter = b }
        else if let i = try? c.decode(Int.self, forKey: .include_next_quarter) { include_next_quarter = i != 0 }
        else { include_next_quarter = false }
        creator_id = c.decodeFlexIntOptional(.creator_id)
        updated_at = try? c.decode(String.self, forKey: .updated_at)
        Department = try? c.decode(GrowthApp.Department.self, forKey: .Department)
    }
    var deptName: String { Department?.name ?? "" }
}
