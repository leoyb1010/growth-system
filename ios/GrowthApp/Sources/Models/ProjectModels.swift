import Foundation

struct Project: Decodable, Identifiable {
    let id: Int
    let dept_id: Int?
    let type: String?
    let name: String
    let owner_name: String?
    let goal: String?
    let weekly_progress: String?
    @FlexibleInt var progress_pct: Int
    let status: String
    let risk_desc: String?
    let next_week_focus: String?
    let next_action: String?
    let block_reason: String?
    let priority: String?
    let due_date: String?
    let quarter: String?
    let year: Int?
    let updated_at: String?
    let Department: Department?
    /// 往季未完成、延续到所查季度的项目（后端仅在带 quarter 查询时给）。
    let carried_over: Bool?
    /// 距上次更新的整天数（后端 /projects 列表给；详情接口没有，客户端用 updated_at 兜底）。
    let days_since_update: Int?
    let owner_user_id: Int?
    /// 协作人（后端 withMemberNames 解析 member_user_ids 后给 {id,name}）
    let members: [ProjectMember]?
    let severe_warning: Bool?
    /// ahead / normal / behind —— 进度相对时间进度
    let progress_status: String?

    enum CodingKeys: String, CodingKey {
        case id, dept_id, type, name, owner_name, goal, weekly_progress, progress_pct
        case status, risk_desc, next_week_focus, next_action, block_reason, priority
        case due_date, quarter, year, updated_at, Department
        case carried_over, days_since_update, owner_user_id, members, severe_warning, progress_status
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        dept_id = try? c.decode(Int.self, forKey: .dept_id)
        type = try? c.decode(String.self, forKey: .type)
        name = (try? c.decode(String.self, forKey: .name)) ?? "未命名项目"
        owner_name = try? c.decode(String.self, forKey: .owner_name)
        goal = try? c.decode(String.self, forKey: .goal)
        weekly_progress = try? c.decode(String.self, forKey: .weekly_progress)
        _progress_pct = (try? c.decode(FlexibleInt.self, forKey: .progress_pct)) ?? FlexibleInt(wrappedValue: 0)
        status = (try? c.decode(String.self, forKey: .status)) ?? "未启动"
        risk_desc = try? c.decode(String.self, forKey: .risk_desc)
        next_week_focus = try? c.decode(String.self, forKey: .next_week_focus)
        next_action = try? c.decode(String.self, forKey: .next_action)
        block_reason = try? c.decode(String.self, forKey: .block_reason)
        priority = try? c.decode(String.self, forKey: .priority)
        due_date = try? c.decode(String.self, forKey: .due_date)
        quarter = try? c.decode(String.self, forKey: .quarter)
        year = c.decodeFiniteDoubleOptional(.year).map { Int($0) }
        updated_at = try? c.decode(String.self, forKey: .updated_at)
        Department = try? c.decode(GrowthApp.Department.self, forKey: .Department)
        carried_over = try? c.decode(Bool.self, forKey: .carried_over)
        days_since_update = c.decodeFiniteDoubleOptional(.days_since_update).map { Int($0) }
        owner_user_id = c.decodeFiniteDoubleOptional(.owner_user_id).map { Int($0) }
        members = (try? c.decode(LossyArray<ProjectMember>.self, forKey: .members))?.items
        severe_warning = try? c.decode(Bool.self, forKey: .severe_warning)
        progress_status = try? c.decode(String.self, forKey: .progress_status)
    }

    var deptName: String { Department?.name ?? "" }
    var isCarriedOver: Bool { carried_over == true }
    /// 承接标记文案：「承接 2026 Q3」；没有季度信息时只写「承接」。
    var carriedOverLabel: String? {
        guard isCarriedOver else { return nil }
        guard let quarter else { return "承接" }
        return "承接 " + (year.map { "\($0) " } ?? "") + quarter
    }
    /// 协作人姓名（有名字的才列；名字为空说明账号已删，不显示 id）
    var memberNames: [String] { (members ?? []).compactMap { $0.name?.isEmpty == false ? $0.name : nil } }
}

struct ProjectMember: Decodable, Hashable, Identifiable {
    let id: Int
    let name: String?
}

/// 项目列表分页响应（后端可能返回数组或 {list,total}，做兼容）
struct ProjectListResponse: Decodable {
    let list: [Project]
    let total: Int?
    init(from decoder: Decoder) throws {
        let wrap = try ListWrap<Project>(from: decoder)
        list = wrap.items
        let c = try? decoder.container(keyedBy: CodingKeys.self)
        total = (try? c?.decode(Int.self, forKey: .total)) ?? (wrap.isBareArray ? wrap.items.count : nil)
    }
    enum CodingKeys: String, CodingKey { case list, data, total }
}

/// 项目 360 关联视图
struct ProjectRelations: Decodable {
    let project: Project
    let action_items: [ActionItem]?
    let risks: [RiskItem]?
    let achievements: [AchievementItem]?
    let monthly_tasks: [ProjectMonthlyTask]?
    let update_logs: [ProjectUpdateLog]?
    let counts: RelationCounts?
    enum CodingKeys: String, CodingKey { case project, action_items, risks, achievements, monthly_tasks, update_logs, counts }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        project = try c.decode(Project.self, forKey: .project)
        action_items = (try? c.decode(LossyArray<ActionItem>.self, forKey: .action_items))?.items
        risks = (try? c.decode(LossyArray<RiskItem>.self, forKey: .risks))?.items
        achievements = (try? c.decode(LossyArray<AchievementItem>.self, forKey: .achievements))?.items
        monthly_tasks = (try? c.decode(LossyArray<ProjectMonthlyTask>.self, forKey: .monthly_tasks))?.items
        update_logs = (try? c.decode(LossyArray<ProjectUpdateLog>.self, forKey: .update_logs))?.items
        counts = try? c.decode(RelationCounts.self, forKey: .counts)
    }
}

/// 项目每日更新日志（project_update_logs，quick-update 每次写一行）
struct ProjectUpdateLog: Decodable, Identifiable {
    let id: Int
    let update_date: String?
    let progress_content: String?
    let status: String?
    let progress_pct: Int?
    let risk_desc: String?
    let next_action: String?
    let created_at: String?
    enum CodingKeys: String, CodingKey { case id, update_date, progress_content, status, progress_pct, risk_desc, next_action, created_at }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        update_date = try? c.decode(String.self, forKey: .update_date)
        progress_content = try? c.decode(String.self, forKey: .progress_content)
        status = try? c.decode(String.self, forKey: .status)
        progress_pct = c.decodeFiniteDoubleOptional(.progress_pct).map { Int($0) }
        risk_desc = try? c.decode(String.self, forKey: .risk_desc)
        next_action = try? c.decode(String.self, forKey: .next_action)
        created_at = try? c.decode(String.self, forKey: .created_at)
    }
}

/// 项目关联的月度任务（只读展示）
struct ProjectMonthlyTask: Decodable, Identifiable {
    let id: Int
    let month: String?
    let task: String?
    let status: String?
    let completion_rate: Double?
    enum CodingKeys: String, CodingKey { case id, month, task, status, completion_rate }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.decodeFlexInt(.id)
        month = try? c.decode(String.self, forKey: .month)
        task = try? c.decode(String.self, forKey: .task)
        status = try? c.decode(String.self, forKey: .status)
        completion_rate = c.decodeFiniteDoubleOptional(.completion_rate)
    }
}
struct RelationCounts: Decodable {
    @FlexibleInt var action_items: Int
    @FlexibleInt var risks: Int
    @FlexibleInt var achievements: Int
    @FlexibleInt var monthly_tasks: Int
    @FlexibleInt var update_logs: Int
}

struct ActionItem: Decodable, Identifiable {
    let id: Int
    let title: String
    let description: String?
    let status: String?
    let priority: String?
    let due_date: String?
    enum CodingKeys: String, CodingKey { case id, title, description, status, priority, due_date }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(FlexibleInt.self, forKey: .id).wrappedValue
        title = (try? c.decode(String.self, forKey: .title)) ?? "未命名动作项"
        description = try? c.decode(String.self, forKey: .description)
        status = try? c.decode(String.self, forKey: .status)
        priority = try? c.decode(String.self, forKey: .priority)
        due_date = try? c.decode(String.self, forKey: .due_date)
    }
}
struct RiskItem: Decodable, Identifiable {
    let id: Int
    let title: String
    let description: String?
    let risk_level: String?
    let status: String?
    enum CodingKeys: String, CodingKey { case id, title, description, risk_level, status }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(FlexibleInt.self, forKey: .id).wrappedValue
        title = (try? c.decode(String.self, forKey: .title)) ?? "未命名风险"
        description = try? c.decode(String.self, forKey: .description)
        risk_level = try? c.decode(String.self, forKey: .risk_level)
        status = try? c.decode(String.self, forKey: .status)
    }
}
struct AchievementItem: Decodable, Identifiable {
    let id: Int
    let project_name: String?
    let achievement_type: String?
    let quantified_result: String?
    let priority: String?
}
