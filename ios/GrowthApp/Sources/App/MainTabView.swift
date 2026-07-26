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

struct MainTabView: View {
    @EnvironmentObject var session: SessionManager
    @StateObject private var reminderMgr = ReminderManager()

    init() {
        // TabBar 外观：毛玻璃 + 选中主色
        let appearance = UITabBarAppearance()
        appearance.configureWithDefaultBackground()
        UITabBar.appearance().scrollEdgeAppearance = appearance
    }

    private var visibleTabs: [AppTab] {
        AppTab.allCases.filter { $0.requires.isEmpty || session.ability.canAny($0.requires) }
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            TabView {
                ForEach(visibleTabs) { tab in
                    view(for: tab)
                        .tabItem { Label(tab.title, systemImage: tab.icon) }
                        .tag(tab)
                }
            }
            .tint(Theme.primary)

            // 全局悬浮 AI（覆盖在 Tab 之上）。
            // 所有 /ai/* 路由要 ai.use，渠道账号没有——对它显示这个球只会点出 403。
            Gated([.aiUse]) {
                FloatingAIOverlay().allowsHitTesting(true)
            }
        }
        .environment(\.ability, session.ability)
        .task { await reminderMgr.checkDaily() }
        .sheet(isPresented: $reminderMgr.show) {
            if let r = reminderMgr.reminders {
                DailyReminderView(reminders: r, onClose: { reminderMgr.dismiss() })
            }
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
