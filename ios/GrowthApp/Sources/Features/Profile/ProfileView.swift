import SwiftUI

struct ProfileView: View {
    @Environment(SessionManager.self) private var session
    @Environment(BackendVersionMonitor.self) private var backend
    @Environment(AppRouter.self) private var router
    private let push = PushManager.shared
    @State private var showChangePassword = false
    @State private var showSettings = false
    @State private var showWhatsNew = false
    @AppStorage("appearance") private var appearance = "system"

    private var canViewInsights: Bool { session.ability.canViewInsights }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    profileCard
                    Gated([.userRead, .departmentRead, .auditRead, .archiveRead]) { adminSection }
                    moreModules
                    appearanceCard
                    accountSection
                    appSection
                    Button(role: .destructive) { Task { await session.logout() } } label: {
                        Text("退出登录").font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity)
                    }.buttonStyle(.bordered).tint(Theme.accent)
                    Color.clear.frame(height: 80)
                }.padding(16).readableColumn()
            }
            .background(Theme.bgLayout)
            .navigationTitle("我的")
            .task { await router.refreshUnreadCount() }
            .onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in showChangePassword = false; showSettings = false }
            .sheet(isPresented: $showChangePassword) { ChangePasswordView(forced: false) }
            .sheet(isPresented: $showSettings) { ServerSettingsView() }
        .sheet(isPresented: $showWhatsNew) { GrowthWhatsNewSheet(note: GrowthWhatsNew.current) }
        }
        .refinedSurface()
    }

    private var profileCard: some View {
        CardView(refined: true) {
            AdaptiveRow(spacing: 14) {
                ZStack {
                    RoundedRectangle(cornerRadius: Theme.radiusFloat, style: .continuous)
                        .fill(Theme.accent)
                        .frame(width: 58, height: 58)
                    Text(initials).font(.title2.weight(.bold)).foregroundStyle(Theme.accentFg)
                }
                VStack(alignment: .leading, spacing: 5) {
                    Text(session.user?.name ?? "—").font(.title3.weight(.bold))
                    AdaptiveRow(spacing: 6) {
                        StatusTag(session.user?.displayRole ?? "", color: Theme.accent)
                        if let dept = session.user?.Department?.name { Text(dept).font(.caption).foregroundStyle(Theme.textSecondary) }
                    }
                    Text("@\(session.user?.username ?? "")").font(.caption2).foregroundStyle(Theme.textTertiary)
                }
                Spacer()
            }
        }
    }

    private var adminSection: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 4) {
                SectionTitle(text: "系统管理")
                Gated([.userRead]) {
                    NavigationLink { UsersAdminView() } label: { row("用户管理", "person.2.fill", Theme.accent) }
                    Divider()
                }
                Gated([.departmentRead]) {
                    NavigationLink { DeptsAdminView() } label: { row("部门管理", "building.2.fill", Theme.graphite) }
                    Divider()
                }
                Gated([.auditRead]) {
                    NavigationLink { AuditLogView() } label: { row("审计日志", "doc.plaintext.fill", Theme.graphite) }
                    if session.ability.can(.archiveRead) { Divider() }
                }
                Gated([.archiveRead]) {
                    NavigationLink { ArchivesAdminView() } label: { row("季度归档", "archivebox.fill", Theme.graphite) }
                }
            }
        }
    }

    private var moreModules: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 4) {
                SectionTitle(text: "业务模块")
                NavigationLink { NotificationInboxView() } label: {
                    row("通知中心", "bell.badge.fill", Theme.accent, badge: router.unreadNotifications)
                }
                Divider()
                if canViewInsights {
                    NavigationLink { InsightsLoopView() } label: {
                        row("闭环洞察", "point.3.connected.trianglepath.dotted", Theme.accent)
                    }
                    Divider()
                }
                Gated([.monthlyTaskRead, .achievementRead]) {
                    NavigationLink { MonthlyAchievementView() } label: { row("沉淀（月度 / 成果）", "tray.full.fill", Theme.graphite) }
                    Divider()
                }
                Gated([.riskRead]) {
                    NavigationLink { RiskListView() } label: { row("风险台账", "exclamationmark.triangle.fill", Theme.graphite) }
                    Divider()
                }
                Gated([.actionItemRead]) {
                    NavigationLink { ActionItemsView() } label: { row("动作项", "checklist", Theme.accent) }
                    Divider()
                }
                Gated([.weeklyReportRead]) {
                    NavigationLink { WeeklyReportView() } label: { row("周报与复盘", "doc.text.fill", Theme.accent) }
                }
            }
        }
    }

    private var appearanceCard: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "外观")
                Picker("外观", selection: $appearance) {
                    Text("跟随系统").tag("system"); Text("浅色").tag("light"); Text("深色").tag("dark")
                }.pickerStyle(.segmented)
            }
        }
    }

    private var accountSection: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 4) {
                SectionTitle(text: "账号")
                Button { showChangePassword = true } label: { row("修改密码", "key.fill", Theme.graphite) }
            }
        }
    }

    private var appSection: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 4) {
                SectionTitle(text: "应用")
                Button { showSettings = true } label: { row("服务器设置", "server.rack", Theme.graphite) }
                Divider()
                Button { showWhatsNew = true } label: { row("本版更新内容", "sparkles", Theme.accent) }
                Divider()
                VStack(alignment: .leading, spacing: 4) {
                    Text("版本").font(.subheadline).foregroundStyle(Theme.textSecondary)
                    Text(AppVersion.summary).font(.footnote).foregroundStyle(Theme.textPrimary).monospacedDigit()
                    HStack(spacing: 6) {
                        Text("当前后端 \(backend.backendVersion ?? "—")").font(.caption).foregroundStyle(Theme.textTertiary).monospacedDigit()
                        if backend.isTooOld {
                            Text("后端版本过低").font(.caption.weight(.semibold)).foregroundStyle(Theme.downSoftText)
                        }
                    }
                }
                .padding(.vertical, 6)
                .accessibilityElement(children: .combine)
                Divider()
                VStack(alignment: .leading, spacing: 4) {
                    Text("推送").font(.subheadline).foregroundStyle(Theme.textSecondary)
                    if let reason = push.disabledReason {
                        Text("推送未启用：\(reason)").font(.footnote).foregroundStyle(Theme.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                    } else {
                        Text("已启用").font(.footnote).foregroundStyle(Theme.textPrimary)
                    }
                }
                .padding(.vertical, 6)
                .accessibilityElement(children: .combine)
            }
        }
    }

    private func row(_ title: String, _ icon: String, _ color: Color, badge: Int = 0) -> some View {
        HStack(spacing: 12) {
            ZStack {
                RoundedRectangle(cornerRadius: Theme.radiusSmall).fill(color.opacity(0.12)).frame(width: 34, height: 34)
                Image(systemName: icon).font(.footnote).foregroundStyle(color).accessibilityHidden(true)
            }
            Text(title).font(.subheadline).foregroundStyle(Theme.textPrimary)
            Spacer()
            if badge > 0 {
                Text(badge > 99 ? "99+" : "\(badge)")
                    .font(.caption2.weight(.bold)).monospacedDigit()
                    .padding(.horizontal, 7).padding(.vertical, 2)
                    .background(Theme.accent).foregroundStyle(Theme.accentFg)
                    .clipShape(Capsule())
            }
            Image(systemName: "chevron.right").font(.caption2).foregroundStyle(Theme.textTertiary)
        }.padding(.vertical, 6).contentShape(Rectangle())
    }

    private var initials: String { String((session.user?.name ?? "U").prefix(1)) }
}
