import SwiftUI

// ============================================================================
// 动效原子层 —— 与 web `frontend/src/components/ui/motion/` + index.css motion 段同构。
//
// 三条硬约束：
//  1. 只用 transform / opacity / 尺寸插值，不做布局重算（长列表行高不能因动画变化）。
//  2. 全部走 Motion tokens，不在业务视图里散写 spring 参数。
//  3. 每个原子都必须在 Reduce Motion 下降级为「直达终值」——不是关掉效果，是立刻到位。
//     两条分支的终值必须是同一个表达式，不能存在"只有动画跑完才正确"的值。
//     故意的例外只有两个：`PressableStyle` 的按压回弹与 `Segmented` 的指示器滑动。
//     UIKit 自家的按钮按压态和 UISegmentedControl 在 Reduce Motion 下也保留这类微反馈，
//     跟着系统走比"更彻底"更不突兀。其余任何新增原子都不在例外之列。
//
// iOS 16 下限：不用 keyframeAnimator / PhaseAnimator（iOS 17+）。过冲用 spring 的
// dampingFraction 天然实现：ζ=0.7 的最大过冲 ≈ exp(-πζ/√(1-ζ²)) ≈ 4.6%，正好对上
// web useSettleNumber 的 overshoot 0.04。
// ============================================================================

enum Motion {
    /// 高频控件（按压、开关、分段切换）：快、几乎不过冲。
    static let quick = Animation.spring(response: 0.3, dampingFraction: 0.78)
    /// 常规状态切换（三态按钮、步骤推进）。
    static let standard = Animation.spring(response: 0.42, dampingFraction: 0.8)
    /// 大块过渡（卡片进场、展开收起）：慢一点、幅度大一点。
    static let large = Animation.spring(response: 0.52, dampingFraction: 0.84)
    /// 过冲落定（数字、进度）：ζ=0.7 → 约 4.6% 过冲后回落。
    static let settle = Animation.spring(response: 0.6, dampingFraction: 0.7)
    /// loading → 内容的交接帧。
    static let resolve = Animation.easeOut(duration: 0.32)

    /// stagger 步进与上限：超过第 8 个不再累加延迟，否则长列表末尾要等半秒以上。
    static let staggerStep: Double = 0.05
    static let staggerCap = 8

    static func staggerDelay(_ index: Int) -> Double {
        Double(min(max(index, 0), staggerCap)) * staggerStep
    }
}

// MARK: - 可插值数字容器
//
// SwiftUI 的 Animatable 会把 spring 插值出来的中间值（含超过目标的过冲段）回灌给 view，
// 所以不需要手写 CADisplayLink / RAF 循环。

struct AnimatableNumber<Content: View>: View, Animatable {
    var value: Double
    var content: (Double) -> Content

    var animatableData: Double {
        get { value }
        set { value = newValue }
    }

    var body: some View { content(value) }
}

/// 过冲落定数字（web `useSettleNumber` / leotexiao 087 Confidence Settle）。
/// 先冲过目标约 4%，再回落定住——"测量后落定"的手感，比单调 easeOut 更像在读数。
struct SettleNumberText: View {
    let value: Double
    var format: (Double) -> String = { Fmt.pct($0) }
    var font: Font = .system(size: 30, weight: .bold, design: .rounded)
    var color: Color = Theme.textPrimary
    /// 首次进场从 0 爬升；设为 false 则第一帧就落在目标上（只对后续变化做动画）。
    var animatesOnAppear = true

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown: Double = 0
    @State private var started = false

    var body: some View {
        AnimatableNumber(value: shown) { v in
            Text(format(v))
                .font(font)
                .foregroundStyle(color)
                .monospacedDigit()
        }
        .onAppear {
            guard !started else { return }
            started = true
            if reduceMotion || !animatesOnAppear {
                shown = value
            } else {
                withAnimation(Motion.settle) { shown = value }
            }
        }
        .onChange(of: value) { v in
            // 进场动画还没跑过就别抢：onAppear 会用同一个终值起飞。
            guard started else { return }
            if reduceMotion { shown = v } else { withAnimation(Motion.settle) { shown = v } }
        }
    }
}

// MARK: - 三态按钮（web StatusButton / leotexiao 057 + 066）
//
// idle → loading → success|error → idle。对勾用 Path.trim 描线，不是淡入一个图标。

struct StatusButton: View {
    enum Phase: Equatable { case idle, loading, success, failure }

    let title: String
    var successText = "完成"
    var failureText = "失败"
    var icon: String?
    var tint: Color = Theme.primary
    var fullWidth = true
    /// 抛错即进 failure 态。调用方不必自己 catch 来切 UI。
    let action: () async throws -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var phase: Phase = .idle
    @State private var checkProgress: CGFloat = 0
    @State private var running: Task<Void, Never>?

    private var label: String {
        switch phase {
        case .success: return successText
        case .failure: return failureText
        default: return title
        }
    }

    private var background: Color {
        switch phase {
        case .success: return Theme.success
        case .failure: return Theme.danger
        default: return tint
        }
    }

    var body: some View {
        Button {
            guard phase == .idle else { return }
            start()
        } label: {
            HStack(spacing: 6) {
                leading
                Text(label).font(.subheadline.weight(.semibold))
            }
            .frame(maxWidth: fullWidth ? .infinity : nil)
            .padding(.vertical, 11)
            .padding(.horizontal, fullWidth ? 0 : 18)
            .background(background)
            .foregroundStyle(.white)
            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall, style: .continuous))
        }
        .pressable()
        .disabled(phase != .idle)
        .animation(reduceMotion ? nil : Motion.standard, value: phase)
        .onDisappear { running?.cancel() }
        .accessibilityLabel(label)
        .accessibilityAddTraits(phase == .loading ? .updatesFrequently : [])
    }

    @ViewBuilder private var leading: some View {
        switch phase {
        case .idle:
            if let icon { Image(systemName: icon).font(.footnote.weight(.semibold)) }
        case .loading:
            ProgressView().controlSize(.small).tint(.white)
        case .success:
            CheckMark(progress: checkProgress).stroke(Color.white, style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                .frame(width: 14, height: 14)
        case .failure:
            Image(systemName: "exclamationmark.triangle.fill").font(.footnote.weight(.semibold))
        }
    }

    /// @MainActor 是必需的：Task 继承外层隔离，否则 phase/checkProgress 会在后台线程被写。
    @MainActor private func start() {
        running?.cancel()
        phase = .loading
        checkProgress = 0
        running = Task {
            var ok = true
            do { try await action() }
            catch is CancellationError { return }
            catch { ok = false }
            if Task.isCancelled { return }
            phase = ok ? .success : .failure
            if ok {
                if reduceMotion { checkProgress = 1 }
                else { withAnimation(.easeOut(duration: 0.32)) { checkProgress = 1 } }
            }
            // 停留让人看清结果，再回 idle。被取消（视图消失）就不写状态。
            try? await Task.sleep(nanoseconds: 1_600_000_000)
            if Task.isCancelled { return }
            phase = .idle
            checkProgress = 0
        }
    }
}

/// 对勾路径，trim 到 progress 实现描线。
private struct CheckMark: Shape {
    var progress: CGFloat
    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: rect.minX + rect.width * 0.14, y: rect.midY))
        p.addLine(to: CGPoint(x: rect.minX + rect.width * 0.40, y: rect.maxY - rect.height * 0.18))
        p.addLine(to: CGPoint(x: rect.maxX - rect.width * 0.10, y: rect.minY + rect.height * 0.20))
        return p.trimmedPath(from: 0, to: max(0, min(1, progress)))
    }
}

// MARK: - 步骤进度（web StepProgress / leotexiao 064）

struct StepProgress: View {
    let steps: [String]
    /// 正在进行的步骤下标；>= steps.count 表示全部完成。
    let current: Int

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 0) {
                ForEach(steps.indices, id: \.self) { i in
                    if i > 0 { connector(done: i <= current) }
                    node(i)
                }
            }
            // space-between 而不是等分居中：节点在轨道两端，等分会让首尾标签明显偏离自己的节点。
            HStack(spacing: 0) {
                ForEach(steps.indices, id: \.self) { i in
                    Text(steps[i])
                        .font(.system(size: 11, weight: i == current ? .bold : .regular))
                        .foregroundStyle(i == current ? Theme.primary : i < current ? Theme.success : Theme.textTertiary)
                    if i < steps.count - 1 { Spacer(minLength: 4) }
                }
            }
        }
        .animation(reduceMotion ? nil : Motion.standard, value: current)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("进度 第 \(min(current + 1, steps.count)) 步，共 \(steps.count) 步")
    }

    private func node(_ i: Int) -> some View {
        let done = i < current
        let active = i == current
        return ZStack {
            Circle().fill(done ? Theme.success : active ? Theme.primary : Theme.border)
            if done {
                Image(systemName: "checkmark").font(.system(size: 10, weight: .bold)).foregroundStyle(.white)
            } else {
                Text("\(i + 1)").font(.system(size: 11, weight: .bold))
                    .foregroundStyle(active ? .white : Theme.textTertiary)
            }
        }
        .frame(width: 24, height: 24)
        // 当前节点略放大：告诉眼睛"停在这一步"，不是纯装饰。
        .scaleEffect(active ? 1.12 : 1)
    }

    private func connector(done: Bool) -> some View {
        ZStack(alignment: .leading) {
            Capsule().fill(Theme.border)
            // scaleX 填充，不改布局宽度。
            Capsule().fill(Theme.success)
                .scaleEffect(x: done ? 1 : 0, y: 1, anchor: .leading)
        }
        .frame(height: 3)
        .frame(maxWidth: .infinity)
    }
}

// MARK: - 骨架屏（leotexiao 072 shimmer-skeleton）

struct SkeletonView: View {
    var lines = 3
    var showsHeader = true

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if showsHeader {
                bar(width: 0.42, height: 18)
            }
            ForEach(0..<max(1, lines), id: \.self) { i in
                // 末行短一截，像真实段落而不是等长条。
                bar(width: i == lines - 1 ? 0.55 : 0.92, height: 13)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .shimmer()
        .accessibilityHidden(true)
    }

    private func bar(width: CGFloat, height: CGFloat) -> some View {
        GeometryReader { geo in
            RoundedRectangle(cornerRadius: height / 2)
                .fill(Theme.border)
                .frame(width: geo.size.width * width, height: height)
        }
        .frame(height: height)
    }
}

private struct Shimmer: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var phase: CGFloat = -1

    func body(content: Content) -> some View {
        content
            .overlay(
                GeometryReader { geo in
                    LinearGradient(
                        colors: [.clear, Color.white.opacity(0.55), .clear],
                        startPoint: .leading, endPoint: .trailing)
                        .frame(width: geo.size.width * 0.6)
                        .offset(x: phase * geo.size.width * 1.6)
                        .blendMode(.plusLighter)
                }
            )
            .mask(content)
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(.linear(duration: 1.25).repeatForever(autoreverses: false)) { phase = 1 }
            }
    }
}

// MARK: - View 修饰器

private struct ContentResolve: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown = false

    func body(content: Content) -> some View {
        content
            .opacity(shown ? 1 : 0)
            .scaleEffect(shown ? 1 : 0.985)
            .onAppear {
                if reduceMotion { shown = true }
                else { withAnimation(Motion.resolve) { shown = true } }
            }
    }
}

private struct StaggerIn: ViewModifier {
    let index: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown = false

    func body(content: Content) -> some View {
        content
            .opacity(shown ? 1 : 0)
            .offset(y: shown ? 0 : 14)
            .onAppear {
                if reduceMotion { shown = true }
                else { withAnimation(Motion.large.delay(Motion.staggerDelay(index))) { shown = true } }
            }
    }
}

private struct LedgerEnter: ViewModifier {
    let index: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown = false

    func body(content: Content) -> some View {
        content
            .opacity(shown ? 1 : 0)
            // 从左滑入：账本式流水的方向感（新的从入口进来）。
            .offset(x: shown ? 0 : -18)
            .onAppear {
                if reduceMotion { shown = true }
                else { withAnimation(Motion.standard.delay(Motion.staggerDelay(index))) { shown = true } }
            }
    }
}

private struct ValueCommit<T: Equatable>: ViewModifier {
    let trigger: T
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var bumped = false
    @State private var armed = false

    func body(content: Content) -> some View {
        content
            .scaleEffect(bumped ? 1.06 : 1)
            .onAppear { armed = true }
            .onChange(of: trigger) { _ in
                // 首帧的 onChange 不算"数值更新"，只有页面活着之后的变化才 bump。
                guard armed, !reduceMotion else { return }
                withAnimation(.spring(response: 0.22, dampingFraction: 0.55)) { bumped = true }
                withAnimation(Motion.quick.delay(0.14)) { bumped = false }
            }
    }
}

private struct Sheen: ViewModifier {
    let cornerRadius: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var phase: CGFloat = -1

    func body(content: Content) -> some View {
        content
            .overlay(
                GeometryReader { geo in
                    LinearGradient(
                        colors: [.clear, Color.white.opacity(0.28), .clear],
                        startPoint: .topLeading, endPoint: .bottomTrailing)
                        .frame(width: geo.size.width * 0.45)
                        .rotationEffect(.degrees(18))
                        .offset(x: phase * geo.size.width * 1.5)
                        .allowsHitTesting(false)
                }
                .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            )
            .onAppear {
                guard !reduceMotion else { return }
                // 进场扫一次就停。循环扫光在数据卡上是噪音。
                withAnimation(.easeInOut(duration: 1.1).delay(0.25)) { phase = 1.6 }
            }
    }
}

extension View {
    /// 骨架屏/占位块的扫光高光。
    func shimmer() -> some View { modifier(Shimmer()) }

    /// loading → 内容的交接帧：淡入 + 极轻微放大，避免内容"跳"出来。
    func contentResolve() -> some View { modifier(ContentResolve()) }

    /// 首屏卡片依次上浮。index 只用于错开延迟，超过 Motion.staggerCap 不再累加。
    func staggerIn(_ index: Int) -> some View { modifier(StaggerIn(index: index)) }

    /// 流水式列表（今日动态）条目滑入。
    func ledgerEnter(_ index: Int) -> some View { modifier(LedgerEnter(index: index)) }

    /// 数值提交反馈：trigger 变化时轻微 bump，提示"这个数刚刚更新了"。
    func valueCommit<T: Equatable>(_ trigger: T) -> some View { modifier(ValueCommit(trigger: trigger)) }

    /// 大卡进场扫光一次。
    func sheen(cornerRadius: CGFloat = Theme.radius) -> some View { modifier(Sheen(cornerRadius: cornerRadius)) }
}

// MARK: - 呼吸点（web .pulse-dot）

struct PulseDot: View {
    var color: Color = Theme.danger
    var size: CGFloat = 8

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expanded = false

    var body: some View {
        ZStack {
            if !reduceMotion {
                Circle()
                    .stroke(color, lineWidth: 1.5)
                    .frame(width: size, height: size)
                    .scaleEffect(expanded ? 2.4 : 1)
                    .opacity(expanded ? 0 : 0.7)
            }
            Circle().fill(color).frame(width: size, height: size)
        }
        .frame(width: size * 2.4, height: size * 2.4)
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeOut(duration: 1.6).repeatForever(autoreverses: false)) { expanded = true }
        }
        .accessibilityHidden(true)
    }
}
