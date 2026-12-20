import SwiftUI
import UIKit

/// 设计系统 —— 与 Web 端同源。
/// ------------------------------------------------------------------
/// 色值来自 `docs/client/design-tokens.json`（由 `node scripts/export-tokens.js`
/// 从 Web 的 theme/tokens.js 生成）。**不要在这里手抄新颜色**：改 Web 令牌后重新导出，
/// 再把值同步过来，否则两端必然漂移。
///
/// 三条语义铁律（与 Web 完全一致）：
///   · `up`（红）    = 达成 / 增长。只用于**数据**：增量、进度条、浅底标签、信号点。
///   · `down`（绿）  = 落后 / 风险。
///   · `accent`（墨）= **交互色**：按钮、选中态、聚焦。**禁止用 up 做交互色** ——
///     Web 端踩过这个坑：主色即达成红时一屏红面积过大，红就不再是信号。
///
/// 圆角三档：控件 4 / 卡片 6 / 浮层 10；数据面（进度轨道、图形内部）保持直角。
enum Theme {
    // MARK: 语义色（5 档色阶，图形取 300–900，标签底取 100，文字取 700）
    static let up        = adaptive(light: 0xB32619, dark: 0xE26052)   // 达成 / 增长（深色 2026-08-23 定稿：全部表面 AA 达标含余量）
    static let upSoft    = adaptive(light: 0xD2695A, dark: 0xE27B6C)   // 接近
    static let upSoftText = adaptive(light: 0xA25146, dark: 0xE27B6C) // 接近文字，不使用图形填充色
    static let upWash    = adaptive(light: 0xF6E1DD, dark: 0x3A1712)   // 浅底标签
    static let down      = adaptive(light: 0x1B6F49, dark: 0x3E9C72)   // 落后 / 风险
    static let downSoft  = adaptive(light: 0x4E9E76, dark: 0x5DB48D)   // 临期 / 待办
    static let downSoftText = adaptive(light: 0x397356, dark: 0x5DB48D) // 次级风险文字
    static let downWash  = adaptive(light: 0xDDEEE5, dark: 0x132A20)
    static let graphite  = adaptive(light: 0x3A4048, dark: 0x9AA1A9)   // 中性 / 目标线
    static let mute      = adaptive(light: 0xC3C7CB, dark: 0x343A42)   // 未启动

    // MARK: 交互色（墨）—— 按钮 / 选中 / 聚焦，与语义色分家
    static let accent    = adaptive(light: 0x2A2E35, dark: 0xD5D9DE)
    static let accentFg  = adaptive(light: 0xFFFFFF, dark: 0x15171A)

    // MARK: 操作反馈（独立于业务涨跌与达成率）
    static let feedbackSuccess: Color = accent
    static let feedbackError: Color = adaptive(light: 0xB5342B, dark: 0xE06B60)
    static let destructive: Color = feedbackError
    static let feedbackWarning: Color = graphite

    // MARK: 表面四层（深度是稀缺资源：同屏 L3 ≤ 1、L2 ≤ 3）
    static let bgLayout  = adaptive(light: 0xF2F3F4, dark: 0x0D0E10)   // L0 画布
    static let surface1  = adaptive(light: 0xF8F9FA, dark: 0x181B20)   // L1 表面（只用色阶）
    static let bgCard    = adaptive(light: 0xFFFFFF, dark: 0x14161A)   // L2 抬升（配 cardShadow）
    static let bgElevated = adaptive(light: 0xFFFFFF, dark: 0x1C2027)
    static let sunk      = adaptive(light: 0xE9EAEC, dark: 0x1E2126)
    static let border    = adaptive(light: 0xE1E3E6, dark: 0x282C33)
    static let borderSubtle = border.opacity(0.75)
    static let hover     = adaptive(light: 0xECEDEF, dark: 0x1A1E23)
    static let sel       = adaptive(light: 0xE7E9EB, dark: 0x1C2027)

    // MARK: 文字
    static let textPrimary   = adaptive(light: 0x1D2024, dark: 0xE9EAEC)
    static let textSecondary = adaptive(light: 0x4A4F55, dark: 0xA0A6AD)
    static let textTertiary  = adaptive(light: 0x64696F, dark: 0x848A91)
    static let semanticStrongFg = adaptive(light: 0xFFFFFF, dark: 0x15171A)

    // MARK: 圆角（控件 4 / 卡片 6 / 浮层 10 / 数据面 0）
    static let radiusControl: CGFloat = 4
    static let radius: CGFloat = 6
    static let radiusFloat: CGFloat = 10   // v3 上调，承托玻璃浮层的厚度感（与 web --r-float 一致）
    static let radiusData: CGFloat = 0
    /// 兼容旧调用点
    static let radiusSmall: CGFloat = 4
    static let radiusLarge: CGFloat = 8

    enum Spacing {
        static let control: CGFloat = 8
        static let group: CGFloat = 12
        static let page: CGFloat = 16
        static let touch: CGFloat = 44
    }

    // MARK: 字阶（与 Web 6 级一致；移动端下限 12.5）
    enum FS {
        static let hero: CGFloat = 30
        static let title: CGFloat = 22
        static let section: CGFloat = 17
        static let body: CGFloat = 14.5
        static let sub: CGFloat = 13
        static let note: CGFloat = 12.5   // Web 是 11.5，手机下限 12.5
    }

    // MARK: 兼容层 —— 旧代码里的 primary/success/warning/danger 仍在用，
    // 统一映射到新语义，避免一次性改 54 个文件带来的回归风险。
    static let primary = accent          // 交互色（原品牌蓝已退役）
    static let primaryDeep = accent
    static let primaryLight = graphite
    static let success = up              // 达成 = 红
    static let warning = upSoft          // 接近 = 浅红
    static let danger  = down            // 风险 / 落后 = 绿
    static let purple  = graphite        // 蓝紫系退役，一律并入中性
    static let teal    = graphite
    static let pink    = upSoft

    // MARK: 渐变 —— 设计契约零渐变，保留符号但退化为纯色，避免旧调用点编译失败
    static let heroGradient    = LinearGradient(colors: [accent, accent], startPoint: .top, endPoint: .bottom)
    static let successGradient = LinearGradient(colors: [up, up], startPoint: .top, endPoint: .bottom)
    static let warningGradient = LinearGradient(colors: [upSoft, upSoft], startPoint: .top, endPoint: .bottom)
    static let dangerGradient  = LinearGradient(colors: [down, down], startPoint: .top, endPoint: .bottom)
    static let purpleGradient  = LinearGradient(colors: [graphite, graphite], startPoint: .top, endPoint: .bottom)

    /// 进度条/环的配色。**必须传时间进度**：季度中段谁都到不了 90%，
    /// 按绝对完成率判会让整屏发绿（Web 端 v1.68.0 修过同一个 bug）。
    /// 判据与 Web 的 paceTokenName 一致：领先=达成红，差 5 个点内=接近，落后=风险绿。
    static func gradient(for rate: Double, timeProgress: Double? = nil) -> LinearGradient {
        switch paceTone(rate, timeProgress) {
        case .ahead: return successGradient
        case .near:  return warningGradient
        case .behind: return dangerGradient
        }
    }

    enum Pace { case ahead, near, behind }

    /// 好坏判定的唯一入口。timeProgress 为 nil 时退回绝对阈值（仅用于「项目完成度」
    /// 这类本身就是进度的场景，不要用于季度 KPI 完成率）。
    static func paceTone(_ rate: Double, _ timeProgress: Double?) -> Pace {
        // tp<=0 一律当没有：解码兜底是 0（FlexibleDouble 缺字段默认 0），
        // 若不拦，gap = rate - 0 恒 >=0，所有环全部判成「超前红」。
        guard let tp = timeProgress, tp > 0 else {
            // 兜底阈值与 Web progressTokenName 完全一致（80/60），不另立标准
            if rate >= 80 { return .ahead }
            if rate >= 60 { return .near }
            return .behind
        }
        let gap = rate - tp
        if gap >= 0 { return .ahead }
        if gap >= -5 { return .near }
        return .behind
    }

    static func rateColor(_ rate: Double, timeProgress: Double? = nil) -> Color {
        switch paceTone(rate, timeProgress) {
        case .ahead: return up
        case .near:  return upSoft
        case .behind: return down
        }
    }

    /// 文字与轨道共用判档，近档文字另取可读色，不改变既有数据阈值。
    static func rateTextColor(_ rate: Double, timeProgress: Double? = nil) -> Color {
        switch paceTone(rate, timeProgress) {
        case .ahead: return up
        case .near: return upSoftText
        case .behind: return down
        }
    }

    // MARK: 状态色
    static func statusColor(_ status: String?) -> Color {
        switch status {
        case "正常运营", "已结束", "完成", "正常", "done", "已确认": return up          // 达成 = 红
        case "进行中", "合作中", "in_progress", "monitoring": return graphite   // Web STATUS_TOKEN：进行中=中性石墨，不是浅红
        case "风险", "需关注", "预警", "open", "high", "critical": return down
        case "阻塞中", "临期": return downSoft                     // Web 同款：次级风险用浅绿
        case "严重", "urgent": return down
        case "未启动", "待开始", "pending", "草稿": return mute
        default: return textSecondary
        }
    }

    static func priorityColor(_ p: String?) -> Color {
        switch p {
        case "高", "high", "urgent", "critical": return up      // 高优先级 = 要盯
        case "中", "medium": return graphite
        default: return mute
        }
    }

    // MARK: 热力图 5 档色阶（红涨绿跌，与 Web managementHome.css / tokens.js 逐档一致）
    static func heatUp(_ tier: Int) -> Color {
        switch tier {
        case 1: return adaptive(light: 0xF6E1DD, dark: 0x3A1712)
        case 2: return adaptive(light: 0xE8A79D, dark: 0x8A2E22)
        case 3: return adaptive(light: 0xD2695A, dark: 0xDE4C3C)
        case 4: return adaptive(light: 0xB32619, dark: 0xE27B6C)
        default: return adaptive(light: 0x7A1A10, dark: 0xF0A196)
        }
    }

    static func heatDown(_ tier: Int) -> Color {
        switch tier {
        case 1: return adaptive(light: 0xDDEEE5, dark: 0x132A20)
        case 2: return adaptive(light: 0x9CCDB5, dark: 0x245C42)
        case 3: return adaptive(light: 0x4E9E76, dark: 0x3E9C72)
        case 4: return adaptive(light: 0x1B6F49, dark: 0x5DB48D)
        default: return adaptive(light: 0x0F4A30, dark: 0x9FD9BC)
        }
    }

    static let heatFlat = sel
    static let heatMissingStripe = adaptive(light: 0xDDE0E4, dark: 0x2B3038)

    // 卡片阴影：一档环境阴影，只给 L2 抬升层
    static let cardShadow = adaptive(light: 0x15171A, dark: 0x000000, lightAlpha: 0.06, darkAlpha: 0.35)
    static let cardShadowStrong = adaptive(light: 0x15171A, dark: 0x000000, lightAlpha: 0.14, darkAlpha: 0.50)

    /// 生成随系统深浅模式切换的自适应颜色
    static func adaptive(light: UInt, dark: UInt, lightAlpha: Double = 1, darkAlpha: Double = 1) -> Color {
        Color(uiColor: UIColor { trait in
            let hex = trait.userInterfaceStyle == .dark ? dark : light
            let a = trait.userInterfaceStyle == .dark ? darkAlpha : lightAlpha
            return UIColor(
                red: CGFloat((hex >> 16) & 0xff) / 255,
                green: CGFloat((hex >> 8) & 0xff) / 255,
                blue: CGFloat(hex & 0xff) / 255,
                alpha: a)
        })
    }
}

extension Color {
    init(hex: UInt, alpha: Double = 1) {
        self.init(.sRGB,
            red: Double((hex >> 16) & 0xff) / 255,
            green: Double((hex >> 8) & 0xff) / 255,
            blue: Double(hex & 0xff) / 255,
            opacity: alpha)
    }
}

// 数字格式化
enum Fmt {
    static func money(_ v: Double) -> String {
        guard v.isFinite else { return "—" }
        let a = abs(v)
        if a >= 100_000_000 { return decimal(v / 100_000_000, digits: 2) + "亿" }
        if a >= 10_000 { return decimal(v / 10_000, digits: 1) + "万" }
        return decimal(v, digits: 0)
    }
    static func signedMoney(_ v: Double) -> String {
        (v > 0 ? "+" : v < 0 ? "-" : "") + "¥" + money(abs(v))
    }
    static func pct(_ v: Double) -> String {
        guard let i = safeInt(from: v) else { return "—" }
        return "\(i)%"
    }
    /// 百分数（已是 0–100）的可空版本：nil 显示「—」。
    static func pct(_ v: Double?) -> String { v.map { pct($0) } ?? "—" }
    /// 比值（0–1）→ 百分数，见 Ratio.pctText。
    static func ratioPct(_ r: Double?, digits: Int = 1) -> String { Ratio.pctText(r, digits: digits) }
    static func integer(_ v: Int) -> String {
        v.formatted(.number.locale(Locale(identifier: "zh_CN")).grouping(.automatic))
    }
    static func signed(_ v: Int) -> String { (v > 0 ? "+" : "") + integer(v) }

    static func decimal(_ v: Double?, digits: Int = 1) -> String {
        guard let v, v.isFinite else { return "—" }
        return v.formatted(.number.locale(Locale(identifier: "zh_CN")).grouping(.automatic)
            .precision(.fractionLength(max(0, digits))))
    }

    /// 元转万元（缺失返回 "—"）
    static func wanFromYuan(_ yuan: Double?, digits: Int = 1) -> String {
        guard let yuan, yuan.isFinite else { return "—" }
        return decimal(yuan / 10_000.0, digits: digits)
    }

    static func signedYuan(_ yuan: Double?) -> String {
        guard let yuan, yuan.isFinite else { return "—" }
        return signedMoney(yuan)
    }
}
