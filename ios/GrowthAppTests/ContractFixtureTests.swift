import XCTest
@testable import GrowthApp

/// I-5 契约快照：夹具由后端 backend/test/contractFixtures.test.js 用**真实 controller** 生成，
/// 作为文件夹引用打进测试 bundle（project.yml → GrowthAppTests.sources）。
///
/// 这里断言两件事：
///   1. 解码不丢东西（逐行解码不应丢任何一行；关键对象不能被 try? 吞成 nil）；
///   2. **显示格式**：单位（比值 ×100）、null 显示「—」、v10 状态文案——H2 那类「后端是比值、
///      iOS 当百分数」的漂移会直接在这里红，而不是等决策者看到「退款率 0.0%」。
///
/// 后端改了响应形状：后端测试先红 → 重生成夹具 → 这里跟着跑。
final class ContractFixtureTests: XCTestCase {

    private func fixture(_ name: String) throws -> Data {
        let bundle = Bundle(for: Self.self)
        let dir = try XCTUnwrap(bundle.url(forResource: "contract-fixtures", withExtension: nil),
                                "测试 bundle 里没有 contract-fixtures 目录：检查 project.yml 的资源引用")
        return try Data(contentsOf: dir.appendingPathComponent("\(name).json"))
    }

    private func envelope<T: Decodable>(_ type: T.Type, _ name: String) throws -> T {
        let env = try JSONDecoder().decode(APIEnvelope<T>.self, from: fixture(name))
        XCTAssertEqual(env.code, 0)
        return try XCTUnwrap(env.data, "\(name).json 的 data 解不出来")
    }

    private func droppedDelta(_ body: () throws -> Void) rethrows -> Int {
        let before = DecodeDiagnostics.droppedTotal.values.reduce(0, +)
        try body()
        return DecodeDiagnostics.droppedTotal.values.reduce(0, +) - before
    }

    // MARK: /dashboard

    func testDashboardCompanyView() throws {
        let d = try envelope(DashboardData.self, "dashboard")
        let c = try XCTUnwrap(d.kpi_cards)
        XCTAssertEqual(d.selected_year, 2026)
        XCTAssertEqual(d.selected_quarter, "Q4")
        XCTAssertEqual(d.has_period_data, true)
        XCTAssertNotNil(c.total_gmv_rate)
        XCTAssertTrue(c.hasProfit, "公司视角有净利润行")
        XCTAssertNotEqual(Fmt.pct(c.total_profit_rate), "—")
        XCTAssertFalse(d.project_status_distribution?.isEmpty ?? true)
        // 团队部门不承担净利润：后端给 0/0/0 + status none，界面要显示「利润 —」而不是「利润 0%」
        let depts = try XCTUnwrap(c.dept_cards)
        XCTAssertFalse(depts.isEmpty)
        XCTAssertTrue(depts.allSatisfy { !$0.hasProfit })
    }

    func testDashboardDeptViewProfitIsDash() throws {
        let d = try envelope(DashboardData.self, "dashboard-dept")
        let c = try XCTUnwrap(d.kpi_cards, "利润为 null 时整个 kpi_cards 不能丢")
        XCTAssertNil(c.total_profit_rate)
        XCTAssertFalse(c.hasProfit)
        XCTAssertEqual(Fmt.pct(c.total_profit_rate), "—", "部门不承担净利润：显示「—」，不是「0%」")
    }

    // MARK: /dashboard/forecast（v10）

    func testForecastV10States() throws {
        let f = try envelope(DashForecast.self, "dashboard-forecast")
        let inds = try XCTUnwrap(f.indicators)
        XCTAssertEqual(f.model?.version, "v10")
        XCTAssertNotNil(ForecastPresentation.intervalSourceText(f.model?.interval_source))

        // 已锁定：全年已达成 → 不再显示概率
        let profit = try XCTUnwrap(inds.first { $0.name == "净利润" })
        let fy = try XCTUnwrap(profit.achievement?.full_year)
        XCTAssertTrue(fy.isLocked)
        XCTAssertEqual(ForecastPresentation.probabilityText(fy), "目标已达成 · 预测继续更新")
        XCTAssertEqual(profit.horizon("full_year")?.isLocked, true)
        XCTAssertEqual(profit.basis?.year_state, "locked")
        XCTAssertNotNil(fy.actual_ytd)

        // 待录入：本季概率为 null，原因单独给
        let member = try XCTUnwrap(inds.first { $0.name == "学习会员GMV" })
        XCTAssertNil(member.achievement?.current_quarter)
        XCTAssertEqual(member.achievement?.current_quarter_state?.state, "pending_entry")
        XCTAssertEqual(ForecastPresentation.quarterNote(member), "本季还没有录入，暂按先验")
        XCTAssertEqual(member.basis?.quarter_state, "pending_entry")

        // 正常：概率按整数百分比
        let gmv = try XCTUnwrap(inds.first { $0.name == "GMV" })
        let gfy = try XCTUnwrap(gmv.achievement?.full_year)
        XCTAssertFalse(gfy.isLocked)
        XCTAssertEqual(ForecastPresentation.probabilityText(gfy), "\(Int(gfy.prob_pct.rounded()))%")

        // 80% 区间、方法与数据断更字段都要解出来
        let h = try XCTUnwrap(gmv.horizon("current_quarter"))
        XCTAssertNotNil(h.p10); XCTAssertNotNil(h.p90)
        XCTAssertTrue(ForecastPresentation.intervalText(h, unit: gmv.unit)?.hasPrefix("80% 区间") == true)
        XCTAssertTrue(inds.contains { ($0.quarter_projection ?? []).contains { $0.p10 != nil && $0.p90 != nil } })
        let b = try XCTUnwrap(gmv.basis)
        XCTAssertNotNil(b.data_as_of)
        XCTAssertNotNil(b.interval_source)
        XCTAssertNotNil(b.method_label)
        XCTAssertNotNil(ForecastPresentation.methodLine(b))
    }

    // MARK: /projects 与今日变更

    func testProjectsCarryOverAndMembers() throws {
        var list: [Project] = []
        let dropped = try droppedDelta { list = try envelope(ListWrap<Project>.self, "projects").items }
        XCTAssertEqual(dropped, 0, "项目列表不应有解不出的行")
        XCTAssertFalse(list.contains { $0.name == "Q2 已完结项目" }, "往季已完成项目不能混进来")
        let carried = try XCTUnwrap(list.first { $0.name == "会员续费召回" })
        XCTAssertEqual(carried.carriedOverLabel, "承接 2026 Q3")
        let main = try XCTUnwrap(list.first { $0.name == "CPS投放精细化运营" })
        XCTAssertEqual(main.memberNames, ["苏泽鸿"])
        XCTAssertNil(main.carriedOverLabel)
        XCTAssertTrue(main.isContinuous)
        XCTAssertEqual(main.displayStatus, "待评估")
        XCTAssertNil(main.displayProgress, "旧 progress_pct 45 仅供追溯，不能显示成目标达成率")
        XCTAssertNil(main.progress_status)
        XCTAssertEqual(main.severe_warning, false)
        XCTAssertEqual(main.progressText, "未设置本期目标")
        XCTAssertEqual(main.goal_period?.quarter, "Q4")
        let risk = try XCTUnwrap(list.first { $0.name == "ASO 关键词扩量" })
        XCTAssertEqual(ProjectStaleness.days(risk), 5)
        XCTAssertEqual(risk.progress_status, "behind")
        XCTAssertEqual(risk.displayStatus, "需关注", "明确风险仍应关注，与旧百分比无关")
    }

    func testTodayQueueFromFixtures() throws {
        let list = try envelope(ListWrap<Project>.self, "projects").items
        let changes = try envelope(ListWrap<TodayChange>.self, "today-changes").items
        let updated = TodayQueue.updatedIDs(changes, liveIDs: Set(list.map(\.id)))
        let main = try XCTUnwrap(list.first { $0.name == "CPS投放精细化运营" })
        XCTAssertNotNil(updated[main.id], "今天改过的项目判为已更新")
        XCTAssertEqual(changes.first?.diffs?.first?.text, "进度 30%→45%")
        let open = list.filter { $0.status != "完成" }
        let groups = TodayQueue.groups(open)
        XCTAssertEqual(groups.map(\.owner), ["张三", "苏泽鸿"], "按负责人分组，组按首次出现排")
    }

    func testProjectRelationsUpdateLogs() throws {
        let r = try envelope(ProjectRelations.self, "project-relations")
        XCTAssertEqual(r.update_logs?.count, 2)
        XCTAssertEqual(r.update_logs?.first?.update_date, "2026-11-16")
        XCTAssertEqual(r.update_logs?.first?.historicalProgressText, "原口径 45%")
        XCTAssertEqual(r.counts?.update_logs, 2)
        XCTAssertEqual(r.action_items?.count, 1)
        XCTAssertEqual(r.risks?.count, 1)
    }

    // MARK: /cps/dashboard —— 比值 ×100

    func testCpsRatesAreRatios() throws {
        let d = try envelope(CpsDashboard.self, "cps-dashboard")
        let q = try XCTUnwrap(d.metrics(for: .quarter))
        // 夹具：本季成交 195 单（新签 135 + 续费 60），退款 6、客诉 3
        XCTAssertEqual(q.totalDeals, 195)
        XCTAssertEqual(q.refundRateText, "3.1%", "后端是比值 6/195，必须 ×100")
        XCTAssertEqual(q.complaintRateText, "1.5%")
        let y = try XCTUnwrap(d.metrics(for: .year))
        XCTAssertGreaterThan(y.actual_count, q.actual_count)
        XCTAssertGreaterThan(d.total?.actual_count ?? 0, y.actual_count, "total 是历史全量，不能拿来当期间数")
    }

    // MARK: /aso/dashboard —— 比值 ×100、T1

    func testAsoRatesAreRatios() throws {
        let d = try envelope(AsoDashboard.self, "aso-dashboard")
        let s = try XCTUnwrap(d.summary)
        // 夹具：4 个词，T3 去重 2 个、T1 去重 1 个
        XCTAssertEqual(s.optimized_keywords, 4)
        XCTAssertEqual(s.t3RateText, "50.0%")
        XCTAssertEqual(s.t1KeywordsText, "1")
        XCTAssertEqual(s.t1RateText, "25.0%")
        XCTAssertTrue(d.hasKeywordObservations)
    }

    // MARK: /notifications（notify 流字段：集成前为契约样例，见夹具 _pending_fields）

    func testNotificationsContract() throws {
        let list = try envelope(NotificationList.self, "notifications")
        XCTAssertEqual(list.items.count, 3)
        let alert = try XCTUnwrap(list.items.first { $0.type == "forecast_alert" })
        XCTAssertTrue(alert.critical)
        XCTAssertEqual(alert.reasonLabel, "阈值")
        XCTAssertEqual(alert.digestCount, 3)
        XCTAssertTrue(alert.canMute)
        XCTAssertEqual(alert.deepLink, .forecast)
        let risk = try XCTUnwrap(list.items.first { $0.type == "work_reminder" })
        XCTAssertEqual(risk.reasonLabel, "负责人")
        if case .project? = risk.deepLink {} else { XCTFail("项目风险通知应深链到项目详情") }
        let digest = try XCTUnwrap(list.items.first { $0.type == "digest" })
        XCTAssertFalse(digest.isUnread)
        XCTAssertFalse(digest.canMute, "没有告警键的通知不能标误报")
        XCTAssertEqual(digest.deepLink, .weeklyReports)
        XCTAssertTrue(list.items.allSatisfy { !$0.isArchived && $0.snoozedUntil == nil })
    }
}
