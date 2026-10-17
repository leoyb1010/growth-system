import Foundation

#if DEBUG
/// 仅 Debug 构建：隔离验收 / 截图用的启动参数（Release 包里这段代码不存在）。
///
///   SIMCTL_CHILD_GROWTH_DEBUG_BASE_URL=http://127.0.0.1:58993 \
///   SIMCTL_CHILD_GROWTH_DEBUG_LOGIN_USER=<测试账号> SIMCTL_CHILD_GROWTH_DEBUG_LOGIN_PASS=<测试密码> \
///   SIMCTL_CHILD_GROWTH_DEBUG_OPEN=/forecast xcrun simctl launch <udid> com.growthsystem.app
///
/// 只用于连本机隔离后端；绝不要把生产地址或真实账号传进来。
enum DebugLaunch {
    private static var env: [String: String] { ProcessInfo.processInfo.environment }
    static var baseURL: String? { env["GROWTH_DEBUG_BASE_URL"].flatMap { $0.isEmpty ? nil : $0 } }
    static var login: (String, String)? {
        guard let u = env["GROWTH_DEBUG_LOGIN_USER"], let p = env["GROWTH_DEBUG_LOGIN_PASS"], !u.isEmpty, !p.isEmpty else { return nil }
        return (u, p)
    }
    static var openLink: String? { env["GROWTH_DEBUG_OPEN"] }
    static var tab: String? { env["GROWTH_DEBUG_TAB"] }
    /// 截图用：不弹通知授权、每日提醒、邮箱引导（这些系统/业务弹层会盖住要看的页面）
    static var quiet: Bool { env["GROWTH_DEBUG_QUIET"] == "1" }

    /// App 启动最早期调用：切服务器地址（在任何请求之前）
    static func applyBaseURL() {
        if let url = baseURL { AppConfig.debugOverrideBaseURL = url }
    }
}
#endif
