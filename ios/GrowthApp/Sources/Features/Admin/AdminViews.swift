import SwiftUI

// MARK: 用户管理
@MainActor
@Observable
final class UsersVM {
    var users: [ManagedUser] = []
    var loading = false
    var error: String?
    var toast: String?
    func load() async {
        loading = users.isEmpty; error = nil
        do { users = try await API.users() } catch let err { if err.invalidatesVisibleData { users = [] }; error = err.userFacingMessage }
        loading = false
    }
    func toggle(_ u: ManagedUser) async {
        do { try await API.toggleUser(u.id, enable: !u.isActive); await load() } catch { self.error = "操作失败" }
    }
    func resetPwd(_ u: ManagedUser) async {
        do { let p = try await API.resetUserPassword(u.id); toast = "已重置\(u.name)密码：\(p ?? "见后台")" } catch { toast = "重置失败" }
    }
}

struct UsersAdminView: View {
    @State private var vm = UsersVM()
    @Environment(\.ability) private var ability
    @State private var search = ""
    var filtered: [ManagedUser] {
        let q = search.trimmingCharacters(in: .whitespaces)
        return q.isEmpty ? vm.users : vm.users.filter { $0.name.contains(q) || $0.username.contains(q) }
    }
    var body: some View {
        Group {
        ScrollView {
            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load() } }, hasContent: !vm.users.isEmpty) {
                LazyVStack(spacing: 10) {
                    ForEach(filtered) { u in
                        CardView(refined: true) {
                            VStack(alignment: .leading, spacing: 8) {
                                HStack {
                                    Text(u.name).font(.subheadline.weight(.bold))
                                    Text("@\(u.username)").font(.caption2).foregroundStyle(Theme.textTertiary)
                                    Spacer()
                                    StatusTag(u.isActive ? "启用" : "禁用", color: u.isActive ? Theme.success : Theme.textTertiary)
                                }
                                HStack(spacing: 8) {
                                    StatusTag(u.displayRole, color: Theme.primary)
                                    Text(u.deptName).font(.caption2).foregroundStyle(Theme.textSecondary)
                                    if let cps = u.cps_role { StatusTag("CPS:\(cps)", color: Theme.teal) }
                                    if let aso = u.aso_role { StatusTag("ASO:\(aso)", color: Theme.purple) }
                                    Spacer()
                                }
                                // username == "admin" 的判断保留：它忠实镜像了服务端
                                // userController.js:215「不能禁用超级管理员账号」的真实守卫。
                                // 权限门控是另一层——supervisor 有 user.read 但没有 user.disable /
                                // user.reset_password，此前这两个按钮对它是必然 403。
                                if u.username != "admin" {
                                    HStack(spacing: 10) {
                                        Button(u.isActive ? "禁用" : "启用") { Task { await vm.toggle(u) } }
                                            .font(.caption).buttonStyle(.bordered).tint(Theme.accent)   // 「禁用/启用」靠文案区分，不靠红绿
                                            .gatedAction(.userDisable, ability)
                                        Button("重置密码") { Task { await vm.resetPwd(u) } }
                                            .font(.caption).buttonStyle(.bordered).tint(Theme.accent)
                                            .gatedAction(.userResetPassword, ability)
                                    }
                                }
                            }
                        }
                    }
                    if filtered.isEmpty { EmptyHint(icon: "person.2", text: "没有用户") }
                    Color.clear.frame(height: 84)
                }.padding(16).contentColumn()
            }
        }
        .background(Theme.bgLayout)
        .navigationTitle("用户管理")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, prompt: "搜索用户")
        .refreshable { await vm.load() }
        .task { if vm.users.isEmpty { await vm.load() } }
        .onGrowthDismiss { vm.toast = nil }
        .alert("提示", isPresented: .constant(vm.toast != nil)) {
            Button("好") { vm.toast = nil }
        } message: { Text(vm.toast ?? "") }
            }.refinedSurface()
    }
}

// MARK: 部门管理
struct DeptsAdminView: View {
    @State private var depts: [DeptFull] = []
    @State private var loading = false
    @State private var error: String?
    var body: some View {
        Group {
        ScrollView {
            LoadStateView(isLoading: loading, error: error, retry: { Task { await load() } }, hasContent: !depts.isEmpty) {
                VStack(spacing: 10) {
                    ForEach(depts) { d in
                        CardView(refined: true) {
                            HStack {
                                ZStack { RoundedRectangle(cornerRadius: 10).fill(Theme.primary.opacity(0.12)).frame(width: 40, height: 40)
                                    Image(systemName: "building.2.fill").foregroundStyle(Theme.primary) }
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(d.name).font(.subheadline.weight(.semibold))
                                    Text(d.type == "manager" ? "管理组" : "业务组").font(.caption2).foregroundStyle(Theme.textTertiary)
                                }
                                Spacer()
                                VStack(alignment: .trailing) {
                                    Text("\(d.user_count)").font(.headline).foregroundStyle(Theme.primary)
                                    Text("成员").font(.caption2).foregroundStyle(Theme.textSecondary)
                                }
                            }
                        }
                    }
                    if depts.isEmpty { EmptyHint(icon: "building.2", text: "没有部门") }
                    Color.clear.frame(height: 84)
                }.padding(16).contentColumn()
            }
        }
        .background(Theme.bgLayout)
        .navigationTitle("部门管理")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
            }.refinedSurface()
    }
    private func load() async {
        loading = depts.isEmpty; error = nil
        do { depts = try await API.departments() } catch let err { if err.invalidatesVisibleData { depts = [] }; error = err.userFacingMessage }
        loading = false
    }
}

// MARK: 审计日志
struct AuditLogView: View {
    @State private var logs: [AuditLogItem] = []
    @State private var loading = false
    @State private var error: String?
    var body: some View {
        Group {
        ScrollView {
            LoadStateView(isLoading: loading, error: error, retry: { Task { await load() } }, hasContent: !logs.isEmpty) {
                VStack(spacing: 8) {
                    ForEach(logs) { l in
                        CardView(refined: true, padding: 12) {
                            HStack(spacing: 10) {
                                Circle().fill(actionColor(l.action)).frame(width: 8, height: 8)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("\(l.operator_name ?? "某人") \(actionLabel(l.action)) \(tableLabel(l.table_name))").font(.caption.weight(.medium))
                                    if let t = l.created_at { Text(fmtTime(t)).font(.caption2).foregroundStyle(Theme.textTertiary) }
                                }
                                Spacer()
                            }
                        }
                    }
                    if logs.isEmpty { EmptyHint(icon: "doc.plaintext", text: "暂无审计记录") }
                    Color.clear.frame(height: 84)
                }.padding(16).contentColumn()
            }
        }
        .background(Theme.bgLayout)
        .navigationTitle("审计日志")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
            }.refinedSurface()
    }
    private func load() async {
        loading = logs.isEmpty; error = nil
        do { logs = try await API.auditLogs() } catch let err { if err.invalidatesVisibleData { logs = [] }; error = err.userFacingMessage }
        loading = false
    }
    private func actionColor(_ a: String?) -> Color {
        switch a { case "create": return Theme.accent; case "delete": return Theme.graphite; default: return Theme.mute }
    }
    private func actionLabel(_ a: String?) -> String {
        switch a { case "create": return "新增"; case "update": return "修改"; case "delete": return "删除"; default: return a ?? "操作" }
    }
    private func tableLabel(_ t: String?) -> String {
        switch t {
        case "projects": return "项目"; case "kpis": return "指标"; case "achievements": return "成果"
        case "monthly_tasks": return "月度任务"; case "users": return "用户"; case "action_items": return "动作项"
        case "risk_register": return "风险"; case "report_assets": return "周报配图"; default: return t ?? "" }
    }
    private func fmtTime(_ s: String) -> String { String(s.prefix(19).replacingOccurrences(of: "T", with: " ")) }
}

// MARK: 季度归档管理（GET / POST / DELETE /archives）
struct ArchivesAdminView: View {
    @Environment(\.ability) private var ability
    @State private var items: [ArchiveItem] = []
    @State private var loading = false
    @State private var error: String?
    @State private var notice: String?
    @State private var filterModule = "all"
    @State private var showCreate = false
    @State private var pendingDelete: ArchiveItem?

    private static let modules: [(key: String, label: String)] = [
        ("all", "全部模块"),
        ("kpis", "核心指标"),
        ("projects", "重点工作"),
        ("monthly_tasks", "月度工作"),
        ("achievements", "季度成果"),
    ]

    private var filtered: [ArchiveItem] {
        guard filterModule != "all" else { return items }
        return items.filter { $0.module == filterModule }
    }

    var body: some View {
        ScrollView {
            LoadStateView(isLoading: loading, error: error, retry: { Task { await load() } }, hasContent: !items.isEmpty) {
                VStack(spacing: 12) {
                    if let notice {
                        InlineBanner(text: notice, tone: .info) { self.notice = nil }
                    }
                    PresetChipBar(values: Self.modules.map(\.key), selection: filterModule, title: { key in
                        Self.modules.first { $0.key == key }?.label ?? key
                    }) { filterModule = $0 }

                    if filtered.isEmpty {
                        EmptyHint(icon: "archivebox", text: "暂无归档记录")
                    } else {
                        ForEach(filtered) { item in
                            CardView(refined: true, padding: 12) {
                                HStack(alignment: .top, spacing: 10) {
                                    VStack(alignment: .leading, spacing: 4) {
                                        HStack(spacing: 6) {
                                            StatusTag(item.moduleLabel, color: Theme.accent)
                                            Text("\(item.year) \(item.quarter)")
                                                .font(.subheadline.weight(.bold)).monospacedDigit()
                                        }
                                        if let note = item.note, !note.isEmpty {
                                            Text(note).font(.caption).foregroundStyle(Theme.textSecondary)
                                                .fixedSize(horizontal: false, vertical: true)
                                        }
                                        if let at = item.archived_at, !at.isEmpty {
                                            Text("归档于 \(String(at.prefix(16)).replacingOccurrences(of: "T", with: " "))")
                                                .font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                        }
                                    }
                                    Spacer()
                                    Gated([.archiveDelete]) {
                                        Button("取消归档") { pendingDelete = item }
                                            .font(.caption.weight(.medium))
                                            .buttonStyle(.bordered).tint(Theme.accent)
                                    }
                                }
                            }
                        }
                    }
                    Color.clear.frame(height: 84)
                }
                .padding(16)
                .contentColumn()
            }
        }
        .background(Theme.bgLayout)
        .navigationTitle("季度归档")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Gated([.archiveCreate]) {
                    Button { showCreate = true } label: { Image(systemName: "plus") }
                        .accessibilityLabel("新增季度归档")
                }
            }
        }
        .refreshable { await load() }
        .task { if items.isEmpty { await load() } }
        .onGrowthDismiss { showCreate = false; pendingDelete = nil }
        .sheet(isPresented: $showCreate) {
            CreateArchiveSheet {
                notice = "已归档所选模块季度"
                await load()
            }
        }
        .confirmationDialog(
            "确认取消归档？",
            isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
            titleVisibility: .visible
        ) {
            if let item = pendingDelete {
                Button("取消归档（恢复可编辑）", role: .destructive) {
                    Task { await remove(item) }
                }
            }
            Button("保留归档", role: .cancel) { pendingDelete = nil }
        } message: {
            if let item = pendingDelete {
                Text("将解除「\(item.year) \(item.quarter) · \(item.moduleLabel)」的季度锁定。")
            }
        }
        .refinedSurface()
    }

    private func load() async {
        loading = items.isEmpty; error = nil
        do { items = try await API.archives() } catch let err {
            if err.invalidatesVisibleData { items = [] }
            error = err.userFacingMessage
        }
        loading = false
    }

    private func remove(_ item: ArchiveItem) async {
        pendingDelete = nil
        do {
            try await API.deleteArchive(item.id)
            notice = "已取消 \(item.year) \(item.quarter) \(item.moduleLabel) 归档"
            await load()
        } catch let err {
            error = err.userFacingMessage
        }
    }
}

private struct CreateArchiveSheet: View {
    @Environment(\.dismiss) private var dismiss
    let onSaved: () async -> Void
    @State private var module = "kpis"
    @State private var year = ReportingPeriod.current().year
    @State private var quarter = ReportingPeriod.current().quarter
    @State private var note = ""
    @State private var saving = false
    @State private var error: String?

    private static let moduleOptions: [(key: String, label: String)] = [
        ("kpis", "核心指标"),
        ("projects", "重点工作"),
        ("monthly_tasks", "月度工作"),
        ("achievements", "季度成果"),
    ]

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [module, String(year), quarter, note]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }

    var body: some View {
        NavigationStack {
            Form {
                Section("归档范围") {
                    Picker("模块", selection: $module) {
                        ForEach(Self.moduleOptions, id: \.key) { m in
                            Text(m.label).tag(m.key)
                        }
                    }
                    Stepper("年份：\(year) 年", value: $year, in: 2024...2030)
                    Picker("季度", selection: $quarter) {
                        ForEach(["Q1", "Q2", "Q3", "Q4"], id: \.self) { Text($0).tag($0) }
                    }.pickerStyle(.segmented)
                }
                Section("备注（可选）") {
                    TextField("例如：季度复盘锁定", text: $note)
                }
                if let error {
                    Section { Text(error).font(.caption).foregroundStyle(Theme.down) }
                }
            }
            .onAppear {
                guard initialDraft == nil else { return }
                initialDraft = draftValues
            }
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle("新增季度归档")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "提交中…" : "确认归档") { Task { await save() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving)
                }
            }
        }
        .refinedSurface()
    }

    private func save() async {
        guard !saving else { return }
        saving = true; error = nil
        defer { saving = false }
        do {
            let body: [String: JSONValue] = [
                "module": .string(module),
                "quarter": .string(quarter),
                "year": .int(year),
                "note": .string(note.trimmingCharacters(in: .whitespacesAndNewlines)),
            ]
            _ = try await API.createArchive(body)
            await onSaved()
            dismiss()
        } catch let err {
            error = err.userFacingMessage
        }
    }
}
