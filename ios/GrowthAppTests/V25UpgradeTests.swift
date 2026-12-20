import XCTest
import SwiftUI
@testable import GrowthApp

/// v2.5.0 完整业务、契约解码、热力图算法、三档自适应断点与渲染回归测试。
final class V25UpgradeTests: XCTestCase {

    // MARK: - 1. 三档自适应断点（iPhone / iPhone Duo 展开态 / iPad Pro 横屏）

    func testAdaptiveTierResolution() {
        XCTAssertEqual(AdaptiveTier.resolve(width: 390, hClass: .compact), .compact)
        XCTAssertEqual(AdaptiveTier.resolve(width: 507, hClass: .compact), .compact)
        XCTAssertEqual(AdaptiveTier.resolve(width: 560, hClass: .compact), .duoExpanded)
        XCTAssertEqual(AdaptiveTier.resolve(width: 720, hClass: .regular), .duoExpanded)
        XCTAssertEqual(AdaptiveTier.resolve(width: 959, hClass: .regular), .duoExpanded)
        XCTAssertEqual(AdaptiveTier.resolve(width: 960, hClass: .regular), .wide)
        XCTAssertEqual(AdaptiveTier.resolve(width: 1366, hClass: .regular), .wide)
        XCTAssertEqual(AdaptiveTier.resolve(width: 0, hClass: .regular), .wide)
        XCTAssertEqual(AdaptiveTier.resolve(width: 0, hClass: .compact), .compact)
    }

    // MARK: - 2. 路由与 CPS 子页签解析

    func testNewDeepLinksAndCpsSubTabMapping() {
        XCTAssertEqual(DeepLink.parse("/aso"), .aso)
        XCTAssertEqual(DeepLink.parse("/kpis"), .metrics)
        XCTAssertEqual(DeepLink.parse("/monthly-tasks"), .monthlyTasks)
        XCTAssertEqual(DeepLink.parse("/achievements"), .achievements)
        XCTAssertEqual(DeepLink.parse("/risks"), .risks)
        XCTAssertEqual(DeepLink.parse("/risk-register"), .risks)
        XCTAssertEqual(DeepLink.parse("/insights"), .insights)
        XCTAssertEqual(DeepLink.parse("/cps?tab=war-room"), .cps(tab: "war-room"))
        XCTAssertEqual(CpsSubTab.fromDeepLink("war-room"), .warRoom)
        XCTAssertEqual(CpsSubTab.fromDeepLink("research"), .research)
        XCTAssertEqual(CpsSubTab.fromDeepLink("sentinel"), .research)
        XCTAssertEqual(CpsSubTab.fromDeepLink("admin"), .admin)
        XCTAssertEqual(CpsSubTab.fromDeepLink("alerts"), .alerts)
        XCTAssertEqual(CpsSubTab.fromDeepLink("forecast"), .forecast)
        XCTAssertEqual(CpsSubTab.fromDeepLink("metrics"), .metrics)
        XCTAssertNil(CpsSubTab.fromDeepLink("nonexistent"))
    }

    // MARK: - 3. 热力图核心逻辑（期间范围 + 日环比判定 + 5 档金额分位）

    func testHeatmapPeriodRange() {
        let q2 = ReportingPeriod(year: 2026, quarter: "Q2", mode: "quarter")
        let rQ2 = HeatmapLogic.periodRange(for: q2)
        XCTAssertEqual(rQ2.start, "2026-04-01")
        XCTAssertEqual(rQ2.end, "2026-06-30")

        let yr = ReportingPeriod(year: 2026, quarter: "Q4", mode: "year")
        let rYr = HeatmapLogic.periodRange(for: yr)
        XCTAssertEqual(rYr.start, "2026-01-01")
        XCTAssertEqual(rYr.end, "2026-12-31")
    }

    func testHeatmapAmountAndChangeVisuals() throws {
        let rows: [CpsTrendPoint] = [
            try JSONDecoder().decode(CpsTrendPoint.self, from: Data(#"{"date":"2026-10-01","amount":10000,"count":50}"#.utf8)),
            try JSONDecoder().decode(CpsTrendPoint.self, from: Data(#"{"date":"2026-10-02","amount":12000,"count":60}"#.utf8)),
            try JSONDecoder().decode(CpsTrendPoint.self, from: Data(#"{"date":"2026-10-03","amount":12010,"count":60}"#.utf8)),
            try JSONDecoder().decode(CpsTrendPoint.self, from: Data(#"{"date":"2026-10-04","amount":8000,"count":40}"#.utf8)),
            try JSONDecoder().decode(CpsTrendPoint.self, from: Data(#"{"date":"2026-10-05","amount":25000,"count":120}"#.utf8)),
        ]
        let period = ReportingPeriod(year: 2026, quarter: "Q4", mode: "quarter")
        let days = HeatmapLogic.buildDays(period: period, rows: rows, cutoff: "2026-10-05")
        let byDate = Dictionary(uniqueKeysWithValues: days.map { ($0.date, $0) })
        XCTAssertEqual(byDate["2026-10-01"]?.state, .value)
        XCTAssertEqual(byDate["2026-10-06"]?.state, .future)

        let positives = days.compactMap(\.value).filter { $0 > 0 }.sorted()
        let vLow = HeatmapLogic.amountVisual(value: byDate["2026-10-04"]?.value, positiveSorted: positives)
        let vHigh = HeatmapLogic.amountVisual(value: byDate["2026-10-05"]?.value, positiveSorted: positives)
        XCTAssertEqual(vHigh.tone, .up)
        XCTAssertGreaterThanOrEqual(vHigh.tier, vLow.tier)

        // 日环比：首日无前日不可比；10-02 涨 +20% 应为 up；10-03 涨 +0.08% 在 ±0.5% 内为 neutral；10-04 跌 -33% 为 down
        let d1 = try XCTUnwrap(byDate["2026-10-01"])
        let d2 = try XCTUnwrap(byDate["2026-10-02"])
        let d3 = try XCTUnwrap(byDate["2026-10-03"])
        let d4 = try XCTUnwrap(byDate["2026-10-04"])

        let c1 = HeatmapLogic.changeVisual(day: d1, previous: nil)
        XCTAssertFalse(c1.comparable)

        let c2 = HeatmapLogic.changeVisual(day: d2, previous: d1)
        XCTAssertTrue(c2.comparable)
        XCTAssertEqual(c2.tone, .up)

        let c3 = HeatmapLogic.changeVisual(day: d3, previous: d2)
        XCTAssertTrue(c3.comparable)
        XCTAssertEqual(c3.tone, .neutral)

        let c4 = HeatmapLogic.changeVisual(day: d4, previous: d3)
        XCTAssertTrue(c4.comparable)
        XCTAssertEqual(c4.tone, .down)
    }

    // MARK: - 4. 后端契约解码（含历史缺陷修复回归 + 新模型）

    func testCpsChannelRankDecodesBothAmountAndActualAmount() throws {
        let j1 = #"{"channel_id":1,"channel_name":"抖音信息流","amount":285000.5}"#
        let r1 = try JSONDecoder().decode(CpsChannelRank.self, from: Data(j1.utf8))
        XCTAssertEqual(r1.actual_amount ?? 0, 285000.5, accuracy: 0.01)

        let j2 = #"{"channel_id":2,"channel_name":"微信广告","actual_amount":"142000"}"#
        let r2 = try JSONDecoder().decode(CpsChannelRank.self, from: Data(j2.utf8))
        XCTAssertEqual(r2.actual_amount ?? 0, 142000, accuracy: 0.01)
    }

    func testWarRoomAndSentinelDecoding() throws {
        let wrJson = """
        {
          "brief":{"brief_date":"2026-11-24","mode":"ai","headline":"新签稳健增长","body":"昨日实收环比上涨 8.2%"},
          "kpis":{"actual_amount":185000,"actual_amount_vs_7d_pct":8.2,"new_sign":240,"new_sign_vs_7d_pct":5.4,"terminate":42,"terminate_per_new_pct":17.5,"quarter":{"label":"Q4 预测","p50":12000000,"realized_pct":62.5}},
          "problems":[{"id":1,"insight_type":"problem","priority":"P0","title":"某渠道退订抬头","evidence":"连续3天上升","impact_amount":-35000,"seen_days":3}],
          "scenarios":[{"ref":"s1","label":"新签 +20%","target_month":"2026-12","value":4800000,"delta":420000}],
          "unit_economics":{"ok":true,"ltv_gross":188.5,"ltv_net":162.0,"share_masked":false,"channel_value":90.0,"our_value":72.0},
          "actions":[{"id":10,"title":"排查渠道A退订","owner_name":"张三","status":"open","review_date":"2026-11-30"}],
          "can_admin":true
        }
        """
        let wr = try JSONDecoder().decode(CpsWarRoomData.self, from: Data(wrJson.utf8))
        XCTAssertEqual(wr.brief?.mode, "ai")
        XCTAssertEqual(wr.kpis?.quarter?.realized_pct, 62.5)
        XCTAssertEqual(wr.problems?.first?.seen_days, 3)
        XCTAssertEqual(wr.unit_economics?.ltv_net, 162.0)
        XCTAssertEqual(wr.actions?.first?.title, "排查渠道A退订")

        let sentinelJson = """
        {
          "date":"2026-11-24","baseline_days":14,"no_data":false,
          "anomalies":[{"scope":"整体","metric":"actual_amount","metric_label":"实收金额","value":120000,"baseline":150000,"pct_change":-20.0,"is_bad":true,"persist_days":2,"by_channel":[{"name":"渠道A","delta":-25000,"share_pct":83}]}],
          "stale_channels":[{"channel":"渠道C","last_date":"2026-11-20","days":4}],
          "redline":{"rolling_days":30,"summary":{"total":2,"over":1,"near":0},"channels":[{"pay_channel_id":1,"pay_channel":"支付宝直连","status":"over","rolling_rate_bp":48.2,"redline_bp":40.0,"days_to_redline":0}]},
          "upcoming_intel":[{"id":7,"title":"平台抽佣规则调整","type_label":"行业政策","effective_date":"2026-12-01","days_left":6,"impact_level":"high"}]
        }
        """
        let s = try JSONDecoder().decode(CpsSentinelData.self, from: Data(sentinelJson.utf8))
        XCTAssertEqual(s.anomalies?.first?.by_channel?.first?.share_pct, 83)
        XCTAssertEqual(s.redline?.channels?.first?.status, "over")
        XCTAssertEqual(s.upcoming_intel?.first?.days_left, 6)
    }

    func testHealthCheckLoopSearchAndOptimisticLockFieldsDecoding() throws {
        let hcJson = """
        {"id":9,"project_id":42,"confidence":"高","root_cause":"渠道素材迭代滞后","followthrough":{"fulfilled":false,"note":"上周承诺未完成"},"suggestions":[{"title":"补充3套新素材","owner_name":"李四","due_date":"2026-11-28"}],"stale":false}
        """
        let hc = try JSONDecoder().decode(ProjectHealthCheckData.self, from: Data(hcJson.utf8))
        XCTAssertEqual(hc.confidence, "高")
        XCTAssertEqual(hc.suggestions.count, 1)

        let loopJson = """
        {"days":30,"stages":[{"key":"found","label":"发现问题","value":18},{"key":"done","label":"闭环完成","value":12}],"by_source":[{"source":"health_check","label":"项目体检","actions":10,"done":7,"open":3,"cancelled":0}],"items":[{"id":1,"title":"优化落地页","status":"done","metric_change":{"from":12.5,"to":16.8,"unit":"%"}}]}
        """
        let loop = try JSONDecoder().decode(InsightsLoopData.self, from: Data(loopJson.utf8))
        XCTAssertEqual(loop.stages.count, 2)
        XCTAssertEqual(loop.items.first?.metric_change?.to, 16.8)

        let kpiJson = #"{"id":5,"indicator_name":"GMV","target":1000,"actual":680,"completion_rate":68,"time_progress":60,"updated_at":"2026-11-24T08:00:00.000Z","year":2026}"#
        let kpi = try JSONDecoder().decode(KpiItem.self, from: Data(kpiJson.utf8))
        XCTAssertEqual(kpi.updated_at, "2026-11-24T08:00:00.000Z")
        XCTAssertEqual(kpi.year, 2026)

        let wrJson = #"{"id":12,"week_start":"2026-11-18","week_end":"2026-11-24","week_conclusion":"核心达成","content_rev":3}"#
        let wrc = try JSONDecoder().decode(WeeklyReportContent.self, from: Data(wrJson.utf8))
        XCTAssertEqual(wrc.content_rev, 3)
    }

    // MARK: - 5. 渲染验证（三档宽度：iPhone 390 / iPhone Duo 720 / iPad Pro 1366）

    @MainActor
    func testV25KeyViewsRenderAcrossThreeTiers() throws {
        let rows: [CpsTrendPoint] = [
            try JSONDecoder().decode(CpsTrendPoint.self, from: Data(#"{"date":"2026-10-01","amount":120000,"count":50}"#.utf8)),
            try JSONDecoder().decode(CpsTrendPoint.self, from: Data(#"{"date":"2026-10-02","amount":165000,"count":66}"#.utf8)),
            try JSONDecoder().decode(CpsTrendPoint.self, from: Data(#"{"date":"2026-10-03","amount":98000,"count":41}"#.utf8)),
        ]
        let matrix: [(CGFloat, UserInterfaceSizeClass, AdaptiveTier)] = [
            (390, .compact, .compact),
            (720, .regular, .duoExpanded),
            (1366, .regular, .wide),
        ]
        for (w, sc, tier) in matrix {
            let heatmap = HomeHeatmapView(
                period: ReportingPeriod(year: 2026, quarter: "Q4", mode: "quarter"),
                rows: rows,
                cutoff: "2026-10-05"
            )
            .padding(16)
            .environment(\.horizontalSizeClass, sc)
            .environment(\.adaptiveTier, tier)

            let renderer = ImageRenderer(content: heatmap.frame(width: w, height: 360).background(Theme.bgLayout))
            renderer.scale = 2
            XCTAssertNotNil(renderer.uiImage, "HomeHeatmapView 在宽 \(Int(w)) 下渲染失败")

            let exec = ExecutiveMetricCard(
                title: "部门 GMV",
                unit: "万元",
                value: 820.5,
                target: 1000,
                rate: 82.05,
                timeProgress: 74.0,
                chips: [("投流部", "520.0"), ("增长部", "300.5")],
                footnote: "构成分解，不重复相加"
            )
            .padding(16)
            .environment(\.horizontalSizeClass, sc)
            .environment(\.adaptiveTier, tier)

            let execRenderer = ImageRenderer(content: exec.frame(width: min(w, 600), height: 220).background(Theme.bgLayout))
            execRenderer.scale = 2
            XCTAssertNotNil(execRenderer.uiImage, "ExecutiveMetricCard 在宽 \(Int(w)) 下渲染失败")
        }
    }

    // MARK: - 6. Fable 5.2 审计回归护栏（P0/P1 契约与权限门控）

    func testAuditP0AndP1Guards() throws {
        // P0-2 & P0-3: supervisor 不得进入作战室和闭环洞察
        let supervisor = try JSONDecoder().decode(CurrentUser.self, from: Data(#"{"id":1,"username":"sup","name":"督导","role":"supervisor"}"#.utf8))
        let supAb = Ability(user: supervisor)
        XCTAssertFalse(supAb.canAccessCpsWarRoom, "supervisor 仅有 cps.read，不得展示作战室入口")
        XCTAssertFalse(supAb.canViewInsights, "supervisor 不得展示闭环洞察入口")

        let admin = try JSONDecoder().decode(CurrentUser.self, from: Data(#"{"id":2,"username":"adm","name":"管理员","role":"super_admin"}"#.utf8))
        let admAb = Ability(user: admin)
        XCTAssertTrue(admAb.canAccessCpsWarRoom)
        XCTAssertTrue(admAb.canViewInsights)

        let deptMgr = try JSONDecoder().decode(CurrentUser.self, from: Data(#"{"id":3,"username":"dm","name":"经理","role":"dept_manager"}"#.utf8))
        XCTAssertTrue(Ability(user: deptMgr).canViewInsights)
        XCTAssertFalse(Ability(user: deptMgr).canAccessCpsWarRoom)

        let member = try JSONDecoder().decode(CurrentUser.self, from: Data(#"{"id":4,"username":"mb","name":"成员","role":"dept_staff"}"#.utf8))
        XCTAssertTrue(Ability(user: member).isSelfScoped)
        XCTAssertFalse(Ability(user: member).canViewInsights)

        let viewer = try JSONDecoder().decode(CurrentUser.self, from: Data(#"{"id":5,"username":"cv","name":"观察者","role":"cps_channel_viewer"}"#.utf8))
        XCTAssertFalse(Ability(user: viewer).canAccessCpsWarRoom)
        XCTAssertEqual(StatusLabels.role("cps_channel_viewer"), "渠道观察者")

        // P0-4: CpsAlertEvent 真实字段 metric_value / message / suggestion
        let alertJson = """
        {"id":9,"level":"critical","title":"退订率超线","message":"new_terminate_rate=0.2200","suggestion":"停投异常素材","stat_date":"2026-11-24","metric":"new_terminate_rate","metric_value":"0.2200","threshold_value":"0.1800","status":"ack"}
        """
        let alert = try JSONDecoder().decode(CpsAlertItem.self, from: Data(alertJson.utf8))
        XCTAssertEqual(alert.metric_value ?? 0, 0.22, accuracy: 0.0001)
        XCTAssertEqual(alert.status, "ack")
        XCTAssertEqual(alert.suggestion, "停投异常素材")

        // P0-6: PaginatedWrap 保留 pagination.total
        let pagedJson = #"{"data":[{"id":1,"title":"测试动作","status":"pending"}],"pagination":{"page":1,"pageSize":100,"total":42}}"#
        let paged = try JSONDecoder().decode(PaginatedWrap<ActionItem>.self, from: Data(pagedJson.utf8))
        XCTAssertEqual(paged.items.count, 1)
        XCTAssertEqual(paged.total, 42)
    }
}
