import SwiftUI

// ============================================================================
// 沉淀中心（月度工作 + 季度成果全功能版 · 筛选 / 搜索 / 全字段详情 / 跳转项目 / CRUD）
// ============================================================================

@MainActor
@Observable
final class SettlementVM {
    var canReadMonthly = true
    var canReadAchievements = true
    var monthly: [MonthlyTaskItem] = []
    var achievements: [AchievementFull] = []
    var departments: [DeptFull] = []
    var loading = false
    var error: String?
    var notice: String?

    var search = ""
    var monthlyLens = "all"     // all / open / risk / followup / done
    var achLens = "all"         // all / confirmed / draft / next_quarter

    func load() async {
        loading = (monthly.isEmpty && achievements.isEmpty); error = nil
        async let m: [MonthlyTaskItem] = canReadMonthly ? API.monthlyTasks() : []
        async let a: [AchievementFull] = canReadAchievements ? API.achievements() : []
        do {
            monthly = try await m
            achievements = try await a
        } catch let e {
            error = e.userFacingMessage
        }
        loading = false
    }

    func ensureDepartments() async {
        if departments.isEmpty { departments = (try? await API.departments()) ?? [] }
    }

    var filteredMonthly: [MonthlyTaskItem] {
        let q = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return monthly.filter { m in
            let lensOk: Bool = {
                switch monthlyLens {
                case "open": return m.status != "完成"
                case "risk": return m.status == "风险" || m.status == "阻塞中"
                case "followup": return m.needs_followup
                case "done": return m.status == "完成"
                default: return true
                }
            }()
            if !lensOk { return false }
            if q.isEmpty { return true }
            return (m.task ?? "").localizedCaseInsensitiveContains(q)
                || (m.owner_name ?? "").localizedCaseInsensitiveContains(q)
                || (m.month ?? "").localizedCaseInsensitiveContains(q)
                || (m.actual_result ?? "").localizedCaseInsensitiveContains(q)
        }
    }

    var filteredAchievements: [AchievementFull] {
        let q = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return achievements.filter { a in
            let lensOk: Bool = {
                switch achLens {
                case "confirmed": return a.achievement_status == "已确认"
                case "draft": return a.achievement_status == "草稿"
                case "next_quarter": return a.include_next_quarter
                default: return true
                }
            }()
            if !lensOk { return false }
            if q.isEmpty { return true }
            return (a.project_name ?? "").localizedCaseInsensitiveContains(q)
                || (a.owner_name ?? "").localizedCaseInsensitiveContains(q)
                || (a.quantified_result ?? "").localizedCaseInsensitiveContains(q)
                || (a.business_value ?? "").localizedCaseInsensitiveContains(q)
        }
    }
}

struct MonthlyAchievementView: View {
    @Environment(SessionManager.self) private var session
    @Environment(\.ability) private var ability
    @State private var vm = SettlementVM()
    @State private var seg: Int
    @State private var focusID: Int?

    init(initialSegment: Int = 0, focusID: Int? = nil) {
        _seg = State(initialValue: initialSegment == 1 ? 1 : 0)
        _focusID = State(initialValue: focusID)
    }
    @State private var selectedMonthly: MonthlyTaskItem?
    @State private var editingMonthly: MonthlyTaskItem?
    @State private var showCreateMonthly = false
    @State private var selectedAch: AchievementFull?
    @State private var editingAch: AchievementFull?
    @State private var showCreateAch = false
    @State private var presentationTask: Task<Void, Never>?

    private func prepareEditor(_ present: @escaping @MainActor () -> Void) {
        presentationTask?.cancel()
        presentationTask = Task { @MainActor in
            await vm.ensureDepartments()
            guard !Task.isCancelled else { return }
            present()
        }
    }

    var body: some View {
        Group {
            ScrollView {
                VStack(spacing: 14) {
                    if ability.can(.monthlyTaskRead) && ability.can(.achievementRead) {
                        Segmented(items: ["月度工作(\(vm.monthly.count))", "季度成果(\(vm.achievements.count))"], selection: $seg)
                    }

                    // 搜索与视角筛选
                    CardView(refined: true, padding: 10) {
                        VStack(spacing: 8) {
                            HStack(spacing: 6) {
                                Image(systemName: "magnifyingglass").font(.caption).foregroundStyle(Theme.textTertiary)
                                TextField(seg == 0 ? "搜索任务 / 负责人 / 月份" : "搜索成果 / 负责人 / 量化结果", text: $vm.search)
                                    .font(.caption).textInputAutocapitalization(.never)
                                if !vm.search.isEmpty {
                                    Button { vm.search = "" } label: { Image(systemName: "xmark.circle.fill").font(.caption).foregroundStyle(Theme.textTertiary) }
                                }
                            }
                            .padding(.horizontal, 8).frame(minHeight: 34)
                            .background(Theme.surface1).clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))

                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 6) {
                                    if seg == 0 {
                                        ForEach([("all", "全部"), ("open", "未完成"), ("risk", "风险"), ("followup", "需跟进"), ("done", "已完成")], id: \.0) { k, label in
                                            lensChip(label, active: vm.monthlyLens == k) { vm.monthlyLens = k }
                                        }
                                    } else {
                                        ForEach([("all", "全部"), ("confirmed", "已确认"), ("draft", "草稿"), ("next_quarter", "纳入下季")], id: \.0) { k, label in
                                            lensChip(label, active: vm.achLens == k) { vm.achLens = k }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if let note = vm.notice { InlineBanner(text: note, tone: .success) { vm.notice = nil } }
                    if let err = vm.error, (!vm.monthly.isEmpty || !vm.achievements.isEmpty) {
                        InlineBanner(text: err, tone: .warning) { vm.error = nil }
                    }

                    LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load(); openFocusedItem() } }, hasContent: !vm.monthly.isEmpty || !vm.achievements.isEmpty) {
                        if seg == 0 { monthlyList } else { achList }
                    }
                    Color.clear.frame(height: 84)
                }.padding(16).contentColumn()
            }
            .background(Theme.bgLayout)
            .navigationTitle("沉淀")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    if seg == 0 && ability.can(.monthlyTaskCreate) {
                        Button { prepareEditor { showCreateMonthly = true } } label: { Image(systemName: "plus") }
                    } else if seg == 1 && ability.can(.achievementCreate) {
                        Button { prepareEditor { showCreateAch = true } } label: { Image(systemName: "plus") }
                    }
                }
            }
            .refreshable { await vm.load() }
            .task {
                vm.canReadMonthly = ability.can(.monthlyTaskRead)
                vm.canReadAchievements = ability.can(.achievementRead)
                if !vm.canReadMonthly { seg = 1 }
                if !vm.canReadAchievements { seg = 0 }
                if vm.monthly.isEmpty && vm.achievements.isEmpty { await vm.load() }
                openFocusedItem()
            }
            .onGrowthDismiss {
                presentationTask?.cancel()
                focusID = nil
                selectedMonthly = nil
                editingMonthly = nil
                showCreateMonthly = false
                selectedAch = nil
                editingAch = nil
                showCreateAch = false
            }
            .sheet(item: $selectedMonthly) { m in
                MonthlyDetailSheet(
                    item: m,
                    canEdit: ability.can(.monthlyTaskUpdate) && canModifyItem(creatorId: m.creator_id, ownerName: m.owner_name),
                    canDelete: ability.can(.monthlyTaskDelete) && canModifyItem(creatorId: m.creator_id, ownerName: m.owner_name),
                    onEdit: {
                        selectedMonthly = nil
                        prepareEditor { editingMonthly = m }
                    },
                    onDelete: {
                        selectedMonthly = nil
                        Task {
                            do {
                                try await API.deleteMonthlyTask(m.id)
                                vm.notice = "已删除月度工作"
                                await vm.load()
                            } catch let err {
                                vm.error = err.userFacingMessage
                            }
                        }
                    }
                )
            }
            .sheet(isPresented: $showCreateMonthly) {
                MonthlyEditorSheet(departments: vm.departments, existing: nil, userDeptId: session.user?.dept_id, defaultOwner: session.user?.name) {
                    vm.notice = "月度工作已创建"; await vm.load()
                }
            }
            .sheet(item: $editingMonthly) { m in
                MonthlyEditorSheet(departments: vm.departments, existing: m, userDeptId: session.user?.dept_id, defaultOwner: session.user?.name) {
                    vm.notice = "月度工作已更新"; await vm.load()
                }
            }
            .sheet(item: $selectedAch) { a in
                AchievementDetailSheet(
                    item: a,
                    canEdit: ability.can(.achievementUpdate) && canModifyItem(creatorId: a.creator_id, ownerName: a.owner_name),
                    canDelete: ability.can(.achievementDelete) && canModifyItem(creatorId: a.creator_id, ownerName: a.owner_name),
                    onEdit: {
                        selectedAch = nil
                        prepareEditor { editingAch = a }
                    },
                    onDelete: {
                        selectedAch = nil
                        Task {
                            do {
                                try await API.deleteAchievement(a.id)
                                vm.notice = "已删除季度成果"
                                await vm.load()
                            } catch let err {
                                vm.error = err.userFacingMessage
                            }
                        }
                    }
                )
            }
            .sheet(isPresented: $showCreateAch) {
                AchievementEditorSheet(departments: vm.departments, existing: nil, userDeptId: session.user?.dept_id, defaultOwner: session.user?.name) {
                    vm.notice = "季度成果已创建"; await vm.load()
                }
            }
            .sheet(item: $editingAch) { a in
                AchievementEditorSheet(departments: vm.departments, existing: a, userDeptId: session.user?.dept_id, defaultOwner: session.user?.name) {
                    vm.notice = "季度成果已更新"; await vm.load()
                }
            }
        }
        .refinedSurface()
    }

    private func canModifyItem(creatorId: Int?, ownerName: String?) -> Bool {
        guard ability.isSelfScoped else { return true }
        guard let u = session.user else { return false }
        if let cid = creatorId { return cid == u.id }
        return ownerName == u.name
    }

    private func openFocusedItem() {
        guard let id = focusID, !Task.isCancelled, vm.error == nil else { return }
        focusID = nil
        if seg == 0 { selectedMonthly = vm.monthly.first { $0.id == id } }
        else { selectedAch = vm.achievements.first { $0.id == id } }
        if selectedMonthly == nil && selectedAch == nil { vm.error = "该记录已移除或不可见" }
    }

    private func lensChip(_ label: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button(label, action: action)
            .font(.caption2.weight(active ? .bold : .medium))
            .padding(.horizontal, 9).padding(.vertical, 5)
            .background(active ? Theme.accent : Theme.surface1)
            .foregroundStyle(active ? Theme.accentFg : Theme.textSecondary)
            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
            .buttonStyle(.plain)
    }

    private var monthlyList: some View {
        LazyVGrid(columns: .adaptiveTiles(minimum: 320), spacing: 12) {
            if vm.filteredMonthly.isEmpty { EmptyHint(icon: "calendar", text: "没有符合条件的月度工作") }
            ForEach(vm.filteredMonthly) { m in
                Button { selectedMonthly = m } label: {
                    CardView(refined: true, fillHeight: true) {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(alignment: .top) {
                                Text(m.task ?? m.category ?? "—").font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary).lineLimit(2).multilineTextAlignment(.leading)
                                Spacer()
                                if let s = m.status { StatusTag(s) }
                            }
                            HStack(spacing: 8) {
                                if let mo = m.month { Label(mo, systemImage: "calendar").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit() }
                                if let o = m.owner_name { Label(o, systemImage: "person").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                if m.needs_followup { StatusTag("需跟进", color: Theme.downSoftText) }
                                Spacer()
                                Text("\(m.completion_rate)%").font(.caption.weight(.bold)).foregroundStyle(Theme.rateTextColor(Double(m.completion_rate))).monospacedDigit()
                            }
                            if let g = m.goal, !g.isEmpty { Text("目标：\(g)").font(.caption2).foregroundStyle(Theme.textSecondary).lineLimit(2) }
                            if let r = m.actual_result, !r.isEmpty { Text("结果：\(r)").font(.caption).foregroundStyle(Theme.textPrimary).lineLimit(2) }
                        }
                    }
                }
                .buttonStyle(.plain)
            }
        }
    }

    private var achList: some View {
        LazyVGrid(columns: .adaptiveTiles(minimum: 320), spacing: 12) {
            if vm.filteredAchievements.isEmpty { EmptyHint(icon: "trophy", text: "没有符合条件的季度成果") }
            ForEach(vm.filteredAchievements) { a in
                Button { selectedAch = a } label: {
                    CardView(refined: true, fillHeight: true) {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(alignment: .top) {
                                Text(a.project_name ?? a.achievement_type ?? "成果").font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary).multilineTextAlignment(.leading)
                                Spacer()
                                if let p = a.priority { StatusTag(p, color: Theme.priorityColor(p)) }
                            }
                            if let q = a.quantified_result, !q.isEmpty {
                                Text(q).font(.caption.weight(.medium)).foregroundStyle(Theme.up).lineLimit(3)
                            }
                            if let v = a.business_value, !v.isEmpty {
                                Text(v).font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(2)
                            }
                            HStack(spacing: 6) {
                                if let t = a.achievement_type { StatusTag(t, color: Theme.graphite) }
                                if let st = a.achievement_status { StatusTag(st) }
                                if a.include_next_quarter { StatusTag("纳入下季", color: Theme.accent) }
                                Spacer()
                                if let o = a.owner_name { Text(o).font(.caption2).foregroundStyle(Theme.textTertiary) }
                            }
                        }
                    }
                }
                .buttonStyle(.plain)
            }
        }
    }
}

// MARK: - 月度工作详情与编辑

private struct MonthlyDetailSheet: View {
    let item: MonthlyTaskItem
    let canEdit: Bool
    let canDelete: Bool
    let onEdit: () -> Void
    let onDelete: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var confirmDelete = false

    var body: some View {
        NavigationStack {
            List {
                Section("基本概况") {
                    LabeledContent("月份", value: item.month ?? "—")
                    LabeledContent("部门", value: item.deptName.isEmpty ? "—" : item.deptName)
                    LabeledContent("负责人", value: item.owner_name ?? "—")
                    LabeledContent("分类", value: item.category ?? "—")
                    LabeledContent("状态", value: item.status ?? "—")
                    LabeledContent("完成度", value: "\(item.completion_rate)%")
                    if item.needs_followup { LabeledContent("跟进标记", value: "需要持续跟进") }
                    if let pid = item.project_id {
                        NavigationLink("查看关联重点工作 →") { ProjectDetailView(projectId: pid) }
                    }
                }
                Section("工作内容与复盘") {
                    textBlock("核心任务", item.task)
                    textBlock("月度目标", item.goal)
                    textBlock("预期产出", item.output)
                    textBlock("实际结果", item.actual_result)
                    textBlock("亮点总结", item.highlights)
                    textBlock("下月计划", item.next_month_plan)
                }
                if canEdit || canDelete {
                    Section {
                        if canEdit { Button("编辑月度工作") { onEdit() }.foregroundStyle(Theme.accent) }
                        if canDelete { Button("删除", role: .destructive) { confirmDelete = true } }
                    }
                }
            }
            .navigationTitle("月度工作详情")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } } }
            .onGrowthDismiss { confirmDelete = false }
            .alert("确认删除此条月度工作？", isPresented: $confirmDelete) {
                Button("取消", role: .cancel) {}
                Button("删除", role: .destructive) { onDelete() }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    @ViewBuilder private func textBlock(_ label: String, _ text: String?) -> some View {
        if let t = text, !t.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text(label).font(.caption2.weight(.semibold)).foregroundStyle(Theme.textTertiary)
                Text(t).font(.subheadline).foregroundStyle(Theme.textPrimary)
            }
            .padding(.vertical, 2)
        }
    }
}

private struct MonthlyEditorSheet: View {
    let departments: [DeptFull]
    let existing: MonthlyTaskItem?
    let userDeptId: Int?
    let defaultOwner: String?
    let onSaved: () async -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var deptId = 0
    @State private var month = String(CpsDatePreset.ymdString(Date()).prefix(7))
    @State private var owner = ""
    @State private var category = "核心项目"
    @State private var task = ""
    @State private var goal = ""
    @State private var actualResult = ""
    @State private var highlights = ""
    @State private var nextPlan = ""
    @State private var status = "进行中"
    @State private var rate = 50.0
    @State private var needsFollowup = false
    @State private var saving = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [String(deptId), month, owner, category, task,
         goal, actualResult, highlights, nextPlan, status,
         String(rate), String(needsFollowup)]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        deptId > 0 && !task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("归属信息") {
                    Picker("部门", selection: $deptId) { ForEach(departments) { Text($0.name).tag($0.id) } }
                    TextField("月份（YYYY-MM）", text: $month)
                    TextField("负责人", text: $owner)
                    TextField("分类", text: $category)
                    Picker("状态", selection: $status) {
                        ForEach(["进行中", "完成", "风险", "阻塞中", "未启动"], id: \.self) { Text($0).tag($0) }
                    }
                    HStack { Text("完成率 \(Int(rate))%"); Slider(value: $rate, in: 0...100, step: 5).tint(Theme.accent) }
                    Toggle("标记需跟进", isOn: $needsFollowup)
                }
                Section("详情内容") {
                    TextField("任务名称（必填）", text: $task)
                    TextField("月度目标", text: $goal)
                    TextField("实际结果", text: $actualResult)
                    TextField("亮点沉淀", text: $highlights)
                    TextField("下月计划", text: $nextPlan)
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
            }
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle(existing == nil ? "新增月度工作" : "编辑月度工作")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { Task { await save() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || !canSave)
                }
            }
            .onAppear {
                guard initialDraft == nil else { return }
                defer { initialDraft = draftValues }
                if let ex = existing {
                    deptId = ex.dept_id ?? userDeptId ?? departments.first?.id ?? 0
                    month = ex.month ?? month; owner = ex.owner_name ?? ""; category = ex.category ?? "核心项目"
                    task = ex.task ?? ""; goal = ex.goal ?? ""; actualResult = ex.actual_result ?? ""
                    highlights = ex.highlights ?? ""; nextPlan = ex.next_month_plan ?? ""
                    status = ex.status ?? "进行中"; rate = Double(ex.completion_rate); needsFollowup = ex.needs_followup
                } else {
                    deptId = userDeptId ?? departments.first?.id ?? 0
                    owner = defaultOwner ?? ""
                }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func save() async {
        guard !saving else { return }
        guard deptId > 0, !task.trimmingCharacters(in: .whitespaces).isEmpty else { error = "请填写部门和任务名称"; return }
        saving = true; error = nil
        var body: [String: JSONValue] = [
            "dept_id": JSONValue(deptId), "month": JSONValue(month), "owner_name": JSONValue(owner),
            "category": JSONValue(category), "task": JSONValue(task), "goal": JSONValue(goal),
            "actual_result": JSONValue(actualResult), "highlights": JSONValue(highlights),
            "next_month_plan": JSONValue(nextPlan), "status": JSONValue(status),
            "completion_rate": JSONValue(safeIntValue(rate)), "needs_followup": .bool(needsFollowup),
        ]
        if let updatedAt = existing?.updated_at {
            body["updated_at"] = JSONValue(updatedAt)
        }
        do {
            if let ex = existing { try await API.updateMonthlyTask(ex.id, body: body) }
            else { _ = try await API.createMonthlyTask(body) }
            await onSaved(); dismiss()
        } catch let e { error = e.userFacingMessage }
        saving = false
    }
}

// MARK: - 季度成果详情与编辑

private struct AchievementDetailSheet: View {
    let item: AchievementFull
    let canEdit: Bool
    let canDelete: Bool
    let onEdit: () -> Void
    let onDelete: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var confirmDelete = false

    var body: some View {
        NavigationStack {
            List {
                Section("基本属性") {
                    LabeledContent("项目/成果名", value: item.project_name ?? "—")
                    LabeledContent("部门", value: item.deptName.isEmpty ? "—" : item.deptName)
                    LabeledContent("季度", value: "\(item.year.map(String.init) ?? "") \(item.quarter ?? "")")
                    LabeledContent("类型", value: item.achievement_type ?? "—")
                    LabeledContent("优先级", value: item.priority ?? "—")
                    LabeledContent("状态", value: item.achievement_status ?? "—")
                    LabeledContent("负责人", value: item.owner_name ?? "—")
                    if let dt = item.completed_at { LabeledContent("完成时间", value: String(dt.prefix(10))) }
                    if let pid = item.project_id {
                        NavigationLink("查看关联重点工作 →") { ProjectDetailView(projectId: pid) }
                    }
                }
                Section("成果沉淀") {
                    if let d = item.description, !d.isEmpty { block("成果描述", d) }
                    if let q = item.quantified_result, !q.isEmpty { block("量化结果", q) }
                    if let v = item.business_value, !v.isEmpty { block("业务价值", v) }
                }
                if canEdit || canDelete {
                    Section {
                        if canEdit { Button("编辑季度成果") { onEdit() }.foregroundStyle(Theme.accent) }
                        if canDelete { Button("删除", role: .destructive) { confirmDelete = true } }
                    }
                }
            }
            .navigationTitle("季度成果详情")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } } }
            .onGrowthDismiss { confirmDelete = false }
            .alert("确认删除此季度成果？", isPresented: $confirmDelete) {
                Button("取消", role: .cancel) {}
                Button("删除", role: .destructive) { onDelete() }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func block(_ k: String, _ v: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(k).font(.caption2.weight(.semibold)).foregroundStyle(Theme.textTertiary)
            Text(v).font(.subheadline)
        }
    }
}

private struct AchievementEditorSheet: View {
    let departments: [DeptFull]
    let existing: AchievementFull?
    let userDeptId: Int?
    let defaultOwner: String?
    let onSaved: () async -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var deptId = 0
    @State private var quarter = ReportingPeriod.current().quarter
    @State private var year = ReportingPeriod.current().year
    @State private var projectName = ""
    @State private var achType = "业务增长"
    @State private var priority = "高"
    @State private var achStatus = "已确认"
    @State private var owner = ""
    @State private var desc = ""
    @State private var quantified = ""
    @State private var bizValue = ""
    @State private var includeNext = false
    @State private var saving = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [String(deptId), quarter, String(year), projectName, achType,
         priority, achStatus, owner, desc, quantified,
         bizValue, String(includeNext)]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        deptId > 0 && !projectName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("基本属性") {
                    Picker("部门", selection: $deptId) { ForEach(departments) { Text($0.name).tag($0.id) } }
                    Picker("季度", selection: $quarter) { ForEach(["Q1", "Q2", "Q3", "Q4"], id: \.self) { Text($0).tag($0) } }.pickerStyle(.segmented)
                    TextField("项目 / 成果名称（必填）", text: $projectName)
                    TextField("成果类型（如 业务增长 / 效率提升）", text: $achType)
                    Picker("优先级", selection: $priority) { ForEach(["高", "中", "低"], id: \.self) { Text($0).tag($0) } }.pickerStyle(.segmented)
                    Picker("状态", selection: $achStatus) { Text("已确认").tag("已确认"); Text("草稿").tag("草稿") }.pickerStyle(.segmented)
                    TextField("负责人", text: $owner)
                    Toggle("纳入下季度重点延续", isOn: $includeNext)
                }
                Section("价值描述") {
                    TextField("成果描述", text: $desc)
                    TextField("量化结果（如 GMV +32%）", text: $quantified)
                    TextField("业务价值", text: $bizValue)
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
            }
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle(existing == nil ? "新增季度成果" : "编辑季度成果")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { Task { await save() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || !canSave)
                }
            }
            .onAppear {
                guard initialDraft == nil else { return }
                defer { initialDraft = draftValues }
                if let ex = existing {
                    deptId = ex.dept_id ?? userDeptId ?? departments.first?.id ?? 0
                    quarter = ex.quarter ?? quarter; year = ex.year ?? year
                    projectName = ex.project_name ?? ""; achType = ex.achievement_type ?? "业务增长"
                    priority = ex.priority ?? "高"; achStatus = ex.achievement_status ?? "已确认"
                    owner = ex.owner_name ?? ""; desc = ex.description ?? ""
                    quantified = ex.quantified_result ?? ""; bizValue = ex.business_value ?? ""
                    includeNext = ex.include_next_quarter
                } else {
                    deptId = userDeptId ?? departments.first?.id ?? 0
                    owner = defaultOwner ?? ""
                }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func save() async {
        guard !saving else { return }
        guard deptId > 0, !projectName.trimmingCharacters(in: .whitespaces).isEmpty else { error = "请填写部门和名称"; return }
        saving = true; error = nil
        var body: [String: JSONValue] = [
            "dept_id": JSONValue(deptId), "year": JSONValue(year), "quarter": JSONValue(quarter),
            "project_name": JSONValue(projectName), "achievement_type": JSONValue(achType),
            "priority": JSONValue(priority), "achievement_status": JSONValue(achStatus),
            "owner_name": JSONValue(owner), "description": JSONValue(desc),
            "quantified_result": JSONValue(quantified), "business_value": JSONValue(bizValue),
            "include_next_quarter": .bool(includeNext),
        ]
        if let updatedAt = existing?.updated_at {
            body["updated_at"] = JSONValue(updatedAt)
        }
        do {
            if let ex = existing { try await API.updateAchievement(ex.id, body: body) }
            else { _ = try await API.createAchievement(body) }
            await onSaved(); dismiss()
        } catch let e { error = e.userFacingMessage }
        saving = false
    }
}
