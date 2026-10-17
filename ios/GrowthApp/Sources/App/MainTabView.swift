import SwiftUI

/// 底部主 Tab。`requires` 为空表示无条件可见。
///
/// 此前无论什么角色都渲染全部 5 个 Tab，于是：
///   · dept_staff / dept_manager 点「业务」必然 403（它们没有 cps.read / aso.read）；
///   · cps_* / aso_* 角色进来就是 3 个 Tab 的错误页。
/// 现按后端权限表决定可见集合。
enum AppTab: String, CaseIterable, Identifiable {
    case dashboard, projects, metrics, business, profile
    var id: String { rawValue }

    var title: String {
        switch self {
        case .dashboard: return "总览"
        case .projects:  return "项目"
        case .metrics:   return "指标"
        case .business:  return "业务"
        case .profile:   return "我的"
        }
    }

    var icon: String {
        switch self {
        case .dashboard: return "square.grid.2x2.fill"
        case .projects:  return "folder.fill"
        case .metrics:   return "chart.bar.xaxis"
        case .business:  return "bolt.horizontal.fill"
        case .profile:   return "person.crop.circle.fill"
        }
    }

    /// 任一命中即可见。「业务」Tab 内部的 ASO / CPS 两段再各自二级门控。
    /// `.profile` 无要求是有意为之：保证任何角色都至少有一个 Tab，杜绝空 TabBar。
    var requires: [Perm] {
        switch self {
        case .dashboard: return [.dashboardRead]
        case .projects:  return [.projectRead]
        case .metrics:   return [.kpiRead, .performanceRead]
        case .business:  return [.cpsRead, .asoRead]
        case .profile:   return []
        }
    }
}

func permittedTabSelection(_ current: AppTab, visible: [AppTab]) -> AppTab {
    visible.contains(current) ? current : (visible.first ?? .profile)
}

/// iPad 上把主导航升级成「可切换侧栏」。
///
/// `.tabViewStyle(.sidebarAdaptable)` 是 iOS 18 API，用 `#available` 运行时门控：
/// iPadOS 16/17 与 iPhone 落回现有 TabView，行为一字不变，**不需要第二套导航代码**
/// （手搓 NavigationSplitView 要 5h，还会在进出分屏时重建视图树、丢掉 tab 内的导航状态）。
///
/// 已用探针 App 在 iPad Pro 13"/iPadOS 26 上实测：对旧式 `.tabItem` 内容同样生效，
/// 5 个 tab 正确出现在顶部悬浮 pill 里，左端多一个侧栏展开按钮——**展开与否由用户自己决定**，
/// 比强制侧栏更稳妥。iPhone 上 sidebarAdaptable 按 Apple 定义就退化成普通 tab bar。
private struct SidebarAdaptableStyle: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content.tabViewStyle(.sidebarAdaptable)
        } else {
            content
        }
    }
}

struct MainTabView: View {
    @Environment(SessionManager.self) private var session
    @State private var reminderMgr = ReminderManager()
    @State private var tab: AppTab = .dashboard
    @State private var showNotificationInbox = false
    @State private var showNotifyOnboarding = false

    init() {
        // TabBar 外观：毛玻璃 + 选中主色。
        // 只对 iPhone 有效——iPadOS 18 起 TabView 渲染成顶部悬浮 pill，没有 UITabBar，
        // 这段在 iPad 上不起作用（留着不碍事，删了 iPhone 会掉观感）。
        let appearance = UITabBarAppearance()
        appearance.configureWithDefaultBackground()
        UITabBar.appearance().scrollEdgeAppearance = appearance
    }

    private var visibleTabs: [AppTab] {
        AppTab.allCases.filter { $0.requires.isEmpty || session.ability.canAny($0.requires) }
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            // selection 之前是缺的，于是下面那些 .tag(tab) 全是死代码，还带来一个真 bug：
            // visibleTabs 因 session.ability 变化重算时，选中项会复位到第一个 tab。
            TabView(selection: $tab) {
                ForEach(visibleTabs) { t in
                    view(for: t)
                        .tabItem { Label(t.title, systemImage: t.icon) }
                        .tag(t)
                }
            }
            .tint(Theme.primary)
            .modifier(SidebarAdaptableStyle())

            // 全局悬浮 AI（覆盖在 Tab 之上）。
            // 所有 /ai/* 路由要 ai.use，渠道账号没有——对它显示这个球只会点出 403。
            Gated([.aiUse]) {
                FloatingAIOverlay().allowsHitTesting(true)
            }
        }
        .environment(\.ability, session.ability)
        .onAppear { tab = permittedTabSelection(tab, visible: visibleTabs) }
        .onChange(of: visibleTabs) { _, tabs in tab = permittedTabSelection(tab, visible: tabs) }
        .task { await reminderMgr.checkDaily() }
        .sheet(isPresented: $reminderMgr.show) {
            if let r = reminderMgr.reminders {
                DailyReminderView(reminders: r, onClose: { reminderMgr.dismiss() })
            }
        }
        // 点击系统推送横幅 → 弹站内通知中心（AppDelegate 深链转发）
        .onReceive(NotificationCenter.default.publisher(for: .growthOpenNotificationInbox)) { _ in
            showNotificationInbox = true
        }
        .sheet(isPresented: $showNotificationInbox) {
            NavigationStack { NotificationInboxView() }
        }
        // 通知录入引导（v1.38.0）：内部角色未录邮箱 → 每次启动弹偏好页,录入后条件不满足即不再弹。
        // 督导(supervisor)与 CPS 渠道账号豁免;用户下滑关闭 = 「稍后」,下次启动再提醒。
        .task { await checkNotifyOnboarding() }
        .sheet(isPresented: $showNotifyOnboarding) { NotificationPrefsView() }
    }

    private func checkNotifyOnboarding() async {
        guard let u = session.user else { return }
        let exempt = ["supervisor", "cps_channel_user"]
        if exempt.contains(u.role) || u.cps_role == "channel_user" { return }
        guard let pref = try? await API.notificationPreference() else { return }
        if (pref.effectiveEmail ?? "").isEmpty {
            showNotifyOnboarding = true
        }
    }

    @ViewBuilder
    private func view(for tab: AppTab) -> some View {
        switch tab {
        case .dashboard: DashboardView()
        case .projects:  ProjectsView()
        case .metrics:   MetricsView()
        case .business:  BusinessView()
        case .profile:   ProfileView()
        }
    }
}
