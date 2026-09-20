import SwiftUI

@MainActor
final class NotificationInboxVM: ObservableObject {
    @Published var items: [AppNotification] = []
    @Published var loading = false
    @Published var unreadOnly = false
    @Published var errorText: String?
    @Published var markingIDs: Set<Int> = []
    @Published var markingAll = false
    private var generation = 0
    private let fetch: (Bool) async throws -> [AppNotification]
    private let markOne: (Int) async throws -> Void
    private let markAll: () async throws -> Void
    init(fetch: @escaping (Bool) async throws -> [AppNotification] = { try await API.notifications(unreadOnly: $0).items },
         markOne: @escaping (Int) async throws -> Void = { try await API.markNotificationRead($0) },
         markAll: @escaping () async throws -> Void = { try await API.markAllNotificationsRead() }) {
        self.fetch = fetch; self.markOne = markOne; self.markAll = markAll
    }
    func load() async {
        generation += 1; let request = generation
        loading = true; errorText = nil
        do {
            let response = try await fetch(unreadOnly)
            guard request == generation else { return }
            items = response
        } catch is CancellationError {
        } catch {
            guard request == generation else { return }
            if error.invalidatesVisibleData { items = [] }
            errorText = error.userFacingMessage
        }
        if request == generation { loading = false }
    }
    private func didWrite() { generation += 1; loading = false }
    private func failed(_ error: Error) {
        if error.invalidatesVisibleData { didWrite(); items = [] }
        errorText = error.userFacingMessage
    }
    func markRead(_ item: AppNotification) async {
        guard item.isUnread, !markingAll, !markingIDs.contains(item.id) else { return }
        let submittedFilter = unreadOnly
        markingIDs.insert(item.id); errorText = nil
        defer { markingIDs.remove(item.id) }
        do {
            try await markOne(item.id)
            let reloadCurrentFilter = loading || submittedFilter != unreadOnly
            didWrite()
            if unreadOnly { items.removeAll { $0.id == item.id } }
            else if let index = items.firstIndex(where: { $0.id == item.id }) { items[index].readAt = ISO8601DateFormatter().string(from: Date()) }
            if reloadCurrentFilter { await load() }
        } catch { failed(error) }
    }
    func markAllRead() async {
        guard !markingAll, markingIDs.isEmpty, items.contains(where: { $0.isUnread }) else { return }
        let submittedFilter = unreadOnly
        let submittedIDs = Set(items.filter { $0.isUnread }.map(\.id))
        markingAll = true; errorText = nil
        defer { markingAll = false }
        do {
            try await markAll()
            let reloadCurrentFilter = loading || submittedFilter != unreadOnly
            didWrite()
            if unreadOnly { items.removeAll { submittedIDs.contains($0.id) } }
            else {
                let now = ISO8601DateFormatter().string(from: Date())
                for index in items.indices where submittedIDs.contains(items[index].id) { items[index].readAt = now }
            }
            if reloadCurrentFilter { await load() }
        } catch { failed(error) }
    }
}

/// 通知中心：站内通知列表（全部/未读）+ 全部已读 + 通知偏好入口。
/// 数据源为通知中枢（预测告警/CPS 预警/周报等多通道分发的"必达"落点）。
struct NotificationInboxView: View {
    @StateObject private var vm = NotificationInboxVM()
    @State private var showPrefs = false

    var body: some View {
        Group {
        List {
            Section {
                Picker("筛选", selection: $vm.unreadOnly) {
                    Text("全部").tag(false)
                    Text("未读").tag(true)
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
            }

            if let errorText = vm.errorText {
                Text(errorText).font(.caption).foregroundStyle(Theme.textSecondary)
                Button("重试加载") { Task { await vm.load() } }
            }
            if !vm.loading && vm.items.isEmpty && vm.errorText == nil {
                VStack(spacing: 8) {
                    Image(systemName: "bell.slash").font(.title2).foregroundStyle(Theme.textTertiary)
                    Text(vm.unreadOnly ? "没有未读通知" : "暂无通知").font(.subheadline).foregroundStyle(Theme.textSecondary)
                }
                .frame(maxWidth: .infinity).padding(.vertical, 40)
                .listRowBackground(Color.clear)
            } else {
                ForEach(vm.items) { item in
                    Button { Task { await vm.markRead(item) } } label: { NotificationRow(item: item) }
                        .buttonStyle(.plain)
                        .disabled(vm.markingAll || vm.markingIDs.contains(item.id))
                        .accessibilityLabel("\(item.title ?? "通知")，\(item.isUnread ? "未读，标记已读" : "已读")")
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("通知中心")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button { Task { await vm.markAllRead() } } label: { Image(systemName: "checkmark.circle") }
                    .accessibilityLabel("全部标记已读")
                    .disabled(vm.markingAll || !vm.markingIDs.isEmpty || !vm.items.contains(where: { $0.isUnread }))
                Button { showPrefs = true } label: { Image(systemName: "gearshape") }
                    .accessibilityLabel("通知偏好")
            }
        }
        .sheet(isPresented: $showPrefs) { NotificationPrefsView() }
        .task { await vm.load() }
        .onChange(of: vm.unreadOnly) { _ in Task { await vm.load() } }
        .refreshable { await vm.load() }
        .overlay { if vm.loading && vm.items.isEmpty { ProgressView() } }
            }.refinedSurface()
    }

}

private struct NotificationRow: View {
    let item: AppNotification

    private var levelColor: Color {
        switch item.level {
        case "critical": return Theme.danger
        case "warning": return Theme.downSoftText
        default: return Theme.primary
        }
    }

    private var typeLabel: (String, Color) {
        switch item.type {
        case "forecast_alert": return ("预测告警", Theme.downSoftText)
        case "cps_alert": return ("CPS", Theme.purple)
        case "digest": return ("周报", Theme.primary)
        case "work_reminder": return ("工作提醒", Theme.success)
        default: return ("系统", Theme.textTertiary)
        }
    }

    var body: some View {
        Group {
        HStack(alignment: .top, spacing: 10) {
            Circle()
                .fill(item.isUnread ? levelColor : Color.gray.opacity(0.3))
                .frame(width: 8, height: 8)
                .padding(.top, 6)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(item.title ?? "通知")
                        .font(.subheadline.weight(item.isUnread ? .bold : .medium))
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text(typeLabel.0)
                        .font(.caption2.weight(.medium))
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(typeLabel.1.opacity(0.12))
                        .foregroundStyle(typeLabel.1)
                        .clipShape(Capsule())
                }
                if let body = item.body, !body.isEmpty {
                    Text(body).font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(3)
                }
                Text(Self.timeAgo(item.createdAt)).font(.caption2).foregroundStyle(Theme.textTertiary)
            }
        }
        .padding(.vertical, 2)
            }.refinedSurface()
    }

    static func timeAgo(_ iso: String?) -> String {
        guard let iso else { return "" }
        let f1 = ISO8601DateFormatter(); f1.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let f2 = ISO8601DateFormatter()
        guard let date = f1.date(from: iso) ?? f2.date(from: iso) else { return String(iso.prefix(10)) }
        let mins = Int(Date().timeIntervalSince(date) / 60)
        if mins < 1 { return "刚刚" }
        if mins < 60 { return "\(mins) 分钟前" }
        if mins < 1440 { return "\(mins / 60) 小时前" }
        if mins < 43200 { return "\(mins / 1440) 天前" }
        return String(iso.prefix(10))
    }
}

/// 通知偏好：接收邮箱 + 通道开关 + 最低级别。
struct NotificationPrefsView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var effectiveEmail = ""
    @State private var emailEnabled = true
    @State private var dailySummaryOptIn = false
    @State private var popoEnabled = true
    @State private var pushEnabled = true
    @State private var digestEnabled = true
    @State private var minLevel = "info"
    @State private var loading = true
    @State private var saving = false
    @State private var errorText: String?

    var body: some View {
        Group {
        NavigationStack {
            Form {
                Section {
                    TextField("name@example.com", text: $email)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: { Text("接收邮箱（同时是 POPO 账号）") } footer: {
                    Text(effectiveEmail.isEmpty
                         ? "留空则使用账号邮箱；两者都为空时不发邮件/POPO"
                         : "当前生效邮箱：\(effectiveEmail)（留空则使用账号邮箱）")
                }

                Section {
                    Toggle("POPO 消息", isOn: $popoEnabled)
                    Toggle("订阅工作日摘要", isOn: $dailySummaryOptIn)
                    Toggle("邮件通知", isOn: $emailEnabled)
                    Toggle("App 推送", isOn: $pushEnabled)
                    Toggle("经营预测周报（每周一）", isOn: $digestEnabled)
                } header: { Text("通道") } footer: {
                    Text("普通成员默认仅站内；本人订阅后，工作日最多一条 POPO 摘要，09:00–18:00 发送。外部渠道还需单独授权。保存设置不发测试消息。")
                }

                Section("接收的最低级别") {
                    Picker("最低级别", selection: $minLevel) {
                        Text("全部").tag("info")
                        Text("仅预警及以上").tag("warning")
                        Text("仅告急").tag("critical")
                    }
                    .pickerStyle(.segmented)
                }

                if let errorText {
                    Text(errorText).font(.caption).foregroundStyle(Theme.danger)
                }
            }
            .navigationTitle("通知偏好")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { Task { await save() } } label: {
                        if saving { ProgressView() } else { Text("保存").bold() }
                    }.disabled(saving || loading)
                }
            }
            .overlay { if loading { ProgressView() } }
            .task { await load() }
        }
            }.refinedSurface()
    }

    private func load() async {
        do {
            let p = try await API.notificationPreference()
            email = p.email ?? ""
            effectiveEmail = p.effectiveEmail ?? ""
            emailEnabled = p.emailEnabled
            dailySummaryOptIn = p.dailySummaryOptIn
            popoEnabled = p.popoEnabled
            pushEnabled = p.pushEnabled
            digestEnabled = p.digestEnabled
            minLevel = p.minLevel
        } catch is CancellationError {
        } catch {
            errorText = "加载失败：\(error.localizedDescription)"
        }
        loading = false
    }

    private func save() async {
        saving = true
        errorText = nil
        do {
            try await API.updateNotificationPreference([
                "email": JSONValue(email.trimmingCharacters(in: .whitespaces)),
                "email_enabled": .bool(emailEnabled),
                "daily_summary_opt_in": .bool(dailySummaryOptIn),
                "popo_enabled": .bool(popoEnabled),
                "push_enabled": .bool(pushEnabled),
                "digest_enabled": .bool(digestEnabled),
                "min_level": JSONValue(minLevel),
            ])
            dismiss()
        } catch {
            errorText = "保存失败：\(error.localizedDescription)"
        }
        saving = false
    }
}
