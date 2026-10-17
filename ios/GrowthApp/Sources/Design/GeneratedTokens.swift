// GeneratedTokens.swift —— 由 node scripts/export-tokens.js 生成，勿手改。
// 源：frontend/src/theme/tokens.js（颜色 LIGHT / DARK）+ frontend/src/index.css :root（圆角 / 字阶 / 间距 / 动效）。
// 命名按 DTCG 路径：color.up → GeneratedTokens.Colors.up，font.size.4 → GeneratedTokens.FontSize.s4，
// radius.control → GeneratedTokens.Radius.control，duration.fast → GeneratedTokens.Duration.fast。
// 只提供数据，不替换 Theme.swift 的现有用法；是否、何时接入由 iOS 侧决定。
// 未导出（不是单色值）：shadow-raise、shadow-float、card、vig。
import SwiftUI

enum GeneratedTokens {
    /// 单个 sRGB 颜色（$type: color）
    struct RGBA: Equatable {
        let hex: UInt32
        let alpha: Double
        init(hex: UInt32, alpha: Double) { self.hex = hex; self.alpha = alpha }
        var red: Double { Double((hex >> 16) & 0xFF) / 255 }
        var green: Double { Double((hex >> 8) & 0xFF) / 255 }
        var blue: Double { Double(hex & 0xFF) / 255 }
        var color: SwiftUI.Color { SwiftUI.Color(.sRGB, red: red, green: green, blue: blue, opacity: alpha) }
    }

    /// 浅色 / 深色一对（Web 的 LIGHT / DARK 同键）
    struct ColorPair: Equatable {
        let light: RGBA
        let dark: RGBA
    }

    // MARK: color.*（语义：红 up = 达成，绿 down = 风险，墨 accent = 交互；图形色不当文字色）
    enum Colors {
        /// color.bg
        static let bg = ColorPair(light: .init(hex: 0xF2F3F4, alpha: 1), dark: .init(hex: 0x0D0E10, alpha: 1))
        /// color.panel
        static let panel = ColorPair(light: .init(hex: 0xFFFFFF, alpha: 1), dark: .init(hex: 0x14161A, alpha: 1))
        /// color.sunk
        static let sunk = ColorPair(light: .init(hex: 0xE9EAEC, alpha: 1), dark: .init(hex: 0x1E2126, alpha: 1))
        /// color.line
        static let line = ColorPair(light: .init(hex: 0xE1E3E6, alpha: 1), dark: .init(hex: 0x282C33, alpha: 1))
        /// color.ink
        static let ink = ColorPair(light: .init(hex: 0x1D2024, alpha: 1), dark: .init(hex: 0xE9EAEC, alpha: 1))
        /// color.dim
        static let dim = ColorPair(light: .init(hex: 0x4A4F55, alpha: 1), dark: .init(hex: 0xA0A6AD, alpha: 1))
        /// color.faint
        static let faint = ColorPair(light: .init(hex: 0x64696F, alpha: 1), dark: .init(hex: 0x848A91, alpha: 1))
        /// color.up
        static let up = ColorPair(light: .init(hex: 0xB32619, alpha: 1), dark: .init(hex: 0xE26052, alpha: 1))
        /// color.upSoft
        static let upSoft = ColorPair(light: .init(hex: 0xD2695A, alpha: 1), dark: .init(hex: 0xE27B6C, alpha: 1))
        /// color.upWash
        static let upWash = ColorPair(light: .init(hex: 0xB32619, alpha: 0.16), dark: .init(hex: 0xDE4C3C, alpha: 0.2))
        /// color.down
        static let down = ColorPair(light: .init(hex: 0x1B6F49, alpha: 1), dark: .init(hex: 0x3E9C72, alpha: 1))
        /// color.downSoft
        static let downSoft = ColorPair(light: .init(hex: 0x4E9E76, alpha: 1), dark: .init(hex: 0x5DB48D, alpha: 1))
        /// color.upSoftText
        static let upSoftText = ColorPair(light: .init(hex: 0xA25146, alpha: 1), dark: .init(hex: 0xE27B6C, alpha: 1))
        /// color.downSoftText
        static let downSoftText = ColorPair(light: .init(hex: 0x397356, alpha: 1), dark: .init(hex: 0x5DB48D, alpha: 1))
        /// color.downWash
        static let downWash = ColorPair(light: .init(hex: 0x1B6F49, alpha: 0.14), dark: .init(hex: 0x3E9C72, alpha: 0.18))
        /// color.graphite
        static let graphite = ColorPair(light: .init(hex: 0x3A4048, alpha: 1), dark: .init(hex: 0x9AA1A9, alpha: 1))
        /// color.mute
        static let mute = ColorPair(light: .init(hex: 0xC3C7CB, alpha: 1), dark: .init(hex: 0x343A42, alpha: 1))
        /// color.hover
        static let hover = ColorPair(light: .init(hex: 0xECEDEF, alpha: 1), dark: .init(hex: 0x1A1E23, alpha: 1))
        /// color.sel
        static let sel = ColorPair(light: .init(hex: 0xE7E9EB, alpha: 1), dark: .init(hex: 0x1C2027, alpha: 1))
        /// color.surface1
        static let surface1 = ColorPair(light: .init(hex: 0xF8F9FA, alpha: 1), dark: .init(hex: 0x181B20, alpha: 1))
        /// color.glass-bg
        static let glassBg = ColorPair(light: .init(hex: 0xFFFFFF, alpha: 0.62), dark: .init(hex: 0x14161A, alpha: 0.58))
        /// color.glass-hi
        static let glassHi = ColorPair(light: .init(hex: 0xFFFFFF, alpha: 0.75), dark: .init(hex: 0xFFFFFF, alpha: 0.08))
        /// color.accent
        static let accent = ColorPair(light: .init(hex: 0x2A2E35, alpha: 1), dark: .init(hex: 0xD5D9DE, alpha: 1))
        /// color.accent-hover
        static let accentHover = ColorPair(light: .init(hex: 0x3A4048, alpha: 1), dark: .init(hex: 0xE6E9ED, alpha: 1))
        /// color.accent-fg
        static let accentFg = ColorPair(light: .init(hex: 0xFFFFFF, alpha: 1), dark: .init(hex: 0x15171A, alpha: 1))
        /// color.tint-overlay
        static let tintOverlay = ColorPair(light: .init(hex: 0xFFFFFF, alpha: 0.86), dark: .init(hex: 0x14161A, alpha: 0.78))
        /// color.up-900
        static let up900 = ColorPair(light: .init(hex: 0x7A1A10, alpha: 1), dark: .init(hex: 0xF0A196, alpha: 1))
        /// color.up-700
        static let up700 = ColorPair(light: .init(hex: 0xB32619, alpha: 1), dark: .init(hex: 0xDE4C3C, alpha: 1))
        /// color.up-500
        static let up500 = ColorPair(light: .init(hex: 0xD2695A, alpha: 1), dark: .init(hex: 0xE27B6C, alpha: 1))
        /// color.up-300
        static let up300 = ColorPair(light: .init(hex: 0xE8A79D, alpha: 1), dark: .init(hex: 0x8A2E22, alpha: 1))
        /// color.up-100
        static let up100 = ColorPair(light: .init(hex: 0xF6E1DD, alpha: 1), dark: .init(hex: 0x3A1712, alpha: 1))
        /// color.down-900
        static let down900 = ColorPair(light: .init(hex: 0x0F4A30, alpha: 1), dark: .init(hex: 0x9FD9BC, alpha: 1))
        /// color.down-700
        static let down700 = ColorPair(light: .init(hex: 0x1B6F49, alpha: 1), dark: .init(hex: 0x3E9C72, alpha: 1))
        /// color.down-500
        static let down500 = ColorPair(light: .init(hex: 0x4E9E76, alpha: 1), dark: .init(hex: 0x5DB48D, alpha: 1))
        /// color.down-300
        static let down300 = ColorPair(light: .init(hex: 0x9CCDB5, alpha: 1), dark: .init(hex: 0x245C42, alpha: 1))
        /// color.down-100
        static let down100 = ColorPair(light: .init(hex: 0xDDEEE5, alpha: 1), dark: .init(hex: 0x132A20, alpha: 1))
        /// color.railBg
        static let railBg = ColorPair(light: .init(hex: 0xF8F9FA, alpha: 1), dark: .init(hex: 0xFFFFFF, alpha: 0.025))
        /// color.accent-fg-soft
        static let accentFgSoft = ColorPair(light: .init(hex: 0xFFFFFF, alpha: 0.68), dark: .init(hex: 0x15171A, alpha: 0.68))
        /// color.accent-fg-track
        static let accentFgTrack = ColorPair(light: .init(hex: 0xFFFFFF, alpha: 0.22), dark: .init(hex: 0x15171A, alpha: 0.22))
    }

    // MARK: radius.*（$type: dimension，pt）
    enum Radius {
        /// radius.control
        static let control: CGFloat = 4
        /// radius.card
        static let card: CGFloat = 6
        /// radius.float
        static let float: CGFloat = 10
        /// radius.data
        static let data: CGFloat = 0
    }

    // MARK: font.size.*（$type: dimension，pt；手机端最小一档地板 12.5）
    enum FontSize {
        /// font.size.1
        static let s1: CGFloat = 30
        /// font.size.2
        static let s2: CGFloat = 22
        /// font.size.3
        static let s3: CGFloat = 17
        /// font.size.4
        static let s4: CGFloat = 14.5
        /// font.size.5
        static let s5: CGFloat = 13
        /// font.size.6
        static let s6: CGFloat = 11.5
        /// font.size.mobileFloor
        static let mobileFloor: CGFloat = 12.5
    }

    // MARK: space.*（$type: dimension，pt）
    enum Space {
        /// space.1
        static let s1: CGFloat = 4
        /// space.2
        static let s2: CGFloat = 8
        /// space.3
        static let s3: CGFloat = 12
        /// space.4
        static let s4: CGFloat = 16
        /// space.5
        static let s5: CGFloat = 24
        /// space.6
        static let s6: CGFloat = 32
        /// space.7
        static let s7: CGFloat = 48
    }

    // MARK: duration.*（$type: duration，秒）
    enum Duration {
        /// duration.fast
        static let fast: Double = 0.12
        /// duration.base
        static let base: Double = 0.2
        /// duration.slow
        static let slow: Double = 0.32
        /// duration.settle
        static let settle: Double = 0.48
        /// duration.undo
        static let undo: Double = 8
    }

    // MARK: easing.standard（$type: cubicBezier；全站唯一缓动，无过冲）
    enum Easing {
        static let x1: Double = 0.22
        static let y1: Double = 0.61
        static let x2: Double = 0.36
        static let y2: Double = 1
        static func animation(duration: Double) -> Animation {
            .timingCurve(x1, y1, x2, y2, duration: duration)
        }
    }
}
