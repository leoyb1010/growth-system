import SwiftUI
import UIKit

/// 系统分享面板（存相册 / 发飞书微信 / AirDrop 等）
///
/// ⚠️ iPad 上 `UIActivityViewController` 的 `modalPresentationStyle` 默认是 `.popover`，
/// 而 popover 必须有锚点（sourceView + sourceRect 或 barButtonItem），否则
/// UIKit 会抛 NSGenericException：
///   "UIPopoverPresentationController should have a non-nil sourceView or barButtonItem
///    set before the presentation occurs."
///
/// 本 App 是包在 SwiftUI `.sheet` 里的，SwiftUI 自己托管了呈现容器，所以这里不是必然崩；
/// 但"缺锚点"本身就是错误配置——一旦以后有人把它挪到 `.popover`、或 SwiftUI 换了内部实现，
/// 就会变成线上崩溃。这里把锚点补齐，代价是几行，换掉一个说不清的定时炸弹。
///
/// 锚点取 controller 自己的 view 的中心：sheet 场景下这个值不被使用，
/// popover 场景下会让面板从内容中心弹出——不漂亮但绝不崩。
/// 真正要好看的锚点（从工具栏按钮弹出）需要调用方传 sourceRect，见 `anchor` 参数。
struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    /// 可选的 popover 锚点矩形（调用方坐标系）。不传则用内容中心。
    var anchor: CGRect?

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let vc = UIActivityViewController(activityItems: items, applicationActivities: nil)
        configurePopover(vc)
        return vc
    }

    func updateUIViewController(_ vc: UIActivityViewController, context: Context) {
        // view 的尺寸在 make 时还是 .zero，布局后才有值，所以锚点要在这里再校准一次。
        configurePopover(vc)
    }

    private func configurePopover(_ vc: UIActivityViewController) {
        guard let pop = vc.popoverPresentationController else { return }
        pop.sourceView = vc.view
        pop.sourceRect = anchor ?? CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY,
                                          width: 1, height: 1)
        pop.permittedArrowDirections = anchor == nil ? [] : .any
    }
}
