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
    /// ⚠️ 两个端点拼写不一样，必须都认：
    ///   · `/auth/me` 走 Sequelize toJSON，键是模型名 `Department`（大写）；
    ///   · `/auth/login` 是 authController 手搓的对象，键是 `department`（小写）。
    /// 只认大写会让「登录后」部门名一直空着，直到重启走 bootstrap 才出现。
    let Department: Department?

    enum CodingKeys: String, CodingKey {
        case id, username, name, role, roleLevel, dept_id
        case cps_channel_id, cps_role, aso_role, status, must_change_password
        case Department, department
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        username = try c.decode(String.self, forKey: .username)
        name = try c.decode(String.self, forKey: .name)
        role = try c.decode(String.self, forKey: .role)
        roleLevel = try? c.decode(Int.self, forKey: .roleLevel)
        dept_id = try? c.decode(Int.self, forKey: .dept_id)
        cps_channel_id = try? c.decode(Int.self, forKey: .cps_channel_id)
        cps_role = try? c.decode(String.self, forKey: .cps_role)
        aso_role = try? c.decode(String.self, forKey: .aso_role)
        status = try? c.decode(String.self, forKey: .status)
        must_change_password = try? c.decode(Bool.self, forKey: .must_change_password)
        Department = (try? c.decode(GrowthApp.Department.self, forKey: .Department))
            ?? (try? c.decode(GrowthApp.Department.self, forKey: .department))
    }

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
