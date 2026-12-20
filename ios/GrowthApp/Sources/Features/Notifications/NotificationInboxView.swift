import SwiftUI

@MainActor
@Observable
final class NotificationInboxVM {
    /// 写操作回填 readAt 时复用，避免每次新建 ISO8601DateFormatter。
    private static let isoFmt = ISO8601DateFormatter()
    var items: [AppNotification] = []
    var loading = false
    var filter: InboxFilter = .all { didSet { if oldValue != filter { resetPage() } } }
    var selectedType: String? { didSet { if oldValue != selectedType { resetPage() } } }
    private(set) var loadingMore = false
    private var nextCursor: Int?
    var hasMore: Bool { nextCursor != nil }
    private let fetchPage: ((InboxFilter, String?, Int?) async throws -> NotificationList)?
    var errorText: String?
    /// 操作回执（如「1 小时后再提醒」），视图显示后自行清掉
    var notice: String?
    var markingIDs: Set<Int> = []
    var markingAll = false
    /// 兼容旧契约：未读筛选开关
    var unreadOnly: Bool {
        get { filter == .unread }
        set { filter = newValue ? .unread : .all }
    }
    @ObservationIgnored private var generation = 0
    private let fetch: (InboxFilter) async throws -> [AppNotification]
    private let fetchTyped: ((InboxFilter, String?) async throws -> [AppNotification])?
    private let markOne: (Int) async throws -> Void
    private let markAll: () async throws -> Void
    private let markAllTyped: ((String?) async throws -> Void)?
    private let snoozeOne: (Int, SnoozeOption) async throws -> Void
    private let archiveOne: (Int, Bool) async throws -> Void
    private let sendFeedback: (Int, NotificationFeedback) async throws -> Void
    init(fetch: @escaping (InboxFilter) async throws -> [AppNotification] = { try await API.notifications(filter: $0).items },
         fetchTyped: ((InboxFilter, String?) async throws -> [AppNotification])? = nil,
         fetchPage: ((InboxFilter, String?, Int?) async throws -> NotificationList)? = nil,
         markOne: @escaping (Int) async throws -> Void = { try await API.markNotificationRead($0) },
         markAll: @escaping () async throws -> Void = { try await API.markAllNotificationsRead() },
         markAllTyped: ((String?) async throws -> Void)? = nil,
         snoozeOne: @escaping (Int, SnoozeOption) async throws -> Void = { try await API.snoozeNotification($0, $1) },
         archiveOne: @escaping (Int, Bool) async throws -> Void = { try await API.setNotificationArchived($0, archived: $1) },
         sendFeedback: @escaping (Int, NotificationFeedback) async throws -> Void = { try await API.notificationFeedback($0, $1) }) {
        self.fetchPage = fetchPage
        self.fetch = fetch; self.fetchTyped = fetchTyped; self.markOne = markOne
        self.markAll = markAll; self.markAllTyped = markAllTyped
        self.snoozeOne = snoozeOne; self.archiveOne = archiveOne; self.sendFeedback = sendFeedback
    }
    private func resetPage() {
        didWrite()
        items = []
        nextCursor = nil
        errorText = nil
    }

    func load() async { await loadPage(before: nil) }

    func loadMore() async {
        guard let nextCursor, !loading, !loadingMore, !markingAll, markingIDs.isEmpty else { return }
        await loadPage(before: nextCursor)
    }

    private func loadPage(before cursor: Int?) async {
        generation += 1
        let request = generation
        loading = cursor == nil
        loadingMore = cursor != nil
        errorText = nil
        defer {
            if request == generation { loading = false; loadingMore = false }
        }
        do {
            let page: NotificationList
            if let fetchPage {
                page = try await fetchPage(filter, selectedType, cursor)
            } else if let fetchTyped {
                page = NotificationList(items: try await fetchTyped(filter, selectedType))
            } else {
                page = NotificationList(items: try await fetch(filter))
            }
            guard request == generation, !Task.isCancelled else { return }
            var seen = cursor == nil ? Set<Int>() : Set(items.map(\.id))
            let unique = page.items.filter { seen.insert($0.id).inserted }
            if cursor == nil { items = unique } else { items.append(contentsOf: unique) }
            if page.has_more == true, let last = page.items.last?.id, last > 0, last < (cursor ?? Int.max) {
                nextCursor = last
            } else { nextCursor = nil }
        } catch {
            guard request == generation else { return }
            failed(error)
        }
    }

    private func didWrite() { generation += 1; loading = false; loadingMore = false }
    private func failed(_ error: Error) {
        if error.invalidatesVisibleData { resetPage() }
        errorText = error.userFacingMessage
    }
    func markRead(_ item: AppNotification) async {
        guard item.isUnread, !markingAll, !markingIDs.contains(item.id) else { return }
        let submittedFilter = filter
        markingIDs.insert(item.id); errorText = nil
        defer { markingIDs.remove(item.id) }
        do {
            try await markOne(item.id)
            let reloadCurrentFilter = loading || submittedFilter != filter
            didWrite()
            if unreadOnly { items.removeAll { $0.id == item.id } }
            else if let index = items.firstIndex(where: { $0.id == item.id }) { items[index].readAt = Self.isoFmt.string(from: Date()) }
            if reloadCurrentFilter { await load() }
        } catch { failed(error) }
    }
    func markAllRead() async {
        guard filter != .archived, !markingAll, markingIDs.isEmpty, items.contains(where: { $0.isUnread }) else { return }
        let submittedFilter = filter
        let submittedType = selectedType
        let submittedIDs = Set(items.filter { $0.isUnread }.map(\.id))
        markingAll = true; errorText = nil
        defer { markingAll = false }
        var succeededIDs = Set<Int>()
        do {
            if submittedType != nil {
                // 后端 /notifications/read-all 忽略 type 会全量清空，按分类筛选时仅逐条标已读当前可见未读项
                for id in submittedIDs {
                    try await markOne(id)
                    succeededIDs.insert(id)
                }
            } else if let markAllTyped {
                try await markAllTyped(nil)
                succeededIDs = submittedIDs
            } else {
                try await markAll()
                succeededIDs = submittedIDs
            }
            let reloadCurrentFilter = loading || submittedFilter != filter || submittedType != selectedType
            didWrite()
            applyMarkedRead(succeededIDs)
            if submittedType == nil && unreadOnly { nextCursor = nil }
            if reloadCurrentFilter { await load() }
        } catch {
            if !succeededIDs.isEmpty {
                didWrite()
                applyMarkedRead(succeededIDs)
            }
            failed(error)
        }
    }

    private func applyMarkedRead(_ ids: Set<Int>) {
        if unreadOnly {
            items.removeAll { ids.contains($0.id) }
        } else {
            let now = Self.isoFmt.string(from: Date())
            for index in items.indices where ids.contains(items[index].id) {
                items[index].readAt = now
            }
        }
    }

    /// 单条写操作的公共外壳：同一条不并发、与「全部已读」互斥；成功后从当前列表移走或就地更新。
    private func write(_ item: AppNotification, _ op: () async throws -> Void, onSuccess: () -> Void) async {
        guard !markingAll, !markingIDs.contains(item.id) else { return }
        markingIDs.insert(item.id); errorText = nil
        defer { markingIDs.remove(item.id) }
        do {
            try await op()
            didWrite()
            onSuccess()
        } catch { failed(error) }
    }
    /// 稍后：到期前不在默认列表与未读数里出现（后端过滤），所以成功后直接移出当前列表。
    func snooze(_ item: AppNotification, _ option: SnoozeOption) async {
        guard !item.isArchived else { return }
        await write(item, { try await snoozeOne(item.id, option) }) {
            items.removeAll { $0.id == item.id }
            notice = option.doneText
        }
    }
    /// 归档 / 移回收件箱：两个列表互斥，成功后都是从当前列表移走。
    func setArchived(_ item: AppNotification, _ archived: Bool) async {
        guard item.isArchived != archived else { return }
        await write(item, { try await archiveOne(item.id, archived) }) {
            items.removeAll { $0.id == item.id }
            notice = archived ? "已归档" : "已移回收件箱"
        }
    }
    /// 反馈：后端同时把这条标为已读；误报 / 稍后只对带告警键的通知开放。
    func feedback(_ item: AppNotification, _ kind: NotificationFeedback) async {
        guard item.feedback == nil, kind == .useful || item.canMute else { return }
        await write(item, { try await sendFeedback(item.id, kind) }) {
            guard let index = items.firstIndex(where: { $0.id == item.id }) else { return }
            items[index].feedback = kind.rawValue
            if items[index].readAt == nil {
                if unreadOnly { items.remove(at: index); notice = NotificationFeedback.doneLabel[kind.rawValue]; return }
                items[index].readAt = Self.isoFmt.string(from: Date())
            }
        }
    }
}

/// 通知中心：站内通知列表（全部/未读/已归档）+ 全部已读 + 稍后 / 归档 / 反馈 + 按 link 跳转。
/// 数据源为通知中枢（预测告警/CPS 预警/周报等多通道分发的"必达"落点）。
struct NotificationInboxView: View {
    @State private var vm = NotificationInboxVM(
        fetchPage: { filter, type, cursor in try await API.notifications(filter: filter, type: type, beforeId: cursor) }
    )
    @State private var showPrefs = false
    @Environment(AppRouter.self) private var router

    private static let typeFilters: [(key: String?, label: String)] = [
        (nil, "全部分类"),
        ("forecast_alert", "预测告警"),
        ("cps_alert", "CPS 预警"),
        ("digest", "周报"),
        ("work_reminder", "工作提醒"),
        ("system", "系统"),
    ]

    var body: some View {
        Group {
        List {
            Section {
                VStack(spacing: 10) {
                    Picker("筛选", selection: $vm.filter) {
                        ForEach(InboxFilter.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)

                    PresetChipBar(values: Self.typeFilters.map(\.key), selection: vm.selectedType, title: { key in
                        Self.typeFilters.first { $0.key == key }?.label ?? "全部"
                    }) { if vm.selectedType != $0 { vm.selectedType = $0 } }
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
            }

            if let notice = vm.notice {
                Text(notice).font(.footnote).foregroundStyle(Theme.feedbackSuccess)
                    .listRowBackground(Color.clear)
                    .task { try? await Task.sleep(nanoseconds: 2_500_000_000); if vm.notice == notice { vm.notice = nil } }
            }
            if let errorText = vm.errorText {
                Text(errorText).font(.caption).foregroundStyle(Theme.feedbackError)
                Button("重试加载") { Task { await vm.load() } }
            }
            if !vm.loading && vm.items.isEmpty && vm.errorText == nil && !vm.hasMore {
                VStack(spacing: 8) {
                    Image(systemName: "bell.slash").font(.title2).foregroundStyle(Theme.textTertiary).accessibilityHidden(true)
                    Text(vm.filter.emptyText).font(.subheadline).foregroundStyle(Theme.textSecondary)
                }
                .frame(maxWidth: .infinity).padding(.vertical, 40)
                .listRowBackground(Color.clear)
            } else {
                ForEach(vm.items) { item in
                    VStack(alignment: .leading, spacing: 8) {
                        Button { open(item) } label: { NotificationRow(item: item) }
                            .buttonStyle(.plain)
                            .disabled(vm.markingAll || vm.markingIDs.contains(item.id))
                            .accessibilityLabel(rowLabel(item))
                            .accessibilityHint(item.deepLink != nil ? "打开相关页面" : (item.isUnread ? "标记已读" : ""))
                        FeedbackBar(item: item, busy: vm.markingIDs.contains(item.id)) { kind in
                            Task { await vm.feedback(item, kind) }
                        }
                    }
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        if item.isArchived {
                            Button("移回收件箱") { Task { await vm.setArchived(item, false) } }.tint(Theme.accent)
                        } else {
                            Button("归档") { Task { await vm.setArchived(item, true) } }.tint(Theme.graphite)
                            Button("稍后") { Task { await vm.snooze(item, .oneHour) } }.tint(Theme.accent)
                        }
                    }
                    .contextMenu { menu(item) }
                    .accessibilityActions { menu(item) }
                }
            }
            if vm.hasMore && !vm.loading {
                Button { Task { await vm.loadMore() } } label: {
                    HStack {
                        Spacer()
                        if vm.loadingMore { ProgressView() } else { Text("加载更多") }
                        Spacer()
                    }
                }
                .disabled(vm.loadingMore || vm.markingAll || !vm.markingIDs.isEmpty)
            }
        }
        .listStyle(.insetGrouped)
        .safeAreaInset(edge: .bottom) { Color.clear.frame(height: 76) }
        .navigationTitle("通知中心")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if vm.filter != .archived {
                    Button { Task { await vm.markAllRead() } } label: { Image(systemName: "checkmark.circle") }
                        .accessibilityLabel(vm.selectedType == nil ? "全部标记已读" : "将当前分类已加载的通知标为已读")
                        .disabled(vm.markingAll || !vm.markingIDs.isEmpty || !vm.items.contains(where: { $0.isUnread }))
                }
                Button { showPrefs = true } label: { Image(systemName: "gearshape") }
                    .accessibilityLabel("通知偏好")
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in showPrefs = false }
        .sheet(isPresented: $showPrefs) { NotificationPrefsView() }
        .task { await vm.load() }
        .onChange(of: vm.filter) { Task { await vm.load() } }
        .onChange(of: vm.selectedType) { Task { await vm.load() } }
        .refreshable { await vm.load() }
        .overlay { if vm.loading && vm.items.isEmpty { ProgressView() } }
            }.refinedSurface()
    }

    /// 点通知：标已读 + 按 link 跳到对应页面（项目 / 预测 / CPS / 周报…）；认不出的 link 只标已读。
    private func open(_ item: AppNotification) {
        Task { await vm.markRead(item) }
        if let target = item.deepLink { router.open(target) }
    }

    @ViewBuilder private func menu(_ item: AppNotification) -> some View {
        if item.isUnread { Button("标为已读") { Task { await vm.markRead(item) } } }
        if !item.isArchived {
            Button(SnoozeOption.oneHour.title) { Task { await vm.snooze(item, .oneHour) } }
            Button(SnoozeOption.tomorrowNine.title) { Task { await vm.snooze(item, .tomorrowNine) } }
            Button("归档") { Task { await vm.setArchived(item, true) } }
        } else {
            Button("移回收件箱") { Task { await vm.setArchived(item, false) } }
        }
    }

    private func rowLabel(_ item: AppNotification) -> String {
        var parts: [String] = []
        if item.critical { parts.append("关键告警") }
        if item.isUnread { parts.append("未读") }
        parts.append(item.title ?? "通知")
        if let r = item.reasonLabel { parts.append("原因：\(r)") }
        if item.digestCount > 1 { parts.append("合并 \(item.digestCount) 条") }
        return parts.joined(separator: "，")
    }
}

/// 反馈条：有用 / 误报 / 稍后提醒（后两者只对带告警键的通知出现，与 Web 同条件）
private struct FeedbackBar: View {
    let item: AppNotification
    let busy: Bool
    let send: (NotificationFeedback) -> Void
    var body: some View {
        if let done = item.feedbackLabel {
            Text(done).font(.caption2).foregroundStyle(Theme.textTertiary).padding(.leading, 18)
        } else if !item.isArchived {
            HStack(spacing: 8) {
                ForEach(NotificationFeedback.allCases.filter { $0 == .useful || item.canMute }, id: \.self) { kind in
                    Button(kind.title) { send(kind) }
                        .font(.caption)
                        .buttonStyle(.bordered).controlSize(.small)
                        .tint(Theme.accent)
                        .disabled(busy)
                        .accessibilityLabel("反馈：\(kind.title)")
                }
                Spacer()
            }.padding(.leading, 18)
        }
    }
}

private struct NotificationRow: View {
    let item: AppNotification

    private var levelColor: Color {
        switch item.level {
        case "critical": return Theme.feedbackError
        case "warning": return Theme.feedbackWarning
        default: return Theme.graphite
        }
    }

    private var typeLabel: String {
        switch item.type {
        case "forecast_alert": return "预测告警"
        case "cps_alert": return "CPS"
        case "digest": return "周报"
        case "work_reminder": return "工作提醒"
        default: return "系统"
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Circle()
                .fill(item.isUnread ? levelColor : Theme.mute)
                .frame(width: 8, height: 8)
                .padding(.top, 6)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(item.title ?? "通知")
                        .font(.subheadline.weight(item.isUnread ? .bold : .medium))
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    if let reason = item.reasonLabel { chip(reason) }
                    chip(typeLabel)
                }
                if let body = item.body, !body.isEmpty {
                    Text(body).font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(3)
                }
                HStack(spacing: 6) {
                    Text(Self.timeAgo(item.createdAt)).font(.caption2).foregroundStyle(Theme.textTertiary)
                    if item.digestCount > 1 {
                        Text("合并 \(item.digestCount) 条").font(.caption2).foregroundStyle(Theme.textTertiary)
                    }
                    if item.deepLink != nil {
                        Image(systemName: "arrow.up.right").font(.caption2).foregroundStyle(Theme.textTertiary).accessibilityHidden(true)
                    }
                }
            }
        }
        .padding(.vertical, 2)
        // critical：风险色细边条（图形色只做边条，不当文字色）
        .overlay(alignment: .leading) {
            if item.critical { Rectangle().fill(Theme.feedbackError).frame(width: 2).padding(.vertical, -6).offset(x: -10) }
        }
    }

    private func chip(_ text: String) -> some View {
        Text(text)
            .font(.caption2.weight(.medium))
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(Theme.sunk)
            .foregroundStyle(Theme.textSecondary)
            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
    }

    /// 每行 body 都会调用，只读复用格式化器（iOS 7+ 只读线程安全）。
    private static let isoFracFmt: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f
    }()
    private static let isoFmt = ISO8601DateFormatter()

    static func timeAgo(_ iso: String?) -> String {
        guard let iso else { return "" }
        guard let date = isoFracFmt.date(from: iso) ?? isoFmt.date(from: iso) else { return String(iso.prefix(10)) }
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
                    Text(errorText).font(.caption).foregroundStyle(Theme.feedbackError)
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
