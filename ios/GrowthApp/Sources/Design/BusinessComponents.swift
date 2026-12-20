import SwiftUI
import Charts
import UIKit

/// 表单共用的非负数校验。只清理合法三位分组，避免把 1,2 错读成 12。
enum BusinessNumber {
    static func validDecimal(_ text: String, optional: Bool = false, maximum: Double = .greatestFiniteMagnitude) -> Bool {
        if optional && clean(text).isEmpty { return true }
        guard let number = try? decimal(text, "") else { return false }
        return number <= maximum
    }

    static func validInteger(_ text: String, optional: Bool = false) -> Bool {
        (optional && clean(text).isEmpty) || (try? integer(text, "")) != nil
    }

    private static func clean(_ input: String) -> String {
        input.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "，", with: ",")
    }

    static func integer(_ input: String, _ label: String) throws -> Int {
        let text = clean(input)
        guard text.wholeMatch(of: #/(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)/#) != nil,
              let value = Int(text.replacingOccurrences(of: ",", with: "")),
              value <= 9_007_199_254_740_991 else {
            throw APIError.local("\(label)须为有效的非负整数")
        }
        return value
    }

    static func decimal(_ input: String, _ label: String) throws -> Double {
        let text = clean(input)
        guard text.wholeMatch(of: #/(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?/#) != nil,
              let value = Double(text.replacingOccurrences(of: ",", with: "")), value.isFinite else {
            throw APIError.local("\(label)须为有效的非负数字")
        }
        return value
    }
}

/// 分类字符串 X 轴稀疏抽样：Swift Charts 的 `.automatic(desiredCount:)` 不会自动折叠 String 分类轴，
/// 直接喂全量日期会导致 20+ 标签挤成一团。保留首尾并均匀抽取，彻底杜绝轴标签重叠。
enum ChartAxis {
    static func thinned(_ labels: [String], maxCount: Int = 5) -> [String] {
        guard labels.count > maxCount, maxCount >= 2 else { return labels }
        let last = labels.count - 1
        var indices: [Int] = []
        for i in 0..<maxCount {
            let idx = Int((Double(i) * Double(last) / Double(maxCount - 1)).rounded())
            if indices.last != idx { indices.append(idx) }
        }
        return indices.map { labels[$0] }
    }
}

// ============================================================================
// 商业级经营组件库（v2.6.0）
// ----------------------------------------------------------------------------
// 严格遵守 Growth System 设计契约：
//   · 交互色统一 Theme.accent（墨灰/纸白），数据色仅用于红涨绿跌语义
//   · 零装饰渐变、零金色/香槟金/装饰绿
//   · 全部动效走 Motion.quick / Motion.standard / Motion.settle，Reduce Motion 直达终值
// ============================================================================

// MARK: - 1. 滑块跟随子页签栏（matchedGeometryEffect）

protocol PillTabItem: Identifiable, Hashable {
    var title: String { get }
    var icon: String { get }
}

struct SubTabPillBar<Tab: PillTabItem>: View {
    let tabs: [Tab]
    @Binding var selection: Tab
    var badgeFor: ((Tab) -> Int)? = nil

    @Namespace private var ns
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(tabs) { item in
                        let active = selection == item
                        let badge = badgeFor?(item) ?? 0
                        Button {
                            if reduceMotion { selection = item }
                            else { withAnimation(Motion.quick) { selection = item } }
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: item.icon)
                                    .font(.caption.weight(.semibold))
                                    .accessibilityHidden(true)
                                Text(item.title)
                                    .font(.subheadline.weight(active ? .bold : .medium))
                                    .lineLimit(1)
                                    .fixedSize(horizontal: true, vertical: false)
                                if badge > 0 {
                                    Text(badge > 99 ? "99+" : "\(badge)")
                                        .font(.caption2.bold())
                                        .monospacedDigit()
                                        .padding(.horizontal, 5).padding(.vertical, 1)
                                        .background(active ? Theme.accentFg.opacity(0.22) : Theme.sel)
                                        .foregroundStyle(active ? Theme.accentFg : Theme.textPrimary)
                                        .clipShape(Capsule())
                                }
                            }
                            .padding(.horizontal, 12)
                            .touchTarget()
                            .foregroundStyle(active ? Theme.accentFg : Theme.textSecondary)
                            .background {
                                if active {
                                    RoundedRectangle(cornerRadius: Theme.radiusControl, style: .continuous)
                                        .fill(Theme.accent)
                                        .matchedGeometryEffect(id: "subtab-pill", in: ns)
                                } else {
                                    RoundedRectangle(cornerRadius: Theme.radiusControl, style: .continuous)
                                        .fill(Theme.bgCard)
                                }
                            }
                            .overlay(
                                RoundedRectangle(cornerRadius: Theme.radiusControl, style: .continuous)
                                    .strokeBorder(active ? Theme.accent : Theme.border, lineWidth: 1)
                            )
                        }
                        .id(item.id)
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(active ? .isSelected : [])
                    }
                }
                .padding(.vertical, 2)
            }
            .onAppear { proxy.scrollTo(selection.id, anchor: .center) }
            .onChange(of: selection) { _, next in
                if reduceMotion { proxy.scrollTo(next.id, anchor: .center) }
                else { withAnimation(Motion.standard) { proxy.scrollTo(next.id, anchor: .center) } }
            }
        }
        .sensoryFeedback(.selection, trigger: selection)
    }
}

// MARK: - 2. 带环比差值的高密度 KPI 瓷砖

struct KpiDeltaTile: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let label: String
    let value: String
    var sub: String? = nil
    var deltaText: String? = nil
    var deltaPositiveIsGood: Bool = true
    var deltaValue: Double? = nil
    var valueColor: Color = Theme.textPrimary

    private var deltaColor: Color {
        guard let d = deltaValue, d != 0 else { return Theme.textTertiary }
        let good = deltaPositiveIsGood ? d > 0 : d < 0
        return good ? Theme.up : Theme.down
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label).font(.caption).foregroundStyle(Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    amount
                    delta
                }.fixedSize(horizontal: true, vertical: false)
                VStack(alignment: .leading, spacing: 3) {
                    amount
                    delta
                }
            }
            if let sub, !sub.isEmpty {
                Text(sub).font(.caption2).foregroundStyle(Theme.textTertiary)
                    .monospacedDigit().fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(Theme.Spacing.group)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Theme.bgCard)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).strokeBorder(Theme.border, lineWidth: 1))
    }

    private var amount: some View {
        Text(value).font(.system(.title3, design: .rounded, weight: .bold))
            .foregroundStyle(valueColor).monospacedDigit()
            .contentTransition(reduceMotion ? .identity : .numericText())
            .animation(reduceMotion ? nil : Motion.quick, value: value)
            .lineLimit(2).minimumScaleFactor(0.8)
    }

    @ViewBuilder private var delta: some View {
        if let deltaText, !deltaText.isEmpty {
            Text(deltaText).font(.caption.weight(.semibold))
                .foregroundStyle(deltaColor).monospacedDigit()
        }
    }
}

// MARK: - 3. 轻提示横幅（错误 / 回执）

struct InlineBanner: View {
    enum Tone { case info, warning, success }
    let text: String
    var tone: Tone = .info
    var onDismiss: (() -> Void)? = nil

    private var bg: Color {
        switch tone {
        case .info: return Theme.surface1
        case .warning: return Theme.feedbackError.opacity(0.08)
        case .success: return Theme.surface1
        }
    }
    private var iconName: String {
        switch tone {
        case .info: return "info.circle"
        case .warning: return "exclamationmark.triangle"
        case .success: return "checkmark.circle"
        }
    }
    private var iconColor: Color {
        switch tone {
        case .info: return Theme.accent
        case .warning: return Theme.feedbackError
        case .success: return Theme.feedbackSuccess
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: iconName)
                .font(.caption.weight(.semibold))
                .foregroundStyle(iconColor)
                .padding(.top, 2)
                .accessibilityHidden(true)
            Text(text)
                .font(.caption)
                .foregroundStyle(tone == .info ? Theme.textPrimary : iconColor)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            if let onDismiss {
                Button(action: onDismiss) {
                    Image(systemName: "xmark").font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.textSecondary).touchTarget()
                }
                .accessibilityLabel("关闭提示")
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(bg)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall, style: .continuous).strokeBorder(Theme.border))
    }
}

enum BusinessInk {
    static func receipt(_ amount: Double) -> Color { amount < 0 ? Theme.down : Theme.up }
    static func renewalRatio(_ ratio: Double) -> Color { ratio >= 1 ? Theme.up : Theme.textSecondary }
    static func annual(_ achieved: Bool?) -> Color {
        guard let achieved else { return Theme.textSecondary }
        return achieved ? Theme.up : Theme.down
    }

    static func risk(_ level: String?) -> (title: String, color: Color) {
        switch level?.lowercased() {
        case "high", "critical": return ("高风险", Theme.down)
        case "medium": return ("中风险", Theme.downSoft)
        case "low": return ("低风险", Theme.mute)
        default: return ("风险未评级", Theme.mute)
        }
    }
}

struct BusinessRiskTag: View {
    let level: String?
    var body: some View {
        let risk = BusinessInk.risk(level)
        StatusTag(risk.title, color: risk.color)
    }
}

// MARK: - 4. ASO 排名档位分布条（6 档可点击查看占比）

struct AsoRankBucketsBar: View {
    let buckets: AsoRankBuckets
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var selectedKey: String? = nil
    @State private var settled = false

    static func colorFor(_ key: String) -> Color {
        switch key {
        case "t1": return Theme.up
        case "t2_3": return Theme.upSoft
        case "t4_10": return Theme.heatUp(2)
        case "t11_30": return Theme.graphite
        case "t31_100": return Theme.mute
        default: return Theme.down
        }
    }

    var body: some View {
        let total = max(1, buckets.total)
        let activeSegs = buckets.segments.filter { $0.count > 0 }
        VStack(alignment: .leading, spacing: 10) {
            AdaptiveRow {
                Text("排名档位分布").font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                if let dt = buckets.date {
                    Text(dt).font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                }
                Spacer()
                Text("共 \(buckets.total) 词").font(.caption).foregroundStyle(Theme.textSecondary).monospacedDigit()
            }

            GeometryReader { geo in
                let gap: CGFloat = 1.5
                let totalGap = CGFloat(max(0, activeSegs.count - 1)) * gap
                let usable = max(0, geo.size.width - totalGap)
                let rawWidths: [CGFloat] = activeSegs.map { max(4, usable * CGFloat($0.count) / CGFloat(total)) }
                let rawSum = max(1, rawWidths.reduce(0, +))
                HStack(spacing: gap) {
                    ForEach(Array(activeSegs.enumerated()), id: \.element.id) { idx, seg in
                        let w = usable * (rawWidths[idx] / rawSum)
                        let isSel = selectedKey == seg.key
                        Rectangle()
                            .fill(Self.colorFor(seg.key))
                            .frame(width: max(1, w), height: isSel ? 18 : 14)
                            .overlay {
                                if isSel {
                                    Rectangle().stroke(Theme.textPrimary, lineWidth: 1.5)
                                }
                            }
                            .scaleEffect(x: settled ? 1 : 0.01, y: 1, anchor: .leading)
                            .accessibilityLabel("\(seg.label) \(seg.count) 词")
                            .onTapGesture {
                                if reduceMotion {
                                    selectedKey = (selectedKey == seg.key) ? nil : seg.key
                                } else {
                                    withAnimation(Motion.quick) {
                                        selectedKey = (selectedKey == seg.key) ? nil : seg.key
                                    }
                                }
                            }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .clipped()
            }
            .frame(height: 20)

            FlowLayout(spacing: 8) {
                ForEach(buckets.segments) { seg in
                    let pct = buckets.total > 0 ? Double(seg.count) / Double(buckets.total) * 100 : 0
                    let isSel = selectedKey == seg.key
                    Button {
                        if reduceMotion { selectedKey = isSel ? nil : seg.key }
                        else { withAnimation(Motion.quick) { selectedKey = isSel ? nil : seg.key } }
                    } label: {
                        HStack(spacing: 4) {
                            Rectangle().fill(Self.colorFor(seg.key)).frame(width: 8, height: 8)
                            Text(seg.label).font(.caption2.weight(.medium)).foregroundStyle(Theme.textSecondary)
                            Text("\(seg.count)").font(.caption2.weight(.bold)).foregroundStyle(Theme.textPrimary).monospacedDigit()
                            if isSel {
                                Text("(\(Fmt.decimal(pct))%)").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                            }
                        }
                        .padding(.horizontal, 7).touchTarget()
                        .background(isSel ? Theme.sel : Theme.surface1)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                        .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(isSel ? Theme.accent : Theme.border))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isSel ? .isSelected : [])
                }
            }
        }
        .onAppear {
            if reduceMotion { settled = true }
            else { withAnimation(Motion.settle) { settled = true } }
        }
        .onChange(of: reduceMotion) { _, reduced in
            if reduced { Motion.withoutAnimation { settled = true } }
        }
    }
}

// MARK: - 5. CPS 三七留成环（签名视觉：名义 30% / 冲量侵蚀缺口 / 实际留成率）

struct CpsShareRingView: View {
    let econ: CpsShareEconomics
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var sweep: CGFloat = 0

    var body: some View {
        let nominal = max(0.01, min(1, econ.default_share))
        let gross = max(1, econ.gross_receipt)
        let erosionFrac = max(0, min(nominal, econ.boost_cost / gross))
        let netFrac = max(0, nominal - erosionFrac)

        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    SectionTitle(text: "三七留成环")
                    Text("默认口径推算 · 非对账")
                        .font(.caption2).foregroundStyle(Theme.textTertiary)
                }

                AdaptiveTwoColumn(minTier: .wide, spacing: 16, leadingRatio: 0.48) {
                    HStack(spacing: 16) {
                        ZStack {
                            Circle()
                                .stroke(Theme.sunk, lineWidth: 14)
                            // 渠道 70%（中性石墨淡色）
                            Circle()
                                .trim(from: CGFloat(nominal) * sweep, to: sweep)
                                .stroke(Theme.mute, style: StrokeStyle(lineWidth: 14, lineCap: .butt))
                                .rotationEffect(.degrees(-90))
                            // 我方净留成（核心红/达成色）
                            Circle()
                                .trim(from: 0, to: CGFloat(netFrac) * sweep)
                                .stroke(Theme.up, style: StrokeStyle(lineWidth: 14, lineCap: .butt))
                                .rotationEffect(.degrees(-90))
                            // 冲量侵蚀缺口（风险绿）
                            if erosionFrac > 0.001 {
                                Circle()
                                    .trim(from: CGFloat(netFrac) * sweep, to: CGFloat(netFrac + erosionFrac) * sweep)
                                    .stroke(Theme.down, style: StrokeStyle(lineWidth: 14, lineCap: .butt))
                                    .rotationEffect(.degrees(-90))
                            }
                            VStack(spacing: 1) {
                                Text("\(Fmt.decimal(econ.effective_share_pct))%")
                                    .font(.system(.headline, design: .rounded, weight: .bold))
                                    .foregroundStyle(Theme.textPrimary)
                                    .monospacedDigit()
                                Text("实际留成")
                                    .font(.caption2)
                                    .foregroundStyle(Theme.textTertiary)
                            }
                        }
                        .frame(width: 108, height: 108)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("实际留成率 \(Fmt.decimal(econ.effective_share_pct))%，冲量侵蚀 \(Fmt.decimal(econ.erosion_pct))%")

                        VStack(alignment: .leading, spacing: 6) {
                            ringLegendRow(color: Theme.up, title: "我方净留成", value: "¥\(Fmt.money(econ.our_share_net))")
                            ringLegendRow(color: Theme.down, title: "冲量成本侵蚀", value: "¥\(Fmt.money(econ.boost_cost))（\(Fmt.decimal(econ.erosion_pct))%）")
                            ringLegendRow(color: Theme.mute, title: "渠道分成(70%)", value: "¥\(Fmt.money(econ.channel_share))")
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                } trailing: {
                    LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
                        miniCell("区间实收", "¥\(Fmt.money(econ.gross_receipt))", Theme.textPrimary)
                        miniCell("有效 GMV", "¥\(Fmt.money(econ.gmv))", Theme.textSecondary)
                        miniCell("名义 30% 留成", "¥\(Fmt.money(econ.our_share_gross))", Theme.up)
                        miniCell("冲量单 / 投放消耗", "\(econ.boost_orders) 单 · ¥\(Fmt.money(econ.ad_spend))", Theme.textSecondary)
                    }
                }

                if let cov = econ.coverage, cov.total_rows > 0 {
                    Text("投流成本覆盖：冲量成本已补 \(cov.boost_cost)/\(cov.total_rows) 行 · 投放消耗已补 \(cov.spend_amount)/\(cov.total_rows) 行")
                        .font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                }
            }
        }
        .onAppear {
            if reduceMotion { sweep = 1 }
            else { withAnimation(Motion.settle) { sweep = 1 } }
        }
        .onChange(of: reduceMotion) { _, reduced in
            if reduced { Motion.withoutAnimation { sweep = 1 } }
        }
    }

    private func ringLegendRow(color: Color, title: String, value: String) -> some View {
        HStack(spacing: 6) {
            Rectangle().fill(color).frame(width: 8, height: 8)
            Text(title).font(.caption2).foregroundStyle(Theme.textSecondary)
            Spacer(minLength: 4)
            Text(value).font(.caption2.weight(.semibold)).foregroundStyle(Theme.textPrimary).monospacedDigit()
        }
    }

    private func miniCell(_ label: String, _ value: String, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.caption2).foregroundStyle(Theme.textTertiary)
            Text(value).font(.subheadline.weight(.bold)).foregroundStyle(color).monospacedDigit().lineLimit(1).minimumScaleFactor(0.78)
        }
        .padding(9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface1)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
    }
}

// MARK: - 6. 首页交互式 CPS 趋势图（7日均线 + 缺数断线 + 拖拽联动热力图）

struct HomeCpsTrendChart: View {
    let rows: [CpsTrendPoint]
    @Binding var selectedDate: String

    @State private var localScrubDate: String?
    @State private var lastFeedback: ContinuousClock.Instant?
    @State private var feedbackTick = 0

    struct ChartItem: Identifiable {
        let index: Int
        let date: String
        let segmentId: Int
        let valueWan: Double
        let ma7Wan: Double?
        let count: Int
        var id: String { date }
    }

    /// `prepare` 在 body 每次求值时调用；只读复用格式化器（iOS 7+ 只读线程安全）。
    private static let ymdFmt: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = CpsDatePreset.beijingCalendar.timeZone
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    /// 计算有效日与 7 日移动均线（仅用已录入日计算，遇缺日自然分段断线）
    static func prepare(_ rows: [CpsTrendPoint]) -> [ChartItem] {
        let sorted = rows
            .filter { ($0.date?.count ?? 0) >= 10 }
            .sorted { ($0.date ?? "") < ($1.date ?? "") }
        var out: [ChartItem] = []
        var window: [(day: Int, amount: Double)] = []
        var segId = 0
        var previousDay: Int?
        let calendar = CpsDatePreset.beijingCalendar
        let formatter = ymdFmt

        for (idx, pt) in sorted.enumerated() {
            guard let dtRaw = pt.date else { continue }
            let dt = String(dtRaw.prefix(10))
            guard pt.recorded_rows != 0, let val = pt.signingGmv, val.isFinite,
                  let date = formatter.date(from: dt),
                  let day = calendar.ordinality(of: .day, in: .era, for: date) else { continue }
            if let prev = previousDay, day != prev + 1 {
                segId += 1
            }
            let wan = val / 10_000.0
            // 七个自然日内只平均已录入的签约额，缺报不补零，也不借用更早的记录。
            window.removeAll { $0.day < day - 6 }
            window.append((day, wan))
            let ma7 = window.count >= 2 ? window.reduce(0) { $0 + $1.amount } / Double(window.count) : nil
            out.append(ChartItem(index: idx, date: dt, segmentId: segId, valueWan: wan, ma7Wan: ma7, count: pt.count))
            previousDay = day
        }
        return out
    }

    var body: some View {
        let items = Self.prepare(rows)
        if items.count > 1 {
            let activeDate = localScrubDate ?? (selectedDate.isEmpty ? nil : selectedDate)
            let activeItem = items.first(where: { $0.date == activeDate }) ?? items.last

            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    if let cur = activeItem {
                        Text(cur.date)
                            .font(.caption.weight(.bold)).monospacedDigit()
                            .foregroundStyle(Theme.textPrimary)
                        Text("签约 \(Fmt.decimal(cur.valueWan)) 万")
                            .font(.caption.weight(.semibold)).monospacedDigit()
                            .foregroundStyle(Theme.up)
                        if let ma = cur.ma7Wan {
                            Text("7日均 \(Fmt.decimal(ma)) 万")
                                .font(.caption2).monospacedDigit()
                                .foregroundStyle(Theme.textSecondary)
                        }
                        Spacer()
                        Text("\(cur.count) 笔")
                            .font(.caption2).monospacedDigit()
                            .foregroundStyle(Theme.textTertiary)
                    }
                }
                .padding(.horizontal, 8).padding(.vertical, 5)
                .background(Theme.surface1)
                .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))

                Chart {
                    ForEach(items) { item in
                        LineMark(
                            x: .value("日期", item.date),
                            y: .value("万元", item.valueWan),
                            series: .value("段", "actual-\(item.segmentId)")
                        )
                        .foregroundStyle(Theme.up)
                        .lineStyle(StrokeStyle(lineWidth: 2))

                        AreaMark(
                            x: .value("日期", item.date),
                            y: .value("万元", item.valueWan),
                            series: .value("面", "area-\(item.segmentId)")
                        )
                        .foregroundStyle(Theme.up.opacity(0.08))

                        if let ma = item.ma7Wan {
                            LineMark(
                                x: .value("日期", item.date),
                                y: .value("7日均", ma),
                                series: .value("均线", "ma-\(item.segmentId)")
                            )
                            .foregroundStyle(Theme.graphite)
                            .lineStyle(StrokeStyle(lineWidth: 1.3, dash: [4, 3]))
                        }
                    }
                    if let cur = activeItem {
                        RuleMark(x: .value("选中", cur.date))
                            .foregroundStyle(Theme.graphite.opacity(0.45))
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 2]))
                        PointMark(x: .value("日期", cur.date), y: .value("万元", cur.valueWan))
                            .foregroundStyle(Theme.up)
                            .symbolSize(48)
                    }
                }
                .chartXAxis {
                    let tickSet = Set(ChartAxis.thinned(items.map(\.date), maxCount: 5))
                    AxisMarks { val in
                        if let s = val.as(String.self), tickSet.contains(s) {
                            AxisValueLabel {
                                Text(String(s.suffix(5)))
                                    .font(.system(size: 10))
                                    .monospacedDigit()
                                    .foregroundStyle(Theme.textTertiary)
                            }
                        }
                    }
                }
                .chartYAxis {
                    AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { val in
                        AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [2, 2])).foregroundStyle(Theme.border)
                        AxisValueLabel {
                            if let v = val.as(Double.self), let iv = safeInt(from: v) {
                                Text("\(iv)万").font(.caption2).monospacedDigit().foregroundStyle(Theme.textTertiary)
                            }
                        }
                    }
                }
                .chartXSelection(value: $localScrubDate)
                .onChange(of: localScrubDate) { previous, next in
                    // 拖动仅更新本地读数，松手后再联动日历。
                    guard let next else {
                        if let previous, items.contains(where: { $0.date == previous }) {
                            selectedDate = previous
                        }
                        return
                    }
                    let now = ContinuousClock.now
                    guard items.contains(where: { $0.date == next }),
                          lastFeedback.map({ now - $0 >= .milliseconds(45) }) ?? true else { return }
                    lastFeedback = now
                    feedbackTick += 1
                }
                .frame(height: 146)
                .sensoryFeedback(.selection, trigger: feedbackTick)

                HStack(spacing: 12) {
                    HStack(spacing: 4) {
                        Rectangle().fill(Theme.up).frame(width: 10, height: 2)
                        Text("日签约 GMV").font(.caption2).foregroundStyle(Theme.textTertiary)
                    }
                    HStack(spacing: 4) {
                        Rectangle().fill(Theme.graphite).frame(width: 10, height: 1.5)
                        Text("7日均线").font(.caption2).foregroundStyle(Theme.textTertiary)
                    }
                    Spacer()
                    Text("点按或长按拖动联动热力图").font(.caption2).foregroundStyle(Theme.textTertiary)
                }
            }
        }
    }
}
