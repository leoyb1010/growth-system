import SwiftUI

/// 品牌标「脉冲上行」—— 与 web `frontend/src/components/ui/BrandMark.jsx` 同一份几何。
/// ---------------------------------------------------------------------------
/// 含义：哨兵心跳走成一条行情上行线 + 右上角一枚达成红「收盘印」，
/// 一个图形同时说清机制（每天监测）与结果（增长）。
///
/// 几何与 Ledger Icons 同源：24 网格、方形端点、尖角折线。折线 2.2 是为
/// 16–48px 调的；更大尺寸（如 App 图标）用 1.8，见 ios/tools/make-app-icon.js。
///
/// 两端必须像素级同源：品牌标漂移是最藏不住的不一致。改这里就要同步改 web 那份。
struct BrandMark: View {
    var size: CGFloat = 24
    /// mono = 整标单色（打印、极小尺寸），印章跟随前景色而不是达成红
    var mono: Bool = false

    var body: some View {
        let inner = size * 0.68
        ZStack {
            RoundedRectangle(cornerRadius: Theme.radiusControl, style: .continuous)
                .fill(Theme.accent)
            Canvas { ctx, sz in
                let k = sz.width / 24.0
                func P(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * k, y: y * k) }
                var line = Path()
                line.move(to: P(3, 17))
                for pt in [P(7, 17), P(10, 11), P(13, 20), P(17, 6)] { line.addLine(to: pt) }
                ctx.stroke(line, with: .color(Theme.accentFg),
                           style: StrokeStyle(lineWidth: 2.2 * k, lineCap: .square,
                                              lineJoin: .miter, miterLimit: 2))
                let stamp = Path(CGRect(x: 18.5 * k, y: 4 * k, width: 3.5 * k, height: 3.5 * k))
                ctx.fill(stamp, with: .color(mono ? Theme.accentFg : Theme.up))
            }
            .frame(width: inner, height: inner)
        }
        .frame(width: size, height: size)
        .accessibilityLabel("LeoBMS 增长业务管理系统")
    }
}
