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
}

/// 后端统一响应封装 { code, data, message }
struct APIEnvelope<T: Decodable>: Decodable {
    let code: Int
    let data: T?
    let message: String?
    let error_type: String?
}
