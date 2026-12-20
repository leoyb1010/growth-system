import SwiftUI

// ============================================================================
// 日实收热力日历（对齐 Web v1.111.2 HomeHeatmap.jsx + heatPresentation.js）
// ----------------------------------------------------------------------------
// · 双口径切换：「金额」（5 档分位红 + 净退款绿）与「日环比」（涨红跌绿 5 档，±0.5% 持平）
// · 季度模式：真实自然月 3 个月历网格（周一到周日，格内日期数字，昨日深框）
// · 全年模式：52 周矩阵（月标签可点击直达对应季度）
// · 动效：点击日格微弹反馈 + 选中外框联动 + 底部详情数值提交微动效（Reduce Motion 直达终值）
// ============================================================================

enum HeatmapMode: String, CaseIterable, Identifiable {
    case amount, change
    var id: String { rawValue }
    var title: String { self == .amount ? "金额" : "日环比" }
}

enum HeatmapDayState: Equatable {
    case future, missing, masked, zero, value
}

struct HeatmapDay: Identifiable, Equatable {
    let date: String
    let dayNumber: Int
    let value: Double?
    let count: Int?
    let state: HeatmapDayState
    var id: String { date }
}

struct HeatmapVisual: Equatable {
    enum Tone: Equatable { case up, down, neutral }
    let comparable: Bool
    let tone: Tone
    let tier: Int
    let pct: Double?
    let reason: String?
}

enum HeatmapLogic {
    /// 跨月切换时保留日号，月底落在目标月最后一天。
    static func date(in days: [HeatmapDay], matching day: Int) -> String? {
        guard !days.isEmpty else { return nil }
        return days[min(max(1, day), days.count) - 1].date
    }

    static func cutoffWeek(in days: [HeatmapDay], cutoff: String, leading: Int) -> Int {
        days.lastIndex { $0.date <= cutoff }.map { ($0 + leading) / 7 } ?? 0
    }

    static func showsThreeMonths(cardWidth: CGFloat, typeSize: DynamicTypeSize) -> Bool {
        cardWidth >= 520 && !typeSize.isAccessibilitySize
    }

    static func isNetRefund(_ day: HeatmapDay, mode: HeatmapMode) -> Bool {
        mode == .amount && day.state == .value && (day.value ?? 0) < 0
    }

    static func dateColor(day: HeatmapDay, mode: HeatmapMode, fill: Color, in environment: EnvironmentValues) -> Color {
        if day.state == .future { return Theme.textTertiary }
        if isNetRefund(day, mode: mode) { return Theme.downSoftText }
        return dateColor(on: fill, in: environment)
    }

    static func cellFill(mode: HeatmapMode, day: HeatmapDay, vis: HeatmapVisual) -> Color {
        switch day.state {
        case .future: return Color.clear
        case .missing: return Theme.surface1
        case .masked: return Theme.sunk
        case .zero:
            if mode == .change {
                guard vis.comparable else { return Theme.sunk }
                if vis.tier > 0 { return vis.tone == .up ? Theme.heatUp(vis.tier) : Theme.heatDown(vis.tier) }
                return Theme.heatFlat
            }
            return Theme.bgCard
        case .value:
            if mode == .amount {
                if isNetRefund(day, mode: mode) { return Theme.downWash }
                return vis.tier > 0 ? Theme.heatUp(vis.tier) : Theme.bgCard
            } else {
                if !vis.comparable { return Theme.sunk }
                if vis.tier == 0 { return Theme.heatFlat }
                return vis.tone == .up ? Theme.heatUp(vis.tier) : Theme.heatDown(vis.tier)
            }
        }
    }

    /// 用线性 sRGB 计算最终底色的相对亮度。选择对比度更高的黑或白，最低约 4.58:1。
    static func dateColor(on fill: Color, in environment: EnvironmentValues) -> Color {
        func luminance(_ color: Color.Resolved) -> Double {
            0.2126 * Double(color.linearRed) + 0.7152 * Double(color.linearGreen) + 0.0722 * Double(color.linearBlue)
        }
        let resolved = fill.resolve(in: environment)
        let alpha = Double(resolved.opacity)
        let background = alpha == 1 ? 0 : luminance(Theme.surface1.resolve(in: environment))
        let light = luminance(resolved) * alpha + background * (1 - alpha)
        return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? .black : .white
    }

    private static let ymd: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "Asia/Shanghai") ?? .current
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    static var beijingCalendar: Calendar {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Asia/Shanghai") ?? .current
        return cal
    }

    static func periodRange(for period: ReportingPeriod) -> (start: String, end: String) {
        let startMonth = period.isYear ? 1 : (quarterIndex(period.quarter) - 1) * 3 + 1
        let endMonth = period.isYear ? 12 : startMonth + 2
        let cal = beijingCalendar
        let endFirst = cal.date(from: DateComponents(year: period.year, month: endMonth, day: 1)) ?? Date()
        let endDay = cal.range(of: .day, in: .month, for: endFirst)?.count ?? 30
        return (
            String(format: "%04d-%02d-01", period.year, startMonth),
            String(format: "%04d-%02d-%02d", period.year, endMonth, endDay)
        )
    }

    static func quarterIndex(_ q: String) -> Int {
        switch q {
        case "Q1": return 1
        case "Q2": return 2
        case "Q3": return 3
        default: return 4
        }
    }

    /// 0 = 周一 ... 6 = 周日
    static func weekdayMondayFirst(_ dateStr: String) -> Int {
        guard let d = ymd.date(from: dateStr) else { return 0 }
        let wd = beijingCalendar.component(.weekday, from: d) // 1 = Sun, 2 = Mon ... 7 = Sat
        return (wd + 5) % 7
    }

    static func previousDate(_ dateStr: String) -> String? {
        guard let d = ymd.date(from: dateStr),
              let prev = beijingCalendar.date(byAdding: .day, value: -1, to: d) else { return nil }
        return ymd.string(from: prev)
    }

    static func buildDays(period: ReportingPeriod, rows: [CpsTrendPoint], cutoff: String) -> [HeatmapDay] {
        let range = periodRange(for: period)
        guard let startDate = ymd.date(from: range.start),
              let endDate = ymd.date(from: range.end) else { return [] }
        var byDate: [String: CpsTrendPoint] = [:]
        for r in rows {
            if let dt = r.date, dt.count >= 10 {
                byDate[String(dt.prefix(10))] = r
            }
        }
        let cal = beijingCalendar
        var out: [HeatmapDay] = []
        var cur = startDate
        while cur <= endDate {
            let s = ymd.string(from: cur)
            let dayNum = cal.component(.day, from: cur)
            let row = byDate[s]
            let val = row?.recorded_rows == 0 ? nil : row?.amount
            let state: HeatmapDayState
            if s > cutoff {
                state = .future
            } else if row == nil || row?.recorded_rows == 0 {
                state = .missing
            } else if val == nil {
                state = .masked
            } else if val == 0 {
                state = .zero
            } else {
                state = .value
            }
            out.append(HeatmapDay(date: s, dayNumber: dayNum, value: val, count: row?.count, state: state))
            guard let next = cal.date(byAdding: .day, value: 1, to: cur) else { break }
            cur = next
        }
        return out
    }

    static func amountVisual(value: Double?, positiveSorted: [Double]) -> HeatmapVisual {
        guard let value, value.isFinite, value != 0 else {
            return HeatmapVisual(comparable: true, tone: .neutral, tier: 0, pct: nil, reason: nil)
        }
        if value < 0 {
            return HeatmapVisual(comparable: true, tone: .down, tier: 0, pct: nil, reason: nil)
        }
        guard !positiveSorted.isEmpty else {
            return HeatmapVisual(comparable: true, tone: .up, tier: 1, pct: nil, reason: nil)
        }
        let firstIdx = positiveSorted.firstIndex(of: value) ?? 0
        let lastIdx = positiveSorted.lastIndex(of: value) ?? firstIdx
        let rank = (Double(firstIdx + lastIdx) / 2.0 + 0.5) / Double(positiveSorted.count)
        let tier = max(1, min(5, Int(ceil(rank * 5.0))))
        return HeatmapVisual(comparable: true, tone: .up, tier: tier, pct: nil, reason: nil)
    }

    static func changeVisual(day: HeatmapDay, previous: HeatmapDay?) -> HeatmapVisual {
        func uncomp(_ reason: String) -> HeatmapVisual {
            HeatmapVisual(comparable: false, tone: .neutral, tier: 0, pct: nil, reason: reason)
        }
        switch day.state {
        case .future: return uncomp("未来日期，环比不可比")
        case .missing: return uncomp("本日未录入，环比不可比")
        case .masked: return uncomp("本日金额未授权，环比不可比")
        case .zero, .value: break
        }
        guard let val = day.value, val.isFinite else { return uncomp("本日金额缺失，环比不可比") }
        guard let prev = previous, prev.date == previousDate(day.date) else { return uncomp("未取得前一自然日数据，环比不可比") }
        if prev.state == .missing || prev.state == .future { return uncomp("未取得前一自然日数据，环比不可比") }
        if prev.state == .masked { return uncomp("前一自然日金额未授权，环比不可比") }
        guard let prevVal = prev.value, prevVal.isFinite, prevVal > 0 else { return uncomp("前一自然日非正值，环比不可比") }

        let pct = ((val - prevVal) / prevVal) * 100.0
        let mag = abs(pct)
        if mag < 0.5 {
            return HeatmapVisual(comparable: true, tone: .neutral, tier: 0, pct: pct, reason: "持平（绝对变动不足 0.5%）")
        }
        let tier: Int
        if mag < 3 { tier = 1 }
        else if mag < 10 { tier = 2 }
        else if mag < 25 { tier = 3 }
        else if mag < 50 { tier = 4 }
        else { tier = 5 }
        return HeatmapVisual(comparable: true, tone: pct > 0 ? .up : .down, tier: tier, pct: pct, reason: nil)
    }
}

/// 135° 斜线，垂直于线段的周期为 4pt（2pt 实线 + 2pt 底色）。
struct DiagonalStripeFill: View {
    var body: some View {
        Canvas { context, size in
            context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(Theme.surface1))
            var path = Path()
            let step = CGFloat(4) * CGFloat(2).squareRoot()
            for x in stride(from: CGFloat.zero, through: size.width + size.height + step, by: step) {
                path.move(to: CGPoint(x: x, y: 0))
                path.addLine(to: CGPoint(x: x - size.height, y: size.height))
            }
            context.stroke(path, with: .color(Theme.border), lineWidth: 2)
        }
        .clipped()
        .overlay(Rectangle().strokeBorder(Theme.borderSubtle, lineWidth: 0.5))
    }
}

struct HomeHeatmapView: View {
    let period: ReportingPeriod
    let rows: [CpsTrendPoint]
    let cutoff: String
    var externalSelectedDate: Binding<String>? = nil
    var onSelectPeriod: ((ReportingPeriod) -> Void)?

    @Environment(\.self) private var environment
    @Environment(\.adaptiveTier) private var tier
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var highlights
    @Environment(\.displayScale) private var displayScale
    @State private var selectionTick = 0
    @State private var mode: HeatmapMode = .amount
    @State private var chosenDate: String = ""
    @State private var cardWidth: CGFloat = 0

    private var effectiveSelectedDate: String {
        if let ext = externalSelectedDate?.wrappedValue, !ext.isEmpty { return ext }
        return chosenDate
    }

    private func updateSelectedDate(_ date: String) {
        chosenDate = date
        externalSelectedDate?.wrappedValue = date
    }

    private func selectDay(_ date: String) {
        guard date != effectiveSelectedDate else { return }
        selectionTick += 1
        withAnimation(reduceMotion ? nil : Motion.controlSnappy) { updateSelectedDate(date) }
    }

    private struct MonthBucket: Identifiable {
        let monthKey: String
        let monthNum: Int
        let days: [HeatmapDay]
        var id: String { monthKey }
    }

    // 只缓存数据和口径，选日不重新分桶、排序或解析日期。
    private struct RowInput: Equatable {
        let date: String?
        let amount: Double?
        let count: Int
        let recorded: Int?
    }
    private struct SnapshotInput: Equatable {
        let period: ReportingPeriod
        let cutoff: String
        let mode: HeatmapMode
        let rows: [RowInput]
    }
    private final class SnapshotCache {
        var input: SnapshotInput?
        var snapshot: HeatmapSnapshot?
    }
    @State private var cache = SnapshotCache()
    private struct HeatmapSnapshot {
        let days: [HeatmapDay]
        let monthBuckets: [MonthBucket]
        let visualByDate: [String: HeatmapVisual]
        let byDate: [String: HeatmapDay]
        var selectedDay: HeatmapDay?
    }

    private func selectedSnapshot() -> HeatmapSnapshot {
        let key = SnapshotInput(period: period, cutoff: cutoff, mode: mode, rows: rows.map {
            RowInput(date: $0.date, amount: $0.amount, count: $0.count, recorded: $0.recorded_rows)
        })
        var result: HeatmapSnapshot
        if key == cache.input, let saved = cache.snapshot {
            result = saved
        } else {
            result = makeSnapshot()
            cache.input = key
            cache.snapshot = result
        }
        result.selectedDay = result.byDate[effectiveSelectedDate] ?? result.selectedDay
        return result
    }

    private func makeSnapshot() -> HeatmapSnapshot {
        let days = HeatmapLogic.buildDays(period: period, rows: rows, cutoff: cutoff)
        let positiveSorted = days.compactMap { $0.state == .value ? $0.value : nil }.filter { $0 > 0 }.sorted()

        var byDate: [String: HeatmapDay] = [:]
        byDate.reserveCapacity(days.count)
        var order: [String] = []
        var bucketMap: [String: [HeatmapDay]] = [:]
        var visualByDate: [String: HeatmapVisual] = [:]
        visualByDate.reserveCapacity(days.count)

        for d in days {
            byDate[d.date] = d
            let key = String(d.date.prefix(7))
            if bucketMap[key] == nil {
                order.append(key)
                bucketMap[key] = []
            }
            bucketMap[key]?.append(d)

            if mode == .amount {
                visualByDate[d.date] = HeatmapLogic.amountVisual(value: d.value, positiveSorted: positiveSorted)
            } else {
                let prev = HeatmapLogic.previousDate(d.date).flatMap { byDate[$0] }
                visualByDate[d.date] = HeatmapLogic.changeVisual(day: d, previous: prev)
            }
        }

        let monthBuckets = order.map { key in
            MonthBucket(monthKey: key, monthNum: Int(key.suffix(2)) ?? 1, days: bucketMap[key] ?? [])
        }
        let selectedDay = byDate[cutoff]
            ?? days.last(where: { $0.state == .value })
            ?? days.first

        return HeatmapSnapshot(
            days: days,
            monthBuckets: monthBuckets,
            visualByDate: visualByDate,
            byDate: byDate,
            selectedDay: selectedDay
        )
    }

    var body: some View {
        let snap = selectedSnapshot()
        VStack(alignment: .leading, spacing: 12) {
            AdaptiveRow(spacing: 10) {
                HStack(spacing: 4) {
                    ForEach(HeatmapMode.allCases) { item in
                        let active = item == mode
                        Button { withAnimation(reduceMotion ? nil : Motion.controlSnappy) { mode = item } } label: {
                            Text(item.title).font(.subheadline.weight(active ? .bold : .medium))
                                .foregroundStyle(active ? Theme.accent : Theme.textSecondary)
                                .padding(.horizontal, Theme.Spacing.control)
                                .touchTarget()
                                .overlay(alignment: .bottom) {
                                    if active {
                                        Theme.accent.frame(height: 2)
                                            .matchedGeometryEffect(id: "mode", in: highlights)
                                    }
                                }
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(active ? .isSelected : [])
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel("热力图口径")
                .frame(maxWidth: .infinity, alignment: .leading)
                if let first = snap.days.first?.date, let last = snap.days.last?.date {
                    Text("\(first.dropFirst(5))–\(last.dropFirst(5)) · \(snap.days.count)天")
                        .font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                }
            }

            if period.isYear {
                yearMatrix(snap)
            } else {
                quarterCalendars(snap)
            }

            legendBar
            Text(mode == .amount
                 ? "金额：正实收按本期分位分 5 档红，同值同色；净负实收单列风险绿。"
                 : "日环比：仅对比前一自然日（须为正值）；波动 <0.5% 持平，按 3%/10%/25%/50% 分 5 档。")
                .font(.caption2).foregroundStyle(Theme.textTertiary)
                .fixedSize(horizontal: false, vertical: true)

            if let sel = snap.selectedDay {
                detailBar(sel, snap: snap)
            }
            heatmapStatsStrip(snap)
        }
        .background(
            GeometryReader { geo in
                Color.clear
                    .onAppear { cardWidth = geo.size.width }
                    .onChange(of: geo.size.width) { _, w in cardWidth = w }
            }
        )
        .sensoryFeedback(.selection, trigger: selectionTick)
        .sensoryFeedback(.selection, trigger: mode)
        .onAppear {
            if effectiveSelectedDate.isEmpty, let selected = snap.selectedDay { updateSelectedDate(selected.date) }
        }
        .onChange(of: period) { _, _ in
            updateSelectedDate(snap.selectedDay?.date ?? cutoff)
        }
        .onChange(of: externalSelectedDate?.wrappedValue ?? "") { _, ext in
            if !ext.isEmpty && chosenDate != ext { chosenDate = ext }
        }
    }

    // MARK: - 季度三自然月历

    private var monthWidth: CGFloat { Theme.Spacing.touch * 7 + 6 + 12 }

    @ViewBuilder private func quarterCalendars(_ snap: HeatmapSnapshot) -> some View {
        if HeatmapLogic.showsThreeMonths(cardWidth: cardWidth, typeSize: typeSize) {
            HStack(alignment: .top, spacing: 10) {
                ForEach(snap.monthBuckets) { monthGridCard($0, snap: snap) }
            }
        } else if let selected = snap.selectedDay,
                  let current = snap.monthBuckets.first(where: { selected.date.hasPrefix($0.monthKey) }) {
            HStack(spacing: 4) {
                ForEach(snap.monthBuckets) { month in
                    let active = month.id == current.id
                    Button {
                        if let date = HeatmapLogic.date(in: month.days, matching: selected.dayNumber) {
                            selectDay(date)
                        }
                    } label: {
                        Text("\(month.monthNum)月").font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity, minHeight: 32)
                            .foregroundStyle(active ? Theme.accentFg : Theme.textPrimary)
                            .background {
                                if active { Capsule().fill(Theme.accent).matchedGeometryEffect(id: "month", in: highlights) }
                            }
                            .background(Theme.surface1, in: Capsule())
                            .touchTarget()
                    }
                    .buttonStyle(.plain).accessibilityAddTraits(active ? .isSelected : [])
                }
            }
            if cardWidth > 0 && cardWidth < monthWidth {
                ScrollView(.horizontal) {
                    monthGridCard(current, snap: snap).frame(width: monthWidth)
                }
            } else {
                monthGridCard(current, snap: snap)
            }
        }
    }

    private func monthGridCard(_ bucket: MonthBucket, snap: HeatmapSnapshot) -> some View {
        let leading = bucket.days.first.map { HeatmapLogic.weekdayMondayFirst($0.date) } ?? 0
        let weekdays = ["一", "二", "三", "四", "五", "六", "日"]
        let dayCols = Array(repeating: GridItem(.flexible(), spacing: 1), count: 7)

        return VStack(alignment: .leading, spacing: 6) {
            if HeatmapLogic.showsThreeMonths(cardWidth: cardWidth, typeSize: typeSize) {
                HStack {
                    Text("\(bucket.monthNum)月").font(.footnote.weight(.bold)).foregroundStyle(Theme.textPrimary)
                    Spacer()
                    Text("\(bucket.days.count)天").font(.caption2).foregroundStyle(Theme.textTertiary)
                }
            }
            LazyVGrid(columns: dayCols, spacing: 1) {
                ForEach(weekdays, id: \.self) { w in
                    Text(w).font(.caption.weight(.medium)).dynamicTypeSize(...DynamicTypeSize.xxxLarge).foregroundStyle(Theme.textTertiary)
                        .frame(maxWidth: .infinity)
                }
                ForEach(0..<leading, id: \.self) { _ in
                    Color.clear.aspectRatio(1, contentMode: .fit)
                }
                ForEach(bucket.days) { day in
                    dayCell(day, snap: snap, compact: false, monthID: bucket.id)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(6)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Theme.surface1)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall, style: .continuous).strokeBorder(Theme.border))
    }

    // MARK: - 全年 52 周热力矩阵

    private func yearMatrix(_ snap: HeatmapSnapshot) -> some View {
        let days = snap.days
        let leading = days.first.map { HeatmapLogic.weekdayMondayFirst($0.date) } ?? 0
        let totalSlots = leading + days.count
        let weeks = Int(ceil(Double(totalSlots) / 7.0))
        let cell: CGFloat = tier.isWide ? 13 : 11
        let gap: CGFloat = 3
        let weekdayAxis = ["一", "", "三", "", "五", "", "日"]

        let target = HeatmapLogic.cutoffWeek(in: days, cutoff: cutoff, leading: leading)
        return ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .bottom, spacing: 4) {
                    VStack(spacing: gap) {
                        ForEach(Array(weekdayAxis.enumerated()), id: \.offset) { _, label in
                            Text(label).font(.system(size: 10)).foregroundStyle(Theme.textTertiary)
                                .frame(width: 12, height: cell)
                        }
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        // 每个自然月独占从月初所在周到下个月初前的宽度，按钮无偏移重叠。
                        HStack(spacing: 0) {
                            ForEach(snap.monthBuckets) { bucket in
                                let first = days.firstIndex { $0.date.hasPrefix(bucket.monthKey) } ?? 0
                                let start = (first + leading) / 7
                                let end = bucket.monthNum == 12 ? weeks : (first + leading + bucket.days.count) / 7
                                Button {
                                    let q = (bucket.monthNum - 1) / 3 + 1
                                    onSelectPeriod?(ReportingPeriod(year: period.year, quarter: "Q\(q)", mode: "quarter"))
                                } label: {
                                    Text("\(bucket.monthNum)月").font(.caption.weight(.medium))
                                        .foregroundStyle(Theme.textSecondary)
                                        .frame(width: CGFloat(end - start) * (cell + gap), alignment: .leading)
                                        .frame(minWidth: Theme.Spacing.touch, minHeight: 36, alignment: .bottom)
                                        .padding(.bottom, 2).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        HStack(spacing: gap) {
                            ForEach(0..<weeks, id: \.self) { w in
                                VStack(spacing: gap) {
                                    ForEach(0..<7, id: \.self) { row in
                                        let idx = w * 7 + row - leading
                                        if days.indices.contains(idx) {
                                            dayCell(days[idx], snap: snap, compact: true, size: cell)
                                        } else {
                                            Color.clear.frame(width: cell, height: cell)
                                        }
                                    }
                                }
                                .id(w)
                            }
                        }
                    }
                }
                .padding(2)
            }
            .onChange(of: "\(period.year)-\(cutoff)", initial: true) { _, _ in
                proxy.scrollTo(target, anchor: .center)
            }
        }
    }

    // MARK: - 日格

    private func visual(for day: HeatmapDay, snap: HeatmapSnapshot) -> HeatmapVisual {
        snap.visualByDate[day.date]
            ?? HeatmapVisual(comparable: false, tone: .neutral, tier: 0, pct: nil, reason: nil)
    }

    private func dayCell(_ day: HeatmapDay, snap: HeatmapSnapshot, compact: Bool, size: CGFloat = 24, monthID: String = "") -> some View {
        let vis = visual(for: day, snap: snap)
        let fill = HeatmapLogic.cellFill(mode: mode, day: day, vis: vis)
        let isSelected = snap.selectedDay?.date == day.date
        let isYesterday = day.date == cutoff
        let singleMonth = !compact && !HeatmapLogic.showsThreeMonths(cardWidth: cardWidth, typeSize: typeSize)
        let selectionID = singleMonth ? "\(monthID)-day" : "day"

        return Button {
            selectDay(day.date)
        } label: {
            ZStack {
                Rectangle().fill(fill)
                if day.state == .missing {
                    DiagonalStripeFill()
                } else if day.state == .future {
                    Rectangle().stroke(Theme.border, style: StrokeStyle(lineWidth: 0.8, dash: [2, 2]))
                } else if HeatmapLogic.isNetRefund(day, mode: mode) {
                    Rectangle().strokeBorder(Theme.downSoft, lineWidth: 1 / displayScale)
                } else if mode == .amount && day.state == .zero {
                    Rectangle().strokeBorder(Theme.mute, lineWidth: 0.8)
                } else if mode == .change && !vis.comparable {
                    Rectangle().strokeBorder(Theme.mute, style: StrokeStyle(lineWidth: 0.6, dash: [2, 2]))
                }
                if !compact {
                    Text("\(day.dayNumber)")
                        .font(.system(.subheadline, design: .rounded, weight: isYesterday || isSelected ? .bold : .medium))
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .lineLimit(1).minimumScaleFactor(0.65)
                        .foregroundStyle(HeatmapLogic.dateColor(day: day, mode: mode, fill: fill, in: environment))
                        .monospacedDigit()
                }
            }
            .aspectRatio(1, contentMode: .fit)
            .frame(width: compact ? size : nil, height: compact ? size : nil)
            .contentShape(Rectangle())
            .overlay {
                if isSelected && !isYesterday {
                    selectedRing
                        .matchedGeometryEffect(id: selectionID, in: highlights)
                        .allowsHitTesting(false)
                } else if isYesterday {
                    Rectangle().stroke(Theme.textPrimary, lineWidth: 1.4)
                }
            }
        }
        .buttonStyle(.plain)
        .zIndex(isSelected ? 2 : (isYesterday ? 1 : 0))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityLabel("\(day.date)\(isYesterday ? "，昨日" : "")，\(descriptionText(for: day, snap: snap))")
    }

    // MARK: - 图例与当日详情

    private var selectedRing: some View {
        Rectangle().stroke(Theme.accent, lineWidth: 2)
            .overlay(Rectangle().inset(by: 1).strokeBorder(Theme.surface1, lineWidth: 1))
    }

    private var legendChips: some View {
        FlowLayout(spacing: 8) {
            if mode == .amount {
                legendChip("实收0", fill: Theme.bgCard, border: Theme.mute)
            }
            HStack(spacing: 4) {
                DiagonalStripeFill().frame(width: 12, height: 12)
                Text("未录入")
            }.font(.caption2).foregroundStyle(Theme.textTertiary).fixedSize()
            if mode == .change { legendChip("不可比", fill: Theme.sunk, border: Theme.mute, dashed: true) }
            legendChip("深框为昨日", fill: .clear, border: Theme.textPrimary)
            HStack(spacing: 4) {
                selectedRing.frame(width: 10, height: 10).background(Theme.graphite)
                Text("双框为选中")
            }.font(.caption2).foregroundStyle(Theme.textTertiary).fixedSize()
            legendChip("未来", fill: .clear, border: Theme.border, dashed: true)
            if mode == .amount {
                legendChip("净退款", fill: Theme.downWash, border: Theme.downSoft, text: Theme.downSoftText)
            }
        }
    }

    private var legendScale: some View {
        Group {
            if mode == .amount {
                HStack(spacing: 2) {
                    Text("低").font(.caption2).foregroundStyle(Theme.textTertiary)
                    ForEach(1...5, id: \.self) { t in
                        Rectangle().fill(Theme.heatUp(t)).frame(width: 8, height: 8)
                    }
                    Text("高").font(.caption2).foregroundStyle(Theme.textTertiary)
                }
            } else {
                HStack(spacing: 2) {
                    Text("跌").font(.caption2).foregroundStyle(Theme.textTertiary)
                    ForEach([5, 4, 3, 2, 1], id: \.self) { t in
                        Rectangle().fill(Theme.heatDown(t)).frame(width: 7, height: 7)
                    }
                    Rectangle().fill(Theme.heatFlat).frame(width: 7, height: 7)
                    Text("持平").font(.caption2).foregroundStyle(Theme.textSecondary)
                    ForEach(1...5, id: \.self) { t in
                        Rectangle().fill(Theme.heatUp(t)).frame(width: 7, height: 7)
                    }
                    Text("涨").font(.caption2).foregroundStyle(Theme.textTertiary)
                }
            }
        }
    }

    private var legendBar: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) {
                legendChips.fixedSize(horizontal: true, vertical: true)
                Spacer(minLength: 6)
                legendScale.fixedSize(horizontal: true, vertical: true)
            }
            VStack(alignment: .leading, spacing: 6) {
                legendChips.frame(maxWidth: .infinity, alignment: .leading)
                legendScale
            }
        }
    }

    private func legendChip(_ title: String, fill: Color, border: Color?, dashed: Bool = false, text: Color = Theme.textTertiary) -> some View {
        HStack(spacing: 4) {
            Rectangle().fill(fill).frame(width: 9, height: 9)
                .overlay {
                    if let border {
                        Rectangle().strokeBorder(border, style: StrokeStyle(lineWidth: border == Theme.downSoft ? 1 / displayScale : 1, dash: dashed ? [2, 1.5] : []))
                    }
                }
            Text(title).font(.caption2).foregroundStyle(text).fixedSize()
        }
    }

    private func heatmapStatsStrip(_ snap: HeatmapSnapshot) -> some View {
        let recorded = snap.days.filter { $0.state == .value || $0.state == .zero }
        let values = recorded.compactMap(\.value)
        let avg = values.isEmpty ? nil : values.reduce(0, +) / Double(values.count)
        let peak = recorded.max(by: { ($0.value ?? -.infinity) < ($1.value ?? -.infinity) })
        return AdaptiveRow {
            statCell("已录入", "\(recorded.count) 天")
            statCell("日均实收", avg.map { "\(Fmt.wanFromYuan($0)) 万" } ?? "—")
            statCell(peak.map { "峰值 · \($0.date.suffix(5))" } ?? "峰值日",
                     peak.map { "\(Fmt.wanFromYuan($0.value)) 万" } ?? "—")
        }
    }

    private func statCell(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption2).monospacedDigit().foregroundStyle(Theme.textTertiary)
            Text(value).font(.caption.weight(.semibold)).foregroundStyle(Theme.textPrimary).monospacedDigit().fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 8).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface1)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
    }

    private func detailBar(_ day: HeatmapDay, snap: HeatmapSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                dayStep(-1, from: day, snap: snap)
                Menu {
                    ForEach(snap.monthBuckets) { month in
                        Menu("\(month.monthNum)月") {
                            ForEach(month.days) { item in
                                Button("\(item.dayNumber)日") { selectDay(item.date) }
                            }
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(day.date).font(.footnote.weight(.bold)).monospacedDigit()
                        Image(systemName: "chevron.down").font(.caption)
                    }
                    .foregroundStyle(Theme.textPrimary)
                    .frame(maxWidth: .infinity, minHeight: Theme.Spacing.touch)
                    .contentShape(Rectangle())
                }
                .accessibilityLabel("选择日期，当前 \(day.date)")
                dayStep(1, from: day, snap: snap)
            }
            Text((day.date == cutoff ? "昨日 · " : "") + descriptionText(for: day, snap: snap))
                .font(.footnote).foregroundStyle(Theme.textSecondary).monospacedDigit()
                .contentTransition(reduceMotion ? .identity : .numericText())
                .animation(reduceMotion ? nil : Motion.quick, value: day)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .background(Theme.surface1)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall, style: .continuous).strokeBorder(Theme.border))
    }

    private func dayStep(_ step: Int, from day: HeatmapDay, snap: HeatmapSnapshot) -> some View {
        let index = (snap.days.firstIndex(of: day) ?? 0) + step
        return Button {
            if snap.days.indices.contains(index) { selectDay(snap.days[index].date) }
        } label: {
            Image(systemName: step > 0 ? "chevron.right" : "chevron.left").font(.body).touchTarget()
        }
        .disabled(!snap.days.indices.contains(index))
        .accessibilityLabel(step > 0 ? "后一天" : "前一天")
    }

    private func descriptionText(for day: HeatmapDay, snap: HeatmapSnapshot) -> String {
        let amt: String
        switch day.state {
        case .future: amt = "未来日期，尚未产生数据"
        case .missing: amt = "未录入，不按 0 计算"
        case .masked: amt = "实收金额未授权 · \(day.count ?? 0) 笔"
        case .zero, .value:
            let v = day.value ?? 0
            let prefix = v < 0 ? "净退款" : "实收"
            amt = "\(prefix) \(Fmt.wanFromYuan(v)) 万元 · \(day.count ?? 0) 笔"
        }
        if mode == .amount { return amt }
        let vis = visual(for: day, snap: snap)
        if vis.comparable, let pct = vis.pct {
            let sign = pct > 0 ? "+" : ""
            return "日环比 \(sign)\(Fmt.decimal(pct))% · \(amt)"
        }
        return "\(vis.reason ?? "环比不可比") · \(amt)"
    }
}
