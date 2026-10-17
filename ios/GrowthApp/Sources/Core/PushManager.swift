import UIKit
import Observation
import UserNotifications

/// APNs 推送管理：申请授权 → 注册远程通知 → 拿到 device token 上报后端。
/// 需在 Xcode「Signing & Capabilities」启用 Push Notifications 能力（账号相关，由你操作）。
@MainActor
@Observable
final class PushManager: NSObject {
    static let shared = PushManager()

    /// APNs token 落 UserDefaults：登出时必须能注销设备，否则该设备会继续收到
    /// 上一个账号的推送。只存在内存里的话，冷启动后未等到 APNs 回调就登出会漏注销。
    private static let tokenKey = "growth.apnsDeviceToken"
    private var lastToken: String? {
        get { UserDefaults.standard.string(forKey: Self.tokenKey) }
        set {
            if let newValue { UserDefaults.standard.set(newValue, forKey: Self.tokenKey) }
            else { UserDefaults.standard.removeObject(forKey: Self.tokenKey) }
        }
    }

    /// 登录成功后调用：请求通知授权并注册远程通知。
    func requestAndRegister() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound]) { granted, _ in
            guard granted else { return }
            DispatchQueue.main.async { UIApplication.shared.registerForRemoteNotifications() }
        }
    }

    /// AppDelegate 拿到 APNs token 时回调。
    func didRegister(deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        lastToken = hex
        Task { await upload(hex) }
    }

    private func upload(_ token: String) async {
        #if DEBUG
        let env = "sandbox"
        #else
        let env = "production"
        #endif
        try? await API.registerDevice(token: token, bundleId: Bundle.main.bundleIdentifier, env: env)
    }

    /// 登出时注销（best-effort）。
    func unregister() async {
        guard let t = lastToken else { return }
        try? await API.unregisterDevice(token: t)
        lastToken = nil
    }
}

extension Notification.Name {
    /// 用户点了系统推送横幅 → 打开站内通知中心（MainTabView 监听并弹 sheet）
    static let growthOpenNotificationInbox = Notification.Name("growthOpenNotificationInbox")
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
        print("APNs 注册失败:", error.localizedDescription)
    }

    /// 前台也展示横幅（此前前台收到推送无任何可见反馈）。
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound, .badge])
    }

    /// 点击推送 → 进入站内通知中心（业务详情统一在通知中心内二跳，避免为每种 type 维护路由表）。
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        NotificationCenter.default.post(name: .growthOpenNotificationInbox, object: nil)
        completionHandler()
    }
}
