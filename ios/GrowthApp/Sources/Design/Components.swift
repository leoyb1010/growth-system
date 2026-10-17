import SwiftUI

// MARK: - 卡片

struct CardView<Content: View>: View {
    var refined: Bool = false
    var padding: CGFloat = 16
    @ViewBuilder var content: Content
    var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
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
    let label: String
    let value: String
    var sub: String? = nil
    var color: Color = Theme.textPrimary
    var icon: String? = nil
    @ScaledMetric(relativeTo: .title2) private var valueSize = Theme.FS.title
    @ScaledMetric(relativeTo: .caption) private var noteSize = Theme.FS.note
    var body: some View {
        CardView(padding: 14) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 5) {
                    if let icon { Image(systemName: icon).font(.system(size: noteSize)).foregroundStyle(color).accessibilityHidden(true) }
                    Text(label).font(.system(size: noteSize)).foregroundStyle(Theme.textSecondary)
                }
                Text(value).font(.system(size: valueSize, weight: .bold, design: .rounded)).foregroundStyle(color).monospacedDigit()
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
            Text("\(Int(rate))").font(.system(size: max(Theme.FS.note, size*0.28) * scale, weight: .bold, design: .rounded)).foregroundStyle(Theme.rateTextColor(rate, timeProgress: timeProgress))
        }.frame(width: size * scale, height: size * scale)
    }
}

// MARK: - 迷你 sparkline

struct Sparkline: View {
    let data: [Double]
    var color: Color = Theme.primary
    var height: CGFloat = 36
    var body: some View {
        GeometryReader { geo in
            let pts = points(in: geo.size)
            ZStack {
                if pts.count > 1 {
                    Path { p in p.addLines(pts) }.stroke(color, style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                    Path { p in
                        p.addLines(pts)
                        p.addLine(to: CGPoint(x: geo.size.width, y: geo.size.height))
                        p.addLine(to: CGPoint(x: 0, y: geo.size.height))
                        p.closeSubpath()
                    }.fill(LinearGradient(colors: [color.opacity(0.18), color.opacity(0.01)], startPoint: .top, endPoint: .bottom))
                }
            }
        }.frame(height: height)
    }
    private func points(in size: CGSize) -> [CGPoint] {
        guard data.count > 1 else { return [] }
        let mn = data.min() ?? 0, mx = data.max() ?? 1
        let range = mx - mn == 0 ? 1 : mx - mn
        return data.enumerated().map { i, v in
            CGPoint(x: size.width * CGFloat(i)/CGFloat(data.count-1),
                    y: size.height * (1 - CGFloat((v-mn)/range)))
        }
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
            .padding(.horizontal, 9).padding(.vertical, 4)
            .background(color.opacity(0.12)).foregroundStyle(Theme.textPrimary)
            .overlay(alignment: .leading) { Rectangle().fill(stripeColor).frame(width: 2) }
            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct SectionTitle: View {
    let text: String
    var action: (() -> Void)? = nil
    var actionLabel: String = "查看全部"
    var body: some View {
        HStack(spacing: 8) {
            RoundedRectangle(cornerRadius: 2).fill(Theme.heroGradient).frame(width: 4, height: 16)
            Text(text).font(.headline.weight(.bold)).foregroundStyle(Theme.textPrimary)
            Spacer()
            if let action {
                Button(action: action) { HStack(spacing: 2) { Text(actionLabel); Image(systemName: "chevron.right").font(.caption).accessibilityHidden(true) }.font(.subheadline).foregroundStyle(Theme.accent).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle()) }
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
    @ViewBuilder var content: Content
    var body: some View {
        if isLoading {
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
            .accessibilityLabel("加载中")
        } else if let error {
            VStack(spacing: 12) {
                Image(systemName: "exclamationmark.icloud").font(.system(size: 36)).foregroundStyle(Theme.textTertiary)
                Text(error).font(.subheadline).foregroundStyle(Theme.textSecondary).multilineTextAlignment(.center)
                if let retry { Button(action: retry) { Text("重试").font(.subheadline.weight(.semibold)) }.buttonStyle(.borderedProminent).tint(Theme.primary) }
            }.frame(maxWidth: .infinity, minHeight: 220).padding()
        } else { content.contentResolve() }
    }
}

struct EmptyHint: View {
    let icon: String
    let text: String
    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: icon).font(.system(size: 30)).foregroundStyle(Theme.textTertiary)
            Text(text).font(.subheadline).foregroundStyle(Theme.textTertiary)
        }.frame(maxWidth: .infinity, minHeight: 120)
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
        let layout = dynamicTypeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 4)) : AnyLayout(HStackLayout(spacing: 4))
        layout {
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
