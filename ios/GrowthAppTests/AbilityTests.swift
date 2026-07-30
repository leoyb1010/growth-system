import XCTest
@testable import GrowthApp

/// 权限表是从 backend/src/middleware/auth.js 手工抄过来的另一种语言的表——它一定会漂。
/// 这组表驱动断言是防漂移的护栏：后端加了角色或改了权限，这里就该跟着红。
///
/// 用 JSON 解码构造 CurrentUser 而不是 memberwise init：顺带覆盖了真实的解码路径
/// （包括 Department 大写键这种曾经出过错的地方）。
final class AbilityTests: XCTestCase {

    private func user(role: String, cps: String? = nil, aso: String? = nil) throws -> CurrentUser {
        var fields: [String] = [
            "\"id\": 1",
            "\"username\": \"u\"",
            "\"name\": \"测试\"",
            "\"role\": \"\(role)\"",
        ]
        if let cps { fields.append("\"cps_role\": \"\(cps)\"") }
        if let aso { fields.append("\"aso_role\": \"\(aso)\"") }
        let json = "{\(fields.joined(separator: ","))}"
        return try JSONDecoder().decode(CurrentUser.self, from: Data(json.utf8))
    }

    private func tabs(_ u: CurrentUser) -> Set<AppTab> {
        let a = Ability(user: u)
        return Set(AppTab.allCases.filter { $0.requires.isEmpty || a.canAny($0.requires) })
    }

    // MARK: 各角色的可见 Tab 集合

    func testTabSetsPerRole() throws {
        let cases: [(role: String, cps: String?, aso: String?, expected: Set<AppTab>)] = [
            // 管理员：全部
            ("admin",            nil,  nil, [.dashboard, .projects, .metrics, .business, .profile]),
            ("super_admin",      nil,  nil, [.dashboard, .projects, .metrics, .business, .profile]),
            // 监督者：只读但覆盖面广，含 cps.read / aso.read
            ("supervisor",       nil,  nil, [.dashboard, .projects, .metrics, .business, .profile]),
            // 部门角色：没有 cps.read / aso.read → 不该看到「业务」
            ("dept_manager",     nil,  nil, [.dashboard, .projects, .metrics, .profile]),
            ("dept_staff",       nil,  nil, [.dashboard, .projects, .metrics, .profile]),
            ("department_member", nil, nil, [.dashboard, .projects, .metrics, .profile]),
            // CPS / ASO 专用角色：只剩业务 + 我的
            ("cps_admin",        nil,  nil, [.business, .profile]),
            ("cps_ops",          nil,  nil, [.business, .profile]),
            ("cps_channel_user", nil,  nil, [.business, .profile]),
            ("cps_channel_viewer", nil, nil, [.business, .profile]),
            ("aso_admin",        nil,  nil, [.business, .profile]),
            ("aso_ops",          nil,  nil, [.business, .profile]),
            ("aso_viewer",       nil,  nil, [.business, .profile]),
            // 叠加角色：部门成员 + CPS 运营 → 业务 Tab 出现
            ("dept_staff",       "ops", nil, [.dashboard, .projects, .metrics, .business, .profile]),
            ("dept_staff",       nil, "viewer", [.dashboard, .projects, .metrics, .business, .profile]),
            // 未知角色：fail-closed，但「我的」永远在，杜绝空 TabBar
            ("某个未来才有的角色", nil, nil, [.profile]),
        ]

        for c in cases {
            let u = try user(role: c.role, cps: c.cps, aso: c.aso)
            XCTAssertEqual(tabs(u), c.expected,
                           "角色 \(c.role) cps=\(c.cps ?? "-") aso=\(c.aso ?? "-") 的可见 Tab 不符")
        }
    }

    // MARK: 关键权限点

    /// cps_channel_user 没有 ai.use（只有 agent.use）——这是两个不同的权限，
    /// 所有 /ai/* 路由要的是前者。前端 ability.js 里根本没有 ai.use，照抄会错。
    func testChannelUserHasNoAIPermission() throws {
        let a = Ability(user: try user(role: "cps_channel_user"))
        XCTAssertFalse(a.can(.aiUse), "渠道账号不该显示 AI 入口（后端会 403）")
        XCTAssertTrue(a.can(.agentUse))
        XCTAssertTrue(a.can(.cpsChannelUpload), "渠道账号应能进日报录入")
    }

    /// supervisor 有 user.read / audit.read 但没有任何写权限。
    /// 此前 iOS 用 isAdmin 一刀切，导致它看不到本该能看的用户管理与审计日志。
    func testSupervisorReadsButCannotWrite() throws {
        let a = Ability(user: try user(role: "supervisor"))
        XCTAssertTrue(a.can(.userRead))
        XCTAssertTrue(a.can(.auditRead))
        XCTAssertTrue(a.can(.departmentRead))
        XCTAssertFalse(a.can(.userDisable))
        XCTAssertFalse(a.can(.userResetPassword))
        XCTAssertFalse(a.can(.projectQuickUpdate), "只读角色不该出现可用的项目更新按钮")
    }

    /// 管理员必须有 department.* —— 前端 ability.js 的 super_admin 缺这一整块，
    /// 照抄会把「部门管理」从管理员手里拿掉。
    func testAdminHasDepartmentPermissions() throws {
        let a = Ability(user: try user(role: "admin"))
        XCTAssertTrue(a.can(.departmentRead))
        XCTAssertTrue(a.can(.departmentCreate))
        XCTAssertTrue(a.can(.aiUse))
    }

    /// department_member 不能生成周报、不能建风险——这两个按钮此前都是无条件显示的。
    func testDepartmentMemberLimits() throws {
        let a = Ability(user: try user(role: "dept_staff"))
        XCTAssertTrue(a.can(.weeklyReportRead))
        XCTAssertFalse(a.can(.weeklyReportGenerate))
        XCTAssertTrue(a.can(.riskRead))
        XCTAssertFalse(a.can(.riskCreate))
        XCTAssertTrue(a.can(.projectQuickUpdate))
        XCTAssertFalse(a.can(.projectCreate))
    }

    /// 叠加是并集，不是覆盖：主角色权限必须保留。
    func testOverlayUnionsRatherThanReplaces() throws {
        let a = Ability(user: try user(role: "dept_manager", cps: "ops"))
        XCTAssertTrue(a.can(.projectCreate), "叠加 CPS 角色后不应丢失部门负责人的权限")
        XCTAssertTrue(a.can(.cpsWrite))
        XCTAssertTrue(a.can(.cpsChannelUpload))
    }

    /// 渠道只读观察者（v1.30.0）：比 cps_channel_user 还窄一档。
    /// 若这里变绿而 UI 仍显示录入入口，就是 BusinessView 的门控漏了。
    func testChannelViewerIsReadOnlyAndCountOnly() throws {
        let a = Ability(user: try user(role: "cps_channel_viewer"))
        XCTAssertTrue(a.can(.cpsRead))
        XCTAssertTrue(a.can(.cpsChannelReadOwn))
        XCTAssertFalse(a.can(.cpsChannelUpload), "只读观察者不能录入日报")
        XCTAssertFalse(a.can(.cpsWrite))
        XCTAssertFalse(a.can(.exportData), "导出含金额全字段，后端对它 403")
        XCTAssertFalse(a.can(.aiUse))
        XCTAssertFalse(a.can(.agentUse), "比 cps_channel_user 还少 agent.use")
        XCTAssertTrue(a.cpsCountOnly, "必须置位，否则金额缺失会被当成 0 渲染")
    }

    /// countOnly 只对这一个角色成立——别的角色误置位会把金额藏起来。
    func testCountOnlyIsExclusiveToChannelViewer() throws {
        for role in ["admin", "supervisor", "cps_admin", "cps_ops", "cps_channel_user", "dept_manager"] {
            XCTAssertFalse(Ability(user: try user(role: role)).cpsCountOnly, "\(role) 不该是仅计数")
        }
    }

    func testEmptyAbilityForNilUser() {
        let a = Ability(user: nil)
        XCTAssertFalse(a.can(.dashboardRead))
        XCTAssertEqual(a, .empty)
    }
}
