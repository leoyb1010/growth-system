import Foundation

/// 后端统一错误，附带可选 error_type（如 PASSWORD_CHANGE_REQUIRED）。
struct APIError: Error, LocalizedError {
    let code: Int
    let message: String
    let httpStatus: Int
    let errorType: String?
    let existing: JSONValue?

    init(code: Int, message: String, httpStatus: Int, errorType: String?, existing: JSONValue? = nil) {
        self.code = code
        self.message = message
        self.httpStatus = httpStatus
        self.errorType = errorType
        self.existing = existing
    }

    var isConflict: Bool { httpStatus == 409 || code == 409 }

    var errorDescription: String? { message }

    var isUnauthorized: Bool { httpStatus == 401 }
    var isRefreshAuthFailure: Bool { errorType == "refresh_auth_failed" }
    var requiresPasswordChange: Bool { errorType == "PASSWORD_CHANGE_REQUIRED" }

    /// 传输层失败（断网 / 超时 / DNS / 服务不可达）或刷新期瞬时 5xx：不视作登录失效。
    var isNetworkFailure: Bool { (code == Self.networkCode && httpStatus == -1) || errorType == "transient_server" }

    private static let networkCode = -1

    static func network(_ underlying: Error) -> APIError {
        let message: String
        if let error = underlying as? URLError {
            switch error.code {
            case .timedOut: message = "请求超时，请稍后重试"
            case .notConnectedToInternet, .networkConnectionLost: message = "网络连接不可用，请检查网络后重试"
            case .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed: message = "暂时无法连接服务，请稍后重试"
            default: message = underlying.localizedDescription
            }
        } else { message = underlying.localizedDescription }
        return APIError(code: networkCode, message: message, httpStatus: -1, errorType: nil)
    }
    static let decoding = APIError(code: -2, message: "数据解析失败", httpStatus: -1, errorType: nil)

    /// 客户端本地校验失败，请求根本没发出去。
    /// 用于让 `StatusButton` 这类靠 throw 判定成败的组件收到失败信号。
    static func local(_ message: String) -> APIError {
        APIError(code: -3, message: message, httpStatus: -1, errorType: nil)
    }
}

extension Error {
    /// 权限被撤回或会话失效时，不得继续展示上次成功取得的数据。
    var invalidatesVisibleData: Bool {
        guard let api = self as? APIError else { return false }
        return [401, 403].contains(api.httpStatus) || [401, 403].contains(api.code)
    }
    /// 要展示给用户的错误文案；**取消返回 nil**（调用方据此不展示任何错误）。
    ///
    /// SwiftUI 的 `.task` 会在视图消失时取消请求，这不是故障。此前所有 VM 都写
    /// `catch let err { error = err.localizedDescription }`，于是切走再切回会看到
    /// 一屏「已取消」错误页。用这个属性统一收口，顺带消掉 16 处重复的 catch 对。
    var userFacingMessage: String? {
        if self is CancellationError { return nil }
        if let u = self as? URLError, u.code == .cancelled { return nil }
        if let api = self as? APIError {
            if api.httpStatus == 401 || api.code == 401 { return "登录状态已失效，请重新登录" }
            if api.httpStatus == 403 || api.code == 403 { return "当前账号无权执行此操作，请联系管理员" }
            if api.httpStatus >= 500 { return "服务暂时不可用，请稍后重试" }
            return api.message
        }
        return localizedDescription
    }
}

/// 后端统一响应封装 { code, data, message }
struct APIEnvelope<T: Decodable>: Decodable {
    let code: Int
    let data: T?
    let message: String?
    let error_type: String?
    let existing: JSONValue?
}
