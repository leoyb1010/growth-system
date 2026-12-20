import SwiftUI

@main
struct GrowthSystemApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var session: SessionManager
    init() {
        #if DEBUG
        DebugLaunch.applyBaseURL()
        #endif
        _session = State(initialValue: SessionManager())
    }
    @State private var backend = BackendVersionMonitor()
    @State private var router = AppRouter.shared
    @AppStorage("appearance") private var appearance = "system"

    var body: some Scene {
        WindowGroup {
            RootView()
                .trackAdaptiveTier()
                .environment(session)
                .environment(backend)
                .environment(router)
                .task { await session.bootstrap() }
                .task { await backend.check() }
                .tint(Theme.primary)
                .preferredColorScheme(colorScheme)
        }
    }

    private var colorScheme: ColorScheme? {
        switch appearance { case "light": return .light; case "dark": return .dark; default: return nil }
    }
}

struct RootView: View {
    @Environment(SessionManager.self) private var session
    @State private var showWhatsNew = false
    var body: some View {
        Group {
        switch session.state {
        case .loading:
            VStack(spacing: 16) {
                ProgressView()
                Text("增长系统").font(.headline).foregroundStyle(Theme.textSecondary)
            }
        case .loggedOut:
            LoginView()
        case .offline:
            OfflineRetryView()
        case .needsPasswordChange:
            ChangePasswordView(forced: true)
        case .loggedIn:
            MainTabView()
                .task {
                    if GrowthWhatsNew.shouldPresent() {
                        try? await Task.sleep(for: .milliseconds(500))
                        showWhatsNew = true
                    }
                }
        }
        }
        .sheet(isPresented: $showWhatsNew, onDismiss: { GrowthWhatsNew.markSeen() }) {
            GrowthWhatsNewSheet(note: GrowthWhatsNew.current)
        }
    }
}

/// 连不上服务时的可重试页面。登录态仍在（令牌未失效），恢复网络后重试即可回到原会话，
/// 不需要重新登录。也提供退出入口，便于换账号或切服务器。
struct OfflineRetryView: View {
    @Environment(SessionManager.self) private var session
    @State private var retrying = false
    @State private var showSettings = false

    var body: some View {
        VStack(spacing: 18) {
            Image(systemName: "wifi.exclamationmark")
                .font(.largeTitle.weight(.light))
                .accessibilityHidden(true)
                .foregroundStyle(Theme.warning)
            Text("连不上服务器").font(.headline)
            Text("网络异常或服务暂时不可达。\n登录状态仍保留，恢复后重试即可。")
                .font(.subheadline).foregroundStyle(Theme.textSecondary)
                .multilineTextAlignment(.center)

            Button {
                retrying = true
                Task { await session.bootstrap(); retrying = false }
            } label: {
                HStack(spacing: 8) {
                    if retrying { ProgressView().tint(.white) }
                    Text(retrying ? "重试中…" : "重试")
                }
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .disabled(retrying)

            HStack(spacing: 16) {
                Button("服务器设置") { showSettings = true }
                Button("退出登录") { Task { await session.logout() } }
                    .tint(Theme.accent)   // 交互色一律墨色：绿在本系统是「落后/风险」，不是「退出」
            }
            .font(.footnote)
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bgLayout)
        .sheet(isPresented: $showSettings) { ServerSettingsView() }
    }
}
