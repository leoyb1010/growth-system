import SwiftUI

// ============================================================================
// 全局搜索面板（GET /api/search?q=）
// 跨重点工作、核心指标、月度工作、季度成果实时检索，一键直达详情。
// ============================================================================

@MainActor
@Observable
final class GlobalSearchVM {
    var query = ""
    var results: [GlobalSearchItem] = []
    var loading = false
    var error: String?
    var hasSearched = false
    @ObservationIgnored private var task: Task<Void, Never>?

    @ObservationIgnored private var generation = 0
    private let search: @MainActor (String) async throws -> [GlobalSearchItem]

    init(search: @escaping @MainActor (String) async throws -> [GlobalSearchItem] = API.globalSearch) {
        self.search = search
    }

    func cancel() {
        generation += 1
        task?.cancel()
        task = nil
        loading = false
    }

    func scheduleSearch() {
        cancel()
        let request = generation
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        results = []; error = nil; hasSearched = false
        guard !trimmed.isEmpty else { return }
        loading = true
        task = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: 280_000_000) } catch { return }
            guard let self, request == self.generation else { return }
            await self.execute(trimmed, request: request)
        }
    }

    func execute(_ keyword: String) async {
        cancel()
        loading = true
        error = nil
        await execute(keyword, request: generation)
    }

    private func execute(_ keyword: String, request: Int) async {
        defer {
            if generation == request { loading = false; task = nil }
        }
        do {
            let response = try await search(keyword)
            guard generation == request, !Task.isCancelled else { return }
            results = response
            hasSearched = true
        } catch let err {
            guard generation == request, !Task.isCancelled else { return }
            error = err.userFacingMessage
        }
    }
}

struct GlobalSearchView: View {
    @State private var vm = GlobalSearchVM()
    @Environment(\.dismiss) private var dismiss
    @Environment(AppRouter.self) private var router
    @Environment(\.ability) private var ability

    var body: some View {
        NavigationStack {
            List {
                if vm.loading && vm.results.isEmpty {
                    HStack { Spacer(); ProgressView("搜索中…"); Spacer() }
                        .listRowBackground(Color.clear)
                } else if let err = vm.error {
                    Text(err).font(.footnote).foregroundStyle(Theme.feedbackError)
                } else if vm.hasSearched && vm.results.isEmpty {
                    EmptyHint(icon: "magnifyingglass", text: "未找到「\(vm.query)」相关记录")
                        .listRowBackground(Color.clear)
                } else if !vm.hasSearched {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("可跨模块检索").font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                        Text("输入项目名、负责人、核心指标、月度工作或季度成果关键词。").font(.caption).foregroundStyle(Theme.textTertiary)
                    }
                    .padding(.vertical, 8)
                    .listRowBackground(Color.clear)
                } else {
                    ForEach(vm.results, id: \.uniqueId) { item in
                        resultLink(item)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle("全局搜索")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $vm.query, placement: .navigationBarDrawer(displayMode: .always), prompt: "搜索项目 / 核心指标 / 月度工作 / 季度成果")
            .onChange(of: vm.query) { _, _ in vm.scheduleSearch() }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
            }
        }
        .onDisappear { vm.cancel() }
        .refinedSurface()
    }

    @ViewBuilder
    private func resultLink(_ item: GlobalSearchItem) -> some View {
        switch item.type {
        case "project" where ability.can(.projectRead):
            NavigationLink { ProjectDetailView(projectId: item.id) } label: { searchRow(item) }
        case "kpi" where ability.can(.kpiRead):
            NavigationLink { SearchKpiDetail(id: item.id) } label: { searchRow(item) }
        case "monthly_task" where ability.can(.monthlyTaskRead):
            NavigationLink { MonthlyAchievementView(initialSegment: 0, focusID: item.id) } label: { searchRow(item) }
        case "achievement" where ability.can(.achievementRead):
            NavigationLink { MonthlyAchievementView(initialSegment: 1, focusID: item.id) } label: { searchRow(item) }
        case "weekly_report" where ability.can(.weeklyReportRead):
            NavigationLink { WeeklyReportView(initialReportID: item.id) } label: { searchRow(item) }
        case "project", "kpi", "monthly_task", "achievement", "weekly_report":
            searchRow(item).disabled(true)
        default:
            Button { openNonProject(item) } label: { searchRow(item) }.buttonStyle(.plain)
        }
    }

    private func searchRow(_ item: GlobalSearchItem) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                StatusTag(item.typeLabel, color: tagColor(item.type))
                Text(item.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary).lineLimit(1)
                Spacer()
                if let sub = item.subtitle, !sub.isEmpty {
                    Text(sub).font(.caption2).foregroundStyle(Theme.textTertiary)
                }
            }
            if let meta = item.meta, !meta.isEmpty {
                Text(meta).font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(2)
            }
        }
        .padding(.vertical, 2)
    }

    private func tagColor(_ type: String) -> Color {
        switch type {
        case "project": return Theme.accent
        case "kpi": return Theme.up
        case "monthly_task": return Theme.graphite
        case "achievement": return Theme.upSoft
        case "weekly_report": return Theme.accent
        case "cps_channel", "cps_product": return Theme.graphite
        default: return Theme.mute
        }
    }

    private func openNonProject(_ item: GlobalSearchItem) {
        dismiss()
        switch item.type {
        case "cps_channel", "cps_product":
            if let url = item.url, router.open(url) { return }
            router.open(.cps(tab: "overview"))
        case "aso_keyword":
            if let url = item.url, router.open(url) { return }
            router.open(.asoTab("keywords"))
        default:
            if let url = item.url { router.open(url) }
        }
    }
}

/// KPI 没有按 id 查询的独立详情接口，使用搜索命中的编号定位，允许查看往季指标。
private struct SearchKpiDetail: View {
    let id: Int
    @State private var item: KpiItem?
    @State private var error: String?
    @State private var loading = true

    var body: some View {
        LoadStateView(isLoading: loading, error: error, retry: { Task { await load() } }, hasContent: item != nil) {
            if let item {
                List {
                    Section(item.indicator_name) {
                        LabeledContent("部门", value: item.deptName)
                        LabeledContent("期间", value: [item.year.map(String.init), item.quarter].compactMap { $0 }.joined(separator: " "))
                        LabeledContent("目标", value: Fmt.decimal(item.target, digits: 2) + (item.unit ?? ""))
                        LabeledContent("实际", value: Fmt.decimal(item.actual, digits: 2) + (item.unit ?? ""))
                        LabeledContent("完成率", value: Fmt.pct(item.completion_rate))
                        if let label = item.progress_label { LabeledContent("进度", value: label) }
                    }
                }
                .readableColumn()
            }
        }
        .navigationTitle("指标详情")
        .navigationBarTitleDisplayMode(.inline)
        .task { if item == nil { await load() } }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        error = nil
        do { item = try await API.searchKpi(id: id) }
        catch let err { error = err.userFacingMessage }
    }
}
