import Foundation

/// 后端枚举 → 中文标签的唯一出处（此前动作项状态在 ActionItemsView / ProjectDetailView 各写一份，
/// 角色名在 AuthModels / AdminModels 各写一份且后者没走 RoleTable.canonical）。
enum StatusLabels {
    static func alertLevel(_ raw: String?) -> String {
        switch raw {
        case "critical": return "严重"
        case "warning": return "预警"
        case "info": return "提示"
        default: return raw ?? "—"
        }
    }

    static func activityStatus(_ raw: String?) -> String {
        switch raw {
        case "active": return "启用"
        case "paused": return "暂停"
        case "inactive": return "停用"
        default: return raw ?? "—"
        }
    }

    static func snapshotReason(_ raw: String?) -> String {
        switch raw {
        case "manual_update": return "手工修改"
        case "excel_import": return "表格导入"
        case "channel_entry": return "渠道录入"
        case "create": return "新建"
        case "delete": return "删除"
        default: return raw ?? "—"
        }
    }

    static func actionItem(_ s: String) -> String {
        switch s { case "pending": return "待办"; case "in_progress": return "进行中"; case "done": return "完成"; case "cancelled": return "取消"; default: return s }
    }
    static func priority(_ p: String) -> String {
        switch p { case "urgent": return "紧急"; case "high": return "高"; case "medium": return "中"; case "low": return "低"; default: return p }
    }
    static func riskLevel(_ l: String) -> String {
        switch l { case "critical": return "严重"; case "high": return "高"; case "medium": return "中"; case "low": return "低"; default: return l }
    }
    static func riskStatus(_ s: String) -> String {
        switch s { case "open": return "未处理"; case "monitoring": return "监控中"; case "mitigated": return "已缓解"; case "closed": return "已关闭"; default: return s }
    }
    /// 角色中文名：先经 RoleTable.canonical 归一（admin/dept/dept_staff 等别名），再查表
    static func role(_ role: String) -> String {
        switch RoleTable.canonical(role) {
        case "super_admin":        return "管理员"
        case "department_manager": return "部门负责人"
        case "department_member":  return "部门成员"
        case "cps_channel_user":   return "渠道账号"
        case "cps_channel_viewer": return "渠道观察者"
        case "supervisor":         return "监督者"
        case "cps_admin":          return "CPS管理"
        case "cps_ops":            return "CPS运营"
        case "aso_admin":          return "ASO管理"
        case "aso_ops":            return "ASO运营"
        case "aso_viewer":         return "ASO查看"
        default: return role
        }
    }
}

/// 项目断更天数：列表接口给 days_since_update；详情接口没有，按 updated_at 现算。nil = 从未更新/无法解析。
enum ProjectStaleness {
    /// 列表每行 body 都会调用，只读复用格式化器（iOS 7+ 只读线程安全）。
    private static let isoFracFmt: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f
    }()
    private static let isoFmt = ISO8601DateFormatter()

    static func days(_ p: Project, now: Date = Date()) -> Int? {
        if let d = p.days_since_update { return max(0, d) }
        guard let s = p.updated_at else { return nil }
        guard let date = isoFracFmt.date(from: s) ?? isoFmt.date(from: s) else { return nil }
        return max(0, Calendar.current.dateComponents([.day], from: date, to: now).day ?? 0)
    }
}
