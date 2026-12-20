import SwiftUI
import XCTest
@testable import GrowthApp

@MainActor
final class WorkspaceLayoutTests: XCTestCase {
    private let widths: [CGFloat] = [390, 680, 720, 780, 1024, 1366]

    private func render(_ view: some View, width: CGFloat, scheme: ColorScheme, size: DynamicTypeSize) throws -> UIImage {
        let renderer = ImageRenderer(content: view
            .frame(width: width)
            .background(Theme.bgLayout)
            .environment(\.horizontalSizeClass, width >= 768 ? .regular : .compact)
            .environment(\.containerWidth, width)
            .environment(\.adaptiveTier, AdaptiveTier.resolve(width: width, hClass: nil))
            .environment(\.dynamicTypeSize, size)
            .environment(\.colorScheme, scheme))
        renderer.scale = 1
        let image = try XCTUnwrap(renderer.uiImage)
        XCTAssertEqual(image.size.width, width, accuracy: 1)
        return image
    }

    func testLedgerSurfacesAcrossWidths() throws {
        let view = VStack(spacing: 12) {
            CompactReportButton(title: "周度管理洞察", summary: "125 篇 · 16 待确认", icon: "doc.text") {}
            AdaptiveTwoColumn(leadingRatio: 0.44) {
                KpiDeltaTile(label: "当季累计实收金额", value: "¥12,345.67万", sub: "截至 12 月 11 日", deltaText: "+12.8%", deltaValue: 12.8)
            } trailing: {
                KpiDeltaTile(label: "昨日新签", value: "12,875", sub: "较上周同期", deltaText: "−8.2%", deltaValue: -8.2)
            }
            StaleDataBanner(message: "网络连接中断", retry: {})
        }.padding(16).contentColumn()
        for width in widths {
            for scheme in [ColorScheme.light, .dark] {
                let standard = try render(view, width: width, scheme: scheme, size: .large)
                let large = try render(view, width: width, scheme: scheme, size: .accessibility2)
                XCTAssertGreaterThan(large.size.height, standard.size.height)
                if (width == 390 || width == 720 || width == 1366) {
                    let attachment = XCTAttachment(image: scheme == .dark ? large : standard)
                    attachment.name = "Ledger-\(Int(width))-\(scheme)"
                    attachment.lifetime = .keepAlways
                    add(attachment)
                }
            }
        }
    }

    func testColumnsFollowLocalWidthAndDoNotReserveAnEmptyRail() throws {
        let pair = AdaptiveTwoColumn(spacing: 12, leadingRatio: 0.34) {
            Theme.accent.frame(height: 61)
        } trailing: {
            Theme.graphite.frame(height: 79)
        }
        let single = AdaptiveTwoColumn {
            EmptyView()
        } trailing: {
            Theme.accent.frame(height: 48)
        }
        for width in widths {
            XCTAssertEqual(ProjectsView.canSplit(width: width, size: .large), width >= 680)
            XCTAssertEqual(ProjectsView.canSplit(width: width, size: .accessibility2), width >= 960)
            for scheme in [ColorScheme.light, .dark] {
                let normal = try render(pair, width: width, scheme: scheme, size: .large)
                XCTAssertEqual(normal.size.height, width < 560 ? 152 : 79, accuracy: 1)
                let stacked = try render(pair, width: width, scheme: scheme, size: .accessibility2)
                XCTAssertEqual(stacked.size.height, 152, accuracy: 1)
                let solo = try render(single, width: width, scheme: scheme, size: .large)
                let full = try render(Theme.accent.frame(height: 48), width: width, scheme: scheme, size: .large)
                XCTAssertEqual(solo.size.height, 48, accuracy: 1)
                XCTAssertEqual(solo.pngData(), full.pngData(), "无数据的列不得占宽或留下间距")
            }
        }
        let sheet = try render(pair.frame(width: 390), width: 1366, scheme: .dark, size: .large)
        XCTAssertEqual(sheet.size.height, 152, accuracy: 1)
    }

    func testPeriodAndCalendarSelectionAcrossBoundaries() throws {
        let period = ReportingPeriod(year: 2024, quarter: "Q1")
        let bar = ReportingPeriodBar(period: period) { _ in }
        XCTAssertEqual(bar.choosing("全年"), ReportingPeriod(year: 2024, quarter: "Q1", mode: "year"))
        let yearBar = ReportingPeriodBar(period: bar.choosing("全年")) { _ in }
        XCTAssertEqual(yearBar.choosing("Q3"), ReportingPeriod(year: 2024, quarter: "Q3"))
        let days = HeatmapLogic.buildDays(period: period, rows: [], cutoff: "2024-03-31")
        let feb = days.filter { $0.date.hasPrefix("2024-02") }
        XCTAssertEqual(HeatmapLogic.date(in: feb, matching: 31), "2024-02-29")
        XCTAssertEqual(HeatmapLogic.date(in: feb, matching: 1), "2024-02-01")
        XCTAssertNil(HeatmapLogic.date(in: [], matching: 12))
    }

    func testSubtabAccessAndTouchHeights() throws {
        XCTAssertEqual(AsoSubTab.visible(canWrite: true), AsoSubTab.allCases)
        XCTAssertEqual(AsoSubTab.visible(canWrite: false), [.dashboard, .keywords, .analysis, .coverage, .coverageAnalysis])
        XCTAssertEqual(CpsSubTab.allCases.count, 7)
        for tab in CpsSubTab.allCases { XCTAssertEqual(CpsSubTab.fromDeepLink(tab.rawValue), tab) }
        for width in widths {
            for scheme in [ColorScheme.light, .dark] {
                let bar = SubTabPillBar(tabs: CpsSubTab.allCases, selection: .constant(.admin)) { _ in 135 }
                let image = try render(bar, width: width - 32, scheme: scheme, size: .large)
                XCTAssertGreaterThanOrEqual(image.size.height, 44)
                XCTAssertLessThanOrEqual(image.size.height, 56)
                let compact = CompactReportButton(title: "周度管理洞察", summary: "125 篇 · 16 待确认", icon: "doc.text") {}
                let normal = try render(compact, width: width - 32, scheme: scheme, size: .large)
                XCTAssertEqual(normal.size.height, 44, accuracy: 1)
                let accessible = try render(compact, width: width - 32, scheme: scheme, size: .accessibility2)
                if width == 390 { XCTAssertGreaterThan(accessible.size.height, 64) }
                let barImage = try render(ReportingPeriodBar(period: .init(year: 2025, quarter: "Q1"),
                                                              offersReset: true) { _ in },
                                          width: width - 32, scheme: scheme, size: .large)
                XCTAssertGreaterThanOrEqual(barImage.size.height, 44)
            }
        }
    }

    func testRecoveryPreservesDraftAndInvalidationRemovesUnavailableProducts() async throws {
        let vm = ChannelEntryVM()
        vm.newSign = 37
        await vm.loadProducts { throw APIError.local("网络中断") }
        XCTAssertEqual(vm.productError, "网络中断")
        XCTAssertFalse(vm.loadingProducts)
        XCTAssertFalse(vm.canSubmit)
        await vm.loadProducts { [] }
        XCTAssertNil(vm.productError)
        XCTAssertFalse(vm.canSubmit)
        let data = Data(#"[{"id":42,"name":"月度订阅","unit_price":68}]"#.utf8)
        await vm.loadProducts { try JSONDecoder().decode([CpsDictItem].self, from: data) }
        XCTAssertNil(vm.productError)
        XCTAssertFalse(vm.canSubmit)
        vm.pickProduct(42)
        XCTAssertTrue(vm.canSubmit)
        XCTAssertEqual(vm.newSign, 37)
        vm.saving = true
        XCTAssertFalse(vm.canSubmit)
        vm.saving = false
        await vm.loadProducts { throw APIError(code: 403, message: "权限收回", httpStatus: 403, errorType: nil) }
        XCTAssertFalse(vm.canSubmit)
        XCTAssertNil(vm.productId)
        XCTAssertTrue(vm.products.isEmpty)
        XCTAssertEqual(vm.newSign, 37)
    }

    // Menu、分段控件和键盘输入框依赖 UIKit。原生托管视图能把它们一起画出来。
    private func renderNative(_ content: some View, width: CGFloat, scheme: ColorScheme,
                              size: DynamicTypeSize = .large) throws -> UIImage {
        let view = content
            .fixedSize(horizontal: false, vertical: true)
            .frame(width: width, height: size.isAccessibilitySize ? 1800 : 860, alignment: .top)
            .background(Theme.bgLayout)
            .environment(\.horizontalSizeClass, width >= 768 ? .regular : .compact)
            .environment(\.containerWidth, width)
            .environment(\.adaptiveTier, AdaptiveTier.resolve(width: width, hClass: nil))
            .environment(\.dynamicTypeSize, size)
            .environment(\.colorScheme, scheme)
        let host = UIHostingController(rootView: view)
        // 离屏组件画布自带 16pt 页边距，不继承 Duo 系统侧栏的安全区。
        host.safeAreaRegions = []
        host.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        let surface = try XCTUnwrap(host.view)
        let fitting = host.sizeThatFits(in: CGSize(width: width, height: 2000))
        surface.frame = CGRect(origin: .zero, size: fitting)
        surface.setNeedsLayout()
        surface.layoutIfNeeded()
        XCTAssertEqual(fitting.width, width, accuracy: 1)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let result = UIGraphicsImageRenderer(size: fitting, format: format).image { _ in
            XCTAssertTrue(surface.drawHierarchy(in: surface.bounds, afterScreenUpdates: true))
        }
        let cg = try XCTUnwrap(result.cgImage)
        let pixels = try XCTUnwrap(cg.dataProvider?.data)
        let bytes = try XCTUnwrap(CFDataGetBytePtr(pixels))
        let stride = cg.bytesPerRow
        let rowLength = cg.width * cg.bitsPerPixel / 8
        // 顶、底一行都应是同色页边距；正文中必须有不同于画布的像素。
        XCTAssertEqual(memcmp(bytes, bytes + (cg.height - 1) * stride, rowLength), 0, "底部被裁切")
        XCTAssertNotEqual(memcmp(bytes, bytes + (cg.height / 2) * stride, rowLength), 0, "空白截图")
        return result
    }

    func testHomeSelectionAndReadableLedger() throws {
        let rows = try JSONDecoder().decode([CpsTrendPoint].self, from: Data(#"""
        [{"date":"2026-12-06","amount":0},{"date":"2026-12-07","amount":21053.7},
         {"date":"2026-12-08","amount":7230},{"date":"2026-12-09","amount":-562.4},
         {"date":"2026-12-10","amount":63042},{"date":"2026-12-11","amount":120583.92}]
        """#.utf8))
        let period = ReportingPeriod(year: 2026, quarter: "Q4")
        let view = VStack(spacing: 12) {
            ReportingPeriodBar(period: period) { _ in }
            CompactReportButton(title: "经营脉冲", summary: "6 项待看", icon: "waveform.path.ecg") {}
            CardView(refined: true) {
                VStack(alignment: .leading, spacing: 8) {
                    SectionTitle(text: "日实收热力图")
                    HomeHeatmapView(period: period, rows: rows, cutoff: "2026-12-11")
                }
            }
        }.padding(16).contentColumn().tint(Theme.accent)
        for width in widths {
            for scheme in [ColorScheme.light, .dark] {
                let image = try renderNative(view, width: width, scheme: scheme)
                if width == 390 && scheme == .dark {
                    let accessible = try renderNative(view, width: width, scheme: scheme, size: .accessibility2)
                    let attachment = XCTAttachment(image: accessible)
                    attachment.name = "Home-LargeType"
                    attachment.lifetime = .keepAlways
                    add(attachment)
                }
                if width == 390 || width == 720 || width == 1366 {
                    let attachment = XCTAttachment(image: image)
                    attachment.name = "Home-\(Int(width))-\(scheme)"
                    attachment.lifetime = .keepAlways
                    add(attachment)
                }
            }
        }
    }
}
