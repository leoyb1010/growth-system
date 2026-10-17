import Foundation

/// 全局配置。baseURL 指向线上 Cloudflare 隧道域名；可在「我的→设置」里切换以便联调。
enum AppConfig {
    /// 默认线上 API 根地址（Cloudflare 隧道，HTTPS 满足 ATS）。
    /// 联调其它环境请在 App「我的 → 服务器设置」里切换，不要改这里。
    static let defaultBaseURL = "https://growth.leoyuan.top"

    /// 当前生效的 baseURL（可被用户在设置里覆盖，存 UserDefaults）。
    #if DEBUG
    /// 仅 Debug：隔离验收的启动参数只在本次进程内覆盖地址，不写 UserDefaults（2026-10-17 审计：
    /// 写进去后之后不带参数的 Debug 启动仍连本机隔离后端，还可能把钥匙串里的生产令牌发过去）
    nonisolated(unsafe) static var debugOverrideBaseURL: String?
    #endif

    static var baseURL: String {
        get {
            #if DEBUG
            if let o = debugOverrideBaseURL { return o }
            #endif
            return UserDefaults.standard.string(forKey: "api_base_url") ?? defaultBaseURL
        }
        set { UserDefaults.standard.set(newValue, forKey: "api_base_url") }
    }

    /// API 前缀。后端所有业务接口都在 /api 下。
    static var apiRoot: String { baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/api" }

    static let accessTokenKey = "growth.accessToken"
    static let refreshTokenKey = "growth.refreshToken"
}
