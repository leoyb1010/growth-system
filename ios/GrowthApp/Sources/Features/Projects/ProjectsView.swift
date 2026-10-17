import SwiftUI

@MainActor
final class ProjectsVM: ObservableObject {
    @Published var projects: [Project] = []
    @Published var loading = false
    @Published var error: String?
    @Published var search = ""
    @Published var statusFilter: String? = nil

    func load() async {
        loading = projects.isEmpty; error = nil
        do { projects = try await API.projects() }
        catch let err { error = err.userFacingMessage }
        loading = false
    }

    var sorted: [Project] {
        let q = search.trimmingCharacters(in: .whitespaces)
        var base = projects
        if !q.isEmpty { base = base.filter { $0.name.contains(q) || ($0.owner_name ?? "").contains(q) || $0.deptName.contains(q) } }
        if let s = statusFilter { base = base.filter { $0.status == s } }
        return base.sorted { rank($0) < rank($1) }
    }
    private func rank(_ p: Project) -> Int {
        switch p.status { case "风险": return 0; case "阻塞中": return 1; default: break }
        if p.progress_pct < 60 { return 2 }
        return 3
    }
    var statusCounts: [(String, Int)] {
        Dictionary(grouping: projects, by: { $0.status }).map { ($0.key, $0.value.count) }.sorted { $0.1 > $1.1 }
    }
}

struct ProjectsView: View {
    @StateObject private var vm = ProjectsVM()
    @ScaledMetric(relativeTo: .caption) private var chipSize = Theme.FS.sub

    var body: some View {
        Group {
        NavigationStack {
            ScrollView {
                LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load() } }) {
                    // /projects 后端没有分页参数，返回的是全量列表；
                    // 用 LazyVStack 让离屏行不参与构建（每行都是带阴影的 CardView，急切构建代价不小）。
                    LazyVStack(spacing: 14) {
                        Text("\(ReportingPeriod.current().label) · 含往季承接项目")
                            .font(.caption).foregroundStyle(Theme.textSecondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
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
            .refreshable { await vm.load() }
            .task { if vm.projects.isEmpty { await vm.load() } }
        }
            }.refinedSurface()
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
                StatusTag(project.status)
            }
            detailsLayout {
                if !project.deptName.isEmpty {
                    Label(project.deptName, systemImage: "building.2").font(.system(size: noteSize)).foregroundStyle(Theme.textSecondary)
                }
                if let owner = project.owner_name, !owner.isEmpty {
                    Label(owner, systemImage: "person").font(.system(size: noteSize)).foregroundStyle(Theme.textSecondary)
                }
                if !dynamicTypeSize.isAccessibilitySize { Spacer() }
                Text("\(project.progress_pct)%").font(.system(size: noteSize, weight: .bold)).foregroundStyle(Theme.rateTextColor(Double(project.progress_pct))).monospacedDigit()
            }
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Theme.border).frame(height: 6)
                    Capsule().fill(Theme.statusColor(project.status)).frame(width: geo.size.width * CGFloat(min(project.progress_pct,100))/100, height: 6)
                }
            }.frame(height: 6)
        }
            }.refinedSurface()
    }
}
