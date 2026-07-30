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

    /// StepProgress 的步数是 0 也不能崩（空数组直接不渲染，但不能抛）。
    func testStepProgressEmptyIsSafe() throws {
        let image = try render(StepProgress(steps: [], current: 0),
                              CGSize(width: 320, height: 70), "step-progress-empty")
        XCTAssertNotNil(image, "空步骤要安全退化，不能崩")
    }
}
