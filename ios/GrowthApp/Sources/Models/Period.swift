import Foundation

/// 经营期间（年 + 季度）。与后端 utils/reportingPeriod.js、Web 期间选择同参数：
/// `mode=quarter|year`、`year=YYYY`、`quarter=Q1..Q4`。
struct ReportingPeriod: Equatable, Hashable {
    var year: Int
    var quarter: String
    /// "quarter"（单季）或 "year"（全年累计）
    var mode: String = "quarter"

    static func current(now: Date = Date(), calendar: Calendar = .current) -> ReportingPeriod {
        let m = calendar.component(.month, from: now)
        return ReportingPeriod(year: calendar.component(.year, from: now), quarter: "Q\((m - 1) / 3 + 1)")
    }

    var isYear: Bool { mode == "year" }

    /// 请求参数（与 Web `/dashboard?mode=&year=&quarter=` 一致）
    var query: [String: String] { ["mode": mode, "year": String(year), "quarter": quarter] }

    /// 简短标签：「2026 全年」/「2026 Q4」
    var label: String { isYear ? "\(year) 全年" : "\(year) \(quarter)" }

    /// 可选年份：从 2025 起到今年（系统 2025 年上线，更早没有数据）。
    static func selectableYears(now: Date = Date(), calendar: Calendar = .current) -> [Int] {
        let y = calendar.component(.year, from: now)
        return Array(Swift.min(2025, y)...y).reversed()
    }
}
