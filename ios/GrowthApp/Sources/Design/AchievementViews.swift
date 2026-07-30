import SwiftUI
import Charts

// ============================================================================
// 目标达成概率的展示件（v1.31.0）。与 web `ForecastGlance.js` / ForecastPage Hero 同口径。
// 色阶阈值与 web probColor() 完全一致：>=70 绿 / >=40 黄 / 其余红——两端看到的颜色必须是同一个意思。
// ============================================================================

enum Achieve {
    static func color(_ pct: Double) -> Color {
        pct >= 70 ? Theme.success : pct >= 40 ? Theme.warning : Theme.danger
    }

    /// 金额类指标按「万」压缩，非金额（如个数）直接取整。与预测页既有 money() 同规则。
    static func amount(_ v: Double, _ unit: String?) -> String {
        let u = unit ?? ""
        return abs(v) >= 10000 ? String(format: "%.1f万%@", v / 10000, u) : "\(Int(v))\(u)"
    }

    /// gap>0 缺口 / <0 富余 / ==0 刚好。返回 nil 表示不值得单独说一句。
    static func gapText(_ gap: Double, _ unit: String?) -> (String, Color)? {
        if gap > 0 { return ("缺口 \(amount(gap, unit))", Theme.danger) }
        if gap < 0 { return ("富余 \(amount(-gap, unit))", Theme.success) }
        return nil
    }
}

// MARK: - 达成概率 Hero（预测页顶部）

struct AchieveHero: View {
    let name: String
    let unit: String?
    let fullYear: DashAchieveBand
    let currentQuarter: DashAchieveBand?

    var body: some View {
        let pct = fullYear.prob_pct
        let tint = Achieve.color(pct)
        return CardView(padding: 14) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Text(name).font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                    Text("全年达成概率").font(.caption2).foregroundStyle(Theme.textTertiary)
                    Spacer()
                    if pct < 40 { PulseDot(color: Theme.danger, size: 7) }
                }
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    SettleNumberText(value: pct, format: { Fmt.pct($0) },
                                     font: .system(size: 34, weight: .heavy, design: .rounded), color: tint)
                    if let cq = currentQuarter {
                        Text("本季 \(Fmt.pct(cq.prob_pct))").font(.caption2).foregroundStyle(Theme.textTertiary)
                    }
                }
                // 概率条：scaleX 铺开，不插值 frame 宽度。
                ProbBar(pct: pct, tint: tint)
                HStack(spacing: 4) {
                    Text("目标 \(Achieve.amount(fullYear.target, unit))").font(.caption2).foregroundStyle(Theme.textSecondary)
                    if let (text, color) = Achieve.gapText(fullYear.gap, unit) {
                        Text("· \(text)").font(.caption2.weight(.semibold)).foregroundStyle(color)
                    }
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(name) 全年达成概率 \(Int(pct))%")
    }
}

// MARK: - 驾驶舱速览卡（web ForecastGlance）

struct ForecastGlanceCard: View {
    let indicators: [DashIndicator]
    var onTap: (() -> Void)?

    /// 只挑有全年目标（后端才会算概率）的指标，最多 3 个——驾驶舱是速览不是清单。
    private var items: [(DashIndicator, DashAchieveBand)] {
        indicators.compactMap { ind in
            ind.achievement?.full_year.map { (ind, $0) }
        }.prefix(3).map { $0 }
    }

    var body: some View {
        if items.isEmpty {
            EmptyView()
        } else {
            CardView {
                VStack(alignment: .leading, spacing: 10) {
                    SectionTitle(text: "🎯 经营预测速览", action: onTap, actionLabel: "看预测")
                    ForEach(Array(items.enumerated()), id: \.element.0.id) { idx, pair in
                        let (ind, fy) = pair
                        let tint = Achieve.color(fy.prob_pct)
                        VStack(alignment: .leading, spacing: 5) {
                            HStack(spacing: 6) {
                                Text(ind.name ?? "—").font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(1)
                                Spacer()
                                if fy.prob_pct < 40 { PulseDot(color: Theme.danger, size: 6) }
                                SettleNumberText(value: fy.prob_pct, format: { Fmt.pct($0) },
                                                 font: .system(size: 17, weight: .bold, design: .rounded), color: tint)
                            }
                            ProbBar(pct: fy.prob_pct, tint: tint, height: 4)
                            if let (text, color) = Achieve.gapText(fy.gap, ind.unit) {
                                Text(text).font(.system(size: 10).weight(.semibold)).foregroundStyle(color)
                            }
                        }
                        .staggerIn(idx)
                    }
                    Text("按当前流速外推的全年达成概率，非承诺值。").font(.caption2).foregroundStyle(Theme.textTertiary)
                }
            }
        }
    }
}

// MARK: - 概率条

struct ProbBar: View {
    let pct: Double
    let tint: Color
    var height: CGFloat = 6

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var filled = false

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.border)
                Capsule().fill(tint)
                    .frame(width: geo.size.width)
                    .scaleEffect(x: filled ? max(0, min(pct, 100)) / 100 : 0, y: 1, anchor: .leading)
            }
        }
        .frame(height: height)
        .onAppear {
            if reduceMotion { filled = true } else { withAnimation(Motion.settle.delay(0.05)) { filled = true } }
        }
        .accessibilityHidden(true)
    }
}

// MARK: - 四季度置信区间图（对齐 web ForecastPage 的 ECharts 图）

struct QuarterBandChart: View {
    let points: [DashQuarterPoint]
    let unit: String?

    /// 已完成季度没有区间（后端 p25/p75 为 null），只有这些点才画带。
    private var banded: [DashQuarterPoint] { points.filter { $0.p25 != nil && $0.p75 != nil } }
    private var hasTarget: Bool { points.contains { $0.target > 0 } }

    /// 与 web ForecastPage 的 actualLine 同构：本季虽然是收官预测，但归在实际线上，
    /// 这样蓝线一直画到"现在"，读图的人能直观看到时间到哪儿了。
    private var actualPoints: [DashQuarterPoint] {
        points.filter { $0.is_actual == true || $0.is_current == true }
    }

    /// 与 web forecastLine 同构：非实际季度，**外加**紧邻预测段的最后一个已完成季度。
    /// 那个桥接点是关键——少了它两条线会断成两截，而不是从同一点分叉。
    private var forecastPoints: [DashQuarterPoint] {
        points.indices.filter { i in
            if points[i].is_actual != true { return true }
            return i + 1 < points.count && points[i + 1].is_actual != true
        }.map { points[$0] }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Chart {
                ForEach(banded) { p in
                    AreaMark(
                        x: .value("季度", p.quarter ?? ""),
                        yStart: .value("下沿", p.p25 ?? 0),
                        yEnd: .value("上沿", p.p75 ?? 0))
                        .foregroundStyle(Theme.primary.opacity(0.16))
                        .interpolationMethod(.catmullRom)
                }
                // 实际段实线、预测段虚线：一眼分清哪些是已经发生的。
                ForEach(actualPoints) { p in
                    LineMark(x: .value("季度", p.quarter ?? ""), y: .value("值", p.value), series: .value("类型", "实际"))
                        .foregroundStyle(Theme.primary)
                        .symbol(.circle)
                }
                ForEach(forecastPoints) { p in
                    LineMark(x: .value("季度", p.quarter ?? ""), y: .value("值", p.value), series: .value("类型", "预测"))
                        .foregroundStyle(Theme.warning)
                        .lineStyle(StrokeStyle(lineWidth: 2, dash: [4, 3]))
                        .symbol(.circle)
                }
                if hasTarget {
                    ForEach(points.filter { $0.target > 0 }) { p in
                        LineMark(x: .value("季度", p.quarter ?? ""), y: .value("目标", p.target), series: .value("类型", "目标"))
                            .foregroundStyle(Theme.textTertiary)
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [2, 2]))
                    }
                }
            }
            .frame(height: 168)
            // ⚠️ 必须显式给出分类域。Swift Charts 的类别轴按 mark 的出现顺序建域，
            // 而这里 AreaMark(置信带，只含未完成季度) 排在实际线之前，
            // 结果 X 轴会排成 Q3 Q4 Q1 Q2 —— 时间轴直接颠倒。
            .chartXScale(domain: points.compactMap { $0.quarter })
            .chartYAxis {
                AxisMarks { value in
                    AxisGridLine().foregroundStyle(Theme.border)
                    AxisValueLabel {
                        if let v = value.as(Double.self) { Text(Achieve.amount(v, nil)).font(.system(size: 9)) }
                    }
                }
            }
            legend
        }
    }

    private var legend: some View {
        HStack(spacing: 12) {
            legendItem(color: Theme.primary, text: "实际", dashed: false)
            legendItem(color: Theme.warning, text: "预测", dashed: true)
            if hasTarget { legendItem(color: Theme.textTertiary, text: "目标", dashed: true) }
            HStack(spacing: 3) {
                RoundedRectangle(cornerRadius: 1).fill(Theme.primary.opacity(0.16)).frame(width: 14, height: 8)
                Text("置信区间").font(.system(size: 10)).foregroundStyle(Theme.textTertiary)
            }
        }
    }

    private func legendItem(color: Color, text: String, dashed: Bool) -> some View {
        HStack(spacing: 3) {
            Capsule().fill(color).frame(width: dashed ? 5 : 14, height: 2)
            if dashed { Capsule().fill(color).frame(width: 5, height: 2) }
            Text(text).font(.system(size: 10)).foregroundStyle(Theme.textTertiary)
        }
    }
}
