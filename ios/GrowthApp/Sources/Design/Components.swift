import SwiftUI

// MARK: - 卡片

struct CardView<Content: View>: View {
    var refined: Bool = false
    var padding: CGFloat = Theme.Spacing.page
    var fillHeight: Bool = false
    @ViewBuilder var content: Content
    var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, maxHeight: fillHeight ? .infinity : nil, alignment: .topLeading)
            .background(Theme.bgCard)
            .clipShape(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).strokeBorder(Theme.border, lineWidth: 1))
            .shadow(color: refined ? .clear : Theme.cardShadow, radius: refined ? 0 : 14, x: 0, y: refined ? 0 : 6)
    }
}

// 数字滚动统一走 Design/Motion.swift 的 SettleNumberText（过冲落定曲线）。

// MARK: - 中性指标数据面（Hero）

struct HeroMetric: View {
    let label: String
    /// nil = 本视角没有这项指标（如部门账号没有净利润行）：显示「—」、中性色、不画进度。
    let rate: Double?
    let actual: Double?
    let target: Double?
    /// 季度 KPI 的好坏必须按「完成率 vs 时间进度」判：季度中段谁都到不了 90%，
    /// 按绝对阈值判会让整屏发绿（Web v1.68.0 修过同一个 bug）。不传则退回绝对阈值。
    var timeProgress: Double? = nil
    var icon: String = "chart.line.uptrend.xyaxis"
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.horizontalSizeClass) private var hClass
    @ScaledMetric(relativeTo: .largeTitle) private var numberSize = Theme.FS.hero
    @ScaledMetric(relativeTo: .caption) private var noteSize = Theme.FS.note
    @State private var filled = false
    var body: some View {
        ZStack(alignment: .topLeading) {
            RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).fill(Theme.bgCard)
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Image(systemName: icon).font(.subheadline.weight(.semibold)).accessibilityHidden(true)
                    Text(label).font(.subheadline.weight(.semibold))
                    Spacer()
                }.foregroundStyle(Theme.textSecondary)
                if let rate {
                    SettleNumberText(value: rate, format: { Fmt.pct($0) }, font: .system(size: numberSize, weight: .heavy, design: .rounded), color: Theme.rateTextColor(rate, timeProgress: timeProgress))
                } else {
                    Text("—").font(.system(size: numberSize, weight: .heavy, design: .rounded)).foregroundStyle(Theme.textTertiary)
                }
                Text(rate == nil ? "本视角无此指标" : "\(actual.map(Fmt.money) ?? "—") / \(target.map(Fmt.money) ?? "—")")
                    .font(.system(size: noteSize)).foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Rectangle().fill(Theme.sunk).frame(height: 6)
                        // 用 scaleX 铺开而不是插值 frame(width:)，避免每帧触发布局。
                        if let rate {
                            Rectangle().fill(Theme.rateColor(rate, timeProgress: timeProgress)).frame(width: geo.size.width, height: 6)
                                .scaleEffect(x: filled ? max(0, min(rate, 100)) / 100 : 0, y: 1, anchor: .leading)
                        }
                    }
                }.frame(height: 6).padding(.top, 2)
            }.padding(16)
        }
        // 保留标准字号时的节奏；大字/长金额允许卡片自然长高，不裁内容。
        .frame(minHeight: hClass == .regular ? 158 : 130)
        .overlay(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).strokeBorder(Theme.border, lineWidth: 1))
        .shadow(color: Theme.cardShadow, radius: 12, x: 0, y: 6)   // 阴影不带语义色：一档环境阴影
        .accessibilityElement(children: .combine)
        .accessibilityLabel(rate.map { "\(label) \(Fmt.pct($0))" } ?? "\(label)，本视角无此指标")
        .onAppear {
            if reduceMotion { filled = true } else { withAnimation(Motion.settle.delay(0.08)) { filled = true } }
        }
        .onChange(of: reduceMotion) { _, reduced in
            if reduced { Motion.withoutAnimation { filled = true } }
        }
    }
}

// MARK: - 小指标瓷砖

struct StatTile: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let label: String
    let value: String
    var sub: String? = nil
    var color: Color = Theme.textPrimary
    var icon: String? = nil
    var fillHeight: Bool = true
    @ScaledMetric(relativeTo: .title2) private var valueSize = Theme.FS.title
    @ScaledMetric(relativeTo: .caption) private var noteSize = Theme.FS.note
    var body: some View {
        CardView(padding: 14, fillHeight: fillHeight) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 5) {
                    if let icon { Image(systemName: icon).font(.system(size: noteSize)).foregroundStyle(color).accessibilityHidden(true) }
                    Text(label).font(.system(size: noteSize)).foregroundStyle(Theme.textSecondary)
                }
                Text(value).font(.system(size: valueSize, weight: .bold, design: .rounded)).foregroundStyle(color).monospacedDigit()
                    .contentTransition(reduceMotion ? .identity : .numericText())
                    .animation(reduceMotion ? nil : Motion.quick, value: value)
                    .fixedSize(horizontal: false, vertical: true)
                if let sub { Text(sub).font(.system(size: noteSize)).foregroundStyle(Theme.textTertiary).fixedSize(horizontal: false, vertical: true) }
            }
        }
    }
}

// MARK: - 环形进度

struct RingProgress: View {
    let rate: Double
    var timeProgress: Double? = nil
    var size: CGFloat = 56
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    var body: some View {
        ZStack {
            Circle().stroke(Theme.border, lineWidth: 6)
            Circle().trim(from: 0, to: min(rate,100)/100)
                .stroke(Theme.rateColor(rate, timeProgress: timeProgress), style: StrokeStyle(lineWidth: 6, lineCap: .round))
                .rotationEffect(.degrees(-90))
            Text(safeInt(from: rate).map(String.init) ?? "—").font(.system(size: max(Theme.FS.note, size*0.28) * scale, weight: .bold, design: .rounded)).foregroundStyle(Theme.rateTextColor(rate, timeProgress: timeProgress))
        }.frame(width: size * scale, height: size * scale)
    }
}

// MARK: - 标签 / 标题

struct StatusTag: View {
    let text: String
    var color: Color
    @ScaledMetric(relativeTo: .caption) private var noteSize = Theme.FS.note
    private var stripeColor: Color {
        if color == Theme.mute { return Theme.textTertiary }
        if color == Theme.upSoft { return Theme.upSoftText }
        if color == Theme.downSoft { return Theme.downSoftText }
        return color
    }
    init(_ text: String, color: Color? = nil) { self.text = text; self.color = color ?? Theme.statusColor(text) }
    var body: some View {
        Text(text).font(.system(size: noteSize, weight: .semibold))
            .lineLimit(1)
            .padding(.horizontal, 9).padding(.vertical, 4)
            .background(color.opacity(0.12)).foregroundStyle(Theme.textPrimary)
            .overlay(alignment: .leading) { Rectangle().fill(stripeColor).frame(width: 2) }
            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
            .fixedSize(horizontal: true, vertical: false)
    }
}

struct SectionTitle: View {
    let text: String
    var action: (() -> Void)? = nil
    var actionLabel: String = "查看全部"
    var body: some View {
        AdaptiveRow {
            HStack(spacing: Theme.Spacing.control) {
                RoundedRectangle(cornerRadius: 2).fill(Theme.accent).frame(width: 4, height: 16)
                Text(text).font(.headline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let action {
                Button(action: action) {
                    HStack(spacing: 2) {
                        Text(actionLabel)
                        Image(systemName: "chevron.right").font(.caption).accessibilityHidden(true)
                    }.font(.subheadline).foregroundStyle(Theme.accent).touchTarget()
                }
                .accessibilityLabel("\(text)，\(actionLabel)")
            }
        }
    }
}

// MARK: - 加载/错误/空态

struct LoadStateView<Content: View>: View {
    let isLoading: Bool
    let error: String?
    var retry: (() -> Void)?
    /// 已有可展示的数据。为 true 时：加载中不换骨架屏、刷新失败不整页替换——
    /// 顶部给一条提示并保留旧数据（此前只有 MetricsVM 这样做，驾驶舱/项目页下拉刷新一失败数据就没了）。
    /// 权限收窄 / 登录失效时 VM 会先清空数据（invalidatesVisibleData），这里自然退回整页错误态。
    var hasContent: Bool = false
    @ViewBuilder var content: Content
    var body: some View {
        if hasContent {
            VStack(spacing: 12) {
                if let error { StaleDataBanner(message: error, retry: isLoading ? nil : retry).readableColumn() }
                content.contentResolve()
            }
        } else if isLoading {
            // 骨架屏而不是转圈：先给出版式，内容到位时是"填充"而非"替换"，观感上快得多。
            VStack(spacing: 14) {
                ForEach(0..<3, id: \.self) { _ in
                    SkeletonView(lines: 3)
                        .background(Theme.bgCard)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, minHeight: 200)
            // 骨架屏也要走同一个列宽。不加的话大屏上骨架铺满、内容被夹到 1080，
            // 加载完成那一瞬间内容会向内塌一截 —— 骨架屏本来就是为了让这一帧不跳。
            // 与页面上已有的 contentColumn 叠加是幂等的（两次上限相同）。
            .contentColumn()
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("加载中")
        } else if let error {
            VStack(spacing: 12) {
                Image(systemName: "exclamationmark.icloud").font(.largeTitle).foregroundStyle(Theme.feedbackError).accessibilityHidden(true)
                Text(error).font(.subheadline).foregroundStyle(Theme.textSecondary).multilineTextAlignment(.center)
                if let retry {
                    Button(action: retry) {
                        Label("重试", systemImage: "arrow.clockwise").font(.subheadline.weight(.semibold))
                            .padding(.horizontal, Theme.Spacing.page).touchTarget()
                            .background(Theme.accent, in: RoundedRectangle(cornerRadius: Theme.radiusControl))
                            .foregroundStyle(Theme.accentFg)
                    }.buttonStyle(.plain)
                }
            }.frame(maxWidth: .infinity, minHeight: 220).padding(Theme.Spacing.page).readableColumn()
        } else { content.contentResolve() }
    }
}

/// 刷新失败但保留旧数据时的顶部提示条。
struct StaleDataBanner: View {
    let message: String
    var retry: (() -> Void)?
    var body: some View {
        AdaptiveRow {
            Label {
                Text("\(message) · 仍显示上次成功加载的数据")
                    .font(.footnote).foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            } icon: {
                Image(systemName: "exclamationmark.triangle").font(.footnote)
                    .foregroundStyle(Theme.feedbackError).accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let retry {
                Button(action: retry) {
                    Label("重试", systemImage: "arrow.clockwise")
                        .font(.footnote.weight(.semibold)).foregroundStyle(Theme.accent)
                        .touchTarget()
                }
                .buttonStyle(.plain)
                .accessibilityLabel("刷新失败，重试")
            }
        }
        .padding(.horizontal, Theme.Spacing.group).padding(.vertical, retry == nil ? 12 : 6)
        .background(Theme.feedbackError.opacity(0.08))
        .clipShape(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
        .accessibilityElement(children: .contain)
    }
}

/// 全局顶部提示（后端版本过低等）。
struct TopNoticeBar: View {
    let text: String
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.octagon").font(.footnote).accessibilityHidden(true)
            Text(text).font(.footnote).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .foregroundStyle(Theme.textPrimary)
        .padding(.horizontal, 16).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.feedbackWarning.opacity(0.10))
        .accessibilityElement(children: .combine)
    }
}

struct EmptyHint: View {
    let icon: String
    let text: String
    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: icon).font(.title)
                .foregroundStyle(icon == "checkmark.circle" ? Theme.feedbackSuccess : Theme.textTertiary)
                .accessibilityHidden(true)
            Text(text).font(.subheadline).foregroundStyle(Theme.textSecondary)
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        }.padding(.horizontal, Theme.Spacing.page)
            .frame(maxWidth: .infinity, minHeight: 120).readableColumn()
    }
}

// 点按缩放反馈（高级感）
struct PressableStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .opacity(configuration.isPressed ? 0.92 : 1)
            .animation(Motion.quick, value: configuration.isPressed)
    }
}
extension View { func pressable() -> some View { buttonStyle(PressableStyle()) } }

// 顶部分段控件
struct Segmented: View {
    let items: [String]
    @Binding var selection: Int
    @Namespace private var ns
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        if dynamicTypeSize.isAccessibilitySize, items.indices.contains(selection) {
            Menu {
                Picker("切换栏目", selection: $selection) {
                    ForEach(items.indices, id: \.self) { i in Text(items[i]).tag(i) }
                }
            } label: {
                HStack {
                    Text(items[selection]).font(.headline)
                    Spacer()
                    Image(systemName: "chevron.up.chevron.down").font(.footnote)
                }
                .foregroundStyle(Theme.accent)
                .padding(.horizontal, Theme.Spacing.group).padding(.vertical, Theme.Spacing.control)
                .touchTarget()
                .background(Theme.bgCard, in: RoundedRectangle(cornerRadius: Theme.radius))
            }
            .accessibilityHint("切换栏目")
        } else {
            segments
        }
    }

    private var segments: some View {
        HStack(spacing: 4) {
            ForEach(items.indices, id: \.self) { i in
                let active = selection == i
                Button {
                    if reduceMotion { selection = i }
                    else { withAnimation(Motion.quick) { selection = i } }
                } label: {
                    Text(items[i]).font(.subheadline.weight(active ? .bold : .medium))
                        .foregroundStyle(active ? Theme.accentFg : Theme.textSecondary)
                        .padding(.horizontal, 8).padding(.vertical, 8)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(ZStack { if active { RoundedRectangle(cornerRadius: Theme.radiusControl).fill(Theme.accent).matchedGeometryEffect(id: "seg", in: ns) } })
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(items[i])
                .accessibilityAddTraits(active ? .isSelected : [])
            }
        }.padding(4).background(Theme.bgLayout).clipShape(RoundedRectangle(cornerRadius: Theme.radius))
    }
}

/// 首页、项目侧栏与指标共用同一期间选择语义。以标签的理想宽度决定是否折为菜单。
struct ReportingPeriodBar: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var highlight
    enum Scope { case all, quarters, annualSummary }
    let period: ReportingPeriod
    var scope: Scope = .all
    var offersReset = false
    let select: (ReportingPeriod) -> Void

    private var choices: [String] {
        (scope == .all ? ["全年"] : []) + ["Q1", "Q2", "Q3", "Q4"]
    }
    private var selected: String { period.isYear ? "全年" : period.quarter }

    func choosing(_ title: String) -> ReportingPeriod {
        var result = period
        result.mode = title == "全年" ? "year" : "quarter"
        if !result.isYear { result.quarter = title }
        return result
    }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 2) {
                yearMenu
                if scope == .annualSummary {
                    Text("全年 Q1–Q4 指标对照").font(.caption).foregroundStyle(Theme.textSecondary)
                } else {
                    HStack(spacing: 0) {
                        ForEach(choices, id: \.self) { title in
                            let active = selected == title
                            Button { select(choosing(title)) } label: {
                                Text(title).font(.subheadline.weight(active ? .bold : .medium))
                                    .monospacedDigit().fixedSize()
                                    .foregroundStyle(active ? Theme.accentFg : Theme.textSecondary)
                                    .padding(.horizontal, 5)
                                    .frame(minWidth: 44, minHeight: 32)
                                    .background {
                                        if active {
                                            RoundedRectangle(cornerRadius: Theme.radiusControl)
                                                .fill(Theme.accent).matchedGeometryEffect(id: "period", in: highlight)
                                        }
                                    }
                                    .frame(minHeight: Theme.Spacing.touch).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).accessibilityAddTraits(active ? .isSelected : [])
                        }
                    }
                    .animation(reduceMotion ? nil : Motion.controlSnappy, value: selected)
                }
                if offersReset && period != .current() {
                    Button { select(.current()) } label: {
                        Text("当期").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.accent).touchTarget()
                    }.buttonStyle(.plain)
                }
            }.fixedSize(horizontal: true, vertical: false)

            Menu {
                years
                if scope != .annualSummary {
                    Section("期间") {
                        ForEach(choices, id: \.self) { title in
                            Button { select(choosing(title)) } label: {
                                if title == selected { Label(title, systemImage: "checkmark") }
                                else { Text(title) }
                            }
                        }
                    }
                    .animation(reduceMotion ? nil : Motion.controlSnappy, value: selected)
                }
                if offersReset && period != .current() { Button("回到当期") { select(.current()) } }
            } label: {
                menuLabel(scope == .annualSummary ? "\(String(period.year)) 全年" : period.label)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .sensoryFeedback(.selection, trigger: period)
    }

    private var yearMenu: some View {
        Menu { years } label: { menuLabel(String(period.year)) }
            .accessibilityLabel("年份，当前 \(String(period.year)) 年")
    }

    private var years: some View {
        ForEach(ReportingPeriod.selectableYears(), id: \.self) { year in
            Button {
                var next = period
                next.year = year
                if scope != .all { next.mode = "quarter" }
                select(next)
            } label: {
                if year == period.year { Label("\(String(year)) 年", systemImage: "checkmark") }
                else { Text("\(String(year)) 年") }
            }
        }
    }

    private func menuLabel(_ title: String) -> some View {
        HStack(spacing: 4) {
            Text(title).font(.subheadline.weight(.semibold)).monospacedDigit()
            Image(systemName: "chevron.down").font(.caption2).accessibilityHidden(true)
        }
        .padding(.horizontal, 5).touchTarget()
        .background(Theme.bgCard, in: RoundedRectangle(cornerRadius: Theme.radiusControl))
        .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
    }
}

/// 同一组预设共用一个选中背景。视觉高度 32pt，外层按钮保留完整点击区域。
struct PresetChipBar<Value: Hashable>: View {
    let values: [Value]
    let selection: Value
    let title: (Value) -> String
    let select: (Value) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var highlight
    @State private var selectionTick = 0

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 5) {
                ForEach(values, id: \.self) { value in
                    let active = selection == value
                    Button {
                        if !active { selectionTick += 1 }
                        select(value)
                    } label: {
                        Text(title(value)).font(.footnote.weight(.semibold)).fixedSize()
                            .foregroundStyle(active ? Theme.accentFg : Theme.textSecondary)
                            .padding(.horizontal, 10).frame(minWidth: 44, minHeight: 32)
                            .background {
                                if active {
                                    Capsule().fill(Theme.accent).matchedGeometryEffect(id: "chip", in: highlight)
                                }
                            }
                            .background(Theme.surface1, in: Capsule())
                            .touchTarget()
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(active ? .isSelected : [])
                }
            }
            .animation(reduceMotion ? nil : Motion.controlSnappy, value: selection)
        }
        .sensoryFeedback(.selection, trigger: selectionTick)
    }
}

struct DictionaryRetry: View {
    let message: String
    let retry: () async -> Void
    @State private var loading = false

    var body: some View {
        AdaptiveRow {
            Label(message, systemImage: "exclamationmark.triangle")
                .font(.footnote).foregroundStyle(Theme.feedbackError)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                loading = true
                Task { await retry(); loading = false }
            } label: {
                Text(loading ? "加载中…" : "重试加载").font(.footnote.bold()).fixedSize().touchTarget()
            }
            .buttonStyle(.borderless).disabled(loading)
        }
    }
}

extension View {
    func numericKeyboardDone() -> some View {
        toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("完成") {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                }
            }
        }
    }

    func onGrowthDismiss(_ action: @escaping () -> Void) -> some View {
        onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in action() }
    }
}
