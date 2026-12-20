import SwiftUI

@MainActor
@Observable
final class ActionItemsVM {
    private(set) var actingIds: Set<Int> = []
    var items: [ActionItem] = []
    var total = 0
    var page = 1
    var filter: String = "all" // all / pending / in_progress / done / overdue
    var loading = false
    var loadingMore = false
    private var refreshing = false
    var error: String?
    var actionError: String?
    @ObservationIgnored private var generation = 0

    var hasMore: Bool { items.count < total }

    func load(reset: Bool = true) async {
        if !reset {
            guard !loadingMore, !refreshing, hasMore else { return }
        }
        generation += 1
        let req = generation
        let targetPage: Int
        if reset {
            refreshing = true
            loadingMore = false
            targetPage = 1
            loading = items.isEmpty
        } else {
            loadingMore = true
            targetPage = page + 1
        }
        error = nil
        let statusParam: String? = ["pending", "in_progress", "done"].contains(filter) ? filter : nil
        let overdueParam = (filter == "overdue")
        do {
            let resp = try await API.actionItems(page: targetPage, pageSize: 100, status: statusParam, overdue: overdueParam)
            guard req == generation else { return }
            if reset { items = resp.items } else { items.append(contentsOf: resp.items) }
            page = targetPage
            total = resp.total
        } catch let err {
            guard req == generation else { return }
            if reset && err.invalidatesVisibleData { items = []; total = 0 }
            error = err.userFacingMessage
        }
        if req == generation {
            refreshing = false
            loading = false
            loadingMore = false
        }
    }

    func toggleDone(_ item: ActionItem) async {
        guard actingIds.insert(item.id).inserted else { return }
        defer { actingIds.remove(item.id) }
        actionError = nil
        let next = item.status == "done" ? "in_progress" : "done"
        do {
            try await API.updateActionItem(item.id, body: ["status": JSONValue(next)])
            await load(reset: true)
        } catch let err {
            actionError = err.userFacingMessage
        }
    }

    func cancel(_ item: ActionItem) async {
        guard actingIds.insert(item.id).inserted else { return }
        defer { actingIds.remove(item.id) }
        actionError = nil
        do {
            try await API.deleteActionItem(item.id)
            items.removeAll { $0.id == item.id }
            total = max(0, total - 1)
        } catch let err {
            actionError = err.userFacingMessage
        }
    }

    var displayed: [ActionItem] {
        filter == "all" ? items.filter { $0.status != "cancelled" } : items
    }
}

struct ActionItemsView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.ability) private var ability
    @State private var vm = ActionItemsVM()
    @State private var showCreate = false

    private let filters: [(String, String)] = [
        ("all", "全部"), ("pending", "待处理"), ("in_progress", "进行中"), ("overdue", "已逾期"), ("done", "已完成")
    ]

    var body: some View {
        ScrollView {
            VStack(spacing: 12) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(filters, id: \.0) { key, title in
                            let active = vm.filter == key
                            Button(title) {
                                guard vm.filter != key else { return }
                                withAnimation(reduceMotion ? nil : Motion.quick) { vm.filter = key }
                                vm.items = []
                                Task { await vm.load(reset: true) }
                            }
                            .font(.caption.weight(active ? .bold : .medium))
                            .padding(.horizontal, 12).padding(.vertical, 8)
                            .frame(minHeight: 36)
                            .background(active ? Theme.accent : Theme.bgCard)
                            .foregroundStyle(active ? Theme.accentFg : Theme.textSecondary)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(active ? Theme.accent : Theme.border))
                            .buttonStyle(.plain)
                        }
                    }
                }

                if let err = vm.actionError {
                    HStack(spacing: 8) {
                        Image(systemName: "exclamationmark.circle").foregroundStyle(Theme.feedbackError)
                        Text(err).font(.caption).foregroundStyle(Theme.feedbackError)
                        Spacer()
                        Button("关闭") { vm.actionError = nil }.font(.caption2)
                    }
                    .padding(10)
                    .background(Theme.surface1)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall).strokeBorder(Theme.border))
                }

                LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load(reset: true) } }, hasContent: !vm.items.isEmpty) {
                    LazyVStack(spacing: 10) {
                        ForEach(vm.displayed) { i in
                            actionCard(i)
                        }
                        if vm.hasMore {
                            Button {
                                Task { await vm.load(reset: false) }
                            } label: {
                                if vm.loadingMore { ProgressView().controlSize(.small) }
                                else { Text("加载更多（已显示 \(vm.items.count)/\(vm.total)）").font(.caption.weight(.semibold)) }
                            }
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .buttonStyle(.bordered).tint(Theme.accent)
                        }
                        if vm.displayed.isEmpty { EmptyHint(icon: "checklist", text: "当前筛选下暂无动作项") }
                        Color.clear.frame(height: 60)
                    }
                }
            }
            .padding(16)
            .contentColumn()
        }
        .background(Theme.bgLayout)
        .navigationTitle("动作项")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Gated([.actionItemCreate]) {
                    Button { showCreate = true } label: { Image(systemName: "plus") }
                        .accessibilityLabel("新建动作项")
                }
            }
        }
        .onGrowthDismiss { showCreate = false }
        .sheet(isPresented: $showCreate) {
            CreateActionItemSheet { await vm.load(reset: true) }
        }
        .refreshable { await vm.load(reset: true) }
        .task { if vm.items.isEmpty { await vm.load(reset: true) } }
        .refinedSurface()
    }

    private func actionCard(_ i: ActionItem) -> some View {
        let isDone = i.status == "done"
        let overdue = !isDone && i.status != "cancelled" && (daysUntil(i.due_date) ?? 0) < 0
        return CardView(refined: true) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 10) {
                    if ability.can(.actionItemUpdate) {
                        Button {
                            Task { await vm.toggleDone(i) }
                        } label: {
                            Image(systemName: isDone ? "checkmark.circle.fill" : "circle")
                                .font(.title3)
                                .foregroundStyle(isDone ? Theme.accent : Theme.textTertiary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(isDone ? "标记为进行中" : "标记为已完成")
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        Text(i.title)
                            .font(.subheadline.weight(.semibold))
                            .strikethrough(isDone)
                            .foregroundStyle(isDone ? Theme.textTertiary : Theme.textPrimary)
                        if let d = i.description, !d.isEmpty {
                            Text(d).font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(3)
                        }
                    }
                    Spacer()
                    if let s = i.status { StatusTag(StatusLabels.actionItem(s)) }
                }
                HStack(spacing: 8) {
                    if let p = i.priority { StatusTag(StatusLabels.priority(p), color: Theme.priorityColor(p)) }
                    if let owner = i.ownerName {
                        Label(owner, systemImage: "person").font(.caption2).foregroundStyle(Theme.textSecondary)
                    }
                    if let d = i.due_date {
                        Label(d, systemImage: "calendar")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(overdue ? Theme.down : Theme.textTertiary)
                    }
                    Spacer()
                    if ability.can(.actionItemDelete) && !isDone {
                        Button(role: .destructive) {
                            Task { await vm.cancel(i) }
                        } label: {
                            Image(systemName: "trash").font(.caption).foregroundStyle(Theme.textTertiary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("取消动作项")
                    }
                }
            }
        }
        .disabled(vm.actingIds.contains(i.id))
    }
}

// MARK: - 新建动作项弹窗（全局动作项页 & 项目详情页复用）

struct CreateActionItemSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(SessionManager.self) private var session
    @Environment(\.ability) private var ability
    var sourceType: String = "manual"
    var sourceId: Int? = nil
    let onCreated: () async -> Void

    @State private var users: [UserOption] = []
    @State private var title = ""
    @State private var desc = ""
    @State private var priority = "medium"
    @State private var ownerId: Int = 0
    @State private var hasDueDate = true
    @State private var dueDate = Calendar.current.date(byAdding: .day, value: 5, to: Date()) ?? Date()
    @State private var saving = false
    @State private var error: String?

    private static let ymd: DateFormatter = {
        let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "Asia/Shanghai"); return f
    }()

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [title, desc, priority, String(ownerId), String(hasDueDate),
         Self.ymd.string(from: dueDate)]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }

    var body: some View {
        NavigationStack {
            Form {
                Section("动作内容") {
                    TextField("动作项标题（至少 2 个字）", text: $title)
                    TextField("补充说明（可选）", text: $desc, axis: .vertical).lineLimit(2...5)
                }
                Section("优先级与责任人") {
                    Picker("优先级", selection: $priority) {
                        Text("紧急").tag("urgent")
                        Text("高").tag("high")
                        Text("中").tag("medium")
                        Text("低").tag("low")
                    }
                    if ability.isSelfScoped {
                        HStack {
                            Text("负责人")
                            Spacer()
                            Text(session.user?.name ?? "本人").foregroundStyle(Theme.textSecondary)
                        }
                    } else if !users.isEmpty {
                        Picker("负责人", selection: $ownerId) {
                            Text("未指定").tag(0)
                            ForEach(users) { u in Text(u.name).tag(u.id) }
                        }
                    }
                    Toggle("设定截止日期", isOn: $hasDueDate)
                    if hasDueDate {
                        DatePicker("截止日期", selection: $dueDate, displayedComponents: .date)
                    }
                }
                if let error {
                    Section { Label(error, systemImage: "exclamationmark.circle").font(.caption).foregroundStyle(Theme.textPrimary) }
                }
            }
            .onAppear {
                guard initialDraft == nil else { return }
                ownerId = session.user?.id ?? 0
                initialDraft = draftValues
            }
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle("新建动作项")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "创建中…" : "创建") { Task { await save() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).count < 2)
                }
            }
            .task {
                if !ability.isSelfScoped {
                    users = (try? await API.userOptions()) ?? []
                }
            }
        }
        .formSheet()
    }

    private func save() async {
        guard !saving else { return }
        saving = true; error = nil
        var body: [String: JSONValue] = [
            "title": JSONValue(title.trimmingCharacters(in: .whitespacesAndNewlines)),
            "priority": JSONValue(priority),
            "source_type": JSONValue(sourceType),
        ]
        if !desc.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            body["description"] = JSONValue(desc.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        let effectiveOwner = ability.isSelfScoped ? (session.user?.id ?? 0) : ownerId
        if effectiveOwner > 0 { body["owner_id"] = JSONValue(effectiveOwner) }
        if let sourceId { body["source_id"] = JSONValue(sourceId) }
        if hasDueDate { body["due_date"] = JSONValue(Self.ymd.string(from: dueDate)) }
        do {
            _ = try await API.createActionItem(body)
            await onCreated()
            dismiss()
        } catch let err {
            error = err.userFacingMessage
        }
        saving = false
    }
}
