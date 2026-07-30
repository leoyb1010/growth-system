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
    @Environment(\.horizontalSizeClass) private var hClass
    let compactHeight: CGFloat
    let regularScale: CGFloat

    func body(content: Content) -> some View {
        content.frame(height: hClass == .regular ? compactHeight * regularScale : compactHeight)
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
    /// 用 size class 分档而不是按实际宽度插值：布局结果确定、可被渲染测试钉住，
    /// 也不需要为了拿宽度而套一层 GeometryReader（那会把父容器撑开）。
    func chartFrame(_ compactHeight: CGFloat, regularScale: CGFloat = 2.0) -> some View {
        modifier(ChartFrame(compactHeight: compactHeight, regularScale: regularScale))
    }

    /// 表单/登录这类窄内容：夹到 `Layout.formMax` 并居中。
    /// iPhone 上 420 大于可用宽度，等于无操作。
    func formColumn() -> some View {
        frame(maxWidth: Layout.formMax).frame(maxWidth: .infinity)
    }
}
