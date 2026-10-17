import Foundation

/// 宽松数值：后端 DECIMAL 字段有时返回字符串，有时返回数字。统一解析为 Double。
@propertyWrapper
struct FlexibleDouble: Decodable {
    var wrappedValue: Double
    init(wrappedValue: Double) { self.wrappedValue = wrappedValue }
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let d = try? c.decode(Double.self) { wrappedValue = d }
        else if let s = try? c.decode(String.self), let d = Double(s) { wrappedValue = d }
        else if let i = try? c.decode(Int.self) { wrappedValue = Double(i) }
        else { wrappedValue = 0 }
    }
}

/// 宽松整数
@propertyWrapper
struct FlexibleInt: Decodable {
    var wrappedValue: Int
    init(wrappedValue: Int) { self.wrappedValue = wrappedValue }
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let i = try? c.decode(Int.self) { wrappedValue = i }
        else if let d = try? c.decode(Double.self) { wrappedValue = Int(d) }
        else if let s = try? c.decode(String.self), let i = Int(s) { wrappedValue = i }
        else { wrappedValue = 0 }
    }
}

extension KeyedDecodingContainer {
    /// New observation contracts: invalid or absent data remains unknown, never synthetic zero.
    func decodeFiniteDoubleOptional(_ key: Key) -> Double? {
        guard contains(key), (try? decodeNil(forKey: key)) != true else { return nil }
        if let value = try? decode(Double.self, forKey: key), value.isFinite { return value }
        if let text = try? decode(String.self, forKey: key), let value = Double(text), value.isFinite { return value }
        return nil
    }
    func decodeFlexDouble(_ key: Key) -> Double {
        ((try? decode(FlexibleDouble.self, forKey: key)) ?? FlexibleDouble(wrappedValue: 0)).wrappedValue
    }
    func decodeFlexInt(_ key: Key) -> Int {
        ((try? decode(FlexibleInt.self, forKey: key)) ?? FlexibleInt(wrappedValue: 0)).wrappedValue
    }

    /// 键缺失**或显式 null** → nil，都不是 0。
    /// 两种真实来源都要覆盖：
    ///   · 整键删除：CPS 金额对 cps_channel_viewer 走 maskAmounts 剥离；
    ///   · 显式 null：已完成季度的 p25/p75、target<=0 时的 attainment_pct。
    /// 必须先单独判 null —— FlexibleDouble 解不出数值时会兜 0，
    /// 直接走它会把 `"p25": null` 变成 0，于是置信区间下沿被画到坐标轴上。
    func decodeFlexDoubleOptional(_ key: Key) -> Double? {
        guard contains(key), (try? decodeNil(forKey: key)) != true else { return nil }
        guard let v = try? decode(FlexibleDouble.self, forKey: key) else { return nil }
        return v.wrappedValue
    }
}

/// 比值（0–1）→ 百分数文案。后端所有「率」类派生字段（CPS 退款率/客诉率、ASO 到榜率）都是比值，
/// iOS 曾直接当百分数显示，3.2% 读成「0.0%」。这里是唯一换算出口：nil / 非有限值一律「—」。
enum Ratio {
    static func pctText(_ ratio: Double?, digits: Int = 1) -> String {
        guard let ratio, ratio.isFinite else { return "—" }
        return String(format: "%.\(digits)f%%", ratio * 100)
    }
}

/// 逐行解码的数组：坏行丢弃并计数，不再因为一行字段异常让整列表静默变空。
/// （此前 `try? decode([T].self)` 只要一行失败，用户/审计/动作项整页就是空的。）
struct LossyArray<T: Decodable>: Decodable {
    let items: [T]
    let droppedCount: Int
    init(items: [T], droppedCount: Int = 0) { self.items = items; self.droppedCount = droppedCount }
    init(from decoder: Decoder) throws {
        var c = try decoder.unkeyedContainer()
        var out: [T] = []
        var dropped = 0
        while !c.isAtEnd {
            if let v = try? c.decode(T.self) { out.append(v) }
            else {
                // 跳过坏行：解成一个能吃下任何 JSON 的占位值，游标前进一格
                _ = try? c.decode(AnyDecodableSkip.self)
                dropped += 1
            }
        }
        items = out
        droppedCount = dropped
        if dropped > 0 { DecodeDiagnostics.recordDropped(String(describing: T.self), count: dropped) }
    }
}

/// 吞掉任意一个 JSON 值，用于 LossyArray 跳过坏行。
struct AnyDecodableSkip: Decodable { init(from decoder: Decoder) throws {} }

/// 解码诊断：坏行计数只进 debug 日志，不打扰用户。测试可读 `droppedTotal` 断言。
enum DecodeDiagnostics {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var _dropped: [String: Int] = [:]
    static func recordDropped(_ type: String, count: Int) {
        lock.lock(); _dropped[type, default: 0] += count; lock.unlock()
        #if DEBUG
        print("[decode] \(type): dropped \(count) malformed row(s)")
        #endif
    }
    static var droppedTotal: [String: Int] { lock.lock(); defer { lock.unlock() }; return _dropped }
}
