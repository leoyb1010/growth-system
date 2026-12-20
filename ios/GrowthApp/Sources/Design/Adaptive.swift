import SwiftUI

// ============================================================================
// 大屏自适应（iPad / iPhone Pro Max 横屏）。
//
// 背景：这个 App 的 TARGETED_DEVICE_FAMILY 一直是 "1,2"，也就是它一直能装到 iPad 上
// 当原生应用；但全部布局都是按 iPhone 竖屏（约 390pt 宽）写的，没有任何一处读过
// size class。在 13" iPad 横屏（1366pt）下实测的结果是：
//   · 达成概率卡的进度条被拉成 1300pt 长，数字与文案全挤在最左边；
//   · 置信区间图宽高比变成 8:1，900k→1200k 的 33% 增长被压成一条近乎水平的线
//     —— 这不只是难看，是**图表在误导**；
//   · 步骤条的 24pt 节点之间是 1300pt 的连线，像电线杆。
//
// 核心思路：**先把内容列宽夹住，再考虑用多列填满剩下的空间。**
// 夹住列宽会连带解决图表宽高比 —— 图表拿不到 1300pt，就不会被压平。
// 这比逐个图表去算高度要少改很多地方，也不会漏。
//
// 判断依据用 horizontalSizeClass 而不是 UIDevice.idiom：
// iPad 进入 Split View / Slide Over / Stage Manager 后宽度会变成 compact，
// 那时就该退回 iPhone 的单列布局。看 idiom 会在分屏下给出错误答案。
// ============================================================================

enum Layout {
    /// 卡片流 / 仪表盘的最大内容宽度。
    /// 比"可读文本宽度"宽得多是有意的：这是数据页，多塞得下一列卡片就是多一屏信息。
    /// 1080 的来历：13" iPad 横屏 1366 - 两侧各约 140 的留白，仍能容纳 3 列 340pt 的卡片。
    static let contentMax: CGFloat = 1080

    /// 长文本 / 表单的最大宽度。控制的是**每行字数**，不是好看：
    /// 中文正文一行超过约 40 字，眼睛回扫就开始丢行。
    static let readableMax: CGFloat = 680

    /// 自适应网格的单元最小宽度。用 GridItem(.adaptive(minimum:)) 让系统算列数：
    /// iPhone 390pt → 2 列，iPad 横屏内容区 1080pt → 5-6 列，中间尺寸自动过渡。
    /// 不用 size class 手写列数——那是在重新实现系统已经做对的事。
    static let tileMin: CGFloat = 158

    /// 稍大的单元（带图标+双行文字的瓷砖），避免挤到换行。
    static let wideTileMin: CGFloat = 220

    /// 大卡（驾驶舱 Hero / 指标瓷砖）的宽度上下限。
    /// **上限是关键**：只夹总列宽不够——两张卡分 1080pt 各得 518pt，
    /// 配 130pt 固定高就是 4:1 的信箱条，34pt 的数字缩在左上角。
    /// 给了 maximum 之后系统会自己多排一列，卡片回到接近 iPhone 的比例。
    static let heroMin: CGFloat = 170
    static let heroMax: CGFloat = 360

    /// 表单/登录这类窄内容的宽度上限。
    static let formMax: CGFloat = 420

    /// iPhone Duo 展开态与 iPad Pro 横屏的三档断点
    static let duoExpandedMinWidth: CGFloat = 560
    static let wideMinWidth: CGFloat = 960
}

// MARK: - 三档自适应断点（iPhone 折叠屏 / Duo 展开态 / iPad Pro 横屏）

/// 三档容器断点：不只看 horizontalSizeClass（iPhone Duo 展开内屏在部分模式下宽度介于 compact/regular 边界），
/// 而是结合实际容器宽度与 sizeClass 决定版式拓扑。
enum AdaptiveTier: Equatable, Sendable {
    /// 窄屏（<560pt）：iPhone 竖屏、iPhone Duo 折叠外屏、iPad Slide Over
    case compact
    /// 中宽屏（560..<960pt）：iPhone Duo 展开内屏、iPad 竖屏、iPad 50% 分屏
    case duoExpanded
    /// 宽屏（>=960pt）：iPad Pro 13" 横屏、大窗口桌面级布局
    case wide

    var isExpanded: Bool { self != .compact }
    var isWide: Bool { self == .wide }

    static func resolve(width: CGFloat, hClass: UserInterfaceSizeClass?) -> AdaptiveTier {
        if width >= Layout.wideMinWidth { return .wide }
        if width >= Layout.duoExpandedMinWidth { return .duoExpanded }
        if width <= 0 { return hClass == .regular ? .wide : .compact }
        return .compact
    }
}

private struct AdaptiveTierKey: EnvironmentKey {
    static let defaultValue: AdaptiveTier = .compact
}

private struct ContainerHeightKey: EnvironmentKey {
    static let defaultValue: CGFloat = 0
}

private struct ContainerWidthKey: EnvironmentKey {
    static let defaultValue: CGFloat = 0
}

extension EnvironmentValues {
    var adaptiveTier: AdaptiveTier {
        get { self[AdaptiveTierKey.self] }
        set { self[AdaptiveTierKey.self] = newValue }
    }
    var containerHeight: CGFloat {
        get { self[ContainerHeightKey.self] }
        set { self[ContainerHeightKey.self] = newValue }
    }
    var isLandscapeContainer: Bool { containerHeight > 0 && containerWidth > containerHeight }
    var isCompactHeight: Bool {
        verticalSizeClass == .compact || (isLandscapeContainer && containerHeight < 500)
    }
    var containerWidth: CGFloat {
        get { self[ContainerWidthKey.self] }
        set { self[ContainerWidthKey.self] = newValue }
    }
}

private struct AdaptiveContainerReader: ViewModifier {
    @Environment(\.horizontalSizeClass) private var hClass
    // 窗口、页签和弹层根部都占满父容器。直接使用本次布局的尺寸，首帧不猜测分栏。
    func body(content: Content) -> some View {
        GeometryReader { geo in
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .environment(\.containerWidth, geo.size.width)
                .environment(\.containerHeight, geo.size.height)
                .environment(\.adaptiveTier, AdaptiveTier.resolve(width: geo.size.width, hClass: hClass))
        }
    }
}

extension View {
    /// 在页面或窗口根节点注入三档断点环境（compact / duoExpanded / wide）。
    /// 只用于占满容器的页面根部。
    func trackAdaptiveTier() -> some View {
        modifier(AdaptiveContainerReader())
    }
}

/// 以扣除页边距和卡片内边距后的局部提议宽度为准。折叠、缩窗和换字号时保留同一棵子树。
private struct TwoColumnRatioLayout: SwiftUI.Layout {
    let spacing: CGFloat
    let leadingRatio: CGFloat
    let minimumWidth: CGFloat
    let stack: Bool

    private func frames(_ width: CGFloat, _ children: Subviews) -> [CGRect] {
        let available = max(0, width - spacing)
        let split = !stack && width >= minimumWidth && available >= 440 && children.count == 2
        let left = min(max(220, available * leadingRatio), max(0, available - 220))
        func measure(_ child: LayoutSubview, width: CGFloat) -> CGRect {
            let height = child.sizeThatFits(.init(width: width, height: nil)).height
            return CGRect(x: 0, y: 0, width: width, height: height)
        }
        if split {
            let a = measure(children[0], width: left)
            let b = measure(children[1], width: available - left)
            if a.height > 0 && b.height > 0 {
                return [a, b.offsetBy(dx: left + spacing, dy: 0)]
            }
        }
        // 权限或空数据可能令任一栏消失。剩余内容独占整行，不保留空白栏或行距。
        var y: CGFloat = 0
        return children.map { child in
            let rect = measure(child, width: width)
            guard rect.height > 0 else { return rect }
            if y > 0 { y += spacing }
            defer { y += rect.height }
            return rect.offsetBy(dx: 0, dy: y)
        }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? Layout.readableMax
        return CGSize(width: width, height: frames(width, subviews).map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (child, frame) in zip(subviews, frames(bounds.width, subviews)) {
            child.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                        proposal: ProposedViewSize(frame.size))
        }
    }
}

struct AdaptiveTwoColumn<Leading: View, Trailing: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    var minTier: AdaptiveTier = .duoExpanded
    var spacing: CGFloat = Theme.Spacing.page
    var leadingRatio: CGFloat? = nil
    @ViewBuilder var leading: Leading
    @ViewBuilder var trailing: Trailing

    private var minimumWidth: CGFloat {
        switch minTier {
        case .compact: return 0
        case .duoExpanded: return Layout.duoExpandedMinWidth - 2 * Theme.Spacing.page
        case .wide: return Layout.wideMinWidth - 2 * Theme.Spacing.page
        }
    }

    var body: some View {
        TwoColumnRatioLayout(spacing: spacing, leadingRatio: leadingRatio ?? 0.5,
                             minimumWidth: minimumWidth, stack: typeSize.isAccessibilitySize) {
            VStack(alignment: .leading, spacing: 0) { leading }
                .frame(maxWidth: .infinity, alignment: .topLeading)
            VStack(alignment: .leading, spacing: 0) { trailing }
                .frame(maxWidth: .infinity, alignment: .topLeading)
        }
    }
}

/// 大字号下成组的标签、数值、操作顺序不变，改为由上至下阅读。
struct AdaptiveRow<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    var spacing: CGFloat = Theme.Spacing.control
    @ViewBuilder var content: Content

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: spacing))
            : AnyLayout(HStackLayout(spacing: spacing))
        layout { content }
    }
}

extension View {
    /// Sheet 在自己的坐标系内量宽，不能沿用侧栏外的窗口尺寸。
    @ViewBuilder
    func formSheet() -> some View {
        if #available(iOS 18, *) {
            trackAdaptiveTier().scrollDismissesKeyboard(.interactively).presentationSizing(.form)
        } else {
            trackAdaptiveTier().scrollDismissesKeyboard(.interactively)
        }
    }

    @ViewBuilder
    func pageSheet() -> some View {
        if #available(iOS 18, *) {
            trackAdaptiveTier().scrollDismissesKeyboard(.interactively).presentationSizing(.page)
        } else {
            trackAdaptiveTier().scrollDismissesKeyboard(.interactively)
        }
    }

    func touchTarget() -> some View {
        frame(minWidth: Theme.Spacing.touch, minHeight: Theme.Spacing.touch).contentShape(Rectangle())
    }
}

// MARK: - 内容列宽

private struct ContentColumn: ViewModifier {
    @Environment(\.horizontalSizeClass) private var hClass
    let maxWidth: CGFloat

    func body(content: Content) -> some View {
        // 内层夹宽度，外层撑满并居中：这样两侧留白是均匀的，
        // 且 compact 下（iPhone、iPad 分屏）完全不生效，行为与改造前一字不差。
        content
            .frame(maxWidth: hClass == .regular ? maxWidth : .infinity)
            .frame(maxWidth: .infinity)
    }
}

extension View {
    /// 卡片流 / 仪表盘用。regular 宽度下夹到 `Layout.contentMax` 并居中。
    func contentColumn() -> some View {
        modifier(ContentColumn(maxWidth: Layout.contentMax))
    }

    /// 长文本 / 表单用。夹得更窄，控制每行字数。
    func readableColumn() -> some View {
        modifier(ContentColumn(maxWidth: Layout.readableMax))
    }
}

// MARK: - 自适应网格列

extension Array where Element == GridItem {
    /// 让系统按可用宽度决定列数。替代写死的 `[.flexible(), .flexible()]`——
    /// 后者在 iPad 上会变成两个 500pt 宽的巨型瓷砖。
    static func adaptiveTiles(minimum: CGFloat = Layout.tileMin, spacing: CGFloat = 12) -> [GridItem] {
        [GridItem(.adaptive(minimum: minimum), spacing: spacing)]
    }

    /// 大卡专用：带宽度上限，防止在宽屏下被拉成信箱条。
    static func heroTiles(spacing: CGFloat = 12) -> [GridItem] {
        [GridItem(.adaptive(minimum: Layout.heroMin, maximum: Layout.heroMax), spacing: spacing)]
    }
}

// MARK: - 图表高度

private struct ChartFrame: ViewModifier {
    @Environment(\.isCompactHeight) private var short
    @Environment(\.adaptiveTier) private var tier
    @Environment(\.isLandscapeContainer) private var landscape
    @Environment(\.horizontalSizeClass) private var hClass
    let compactHeight: CGFloat
    let regularScale: CGFloat

    func body(content: Content) -> some View {
        let scale = short ? 1 : tier.isWide && landscape ? regularScale
            : tier.isExpanded ? min(regularScale, 1.5) : hClass == .regular ? regularScale : 1
        content.frame(height: compactHeight * scale)
    }
}

extension View {
    /// 图表高度：compact 保持原值不变；regular（iPad、大屏横屏）按比例加高。
    ///
    /// 为什么必须加高：图表宽度在 iPad 上会翻两三倍，高度不动的话宽高比就失控。
    /// 实测 168pt 高的置信区间图在 1330pt 宽下是 8:1，900k→1200k 的 33% 增长被压成
    /// 一条近乎水平的线，AreaMark 画的 p25–p75 区间带压成一条细线——
    /// 这不是难看，是**图表在让人低估波动**，属于会影响判断的缺陷。
    ///
    /// 横屏紧凑窗口保持基础高度，宽屏横置使用全倍率，展开内屏和竖置平板适度放大。
    func chartFrame(_ compactHeight: CGFloat, regularScale: CGFloat = 2.0) -> some View {
        modifier(ChartFrame(compactHeight: compactHeight, regularScale: regularScale))
    }

    /// 表单/登录这类窄内容：夹到 `Layout.formMax` 并居中。
    /// iPhone 上 420 大于可用宽度，等于无操作。
    func formColumn() -> some View {
        frame(maxWidth: Layout.formMax).frame(maxWidth: .infinity)
    }
}
