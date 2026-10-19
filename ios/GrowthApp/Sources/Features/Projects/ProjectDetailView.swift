import SwiftUI

@MainActor
@Observable
final class ProjectDetailVM {
    var relations: ProjectRelations?
    var loading = false
    var error: String?
    let projectId: Int
    init(projectId: Int) { self.projectId = projectId }

    func load() async {
        loading = (relations == nil); error = nil
        do { relations = try await API.projectRelations(projectId) }
        catch let err {
            if err.invalidatesVisibleData { relations = nil }
            error = err.userFacingMessage
        }
        loading = false
    }
}

struct ProjectDetailView: View {
    @State private var vm: ProjectDetailVM
    @Environment(\.ability) private var ability
    @State private var showUpdate = false
    @State private var showAllLogs = false
    init(projectId: Int) { _vm = State(initialValue: ProjectDetailVM(projectId: projectId)) }

    var body: some View {
        ScrollView {
            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load() } }, hasContent: vm.relations != nil) {
                if let rel = vm.relations {
                    VStack(spacing: 16) {
                        header(rel.project)
                        if let c = rel.counts { countsBar(c) }
                        if let logs = rel.update_logs, !logs.isEmpty { updateLogs(logs) }
                        if let items = rel.action_items, !items.isEmpty { actionItems(items) }
                        if let risks = rel.risks, !risks.isEmpty { risksSection(risks) }
                        if let achs = rel.achievements, !achs.isEmpty { achievements(achs) }
                        if let tasks = rel.monthly_tasks, !tasks.isEmpty { monthlyTasks(tasks) }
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
                    .accessibilityLabel("快速更新项目进度")
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in showUpdate = false }
        .sheet(isPresented: $showUpdate) {
            if let p = vm.relations?.project {
                QuickUpdateSheet(projects: [p]) { _ in await vm.load() }
            }
        }
        .refreshable { await vm.load() }
        .task { if vm.relations == nil { await vm.load() } }
        .refinedSurface()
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
                if let r = p.risk_desc, !r.isEmpty { infoRow("风险", r, color: Theme.danger) }
                if let b = p.block_reason, !b.isEmpty { infoRow("阻塞", b, color: Theme.danger) }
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
            Image(systemName: icon).foregroundStyle(Theme.primary).accessibilityHidden(true)
            Text("\(n)").font(.headline)
            Text(label).font(.caption2).foregroundStyle(Theme.textSecondary)
        }.frame(maxWidth: .infinity).padding(.vertical, 10).background(Theme.bgCard).clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(label) \(n) 条")
    }

    /// 更新日志：quick-update 每次写一行（project_update_logs），最近的在上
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

    private func actionItems(_ items: [ActionItem]) -> some View {
        CardView(refined: true) { VStack(alignment: .leading, spacing: 8) {
            SectionTitle(text: "关联动作项")
            ForEach(items) { i in
                HStack { Text(i.title).font(.subheadline); Spacer(); if let s = i.status { StatusTag(StatusLabels.actionItem(s)) } }
                    .accessibilityElement(children: .combine)
            }
        }}
    }
    private func risksSection(_ risks: [RiskItem]) -> some View {
        CardView(refined: true) { VStack(alignment: .leading, spacing: 8) {
            SectionTitle(text: "关联风险")
            ForEach(risks) { r in
                HStack { Text(r.title).font(.subheadline); Spacer(); if let l = r.risk_level { StatusTag(StatusLabels.riskLevel(l), color: Theme.danger) } }
                    .accessibilityElement(children: .combine)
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
