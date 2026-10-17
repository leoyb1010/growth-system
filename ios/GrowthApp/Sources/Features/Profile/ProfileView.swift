import SwiftUI

struct ProfileView: View {
    @Environment(SessionManager.self) private var session
    @Environment(BackendVersionMonitor.self) private var backend
    private let push = PushManager.shared
    @State private var showChangePassword = false
    @State private var showSettings = false
    @AppStorage("appearance") private var appearance = "system" // system / light / dark

    var body: some View {
        Group {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    profileCard
                    // 三项各自门控。原来一个 isAdmin 全包，导致 supervisor（有 user.read
                    // 和 audit.read，但 roleLevel != 0）完全看不到本该能看的用户管理和审计日志。
                    Gated([.userRead, .departmentRead, .auditRead]) { adminSection }
                    moreModules
                    appearanceCard
                    accountSection
                    appSection
                    Button(role: .destructive) { Task { await session.logout() } } label: {
                        Text("退出登录").font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity)
                    }.buttonStyle(.bordered).tint(Theme.accent)   // role:.destructive 已传达破坏性语义，颜色不必再兼职
                    Color.clear.frame(height: 80)
                }.padding(16).readableColumn()
            }
            .background(Theme.bgLayout)
            .navigationTitle("我的")
            .onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in showChangePassword = false; showSettings = false }
            .sheet(isPresented: $showChangePassword) { ChangePasswordView(forced: false) }
            .sheet(isPresented: $showSettings) { ServerSettingsView() }
        }
            }.refinedSurface()
    }

    private var profileCard: some View {
        CardView(refined: true) {
            HStack(spacing: 14) {
                ZStack {
                    Circle().fill(Theme.heroGradient).frame(width: 62, height: 62)
                        .shadow(color: Theme.primary.opacity(0.4), radius: 10, y: 4)
                    Text(initials).font(.title2.weight(.bold)).foregroundStyle(.white)
                }
                VStack(alignment: .leading, spacing: 5) {
                    Text(session.user?.name ?? "—").font(.title3.weight(.bold))
                    HStack(spacing: 6) {
                        StatusTag(session.user?.displayRole ?? "", color: Theme.primary)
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
                    NavigationLink { UsersAdminView() } label: { row("用户管理", "person.2.fill", Theme.primary) }
                    Divider()
                }
                Gated([.departmentRead]) {
                    NavigationLink { DeptsAdminView() } label: { row("部门管理", "building.2.fill", Theme.teal) }
                    Divider()
                }
                Gated([.auditRead]) {
                    NavigationLink { AuditLogView() } label: { row("审计日志", "doc.plaintext.fill", Theme.warning) }
                }
            }
        }
    }

    private var moreModules: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 4) {
                SectionTitle(text: "业务模块")
                NavigationLink { NotificationInboxView() } label: { row("通知中心", "bell.badge.fill", Theme.warning) }
                Divider()
                Gated([.monthlyTaskRead, .achievementRead]) {
                    NavigationLink { MonthlyAchievementView() } label: { row("沉淀（月度 / 成果）", "tray.full.fill", Theme.purple) }
                    Divider()
                }
                Gated([.riskRead]) {
                    NavigationLink { RiskListView() } label: { row("风险台账", "exclamationmark.triangle.fill", Theme.danger) }
                    Divider()
                }
                Gated([.actionItemRead]) {
                    NavigationLink { ActionItemsView() } label: { row("动作项", "checklist", Theme.success) }
                    Divider()
                }
                Gated([.weeklyReportRead]) {
                    NavigationLink { WeeklyReportView() } label: { row("周报与复盘", "doc.text.fill", Theme.primary) }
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
                Button { showChangePassword = true } label: { row("修改密码", "key.fill", Theme.warning) }
            }
        }
    }

    private var appSection: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 4) {
                SectionTitle(text: "应用")
                Button { showSettings = true } label: { row("服务器设置", "server.rack", Theme.teal) }
                Divider()
                VStack(alignment: .leading, spacing: 4) {
                    Text("版本").font(.subheadline).foregroundStyle(Theme.textSecondary)
                    // D5：iOS 版本与 Web 脱钩，这里写清自己的版本和对后端的要求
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

    private func row(_ title: String, _ icon: String, _ color: Color) -> some View {
        HStack(spacing: 12) {
            ZStack { RoundedRectangle(cornerRadius: 9).fill(color.opacity(0.14)).frame(width: 34, height: 34)
                Image(systemName: icon).font(.footnote).foregroundStyle(color).accessibilityHidden(true) }
            Text(title).font(.subheadline).foregroundStyle(Theme.textPrimary)
            Spacer()
            Image(systemName: "chevron.right").font(.caption2).foregroundStyle(Theme.textTertiary)
        }.padding(.vertical, 6).contentShape(Rectangle())
    }

    private var initials: String { String((session.user?.name ?? "U").prefix(1)) }

}
