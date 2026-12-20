import XCTest
import SwiftUI
@testable import GrowthApp

/// v2.6.0 完整业务工作台（ASO 6 页签 + CPS 7 页签 + 经营脉冲 + 指标/业绩/周报/归档）回归测试。
final class V26UpgradeTests: XCTestCase {

    // MARK: - 1. 新增深链与子页签映射

    func testV26DeepLinksAndSubTabMapping() {
        XCTAssertEqual(DeepLink.parse("/aso?tab=keywords"), .asoTab("keywords"))
        XCTAssertEqual(DeepLink.parse("/aso?tab=coverage-analysis"), .asoTab("coverage-analysis"))
        XCTAssertEqual(DeepLink.parse("/archives"), .archives)
        XCTAssertEqual(DeepLink.parse("/cps?tab=admin"), .cps(tab: "admin"))
        XCTAssertEqual(DeepLink.parse("/cps?tab=research"), .cps(tab: "research"))

        XCTAssertEqual(AsoSubTab.fromDeepLink("dashboard"), .dashboard)
        XCTAssertEqual(AsoSubTab.fromDeepLink("keywords"), .keywords)
        XCTAssertEqual(AsoSubTab.fromDeepLink("analysis"), .analysis)
        XCTAssertEqual(AsoSubTab.fromDeepLink("coverage"), .coverage)
        XCTAssertEqual(AsoSubTab.fromDeepLink("coverage-analysis"), .coverageAnalysis)
        XCTAssertEqual(AsoSubTab.fromDeepLink("import"), .dailyImport)
        XCTAssertNil(AsoSubTab.fromDeepLink("invalid"))

        XCTAssertEqual(CpsSubTab.fromDeepLink("research"), .research)
        XCTAssertEqual(CpsSubTab.fromDeepLink("sentinel"), .research)
        XCTAssertEqual(CpsSubTab.fromDeepLink("admin"), .admin)
    }

    // MARK: - 2. CPS 8 套日期预设计算

    func testCpsDatePresetRangeCalculation() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        let ref = cal.date(from: DateComponents(year: 2026, month: 11, day: 25, hour: 10))!

        let td = CpsDatePreset.today.range(now: ref)
        XCTAssertEqual(td.start, "2026-11-25")
        XCTAssertEqual(td.end, "2026-11-25")

        let l7 = CpsDatePreset.last7.range(now: ref)
        XCTAssertEqual(l7.start, "2026-11-19")
        XCTAssertEqual(l7.end, "2026-11-25")

        let m = CpsDatePreset.thisMonth.range(now: ref)
        XCTAssertEqual(m.start, "2026-11-01")
        XCTAssertEqual(m.end, "2026-11-25")

        let q = CpsDatePreset.quarter.range(now: ref)
        XCTAssertEqual(q.start, "2026-10-01")
        XCTAssertEqual(q.end, "2026-12-31")

        let y = CpsDatePreset.year.range(now: ref)
        XCTAssertEqual(y.start, "2026-01-01")
        XCTAssertEqual(y.end, "2026-12-31")
    }

    // MARK: - 2b. 静态复用格式化器后的日期换算语义不变（R4 新发现 #5）

    func testCpsDatePresetDateFormattingHelpers() throws {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        // 北京 2026-12-31 23:30 = UTC 15:30，必须按北京时间落到 12-31 而不是 UTC 的 12-31 也一致；
        // 用 UTC 跨日时刻验证时区没有丢。
        let lateNight = cal.date(from: DateComponents(year: 2026, month: 12, day: 31, hour: 23, minute: 30))!
        XCTAssertEqual(CpsDatePreset.ymdString(lateNight), "2026-12-31")
        let parsed = try XCTUnwrap(CpsDatePreset.date(from: "2026-12-31T00:00:00"))
        XCTAssertEqual(CpsDatePreset.ymdString(parsed), "2026-12-31")
        XCTAssertNil(CpsDatePreset.date(from: "not-a-date"))

        // 连续调用复用同一格式化器，结果必须稳定（含跨月、跨年、闰年）
        XCTAssertEqual(CpsDatePreset.addDays("2026-12-31", 1), "2027-01-01")
        XCTAssertEqual(CpsDatePreset.addDays("2026-03-01", -1), "2026-02-28")
        XCTAssertEqual(CpsDatePreset.addDays("2028-03-01", -1), "2028-02-29")
        XCTAssertEqual(CpsDatePreset.addDays("2026-01-15", 0), "2026-01-15")
        for _ in 0..<20 { XCTAssertEqual(CpsDatePreset.addDays("2026-11-30", 1), "2026-12-01") }
        // 上游传入带时间的字符串仍按前 10 位解析
        XCTAssertEqual(CpsDatePreset.addDays("2026-11-30 08:00:00", 1), "2026-12-01")
    }

    // MARK: - 3. ASO 6 页签契约解码

    func testAsoFullModelsDecoding() throws {
        let dashJson = """
        {
          "mode":"compare","date":"2026-11-24","compareDate":"2026-11-23",
          "current":{"optimized_keywords":128,"t1_keywords":22,"t1_rate":0.1719,"t3_keywords":64,"t3_rate":0.5,"total_volume":18400,"total_cost":36800.5,"overall_rank":12,"category_rank":3,"has_data":true,"has_keyword_data":true},
          "compare":{"optimized_keywords":120,"t1_keywords":18,"t1_rate":0.15,"t3_keywords":58,"t3_rate":0.4833,"total_volume":17200,"total_cost":34500.0},
          "delta":{"optimized_keywords":8,"t1_keywords":4,"t1_rate":0.0219,"t3_keywords":6,"t3_rate":0.0167,"total_volume":1200,"total_cost":2300.5},
          "monthly":{"month":"2026-11","new_keywords":45,"new_kw_t3_count":28,"new_kw_t3_rate":0.622,"new_kw_t1_count":10,"new_kw_t1_rate":0.222,"opt_days":24,"total_volume":412000,"avg_volume":17166.7},
          "rank_buckets":{"date":"2026-11-24","total":128,"t1":22,"t2_3":42,"t4_10":35,"t11_30":14,"t31_100":8,"unranked":7},
          "trend":[{"date":"2026-11-23","optimized_keywords":120,"t1_keywords":18,"t3_keywords":58,"t3_rate":0.4833,"total_cost":34500},{"date":"2026-11-24","optimized_keywords":128,"t1_keywords":22,"t3_keywords":64,"t3_rate":0.5,"total_cost":36800.5}],
          "keyword_changes":{"new_t1":["扫描王"],"new_t3":["文档识别"],"lost_t1":["ocr"],"lost_t3":["PDF转换"]}
        }
        """
        let dash = try JSONDecoder().decode(AsoDashboard.self, from: Data(dashJson.utf8))
        XCTAssertEqual(dash.current?.t1_keywords, 22)
        XCTAssertEqual(Ratio.pctText(dash.current?.t1_rate), "17.2%")
        XCTAssertEqual(Ratio.pctText(dash.current?.t3_rate), "50.0%")
        XCTAssertEqual(dash.delta?.t3_rate ?? 0, 0.0167, accuracy: 0.0001)
        XCTAssertEqual(dash.monthly?.total_volume, 412000)
        XCTAssertEqual(dash.rank_buckets?.total, 128)
        XCTAssertEqual(dash.keyword_changes?.lost_t1?.first, "ocr")
        XCTAssertTrue(dash.hasKeywordObservations)

        let pageJson = """
        {"rows":[{"id":101,"stat_date":"2026-11-24","product_id":1,"product":{"id":1,"name":"全能扫描"},"keyword_id":9,"keyword":{"id":9,"keyword":"扫描王","keyword_group":"核心词"},"current_rank":1,"today_volume":450,"cost_amount":945.0,"version":3}],"total":128,"page":1,"pageSize":50}
        """
        let page = try JSONDecoder().decode(AsoDailyMetricsPage.self, from: Data(pageJson.utf8))
        XCTAssertEqual(page.total, 128)
        XCTAssertEqual(page.rows.first?.version, 3)
        XCTAssertEqual(page.rows.first?.keywordText, "扫描王")

        let histJson = """
        {"product_id":1,"keyword_id":9,"keyword":"扫描王","points":[{"date":"2026-11-22","rank":3,"search_index":6200},{"date":"2026-11-23","rank":null,"search_index":6180},{"date":"2026-11-24","rank":1,"search_index":6400}]}
        """
        let hist = try JSONDecoder().decode(AsoKeywordHistoryResponse.self, from: Data(histJson.utf8))
        XCTAssertEqual(hist.points.count, 3)
        XCTAssertNil(hist.points[1].rank)

        let covJson = """
        {"product_id":1,"start_date":"2026-11-01","end_date":"2026-11-24","detail":[{"date":"2026-11-24","covered":1620,"t1":22,"t3":64,"t10":180,"total":1800,"has_data":true}],"compare":{"start":{"date":"2026-11-01","covered":1500,"t1":18,"t3":55,"t10":160,"total":1750},"end":{"date":"2026-11-24","covered":1620,"t1":22,"t3":64,"t10":180,"total":1800},"delta":{"covered":120,"t1":4,"t3":9,"t10":20,"total":50}}}
        """
        let cov = try JSONDecoder().decode(AsoCoverageAnalysisResponse.self, from: Data(covJson.utf8))
        XCTAssertEqual(cov.compare?.end?.covered, 1620)
        XCTAssertEqual(cov.compare?.delta?.t3, 9)
    }

    // MARK: - 4. CPS 队列预测、投流研究与 20 字段明细解码

    func testCpsFullModelsDecoding() throws {
        let cohortJson = """
        {
          "as_of":"2026-11-24","anchor_month":"2026-11","anchor_complete":false,"model_version":"cohort-v2",
          "monthly":[{"month":"2026-11","is_actual":true,"is_partial":true,"new_sign_count":4200,"renewal_count":11200,"first_month_gmv":1100000,"renewal_gmv":2100000,"total_gmv":3200000},{"month":"2026-12","is_actual":false,"is_partial":false,"new_sign_count":4600,"renewal_count":11800,"first_month_gmv":1200000,"renewal_gmv":2200000,"total_gmv":3400000}],
          "quarters":[{"key":"2026-Q4","label":"2026 Q4","months_covered":3,"months_missing":0,"actual_months":2,"total_gmv":9600000,"complete":true}],
          "cohort_gap":{"level":"high","anchor_month":"2026-11","baseline_cohort":4800,"current_cohort":3200,"drop_pct":33.3,"impacts":[{"month":"2026-12","lost_gmv":250000,"loss_orders":6400,"loss_pct":7.3}]},
          "params":{"keep":0.78,"arpu_new":38.5,"arpu_ren":39.0,"retention":0.82,"after_sale_rate":0.04,"lifetime_months":5.2,"source":"auto","overrides_applied":[],"cohort_table_rows":24}
        }
        """
        let cohort = try JSONDecoder().decode(CpsCohortForecast.self, from: Data(cohortJson.utf8))
        XCTAssertEqual(cohort.monthly.count, 2)
        XCTAssertEqual(cohort.cohort_gap?.detected, true)
        XCTAssertEqual(cohort.cohort_gap?.level, "high")
        XCTAssertEqual(cohort.cohort_gap?.impacts.first?.lost_gmv ?? 0, 250000, accuracy: 0.1)
        XCTAssertEqual(cohort.params?.retention ?? 0, 0.82, accuracy: 0.001)

        let insuffCohortJson = #"{"insufficient_data":true,"reason":"月度有效样本少于 3 个月"}"#
        let insuffCohort = try JSONDecoder().decode(CpsCohortForecast.self, from: Data(insuffCohortJson.utf8))
        XCTAssertEqual(insuffCohort.insufficientReasonText, "月度有效样本少于 3 个月")

        let shareJson = """
        {"has_data":true,"from":"2026-11-01","to":"2026-11-24","gmv":1000000,"gross_receipt":980000,"default_share":0.30,"our_share_gross":294000,"channel_share":686000,"boost_cost":44100,"boost_orders":1150,"ad_spend":120000,"our_share_net":249900,"erosion_pct":4.5,"effective_share_pct":25.5}
        """
        let share = try JSONDecoder().decode(CpsShareEconomics.self, from: Data(shareJson.utf8))
        XCTAssertTrue(share.has_data)
        XCTAssertEqual(share.our_share_net, 249900, accuracy: 0.1)
        XCTAssertEqual(share.effective_share_pct, 25.5, accuracy: 0.01)

        let metricJson = """
        {"id":501,"stat_date":"2026-11-24","channel_id":1,"channel_name":"抖音信息流","product_id":2,"product_name":"连续包月会员","unit_price":38,"new_sign_count":180,"new_sign_amount":6840,"new_terminate_count":28,"new_terminate_rate":0.1556,"new_refund_count":10,"new_refund_amount":380,"new_refund_rate":0.055556,"renewal_count":420,"renewal_amount":15960,"renewal_refund_count":8,"renewal_refund_amount":304,"renewal_refund_rate":0.019,"after_sale_refund_rate":0.03,"complaint_rate":0.004,"effective_count":582,"effective_amount":22116,"version":4,"source":"manual","status":"confirmed"}
        """
        let row = try JSONDecoder().decode(CpsMetricRow.self, from: Data(metricJson.utf8))
        XCTAssertEqual(row.version, 4)
        XCTAssertEqual(Ratio.pctText(row.new_refund_rate), "5.6%")
        XCTAssertEqual(row.effective_amount ?? 0, 22116, accuracy: 0.1)
    }

    // MARK: - 5. 经营脉冲 v1.112.0、KPI 四季汇总与周报全段解码

    func testProactivePulseAndFullWeeklyReportDecoding() throws {
        let pulseJson = """
        {
          "generated_at":"2026-11-25T09:00:00Z","today":"2026-11-25","yesterday":"2026-11-24","cached":true,"overall_state":"attention",
          "stale_warnings":["ASO 昨日数据尚未录入"],
          "items":[{"id":"cps:1","source_type":"cps_war_room","source_id":1,"priority":"P0","title":"抖音退订率抬头","summary":"连续 3 日高于 18%","owner_name":"张三","can_quick_update":false,"action_label":"进作战室","action_url":"/cps?tab=war-room"}],
          "sections":{"projects":{"status":"ok","risk_count":2,"stale_count":1,"due_count":3,"total_active":14},"forecast_alerts":{"status":"ok","open_count":1},"cps_war_room":{"status":"ok","brief_date":"2026-11-24","headline":"昨日实收稳步回升","p0_count":1,"p1_count":2}},
          "freshness":{"data_as_of":"2026-11-24","cps":{"status":"ok","latest_date":"2026-11-24","lag_days":0,"stale":false},"aso":{"status":"stale","latest_date":"2026-11-22","lag_days":2,"stale":true}}
        }
        """
        let pulse = try JSONDecoder().decode(ProactivePulseData.self, from: Data(pulseJson.utf8))
        XCTAssertEqual(pulse.overall_state, "attention")
        XCTAssertEqual(pulse.stale_warnings.count, 1)
        XCTAssertEqual(pulse.items.first?.action_url, "/cps?tab=war-room")
        XCTAssertEqual(pulse.sections?.projects?.risk_count, 2)
        XCTAssertEqual(pulse.freshness?.aso?.stale, true)

        let wrJson = """
        {
          "id":88,"week_start":"2026-11-18","week_end":"2026-11-24","generated_at":"2026-11-24T18:30:00Z",
          "management_conclusion":"整体达标率超时间进度 6.2pp",
          "kpi_dept_summary":{"time_progress":72.0,"total_gmv":{"target":1000,"actual":782,"rate":78.2,"wow_actual_delta":48.5},"departments":[{"dept_id":1,"dept_name":"增长组","gmv":{"target":600,"actual":480,"rate":80.0},"others":[{"indicator":"续费率","rate":86.5}]}]},
          "business_summary":{"aso":{"enabled":true,"has_data":true,"current":{"optimized_keywords":128,"t1_keywords":22,"t3_keywords":64,"total_cost":36800}},"cps":{"enabled":true,"has_data":true,"current":{"actual_amount":1850000,"new_sign":2100,"renewal":5200,"alert_count":1}}},
          "week_attention":[{"name":"连包支付风控","dept_name":"增长组","status":"需关注","decision_needed":true,"risk_desc":"通道A接近红线"}],
          "risk_and_warnings":{"risk_projects":[{"dept_name":"增长组","name":"素材产能","risk_desc":"创意供给不足"}],"severe_warnings":[{"dept_name":"商业化","indicator":"新签单量","completion_rate":41.2,"gap":"1200单"}]},
          "next_week_key_work":[{"id":7,"dept_name":"增长组","name":"双十二活动预热","progress_pct":45,"status":"进行中"}]
        }
        """
        let wr = try JSONDecoder().decode(WeeklyReportContent.self, from: Data(wrJson.utf8))
        XCTAssertEqual(wr.displayConclusion, "整体达标率超时间进度 6.2pp")
        XCTAssertEqual(wr.kpi_dept_summary?.departments?.first?.dept_name, "增长组")
        XCTAssertEqual(wr.business_summary?.aso?.current?.t1_keywords, 22)
        XCTAssertEqual(wr.business_summary?.cps?.current?.renewal, 5200)
        XCTAssertEqual(wr.week_attention?.first?.decision_needed, true)
        XCTAssertEqual(wr.risk_and_warnings?.severe_warnings?.first?.gap, "1200单")
        XCTAssertEqual(wr.next_week_key_work?.count, 1)

        let archJson = #"{"id":3,"module":"kpis","quarter":"Q3","year":2026,"note":"Q3复盘锁定","archived_at":"2026-10-08T10:00:00Z"}"#
        let arch = try JSONDecoder().decode(ArchiveItem.self, from: Data(archJson.utf8))
        XCTAssertEqual(arch.moduleLabel, "核心指标")
    }

    // MARK: - 6. v2.6.0 新增组件三档宽度渲染快照（390 / 720 / 1366）

    @MainActor
    func testV26NewComponentsRenderAcrossThreeTiers() throws {
        let buckets = try JSONDecoder().decode(
            AsoRankBuckets.self,
            from: Data(#"{"date":"2026-11-24","total":128,"t1":22,"t2_3":42,"t4_10":35,"t11_30":14,"t31_100":8,"unranked":7}"#.utf8)
        )
        let econ = try JSONDecoder().decode(
            CpsShareEconomics.self,
            from: Data(#"{"has_data":true,"gmv":1000000,"gross_receipt":980000,"default_share":0.30,"our_share_gross":294000,"channel_share":686000,"boost_cost":44100,"boost_orders":1150,"ad_spend":120000,"our_share_net":249900,"erosion_pct":4.5,"effective_share_pct":25.5}"#.utf8)
        )
        let trendRows: [CpsTrendPoint] = [
            try JSONDecoder().decode(CpsTrendPoint.self, from: Data(#"{"date":"2026-11-20","amount":120000,"signing_gmv":125000}"#.utf8)),
            try JSONDecoder().decode(CpsTrendPoint.self, from: Data(#"{"date":"2026-11-21","amount":148000,"signing_gmv":152000}"#.utf8)),
            try JSONDecoder().decode(CpsTrendPoint.self, from: Data(#"{"date":"2026-11-23","amount":131000,"signing_gmv":136000}"#.utf8)),
            try JSONDecoder().decode(CpsTrendPoint.self, from: Data(#"{"date":"2026-11-24","amount":174000,"signing_gmv":181000}"#.utf8)),
        ]
        let pulse = try JSONDecoder().decode(
            ProactivePulseData.self,
            from: Data(#"{"overall_state":"attention","stale_warnings":["ASO 昨日待补录"],"items":[{"id":"1","source_type":"project","priority":"P0","title":"退订率专项排查","summary":"连续2日超阈","action_label":"查看","action_url":"/cps?tab=war-room"}]}"#.utf8)
        )

        let matrix: [(CGFloat, UserInterfaceSizeClass, AdaptiveTier)] = [
            (390, .compact, .compact),
            (720, .regular, .duoExpanded),
            (1366, .regular, .wide),
        ]
        for (w, sc, tier) in matrix {
            let v1 = AsoRankBucketsBar(buckets: buckets)
                .padding(16)
                .environment(\.horizontalSizeClass, sc)
                .environment(\.adaptiveTier, tier)
            let r1 = ImageRenderer(content: v1.frame(width: min(w, 640), height: 140).background(Theme.bgCard))
            r1.scale = 2
            XCTAssertNotNil(r1.uiImage, "AsoRankBucketsBar 在宽 \(Int(w)) 下渲染失败")

            let v2 = CpsShareRingView(econ: econ)
                .padding(16)
                .environment(\.horizontalSizeClass, sc)
                .environment(\.adaptiveTier, tier)
            let r2 = ImageRenderer(content: v2.frame(width: min(w, 640), height: 220).background(Theme.bgCard))
            r2.scale = 2
            XCTAssertNotNil(r2.uiImage, "CpsShareRingView 在宽 \(Int(w)) 下渲染失败")

            let v3 = HomeCpsTrendChart(rows: trendRows, selectedDate: .constant("2026-11-24"))
                .padding(16)
                .environment(\.horizontalSizeClass, sc)
                .environment(\.adaptiveTier, tier)
            let r3 = ImageRenderer(content: v3.frame(width: min(w, 640), height: 200).background(Theme.bgCard))
            r3.scale = 2
            XCTAssertNotNil(r3.uiImage, "HomeCpsTrendChart 在宽 \(Int(w)) 下渲染失败")

            let v4 = HomeOperatingPulseView(pulse: pulse, onOpenUrl: { _ in }, onRefresh: {})
                .padding(16)
                .environment(\.horizontalSizeClass, sc)
                .environment(\.adaptiveTier, tier)
            let r4 = ImageRenderer(content: v4.frame(width: min(w, 720), height: 260).background(Theme.bgLayout))
            r4.scale = 2
            XCTAssertNotNil(r4.uiImage, "HomeOperatingPulseView 在宽 \(Int(w)) 下渲染失败")
        }
    }

    // MARK: - 7. 三家族盲审收敛回归（导入契约 / 数值安全 / 通知按分类标已读 / 刷新鉴权分离）

    func testAuditConvergenceContracts() throws {
        // ASO 预览与导入提交真实后端字段
        let asoPreviewJson = """
        {"total":40,"create":30,"update":6,"skip":2,"ignored_rows":[{"row":5,"reason":"空行"}],"errors":["第 9 行缺少关键词"],"sample":[{"row":2,"date":"2026-11-24","product":"全能扫描","keyword":"扫描王","current_rank":1,"today_volume":450}]}
        """
        let asoPreview = try JSONDecoder().decode(AsoImportPreviewResult.self, from: Data(asoPreviewJson.utf8))
        XCTAssertEqual(asoPreview.total_rows, 40)
        XCTAssertEqual(asoPreview.create, 30)
        XCTAssertEqual(asoPreview.update, 6)
        XCTAssertEqual(asoPreview.skip, 2)
        XCTAssertEqual(asoPreview.ignored_rows, 1)
        XCTAssertEqual(asoPreview.errors.first?.message, "第 9 行缺少关键词")
        XCTAssertEqual(asoPreview.sample.first?.stat_date, "2026-11-24")

        let asoCommitJson = #"{"total":40,"success":36,"skip":2,"ignored_count":1,"error":1,"errors":["第 9 行失败"]}"#
        let asoCommit = try JSONDecoder().decode(AsoImportCommitResult.self, from: Data(asoCommitJson.utf8))
        XCTAssertEqual(asoCommit.success, 36)
        XCTAssertEqual(asoCommit.skip, 2)
        XCTAssertEqual(asoCommit.error, 1)

        // CPS 导入真实后端字段
        let cpsImportJson = #"{"total":20,"success":18,"skip":1,"error":1,"created_channels":2,"created_products":1,"cohort_rows":5,"errors":["第 14 行日期无效"]}"#
        let cpsImport = try JSONDecoder().decode(CpsImportResult.self, from: Data(cpsImportJson.utf8))
        XCTAssertEqual(cpsImport.success, 18)
        XCTAssertEqual(cpsImport.skip, 1)
        XCTAssertEqual(cpsImport.created_channels, 2)
        XCTAssertEqual(cpsImport.cohort_rows, 5)

        // KpiQuarterGmvCard 后端省略 rate 时由客户端计算
        let gmvCardJson = #"{"quarter":"Q4","actual":450,"target":600,"has_data":true}"#
        let gmvCard = try JSONDecoder().decode(KpiQuarterGmvCard.self, from: Data(gmvCardJson.utf8))
        XCTAssertEqual(gmvCard.rate ?? 0, 75.0, accuracy: 0.01)

        // 数值安全：NaN / Infinity 不崩溃
        XCTAssertNil(safeInt(from: Double.nan))
        XCTAssertNil(safeInt(from: Double.infinity))
        XCTAssertNil(safeInt(from: -Double.infinity))
        XCTAssertEqual(safeInt(from: 99.6), 100)
        XCTAssertEqual(safeIntValue(Double.nan), 0)
        XCTAssertEqual(Fmt.pct(Double.nan), "—")

        // ChartAxis.thinned 抽稀不越界、首尾保留
        let dates = (1...14).map { String(format: "2026-11-%02d", $0) }
        let thinned = ChartAxis.thinned(dates, maxCount: 5)
        XCTAssertLessThanOrEqual(thinned.count, 5)
        XCTAssertEqual(thinned.first, "2026-11-01")
        XCTAssertEqual(thinned.last, "2026-11-14")

        // 刷新鉴权失败 vs 瞬时网络/5xx 区分（不能因 5xx/断网清空 Keychain）
        let authFail = APIError(code: 401, message: "登录已过期", httpStatus: 401, errorType: "refresh_auth_failed")
        let transient = APIError(code: 503, message: "服务繁忙", httpStatus: 503, errorType: "transient_server")
        XCTAssertTrue(authFail.isRefreshAuthFailure)
        XCTAssertFalse(transient.isRefreshAuthFailure)
        XCTAssertTrue(transient.isNetworkFailure)
    }

    @MainActor
    func testFilteredNotificationMarkAllOnlyMarksVisibleItems() async throws {
        let n1 = try JSONDecoder().decode(AppNotification.self, from: Data(#"{"id":1,"type":"cps_alert","title":"预警1"}"#.utf8))
        let n2 = try JSONDecoder().decode(AppNotification.self, from: Data(#"{"id":2,"type":"cps_alert","title":"预警2"}"#.utf8))
        var markedOneIDs: [Int] = []
        var calledGlobalMarkAll = false
        let vm = NotificationInboxVM(
            fetch: { _ in [n1, n2] },
            fetchTyped: { _, _ in [n1, n2] },
            markOne: { id in markedOneIDs.append(id) },
            markAll: { calledGlobalMarkAll = true }
        )
        vm.selectedType = "cps_alert"
        await vm.load()
        await vm.markAllRead()

        XCTAssertFalse(calledGlobalMarkAll, "按分类筛选时绝不能调用全量 /notifications/read-all")
        XCTAssertEqual(Set(markedOneIDs), Set([1, 2]))
        XCTAssertTrue(vm.items.allSatisfy { !$0.isUnread })
    }
}
