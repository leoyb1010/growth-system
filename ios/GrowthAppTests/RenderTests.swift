import XCTest
import SwiftUI
@testable import GrowthApp

/// 新增的动效原子与达成概率视图没有任何逻辑断言能覆盖「它到底画出来了没有」。
/// 这里用 ImageRenderer（iOS 16+）把它们离屏渲染成位图，断言：
///   1. 能渲染出来（不抛、不为 nil）——GeometryReader / mask / Chart 写错会在这里炸；
///   2. 画面不是纯色——`.mask()` 用错、frame 塌成 0、前景色与背景同色都会导致纯色。
///
/// ImageRenderer 不跑视图生命周期，所以拿到的是**静止态**（动画前）。
/// 这正是需要守住的那一帧：静止态必须已经可读，动效只是锦上添花。
/// 若某个组件只在 onAppear 后才有内容，静止态纯色 → 这里会红，正是我们要的。
///
/// PNG 会落到 GROWTHAPP_RENDER_DUMP 指定目录（未设则跳过落盘），便于人工过目。
@MainActor
final class RenderTests: XCTestCase {

    private var dumpDir: URL? {
        ProcessInfo.processInfo.environment["GROWTHAPP_RENDER_DUMP"].map { URL(fileURLWithPath: $0) }
    }

    private func render<V: View>(_ view: V, _ size: CGSize, _ name: String) throws -> UIImage {
        let renderer = ImageRenderer(content:
            view.frame(width: size.width, height: size.height).background(Theme.bgLayout))
        renderer.scale = 2
        let image = try XCTUnwrap(renderer.uiImage, "\(name) 没渲染出图")
        if let dir = dumpDir, let png = image.pngData() {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try? png.write(to: dir.appendingPathComponent("\(name).png"))
        }
        return image
    }

    /// 采样若干像素，只要出现两种不同颜色就算「有内容」。
    private func isFlat(_ image: UIImage) -> Bool {
        guard let cg = image.cgImage else { return true }
        let w = cg.width, h = cg.height
        var buf = [UInt8](repeating: 0, count: w * h * 4)
        guard let ctx = CGContext(data: &buf, width: w, height: h, bitsPerComponent: 8,
                                  bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return true }
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        let first = Array(buf[0..<4])
        var stride = 0
        while stride < buf.count - 4 {
            if Array(buf[stride..<(stride + 4)]) != first { return false }
            stride += 4 * 97   // 质数步长，避免刚好踩在规则条纹上
        }
        return true
    }

    private func assertHasContent(_ view: some View, _ size: CGSize, _ name: String) throws {
        let image = try render(view, size, name)
        XCTAssertFalse(isFlat(image), "\(name) 渲染成了纯色——静止态没有可读内容")
    }

    func testContinuousProjectRowsRenderAtNarrowAndRegularWidths() throws {
        let samples = [
            #"{"id":1,"name":"渠道合作持续运营与联合活动拓展","management_mode":"continuous","progress_pct":99,"status":"进行中","operating_status":"正常运营","cycle_goal":{"year":2026,"quarter":"Q4","metric_name":"新增有效渠道","actual_value":12,"target_value":20,"unit":"家"},"goal_attainment_pct":60,"owner_name":"张三"}"#,
            #"{"id":2,"name":"会员续费召回","management_mode":"continuous","progress_pct":99,"status":"进行中","operating_status":"待评估","project_progress_text":"未设置本期目标","owner_name":"李四"}"#
        ]
        for (index, json) in samples.enumerated() {
            let p = try JSONDecoder().decode(Project.self, from: Data(json.utf8))
            for width in [320.0, 390.0, 760.0] {
                try assertHasContent(CardView(refined: true) { ProjectRow(project: p) },
                                     CGSize(width: width, height: 190), "continuous-project-\(index)-\(Int(width))")
            }
        }
    }

    // MARK: 达成概率视图

    private func band(_ prob: Double, gap: Double = 0) -> DashAchieveBand {
        let json = #"{"target":5000000,"prob_pct":\#(prob),"gap":\#(gap)}"#
        return try! JSONDecoder().decode(DashAchieveBand.self, from: Data(json.utf8))
    }

    func testAchieveHeroRenders() throws {
        // 三档颜色都过一遍：低概率那档还会挂 PulseDot，容易踩布局问题。
        for (prob, tag) in [(88.0, "high"), (55.0, "mid"), (18.0, "low")] {
            try assertHasContent(
                AchieveHero(name: "GMV", unit: "元", fullYear: band(prob, gap: 880000),
                            currentQuarter: band(prob + 5)),
                CGSize(width: 390, height: 150), "achieve-hero-\(tag)")
        }
    }

    func testAchievedForecastKeepsClosingAmountAndSurplus() throws {
        let ind = try JSONDecoder().decode(DashIndicator.self, from: Data(#"{"name":"GMV","unit":"万元","achievement":{"full_year":{"target":6704,"actual_ytd":8012,"prob_pct":100,"gap":-3870,"state":"locked"}},"horizons":[{"key":"full_year","p10":10000,"p25":10300,"p50":10574,"p75":10840,"p90":11000,"state":"locked"}]}"#.utf8))
        let fy = try XCTUnwrap(ind.achievement?.full_year)
        XCTAssertEqual(Achieve.amount(10574, "万元"), DashPresentation.amount(10574, "万元"))
        XCTAssertFalse(Achieve.amount(10574, "万元").contains("万万"))
        XCTAssertTrue(try XCTUnwrap(Achieve.gapText(fy.gap, "万元")).0.contains("预计超目标"))
        for width in [320.0, 390.0, 760.0] {
            try assertHasContent(AchieveHero(name: "GMV", unit: "万元", fullYear: fy, currentQuarter: nil,
                                            yearHorizon: ind.horizon("full_year")),
                                 CGSize(width: width, height: 310), "achieved-hero-\(Int(width))")
            try assertHasContent(ForecastGlanceCard(indicators: [ind]),
                                 CGSize(width: width, height: 300), "achieved-glance-\(Int(width))")
        }
    }

    func testForecastGlanceRenders() throws {
        let forecast = try JSONDecoder().decode(DashForecast.self, from: Data("""
        {"indicators":[
          {"name":"GMV","unit":"元","achievement":{"full_year":{"target":5000000,"prob_pct":31.5,"gap":880000}}},
          {"name":"利润","unit":"元","achievement":{"full_year":{"target":900000,"prob_pct":76.0,"gap":-42000}}}
        ]}
        """.utf8))
        try assertHasContent(ForecastGlanceCard(indicators: forecast.indicators ?? []),
                             CGSize(width: 390, height: 240), "forecast-glance")
    }

    func testQuarterBandChartRenders() throws {
        let points = try JSONDecoder().decode([DashQuarterPoint].self, from: Data("""
        [{"quarter":"Q1","value":900000,"p25":null,"p75":null,"target":800000,"is_actual":true,"is_current":false},
         {"quarter":"Q2","value":950000,"p25":null,"p75":null,"target":900000,"is_actual":true,"is_current":false},
         {"quarter":"Q3","value":1100000,"p25":880000,"p75":1320000,"target":1000000,"is_actual":false,"is_current":true},
         {"quarter":"Q4","value":1200000,"p25":984000,"p75":1416000,"target":1100000,"is_actual":false,"is_current":false}]
        """.utf8))
        try assertHasContent(QuarterBandChart(points: points, unit: "元"),
                             CGSize(width: 358, height: 200), "quarter-band-chart")
    }

    /// 全部季度都已完成（p25/p75 全 null）时不能崩，也不该整张空白。
    func testQuarterBandChartWithNoBands() throws {
        let points = try JSONDecoder().decode([DashQuarterPoint].self, from: Data("""
        [{"quarter":"Q1","value":900000,"p25":null,"p75":null,"target":800000,"is_actual":true,"is_current":false},
         {"quarter":"Q2","value":950000,"p25":null,"p75":null,"target":900000,"is_actual":true,"is_current":false}]
        """.utf8))
        try assertHasContent(QuarterBandChart(points: points, unit: "元"),
                             CGSize(width: 358, height: 200), "quarter-band-nobands")
    }

    // MARK: 动效原子的静止态

    func testStatusButtonIdleRenders() throws {
        try assertHasContent(
            StatusButton(title: "提交数据", icon: "paperplane.fill") { },
            CGSize(width: 358, height: 60), "status-button-idle")
    }

    func testStepProgressRenders() throws {
        for step in 0..<4 {
            try assertHasContent(StepProgress(steps: WeeklyReportVM.genSteps, current: step),
                                 CGSize(width: 320, height: 70), "step-progress-\(step)")
        }
    }

    /// 骨架屏最容易出的错是 `.mask()` 把自己遮成全透明 → 一片空白。
    func testSkeletonRenders() throws {
        try assertHasContent(SkeletonView(lines: 3),
                             CGSize(width: 358, height: 120), "skeleton")
    }

    func testLoadStateLoadingRenders() throws {
        try assertHasContent(
            LoadStateView(isLoading: true, error: nil, retry: nil) { Text("不该出现") },
            CGSize(width: 390, height: 420), "loadstate-loading")
    }

    // Reduce Motion 无法在测试里注入：`\.accessibilityReduceMotion` 是只读环境键。
    // 不为了可测性给每个原子加一层自定义 key —— 降级路径的正确性靠构造保证：
    // 每个原子都是 `if reduceMotion { 状态 = 终值 } else { withAnimation { 状态 = 终值 } }`，
    // 两条分支的终值是同一个表达式，不存在只在动画里才正确的值。


    // MARK: iPad / 大屏尺寸
    //
    // 这个 App 的 TARGETED_DEVICE_FAMILY 一直是 "1,2"，也就是它一直能装到 iPad 上。
    // 但所有布局都按 iPhone 竖屏写的，13" iPad 横屏实测：概率卡进度条被拉到 1300pt、
    // 置信区间图宽高比 8:1（33% 的增长被压成水平线）、步骤条节点间是 1300pt 的连线。
    //
    // horizontalSizeClass 是**可写**环境键（accessibilityReduceMotion 不是），
    // 所以这里能把三档真实场景都跑到：iPhone、iPad 分屏(compact)、iPad 横屏(regular)。

    /// 三档尺寸：名字、宽度、size class。iPad 分屏后宽度会变 compact，
    /// 那时必须退回单列布局 —— 看 UIDevice.idiom 会在分屏下给出错误答案，所以生产代码看 size class。
    private static let widthMatrix: [(tag: String, width: CGFloat, sizeClass: UserInterfaceSizeClass)] = [
        ("iphone", 390, .compact),
        ("ipad-split", 507, .compact),
        ("ipad-land", 1366, .regular),
    ]

    private func quarterPoints() throws -> [DashQuarterPoint] {
        try JSONDecoder().decode([DashQuarterPoint].self, from: Data("""
        [{"quarter":"Q1","value":900000,"p25":null,"p75":null,"target":800000,"is_actual":true,"is_current":false},
         {"quarter":"Q2","value":950000,"p25":null,"p75":null,"target":900000,"is_actual":true,"is_current":false},
         {"quarter":"Q3","value":1100000,"p25":880000,"p75":1320000,"target":1000000,"is_actual":false,"is_current":true},
         {"quarter":"Q4","value":1200000,"p25":984000,"p75":1416000,"target":1100000,"is_actual":false,"is_current":false}]
        """.utf8))
    }

    /// 三档尺寸下关键视图都要渲染得出内容。宽度变化最容易把内容挤没或撑爆。
    func testKeyViewsRenderAcrossWidthMatrix() throws {
        let points = try quarterPoints()
        for m in Self.widthMatrix {
            try assertHasContent(
                AchieveHero(name: "GMV", unit: "元", fullYear: band(31.5, gap: 880000), currentQuarter: band(63))
                    .padding(16).contentColumn()
                    .environment(\.horizontalSizeClass, m.sizeClass),
                CGSize(width: m.width, height: 220), "w-hero-\(m.tag)")

            try assertHasContent(
                QuarterBandChart(points: points, unit: "元")
                    .padding(16).contentColumn()
                    .environment(\.horizontalSizeClass, m.sizeClass),
                CGSize(width: m.width, height: 420), "w-chart-\(m.tag)")

            try assertHasContent(
                HeroMetric(label: "GMV 完成率", rate: 72, actual: 3_600_000, target: 5_000_000)
                    .padding(16).contentColumn()
                    .environment(\.horizontalSizeClass, m.sizeClass),
                CGSize(width: m.width, height: 220), "w-hero-metric-\(m.tag)")
        }
    }

    /// 宽度约束必须**真的生效**：regular 宽度下内容被夹在中间，两侧留出背景。
    ///
    /// 取样点 x=80 是关键：不加 contentColumn 时，卡片从 padding(16) 处铺到 1350pt，
    /// x=80 落在卡片上（白色）；加了之后内容宽 1080 居中，左边距 143 + padding 16，
    /// 卡片从 x≈159 才开始，x=80 仍是背景色。所以这一个像素就能区分改没改对。
    func testContentColumnActuallyConstrainsOnRegularWidth() throws {
        let view = AchieveHero(name: "GMV", unit: "元", fullYear: band(72), currentQuarter: nil)
            .padding(16).contentColumn()

        let constrained = try render(view.environment(\.horizontalSizeClass, .regular),
                                     CGSize(width: 1366, height: 200), "constrain-regular")
        XCTAssertTrue(try samePixel(constrained, CGPoint(x: 8, y: 100), CGPoint(x: 80, y: 100)),
                      "regular 宽度下 x=80 应仍是背景色——内容没有被夹住居中")

        // compact 下必须完全不生效：iPhone 的观感不能因为这次改动有任何变化。
        let full = try render(view.environment(\.horizontalSizeClass, .compact),
                             CGSize(width: 1366, height: 200), "constrain-compact")
        XCTAssertFalse(try samePixel(full, CGPoint(x: 8, y: 100), CGPoint(x: 80, y: 100)),
                       "compact 下不该有额外边距，x=80 应落在卡片上")
    }

    /// 取两点像素比较是否同色。
    private func samePixel(_ image: UIImage, _ a: CGPoint, _ b: CGPoint) throws -> Bool {
        let cg = try XCTUnwrap(image.cgImage)
        let w = cg.width, h = cg.height
        var buf = [UInt8](repeating: 0, count: w * h * 4)
        let ctx = try XCTUnwrap(CGContext(data: &buf, width: w, height: h, bitsPerComponent: 8,
                                          bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        // render 时 scale = 2，逻辑点要换算成像素。
        func px(_ p: CGPoint) -> [UInt8] {
            let x = min(max(Int(p.x * 2), 0), w - 1)
            let y = min(max(Int(p.y * 2), 0), h - 1)
            let i = (y * w + x) * 4
            return Array(buf[i..<(i + 4)])
        }
        return px(a) == px(b)
    }

    /// StepProgress 的步数是 0 也不能崩（空数组直接不渲染，但不能抛）。
    func testStepProgressEmptyIsSafe() throws {
        let image = try render(StepProgress(steps: [], current: 0),
                              CGSize(width: 320, height: 70), "step-progress-empty")
        XCTAssertNotNil(image, "空步骤要安全退化，不能崩")
    }
}
