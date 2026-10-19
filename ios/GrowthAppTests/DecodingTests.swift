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

    // MARK: 长期运营口径：旧百分比不可充当目标达成率

    func testContinuousProjectWithoutGoalKeepsUnknown() throws {
        let p = try decode(Project.self, #"{"id":1,"name":"持续运营","management_mode":"continuous","progress_pct":99,"status":"进行中","goal_attainment_pct":null}"#)
        XCTAssertNil(p.displayProgress)
        XCTAssertEqual(p.displayStatus, "待评估")
        XCTAssertFalse(p.progressText.contains("99"))
        let fields = QuickUpdate.fields(original: p, progress: 99, status: "合作中", weeklyProgress: " 完成渠道复盘 ")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(fields)) as? [String: Any])
        XCTAssertNil(body["progress_pct"], "运营快速更新不能回写历史百分比")
        XCTAssertEqual(body["status"] as? String, "合作中")
        XCTAssertEqual(body["weekly_progress"] as? String, "完成渠道复盘")
    }

    func testContinuousGoalDecodesDecimalsAndActionDeadline() throws {
        let p = try decode(Project.self, #"{"id":1,"name":"持续运营","management_mode":"continuous","progress_pct":99,"status":"进行中","goal_attainment_pct":"60","operating_status":"正常运营","due_date":"2026-12-31","action_due_date":"2026-10-23","cycle_goal":{"year":2026,"quarter":"Q4","metric_name":"有效渠道","target_value":"20","actual_value":"12","unit":"家","checkpoint_value":"10","checkpoint_date":"2026-10-19"}}"#)
        XCTAssertEqual(p.displayProgress, 60)
        XCTAssertEqual(p.displayStatus, "正常运营")
        XCTAssertEqual(p.cycle_goal?.actual_value, 12)
        XCTAssertEqual(p.actionDueDate, "2026-10-23")
        XCTAssertTrue(p.progressText.contains("12 / 20"))
        XCTAssertFalse(p.progressText.contains("99"))
    }

    func testOperatingTodayQueueUsesActionDeadlineAndEvaluatedRisk() throws {
        let p = try decode(Project.self, #"{"id":1,"name":"运营","management_mode":"continuous","status":"进行中","operating_status":"需关注","due_date":"2026-12-31","action_due_date":"2026-10-19"}"#)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(secondsFromGMT: 0))
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-10-19T12:00:00Z"))
        XCTAssertTrue(TodayQueue.isDueToday(p, now: now, calendar: calendar))
        XCTAssertTrue(TodayQueue.isRisky(p), "检查点评估需关注也应进入风险筛选")
        let noAction = try decode(Project.self, #"{"id":2,"name":"运营","management_mode":"continuous","status":"进行中","due_date":"2026-10-19"}"#)
        XCTAssertFalse(TodayQueue.isDueToday(noAction, now: now, calendar: calendar), "历史项目截止日不能当成运营动作到期日")
    }

    func testLegacyDeliveryStillUpdatesProgress() throws {
        let p = try decode(Project.self, #"{"id":2,"name":"一次性交付","progress_pct":45,"status":"进行中","due_date":"2026-12-31"}"#)
        XCTAssertFalse(p.isContinuous)
        XCTAssertEqual(p.displayProgress, 45)
        XCTAssertEqual(p.displayStatus, "进行中")
        XCTAssertEqual(p.actionDueDate, "2026-12-31")
        let fields = QuickUpdate.fields(original: p, progress: 50, status: "进行中", weeklyProgress: "")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(fields)) as? [String: Any])
        XCTAssertEqual(body["progress_pct"] as? Int, 50)
    }

    func testHistoricalGoalSnapshotDoesNotUseCurrentActuals() throws {
        let old = try decode(ProjectUpdateLog.self, #"{"id":1,"progress_pct":80}"#)
        XCTAssertEqual(old.historicalProgressText, "原口径 80%")
        let log = try decode(ProjectUpdateLog.self, #"{"id":2,"management_mode":"continuous","progress_pct":80,"cycle_goal_snapshot":"{\"year\":2026,\"quarter\":\"Q3\",\"goal\":{\"year\":2026,\"quarter\":\"Q3\",\"metric_name\":\"渠道\",\"target_value\":20,\"actual_value\":8}}"}"#)
        XCTAssertTrue(log.historicalProgressText?.contains("8 / 20") == true)
        XCTAssertTrue(log.historicalProgressText?.contains("Q3") == true)
        let missing = try decode(ProjectUpdateLog.self, #"{"id":3,"management_mode":"continuous","progress_pct":80,"cycle_goal_snapshot":"invalid"}"#)
        XCTAssertEqual(missing.historicalProgressText, "本期目标未记录 · 待评估")
    }

    func testReportSnapshotKeepsNewAndHistoricalMeanings() throws {
        let report = try decode(ReportProject.self, #"{"id":1,"management_mode":"continuous","progress_pct":80,"status":"进行中","operating_status":"待评估","project_progress_text":"本期目标待完善"}"#)
        XCTAssertEqual(report.progressText, "本期目标待完善")
        XCTAssertEqual(report.displayStatus, "待评估")
        let old = try decode(ReportProject.self, #"{"id":2,"progress_pct":80,"status":"进行中"}"#)
        XCTAssertEqual(old.progressText, "历史进度 80%")
        XCTAssertEqual(old.displayStatus, "进行中")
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

    // MARK: v1.30 —— CPS 金额脱敏（服务端把金额键整个删掉）

    /// 关键区分：金额键缺失必须解成 nil，**不能兜成 0**。
    /// 兜成 0 会让渠道只读账号看到「实收 ¥0」，把"无权限"读成"零收入"。
    func testMaskedAmountsDecodeToNilNotZero() throws {
        let masked = try decode(CpsMetrics.self, """
        {"actual_count": 42, "effective_count": 40, "new_sign": 30, "renewal": 12,
         "refund_rate": 0.032, "complaint_rate": 0.0238, "complaints": 1}
        """)
        // 后端 cpsDashboardService.aggregate() 给的是比值（refunds / totalDeals），不是百分数。
        // 旧夹具写 1.5 把错误口径固化了：iOS 直接 "%.1f%%" 会把 3.2% 显示成「0.0%」。
        XCTAssertEqual(masked.refundRateText, "3.2%", "比值必须 ×100 再显示")
        XCTAssertEqual(masked.complaintRateText, "2.4%")
        XCTAssertNil(masked.actual_amount, "键缺失要是 nil，兜 0 会被显示成零收入")
        XCTAssertNil(masked.effective_amount)
        XCTAssertEqual(masked.actual_count, 42, "订单数照常可见")

        let full = try decode(CpsMetrics.self, """
        {"actual_count": 42, "actual_amount": "12345.67", "effective_count": 40,
         "effective_amount": 12000, "new_sign": 30, "renewal": 12,
         "refund_rate": 0.015, "complaint_rate": 0.002, "complaints": 1}
        """)
        XCTAssertEqual(full.actual_amount ?? 0, 12345.67, accuracy: 0.001, "DECIMAL 字符串仍要解出来")
        XCTAssertEqual(full.effective_amount, 12000)
    }

    func testMaskedTrendAndRankAndDoD() throws {
        let trend = try decode([CpsTrendPoint].self, #"[{"date":"2026-07-29","count":7}]"#)
        XCTAssertNil(trend.first?.amount, "趋势金额被剥离时应为 nil，界面据此改画单数")
        XCTAssertEqual(trend.first?.count, 7)

        let rank = try decode(CpsChannelRank.self, #"{"channel_id":3,"channel_name":"渠道A"}"#)
        XCTAssertNil(rank.actual_amount, "渠道排行只有金额一个维度，nil 时整卡不渲染")

        let dod = try decode(CpsDoD.self, #"{"current_date":"2026-07-29","compare_date":"2026-07-28","actual_count_delta":-3}"#)
        XCTAssertNil(dod.actual_amount_delta)
        XCTAssertEqual(dod.actual_count_delta, -3, "无金额时日环比靠单数说话")
    }

    // MARK: v1.31 —— 目标达成概率

    func testAchievementDecodes() throws {
        let ind = try decode(DashIndicator.self, """
        {"name":"GMV","unit":"元",
         "achievement":{
           "current_quarter":{"target":1000000,"prob_pct":63.42,"gap":-52000},
           "full_year":{"target":5000000,"prob_pct":31.5,"gap":880000}},
         "quarter_projection":[
           {"quarter":"Q1","value":900000,"p25":null,"p75":null,"target":800000,"is_actual":true,"is_current":false},
           {"quarter":"Q3","value":1100000,"p25":880000,"p75":1320000,"target":1000000,"is_actual":false,"is_current":true}]}
        """)
        let fy = try XCTUnwrap(ind.achievement?.full_year)
        XCTAssertEqual(fy.prob_pct, 31.5)
        XCTAssertEqual(fy.gap, 880000, "gap>0 是缺口")
        XCTAssertEqual(ind.achievement?.current_quarter?.gap, -52000, "gap<0 是富余")

        let proj = try XCTUnwrap(ind.quarter_projection)
        XCTAssertNil(proj[0].p25, "已完成季度没有置信区间，后端给 null")
        XCTAssertEqual(proj[1].p25, 880000)
        XCTAssertEqual(proj[1].p75, 1320000)
        XCTAssertEqual(proj[0].target, 800000, "target 是新增字段，之前整个没解")
    }

    /// target<=0 时后端整个 achievement 子对象为 null —— 不能崩，且 UI 该隐藏。
    func testAchievementAbsentIsTolerated() throws {
        let ind = try decode(DashIndicator.self,
                             #"{"name":"参考指标","achievement":{"current_quarter":null,"full_year":null}}"#)
        XCTAssertNil(ind.achievement?.full_year)
        let old = try decode(DashIndicator.self, #"{"name":"旧后端没有这个字段"}"#)
        XCTAssertNil(old.achievement, "对接旧后端不能崩")
    }

    /// 指标页「预计收官」用的是 current_quarter_close（本季 P50），不是 full_year。
    /// 拿全年值去比季度目标会得出荒谬结论，这两个字段都必须解出来。
    func testDeptIndicatorHasQuarterCloseAndFullYear() throws {
        let g = try decode(DashDeptGroup.self, """
        {"dept_id":7,"dept_name":"运营组","indicators":[
          {"name":"GMV","unit":"元","current_quarter_close":320000,"full_year":1250000,
           "confidence":"medium","attainment_pct":88.5}]}
        """)
        let ind = try XCTUnwrap(g.indicators?.first)
        XCTAssertEqual(ind.current_quarter_close, 320000)
        XCTAssertEqual(ind.full_year, 1250000)
        XCTAssertEqual(ind.attainment_pct, 88.5)

        let map = MetricsVM.buildMap(try decode(DashForecast.self, """
        {"dept_groups":[{"dept_id":7,"dept_name":"运营组","indicators":[
          {"name":"GMV","current_quarter_close":320000,"full_year":1,"confidence":"high"}]}]}
        """))
        XCTAssertEqual(map["7||GMV"]?.close, 320000, "键必须是 dept_id||indicator_name，与 web 一致")
        XCTAssertNil(map["7||不存在"], "对不上就不显示标签，不能张冠李戴")
    }

    // MARK: factors 编码 —— growth 0 与 null 是两种语义

    /// 后端 normalizeFactors：null → 用历史环比增速；0 → 强制增速归零。
    /// iOS 曾无条件传 0，等于滑块没动就把历史增长抹平，和 web 数字对不上。
    func testNeutralFactorsOmitGlobalGrowth() throws {
        let data = try JSONEncoder().encode(DashForecastBody(factors: .neutral))
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let factors = try XCTUnwrap(obj["factors"] as? [String: Any])
        XCTAssertNil(factors["global_growth"], "nil 必须整键省略，让后端走历史增速")
        XCTAssertEqual(factors["scenario"] as? String, "neutral")
        XCTAssertEqual(factors["season_factor"] as? Double, 1)

        let explicit = DashFactors(scenario: "optimistic", global_growth: 12, season_factor: 1.1, event_pct: 5)
        let obj2 = try XCTUnwrap(JSONSerialization.jsonObject(
            with: try JSONEncoder().encode(DashForecastBody(factors: explicit))) as? [String: Any])
        XCTAssertEqual((obj2["factors"] as? [String: Any])?["global_growth"] as? Double, 12,
                       "用户真的拖了滑块时必须照原值发出去")
    }

    // MARK: 登录 vs /auth/me 的部门键拼写

    /// `/auth/login` 手搓对象用小写 `department`，`/auth/me` 走 Sequelize 用大写 `Department`。
    /// 只认大写会让登录后部门名一直空着，直到重启才出现。
    func testCurrentUserAcceptsBothDepartmentSpellings() throws {
        let fromMe = try decode(CurrentUser.self,
            #"{"id":1,"username":"u","name":"张三","role":"admin","Department":{"id":2,"name":"增长组"}}"#)
        XCTAssertEqual(fromMe.Department?.name, "增长组")

        let fromLogin = try decode(CurrentUser.self,
            #"{"id":1,"username":"u","name":"张三","role":"admin","department":{"id":2,"name":"增长组"}}"#)
        XCTAssertEqual(fromLogin.Department?.name, "增长组", "登录响应的小写键也必须认")

        let none = try decode(CurrentUser.self, #"{"id":1,"username":"u","name":"张三","role":"admin"}"#)
        XCTAssertNil(none.Department)
    }

    // MARK: I-0 口径热修（2026-10-17）

    /// 没有成交时后端的 0 不是「零退款」，是「没有可算的分母」——显示「—」。
    func testCpsRatesWithoutDealsShowDash() throws {
        let m = try decode(CpsMetrics.self, #"{"actual_count":0,"new_sign":0,"renewal":0,"refund_rate":0,"complaint_rate":0}"#)
        XCTAssertEqual(m.refundRateText, "—")
        XCTAssertEqual(m.complaintRateText, "—")
    }

    /// CPS 卡片必须是期间口径：本季读 quarterly、本年读 yearly，绝不退回历史全量 total。
    func testCpsPeriodNeverFallsBackToAllTimeTotal() throws {
        let d = try decode(CpsDashboard.self, """
        {"total":{"actual_count":9999},"quarterly":{"actual_count":120},"yearly":{"actual_count":480}}
        """)
        XCTAssertEqual(d.metrics(for: .quarter)?.actual_count, 120)
        XCTAssertEqual(d.metrics(for: .year)?.actual_count, 480)
        let onlyTotal = try decode(CpsDashboard.self, #"{"total":{"actual_count":9999}}"#)
        XCTAssertNil(onlyTotal.metrics(for: .quarter), "没有期间数据时宁可显示空，也不能把全量累计当本季")
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        let oct = cal.date(from: DateComponents(year: 2026, month: 10, day: 17))!
        XCTAssertEqual(CpsPeriod.quarter.range(now: oct, calendar: cal).start, "2026-10-01")
        XCTAssertEqual(CpsPeriod.quarter.range(now: oct, calendar: cal).end, "2026-12-31")
        XCTAssertEqual(CpsPeriod.year.range(now: oct, calendar: cal).start, "2026-01-01")
        XCTAssertEqual(CpsPeriod.quarter.label(now: oct, calendar: cal), "本季 2026 Q4 · 10/01–12/31")
    }

    /// ASO 到榜率是比值；v1.91 主口径是 T1；分母为 0 → null → 「—」。
    func testAsoRatesAreRatiosAndNullStaysDash() throws {
        let d = try decode(AsoDashboard.self, """
        {"summary":{"optimized_keywords":200,"t3_keywords":31,"t3_rate":0.155,"t1_keywords":8,"t1_rate":0.04,
                    "t1_2_keywords":5,"t1_2_rate":0.025,"total_volume":10,"total_cost":0}}
        """)
        let s = try XCTUnwrap(d.summary)
        XCTAssertEqual(s.t3RateText, "15.5%")
        XCTAssertEqual(s.t1RateText, "4.0%")
        XCTAssertEqual(s.t1KeywordsText, "8")
        let empty = try decode(AsoSummary.self, #"{"optimized_keywords":0,"t3_keywords":0,"t3_rate":null,"t1_keywords":0,"t1_rate":null}"#)
        XCTAssertNil(empty.t3_rate, "分母为 0 的 null 不能被兜成 0")
        XCTAssertEqual(empty.t3RateText, "—")
        XCTAssertEqual(empty.t1RateText, "—")
        let legacy = try decode(AsoSummary.self, #"{"optimized_keywords":3,"t3_keywords":1,"t3_rate":0.3333}"#)
        XCTAssertEqual(legacy.t1KeywordsText, "—", "旧后端没有 T1 字段时显示「—」，不显示 0")
    }

    /// 本视角没有净利润行：后端 total_profit_rate=null + status none，不能显示「利润完成率 0%」。
    func testProfitRateNullStaysNil() throws {
        let d = try decode(DashboardData.self, """
        {"kpi_cards":{"total_gmv_rate":64.2,"total_gmv_target":1000,"total_gmv_actual":642,
          "total_profit_rate":null,"total_profit_target":null,"total_profit_actual":null,
          "total_profit_status":"none","risk_project_count":1,"due_this_week_count":0}}
        """)
        let c = try XCTUnwrap(d.kpi_cards, "缺利润字段不能让整个 kpi_cards 丢失")
        XCTAssertNil(c.total_profit_rate)
        XCTAssertFalse(c.hasProfit)
        XCTAssertEqual(c.total_gmv_rate, 64.2)
        XCTAssertEqual(Fmt.pct(c.total_profit_rate), "—")
    }

    /// 项目列表带季度查询时，往季未完成的项目带 carried_over 标记。
    func testProjectCarriedOverAndMembers() throws {
        let p = try decode(Project.self, """
        {"id":5,"name":"CPS投放精细化运营","status":"进行中","quarter":"Q3","year":2026,"progress_pct":40,
         "carried_over":true,"days_since_update":4,"members":[{"id":3,"name":"苏泽鸿"},{"id":9,"name":null}],
         "member_user_ids":[3,9]}
        """)
        XCTAssertTrue(p.isCarriedOver)
        XCTAssertEqual(p.carriedOverLabel, "承接 2026 Q3")
        XCTAssertEqual(p.days_since_update, 4)
        XCTAssertEqual(p.memberNames, ["苏泽鸿"])
        let normal = try decode(Project.self, #"{"id":6,"name":"x","status":"进行中","quarter":"Q4","carried_over":false}"#)
        XCTAssertNil(normal.carriedOverLabel)
    }

    /// 逐行解码：一行坏数据只丢这一行，不再让整列表变空。
    func testListWrapDropsOnlyMalformedRows() throws {
        let w = try decode(ListWrap<ManagedUser>.self, """
        [{"id":1,"username":"a","name":"甲","role":"admin"},{"id":"oops"},{"id":3,"username":"c","name":"丙","role":"dept_staff"}]
        """)
        XCTAssertEqual(w.items.map(\.id), [1, 3])
        XCTAssertEqual(w.droppedCount, 1)
        let wrapped = try decode(ListWrap<ActionItem>.self, #"{"list":[{"id":1,"title":"a"},{"title":"no id"}],"total":2}"#)
        XCTAssertEqual(wrapped.items.count, 1)
        XCTAssertEqual(wrapped.droppedCount, 1)
    }
}
