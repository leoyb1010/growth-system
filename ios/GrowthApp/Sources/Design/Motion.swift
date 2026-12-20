import SwiftUI

// ============================================================================
// 动效原子层 —— 与 web `frontend/src/components/ui/motion/` + index.css motion 段同构。
//
// 三条硬约束：
//  1. 只用 transform / opacity / 尺寸插值，不做布局重算（长列表行高不能因动画变化）。
//  2. 全部走 Motion tokens，不在业务视图里散写 spring 参数。
//  3. 每个原子都必须在 Reduce Motion 下降级为「直达终值」——不是关掉效果，是立刻到位。
//     两条分支的终值必须是同一个表达式，不能存在"只有动画跑完才正确"的值。
//     故意的例外只有两个：`PressableStyle` 的按压反馈与 `Segmented` 的指示器滑动。
//     UIKit 自家的按钮按压态和 UISegmentedControl 在 Reduce Motion 下也保留这类微反馈，
//     跟着系统走比"更彻底"更不突兀。其余任何新增原子都不在例外之列。
//
// iOS 16 下限：不用 keyframeAnimator / PhaseAnimator（iOS 17+）。经营数据只做单调到位，
// 不使用 spring 过冲，避免读数短暂显示一个从未存在的业务值。
// ============================================================================

enum Motion {
    /// 基础缓动：与 Web `--ease: cubic-bezier(.22, .61, .36, 1)` 逐字一致（2026-09-23 v1.101.0）。
    /// 此前 iOS 用系统 .easeOut，两端同一个动作的手感不一样；跨端测试还把 easeOut 钉死了。
    static func eased(_ duration: Double) -> Animation {
        Animation.timingCurve(0.22, 0.61, 0.36, 1, duration: duration)
    }
    /// 高频控件（按压、开关、分段切换）。
    static let quick = Animation.timingCurve(0.22, 0.61, 0.36, 1, duration: 0.12)
    /// 常规状态切换（三态按钮、步骤推进）。
    static let standard = Animation.timingCurve(0.22, 0.61, 0.36, 1, duration: 0.20)
    /// 大块过渡（卡片进场、展开收起）：慢一点、幅度大一点。
    static let large = Animation.timingCurve(0.22, 0.61, 0.36, 1, duration: 0.32)
    /// 弹簧仅用于选中框、控件和面板。业务数值始终走 settle。
    static let springSnappy = Animation.spring(response: 0.26, dampingFraction: 0.84)
    static let springGentle = Animation.spring(response: 0.36, dampingFraction: 0.86)
    /// 数据到位：480ms 单调收敛，与 Web --t-settle 一致。
    static let settle = Animation.timingCurve(0.22, 0.61, 0.36, 1, duration: 0.48)
    /// loading → 内容的交接帧。
    static let resolve = Animation.timingCurve(0.22, 0.61, 0.36, 1, duration: 0.32)
    /// 数值容器的轻反馈只改 transform，不改变或过冲业务数字。
    static let valueFeedback = quick
    static let sheen = Animation.timingCurve(0.22, 0.61, 0.36, 1, duration: 0.32).delay(0.12)
    static let skeletonLoop = Animation.easeInOut(duration: 1.25).repeatForever(autoreverses: false)
    static let pulse = Animation.easeInOut(duration: 1.6).repeatForever(autoreverses: false)

    /// 运行中开启 Reduce Motion 也必须直接提交终态，取消已有插值。
    static func withoutAnimation(_ changes: () -> Void) {
        var transaction = Transaction(animation: nil)
        transaction.disablesAnimations = true
        withTransaction(transaction, changes)
    }

    /// stagger 步进与上限：第 6 个之后不再累加延迟（最多 6 × 0.03s），否则长列表末尾要等半秒以上。
    static let staggerStep: Double = 0.03
    static let staggerCap = 6

    static func staggerDelay(_ index: Int) -> Double {
        Double(min(max(index, 0), staggerCap)) * staggerStep
    }
}

// MARK: - 数据落定数字（使用系统逐位过渡，避免手动插值生成虚假中间值）

struct SettleNumberText: View {
    let value: Double
    var format: (Double) -> String = { Fmt.pct($0) }
    var font: Font = .system(.title, design: .rounded, weight: .bold)
    var color: Color = Theme.textPrimary
    /// 首次进场从 0 过渡；设为 false 则第一帧就落在目标上（只对后续变化做动画）。
    var animatesOnAppear = true

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown: Double = 0
    @State private var started = false

    var body: some View {
        Text(format(shown))
            .font(font)
            .foregroundStyle(color)
            .monospacedDigit()
            .contentTransition(reduceMotion ? .identity : .numericText())
        .onAppear {
            guard !started else { return }
            started = true
            if reduceMotion || !animatesOnAppear {
                shown = value
            } else {
                withAnimation(Motion.settle) { shown = value }
            }
        }
        .onChange(of: value) { _, v in
            // 进场动画还没跑过就别抢：onAppear 会用同一个终值起飞。
            guard started else { return }
            if reduceMotion { shown = v } else { withAnimation(Motion.settle) { shown = v } }
        }
        .onChange(of: reduceMotion) { _, reduced in
            if reduced { Motion.withoutAnimation { shown = value } }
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
        case .success: return Theme.feedbackSuccess
        case .failure: return Theme.feedbackError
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
            .frame(minWidth: 44, minHeight: 44)
            .background(background)
            .foregroundStyle(phase == .idle || phase == .loading ? Theme.accentFg : Theme.semanticStrongFg)
            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall, style: .continuous))
        }
        .pressable()
        .disabled(phase != .idle)
        .animation(reduceMotion ? nil : Motion.standard, value: phase)
        .onDisappear { running?.cancel() }
        .onChange(of: reduceMotion) { _, reduced in
            if reduced { Motion.withoutAnimation { checkProgress = phase == .success ? 1 : 0 } }
        }
        .accessibilityLabel(label)
        .accessibilityAddTraits(phase == .loading ? .updatesFrequently : [])
    }

    @ViewBuilder private var leading: some View {
        switch phase {
        case .idle:
            if let icon { Image(systemName: icon).font(.footnote.weight(.semibold)) }
        case .loading:
            ProgressView().controlSize(.small).tint(Theme.accentFg)
        case .success:
            CheckMark(progress: checkProgress).stroke(Theme.semanticStrongFg, style: StrokeStyle(lineWidth: 1.5, lineCap: .square, lineJoin: .miter))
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
            catch is CancellationError {
                phase = .idle; checkProgress = 0
                return
            }
            catch { ok = false }
            if Task.isCancelled {
                phase = .idle; checkProgress = 0
                return
            }
            phase = ok ? .success : .failure
            if ok {
                if reduceMotion { checkProgress = 1 }
                else { withAnimation(Motion.large) { checkProgress = 1 } }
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
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .caption) private var labelSize = Theme.FS.note
    @ScaledMetric(relativeTo: .caption) private var nodeSize: CGFloat = 24

    var body: some View {
        VStack(spacing: 6) {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(steps.indices, id: \.self) { i in
                        HStack(spacing: 10) {
                            node(i)
                            Text(steps[i]).font(.system(size: labelSize, weight: i == current ? .bold : .regular))
                                .foregroundStyle(Theme.textPrimary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            } else {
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
                        .font(.system(size: labelSize, weight: i == current ? .bold : .regular))
                        .foregroundStyle(i == current ? Theme.textPrimary : Theme.textSecondary)
                    if i < steps.count - 1 { Spacer(minLength: 4) }
                }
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
            Circle().fill(done ? Theme.feedbackSuccess : active ? Theme.primary : Theme.border)
            if done {
                Image(systemName: "checkmark").font(.system(size: labelSize, weight: .bold)).foregroundStyle(Theme.semanticStrongFg)
            } else {
                Text("\(i + 1)").font(.system(size: labelSize, weight: .bold))
                    .foregroundStyle(active ? Theme.accentFg : Theme.textSecondary)
            }
        }
        .frame(width: nodeSize, height: nodeSize)
        // 当前节点略放大：告诉眼睛"停在这一步"，不是纯装饰。
        .scaleEffect(active ? 1.12 : 1)
    }

    private func connector(done: Bool) -> some View {
        ZStack(alignment: .leading) {
            Capsule().fill(Theme.border)
            // scaleX 填充，不改布局宽度。
            Capsule().fill(Theme.feedbackSuccess)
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
            .overlay {
                if !reduceMotion {
                GeometryReader { geo in
                    LinearGradient(
                        colors: [.clear, Color.white.opacity(0.55), .clear],
                        startPoint: .leading, endPoint: .trailing)
                        .frame(width: geo.size.width * 0.6)
                        .offset(x: phase * geo.size.width * 1.6)
                        .blendMode(.plusLighter)
                }
                }
            }
            .mask(content)
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(Motion.skeletonLoop) { phase = 1 }
            }
            .onChange(of: reduceMotion) { _, reduced in
                Motion.withoutAnimation { phase = -1 }
                if !reduced { withAnimation(Motion.skeletonLoop) { phase = 1 } }
            }
            .onDisappear { Motion.withoutAnimation { phase = -1 } }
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
            .onChange(of: reduceMotion) { _, reduced in
                if reduced { Motion.withoutAnimation { shown = true } }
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
            .onChange(of: reduceMotion) { _, reduced in
                if reduced { Motion.withoutAnimation { shown = true } }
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
            .onChange(of: reduceMotion) { _, reduced in
                if reduced { Motion.withoutAnimation { shown = true } }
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
            .onChange(of: trigger) {
                // 首帧的 onChange 不算"数值更新"，只有页面活着之后的变化才 bump。
                guard armed, !reduceMotion else { return }
                withAnimation(Motion.valueFeedback) { bumped = true }
                withAnimation(Motion.quick.delay(0.14)) { bumped = false }
            }
            .onChange(of: reduceMotion) { _, reduced in
                if reduced { Motion.withoutAnimation { bumped = false } }
            }
    }
}

private struct Sheen: ViewModifier {
    let cornerRadius: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var phase: CGFloat = -1

    func body(content: Content) -> some View {
        content
            .overlay {
                if !reduceMotion {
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
                }
            }
            .onAppear {
                guard !reduceMotion else { return }
                // 进场扫一次就停。循环扫光在数据卡上是噪音。
                withAnimation(Motion.sheen) { phase = 1.6 }
            }
            .onChange(of: reduceMotion) { _, reduced in
                if reduced { Motion.withoutAnimation { phase = 1.6 } }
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
    var color: Color = Theme.feedbackError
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
            withAnimation(Motion.pulse) { expanded = true }
        }
        .onChange(of: reduceMotion) { _, reduced in
            Motion.withoutAnimation { expanded = false }
            if !reduced { withAnimation(Motion.pulse) { expanded = true } }
        }
        .onDisappear { Motion.withoutAnimation { expanded = false } }
        .accessibilityHidden(true)
    }
}

// MARK: - 坐标纸网格背景（对齐 Web v1.111.5 登录页建筑坐标纸质感）

struct CoordinateGridBackground: View {
    var spacing: CGFloat = 28
    var body: some View {
        Canvas { ctx, size in
            var path = Path()
            var x: CGFloat = 0
            while x <= size.width {
                path.move(to: CGPoint(x: x, y: 0))
                path.addLine(to: CGPoint(x: x, y: size.height))
                x += spacing
            }
            var y: CGFloat = 0
            while y <= size.height {
                path.move(to: CGPoint(x: 0, y: y))
                path.addLine(to: CGPoint(x: size.width, y: y))
                y += spacing
            }
            ctx.stroke(path, with: .color(Theme.border.opacity(0.65)), lineWidth: 0.6)
        }
        .background(Theme.bgLayout)
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}
