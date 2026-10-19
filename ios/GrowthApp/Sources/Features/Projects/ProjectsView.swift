import SwiftUI

@MainActor
@Observable
final class ProjectsVM {
    var projects: [Project] = []
    var loading = false
    var error: String?
    var search = ""
    var statusFilter: String? = nil

    func load() async {
        loading = projects.isEmpty; error = nil
        do { projects = try await API.projects() }
        catch let err {
            if err.invalidatesVisibleData { projects = [] }
            error = err.userFacingMessage
        }
        loading = false
    }

    var sorted: [Project] {
        let q = search.trimmingCharacters(in: .whitespaces)
        var base = projects
        if !q.isEmpty { base = base.filter { $0.name.contains(q) || ($0.owner_name ?? "").contains(q) || $0.deptName.contains(q) } }
        if let s = statusFilter { base = base.filter { $0.displayStatus == s } }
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
    @State private var vm = ProjectsVM()
    @State private var showToday = false
    /// iPad regular 宽度下的选中项（双栏）
    @State private var selected: Int?
    @Environment(\.horizontalSizeClass) private var hClass
    @ScaledMetric(relativeTo: .caption) private var chipSize = Theme.FS.sub

    var body: some View {
        Group {
            if hClass == .regular {
                // iPad：列表常驻 + 详情并排。分屏变 compact 时自动退回单栏 NavigationStack。
                NavigationSplitView {
                    List(selection: $selected) {
                        Section { periodCaption; filterChips.listRowInsets(EdgeInsets(top: 4, leading: 12, bottom: 4, trailing: 12)) }
                        ForEach(vm.sorted) { p in
                            ProjectRow(project: p).tag(p.id)
                        }
                        if vm.sorted.isEmpty && !vm.loading { EmptyHint(icon: "folder", text: vm.error ?? "没有匹配的项目") }
                    }
                    .listStyle(.sidebar)
                    .navigationTitle("项目推进")
                    .searchable(text: $vm.search, prompt: "搜索项目 / 负责人 / 部门")
                    .toolbar { todayButton }
                    .overlay { if vm.loading && vm.projects.isEmpty { ProgressView() } }
                    .navigationSplitViewColumnWidth(min: 320, ideal: 380, max: 460)
                } detail: {
                    NavigationStack {
                        if let id = selected {
                            ProjectDetailView(projectId: id).id(id)
                        } else {
                            EmptyHint(icon: "sidebar.left", text: "从左侧选择一个项目")
                        }
                    }
                }
            } else {
                NavigationStack {
                    ScrollView {
                        LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load() } }, hasContent: !vm.projects.isEmpty) {
                            // /projects 后端没有分页参数，返回的是全量列表；
                            // 用 LazyVStack 让离屏行不参与构建（每行都是带阴影的 CardView，急切构建代价不小）。
                            LazyVStack(spacing: 14) {
                                periodCaption
                                filterChips
                                ForEach(vm.sorted) { p in
                                    NavigationLink { ProjectDetailView(projectId: p.id) } label: {
                                        CardView(refined: true) { ProjectRow(project: p) }
                                    }.pressable()
                                }
                                if vm.sorted.isEmpty { EmptyHint(icon: "folder", text: "没有匹配的项目") }
                                Color.clear.frame(height: 80)
                            }.padding(16).contentColumn()
                        }
                    }
                    .background(Theme.bgLayout)
                    .navigationTitle("项目推进")
                    .searchable(text: $vm.search, prompt: "搜索项目 / 负责人 / 部门")
                    .toolbar { todayButton }
                }
            }
        }
        .refreshable { await vm.load() }
        .task { if vm.projects.isEmpty { await vm.load() } }
        .onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in showToday = false }
        .sheet(isPresented: $showToday) { NavigationStack { TodayView() } }
        .refinedSurface()
    }

    @ToolbarContentBuilder private var todayButton: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Button { showToday = true } label: { Label("今日更新", systemImage: "checklist") }
                .accessibilityLabel("今日更新队列")
        }
    }

    private var periodCaption: some View {
        Text("\(ReportingPeriod.current().label) · 含往季承接项目")
            .font(.caption).foregroundStyle(Theme.textSecondary)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var filterChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip("全部", vm.projects.count, active: vm.statusFilter == nil) { vm.statusFilter = nil }
                ForEach(vm.statusCounts, id: \.0) { s, n in
                    chip(s, n, active: vm.statusFilter == s, color: Theme.statusColor(s)) { vm.statusFilter = (vm.statusFilter == s ? nil : s) }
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

struct ProjectRow: View {
    let project: Project
    @ScaledMetric(relativeTo: .caption) private var noteSize = Theme.FS.note
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    private var detailsLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 10))
    }
    var body: some View {
        Group {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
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
                        Capsule().fill(Theme.statusColor(project.displayStatus)).frame(width: geo.size.width * CGFloat(max(0, min(progress,100)))/100, height: 6)
                    }
                }.frame(height: 6)
            }
        }
            }.refinedSurface()
    }
}
