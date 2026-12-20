import SwiftUI

/// 底部主 Tab。`requires` 为空表示无条件可见。
///
/// 按后端权限表决定可见集合，杜绝无权角色点进一屏 403。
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

/// iOS 18+ 侧栏与主 Tab 共用的导航目标。
/// iPhone 底部仅展示主 5 Tab；iPad Pro 与 iPhone Duo 展开态侧栏直达协作模块。
private enum SidebarNavItem: Hashable {
    case main(AppTab)
    case today
    case weeklyReports
    case monthlyAchievement
    case actionItems
    case risks
    case insights
    case archives
    case notifications

    var activePageKey: String {
        switch self {
        case .main(let t): return t.rawValue
        case .today: return "today"
        case .weeklyReports: return "weekly-reports"
        case .monthlyAchievement: return "monthly-tasks"
        case .actionItems: return "action-items"
        case .risks: return "risks"
        case .insights: return "insights"
        case .archives: return "archives"
        case .notifications: return "notifications"
        }
    }
}

struct MainTabView: View {
    @Environment(SessionManager.self) private var session
    @Environment(BackendVersionMonitor.self) private var backend
    @Environment(AppRouter.self) private var router
    @State private var reminderMgr = ReminderManager()
    @State private var tab: AppTab = .dashboard
    @State private var sidebarSelection: SidebarNavItem = .main(.dashboard)
    @State private var showNotificationInbox = false
    @State private var showSearch = false
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.isCompactHeight) private var short
    @State private var aiObject: AIRequestObject?
    @State private var chat = AIChatVM()
    @State private var showChat = false
    @State private var sheetObject: AIRequestObject?
    @State private var showSheetChat = false
    @State private var priorPage: String?

    private var useSplitShell: Bool {
        if #available(iOS 18, *) { return !short && horizontalSizeClass == .regular }
        return false
    }
    @State private var reminderDestination: DeepLink?
    @State private var showNotifyOnboarding = false
    /// 通知 / 推送深链打开的原生页（以居中弹层呈现，关掉即回原处）
    @State private var presented: DeepLink?
    @State private var routeTask: Task<Void, Never>?
    @State private var presentationHost = PresentationHost()

    init() {
        let appearance = UITabBarAppearance()
        appearance.configureWithDefaultBackground()
        UITabBar.appearance().scrollEdgeAppearance = appearance
    }

    private var visibleTabs: [AppTab] {
        AppTab.allCases.filter { $0.requires.isEmpty || session.ability.canAny($0.requires) }
    }

    private var canViewInsights: Bool {
        session.ability.canViewInsights
    }

    var body: some View {
        @Bindable var reminderMgr = reminderMgr
        VStack(spacing: 0) {
            if let text = backend.bannerText {
                TopNoticeBar(text: text)
            }
            ZStack(alignment: .bottom) {
                tabShell
                    .tint(Theme.primary)
                    .onPreferenceChange(ActiveAIObjectKey.self) { aiObject = $0 }

                // 全局悬浮 AI（覆盖在 Tab 之上）。
                // 所有 /ai/* 路由要 ai.use，渠道账号没有——对它显示这个球只会点出 403。
                Gated([.aiUse]) {
                    FloatingAIOverlay(chat: chat, currentObject: presented == nil ? aiObject : sheetObject,
                                      hasBottomTabBar: !useSplitShell,
                                      usesToolbar: useSplitShell ? sidebarSelection == .main(.dashboard) : tab == .dashboard,
                                      open: $showChat)
                        .id(session.user?.id)
                        .allowsHitTesting(true)
                }
            }
        }
        .background {
            PresentationWindowReader(host: presentationHost).frame(width: 1, height: 1).allowsHitTesting(false)
            if session.ability.can(.searchUse) {
                Button("全局搜索") { showSearch = true }
                    .keyboardShortcut("k", modifiers: .command)
                    .frame(width: 0, height: 0).clipped().allowsHitTesting(false).accessibilityHidden(true)
            }
        }
        .environment(\.ability, session.ability)
        .onAppear {
            #if DEBUG
            if let t = DebugLaunch.tab.flatMap(AppTab.init(rawValue:)) { tab = t }
            #endif
            tab = permittedTabSelection(tab, visible: visibleTabs)
            sidebarSelection = .main(tab)
            router.activePage = tab.rawValue
        }
        .onChange(of: session.user?.id) { _, _ in
            showChat = false
            chat.clear()
            chat = AIChatVM()
            aiObject = nil
            sheetObject = nil
            showSheetChat = false
            presented = nil
        }
        .onChange(of: visibleTabs) { _, tabs in
            tab = permittedTabSelection(tab, visible: tabs)
            if case .main = sidebarSelection {
                sidebarSelection = .main(tab)
            }
        }
        .onChange(of: tab) { _, next in
            router.activePage = next.rawValue
            if sidebarSelection != .main(next) {
                sidebarSelection = .main(next)
            }
        }
        .onChange(of: sidebarSelection) { _, next in
            router.activePage = next.activePageKey
            if case .main(let t) = next, tab != t {
                tab = t
            }
        }
        .task {
            if !SessionManager.quietLaunch {
                await reminderMgr.checkDaily()
                // 冷启动时提醒请求可能晚于深链返回，不能再盖住目标页。
                if routeTask != nil { reminderMgr.show = false }
                await router.refreshUnreadCount()
            }
        }
        .sheet(isPresented: $showSearch) {
            GlobalSearchView().formSheet().environment(\.ability, session.ability)
        }
        .sheet(isPresented: $reminderMgr.show, onDismiss: {
            if let target = reminderDestination {
                reminderDestination = nil
                router.open(target)
            }
        }) {
            if let r = reminderMgr.reminders {
                DailyReminderView(reminders: r, onClose: { reminderMgr.dismiss() },
                                  onNavigate: { reminderDestination = $0 })
            }
        }
        .onChange(of: router.openInbox) { _, open in
            guard open else { return }
            router.openInbox = false
            scheduleRoute(.notifications)
        }
        .onChange(of: router.pending) { _, target in
            guard let target else { return }
            router.pending = nil
            scheduleRoute(target)
        }
        .task {
            if let target = router.pending { router.pending = nil; scheduleRoute(target) }
            if router.openInbox { router.openInbox = false; scheduleRoute(.notifications) }
        }
        .onDisappear { routeTask?.cancel() }
        .sheet(isPresented: $showNotificationInbox) {
            NavigationStack {
                NotificationInboxView().closeButton { showNotificationInbox = false }
            }
                .formSheet()
                .environment(\.ability, session.ability)
                .onDisappear { Task { await router.refreshUnreadCount() } }
        }
        .onChange(of: presented) { old, next in
            sheetObject = nil
            showSheetChat = false
            if let next {
                if old == nil { priorPage = router.activePage }
                router.activePage = next.pageKey
            } else if let priorPage {
                router.activePage = priorPage
                self.priorPage = nil
            }
        }
        .sheet(item: $presented) { target in
            NavigationStack {
                destination(target)
                    .toolbar {
                        if session.ability.can(.aiUse) {
                            ToolbarItem(placement: .topBarTrailing) {
                                Button {
                                    chat.setContext(sheetObject, fallback: target.pageKey)
                                    showSheetChat = true
                                } label: { Label("问 AI", systemImage: "sparkles") }
                            }
                        }
                    }
            }
            .onPreferenceChange(ActiveAIObjectKey.self) { object in
                if presented == target { sheetObject = object }
            }
            .sheet(isPresented: $showSheetChat) { AIChatPanel(vm: chat) }
            .pageSheet()
            .environment(\.ability, session.ability)
        }
        .task { if !SessionManager.quietLaunch { await checkNotifyOnboarding() } }
        .sheet(isPresented: $showNotifyOnboarding) { NotificationPrefsView() }
    }

    @ViewBuilder
    private var tabShell: some View {
        if #available(iOS 18, *) {
            TabView(selection: $sidebarSelection) {
                ForEach(visibleTabs) { t in
                    Tab(t.title, systemImage: t.icon, value: SidebarNavItem.main(t)) {
                        view(for: t).trackAdaptiveTier().activeAIContext(sidebarSelection == .main(t))
                    }
                }
                TabSection("工作协作") {
                    if session.ability.can(.projectRead) {
                        Tab("今日更新", systemImage: "checklist", value: SidebarNavItem.today) {
                            NavigationStack { TodayView() }.trackAdaptiveTier().activeAIContext(sidebarSelection == .today)
                        }
                        .tabPlacement(.sidebarOnly)
                    }
                    if session.ability.can(.weeklyReportRead) {
                        Tab("周报复盘", systemImage: "doc.text.fill", value: SidebarNavItem.weeklyReports) {
                            NavigationStack { WeeklyReportView() }.trackAdaptiveTier().activeAIContext(sidebarSelection == .weeklyReports)
                        }
                        .tabPlacement(.sidebarOnly)
                    }
                    if session.ability.canAny([.monthlyTaskRead, .achievementRead]) {
                        Tab("沉淀（月度/成果）", systemImage: "tray.full.fill", value: SidebarNavItem.monthlyAchievement) {
                            NavigationStack { MonthlyAchievementView() }.trackAdaptiveTier().activeAIContext(sidebarSelection == .monthlyAchievement)
                        }
                        .tabPlacement(.sidebarOnly)
                    }
                    if session.ability.can(.actionItemRead) {
                        Tab("动作项", systemImage: "checkmark.circle", value: SidebarNavItem.actionItems) {
                            NavigationStack { ActionItemsView() }.trackAdaptiveTier().activeAIContext(sidebarSelection == .actionItems)
                        }
                        .tabPlacement(.sidebarOnly)
                    }
                    if session.ability.can(.riskRead) {
                        Tab("风险台账", systemImage: "exclamationmark.triangle.fill", value: SidebarNavItem.risks) {
                            NavigationStack { RiskListView() }.trackAdaptiveTier().activeAIContext(sidebarSelection == .risks)
                        }
                        .tabPlacement(.sidebarOnly)
                    }
                    if canViewInsights {
                        Tab("闭环洞察", systemImage: "point.3.connected.trianglepath.dotted", value: SidebarNavItem.insights) {
                            NavigationStack { InsightsLoopView() }.trackAdaptiveTier().activeAIContext(sidebarSelection == .insights)
                        }
                        .tabPlacement(.sidebarOnly)
                    }
                    if session.ability.can(.archiveRead) {
                        Tab("季度归档", systemImage: "archivebox.fill", value: SidebarNavItem.archives) {
                            NavigationStack { ArchivesAdminView() }.trackAdaptiveTier().activeAIContext(sidebarSelection == .archives)
                        }
                        .tabPlacement(.sidebarOnly)
                    }
                    Tab("通知中心", systemImage: "bell.badge.fill", value: SidebarNavItem.notifications) {
                        NavigationStack { NotificationInboxView() }.trackAdaptiveTier().activeAIContext(sidebarSelection == .notifications)
                    }
                    .badge(router.unreadNotifications)
                    .tabPlacement(.sidebarOnly)
                }
                .tabPlacement(.sidebarOnly)
            }
            .tabViewStyle(.sidebarAdaptable)
        } else {
            TabView(selection: $tab) {
                ForEach(visibleTabs) { t in
                    view(for: t)
                        .trackAdaptiveTier().activeAIContext(tab == t)
                        .tabItem { Label(t.title, systemImage: t.icon) }
                        .tag(t)
                }
            }
        }
    }

    private func scheduleRoute(_ target: DeepLink) {
        routeTask?.cancel()
        routeTask = Task { @MainActor in
            guard !Task.isCancelled else { return }
            await route(target)
        }
    }

    @MainActor
    private func route(_ target: DeepLink) async {
        reminderDestination = nil
        NotificationCenter.default.post(name: .growthDismissSheets, object: nil)
        showSearch = false
        showNotificationInbox = false
        presented = nil
        showNotifyOnboarding = false
        reminderMgr.show = false

        // 子页也可能独立呈现 Sheet。等本窗口的整个呈现链退场，并给 SwiftUI 一帧提交绑定。
        // 新路由会取消旧等待，避免快速连点时旧目标反过来覆盖新目标。
        await presentationHost.afterDismissal { land(on: target) }
    }

    private func land(on target: DeepLink) {
        let ab = session.ability
        switch target {
        case .dashboard:
            if visibleTabs.contains(.dashboard) { tab = .dashboard; sidebarSelection = .main(.dashboard) }
        case .projects:
            if visibleTabs.contains(.projects) { tab = .projects; sidebarSelection = .main(.projects) }
        case .metrics:
            if visibleTabs.contains(.metrics) { tab = .metrics; sidebarSelection = .main(.metrics) }
        case .cps(let subTab):
            if ab.can(.cpsRead) {
                router.businessSegment = "cps"
                router.cpsSubTab = subTab
                tab = .business
                sidebarSelection = .main(.business)
            }
        case .aso:
            if ab.can(.asoRead) {
                router.businessSegment = "aso"
                tab = .business
                sidebarSelection = .main(.business)
            }
        case .asoTab(let sub):
            if ab.can(.asoRead) {
                router.businessSegment = "aso"
                router.asoSubTab = sub
                tab = .business
                sidebarSelection = .main(.business)
            }
        case .forecast:
            if ab.can(.dashboardRead) { presented = target }
        case .project, .today:
            if ab.can(.projectRead) { presented = target }
        case .weeklyReports:
            if ab.can(.weeklyReportRead) { presented = target }
        case .actionItems:
            if ab.can(.actionItemRead) { presented = target }
        case .risks:
            if ab.can(.riskRead) { presented = target }
        case .monthlyTasks:
            if ab.can(.monthlyTaskRead) { presented = target }
        case .achievements:
            if ab.can(.achievementRead) { presented = target }
        case .insights:
            if canViewInsights { presented = target }
        case .archives:
            if ab.can(.archiveRead) { presented = target }
        case .notifications:
            showNotificationInbox = true
        }
    }

    @ViewBuilder
    private func destination(_ target: DeepLink) -> some View {
        switch target {
        case .forecast: DashboardForecastView().closeButton { presented = nil }
        case .project(let id): ProjectDetailView(projectId: id, hasSheetAI: true).closeButton { presented = nil }
        case .today: TodayView().closeButton { presented = nil }
        case .weeklyReports: WeeklyReportView().closeButton { presented = nil }
        case .actionItems: ActionItemsView().closeButton { presented = nil }
        case .risks: RiskListView().closeButton { presented = nil }
        case .monthlyTasks: MonthlyAchievementView(initialSegment: 0).closeButton { presented = nil }
        case .achievements: MonthlyAchievementView(initialSegment: 1).closeButton { presented = nil }
        case .insights: InsightsLoopView().closeButton { presented = nil }
        case .archives: ArchivesAdminView().closeButton { presented = nil }
        default: EmptyView()
        }
    }

    private func checkNotifyOnboarding() async {
        guard let u = session.user else { return }
        let exempt = ["supervisor", "cps_channel_user", "cps_channel_viewer"]
        if exempt.contains(u.role) || u.cps_role == "channel_user" { return }
        guard let pref = try? await API.notificationPreference() else { return }
        if routeTask == nil, (pref.effectiveEmail ?? "").isEmpty {
            showNotifyOnboarding = true
        }
    }

    @ViewBuilder
    private func view(for tab: AppTab) -> some View {
        switch tab {
        case .dashboard: DashboardView(openChat: { showChat = true })
        case .projects:  ProjectsView()
        case .metrics:   MetricsView()
        case .business:  BusinessView()
        case .profile:   ProfileView()
        }
    }
}

private extension View {
    func activeAIContext(_ active: Bool) -> some View {
        transformPreference(ActiveAIObjectKey.self) { if !active { $0 = nil } }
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

/// 只检查当前窗口，避免 iPad 多窗口的另一条呈现链阻塞本窗口。
@MainActor
final class PresentationHost {
    weak var anchor: UIView?

    func afterDismissal(timeoutMs: Int = 900, perform: () -> Void) async {
        guard await waitForDismissal(timeoutMs: timeoutMs), !Task.isCancelled else { return }
        perform()
    }

    func waitForDismissal(timeoutMs: Int = 900) async -> Bool {
        let deadline = ContinuousClock.now.advanced(by: .milliseconds(max(0, timeoutMs)))
        // 冷启动时锚点可能还没挂到窗口。由导航根视图在卸载或新路由到来时取消任务。
        while !Task.isCancelled && ContinuousClock.now < deadline {
            do { try await Task.sleep(for: .milliseconds(20)) } catch { return false }
            guard let root = anchor?.window?.rootViewController else { continue }
            if root.presentedViewController == nil && root.transitionCoordinator == nil { return true }
        }
        guard !Task.isCancelled, let root = anchor?.window?.rootViewController else { return false }
        if root.presentedViewController != nil {
            await withCheckedContinuation { continuation in
                root.dismiss(animated: false) { continuation.resume() }
            }
        }
        return !Task.isCancelled && root.presentedViewController == nil
    }
}

private struct PresentationWindowReader: UIViewRepresentable {
    let host: PresentationHost
    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        host.anchor = view
        return view
    }
    func updateUIView(_ uiView: UIView, context: Context) { host.anchor = uiView }
}
