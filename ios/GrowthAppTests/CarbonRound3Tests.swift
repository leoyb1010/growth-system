import SwiftUI
import XCTest
@testable import GrowthApp

@MainActor
final class CarbonRound3Tests: XCTestCase {
    private func assertInk(_ actual: [Color], _ expected: [Color], line: UInt = #line) {
        for scheme in [ColorScheme.light, .dark] {
            var env = EnvironmentValues()
            env.colorScheme = scheme
            let colors = actual.map { $0.resolve(in: env) }
            XCTAssertEqual(colors, expected.map { $0.resolve(in: env) }, line: line)
            XCTAssertFalse(colors.contains(Theme.accent.resolve(in: env)), line: line)
            XCTAssertFalse(colors.contains(Theme.primary.resolve(in: env)), line: line)
        }
    }

    func testBusinessInkDirections() {
        let keys = ["t1", "t2_3", "t4_10", "t11_30", "t31_100", "unranked"]
        let buckets = keys.map { AsoRankBucketsBar.colorFor($0) }
        assertInk(buckets, [Theme.up, Theme.upSoft, Theme.heatUp(2), Theme.graphite, Theme.mute, Theme.down])
        let funnel = ["created", "adopted", "actioned", "verified"].map { InsightsLoopView.funnelColor($0) }
        assertInk(funnel, [Theme.graphite, Theme.upSoft, Theme.upSoft, Theme.up])
        let receipts = [-1.0, 0, 1].map(BusinessInk.receipt)
        assertInk(receipts, [Theme.down, Theme.up, Theme.up])
        let ratios = [0.99, 1, 1.01].map(BusinessInk.renewalRatio)
        assertInk(ratios, [Theme.textSecondary, Theme.up, Theme.up])
        let annual = [false, true, nil].map(BusinessInk.annual)
        assertInk(annual, [Theme.down, Theme.up, Theme.textSecondary])
        let risks = ["high", "medium", "low"].map { BusinessInk.risk($0) }
        XCTAssertEqual(risks.map { $0.title }, ["高风险", "中风险", "低风险"])
        assertInk(risks.map { $0.color }, [Theme.down, Theme.downSoft, Theme.mute])
    }

    func testLandscapeIslandAndVerticalDragLimits() {
        let size = CGSize(width: 844, height: 390)
        let insets = EdgeInsets(top: 0, leading: 0, bottom: 21, trailing: 59)
        let bounds = FloatingAIOverlay.DockBounds(size: size, insets: insets, hasBottomTabBar: true, short: true)
        let bottom = bounds.dock(predictedX: 300, y: 500)
        let top = bounds.dock(predictedX: -999, y: -999)
        XCTAssertGreaterThanOrEqual(bounds.tabBarClearance - bottom.height, insets.bottom + 49)
        XCTAssertGreaterThanOrEqual(size.height - bounds.tabBarClearance - 54 + top.height, insets.top + 44)
        XCTAssertEqual(size.width - 18 - insets.trailing - 54 + top.width, 18)
        XCTAssertEqual(bounds.clamp(CGSize(width: -999, height: -999)), top)
    }

    func testTimeoutDismissesUnobservedAlertBeforeLanding() async throws {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let window = scene.map(UIWindow.init(windowScene:)) ?? UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let root = UIViewController()
        window.rootViewController = root
        window.isHidden = false
        defer { window.isHidden = true }
        let host = PresentationHost()
        host.anchor = root.view
        let alert = UIAlertController(title: "未监听跳转广播", message: nil, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default))
        root.present(alert, animated: false)
        XCTAssertTrue(root.presentedViewController === alert)
        NotificationCenter.default.post(name: .growthDismissSheets, object: nil)
        let router = AppRouter()
        let start = ContinuousClock.now
        await host.afterDismissal(timeoutMs: 100) {
            XCTAssertNil(root.presentedViewController)
            router.open(.project(id: 42))
        }
        let elapsed = start.duration(to: .now)
        XCTAssertGreaterThanOrEqual(elapsed, .milliseconds(100))
        XCTAssertLessThan(elapsed, .seconds(1))
        XCTAssertEqual(router.pending, .project(id: 42))
    }

    func testChangeRequiresAdjacentRecordedNaturalDay() {
        func day(_ date: String, _ amount: Double?) -> HeatmapDay {
            .init(date: date, dayNumber: Int(date.suffix(2))!, value: amount, count: 1,
                  state: amount == nil ? .missing : amount == 0 ? .zero : .value)
        }
        let zero = day("2026-12-01", 0)
        let prior = day("2026-11-30", 100)
        for missing in [day("2026-11-29", 100), day("2026-11-30", nil), day("2026-11-30", 0)] {
            let invalid = HeatmapLogic.changeVisual(day: zero, previous: missing)
            XCTAssertFalse(invalid.comparable)
            XCTAssertEqual(HeatmapLogic.cellFill(mode: .change, day: zero, vis: invalid), Theme.sunk)
        }
        let drop = HeatmapLogic.changeVisual(day: zero, previous: prior)
        XCTAssertEqual(drop.pct, -100)
        assertInk([HeatmapLogic.cellFill(mode: .change, day: zero, vis: drop)], [Theme.heatDown(5)])
        let flat = day("2026-12-01", 100)
        XCTAssertEqual(HeatmapLogic.cellFill(mode: .change, day: flat,
                         vis: HeatmapLogic.changeVisual(day: flat, previous: prior)), Theme.heatFlat)
    }

    func testSharedAIContextUsesVisibleObjectAcrossTabs() {
        let chat = AIChatVM()
        let project = AIRequestObject(page: "projects", projectId: 42, label: "季度增长")
        chat.setContext(project, fallback: "dashboard")
        XCTAssertEqual(chat.page, "projects")
        XCTAssertEqual(chat.currentObject?.projectId, 42)
        chat.setContext(nil, fallback: DeepLink.forecast.pageKey)
        XCTAssertEqual(chat.page, "forecast")
        XCTAssertNil(chat.currentObject)
        XCTAssertEqual(DeepLink.project(id: 12).pageKey, "projects")
    }

    func testChannelDraftIsolationRecoveryAndSuccessfulReset() async throws {
        let vm = ChannelEntryVM()
        vm.products = try JSONDecoder().decode([CpsDictItem].self, from: Data(#"[{"id":1,"unit_price":38},{"id":2,"unit_price":56}]"#.utf8))
        let start = try XCTUnwrap(CpsDatePreset.date(from: "2026-10-21"))
        vm.date = start.addingTimeInterval(86399)
        vm.pickProduct(1)
        vm.newSign = 3
        vm.unitPriceText = "17"
        vm.date = start.addingTimeInterval(86400)
        XCTAssertEqual(vm.newSign, 0)
        vm.draft.complaint = 2
        vm.date = start
        XCTAssertEqual(vm.newSign, 3)
        XCTAssertEqual(vm.unitPriceText, "17")
        vm.pickProduct(2)
        XCTAssertEqual(vm.newSign, 0)
        XCTAssertEqual(Double(vm.unitPriceText), 56)
        vm.pickProduct(1)
        do {
            try await vm.submit { _ in throw APIError.local("中断") }
            XCTFail("提交未失败")
        } catch { XCTAssertEqual(vm.newSign, 3) }
        try await vm.submit { _ in
            try JSONDecoder().decode(CpsEntryResult.self, from: Data(#"{"effective_count":3,"effective_amount":51}"#.utf8))
        }
        XCTAssertEqual(vm.newSign, 0)
        XCTAssertEqual(Double(vm.unitPriceText), 38)
        XCTAssertTrue(vm.isDirty)
        vm.date = start.addingTimeInterval(86400)
        XCTAssertEqual(vm.draft.complaint, 2)
        vm.draft.complaint = 0
        XCTAssertFalse(vm.isDirty)
        vm.date = CpsDatePreset.todayEnd.addingTimeInterval(1)
        XCTAssertFalse(vm.canSubmit)
    }

    func testSearchDoesNotRevokeExplicitProjectOnFold() throws {
        let vm = ProjectsVM()
        vm.projects = try JSONDecoder().decode([Project].self, from: Data(#"[{"id":1,"name":"渠道"},{"id":2,"name":"续费"}]"#.utf8))
        vm.search = "没有结果"
        XCTAssertTrue(vm.sorted.isEmpty)
        for width in [720, 679, 680, 390] {
            let split = ProjectsView.canSplit(width: CGFloat(width), size: .large)
            let selected = ProjectsView.selection(userSelectedProjectID: vm.selectedID(2), splitFallbackID: vm.sorted.first?.id, split: split)
            XCTAssertEqual(selected, 2)
        }
        vm.projects.removeLast()
        XCTAssertNil(vm.selectedID(2))
    }

    func testFilterSheetsRetryOnlyTheMissingSide() async throws {
        let record = try JSONDecoder().decode(CpsDictItem.self, from: Data(#"{"id":5,"name":"产品"}"#.utf8))
        for data in [DashboardVM().dictionaries, BusinessVM().dictionaries, ForecastVM().dictionaries] {
            await data.loadDicts(fetchChannels: { [record] }, fetchProducts: { throw APIError.local("中断") })
            XCTAssertNotNil(data.dictionaryError)
            let sheet = CpsDimensionFilterSheet(dictionaries: data, selectedChannels: [5], selectedProducts: []) { _, _ in }
            await sheet.dictionaries.loadDicts(fetchChannels: { XCTFail("已成功的渠道不应重载"); return [] }, fetchProducts: { [record] })
            XCTAssertNil(data.dictionaryError)
            XCTAssertEqual(data.channels.first?.id, 5)
            XCTAssertEqual(data.products.first?.id, 5)
        }
    }
}
