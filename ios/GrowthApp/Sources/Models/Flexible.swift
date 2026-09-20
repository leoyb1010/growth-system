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
