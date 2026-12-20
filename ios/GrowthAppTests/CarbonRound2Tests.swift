import SwiftUI
import XCTest
@testable import GrowthApp

@MainActor
final class CarbonRound2Tests: XCTestCase {
    func testChannelPrivacy() throws {
        XCTAssertEqual(CpsNameToggle.label("示例投放", id: 27, revealed: false), "渠道 #27")
        XCTAssertEqual(CpsNameToggle.label("示例投放", id: nil, revealed: false), "渠道未标注")
        XCTAssertEqual(CpsNameToggle.label("示例投放", id: 27, revealed: true), "示例投放")
        for visible in [false, true] {
            let content = CpsNameToggle(revealed: .constant(visible)).padding().background(Theme.bgLayout)
            let image = try XCTUnwrap(ImageRenderer(content: content).uiImage)
            XCTAssertGreaterThanOrEqual(image.size.height, 44)
            let attachment = XCTAttachment(image: image)
            attachment.name = "CpsPrivacy-\(visible)"
            attachment.lifetime = .keepAlways
            add(attachment)
        }
    }

    func testHeatmapExactWebRGB() {
        // tokens.js 色板按 managementHome.css 中的显示次序排列（暗色 3、4 档互换）。
        let palettes: [(ColorScheme, [Int], [Int])] = [
            (.light, [0xF6E1DD, 0xE8A79D, 0xD2695A, 0xB32619, 0x7A1A10],
                     [0xDDEEE5, 0x9CCDB5, 0x4E9E76, 0x1B6F49, 0x0F4A30]),
            (.dark, [0x3A1712, 0x8A2E22, 0xDE4C3C, 0xE27B6C, 0xF0A196],
                    [0x132A20, 0x245C42, 0x3E9C72, 0x5DB48D, 0x9FD9BC])
        ]
        for (scheme, up, down) in palettes {
            var env = EnvironmentValues()
            env.colorScheme = scheme
            func rgb(_ color: Color) -> Int {
                let c = color.resolve(in: env)
                XCTAssertEqual(c.opacity, 1)
                return [c.red, c.green, c.blue].reduce(0) { ($0 << 8) | Int(($1 * 255).rounded()) }
            }
            XCTAssertEqual((1...5).map { rgb(Theme.heatUp($0)) }, up)
            XCTAssertEqual((1...5).map { rgb(Theme.heatDown($0)) }, down)
            XCTAssertEqual(rgb(Theme.heatFlat), rgb(Theme.sel))
        }
    }

    func testRefundAndFutureHaveDedicatedInk() {
        let refund = HeatmapDay(date: "2026-12-11", dayNumber: 11, value: -5, count: 1, state: .value)
        let future = HeatmapDay(date: "2026-12-13", dayNumber: 13, value: nil, count: nil, state: .future)
        let visual = HeatmapLogic.amountVisual(value: refund.value, positiveSorted: [])
        let fill = HeatmapLogic.cellFill(mode: .amount, day: refund, vis: visual)
        XCTAssertEqual(fill, Theme.downWash)
        XCTAssertTrue(HeatmapLogic.isNetRefund(refund, mode: .amount))
        XCTAssertFalse(HeatmapLogic.isNetRefund(refund, mode: .change))
        for scheme in [ColorScheme.light, .dark] {
            var env = EnvironmentValues()
            env.colorScheme = scheme
            XCTAssertEqual(HeatmapLogic.dateColor(day: refund, mode: .amount, fill: fill, in: env), Theme.downSoftText)
            for mode in HeatmapMode.allCases {
                XCTAssertEqual(HeatmapLogic.dateColor(day: future, mode: mode, fill: .clear, in: env), Theme.textTertiary)
            }
        }
    }

    func testCohortComparesOnlyLatestThreeActuals() throws {
        let data = Data(#"""
        [{"month":"2026-02","is_actual":true,"total_gmv":200},
         {"month":"2026-01","is_actual":true,"total_gmv":10000},
         {"month":"2026-03","is_actual":true,"total_gmv":400},
         {"month":"2026-04","is_actual":true,"total_gmv":300},
         {"month":"2026-05","is_actual":false,"total_gmv":299.99},
         {"month":"2026-06","is_actual":false,"total_gmv":300},
         {"month":"2026-07","is_actual":false,"total_gmv":310}]
        """#.utf8)
        let months = try JSONDecoder().decode([CpsCohortMonth].self, from: data)
        let displayed = CohortChart.displayedMonths(months + Array(repeating: months[6], count: 12))
        XCTAssertEqual(displayed.filter(\.is_actual).count, 4)
        XCTAssertEqual(displayed.first?.month, "2026-01")
        let mean = CohortChart.baselineMean(months)
        XCTAssertEqual(mean, 300)
        XCTAssertEqual(months.suffix(4).map { CohortChart.color($0, baselineMean: mean) },
                       [Theme.graphite, Theme.down, Theme.up, Theme.up])
        XCTAssertEqual(CohortChart.baselineMean([months[0]]), 200)
        XCTAssertNil(CohortChart.baselineMean([months[5]]))
        XCTAssertEqual(CohortChart.color(months[5], baselineMean: nil), Theme.graphite)
    }

    func testHeatmapLocalWidthAndWeek() {
        let rightColumn = (Layout.contentMax - 32 - 16) * (1 - 0.43) - 32
        XCTAssertTrue(HeatmapLogic.showsThreeMonths(cardWidth: rightColumn, typeSize: .large))
        XCTAssertFalse(HeatmapLogic.showsThreeMonths(cardWidth: 519, typeSize: .large))
        XCTAssertTrue(HeatmapLogic.showsThreeMonths(cardWidth: 520, typeSize: .large))
        XCTAssertFalse(HeatmapLogic.showsThreeMonths(cardWidth: 720, typeSize: .accessibility1))
        let days = HeatmapLogic.buildDays(period: .init(year: 2026, quarter: "Q4", mode: "year"),
                                         rows: [], cutoff: "2026-12-11")
        XCTAssertEqual(HeatmapLogic.cutoffWeek(in: days, cutoff: "2026-12-11", leading: 3), 49)
        XCTAssertEqual(HeatmapLogic.cutoffWeek(in: days, cutoff: "2027-01-05", leading: 3), 52)
        XCTAssertEqual(HeatmapLogic.cutoffWeek(in: days, cutoff: "2025-12-31", leading: 3), 0)
    }

    func testFallbackDoesNotPushButExplicitlySelectingFirstRowDoes() {
        XCTAssertEqual(ProjectsView.selection(userSelectedProjectID: nil, splitFallbackID: 42, split: true), 42)
        XCTAssertNil(ProjectsView.selection(userSelectedProjectID: nil, splitFallbackID: 42, split: false))
        XCTAssertEqual(ProjectsView.selection(userSelectedProjectID: 42, splitFallbackID: 42, split: false), 42)
        XCTAssertEqual(ProjectsView.selection(userSelectedProjectID: 9, splitFallbackID: 42, split: true), 9)
    }

    func testDictionaryRecoversEitherSideWithoutReloadingTheOther() async throws {
        let entry = try JSONDecoder().decode(CpsDictItem.self, from: Data(#"{"id":7,"name":"订阅"}"#.utf8))
        for missingChannels in [true, false] {
            let vm = CpsMetricsListVM()
            await vm.loadDicts(fetchChannels: {
                if missingChannels { throw APIError.local("中断") }
                return [entry]
            }, fetchProducts: {
                if !missingChannels { throw APIError.local("中断") }
                return [entry]
            })
            XCTAssertTrue(vm.needsDictionaries)
            XCTAssertNotNil(vm.dictionaryError)
            await vm.loadDicts(fetchChannels: {
                XCTAssertTrue(missingChannels)
                return [entry]
            }, fetchProducts: {
                XCTAssertFalse(missingChannels)
                return [entry]
            })
            XCTAssertFalse(vm.needsDictionaries)
            XCTAssertNil(vm.dictionaryError)
            XCTAssertEqual(vm.channels.first?.id, 7)
            XCTAssertEqual(vm.products.first?.id, 7)
        }
    }

    func testAlertReentryRejectedPerIDAndUnlocksOnFailure() async {
        let vm = CpsAlertsVM()
        var calls: [Int] = []
        var refreshes = 0
        await vm.ack(7, onCountChanged: { refreshes += 1 }) { id in
            calls.append(id)
            XCTAssertTrue(vm.actingIds.contains(id))
            await vm.ack(id, onCountChanged: { refreshes += 1 }) { calls.append($0) }
            await vm.ack(8, onCountChanged: { refreshes += 1 }) { calls.append($0) }
        }
        XCTAssertEqual(calls, [7, 8])
        XCTAssertEqual(refreshes, 2)
        await vm.ack(7, onCountChanged: { refreshes += 1 }) { _ in throw APIError.local("中断") }
        XCTAssertEqual(refreshes, 2)
        XCTAssertTrue(vm.actingIds.isEmpty)
        XCTAssertNotNil(vm.actionError)
    }

    func testCustomRangeNormalizesBeijingDaysOnlyOnApply() throws {
        let start = try XCTUnwrap(CpsDatePreset.date(from: "2026-12-11"))
        let end = try XCTUnwrap(CpsDatePreset.date(from: "2026-12-05"))
        let vm = BusinessVM()
        let prior = vm.activeRange
        _ = CustomRangeSheet(start: start, end: end) { _, _ in XCTFail("尚未应用") }
        XCTAssertEqual(vm.activeRange.start, prior.start)
        XCTAssertEqual(vm.activeRange.end, prior.end)
        let range = CustomRangeSheet.ordered(start, end)
        XCTAssertEqual(range.start, end)
        XCTAssertEqual(range.end, start)
        let same = CustomRangeSheet.ordered(start.addingTimeInterval(3600), start)
        XCTAssertEqual(same.start, same.end)
    }

    func testFloatingAIAlwaysDocksAndClearResetsDraft() {
        let size = CGSize(width: 390, height: 844)
        XCTAssertEqual(FloatingAIOverlay.docked(predictedX: -151, y: 5, in: size, clearance: 96), CGSize(width: -300, height: 0))
        XCTAssertEqual(FloatingAIOverlay.docked(predictedX: -149, y: -900, in: size, clearance: 96), CGSize(width: 0, height: -638))
        let chat = AIChatVM()
        chat.input = "草稿"
        chat.messages = [ChatMessage(isUser: true, text: "历史")]
        _ = AIChatPanel(vm: chat)
        _ = AIChatPanel(vm: chat)
        XCTAssertEqual(chat.messages.count, 1)
        chat.clear()
        XCTAssertTrue(chat.messages.isEmpty)
        XCTAssertTrue(chat.input.isEmpty)
    }

    func testNativeYearOpensAtCutoffAndPeriodControlsFit() async throws {
        for (width, height, scheme, year) in [
            (390, 1640, ColorScheme.light, false), (720, 1400, .dark, false),
            (458, 1000, .dark, false), (390, 1340, .light, true), (1366, 1390, .dark, false)
        ] {
            try await renderDashboard(width: CGFloat(width), height: CGFloat(height), scheme: scheme, year: year)
        }
    }

    @Observable final class FloatingChatState { var value = false }

    private func renderDashboard(width: CGFloat, height: CGFloat, scheme: ColorScheme, year: Bool) async throws {
        let vm = DashboardVM()
        vm.period = .init(year: 2026, quarter: "Q4", mode: year ? "year" : "quarter")
        vm.data = try JSONDecoder().decode(DashboardData.self, from: Data(#"""
        {"time_progress":78,"data_as_of":"2026-12-11T10:00:00","kpi_cards":{
         "total_gmv_rate":80,"total_gmv_target":1500,"total_gmv_actual":1200,
         "total_profit_rate":75,"total_profit_target":400,"total_profit_actual":300,
         "risk_project_count":2,"due_this_week_count":3}}
        """#.utf8))
        vm.cps = try JSONDecoder().decode(CpsDashboard.self, from: Data(#"""
        {"fixed_ranges":{"daily":{"date":"2026-12-11"}},
         "period":{"recorded_rows":7,"actual_amount":93975,"actual_count":147,"new_sign":63,"renewal":85,
                   "new_sign_amount":42600,"renewal_amount":51500},
         "daily":{"recorded_rows":1,"actual_amount":43500,"actual_count":68,"new_sign":28,"renewal":40,
                  "new_sign_amount":18000,"renewal_amount":25500},
         "trend":[{"date":"2026-10-21","amount":7500},{"date":"2026-11-05","amount":12600},
                  {"date":"2026-12-07","amount":0,"new_sign_amount":0,"renewal_amount":0},
                  {"date":"2026-12-08","amount":9500,"count":16,"new_sign_amount":4600,"renewal_amount":4900},
                  {"date":"2026-12-09","amount":-125,"new_sign_amount":0,"renewal_amount":0},
                  {"date":"2026-12-10","amount":21000,"new_sign_amount":9000,"renewal_amount":12000},
                  {"date":"2026-12-11","amount":43500,"count":68,"new_sign_amount":18000,"renewal_amount":25500}]}
        """#.utf8))
        vm.selectedChannelIds = [1]
        vm.projects = try JSONDecoder().decode([Project].self, from: Data(#"""
        [{"id":1,"name":"新客体验优化","owner_name":"增长组","status":"进行中","progress_pct":68},
         {"id":2,"name":"订阅续费","owner_name":"运营组","management_mode":"continuous","operating_status":"正常运营","project_progress_text":"达成率 82%"},
         {"id":3,"name":"渠道对账","owner_name":"财务组","status":"需关注","progress_pct":45},
         {"id":4,"name":"退款流程改进","owner_name":"服务组","status":"进行中","progress_pct":76}]
        """#.utf8))
        let ability = Ability(permissions: [.dashboardRead, .projectRead, .cpsRead, .searchUse, .aiUse], canAccessCpsWarRoom: true)
        let chat = AIChatVM()
        @Bindable var open = FloatingChatState()
        let content = ZStack {
            DashboardView(vm: vm, autoRefresh: false, selectedCpsDate: year ? "" : "2026-12-08",
                          openChat: { open.value = true })
            FloatingAIOverlay(chat: chat, hasBottomTabBar: width < 768, usesToolbar: true,
                              open: $open.value)
        }
            .trackAdaptiveTier()
            .environment(AppRouter())
            .environment(\.ability, ability)
            .environment(\.horizontalSizeClass, width >= 768 ? .regular : .compact)
            .environment(\.colorScheme, scheme)
            .environment(\.locale, Locale(identifier: "zh_CN"))
            .environment(\.dynamicTypeSize, .large)
        let host = UIHostingController(rootView: content)
        host.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        // 挂载在真实活动窗口上，以便 SwiftUI 执行入场动画及导航栏的布局生命周期。
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let container = UIViewController()
        window.rootViewController = container
        window.isHidden = false
        defer { window.isHidden = true }
        container.addChild(host)
        let view = try XCTUnwrap(host.view)
        view.frame = CGRect(x: 0, y: 0, width: width, height: height)
        container.view.addSubview(view)
        host.didMove(toParent: container)
        view.setNeedsLayout()
        view.layoutIfNeeded()
        func matrix(in view: UIView) -> UIScrollView? {
            if let scroll = view as? UIScrollView, scroll.contentSize.width > 700, scroll.bounds.height < 240 { return scroll }
            return view.subviews.lazy.compactMap { matrix(in: $0) }.first
        }
        for step in 0..<35 {
            try await Task.sleep(for: .milliseconds(20))
            view.layoutIfNeeded()
            if step >= 25, !year || (matrix(in: view)?.contentOffset.x ?? 0) > 300 { break }
        }
        func verticalScroll(in view: UIView) -> UIScrollView? {
            if let scroll = view as? UIScrollView, scroll.bounds.height > 500, scroll.contentSize.height > 500 { return scroll }
            return view.subviews.lazy.compactMap { verticalScroll(in: $0) }.first
        }
        let page = try XCTUnwrap(verticalScroll(in: view))
        // 只延长原生窗口的纵向可视区域，保留单一导航栏、真实列宽与年度横向定位。
        for _ in 0..<3 {
            let required = page.contentSize.height + page.adjustedContentInset.top + page.adjustedContentInset.bottom
            let extra = ceil(required - page.bounds.height)
            if abs(extra) <= 1 { break }
            view.frame.size.height += extra
            view.setNeedsLayout()
            view.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(70))
        }
        XCTAssertLessThanOrEqual(page.contentSize.height + page.adjustedContentInset.top, page.bounds.height + 1)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        format.preferredRange = .standard
        let image = UIGraphicsImageRenderer(size: view.bounds.size, format: format).image { _ in
            XCTAssertTrue(view.drawHierarchy(in: view.bounds, afterScreenUpdates: true))
        }
        let attachment = XCTAttachment(data: try XCTUnwrap(image.pngData()), uniformTypeIdentifier: "public.png")
        attachment.name = "Dashboard-\(Int(width))-\(scheme)\(year ? "-year" : "")"
        attachment.lifetime = .keepAlways
        add(attachment)
        XCTAssertEqual(image.size.width, width, accuracy: 0.5)
        let pixels = try XCTUnwrap(image.cgImage)
        let data = try XCTUnwrap(pixels.dataProvider?.data)
        let bytes = try XCTUnwrap(CFDataGetBytePtr(data))
        // 在整张 2× 截图中寻找两个分开的斜纹区域（图例及其上方的日格）。
        // 沿 135° 方向底色不变，横向每约 5.66 像素绿色通道在两色间交替。
        guard pixels.bitsPerPixel == 32 else { return XCTFail("截图须为每像素 32 位") }
        let line = scheme == .dark ? 44 : 227
        let base = scheme == .dark ? 27 : 249
        func green(_ x: Int, _ y: Int) -> Int { Int(bytes[y * pixels.bytesPerRow + x * 4 + 1]) }
        var legendY: Int?
        var matrixHits = 0
        for y in stride(from: pixels.height - 1, through: pixels.height / 2, by: -2) {
            var hits = 0
            for x in stride(from: 0, to: pixels.width - 12, by: 2) {
                guard abs(green(x, y) - line) <= 3, abs(green(x + 5, y) - base) <= 3,
                      abs(green(x + 3, y - 3) - line) <= 3, abs(green(x + 8, y - 3) - base) <= 3,
                      abs(green(x + 11, y) - line) <= 3, abs(green(x + 11, y - 6) - base) <= 3 else { continue }
                hits += 1
            }
            if let legendY, legendY - y > 32 { matrixHits += hits }
            if legendY == nil && hits >= 2 { legendY = y }
            if matrixHits >= 60 { break }
        }
        XCTAssertNotNil(legendY, "未录入图例缺失斜纹")
        XCTAssertGreaterThanOrEqual(matrixHits, 60, "日格未显示 135° 斜纹")
        // 采样卡片区，避免单行恰好落在两张卡片的留白中。
        let cardRows = stride(from: pixels.height / 4, to: pixels.height / 2, by: 8)
        let inkRows = cardRows.filter { y in
            let background = green(0, y)
            return stride(from: 0, to: pixels.width, by: 4).contains { abs(green($0, y) - background) > 40 }
        }
        XCTAssertGreaterThan(inkRows.count, 10, "经营卡片正文为空")
        if width == 458 {
            chat.input = "保留草稿"
            open.value = true
            try await Task.sleep(for: .milliseconds(650))
            XCTAssertNotNil(container.presentedViewController ?? host.presentedViewController)
            NotificationCenter.default.post(name: .growthDismissSheets, object: nil)
            // 等系统完成退场动画，避免 Duo 高负载时检查到转场中的控制器。
            for _ in 0..<60 {
                if !open.value && container.presentedViewController == nil && host.presentedViewController == nil { break }
                try await Task.sleep(for: .milliseconds(50))
            }
            XCTAssertFalse(open.value)
            XCTAssertNil(container.presentedViewController ?? host.presentedViewController)
            XCTAssertEqual(chat.input, "保留草稿")
        }
        if year {
            let scroll = try XCTUnwrap(matrix(in: view))
            let cutoffX: CGFloat = 16 + 49 * 14
            XCTAssertTrue((scroll.contentOffset.x...scroll.contentOffset.x + scroll.bounds.width).contains(cutoffX))
        }
    }

    func testHeaderAndPeriodControlHeightWithActiveFilters() throws {
        let header = HomeCpsHeader(filtered: true, allowWarRoom: true, clear: {}, filter: {}, openWarRoom: {})
            .frame(width: 390 - 32 - 24)
        let image = try XCTUnwrap(ImageRenderer(content: header.environment(\.dynamicTypeSize, .large)).uiImage)
        XCTAssertEqual(image.size.height, 44, accuracy: 1)
        let bar = ReportingPeriodBar(period: .init(year: 2025, quarter: "Q3"), offersReset: true) { _ in }
        let ideal = UIHostingController(rootView: bar.fixedSize().environment(\.dynamicTypeSize, .large))
            .sizeThatFits(in: CGSize(width: 1000, height: 150))
        XCTAssertLessThanOrEqual(ideal.width, 358)
        XCTAssertEqual(ideal.height, 44, accuracy: 1)
    }

    func testPresentationWaitsForOldSheetAndCancelsSupersededRoute() async throws {
        // 单独窗口模拟业务子页独立呈现的控制器，主导航没有相应的 sheet 绑定。
        final class Root: UIViewController {
            var sheet: UIViewController?
            override var presentedViewController: UIViewController? { sheet }
        }
        let root = Root()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = root
        let anchor = UIView()
        root.view.addSubview(anchor)
        window.addSubview(root.view)
        let host = PresentationHost()
        host.anchor = anchor
        root.sheet = UIViewController()
        let old = Task { await host.waitForDismissal() }
        let latest = Task { await host.waitForDismissal() }
        try await Task.sleep(for: .milliseconds(80))
        old.cancel()
        let stale = await old.value
        XCTAssertFalse(stale)
        root.sheet = nil
        let ready = await latest.value
        XCTAssertTrue(ready)
    }
}
