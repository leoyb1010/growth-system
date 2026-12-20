import XCTest
import SwiftUI
@testable import GrowthApp

@MainActor
final class V27CompactUIUXTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private func room() throws -> WarRoomSnapshot {
        try decode(WarRoomSnapshot.self, #"""
        {
          "brief":{"headline":"新签回升。续费需关注","body":"完整简报\n第二段"},
          "problems":[
            {"id":11,"priority":"P0","title":"检查渠道退订","status":"open"},
            {"id":12,"priority":"P1","title":"已启动跟进","status":"converted","action_id":91},
            {"id":13,"priority":"P0","title":"已经复盘","status":"converted","action_id":92},
            {"id":14,"priority":"P1","title":"已解决","status":"resolved"}
          ],
          "questions":[{"id":21,"title":"调整节奏"}],
          "opportunities":[{"id":31,"title":"扩大覆盖"}],
          "actions":[
            {"id":12,"title":"同号无关事项","status":"open"},
            {"id":91,"title":"复查渠道数据","status":"doing"},
            {"id":92,"title":"核对完毕","status":"done","review_conclusion":"已修复"}
          ]
        }
        """#)
    }

    func testPulseCountsVisibleItemsWithoutDoubleCountingCategories() throws {
        let pulse = try decode(ProactivePulseData.self, #"""
        {"overall_state":"attention","items":[{"id":"p1","title":"风险且断更"},{"id":"p2","title":"到期"}],
         "sections":{"projects":{"risk_count":1,"stale_count":1,"due_count":1}}}
        """#)
        XCTAssertEqual(pulse.compactSummary, "2 项待看")
        XCTAssertEqual(try decode(ProactivePulseData.self, #"{"overall_state":"degraded"}"#).compactSummary, "部分降级")
        XCTAssertEqual(try decode(ProactivePulseData.self, #"{"stale_warnings":["待补录"]}"#).compactSummary, "数据有滞后")
        XCTAssertEqual(try decode(ProactivePulseData.self, "{}").compactSummary, "经营平稳")
    }

    func testWarRoomPreviewFallbackAndPendingCountsKeepFullHistory() throws {
        let snapshot = try room()
        XCTAssertEqual(WarRoomPanel.allCases, [.brief, .problems, .questions, .opportunities])
        XCTAssertEqual(WarRoomPanel.preview(snapshot.data.brief), "新签回升")
        XCTAssertEqual(snapshot.data.brief?.body, "完整简报\n第二段")
        let bodyOnly = try decode(CpsWarRoomBrief.self, #"{"headline":"  ","body":" 首句\n下一段"}"#)
        XCTAssertEqual(WarRoomPanel.preview(bodyOnly), "首句")
        XCTAssertEqual(WarRoomPanel.preview(nil), "今日尚未生成")
        XCTAssertEqual(snapshot.pending(.problems).map(\.id), [11, 12])
        XCTAssertEqual(snapshot.pending(.problems).filter { $0.priority == "P0" }.count, 1)
        XCTAssertEqual(WarRoomPanel.problems.items(in: snapshot.data).count, 4)
        XCTAssertEqual(snapshot.pending(.questions).map(\.id), [21])
        XCTAssertEqual(snapshot.pending(.opportunities).map(\.id), [31])
    }

    func testReviewOnlyUsesLinkedOpenActionAndNeverAnEqualInsightID() throws {
        let snapshot = try room()
        let list = WarRoomPanel.problems.items(in: snapshot.data)
        let active = try XCTUnwrap(list.first { $0.id == 12 })
        let closed = try XCTUnwrap(list.first { $0.id == 13 })
        let target = WarRoomReviewTarget.review(for: active, linked: snapshot.linkedActions[active.id])
        XCTAssertEqual(target?.id, "action-91")
        XCTAssertNil(WarRoomReviewTarget.review(for: active, linked: nil))
        XCTAssertNil(WarRoomReviewTarget.review(for: closed, linked: snapshot.linkedActions[closed.id]))
        XCTAssertNil(snapshot.linkedActions[11])
    }

    func testDirectReviewRetainsDraftAndRetriesWithoutAnotherConversion() async throws {
        let item = try XCTUnwrap(try room().data.problems?.first)
        let action = try decode(CpsWarRoomAction.self, #"{"id":707,"status":"open","title":"跟进"}"#)
        let draft = WarRoomReviewDraft()
        draft.conclusion = "  已核对\n保留第二行  "
        var conversions = 0
        var writes: [Int] = []
        let convert: (CpsWarRoomInsight) async throws -> CpsWarRoomAction = { problem in
            XCTAssertEqual(problem.id, 11)
            conversions += 1
            return action
        }
        let confirm: (Int, String) async throws -> Void = { id, text in
            writes.append(id)
            XCTAssertEqual(text, "已核对\n保留第二行")
            if writes.count == 1 { throw APIError.local("网络失败") }
        }
        let failed = await draft.submit(target: .problem(item), convert: convert, confirm: confirm)
        XCTAssertFalse(failed)
        XCTAssertEqual(draft.conclusion, "  已核对\n保留第二行  ")
        XCTAssertEqual(draft.saveError, "网络失败")
        XCTAssertFalse(draft.saving)
        let retried = await draft.submit(target: .problem(item), convert: convert, confirm: confirm)
        XCTAssertTrue(retried)
        XCTAssertNil(draft.saveError)
        XCTAssertEqual(conversions, 1)
        XCTAssertEqual(writes, [707, 707])
    }

    func testLedgerReviewFailureKeepsDraftAndDoesNotConvert() async throws {
        let action = try XCTUnwrap(try room().linkedActions[12])
        let draft = WarRoomReviewDraft()
        draft.conclusion = "复盘原文"
        let saved = await draft.submit(target: .action(action), convert: { _ in
            XCTFail("已有台账事项不应再次转事项")
            return action
        }, confirm: { id, _ in
            XCTAssertEqual(id, 91)
            throw APIError.local("保存失败")
        })
        XCTAssertFalse(saved)
        XCTAssertEqual(draft.conclusion, "复盘原文")
        XCTAssertEqual(draft.saveError, "保存失败")
        XCTAssertFalse(draft.saving)
    }

    private func alert(_ id: Int, status: String = "open") -> ForecastAlertEvent {
        ForecastAlertEvent(id: id, title: "预测下修", level: "critical", snapshot_date: "2026-12-01",
                           message: "较上期下降", suggestion: "检查新签", status: status)
    }

    func testForecastAlertOnlyDisappearsAfterMatchingAcknowledgement() async throws {
        let vm = ForecastAlertsVM()
        let rows = try decode([ForecastAlertEvent].self, #"""
        [{"id":31,"title":"风险","level":"critical","message":"检查缺口","status":"open"},
         {"id":42,"title":"断更","level":"warning","message":"确认日期","status":"open"}]
        """#)
        await vm.load { rows }
        XCTAssertEqual(vm.summary, "2 条 · 点击查看")
        await vm.acknowledge(31) { _ in throw APIError.local("网络不稳定") }
        XCTAssertEqual(vm.failedID, 31)
        XCTAssertEqual(vm.items.map(\.id), [31, 42])
        XCTAssertNil(vm.confirming)
        await vm.acknowledge(31) { _ in self.alert(42, status: "ack") }
        XCTAssertEqual(vm.items.count, 2)
        await vm.acknowledge(31) { id in self.alert(id) }
        XCTAssertEqual(vm.items.count, 2)
        await vm.acknowledge(31) { id in self.alert(id, status: "ack") }
        XCTAssertEqual(vm.items.map(\.id), [42])
        XCTAssertNil(vm.error)
        await vm.acknowledge(42) { id in self.alert(id, status: "resolved") }
        XCTAssertTrue(vm.items.isEmpty)
    }

    func testForecastAlertAccessRevocationClearsStaleRows() async {
        let vm = ForecastAlertsVM()
        await vm.load { [self.alert(10), self.alert(0), self.alert(3, status: "resolved")] }
        XCTAssertEqual(vm.items.map(\.id), [10])
        await vm.load { throw APIError.local("暂时离线") }
        XCTAssertEqual(vm.items.map(\.id), [10])
        await vm.acknowledge(10) { _ in throw APIError(code: 403, message: "权限收回", httpStatus: 403, errorType: nil) }
        XCTAssertTrue(vm.items.isEmpty)
        XCTAssertNotNil(vm.error)
        XCTAssertNil(vm.failedID)
    }

    func testForecastPrioritizesGMVAndProfitWithoutInventingMissingTargets() throws {
        let forecast = try decode(DashForecast.self, #"""
        {"indicators":[{"name":"其他","achievement":{"full_year":{"target":5}}},
                       {"name":"GMV","achievement":{"full_year":{"prob_pct":90}}},
                       {"name":"净利润","annual_outcome":{"complete":false}}]}
        """#)
        let top = DashboardForecastView.headlineIndicators(forecast)
        XCTAssertEqual(top.compactMap(\.name), ["GMV", "净利润", "其他"])
        XCTAssertNil(top.first { $0.name == "净利润" }?.achievement?.full_year)
    }

    func testCompactEntryIntrinsicHeightsAtDuoAndIPadWidths() throws {
        let snapshot = try room()
        let pulse = try decode(ProactivePulseData.self, #"""
        {"overall_state":"attention","stale_warnings":["多条异常也只展示单行入口"],
         "items":[{"id":"1"},{"id":"2"},{"id":"3"},{"id":"4"},{"id":"5"},{"id":"6"}]}
        """#)
        let period = try decode(CpsMetrics.self, #"""
        {"recorded_rows":10,"new_sign_amount":123456789.12,"renewal_amount":123456.78,
         "actual_count":1234567,"new_sign":1000000,"renewal":234567,"actual_amount":10203040}
        """#)
        for width: CGFloat in [390, 680, 720, 780, 1024, 1366] {
            let tier = AdaptiveTier.resolve(width: width, hClass: nil)
            let columns = WarRoomPanel.columns(width: width, accessible: false)
            XCTAssertEqual(columns, width < 680 ? 2 : 4)
            XCTAssertEqual(WarRoomPanel.columns(width: width, accessible: true), 1)
            let inner = min(width, Layout.contentMax) - 32
            for scheme in [ColorScheme.light, .dark] {
                func height(_ view: some View, inset: CGFloat = 0) throws -> CGFloat {
                    let renderer = ImageRenderer(content: view
                        .frame(width: inner - inset)
                        .environment(\.adaptiveTier, tier)
                        .environment(\.containerWidth, width)
                        .environment(\.dynamicTypeSize, .large)
                        .environment(\.colorScheme, scheme)
                        .background(Theme.bgLayout))
                    renderer.scale = 1
                    let image = try XCTUnwrap(renderer.uiImage)
                    XCTAssertEqual(image.size.width, inner - inset, accuracy: 1)
                    return image.size.height
                }
                // 不给定固定高度，避免用外框裁掉意外展开的正文而测试仍通过。
                let pulseHeight = try height(HomeOperatingPulseView(pulse: pulse, onOpenUrl: { _ in }, onRefresh: {}))
                XCTAssertTrue((44...50).contains(pulseHeight))
                let alertHeight = try height(CompactReportButton(title: "预测告警", summary: "200+ 条 · 点击查看", icon: "bell.badge") {})
                XCTAssertTrue((44...50).contains(alertHeight))
                let entryHeight = try height(WarRoomEntries(snapshot: snapshot, columns: columns) { _ in })
                XCTAssertGreaterThanOrEqual(entryHeight, columns == 2 ? 128 : 64)
                XCTAssertLessThanOrEqual(entryHeight, columns == 2 ? 164 : 78)
                let totalsHeight = try height(HomeCpsTotals(period: period), inset: 24)
                XCTAssertGreaterThan(totalsHeight, 30)
                XCTAssertLessThan(totalsHeight, tier.isExpanded ? 74 : 100)
            }
        }
    }
}
