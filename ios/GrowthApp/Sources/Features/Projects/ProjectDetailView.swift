import SwiftUI

@MainActor
@Observable
final class ProjectDetailVM {
    var relations: ProjectRelations?
    var healthCheck: ProjectHealthCheckData?
    var loading = false
    var runningCheck = false
    var error: String?
    var checkError: String?
    let projectId: Int
    init(projectId: Int) { self.projectId = projectId }

    func load(allowAi: Bool = true) async {
        loading = (relations == nil); error = nil
        do {
            async let rel = API.projectRelations(projectId)
            async let hc: ProjectHealthCheckData? = allowAi ? (try? await API.projectHealthCheckLatest(projectId)) : nil
            relations = try await rel
            if let latestHc = await hc { healthCheck = latestHc }
        } catch let err {
            if err.invalidatesVisibleData { relations = nil }
            error = err.userFacingMessage
        }
        loading = false
    }

    func runHealthCheck() async {
        runningCheck = true; checkError = nil
        do { healthCheck = try await API.runProjectHealthCheck(projectId) }
        catch let err { checkError = err.userFacingMessage }
        runningCheck = false
    }

    // 动作项、建议序号和体检 ID 各自独立，避免三个接口恰好同号时互相阻塞。
    private(set) var actingIds: Set<Int> = []
    private(set) var adoptingIndices: Set<Int> = []
    private(set) var feedbackIds: Set<Int> = []

    func feedback(useful: Bool) async {
        guard let cid = healthCheck?.id, feedbackIds.insert(cid).inserted else { return }
        defer { feedbackIds.remove(cid) }
        do { healthCheck = try await API.feedbackProjectHealthCheck(projectId: projectId, checkId: cid, useful: useful) }
        catch let err { checkError = err.userFacingMessage }
    }

    func adoptSuggestion(index: Int) async {
        guard adoptingIndices.insert(index).inserted else { return }
        defer { adoptingIndices.remove(index) }
        guard let cid = healthCheck?.id else { return }
        do {
            try await API.adoptHealthCheckSuggestion(projectId: projectId, checkId: cid, index: index)
            await load(allowAi: true)
        } catch let err { checkError = err.userFacingMessage }
    }

    func toggleActionDone(_ item: ActionItem) async {
        guard actingIds.insert(item.id).inserted else { return }
        defer { actingIds.remove(item.id) }
        let next = item.status == "done" ? "in_progress" : "done"
        do {
            try await API.updateActionItem(item.id, body: ["status": JSONValue(next)])
            await load(allowAi: true)
        } catch let err { error = err.userFacingMessage }
    }
}

struct ProjectDetailView: View {
    @State private var vm: ProjectDetailVM
    @Environment(\.ability) private var ability
    @State private var showUpdate = false
    @State private var showAI = false
    @State private var showEdit = false
    @State private var showAddAction = false
    @State private var showAddRisk = false
    @State private var showAllLogs = false

    @State private var isVisible = false
    private let hasSheetAI: Bool

    init(projectId: Int, hasSheetAI: Bool = false) {
        self.hasSheetAI = hasSheetAI
        _vm = State(initialValue: ProjectDetailVM(projectId: projectId))
    }

    private var aiObject: AIRequestObject? {
        guard ability.can(.aiUse), let project = vm.relations?.project else { return nil }
        return AIRequestObject(page: "projects", projectId: project.id,
            year: project.goal_period?.year ?? project.year, quarter: project.goal_period?.quarter ?? project.quarter,
            label: project.name)
    }

    var body: some View {
        ScrollView {
            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load(allowAi: ability.can(.aiUse)) } }, hasContent: vm.relations != nil) {
                if let rel = vm.relations {
                    VStack(spacing: 16) {
                        header(rel.project)
                        if let c = rel.counts { countsBar(c) }
                        if ability.can(.aiUse) {
                            healthCheckCard
                        }
                        if let logs = rel.update_logs, !logs.isEmpty { updateLogs(logs) }
                        actionItemsSection(rel.action_items ?? [])
                        risksSection(rel.risks ?? [])
                        if let achs = rel.achievements, !achs.isEmpty { achievements(achs) }
                        if let tasks = rel.monthly_tasks, !tasks.isEmpty { monthlyTasks(tasks) }
                        Color.clear.frame(height: 80)
                    }.padding(16).readableColumn()
                }
            }
        }
        .background(Theme.bgLayout)
        .onAppear { isVisible = true }
        .onDisappear { isVisible = false }
        .preference(key: ActiveAIObjectKey.self, value: isVisible ? aiObject : nil)
        .navigationTitle(vm.relations?.project.name ?? "项目详情")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                if !hasSheetAI, ability.can(.aiUse), vm.relations != nil {
                    Button { showAI = true } label: { Image(systemName: "sparkles") }
                        .accessibilityLabel("向 AI 询问当前项目")
                }
                if ability.can(.projectUpdate) {
                    Button { showEdit = true } label: { Image(systemName: "slider.horizontal.3") }
                        .disabled(vm.relations == nil)
                        .accessibilityLabel("编辑项目详情")
                }
                Button { showUpdate = true } label: { Label("更新", systemImage: "square.and.pencil") }
                    .disabled(vm.relations == nil)
                    .gatedAction(.projectQuickUpdate, ability)
                    .accessibilityLabel("快速更新项目进度")
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in
            showAI = false; showUpdate = false; showEdit = false; showAddAction = false; showAddRisk = false
        }
        .sheet(isPresented: $showAI) {
            if let aiObject { AIChatPanel(currentObject: aiObject) }
        }
        .sheet(isPresented: $showUpdate) {
            if let p = vm.relations?.project {
                QuickUpdateSheet(projects: [p]) { _ in await vm.load(allowAi: ability.can(.aiUse)) }
            }
        }
        .sheet(isPresented: $showEdit) {
            if let p = vm.relations?.project {
                EditProjectSheet(project: p) { await vm.load(allowAi: ability.can(.aiUse)) }.formSheet()
            }
        }
        .sheet(isPresented: $showAddAction) {
            CreateActionItemSheet(sourceType: "project", sourceId: vm.projectId) {
                await vm.load(allowAi: ability.can(.aiUse))
            }
        }
        .sheet(isPresented: $showAddRisk) {
            CreateRiskSheet(projectId: vm.projectId) {
                await vm.load(allowAi: ability.can(.aiUse))
            }.formSheet()
        }
        .refreshable { await vm.load(allowAi: ability.can(.aiUse)) }
        .task { if vm.relations == nil { await vm.load(allowAi: ability.can(.aiUse)) } }
        .refinedSurface()
    }

    // MARK: - 项目体检 2.0 卡片

    private var healthCheckCard: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                AdaptiveRow {
                    SectionTitle(text: "项目体检 2.0")
                    if let hc = vm.healthCheck {
                        StatusTag("置信 \(hc.confidence)", color: hc.confidence == "高" ? Theme.up : Theme.graphite)
                        if hc.stale { StatusTag("数据已更新", color: Theme.feedbackWarning) }
                    }
                    Spacer()
                    Button {
                        Task { await vm.runHealthCheck() }
                    } label: {
                        if vm.runningCheck { ProgressView().controlSize(.small) }
                        else { Label(vm.healthCheck == nil ? "开始体检" : "重新体检", systemImage: "stethoscope").font(.caption.weight(.semibold)) }
                    }
                    .buttonStyle(.bordered).tint(Theme.accent)
                    .disabled(vm.runningCheck)
                }

                if let err = vm.checkError {
                    Text(err).font(.caption).foregroundStyle(Theme.feedbackError)
                }

                if let hc = vm.healthCheck {
                    if !hc.root_cause.isEmpty {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("根因研判").font(.caption2.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                            Text(hc.root_cause).font(.footnote).foregroundStyle(Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    if let ft = hc.followthrough, let note = ft.note, !note.isEmpty {
                        HStack(alignment: .top, spacing: 6) {
                            Image(systemName: ft.fulfilled == true ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                                .foregroundStyle(ft.fulfilled == true ? Theme.up : Theme.down)
                                .font(.caption)
                            Text("上轮兑现：\(note)").font(.caption).foregroundStyle(Theme.textSecondary)
                        }
                    }
                    if let gap = hc.gap_contribution, let note = gap.note, !note.isEmpty {
                        Text("缺口贡献：\(note)").font(.caption).foregroundStyle(Theme.textSecondary)
                    }
                    if !hc.suggestions.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("可执行建议（\(hc.suggestions.count)）").font(.caption2.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                            ForEach(Array(hc.suggestions.enumerated()), id: \.element.id) { idx, sug in
                                HStack(alignment: .top, spacing: 8) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(sug.title).font(.caption.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                                        HStack(spacing: 8) {
                                            if let o = sug.owner_name { Text("责任人 \(o)").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                            if let d = sug.due_date { Text("截止 \(d)").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit() }
                                        }
                                    }
                                    Spacer()
                                    if sug.action_item_id != nil {
                                        StatusTag("已采纳", color: Theme.feedbackSuccess)
                                    } else if ability.can(.actionItemCreate) {
                                        Button("转为动作") {
                                            Task { await vm.adoptSuggestion(index: idx) }
                                        }
                                        .disabled(vm.adoptingIndices.contains(idx))
                                        .font(.caption2.weight(.semibold))
                                        .buttonStyle(.borderedProminent).tint(Theme.accent)
                                    }
                                }
                                .padding(8)
                                .background(Theme.surface1)
                                .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            }
                        }
                    }
                    HStack(spacing: 10) {
                        Text(hc.generated_by == "ai" ? "AI 体检" : "规则体检").font(.caption2).foregroundStyle(Theme.textTertiary)
                        Spacer()
                        Button {
                            Task { await vm.feedback(useful: true) }
                        } label: {
                            Label("有用", systemImage: hc.feedback == "useful" ? "hand.thumbsup.fill" : "hand.thumbsup").font(.caption2)
                        }
                        .foregroundStyle(hc.feedback == "useful" ? Theme.accent : Theme.textSecondary)
                        Button {
                            Task { await vm.feedback(useful: false) }
                        } label: {
                            Label("一般", systemImage: hc.feedback == "not_useful" ? "hand.thumbsdown.fill" : "hand.thumbsdown").font(.caption2)
                        }
                        .foregroundStyle(hc.feedback == "not_useful" ? Theme.accent : Theme.textSecondary)
                    }
                    .disabled(!vm.feedbackIds.isEmpty)
                } else {
                    Text("尚未生成体检报告，点击「开始体检」诊断进展根因、上轮兑现与行动建议。")
                        .font(.caption).foregroundStyle(Theme.textTertiary)
                }
            }
        }
    }

    private func header(_ p: Project) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    StatusTag(p.displayStatus)
                    if let pr = p.priority { StatusTag(pr, color: Theme.priorityColor(pr)) }
                    if let carried = p.carriedOverLabel { StatusTag(carried, color: Theme.mute) }
                    Spacer()
                    if !p.isContinuous {
                        Text("\(p.progress_pct)%").bold().foregroundStyle(Theme.rateTextColor(Double(p.progress_pct))).monospacedDigit()
                    }
                }
                Text(p.isContinuous ? "持续运营 · 本期目标" : "一次性交付").font(.caption).foregroundStyle(Theme.textSecondary)
                if p.isContinuous { infoRow("本期目标", p.progressText) }
                if let value = p.displayProgress {
                    ProgressView(value: max(0, min(value, 100)), total: 100).tint(Theme.statusColor(p.displayStatus))
                        .accessibilityLabel(p.progressText)
                }
                if p.isContinuous, let reason = p.operating_status_reason { infoRow("评估依据", reason) }
                if let owner = p.owner_name { infoRow("负责人", owner) }
                if !p.memberNames.isEmpty { infoRow("协作人", p.memberNames.joined(separator: "、")) }
                if let due = p.actionDueDate { infoRow(p.isContinuous ? "下一步动作截止" : "交付截止", due) }
                infoRow("更新", staleText(p), color: ProjectStaleness.days(p).map { $0 >= 3 } == true ? Theme.downSoftText : Theme.textPrimary)
                if let g = p.goal, !g.isEmpty { infoRow("目标", g) }
                if let w = p.weekly_progress, !w.isEmpty { infoRow("本周进展", w) }
                if let n = p.next_action, !n.isEmpty { infoRow("下一步", n) }
                if let r = p.risk_desc, !r.isEmpty { infoRow("风险", r, color: Theme.down) }
                if let b = p.block_reason, !b.isEmpty { infoRow("阻塞", b, color: Theme.down) }
            }
        }
    }

    private func staleText(_ p: Project) -> String {
        guard let d = ProjectStaleness.days(p) else { return "从未更新" }
        return d == 0 ? "今天已更新" : "\(d) 天未更新"
    }

    private func infoRow(_ label: String, _ value: String, color: Color = Theme.textPrimary) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption2).foregroundStyle(Theme.textSecondary)
            Text(value).font(.subheadline).foregroundStyle(color)
        }.frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func countsBar(_ c: RelationCounts) -> some View {
        HStack {
            countPill("动作", c.action_items, "checklist")
            countPill("风险", c.risks, "exclamationmark.triangle")
            countPill("成果", c.achievements, "trophy")
            countPill("日志", c.update_logs, "clock.arrow.circlepath")
        }
    }
    private func countPill(_ label: String, _ n: Int, _ icon: String) -> some View {
        VStack(spacing: 4) {
            Image(systemName: icon).foregroundStyle(Theme.accent).accessibilityHidden(true)
            Text("\(n)").font(.headline).monospacedDigit()
            Text(label).font(.caption2).foregroundStyle(Theme.textSecondary)
        }.frame(maxWidth: .infinity).padding(.vertical, 10).background(Theme.bgCard).clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(label) \(n) 条")
    }

    private func updateLogs(_ logs: [ProjectUpdateLog]) -> some View {
        CardView(refined: true) { VStack(alignment: .leading, spacing: 10) {
            SectionTitle(text: "更新日志", action: logs.count > 5 ? { showAllLogs.toggle() } : nil,
                         actionLabel: showAllLogs ? "收起" : "全部 \(logs.count) 条")
            ForEach(showAllLogs ? logs : Array(logs.prefix(5))) { l in
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(l.update_date ?? "—").font(.caption.weight(.semibold)).monospacedDigit()
                        if let s = l.status { StatusTag(s) }
                        Spacer()
                    }
                    if let text = l.historicalProgressText {
                        Text(text).font(.caption).foregroundStyle(Theme.textSecondary)
                    }
                    if let c = l.progress_content, !c.isEmpty {
                        Text(c).font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(4)
                    }
                    if let n = l.next_action, !n.isEmpty {
                        Text("下一步：\(n)").font(.caption2).foregroundStyle(Theme.textTertiary)
                    }
                }
                .accessibilityElement(children: .combine)
                if l.id != (showAllLogs ? logs : Array(logs.prefix(5))).last?.id { Divider() }
            }
        }}
    }

    private func actionItemsSection(_ items: [ActionItem]) -> some View {
        CardView(refined: true) { VStack(alignment: .leading, spacing: 8) {
            SectionTitle(
                text: "关联动作项（\(items.count)）",
                action: ability.can(.actionItemCreate) ? { showAddAction = true } : nil,
                actionLabel: "新增动作"
            )
            if items.isEmpty {
                Text("暂无关联动作项").font(.caption).foregroundStyle(Theme.textTertiary)
            } else {
                ForEach(items) { i in
                    HStack(spacing: 10) {
                        if ability.can(.actionItemUpdate) {
                            Button {
                                Task { await vm.toggleActionDone(i) }
                            } label: {
                                Image(systemName: i.status == "done" ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(i.status == "done" ? Theme.accent : Theme.textTertiary)
                            }
                            .buttonStyle(.plain)
                            .disabled(vm.actingIds.contains(i.id))
                        }
                        Text(i.title)
                            .font(.subheadline)
                            .strikethrough(i.status == "done")
                            .foregroundStyle(i.status == "done" ? Theme.textTertiary : Theme.textPrimary)
                        Spacer()
                        if let s = i.status { StatusTag(StatusLabels.actionItem(s)) }
                    }
                }
            }
        }}
    }

    private func risksSection(_ risks: [RiskItem]) -> some View {
        CardView(refined: true) { VStack(alignment: .leading, spacing: 8) {
            SectionTitle(
                text: "关联风险（\(risks.count)）",
                action: ability.can(.riskCreate) ? { showAddRisk = true } : nil,
                actionLabel: "登记风险"
            )
            if risks.isEmpty {
                Text("暂无关联风险").font(.caption).foregroundStyle(Theme.textTertiary)
            } else {
                ForEach(risks) { r in
                    HStack {
                        Text(r.title).font(.subheadline)
                        Spacer()
                        if let l = r.risk_level { StatusTag(StatusLabels.riskLevel(l), color: Theme.down) }
                    }
                    .accessibilityElement(children: .combine)
                }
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

    private func monthlyTasks(_ tasks: [ProjectMonthlyTask]) -> some View {
        CardView(refined: true) { VStack(alignment: .leading, spacing: 8) {
            SectionTitle(text: "月度任务")
            ForEach(tasks) { t in
                HStack {
                    Text(t.month ?? "—").font(.caption.weight(.semibold)).monospacedDigit()
                    Text(t.task ?? "—").font(.subheadline).lineLimit(1)
                    Spacer()
                    if let r = t.completion_rate { Text(Fmt.pct(r)).font(.caption).foregroundStyle(Theme.textSecondary) }
                }.accessibilityElement(children: .combine)
            }
        }}
    }
}

// MARK: - 编辑项目弹窗（带 updated_at 乐观锁）

private struct EditProjectSheet: View {
    @Environment(\.dismiss) private var dismiss
    let project: Project
    let onSaved: () async -> Void

    @State private var users: [UserOption] = []
    @State private var name: String
    @State private var ownerUserId: Int?
    @State private var ownerName: String
    @State private var priority: String
    @State private var status: String
    @State private var goal: String
    @State private var nextAction: String
    @State private var riskDesc: String
    @State private var saving = false
    @State private var error: String?

    init(project: Project, onSaved: @escaping () async -> Void) {
        self.project = project
        self.onSaved = onSaved
        _name = State(initialValue: project.name)
        _ownerUserId = State(initialValue: project.owner_user_id)
        _ownerName = State(initialValue: project.owner_name ?? "")
        _priority = State(initialValue: project.priority ?? "中")
        _status = State(initialValue: project.status)
        _goal = State(initialValue: project.goal ?? "")
        _nextAction = State(initialValue: project.next_action ?? "")
        _riskDesc = State(initialValue: project.risk_desc ?? "")
    }

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [name, String(ownerUserId ?? 0), ownerName, priority, status,
         goal, nextAction, riskDesc]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        isDirty
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("核心属性") {
                    TextField("项目名称", text: $name)
                    if !users.isEmpty {
                        Picker("负责人账号", selection: Binding(
                            get: { ownerUserId ?? 0 },
                            set: { uid in
                                ownerUserId = uid == 0 ? nil : uid
                                if let u = users.first(where: { $0.id == uid }) { ownerName = u.name }
                            }
                        )) {
                            Text("保留当前姓名").tag(0)
                            ForEach(users) { u in Text(u.name).tag(u.id) }
                        }
                    }
                    TextField("负责人姓名", text: $ownerName)
                    Picker("优先级", selection: $priority) {
                        Text("高").tag("高"); Text("中").tag("中"); Text("低").tag("低")
                    }
                    Picker("状态", selection: $status) {
                        ForEach(["未启动", "进行中", "合作中", "风险", "阻塞中", "完成"], id: \.self) { Text($0).tag($0) }
                    }
                }
                Section("目标与推进") {
                    TextField("项目目标", text: $goal, axis: .vertical).lineLimit(2...5)
                    TextField("下一步动作", text: $nextAction, axis: .vertical).lineLimit(2...4)
                    TextField("风险描述", text: $riskDesc, axis: .vertical).lineLimit(2...4)
                }
                if let error {
                    Section { Label(error, systemImage: "exclamationmark.circle").font(.caption).foregroundStyle(Theme.textPrimary) }
                }
            }
            .onAppear {
                guard initialDraft == nil else { return }
                initialDraft = draftValues
            }
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle("编辑项目")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "保存中…" : "保存") { Task { await save() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || !canSave || name.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .task { users = (try? await API.userOptions()) ?? [] }
        }
    }

    private func save() async {
        guard !saving else { return }
        saving = true; error = nil
        var body: [String: JSONValue] = [
            "name": JSONValue(name.trimmingCharacters(in: .whitespaces)),
            "owner_name": JSONValue(ownerName.trimmingCharacters(in: .whitespaces)),
            "priority": JSONValue(priority),
            "status": JSONValue(status),
            "goal": JSONValue(goal),
            "next_action": JSONValue(nextAction),
            "risk_desc": JSONValue(riskDesc),
        ]
        if let uid = ownerUserId { body["owner_user_id"] = JSONValue(uid) }
        do {
            try await API.updateProject(project.id, body: body, updatedAt: project.updated_at)
            await onSaved()
            dismiss()
        } catch let err {
            error = err.userFacingMessage
        }
        saving = false
    }
}
