import XCTest
import SwiftUI
@testable import GrowthApp

final class V27BusinessFixesTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    @MainActor
    func testHeatmapDateContrastAcrossThemesAndTiers() {
        // 由输出的 sRGB 通道独立计算 WCAG 比值，不依赖生产代码中的亮度判断。
        func luminance(_ color: Color, _ environment: EnvironmentValues) -> Double {
            let c = color.resolve(in: environment)
            func linear(_ channel: Float) -> Double {
                let v = Double(channel)
                return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
            }
            return 0.2126 * linear(c.red) + 0.7152 * linear(c.green) + 0.0722 * linear(c.blue)
        }

        for scheme in [ColorScheme.light, .dark] {
            var environment = EnvironmentValues()
            environment.colorScheme = scheme
            func check(_ mode: HeatmapMode, _ amount: Double, _ tone: HeatmapVisual.Tone, _ tier: Int) {
                let day = HeatmapDay(date: "2026-11-22", dayNumber: 22, value: amount, count: 1,
                                     state: amount == 0 ? .zero : .value)
                let visual = HeatmapVisual(comparable: true, tone: tone, tier: tier, pct: nil, reason: nil)
                let fill = HeatmapLogic.cellFill(mode: mode, day: day, vis: visual)
                let ink = HeatmapLogic.dateColor(on: fill, in: environment)
                let a = luminance(ink, environment)
                let b = luminance(fill, environment)
                XCTAssertGreaterThanOrEqual((max(a, b) + 0.05) / (min(a, b) + 0.05), 4.5,
                                            "\(scheme) \(mode) \(amount) \(tone) \(tier)")
            }
            check(.amount, -1, .down, 0)
            check(.amount, 0, .neutral, 0)
            check(.change, 10, .neutral, 0)
            for tier in 1...5 {
                check(.amount, 10, .up, tier)
                check(.change, 10, .up, tier)
                check(.change, 10, .down, tier)
                check(.change, 0, .down, tier)
            }
        }
    }

    func testOutOfRangeFieldsAndMissingVersionsRemainUnknown() throws {
        let feed = try decode(CpsFeedDraft.self, #"{"channel_id":1e200,"product_id":"-1e200","pay_channel_id":"7"}"#)
        XCTAssertNil(feed.channel_id)
        XCTAssertNil(feed.product_id)
        XCTAssertEqual(feed.pay_channel_id, 7)
        let insight = try decode(CpsWarRoomInsight.self, #"{"seen_days":"9223372036854775808"}"#)
        XCTAssertNil(insight.seen_days)
        let row = try decode(CpsMetricRow.self, #"{"id":1,"channel_id":1e100,"boost_order_count":"NaN"}"#)
        XCTAssertNil(row.version)
        XCTAssertNil(try decode(CpsMetricRow.self, #"{"version":1.5}"#).version)
        XCTAssertNil(row.channel_id)
        XCTAssertNil(row.boost_order_count)
        let aso = try decode(AsoDailyMetricRow.self, #"{"product_id":-1e100,"current_rank":"1e100","version":0}"#)
        XCTAssertNil(aso.product_id)
        XCTAssertNil(aso.current_rank)
        XCTAssertNil(aso.version)
        XCTAssertNil(try decode(AsoDailyMetricRow.self, "{}").version)
        XCTAssertNil(try decode(AsoDailyMetricRow.self, #"{"version":"2.3"}"#).version)
        XCTAssertNil(try decode(AsoBaselineMetricRow.self, #"{"keyword_coverage":1e90}"#).keyword_coverage)
        XCTAssertEqual(try decode(CpsMetricRow.self, #"{"version":"4"}"#).version, 4)
    }

    @MainActor
    func testSigningGmvExcludesReceiptsAndUsesCalendarDays() throws {
        let rows = try decode([CpsTrendPoint].self, #"""
        [
          {"date":"2026-08-08","new_sign_amount":20000,"renewal_amount":10000,"amount":888888},
          {"date":"2026-08-01","new_sign_amount":90000,"renewal_amount":10000},
          {"date":"2026-08-02","new_sign_amount":10000,"renewal_amount":0},
          {"date":"2026-08-03","amount":500000},
          {"date":"2026-08-04","new_sign_amount":10000,"amount":500000},
          {"date":"2026-08-05","recorded_rows":0,"new_sign_amount":0,"renewal_amount":0},
          {"date":"2026-08-09","recorded_rows":1,"new_sign_amount":0,"renewal_amount":0},
          {"date":"2026-08-17","new_sign_amount":30000,"renewal_amount":20000}
        ]
        """#)
        let points = HomeCpsTrendChart.prepare(rows)
        XCTAssertEqual(points.map(\.date), ["2026-08-01", "2026-08-02", "2026-08-08", "2026-08-09", "2026-08-17"])
        XCTAssertEqual(points.map(\.valueWan), [10, 1, 3, 0, 5])
        XCTAssertEqual(points.map(\.ma7Wan), [nil, 5.5, 2, 1.5, nil])
        guard points.count == 5 else { return }
        XCTAssertNotEqual(points[1].segmentId, points[2].segmentId)
        XCTAssertEqual(points[2].segmentId, points[3].segmentId)
    }

    @MainActor
    func testMissingMetricsAndTrueZeroRemainDistinct() throws {
        let noTarget = try decode(KpiItem.self, #"{"target":0,"actual":0,"completion_rate":0}"#)
        let missing = try decode(KpiItem.self, #"{"target":100,"actual":null,"completion_rate":0}"#)
        let zero = try decode(KpiItem.self, #"{"target":"100","actual":0,"completion_rate":"0"}"#)
        XCTAssertNil(noTarget.observedRate)
        XCTAssertNil(missing.observedRate)
        XCTAssertNil(missing.observedActual)
        XCTAssertEqual(zero.observedRate, 0)
        XCTAssertEqual(zero.observedActual, 0)
        XCTAssertNil(try decode(PerformanceItem.self, #"{"total_actual":0,"completion_rate":0}"#).observedRate)
        XCTAssertEqual(try decode(PerformanceItem.self, #"{"total_target":100,"total_actual":0,"completion_rate":0}"#).observedRate, 0)
        func annual(_ item: KpiItem) -> MetricsVM.AnnualGroup {
            .init(key: "gmv", deptName: "运营", indicatorName: "GMV", unit: "元", byQuarter: ["Q1": item])
        }
        XCTAssertNil(annual(noTarget).totalRate)
        XCTAssertNil(annual(missing).totalRate)
        XCTAssertEqual(annual(zero).totalRate, 0)
    }

    func testBusinessInputsRejectInvalidAndMalformedGrouping() throws {
        XCTAssertEqual(try BusinessNumber.integer(" 1，234 ", "单数"), 1234)
        XCTAssertEqual(try BusinessNumber.decimal("1,234.56", "金额"), 1234.56)
        XCTAssertEqual(try BusinessNumber.integer("0", "单数"), 0)
        for input in ["", "-2", "1,2", "1,234,56", "NaN", "inf", "1e999", "0xA", "12笔"] {
            XCTAssertThrowsError(try BusinessNumber.integer(input, "单数"))
            XCTAssertThrowsError(try BusinessNumber.decimal(input, "金额"))
        }
        XCTAssertThrowsError(try BusinessNumber.integer("1.5", "单数"))
    }

    @MainActor
    func testAsoChangingScopeClearsSelectionAndInsight() throws {
        let list = AsoKeywordsTabVM()
        list.selectedIds = [1, 2]
        list.selectedProductId = 3
        XCTAssertTrue(list.selectedIds.isEmpty)
        list.selectedIds = [3]
        list.rangeDays = 7
        XCTAssertTrue(list.selectedIds.isEmpty)
        list.selectedIds = [4]
        list.search = "新关键词"
        XCTAssertTrue(list.selectedIds.isEmpty)
        let dashboard = AsoDashboardTabVM()
        dashboard.aiInsight = try decode(AsoAiDailyInsight.self, #"{"headline":"旧产品"}"#)
        dashboard.selectedProductId = 5
        XCTAssertNil(dashboard.aiInsight)
        let absent = try decode(AsoDateMetrics.self, #"{"has_keyword_data":false,"t3_rate":0}"#)
        let zero = try decode(AsoDateMetrics.self, #"{"has_keyword_data":true,"t3_rate":0}"#)
        XCTAssertEqual(absent.t3RateText, "—")
        XCTAssertEqual(zero.t3RateText, "0.0%")
    }

    @MainActor
    func testCpsProductChangeAndForecastInvalidateStaleValues() throws {
        let entry = ChannelEntryVM()
        entry.products = try decode([CpsDictItem].self, #"[{"id":1,"unit_price":38},{"id":2,"unit_price":0}]"#)
        entry.pickProduct(1)
        entry.pickProduct(2)
        XCTAssertEqual(Double(entry.unitPriceText), 0)
        let forecast = ForecastVM()
        let old = try decode(CpsAiForecastInsight.self, #"{"headline":"旧预测"}"#)
        forecast.aiInsight = old
        forecast.factor = 50
        XCTAssertNil(forecast.aiInsight)
        forecast.aiInsight = old
        forecast.selectedChannels = [2]
        XCTAssertNil(forecast.aiInsight)
    }

    @MainActor
    func testContinuousProjectPrefersGoalPeriod() throws {
        let project = try decode(Project.self, #"{"id":5,"management_mode":"continuous","year":2025,"quarter":"Q1","goal_period":{"year":2026,"quarter":"Q4"}}"#)
        XCTAssertEqual(DashboardProjectDestination.period(for: project), ReportingPeriod(year: 2026, quarter: "Q4"))
    }
}
