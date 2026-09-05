import SwiftUI

@MainActor
final class ProjectDetailVM: ObservableObject {
    @Published var relations: ProjectRelations?
    @Published var loading = false
    @Published var error: String?
    @Published var saving = false
    let projectId: Int
    init(projectId: Int) { self.projectId = projectId }

    func load() async {
        loading = (relations == nil); error = nil
        do { relations = try await API.projectRelations(projectId) }
        catch let err { error = err.userFacingMessage }
        loading = false
    }

    /// 保存结果。`.conflict` 表示乐观锁撞车——此时不该关闭编辑面板，
    /// 而是就地刷新拿到新的 updated_at，让用户在最新数据上重做一次。
    enum SaveResult {
        case success
        case conflict(String)
        case failure(String)
    }

    func quickUpdate(progress: Int?, status: String?, weeklyProgress: String?) async -> SaveResult {
        saving = true; defer { saving = false }
        var fields: [String: JSONValue] = [:]
        if let progress { fields["progress_pct"] = JSONValue(progress) }
        if let status { fields["status"] = JSONValue(status) }
        if let weeklyProgress, !weeklyProgress.isEmpty { fields["weekly_progress"] = JSONValue(weeklyProgress) }
        guard !fields.isEmpty else { return .success }

        // 乐观锁令牌取自当前已加载的项目，服务端给什么就回什么，不做任何格式化。
        let token = relations?.project.updated_at
        do {
            try await API.quickUpdateProject(projectId, fields: fields, updatedAt: token)
            await load()
            return .success
        } catch let e as APIError {
            if e.httpStatus == 409 {
                await load()   // 拉最新版本，用户可在新数据上重试
                return .conflict(e.message)
            }
            return .failure(e.message)
        } catch let err {
            // 取消（userFacingMessage 为 nil）不当作失败展示，静默收场。
            guard let msg = err.userFacingMessage else { return .success }
            return .failure(msg)
        }
    }
}

struct ProjectDetailView: View {
    @StateObject private var vm: ProjectDetailVM
    @Environment(\.ability) private var ability
    @State private var showUpdate = false
    init(projectId: Int) { _vm = StateObject(wrappedValue: ProjectDetailVM(projectId: projectId)) }

    var body: some View {
        Group {
        ScrollView {
            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load() } }) {
                if let rel = vm.relations {
                    VStack(spacing: 16) {
                        header(rel.project)
                        if let c = rel.counts { countsBar(c) }
                        if let items = rel.action_items, !items.isEmpty { actionItems(items) }
                        if let risks = rel.risks, !risks.isEmpty { risksSection(risks) }
                        if let achs = rel.achievements, !achs.isEmpty { achievements(achs) }
                    }.padding(16).readableColumn()
                }
            }
        }
        .background(Theme.bgLayout)
        .navigationTitle(vm.relations?.project.name ?? "项目详情")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { showUpdate = true } label: { Label("更新", systemImage: "square.and.pencil") }
                    .disabled(vm.relations == nil)
                    .gatedAction(.projectQuickUpdate, ability)   // supervisor 是只读角色
            }
        }
        .sheet(isPresented: $showUpdate) {
            if let p = vm.relations?.project { QuickUpdateSheet(project: p, vm: vm) }
        }
        .task { if vm.relations == nil { await vm.load() } }
            }.refinedSurface()
    }

    private func header(_ p: Project) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                HStack { StatusTag(p.status); if let pr = p.priority { StatusTag(pr, color: Theme.priorityColor(pr)) }; Spacer(); Text("\(p.progress_pct)%").bold().foregroundStyle(Theme.rateColor(Double(p.progress_pct))) }
                ProgressView(value: Double(min(p.progress_pct, 100)), total: 100).tint(Theme.statusColor(p.status))
                if let owner = p.owner_name { infoRow("负责人", owner) }
                if let due = p.due_date { infoRow("截止", due) }
                if let g = p.goal, !g.isEmpty { infoRow("目标", g) }
                if let w = p.weekly_progress, !w.isEmpty { infoRow("本周进展", w) }
                if let n = p.next_action, !n.isEmpty { infoRow("下一步", n) }
                if let r = p.risk_desc, !r.isEmpty { infoRow("风险", r, color: Theme.danger) }
                if let b = p.block_reason, !b.isEmpty { infoRow("阻塞", b, color: Theme.danger) }
            }
        }
    }

    private func infoRow(_ label: String, _ value: String, color: Color = Theme.textPrimary) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption2).foregroundStyle(Theme.textSecondary)
            Text(value).font(.subheadline).foregroundStyle(color)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func countsBar(_ c: RelationCounts) -> some View {
        HStack {
            countPill("动作", c.action_items, "checklist")
            countPill("风险", c.risks, "exclamationmark.triangle")
            countPill("成果", c.achievements, "trophy")
            countPill("月度", c.monthly_tasks, "calendar")
        }
    }
    private func countPill(_ label: String, _ n: Int, _ icon: String) -> some View {
        VStack(spacing: 4) {
            Image(systemName: icon).foregroundStyle(Theme.primary)
            Text("\(n)").font(.headline)
            Text(label).font(.caption2).foregroundStyle(Theme.textSecondary)
        }.frame(maxWidth: .infinity).padding(.vertical, 10).background(Theme.bgCard).clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
    }

    private func actionItems(_ items: [ActionItem]) -> some View {
        CardView(refined: true) { VStack(alignment: .leading, spacing: 8) {
            SectionTitle(text: "关联动作项")
            ForEach(items) { i in
                HStack { Text(i.title).font(.subheadline); Spacer(); if let s = i.status { StatusTag(actionStatusLabel(s)) } }
            }
        }}
    }
    private func risksSection(_ risks: [RiskItem]) -> some View {
        CardView(refined: true) { VStack(alignment: .leading, spacing: 8) {
            SectionTitle(text: "关联风险")
            ForEach(risks) { r in
                HStack { Text(r.title).font(.subheadline); Spacer(); if let l = r.risk_level { StatusTag(l, color: Theme.danger) } }
            }
        }}
    }
    private func achievements(_ achs: [AchievementItem]) -> some View {
        CardView(refined: true) { VStack(alignment: .leading, spacing: 8) {
            SectionTitle(text: "关联成果")
            ForEach(achs) { a in
                VStack(alignment: .leading) {
                    Text(a.achievement_type ?? "成果").font(.subheadline).bold()
                    if let q = a.quantified_result { Text(q).font(.caption).foregroundStyle(Theme.textSecondary) }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
        }}
    }
    private func actionStatusLabel(_ s: String) -> String {
        switch s { case "pending": return "待办"; case "in_progress": return "进行中"; case "done": return "完成"; case "cancelled": return "取消"; default: return s }
    }
}

struct QuickUpdateSheet: View {
    let project: Project
    @ObservedObject var vm: ProjectDetailVM
    @Environment(\.dismiss) var dismiss
    @State private var progress: Double
    @State private var status: String
    @State private var weeklyProgress: String = ""
    @State private var error: String?
    @State private var isConflict = false

    private let statuses = ["未启动", "进行中", "合作中", "阻塞中", "风险", "完成"]

    init(project: Project, vm: ProjectDetailVM) {
        self.project = project; self.vm = vm
        _progress = State(initialValue: Double(project.progress_pct))
        _status = State(initialValue: project.status)
    }

    var body: some View {
        Group {
        NavigationStack {
            Form {
                Section("进度 \(Int(progress))%") {
                    Slider(value: $progress, in: 0...100, step: 5)
                }
                Section("状态") {
                    Picker("状态", selection: $status) {
                        ForEach(statuses, id: \.self) { Text($0).tag($0) }
                    }.pickerStyle(.menu)
                }
                Section("追加本周进展（可选）") {
                    TextEditor(text: $weeklyProgress).frame(minHeight: 80)
                }
                if let error {
                    Section {
                        Text(error).foregroundStyle(isConflict ? Theme.warning : Theme.danger).font(.caption)
                        if isConflict {
                            Text("已为你载入最新数据，再点一次「保存」即可按你的修改提交。")
                                .font(.caption2).foregroundStyle(Theme.textSecondary)
                        }
                    }
                }
            }
            .navigationTitle("更新项目")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        Task {
                            switch await vm.quickUpdate(progress: Int(progress), status: status, weeklyProgress: weeklyProgress) {
                            case .success:
                                dismiss()
                            case .conflict(let msg):
                                // 别人先改了：保留用户的输入，只刷新版本号，让他确认后再提交一次。
                                isConflict = true; error = msg
                            case .failure(let msg):
                                isConflict = false; error = msg
                            }
                        }
                    }.disabled(vm.saving)
                }
            }
        }
            }.refinedSurface()
    }
}
