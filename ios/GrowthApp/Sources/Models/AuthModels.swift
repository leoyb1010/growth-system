import Foundation

struct LoginResponse: Decodable {
    let token: String
    let refresh_token: String?
    let user: CurrentUser
}

struct CurrentUser: Decodable, Identifiable {
    let id: Int
    let username: String
    let name: String
    let role: String
    let roleLevel: Int?
    let dept_id: Int?
    let cps_channel_id: Int?
    let cps_role: String?
    let aso_role: String?
    let status: String?
    let must_change_password: Bool?
    /// 后端 Sequelize 关联无 as 别名，序列化键为模型名 `Department`（大写），
    /// 与 Web 端 `user.Department?.name` 一致。曾误写成小写导致部门名永远取不到。
    let Department: Department?

    /// 角色别名统一走 RoleTable.canonical，不再各处各抄一份映射表。
    var displayRole: String {
        switch RoleTable.canonical(role) {
        case "super_admin":       return "管理员"
        case "department_manager": return "部门负责人"
        case "department_member":  return "部门成员"
        case "cps_channel_user":   return "渠道账号"
        case "supervisor":         return "监督者"
        case "cps_admin":          return "CPS管理"
        case "cps_ops":            return "CPS运营"
        case "aso_admin":          return "ASO管理"
        case "aso_ops":            return "ASO运营"
        case "aso_viewer":         return "ASO查看"
        default: return role
        }
    }

    /// ⚠️ 只用于文案（标题「经营驾驶舱」vs「我的工作台」）。
    /// 任何显隐/启用判断一律走 `Ability.can`——用角色名当权限用正是之前所有 403 的根源。
    var isSuperAdmin: Bool { RoleTable.canonical(role) == "super_admin" }

    /// 渠道账号：主角色或叠加角色任一命中。服务端 auth.js:124 用的是同一条件。
    var isCpsChannelUser: Bool { role == "cps_channel_user" || cps_role == "channel_user" }
}

struct Department: Decodable, Identifiable, Hashable {
    let id: Int
    let name: String
}
