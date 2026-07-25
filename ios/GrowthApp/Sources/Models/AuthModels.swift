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

    var displayRole: String {
        switch role {
        case "admin", "super_admin": return "管理员"
        case "dept", "dept_manager", "department_manager": return "部门负责人"
        case "dept_staff", "department_member": return "部门成员"
        case "cps_channel_user": return "渠道账号"
        case "supervisor": return "监督者"
        default: return role
        }
    }
    var isAdmin: Bool { role == "admin" || role == "super_admin" || (roleLevel ?? 9) == 0 }
}

struct Department: Decodable, Identifiable, Hashable {
    let id: Int
    let name: String
}
