import SwiftUI

@MainActor
@Observable
final class ProjectsVM {
    var projects: [Project] = []
    private(set) var loadedIDs: Set<Int>?
    var period = ReportingPeriod.current()
    var sortMode: String = "priority" // priority / updated
    var modeFilter: String = "all"    // all / continuous / delivery
    var loading = false
    var error: String?
    var search = ""
    var statusFilter: String? = nil

    @ObservationIgnored private var generation = 0

    func load() async {
        generation += 1
        let request = generation
        loading = projects.isEmpty; error = nil
        defer { if generation == request { loading = false } }
        do {
            let result = try await API.projects(period: period, sort: sortMode == "priority" ? "priority" : nil)
            guard generation == request, !Task.isCancelled else { return }
            projects = result
            loadedIDs = Set(result.map(\.id))
        } catch let err {
            guard generation == request, !Task.isCancelled else { return }
            if err.invalidatesVisibleData { projects = [] }
            error = err.userFacingMessage
        }
    }

    func selectPeriod(_ next: ReportingPeriod) async {
        guard next != period else { return }
        period = next
        projects = []
        await load()
    }

    func selectedID(_ id: Int?) -> Int? {
        guard let id, projects.contains(where: { $0.id == id }) else { return nil }
        return id
    }

    var sorted: [Project] {
        let q = search.trimmingCharacters(in: .whitespaces)
        var base = projects
        if modeFilter == "continuous" { base = base.filter { $0.isContinuous } }
        else if modeFilter == "delivery" { base = base.filter { !$0.isContinuous } }
        if !q.isEmpty {
            base = base.filter {
                $0.name.localizedCaseInsensitiveContains(q)
                    || ($0.owner_name ?? "").localizedCaseInsensitiveContains(q)
                    || $0.deptName.localizedCaseInsensitiveContains(q)
            }
        }
        if let s = statusFilter { base = base.filter { $0.displayStatus == s } }
        if sortMode == "updated" {
            return base.sorted { ($0.updated_at ?? "") > ($1.updated_at ?? "") }
        }
        return base.sorted { rank($0) < rank($1) }
    }

    private func rank(_ p: Project) -> Int {
        switch p.displayStatus { case "风险", "需关注": return 0; case "阻塞中": return 1; case "待评估": return 2; default: break }
        if !p.isContinuous && p.progress_pct < 60 { return 2 }
        return 3
    }

    var statusCounts: [(String, Int)] {
        Dictionary(grouping: projects, by: { $0.displayStatus }).map { ($0.key, $0.value.count) }.sorted { $0.1 > $1.1 }
    }
}

struct ProjectsView: View {
    @Environment(\.ability) private var ability
    @Environment(\.adaptiveTier) private var tier
    @State private var vm = ProjectsVM()
    @State private var showToday = false
    @State private var showCreate = false
    @State private var userSelectedProjectID: Int?
    @Environment(\.containerWidth) private var width
    @Environment(\.isCompactHeight) private var short
    @ScaledMetric(relativeTo: .caption) private var chipSize = Theme.FS.sub

    @Environment(\.dynamicTypeSize) private var typeSize

    static func canSplit(width: CGFloat, size: DynamicTypeSize) -> Bool {
        width >= (size.isAccessibilitySize ? Layout.wideMinWidth : 680)
    }

    private var useSplitView: Bool {
        Self.canSplit(width: width, size: typeSize)
    }

    // 默认预览仅存在于分栏。只有用户打开的项目才能成为窄屏导航目标。
    static func selection(userSelectedProjectID: Int?, splitFallbackID: Int?, split: Bool) -> Int? {
        userSelectedProjectID ?? (split ? splitFallbackID : nil)
    }

    private var visibleSelection: Int? {
        let rows = vm.sorted
        let explicit = vm.selectedID(userSelectedProjectID)
        return Self.selection(userSelectedProjectID: explicit, splitFallbackID: rows.first?.id, split: useSplitView)
    }

    private var compactSelection: Binding<Int?> {
        Binding(get: { useSplitView ? nil : visibleSelection },
                set: { if !useSplitView { userSelectedProjectID = $0 } })
    }

    var body: some View {
        Group {
            if width <= 0 {
                Color.clear
            } else if useSplitView {
                let selection = visibleSelection
                NavigationSplitView {
                    List {
                        Section {
                            periodPickerRow
                                .listRowInsets(EdgeInsets(top: 6, leading: 12, bottom: 4, trailing: 12))
                            filterChips
                                .listRowInsets(EdgeInsets(top: 4, leading: 12, bottom: 4, trailing: 12))
                        }
                        if let error = vm.error, !vm.projects.isEmpty {
                            StaleDataBanner(message: error, retry: { Task { await vm.load() } })
                                .listRowSeparator(.hidden)
                        }
                        ForEach(vm.sorted) { p in
                            Button { userSelectedProjectID = p.id } label: {
                                ProjectRow(project: p).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .listRowBackground(selection == p.id ? Theme.sel : Color.clear)
                            .accessibilityAddTraits(selection == p.id ? .isSelected : [])
                        }
                        if vm.projects.isEmpty, let error = vm.error, !vm.loading {
                            LoadStateView(isLoading: false, error: error, retry: { Task { await vm.load() } }) { EmptyView() }
                        } else if vm.sorted.isEmpty && !vm.loading {
                            EmptyHint(icon: "folder", text: "没有匹配的项目")
                        }
                    }
                    .listStyle(.sidebar)
                    .scrollDismissesKeyboard(.interactively)
                    .navigationTitle("项目推进")
                    .navigationBarTitleDisplayMode(short ? .inline : .automatic)
                    .toolbar { toolbarButtons }
                    .overlay { if vm.loading && vm.projects.isEmpty { ProgressView() } }
                    .navigationSplitViewColumnWidth(min: 260, ideal: tier.isWide ? 370 : 295, max: tier.isWide ? 440 : 320)
                } detail: {
                    NavigationStack {
                        if let id = selection {
                            ProjectDetailView(projectId: id).id(id).trackAdaptiveTier()
                        } else {
                            EmptyHint(icon: "sidebar.left", text: "从左侧选择一个项目")
                        }
                    }
                }
                .navigationSplitViewStyle(.balanced)
                // Duo 展开时仍可能上报 compact。只在已确认能放下列表与详情的分支启用双栏。
                .environment(\.horizontalSizeClass, .regular)
            } else {
                NavigationStack {
                    ScrollView {
                        VStack(spacing: 12) {
                            periodPickerRow
                            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load() } }, hasContent: !vm.projects.isEmpty) {
                                LazyVStack(spacing: 12) {
                                    filterChips
                                    ForEach(vm.sorted) { p in
                                        Button { userSelectedProjectID = p.id } label: {
                                            CardView(refined: true) { ProjectRow(project: p) }
                                        }.pressable()
                                    }
                                    if vm.sorted.isEmpty { EmptyHint(icon: "folder", text: "没有匹配的项目") }
                                    Color.clear.frame(height: 80)
                                }
                            }
                        }
                        .padding(16)
                        .contentColumn()
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .background(Theme.bgLayout)
                    .navigationTitle("项目推进")
                    .navigationBarTitleDisplayMode(short ? .inline : .automatic)
                    .toolbar { toolbarButtons }
                    .navigationDestination(item: compactSelection) { id in
                        ProjectDetailView(projectId: id).id(id)
                    }
                }
            }
        }
        // 搜索绑定由分栏和单栏的共同父级持有，折叠时不重建搜索会话。
        .searchable(text: $vm.search, prompt: "搜索项目 / 负责人 / 部门")
        .refreshable { await vm.load() }
        .task { if vm.projects.isEmpty { await vm.load() } }
        .onChange(of: vm.loadedIDs) { _, ids in
            // 仅成功取回的完整列表可撤销显式选择，搜索、临时空态和错误均不影响它。
            if let ids, let id = userSelectedProjectID, !ids.contains(id) { userSelectedProjectID = nil }
        }
        .onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in
            showToday = false; showCreate = false
        }
        .sheet(isPresented: $showToday) { NavigationStack { TodayView(showsClose: true) }.pageSheet() }
        .sheet(isPresented: $showCreate) {
            CreateProjectSheet(defaultPeriod: vm.period) { created in
                await vm.load()
                userSelectedProjectID = created.id
            }.formSheet()
        }
        .refinedSurface()
    }

    @ToolbarContentBuilder private var toolbarButtons: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Menu {
                Picker("模式", selection: $vm.modeFilter) {
                    Text("全部模式").tag("all")
                    Text("持续运营").tag("continuous")
                    Text("一次性交付").tag("delivery")
                }
                Picker("排序", selection: $vm.sortMode) {
                    Text("按风险优先级").tag("priority")
                    Text("按最近更新").tag("updated")
                }
            } label: {
                Image(systemName: vm.modeFilter == "all" ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
            }
            .accessibilityLabel("筛选与排序")

            Button { showToday = true } label: { Label("今日更新", systemImage: "checklist") }
                .accessibilityLabel("今日更新队列")

            Gated([.projectCreate]) {
                Button { showCreate = true } label: { Image(systemName: "plus") }
                    .accessibilityLabel("新建项目")
            }
        }
    }

    private var periodPickerRow: some View {
        VStack(alignment: .leading, spacing: 6) {
            ReportingPeriodBar(period: vm.period) { next in
                Task { await vm.selectPeriod(next) }
            }
            Text("\(vm.period.label) · 含往季承接项目")
                .font(.caption2).foregroundStyle(Theme.textTertiary)
        }
    }

    private var filterChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip("全部", vm.projects.count, active: vm.statusFilter == nil) { vm.statusFilter = nil }
                ForEach(vm.statusCounts, id: \.0) { s, n in
                    chip(s, n, active: vm.statusFilter == s, color: Theme.statusColor(s)) {
                        vm.statusFilter = (vm.statusFilter == s ? nil : s)
                    }
                }
            }
        }
    }

    private func chip(_ label: String, _ n: Int, active: Bool, color: Color = Theme.primary, _ tap: @escaping () -> Void) -> some View {
        Button(action: tap) {
            HStack(spacing: 5) {
                Text(label).font(.system(size: chipSize, weight: .medium))
                Text("\(n)").font(.system(size: chipSize, weight: .bold))
            }
            .padding(.horizontal, 12).padding(.vertical, 7)
            .frame(minWidth: 44, minHeight: 44)
            .background(active ? Theme.accent : color.opacity(0.10))
            .foregroundStyle(active ? Theme.accentFg : Theme.textPrimary)
            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(label)，\(n) 个项目")
        .accessibilityAddTraits(active ? .isSelected : [])
    }
}

// MARK: - 新建项目弹窗（对齐 POST /api/projects）

struct CreateProjectSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(SessionManager.self) private var session
    let defaultPeriod: ReportingPeriod
    let onCreated: (Project) async -> Void

    @State private var departments: [DeptFull] = []
    @State private var users: [UserOption] = []
    @State private var optionsError: String?
    @State private var defaultDept = 0
    @State private var defaultOwner: Int?
    @State private var defaultName = ""
    @State private var initialized = false
    private var isDirty: Bool {
        !name.isEmpty || type != "增长项目" || managementMode != "continuous" || priority != "高"
            || !goal.isEmpty || deptId != defaultDept || ownerUserId != defaultOwner || ownerName != defaultName
            || quarter != (defaultPeriod.isYear ? ReportingPeriod.current().quarter : defaultPeriod.quarter)
    }
    @State private var deptId: Int = 0
    @State private var name = ""
    @State private var type = "增长项目"
    @State private var managementMode = "continuous"
    @State private var ownerUserId: Int? = nil
    @State private var ownerName = ""
    @State private var priority = "高"
    @State private var quarter: String
    @State private var year: Int
    @State private var goal = ""
    @State private var saving = false
    @State private var error: String?

    init(defaultPeriod: ReportingPeriod, onCreated: @escaping (Project) async -> Void) {
        self.defaultPeriod = defaultPeriod
        _quarter = State(initialValue: defaultPeriod.isYear ? ReportingPeriod.current().quarter : defaultPeriod.quarter)
        _year = State(initialValue: defaultPeriod.year)
        self.onCreated = onCreated
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("基础信息") {
                    TextField("项目名称（必填）", text: $name)
                    TextField("项目类型（如 增长项目 / 渠道拓展）", text: $type)
                    Picker("管理模式", selection: $managementMode) {
                        Text("持续运营").tag("continuous")
                        Text("一次性交付").tag("delivery")
                    }
                    Picker("优先级", selection: $priority) {
                        Text("高").tag("高"); Text("中").tag("中"); Text("低").tag("低")
                    }
                }
                Section("归属与周期") {
                    if let optionsError {
                        DictionaryRetry(message: optionsError) { await loadOptions() }
                    }
                    if !departments.isEmpty {
                        Picker("归属部门", selection: $deptId) {
                            ForEach(departments) { d in Text(d.name).tag(d.id) }
                        }
                    }
                    if !users.isEmpty {
                        Picker("负责人", selection: Binding(
                            get: { ownerUserId ?? 0 },
                            set: { id in
                                ownerUserId = id == 0 ? nil : id
                                if let u = users.first(where: { $0.id == id }) { ownerName = u.name }
                            }
                        )) {
                            Text("手动填写").tag(0)
                            ForEach(users) { u in Text(u.name).tag(u.id) }
                        }
                    }
                    TextField("负责人姓名（必填）", text: $ownerName)
                    Picker("季度", selection: $quarter) {
                        ForEach(["Q1", "Q2", "Q3", "Q4"], id: \.self) { Text("\(String(year)) \($0)").tag($0) }
                    }
                }
                Section("项目目标") {
                    TextField("目标说明（可选）", text: $goal, axis: .vertical).lineLimit(3...6)
                }
                if let error {
                    Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) }
                }
            }
            .navigationTitle("新建项目")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "创建中…" : "创建") { Task { await submit() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || name.trimmingCharacters(in: .whitespaces).isEmpty || ownerName.trimmingCharacters(in: .whitespaces).isEmpty || deptId == 0)
                }
            }
            .interactiveDismissDisabled(saving || isDirty)
            .task { await loadOptions() }
        }
    }

    private func loadOptions() async {
        if !initialized {
            initialized = true
            if let me = session.user {
                defaultName = me.name
                defaultOwner = me.id
                ownerName = me.name
                ownerUserId = me.id
            }
        }
        async let ds = try? API.departments()
        async let us = try? API.userOptions()
        let (depts, options) = await (ds, us)
        if let depts {
            departments = depts
            if !depts.contains(where: { $0.id == deptId }) {
                defaultDept = depts.first(where: { $0.id == session.user?.dept_id })?.id ?? depts.first?.id ?? 0
                deptId = defaultDept
            }
        }
        if let options { users = options }
        if departments.isEmpty { optionsError = "未能获取可用部门" }
        else if options == nil || users.isEmpty { optionsError = "未能获取负责人列表，可手动填写" }
        else { optionsError = nil }
    }

    private func submit() async {
        saving = true; error = nil
        var body: [String: JSONValue] = [
            "dept_id": JSONValue(deptId),
            "type": JSONValue(type.trimmingCharacters(in: .whitespaces).isEmpty ? "重点项目" : type.trimmingCharacters(in: .whitespaces)),
            "name": JSONValue(name.trimmingCharacters(in: .whitespaces)),
            "owner_name": JSONValue(ownerName.trimmingCharacters(in: .whitespaces)),
            "quarter": JSONValue(quarter),
            "year": JSONValue(year),
            "priority": JSONValue(priority),
            "management_mode": JSONValue(managementMode),
            "status": JSONValue("进行中"),
        ]
        if let uid = ownerUserId { body["owner_user_id"] = JSONValue(uid) }
        let trimmedGoal = goal.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedGoal.isEmpty { body["goal"] = JSONValue(trimmedGoal) }
        do {
            let created = try await API.createProject(body)
            await onCreated(created)
            dismiss()
        } catch let err {
            error = err.userFacingMessage
        }
        saving = false
    }
}

struct ProjectRow: View {
    let project: Project
    @ScaledMetric(relativeTo: .caption) private var noteSize = Theme.FS.note
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    private var detailsLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 10))
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            AdaptiveRow {
                Text(project.name).font(.subheadline.weight(.semibold)).lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
                Spacer()
                if let carried = project.carriedOverLabel {
                    StatusTag(carried, color: Theme.mute)
                        .accessibilityLabel("往季承接项目，\(carried)")
                }
                StatusTag(project.displayStatus)
            }
            detailsLayout {
                if !project.deptName.isEmpty {
                    Label(project.deptName, systemImage: "building.2").font(.system(size: noteSize)).foregroundStyle(Theme.textSecondary)
                }
                if let owner = project.owner_name, !owner.isEmpty {
                    Label(project.memberNames.isEmpty ? owner : "\(owner) +\(project.memberNames.count)", systemImage: "person")
                        .font(.system(size: noteSize)).foregroundStyle(Theme.textSecondary)
                        .accessibilityLabel(project.memberNames.isEmpty ? "负责人 \(owner)" : "负责人 \(owner)，协作人 \(project.memberNames.joined(separator: "、"))")
                }
                if project.status != "完成", let stale = ProjectStaleness.days(project), stale >= 3 {
                    Text("\(stale) 天未更新").font(.system(size: noteSize)).foregroundStyle(Theme.downSoftText)
                }
                if !dynamicTypeSize.isAccessibilitySize { Spacer() }
                if !project.isContinuous {
                    Text("\(project.progress_pct)%").font(.system(size: noteSize, weight: .bold)).foregroundStyle(Theme.rateTextColor(Double(project.progress_pct))).monospacedDigit()
                }
            }
            if project.isContinuous {
                Text(project.progressText).font(.system(size: noteSize)).foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let progress = project.displayProgress {
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Theme.border).frame(height: 6)
                        Capsule().fill(Theme.statusColor(project.displayStatus)).frame(width: geo.size.width * CGFloat(max(0, min(progress, 100))) / 100, height: 6)
                    }
                }.frame(height: 6)
            }
        }
        .refinedSurface()
    }
}
