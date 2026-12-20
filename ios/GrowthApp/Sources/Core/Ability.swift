import SwiftUI

// ============================================================================
// 权限层
//
// ⚠️ 唯一权威来源是 **backend/src/middleware/auth.js:9-120**，本文件逐条抄写它。
//
// 不要参照 frontend/src/permissions/ability.js —— 那是个已经漂移的陈旧副本：
//   · 它完全没有 `ai.use`（后端有 9 处），照抄会把 AI 面板门控成永远不可见；
//   · 它的 super_admin 缺整个 `department.*` 块，照抄会把「部门管理」从管理员手里拿掉。
// 后端才是真正拒绝请求的一方，客户端必须跟它对齐。
//
// 定位：这层只决定「界面显不显示」，**不是安全边界**。真正的拦截在服务端。
// 目的是别让用户点进一个必然 403 的页面。
// ============================================================================

/// 权限点。用枚举而非裸字符串，拼错就是编译错误。
enum Perm: String {
    // 仪表盘
    case dashboardRead        = "dashboard.read"
    // KPI
    case kpiRead              = "kpi.read"
    case kpiCreate            = "kpi.create"
    case kpiUpdate            = "kpi.update"
    case kpiDelete            = "kpi.delete"
    // 项目
    case projectRead          = "project.read"
    case projectCreate        = "project.create"
    case projectUpdate        = "project.update"
    case projectDelete        = "project.delete"
    case projectQuickUpdate   = "project.quick_update"
    // 业绩
    case performanceRead      = "performance.read"
    case performanceCreate    = "performance.create"
    case performanceUpdate    = "performance.update"
    case performanceDelete    = "performance.delete"
    // 月度 / 成果
    case monthlyTaskRead      = "monthly_task.read"
    case monthlyTaskCreate    = "monthly_task.create"
    case monthlyTaskUpdate    = "monthly_task.update"
    case monthlyTaskDelete    = "monthly_task.delete"
    case achievementRead      = "achievement.read"
    case achievementCreate    = "achievement.create"
    case achievementUpdate    = "achievement.update"
    case achievementDelete    = "achievement.delete"
    // 周报
    case weeklyReportRead     = "weekly_report.read"
    case weeklyReportGenerate = "weekly_report.generate"
    case weeklyReportUpdate   = "weekly_report.update"
    // 用户 / 部门 / 审计
    case userRead             = "user.read"
    case userCreate           = "user.create"
    case userUpdate           = "user.update"
    case userDisable          = "user.disable"
    case userResetPassword    = "user.reset_password"
    case departmentRead       = "department.read"
    case departmentCreate     = "department.create"
    case departmentUpdate     = "department.update"
    case departmentDelete     = "department.delete"
    case auditRead            = "audit.read"
    // 归档 / 导入导出 / 搜索
    case archiveRead          = "archive.read"
    case archiveCreate        = "archive.create"
    case archiveDelete        = "archive.delete"
    case importExcel          = "import.excel"
    case exportData           = "export.data"
    case searchUse            = "search.use"
    // AI / Agent —— 注意 ai.use 与 agent.use 是两个不同权限，
    // 所有 /ai/* 路由（含 badge-summary、chat-stream）要的是 ai.use。
    case aiUse                = "ai.use"
    case agentUse             = "agent.use"
    case agentAdmin           = "agent.admin"
    // CPS
    case cpsRead              = "cps.read"
    case cpsWrite             = "cps.write"
    case cpsAdmin             = "cps.admin"
    case cpsChannelUpload     = "cps.channel_upload"
    case cpsChannelReadOwn    = "cps.channel_read_own"
    // ASO
    case asoRead              = "aso.read"
    case asoWrite             = "aso.write"
    case asoAdmin             = "aso.admin"
    // 动作项 / 风险
    case actionItemRead       = "action_item.read"
    case actionItemCreate     = "action_item.create"
    case actionItemUpdate     = "action_item.update"
    case actionItemDelete     = "action_item.delete"
    case riskRead             = "risk_register.read"
    case riskCreate           = "risk_register.create"
    case riskUpdate           = "risk_register.update"
}

/// 角色 → 权限表。逐条对应 auth.js:9-120。
enum RoleTable {
    /// auth.js:65 ROLE_COMPAT。原表里 cps_admin→cps_admin 这类自映射是噪音，default 已覆盖。
    /// 未知角色原样返回 → base[未知] == nil → 空权限集（fail-closed，与后端一致）。
    static func canonical(_ role: String) -> String {
        switch role {
        case "admin":                return "super_admin"
        case "dept", "dept_manager": return "department_manager"
        case "dept_staff":           return "department_member"
        default:                     return role
        }
    }

    /// auth.js:9-62 ROLE_PERMISSIONS
    static let base: [String: [Perm]] = [
        "super_admin": [
            .dashboardRead, .kpiRead, .kpiCreate, .kpiUpdate, .kpiDelete,
            .projectRead, .projectCreate, .projectUpdate, .projectDelete, .projectQuickUpdate,
            .performanceRead, .performanceCreate, .performanceUpdate, .performanceDelete,
            .monthlyTaskRead, .monthlyTaskCreate, .monthlyTaskUpdate, .monthlyTaskDelete,
            .achievementRead, .achievementCreate, .achievementUpdate, .achievementDelete,
            .weeklyReportRead, .weeklyReportGenerate, .weeklyReportUpdate,
            .userRead, .userCreate, .userUpdate, .userDisable, .userResetPassword,
            .departmentRead, .departmentCreate, .departmentUpdate, .departmentDelete,
            .auditRead, .archiveRead, .archiveCreate, .archiveDelete,
            .importExcel, .exportData, .searchUse, .aiUse, .agentUse, .agentAdmin,
            .cpsRead, .cpsWrite, .cpsAdmin, .cpsChannelUpload, .cpsChannelReadOwn,
            .asoRead, .asoWrite, .asoAdmin,
            .actionItemRead, .actionItemCreate, .actionItemUpdate, .actionItemDelete,
            .riskRead, .riskCreate, .riskUpdate,
        ],
        // 只读监督者：有 user.read / audit.read，但没有任何写权限。
        "supervisor": [
            .dashboardRead, .kpiRead, .projectRead, .performanceRead, .monthlyTaskRead,
            .achievementRead, .weeklyReportRead, .departmentRead, .auditRead, .archiveRead,
            .exportData, .searchUse, .aiUse, .agentUse, .cpsRead, .asoRead,
            .actionItemRead, .riskRead,
            .userRead,
        ],
        "cps_admin":        [.cpsRead, .cpsWrite, .cpsAdmin, .aiUse, .agentUse],
        "cps_ops":          [.cpsRead, .cpsWrite, .aiUse, .agentUse],
        // 注意：渠道账号**没有** ai.use —— 悬浮 AI 球对它是必然 403。
        "cps_channel_user": [.cpsRead, .cpsChannelUpload, .cpsChannelReadOwn, .agentUse],
        // 渠道只读观察者（v1.30.0）：只能看自己渠道的订单数，不能录入/导出。
        // 没有 agent.use、没有 ai.use —— 比 cps_channel_user 还窄一档。
        // 服务端还会剥掉全部金额字段，见下面的 cpsCountOnly。
        "cps_channel_viewer": [.cpsRead, .cpsChannelReadOwn],
        "aso_admin":        [.asoRead, .asoWrite, .asoAdmin, .aiUse, .agentUse],
        "aso_ops":          [.asoRead, .asoWrite, .aiUse, .agentUse],
        "aso_viewer":       [.asoRead, .aiUse, .agentUse],
        "department_manager": [
            .dashboardRead, .kpiRead, .kpiCreate, .kpiUpdate, .kpiDelete,
            .projectRead, .projectCreate, .projectUpdate, .projectDelete, .projectQuickUpdate,
            .performanceRead, .performanceCreate, .performanceUpdate, .performanceDelete,
            .monthlyTaskRead, .monthlyTaskCreate, .monthlyTaskUpdate, .monthlyTaskDelete,
            .achievementRead, .achievementCreate, .achievementUpdate, .achievementDelete,
            .weeklyReportRead, .weeklyReportGenerate, .weeklyReportUpdate,
            .departmentRead,
            .exportData, .searchUse, .aiUse, .agentUse,
            .actionItemRead, .actionItemCreate, .actionItemUpdate, .actionItemDelete,
            .riskRead, .riskCreate, .riskUpdate,
        ],
        // 组员：能改项目进度和月度/成果，但不能建项目、不能生成周报、不能建风险。
        "department_member": [
            .dashboardRead, .kpiRead,
            .projectRead, .projectQuickUpdate,
            .performanceRead,
            .monthlyTaskRead, .monthlyTaskCreate, .monthlyTaskUpdate,
            .achievementRead, .achievementCreate, .achievementUpdate,
            .weeklyReportRead,
            .departmentRead,
            .exportData, .searchUse, .aiUse, .agentUse,
            .actionItemRead, .actionItemCreate, .actionItemUpdate,
            .riskRead,
        ],
    ]

    /// auth.js:105 CPS_ROLE_PERMS（叠加在主角色之上）
    static let cpsOverlay: [String: [Perm]] = [
        "admin":        [.cpsRead, .cpsWrite, .cpsAdmin, .cpsChannelUpload, .cpsChannelReadOwn],
        "ops":          [.cpsRead, .cpsWrite, .cpsChannelUpload, .cpsChannelReadOwn],
        "channel_user": [.cpsRead, .cpsChannelUpload, .cpsChannelReadOwn],
    ]

    /// auth.js:113 ASO_ROLE_PERMS
    static let asoOverlay: [String: [Perm]] = [
        "admin":  [.asoRead, .asoWrite, .asoAdmin],
        "ops":    [.asoRead, .asoWrite],
        "viewer": [.asoRead],
    ]
}

/// 当前用户的权限集合。构造一次存起来，别在 body 里反复重建。
struct Ability: Equatable {
    static let empty = Ability(permissions: [])

    private let permissions: Set<Perm>

    /// 镜像后端 `req.access.cpsCountOnly`（auth.js:166）。
    /// 为真时服务端会从响应里**删掉**全部金额键（cpsController.maskAmounts），
    /// 客户端必须把"键缺失"渲染成「无权限」而不是 0 —— 否则 ¥0 会被读成"零收入"。
    /// 同时 /cps/forecast、快照、导出三个端点对它直接 403，入口要藏掉。
    let cpsCountOnly: Bool
    /// 对应后端 insightController.js:27-29（仅 super_admin / department_manager 可看闭环洞察，supervisor 403）
    let canViewInsights: Bool
    /// 对应后端 cpsWarRoomController.js:30-40（非渠道侧且持有 cps.write，supervisor 仅 cps.read 会 403）
    let canAccessCpsWarRoom: Bool
    /// 对应后端 dataScope=self（department_member 建动作项只能指派给本人）
    let isSelfScoped: Bool

    init(permissions: Set<Perm>, cpsCountOnly: Bool = false, canViewInsights: Bool = false, canAccessCpsWarRoom: Bool = false, isSelfScoped: Bool = false) {
        self.permissions = permissions
        self.cpsCountOnly = cpsCountOnly
        self.canViewInsights = canViewInsights
        self.canAccessCpsWarRoom = canAccessCpsWarRoom
        self.isSelfScoped = isSelfScoped
    }

    /// 主角色权限 ∪ CPS 叠加 ∪ ASO 叠加。与 auth.js:97-120 injectAccessContext 同算法。
    init(user: CurrentUser?) {
        guard let user else {
            permissions = []; cpsCountOnly = false; canViewInsights = false; canAccessCpsWarRoom = false; isSelfScoped = false
            return
        }
        let canon = RoleTable.canonical(user.role)
        var set = Set(RoleTable.base[canon] ?? [])
        if let r = user.cps_role, let extra = RoleTable.cpsOverlay[r] { set.formUnion(extra) }
        if let r = user.aso_role, let extra = RoleTable.asoOverlay[r] { set.formUnion(extra) }
        permissions = set
        cpsCountOnly = canon == "cps_channel_viewer"
        canViewInsights = (canon == "super_admin" || canon == "department_manager")
        let channelSide = user.isCpsChannelUser || cpsCountOnly
        canAccessCpsWarRoom = set.contains(.cpsWrite) && !channelSide
        isSelfScoped = (canon == "department_member")
    }

    func can(_ p: Perm) -> Bool { permissions.contains(p) }
    func canAny(_ ps: [Perm]) -> Bool { ps.contains(where: can) }
    func canAll(_ ps: [Perm]) -> Bool { ps.allSatisfy(can) }
}

// MARK: - 环境注入（叶子视图不必持有 SessionManager）

private struct AbilityKey: EnvironmentKey {
    static let defaultValue = Ability.empty
}

extension EnvironmentValues {
    var ability: Ability {
        get { self[AbilityKey.self] }
        set { self[AbilityKey.self] = newValue }
    }
}

// MARK: - 门控原语

/// 有权限才渲染，否则整块消失——不留标题、不留空卡片。
/// 用于「创建/管理入口」这类没权限就不该知道其存在的东西。
struct Gated<Content: View>: View {
    @Environment(\.ability) private var ability
    let perms: [Perm]
    @ViewBuilder var content: Content

    init(_ perms: [Perm], @ViewBuilder content: () -> Content) {
        self.perms = perms
        self.content = content()
    }

    var body: some View {
        if perms.isEmpty || ability.canAny(perms) { content }
    }
}

extension View {
    /// 界面上需要保留、但当前角色不能操作的按钮：置灰 + 不可点 + 告诉 VoiceOver 为什么。
    /// 与 `Gated` 的区别：已经打开的页面里突然少一个按钮会让人困惑，置灰并说明更好。
    func gatedAction(_ perm: Perm, _ ability: Ability,
                     hint: String = "当前角色无此操作权限") -> some View {
        let ok = ability.can(perm)
        return self
            .disabled(!ok)
            .opacity(ok ? 1 : 0.4)
            .accessibilityHint(ok ? "" : hint)
    }
}
