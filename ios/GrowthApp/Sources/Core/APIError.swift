import Foundation

/// 后端统一错误，附带可选 error_type（如 PASSWORD_CHANGE_REQUIRED）。
struct APIError: Error, LocalizedError {
    let code: Int
    let message: String
    let httpStatus: Int
    let errorType: String?

    var errorDescription: String? { message }

    var isUnauthorized: Bool { httpStatus == 401 }
    var requiresPasswordChange: Bool { errorType == "PASSWORD_CHANGE_REQUIRED" }

    /// 传输层失败（断网 / 超时 / DNS / 服务不可达）：没拿到任何 HTTP 响应。
    /// 与「服务端明确拒绝」区分开——前者不能当作登录失效。
    var isNetworkFailure: Bool { code == Self.networkCode && httpStatus == -1 }

    private static let networkCode = -1

    static func network(_ underlying: Error) -> APIError {
        APIError(code: networkCode, message: underlying.localizedDescription, httpStatus: -1, errorType: nil)
    }
    static let decoding = APIError(code: -2, message: "数据解析失败", httpStatus: -1, errorType: nil)

    /// 客户端本地校验失败，请求根本没发出去。
    /// 用于让 `StatusButton` 这类靠 throw 判定成败的组件收到失败信号。
    static func local(_ message: String) -> APIError {
        APIError(code: -3, message: message, httpStatus: -1, errorType: nil)
    }
}

extension Error {
    /// 要展示给用户的错误文案；**取消返回 nil**（调用方据此不展示任何错误）。
    ///
    /// SwiftUI 的 `.task` 会在视图消失时取消请求，这不是故障。此前所有 VM 都写
    /// `catch let err { error = err.localizedDescription }`，于是切走再切回会看到
    /// 一屏「已取消」错误页。用这个属性统一收口，顺带消掉 16 处重复的 catch 对。
    var userFacingMessage: String? {
        if self is CancellationError { return nil }
        if let u = self as? URLError, u.code == .cancelled { return nil }
        if let api = self as? APIError { return api.message }
        return localizedDescription
    }
}

/// 后端统一响应封装 { code, data, message }
struct APIEnvelope<T: Decodable>: Decodable {
    let code: Int
    let data: T?
    let message: String?
    let error_type: String?
}
