import UIKit
import Observation
import UserNotifications

/// APNs 推送管理：申请授权 → 注册远程通知 → 拿到 device token 上报后端。
///
/// I-4（2026-10-17）：
/// - 默认工程**不带** aps-environment（免费个人账号签不了），注册必然失败——这不是故障，
///   设置页显示「推送未启用：原因」，而不是像以前一样只 print 一行谁也看不到；
/// - 付费账号开通后 `GROWTH_PUSH=1 xcodegen generate` 生成带 Push 能力的工程即可真实注册；
/// - 后端暂无「注册失败上报」接口（建议 POST /api/push/devices/error {message}），失败只记本地。
@MainActor
@Observable
final class PushManager: NSObject {
    static let shared = PushManager()

    enum Status: Equatable {
        case unknown
        case denied                    // 用户在系统里关了通知
        case registered                // 拿到 token 且已上报
        case uploadFailed(String)      // 拿到 token，上报后端失败
        case failed(String)            // APNs 注册失败（多半是没有 Push 能力 / 签名不带 aps-environment）
    }

    private(set) var status: Status = .unknown

    /// APNs token 落 UserDefaults：登出时必须能注销设备，否则该设备会继续收到
    /// 上一个账号的推送。只存在内存里的话，冷启动后未等到 APNs 回调就登出会漏注销。
    @ObservationIgnored private static let tokenKey = "growth.apnsDeviceToken"
    @ObservationIgnored private static let failureKey = "growth.apnsLastFailure"
    private var lastToken: String? {
        get { UserDefaults.standard.string(forKey: Self.tokenKey) }
        set {
            if let newValue { UserDefaults.standard.set(newValue, forKey: Self.tokenKey) }
            else { UserDefaults.standard.removeObject(forKey: Self.tokenKey) }
        }
    }

    override init() {
        super.init()
        if let last = UserDefaults.standard.string(forKey: Self.failureKey) { status = .failed(last) }
    }

    /// 设置页文案：nil = 已启用
    var disabledReason: String? {
        switch status {
        case .registered: return nil
        case .unknown: return "尚未注册（登录后自动申请）"
        case .denied: return "系统设置里已关闭本 App 的通知"
        case .uploadFailed(let m): return "设备上报失败：\(m)"
        case .failed(let m): return Self.explain(m)
        }
    }

    /// 把系统错误翻成人话。最常见的是没有 aps-environment（免费账号 / 未开 Push 能力）。
    nonisolated static func explain(_ raw: String) -> String {
        if raw.contains("aps-environment") || raw.lowercased().contains("entitlement") {
            return "当前安装包未开通推送能力（需付费开发者账号签名）"
        }
        if raw.lowercased().contains("simulator") { return "模拟器不支持远程推送" }
        return raw
    }

    /// 登录成功后调用：请求通知授权并注册远程通知。
    func requestAndRegister() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound]) { granted, _ in
            Task { @MainActor in
                guard granted else { PushManager.shared.status = .denied; return }
                UIApplication.shared.registerForRemoteNotifications()
            }
        }
    }

    /// AppDelegate 拿到 APNs token 时回调。
    func didRegister(deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        lastToken = hex
        UserDefaults.standard.removeObject(forKey: Self.failureKey)
        Task { await upload(hex) }
    }

    /// AppDelegate 注册失败回调：本地记录 + 设置页显示原因（后端没有上报接口，见文件头）
    func didFail(_ error: Error) {
        let message = error.localizedDescription
        UserDefaults.standard.set(message, forKey: Self.failureKey)
        status = .failed(message)
        #if DEBUG
        print("APNs 注册失败:", message)
        #endif
    }

    private func upload(_ token: String) async {
        #if DEBUG
        let env = "sandbox"
        #else
        let env = "production"
        #endif
        do {
            try await API.registerDevice(token: token, bundleId: Bundle.main.bundleIdentifier, env: env)
            status = .registered
        } catch {
            status = .uploadFailed(error.userFacingMessage ?? "网络异常")
        }
    }

    /// 登出时注销：成功才清除本地 lastToken；若网络/服务端失败则保留 lastToken 供下次登录前继续重试，避免设备绑死旧账号。
    func unregister() async {
        guard let t = lastToken else { return }
        do {
            try await API.unregisterDevice(token: t)
            lastToken = nil
            status = .unknown
        } catch {
            // 保留 lastToken，下次登录或重登时可继续尝试注销/改绑
            #if DEBUG
            print("APNs 注销失败（保留本地 token 待重试）:", error)
            #endif
        }
    }
}

/// SwiftUI App 的 UIKit 适配器：接收 APNs 注册回调 + 推送点击深链。
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication,
                     didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { @MainActor in PushManager.shared.didRegister(deviceToken: deviceToken) }
    }
    func application(_ application: UIApplication,
                     didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Task { @MainActor in PushManager.shared.didFail(error) }
    }

    /// 前台也展示横幅（此前前台收到推送无任何可见反馈）。
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound, .badge])
    }

    /// 点击推送 → 按 payload 的 link 深链到对应页面（与站内通知同一张路由表 DeepLink）；
    /// 没有可识别的 link 时退回站内通知中心。
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let target = DeepLink.fromPushPayload(response.notification.request.content.userInfo)
        Task { @MainActor in
            if let target { AppRouter.shared.open(target) } else { AppRouter.shared.openInbox = true }
        }
        completionHandler()
    }
}
