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
    @Environment(BackendVersionMonitor.self) private var backend
    @Environment(AppRouter.self) private var router
    @State private var reminderMgr = ReminderManager()
    @State private var tab: AppTab = .dashboard
    @State private var showNotificationInbox = false
    @State private var showNotifyOnboarding = false
    /// 通知 / 推送深链打开的原生页（以居中弹层呈现，关掉即回原处）
    @State private var presented: DeepLink?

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
        @Bindable var reminderMgr = reminderMgr
        VStack(spacing: 0) {
            if let text = backend.bannerText {
                TopNoticeBar(text: text)
            }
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
        }
        .environment(\.ability, session.ability)
        .onAppear {
            #if DEBUG
            if let t = DebugLaunch.tab.flatMap(AppTab.init(rawValue:)) { tab = t }
            #endif
            tab = permittedTabSelection(tab, visible: visibleTabs)
        }
        .onChange(of: visibleTabs) { _, tabs in tab = permittedTabSelection(tab, visible: tabs) }
        .task { if !SessionManager.quietLaunch { await reminderMgr.checkDaily() } }
        .sheet(isPresented: $reminderMgr.show) {
            if let r = reminderMgr.reminders {
                DailyReminderView(reminders: r, onClose: { reminderMgr.dismiss() })
            }
        }
        // 推送里没有可识别 link 时的退路：弹站内通知中心
        .onChange(of: router.openInbox) { _, open in
            guard open else { return }
            router.openInbox = false
            showNotificationInbox = true
        }
        // 站内通知 / 推送的 link → 原生页面（同一张路由表 DeepLink）
        .onChange(of: router.pending) { _, target in
            guard let target else { return }
            router.pending = nil
            Task { await route(target) }
        }
        .task {
            // 冷启动由推送拉起时，pending 在 MainTabView 出现前就已写好
            if let target = router.pending { router.pending = nil; await route(target) }
            if router.openInbox { router.openInbox = false; showNotificationInbox = true }
        }
        .sheet(isPresented: $showNotificationInbox) {
            NavigationStack { NotificationInboxView() }
        }
        .sheet(item: $presented) { target in
            NavigationStack { destination(target) }
                .environment(\.ability, session.ability)
        }
        // 通知录入引导（v1.38.0）：内部角色未录邮箱 → 每次启动弹偏好页,录入后条件不满足即不再弹。
        // 督导(supervisor)与 CPS 渠道账号豁免;用户下滑关闭 = 「稍后」,下次启动再提醒。
        .task { if !SessionManager.quietLaunch { await checkNotifyOnboarding() } }
        .sheet(isPresented: $showNotifyOnboarding) { NotificationPrefsView() }
    }

    /// 执行一次深链跳转。目标页没权限时不跳（不把人带进一屏 403）。
    private func route(_ target: DeepLink) async {
        // 已有弹层（通知中心等）先收起，再呈现目标，避免两个 sheet 叠加被系统丢弃
        // 子页面（今日更新、快速更新、项目详情、周报分享等）的弹层由它们自己持有：广播一次让它们收起（2026-10-17 审计）
        NotificationCenter.default.post(name: .growthDismissSheets, object: nil)
        if showNotificationInbox || presented != nil || showNotifyOnboarding || reminderMgr.show {
            showNotificationInbox = false; presented = nil; showNotifyOnboarding = false; reminderMgr.show = false
            try? await Task.sleep(nanoseconds: 450_000_000)
        }
        let ab = session.ability
        switch target {
        case .dashboard:
            if visibleTabs.contains(.dashboard) { tab = .dashboard }
        case .projects:
            if visibleTabs.contains(.projects) { tab = .projects }
        case .cps:
            if ab.can(.cpsRead) { router.businessSegment = "cps"; tab = .business }
        case .forecast:
            if ab.can(.dashboardRead) { presented = target }
        case .project, .today:
            if ab.can(.projectRead) { presented = target }
        case .weeklyReports:
            if ab.can(.weeklyReportRead) { presented = target }
        case .actionItems:
            if ab.can(.actionItemRead) { presented = target }
        case .notifications:
            showNotificationInbox = true
        }
    }

    @ViewBuilder
    private func destination(_ target: DeepLink) -> some View {
        switch target {
        case .forecast: DashboardForecastView().closeButton { presented = nil }
        case .project(let id): ProjectDetailView(projectId: id).closeButton { presented = nil }
        case .today: TodayView()
        case .weeklyReports: WeeklyReportView().closeButton { presented = nil }
        case .actionItems: ActionItemsView().closeButton { presented = nil }
        default: EmptyView()
        }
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

private struct CloseButton: ViewModifier {
    let action: () -> Void
    func body(content: Content) -> some View {
        content.toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("关闭", action: action) }
        }
    }
}
extension View {
    /// 深链弹层里的页面补一个「关闭」
    func closeButton(_ action: @escaping () -> Void) -> some View { modifier(CloseButton(action: action)) }
}


extension Notification.Name {
    /// 深链跳转前广播：各页面收起自己持有的弹层，避免目标页被盖在弹层下面或被系统丢弃
    static let growthDismissSheets = Notification.Name("growth.dismissSheets")
}
