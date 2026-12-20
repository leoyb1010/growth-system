import SwiftUI

// 风险台账列表（『我的→风险台账』与侧栏入口用，完整 CRUD + 级别/状态筛选）
@MainActor
@Observable
final class RiskListVM {
    var risks: [RiskItem] = []
    var total = 0
    var page = 1
    var statusFilter = "all" // all / open / monitoring / resolved
    var loading = false
    var loadingMore = false
    private var refreshing = false
    var error: String?
    @ObservationIgnored private var generation = 0

    var hasMore: Bool { risks.count < total }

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
            loading = risks.isEmpty
        } else {
            loadingMore = true
            targetPage = page + 1
        }
        error = nil
        let statusParam: String? = ["open", "monitoring"].contains(statusFilter) ? statusFilter : nil
        do {
            let resp = try await API.risks(page: targetPage, pageSize: 100, status: statusParam)
            guard req == generation else { return }
            if reset { risks = resp.items } else { risks.append(contentsOf: resp.items) }
            page = targetPage
            total = resp.total
        } catch let err {
            guard req == generation else { return }
            if reset && err.invalidatesVisibleData { risks = []; total = 0 }
            error = err.userFacingMessage
        }
        if req == generation {
            refreshing = false
            loading = false
            loadingMore = false
        }
    }

    func update(_ id: Int, status: String, mitigation: String?) async throws {
        var body: [String: JSONValue] = ["status": JSONValue(status)]
        if let mitigation { body["mitigation_plan"] = JSONValue(mitigation) }
        try await API.updateRisk(id, body: body)
        await load(reset: true)
    }

    var filtered: [RiskItem] {
        switch statusFilter {
        case "open": return risks.filter { $0.status == "open" }
        case "monitoring": return risks.filter { $0.status == "monitoring" }
        case "resolved": return risks.filter { $0.status == "mitigated" || $0.status == "closed" }
        default: return risks
        }
    }
}

struct RiskListView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.ability) private var ability
    @State private var vm = RiskListVM()
    @State private var showCreate = false
    @State private var editing: RiskItem?

    private let filters = [("all", "全部"), ("open", "待处理"), ("monitoring", "监控中"), ("resolved", "已缓解/关闭")]

    var body: some View {
        ScrollView {
            VStack(spacing: 12) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(filters, id: \.0) { key, title in
                            let active = vm.statusFilter == key
                            Button(title) {
                                guard vm.statusFilter != key else { return }
                                withAnimation(reduceMotion ? nil : Motion.quick) { vm.statusFilter = key }
                                vm.risks = []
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

                LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load() } }, hasContent: !vm.risks.isEmpty) {
                    LazyVStack(spacing: 12) {
                        if vm.filtered.isEmpty {
                            EmptyHint(icon: "checkmark.shield", text: "当前筛选下暂无风险项").padding(.top, 40)
                        }
                        ForEach(vm.filtered) { r in
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 8) {
                                    HStack(alignment: .top) {
                                        Text(r.title).font(.subheadline.weight(.semibold))
                                        Spacer()
                                        if let l = r.risk_level {
                                            StatusTag(StatusLabels.riskLevel(l), color: (l == "high" || l == "critical") ? Theme.down : Theme.downSoftText)
                                        }
                                    }
                                    if let d = r.description, !d.isEmpty {
                                        Text(d).font(.caption).foregroundStyle(Theme.textSecondary)
                                    }
                                    if let mp = r.mitigation_plan, !mp.isEmpty {
                                        Text("缓解预案：\(mp)").font(.caption).foregroundStyle(Theme.textPrimary)
                                            .padding(8)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                            .background(Theme.surface1)
                                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                                    }
                                    HStack(spacing: 8) {
                                        if let s = r.status { StatusTag(StatusLabels.riskStatus(s)) }
                                        if let pn = r.projectName { Label(pn, systemImage: "folder").font(.caption2).foregroundStyle(Theme.textSecondary).lineLimit(1) }
                                        if let on = r.ownerName { Label(on, systemImage: "person").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                        Spacer()
                                        if ability.can(.riskUpdate) {
                                            Button("更新") { editing = r }
                                                .font(.caption.weight(.semibold))
                                                .foregroundStyle(Theme.accent)
                                        }
                                    }
                                }
                            }
                        }
                        if vm.hasMore {
                            Button {
                                Task { await vm.load(reset: false) }
                            } label: {
                                if vm.loadingMore { ProgressView().controlSize(.small) }
                                else { Text("加载更多（已显示 \(vm.risks.count)/\(vm.total)）").font(.caption.weight(.semibold)) }
                            }
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .buttonStyle(.bordered).tint(Theme.accent)
                        }
                        Color.clear.frame(height: 60)
                    }
                }
            }
            .padding(16)
            .contentColumn()
        }
        .background(Theme.bgLayout)
        .navigationTitle("风险台账")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Gated([.riskCreate]) {
                    Button { showCreate = true } label: { Image(systemName: "plus") }
                        .accessibilityLabel("登记新风险")
                }
            }
        }
        .onGrowthDismiss { showCreate = false; editing = nil }
        .sheet(isPresented: $showCreate) {
            CreateRiskSheet { await vm.load() }.formSheet()
        }
        .sheet(item: $editing) { item in
            EditRiskSheet(risk: item) { status, mitigation in
                try await vm.update(item.id, status: status, mitigation: mitigation)
            }
        }
        .refreshable { await vm.load() }
        .task { if vm.risks.isEmpty { await vm.load() } }
        .refinedSurface()
    }
}

struct CreateRiskSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(SessionManager.self) private var session
    var projectId: Int? = nil
    let onCreated: () async -> Void

    @State private var users: [UserOption] = []
    @State private var title = ""
    @State private var desc = ""
    @State private var level = "high"
    @State private var mitigation = ""
    @State private var ownerId = 0
    @State private var saving = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [title, desc, level, mitigation, String(ownerId)]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }

    var body: some View {
        NavigationStack {
            Form {
                Section("风险描述") {
                    TextField("风险标题（至少 2 个字）", text: $title)
                    Picker("风险等级", selection: $level) {
                        Text("严重").tag("critical")
                        Text("高").tag("high")
                        Text("中").tag("medium")
                        Text("低").tag("low")
                    }
                    TextField("风险详情（可选）", text: $desc, axis: .vertical).lineLimit(2...4)
                }
                Section("责任与缓解方案") {
                    if !users.isEmpty {
                        Picker("责任人", selection: $ownerId) {
                            Text("未指定").tag(0)
                            ForEach(users) { u in Text(u.name).tag(u.id) }
                        }
                    }
                    TextField("缓解措施 / 兜底方案（可选）", text: $mitigation, axis: .vertical).lineLimit(2...5)
                }
                if let error {
                    Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) }
                }
            }
            .onAppear {
                guard initialDraft == nil else { return }
                ownerId = session.user?.id ?? 0
                initialDraft = draftValues
            }
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle("登记风险")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "提交中…" : "登记") { Task { await submit() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).count < 2)
                }
            }
            .task {
                users = (try? await API.userOptions()) ?? []
            }
        }
    }

    private func submit() async {
        guard !saving else { return }
        saving = true; error = nil
        var body: [String: JSONValue] = [
            "title": JSONValue(title.trimmingCharacters(in: .whitespacesAndNewlines)),
            "risk_level": JSONValue(level),
        ]
        if !desc.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { body["description"] = JSONValue(desc.trimmingCharacters(in: .whitespacesAndNewlines)) }
        if !mitigation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { body["mitigation_plan"] = JSONValue(mitigation.trimmingCharacters(in: .whitespacesAndNewlines)) }
        if ownerId > 0 { body["owner_id"] = JSONValue(ownerId) }
        if let projectId { body["project_id"] = JSONValue(projectId) }
        do {
            _ = try await API.createRisk(body)
            await onCreated()
            dismiss()
        } catch let err { error = err.userFacingMessage }
        saving = false
    }
}

private struct EditRiskSheet: View {
    @Environment(\.dismiss) private var dismiss
    let risk: RiskItem
    let onSave: (String, String?) async throws -> Void
    @State private var status: String
    @State private var mitigation: String
    @State private var saving = false
    @State private var error: String?

    init(risk: RiskItem, onSave: @escaping (String, String?) async throws -> Void) {
        self.risk = risk
        self.onSave = onSave
        _status = State(initialValue: risk.status ?? "open")
        _mitigation = State(initialValue: risk.mitigation_plan ?? "")
    }

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [status, mitigation]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        isDirty
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("风险") {
                    Text(risk.title).font(.subheadline.weight(.semibold))
                    Picker("状态", selection: $status) {
                        Text("待处理").tag("open")
                        Text("监控中").tag("monitoring")
                        Text("已缓解").tag("mitigated")
                        Text("已关闭").tag("closed")
                    }
                }
                Section("缓解预案") {
                    TextField("更新缓解措施或处置结果", text: $mitigation, axis: .vertical).lineLimit(3...6)
                }
                if let error {
                    Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) }
                }
            }
            .onAppear {
                guard initialDraft == nil else { return }
                initialDraft = draftValues
            }
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle("更新风险状态")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "保存中…" : "保存") {
                        Task { await save() }
                    }
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(saving || !canSave)
                }
            }
        }
        .formSheet()
    }

    private func save() async {
        guard !saving else { return }
        saving = true; error = nil
        do {
            try await onSave(status, mitigation.trimmingCharacters(in: .whitespacesAndNewlines))
            dismiss()
        } catch let err { error = err.userFacingMessage }
        saving = false
    }
}

// MARK: - 驾驶舱钻取：基于「项目」同一数据源过滤，保证数量与内容一致

enum ProjectFilterKind {
    case risk      // 状态=风险（与驾驶舱 risk_project_count 口径一致）
    case dueSoon   // 7天内到期且未完成（与 due_this_week_count 同口径，宽松到7天）
    case stale     // 久未更新（>=3天，与后端 /dashboard/top3 的 staleDate 阈值一致）
    case all

    var title: String {
        switch self { case .risk: return "风险项目"; case .dueSoon: return "即将到期"; case .stale: return "久未更新"; case .all: return "全部项目" }
    }
}

@MainActor
@Observable
final class FilteredProjectsVM {
    var all: [Project] = []
    var loading = false
    var error: String?
    @ObservationIgnored var quarter: String?
    @ObservationIgnored var year: Int?
    func load() async {
        loading = all.isEmpty; error = nil
        var period = ReportingPeriod.current()
        if let year { period.year = year }
        if let quarter { period.quarter = quarter } else if year != nil { period.mode = "year" }
        do { all = try await API.projects(period: period) }
        catch let err { if err.invalidatesVisibleData { all = [] }; error = err.userFacingMessage }
        loading = false
    }
    func filtered(_ kind: ProjectFilterKind) -> [Project] {
        switch kind {
        case .risk: return all.filter { $0.status == "风险" }
        case .dueSoon: return all.filter { p in
            guard let due = p.actionDueDate, p.status != "完成" else { return false }
            return daysUntil(due).map { $0 <= 7 } ?? false
        }
        case .stale: return all.filter { let d = staleDays($0.updated_at); return d >= 3 && d < 999 }
        case .all: return all
        }
    }
}

private enum DateParse {
    static let shanghaiTZ = TimeZone(identifier: "Asia/Shanghai") ?? .current
    static var shanghaiCal: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = shanghaiTZ
        return c
    }
    static let ymd: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = shanghaiTZ
        return f
    }()
    static let iso = ISO8601DateFormatter()
}

func daysUntil(_ dateStr: String?) -> Int? {
    guard let s = dateStr else { return nil }
    guard let d = DateParse.ymd.date(from: String(s.prefix(10))) else { return nil }
    let cal = DateParse.shanghaiCal
    let todayStart = cal.startOfDay(for: Date())
    let dueStart = cal.startOfDay(for: d)
    return cal.dateComponents([.day], from: todayStart, to: dueStart).day
}
func staleDays(_ dateStr: String?) -> Int {
    guard let s = dateStr else { return 999 }
    let d = DateParse.iso.date(from: s) ?? DateParse.ymd.date(from: String(s.prefix(10)))
    guard let date = d else { return 999 }
    return DateParse.shanghaiCal.dateComponents([.day], from: date, to: Date()).day ?? 999
}

struct FilteredProjectsView: View {
    let kind: ProjectFilterKind
    @ScaledMetric(relativeTo: .caption) private var noteSize = Theme.FS.note
    var quarter: String? = nil
    var year: Int? = nil
    @State private var vm = FilteredProjectsVM()
    var body: some View {
        ScrollView {
            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load() } }, hasContent: !vm.all.isEmpty) {
                let list = vm.filtered(kind)
                LazyVStack(spacing: 10) {
                    if list.isEmpty {
                        EmptyHint(icon: "checkmark.circle", text: "没有\(kind.title)").padding(.top, 40)
                    }
                    ForEach(list) { p in
                        NavigationLink { ProjectDetailView(projectId: p.id) } label: {
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 6) {
                                    ProjectRow(project: p)
                                    if kind == .dueSoon, let due = p.actionDueDate, let d = daysUntil(due) {
                                        Text(d < 0 ? "已逾期\(-d)天" : "剩 \(d) 天").font(.system(size: noteSize)).foregroundStyle(d < 0 ? Theme.down : Theme.downSoftText)
                                    }
                                    if kind == .stale {
                                        let sd = staleDays(p.updated_at)
                                        Text(sd < 999 ? "\(sd) 天未更新" : "从未更新").font(.system(size: noteSize)).foregroundStyle(Theme.textTertiary)
                                    }
                                }
                            }
                        }.pressable()
                    }
                    Color.clear.frame(height: 40)
                }.padding(16).contentColumn()
            }
        }
        .background(Theme.bgLayout)
        .navigationTitle(kind.title)
        .navigationBarTitleDisplayMode(.inline)
        .task { vm.quarter = quarter; vm.year = year; if vm.all.isEmpty { await vm.load() } }
        .refinedSurface()
    }
}
