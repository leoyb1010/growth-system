import XCTest
@testable import GrowthApp

/// 这个 App 的主要失效模式是**静默解码失败**：几乎每个模型都用逐字段 `try?` + `?? 默认值`，
/// 所以后端一改形状，界面表现是「卡片空白」而不是报错，没人会发现。
///
/// 已经踩过三次：
///   · week_focus 后端是数组、iOS 按对象解 → 本周关注卡从上线起就没渲染过；
///   · CurrentUser 的部门键是大写 Department、iOS 写成小写 → 部门名永远为空；
///   · 周报 preview 字段没建模 → 部门用户以为报告存上了。
///
/// 下面每个用例都用后端真实产出的形状，断言解出来的字段是**饱满**的。
final class DecodingTests: XCTestCase {

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    // MARK: week_focus —— 后端 dashboardController.js:301/369 返回数组

    func testWeekFocusDecodesAsArray() throws {
        let d = try decode(DashboardData.self, """
        {"time_progress": 62.5,
         "week_focus": [
           {"type":"due_soon","text":"3个项目本周到期","count":3},
           {"type":"deviation","text":"运营组GMV完成率落后于时间进度","count":1},
           {"type":"stale","text":"5项重点工作超过3天未更新","count":5}
         ]}
        """)
        XCTAssertEqual(d.week_focus?.count, 3, "week_focus 是数组；按对象解会静默变 nil")
        XCTAssertEqual(d.week_focus?.first?.type, "due_soon")
        XCTAssertEqual(d.week_focus?.last?.count, 5)
    }

    /// id 必须在解码时定死。原来是计算属性，每次读取重算，会打乱 ForEach 的 diff。
    func testWeekFocusIDIsStable() throws {
        let d = try decode(DashboardData.self,
                           #"{"week_focus":[{"type":"stale","text":"x","count":1}]}"#)
        let item = try XCTUnwrap(d.week_focus?.first)
        XCTAssertEqual(item.id, item.id)
        XCTAssertEqual(item.id, "stale|x")
    }

    // MARK: business_cards —— 后端 v1.29.1 起返回，参考指标 rate 为 null

    func testBusinessCardsReferenceIndicatorKeepsNilRate() throws {
        // KpiCards 的 8 个数值字段都是非可选 + 属性包装器：缺任意一个，整个 kpi_cards
        // 会被上层的 try? 吞成 nil，首页英雄区直接消失。所以这里必须给全。
        let d = try decode(DashboardData.self, """
        {"kpi_cards": {
           "total_gmv_rate": 80, "total_gmv_target": 1500, "total_gmv_actual": 1200,
           "total_profit_rate": 75, "total_profit_target": 400, "total_profit_actual": 300,
           "risk_project_count": 2, "due_this_week_count": 3,
           "business_cards": [
           {"key":"cps","title":"CPS","indicator":"CPS GMV","target":1200,"actual":980,
            "unit":"万元","reference":false,"rate":81.7,"status":"warning"},
           {"key":"study_member","title":"学习会员","indicator":"学习会员GMV","target":500,
            "actual":430,"unit":"万元","reference":true,"rate":null,"status":"default"}
        ]}}
        """)
        let cards = try XCTUnwrap(d.kpi_cards?.business_cards)
        XCTAssertEqual(cards.count, 2)

        XCTAssertEqual(cards[0].rate, 81.7)
        XCTAssertFalse(cards[0].isReference)

        // 关键：rate = null 必须解成 nil，不能被 FlexibleDouble 兜底成 0——
        // 否则「参考指标」会显示成「完成率 0%」。
        XCTAssertNil(cards[1].rate, "reference 指标的 rate 是 null，不能变成 0")
        XCTAssertTrue(cards[1].isReference)
        XCTAssertEqual(cards[1].actual, 430)
        XCTAssertEqual(cards[1].unitText, "万元")
    }

    // MARK: CurrentUser —— Sequelize 关联无别名，键是大写 Department

    func testCurrentUserDecodesCapitalisedDepartment() throws {
        let u = try decode(CurrentUser.self, """
        {"id":7,"username":"lisi","name":"李四","role":"dept_staff",
         "Department":{"id":2,"name":"运营组"}}
        """)
        XCTAssertEqual(u.Department?.name, "运营组", "后端序列化的键是大写 Department")
        XCTAssertEqual(u.displayRole, "部门成员")
        XCTAssertFalse(u.isSuperAdmin)
    }

    // MARK: 周报 preview

    func testWeeklyReportPreviewFlag() throws {
        let dept = try decode(WeeklyReportContent.self,
                              #"{"id":null,"preview":true,"week_start":"2026-07-20"}"#)
        XCTAssertTrue(dept.preview)
        XCTAssertNil(dept.id, "预览不入库，没有 id，配图/导出都不可用")

        let admin = try decode(WeeklyReportContent.self,
                               #"{"id":42,"week_start":"2026-07-20","week_conclusion":"本周 GMV 达成 92%"}"#)
        XCTAssertFalse(admin.preview, "正常周报没有 preview 字段，应默认为 false")
        XCTAssertEqual(admin.id, 42)
        XCTAssertEqual(admin.week_conclusion, "本周 GMV 达成 92%")
    }

    // MARK: 宽松数值 —— 后端 DECIMAL 有时给字符串

    func testFlexibleNumbersAcceptStringsFromDecimalColumns() throws {
        let k = try decode(KpiItem.self, """
        {"id":"3","indicator_name":"CPS GMV","unit":"万元",
         "target":"1200.50","actual":980,"completion_rate":"81.67","time_progress":62.5,
         "Department":{"id":1,"name":"拓展组"}}
        """)
        XCTAssertEqual(k.id, 3)
        XCTAssertEqual(k.target, 1200.50, accuracy: 0.001)
        XCTAssertEqual(k.actual, 980, accuracy: 0.001)
        XCTAssertEqual(k.completion_rate, 81.67, accuracy: 0.001)
        XCTAssertEqual(k.deptName, "拓展组")
    }

    // MARK: 列表包装 —— 后端有时给裸数组，有时给 {list/data, total}

    func testListWrapAcceptsBothShapes() throws {
        let bare = try decode(ProjectListResponse.self,
                              #"[{"id":1,"name":"A","status":"进行中"}]"#)
        XCTAssertEqual(bare.list.count, 1)

        let wrapped = try decode(ProjectListResponse.self,
                                 #"{"list":[{"id":1,"name":"A","status":"进行中"},{"id":2,"name":"B","status":"风险"}],"total":2}"#)
        XCTAssertEqual(wrapped.list.count, 2)
        XCTAssertEqual(wrapped.total, 2)
        XCTAssertEqual(wrapped.list[1].status, "风险")
    }

    // MARK: JSONValue —— 取代 AnyCodable 的关键理由

    /// AnyCodable 遇到数组/字典会走 `default: encodeNil()`，把值静默变成 null 发出去。
    /// JSONValue 必须能真正编码它们。
    func testJSONValueEncodesNestedStructures() throws {
        let body: [String: JSONValue] = [
            "status": "done",
            "progress_pct": 60,
            "tags": .array(["a", "b"]),
            "meta": .object(["nested": true]),
        ]
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        let data = try enc.encode(body)
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])

        XCTAssertEqual(obj["status"] as? String, "done")
        XCTAssertEqual(obj["progress_pct"] as? Int, 60)
        XCTAssertEqual(obj["tags"] as? [String], ["a", "b"], "数组不能变成 null")
        XCTAssertEqual((obj["meta"] as? [String: Any])?["nested"] as? Bool, true, "字典不能变成 null")
    }

    /// 乐观锁令牌必须原样出现在请求体里，否则后端 400。
    func testQuickUpdateBodyCarriesUpdatedAt() throws {
        var body: [String: JSONValue] = ["progress_pct": 60, "status": "进行中"]
        body["updated_at"] = JSONValue("2026-07-20T11:22:33.000Z")
        let data = try JSONEncoder().encode(body)
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(obj["updated_at"] as? String, "2026-07-20T11:22:33.000Z")
    }
}
