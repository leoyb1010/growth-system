import Foundation

/// 动态请求体的取值类型。
///
/// 取代原来的 `AnyCodable`（内部是 `let value: Any`），它有两个问题：
///   1. `Any` 不是 `Sendable`，跨 await 传递在严格并发下不成立；
///   2. 它的 `switch` 只认 Int/Double/Bool/String，其余一律走 `default: encodeNil()` ——
///      也就是说传数组或字典会**静默变成 null** 发出去，服务端只会报「缺少参数」，
///      从现场根本看不出是客户端把值吃了。
///
/// 换成封闭枚举后，不支持的类型是编译错误而不是线上错数据。
enum JSONValue: Codable, Sendable, Equatable {
    case string(String)
    case int(Int)
    case double(Double)
    case bool(Bool)
    case null
    case array([JSONValue])
    case object([String: JSONValue])

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let v): try c.encode(v)
        case .int(let v):    try c.encode(v)
        case .double(let v): try c.encode(v)
        case .bool(let v):   try c.encode(v)
        case .null:          try c.encodeNil()
        case .array(let v):  try c.encode(v)
        case .object(let v): try c.encode(v)
        }
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null; return }
        if let v = try? c.decode(Bool.self)   { self = .bool(v); return }
        if let v = try? c.decode(Int.self)    { self = .int(v); return }
        if let v = try? c.decode(Double.self) { self = .double(v); return }
        if let v = try? c.decode(String.self) { self = .string(v); return }
        if let v = try? c.decode([JSONValue].self) { self = .array(v); return }
        if let v = try? c.decode([String: JSONValue].self) { self = .object(v); return }
        throw DecodingError.dataCorruptedError(in: c, debugDescription: "无法识别的 JSON 值")
    }
}

// 变量取值：重载 init，调用点写法与原来的 AnyCodable(x) 一致，但类型是静态可查的。
// 传不支持的类型（数组/字典之外的任意对象）会**编译失败**，而不是像 AnyCodable 那样静默变 null。
extension JSONValue {
    init(_ v: String) { self = .string(v) }
    init(_ v: Int)    { self = .int(v) }
    init(_ v: Double) { self = .double(v) }
    init(_ v: Bool)   { self = .bool(v) }
    init(_ v: [JSONValue]) { self = .array(v) }
    init(_ v: [String: JSONValue]) { self = .object(v) }
}

// 字面量支持：调用点可以直接写 `["status": "done", "progress_pct": 60]`
extension JSONValue: ExpressibleByStringLiteral {
    init(stringLiteral value: String) { self = .string(value) }
}
extension JSONValue: ExpressibleByIntegerLiteral {
    init(integerLiteral value: Int) { self = .int(value) }
}
extension JSONValue: ExpressibleByFloatLiteral {
    init(floatLiteral value: Double) { self = .double(value) }
}
extension JSONValue: ExpressibleByBooleanLiteral {
    init(booleanLiteral value: Bool) { self = .bool(value) }
}
extension JSONValue: ExpressibleByNilLiteral {
    init(nilLiteral: ()) { self = .null }
}
