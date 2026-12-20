import SwiftUI

/// 今日更新队列的纯逻辑（与 Web TodayPage 同口径），独立出来便于单测。
enum TodayQueue {
    enum Stat: String, CaseIterable, Identifiable {
        case pending, due, risk
        var id: String { rawValue }
        var title: String { switch self { case .pending: return "待更新"; case .due: return "今日到期"; case .risk: return "风险" } }
    }

    struct Group: Identifiable {
        let owner: String
        let items: [Project]
        var id: String { owner }
    }

    /// 时间轴只提供详情与旧服务回退依据，每个在列项目保留最新一条。
    static func updatedIDs(_ changes: [TodayChange], liveIDs: Set<Int>) -> [Int: TodayChange] {
        var m: [Int: TodayChange] = [:]
        for c in changes where c.table_name == "projects" {
            if let id = c.record_id, liveIDs.contains(id), m[id] == nil { m[id] = c }
        }
        return m
    }

    static func ownerName(_ p: Project) -> String {
        let o = (p.owner_name ?? "").trimmingCharacters(in: .whitespaces)
        return o.isEmpty ? "未指派" : o
    }

    private static let dayFmt: DateFormatter = {
        let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    static func isDueToday(_ p: Project, now: Date = Date(), calendar: Calendar = .current) -> Bool {
        guard p.status != "完成", let due = p.actionDueDate else { return false }
        dayFmt.timeZone = calendar.timeZone
        guard let d = dayFmt.date(from: String(due.prefix(10))) else { return false }
        return calendar.isDate(d, inSameDayAs: now)
    }

    static func isRisky(_ p: Project) -> Bool { ["风险", "需关注", "阻塞中"].contains(p.displayStatus) }

    /// 按负责人分组，保持管理优先级顺序：组按首次出现排，组内按原顺序
    static func groups(_ projects: [Project]) -> [Group] {
        var order: [String] = []
        var buckets: [String: [Project]] = [:]
        for p in projects {
            let o = ownerName(p)
            if buckets[o] == nil { order.append(o); buckets[o] = [] }
            buckets[o]?.append(p)
        }
        return order.map { Group(owner: $0, items: buckets[$0] ?? []) }
    }
}

@MainActor
@Observable
final class TodayVM {
    var projects: [Project] = []
    private(set) var updated: [Int: TodayChange] = [:]
    private(set) var updatedProjectIDs: Set<Int> = []
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var calibration: Task<Void, Never>?
    var loading = false
    var error: String?
    var stat: TodayQueue.Stat?
    var ownerFilter: String?
    var searchText = ""

    var hasActiveFilters: Bool {
        stat != nil || ownerFilter != nil || !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func clearFilters() {
        stat = nil; ownerFilter = nil; searchText = ""
    }

    func load() async {
        generation += 1
        let request = generation
        loading = projects.isEmpty; error = nil
        async let c = API.todayChangesResult()
        async let p = API.projects(sort: "priority")
        do {
            let (cv, pv) = try await (c, p)
            guard request == generation else { return }
            apply(cv, projects: pv)
        } catch let err {
            guard request == generation else { return }
            if err.invalidatesVisibleData { projects = []; updated = [:]; updatedProjectIDs = [] }
            // 空列表会被读成「都已更新」这类肯定断言，所以失败必须常驻提示
            error = err.userFacingMessage
        }
        loading = false
    }

    func apply(_ result: TodayChangesResult, projects: [Project]) {
        self.projects = projects
        let liveIDs = Set(projects.map(\.id))
        let timeline = TodayQueue.updatedIDs(result.changes, liveIDs: liveIDs)
        updatedProjectIDs = result.updatedProjectIds.map { liveIDs.intersection($0) } ?? Set(timeline.keys)
        updated = timeline.filter { updatedProjectIDs.contains($0.key) }
    }

    func didSave(_ project: Project) {
        generation += 1
        updatedProjectIDs.insert(project.id)
        updated[project.id] = nil
        calibration?.cancel()
        calibration = Task { [weak self] in
            guard !Task.isCancelled else { return }
            await self?.load()
        }
    }

    func isUpdated(_ p: Project) -> Bool { updatedProjectIDs.contains(p.id) }

    /// 部门/负责人/关键词筛选先作用于全部未完成项目；三格的数字跟着筛选走
    var scoped: [Project] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        return projects.filter { p in
            guard p.status != "完成" else { return false }
            if let ownerFilter, TodayQueue.ownerName(p) != ownerFilter { return false }
            if !q.isEmpty {
                let hit = p.name.localizedCaseInsensitiveContains(q)
                    || (p.owner_name ?? "").localizedCaseInsensitiveContains(q)
                    || p.deptName.localizedCaseInsensitiveContains(q)
                    || (p.type ?? "").localizedCaseInsensitiveContains(q)
                if !hit { return false }
            }
            return true
        }
    }
    var owners: [String] {
        var seen = Set<String>(); var out: [String] = []
        for p in projects where p.status != "完成" { let o = TodayQueue.ownerName(p); if seen.insert(o).inserted { out.append(o) } }
        return out
    }
    func count(_ s: TodayQueue.Stat) -> Int {
        switch s {
        case .pending: return scoped.filter { !isUpdated($0) }.count
        case .due: return scoped.filter { TodayQueue.isDueToday($0) }.count
        case .risk: return scoped.filter(TodayQueue.isRisky).count
        }
    }
    var visible: [Project] {
        return scoped.filter { p in
            switch stat {
            case .pending?: return !isUpdated(p)
            case .due?: return TodayQueue.isDueToday(p)
            case .risk?: return TodayQueue.isRisky(p)
            case nil: return true
            }
        }
    }
    var groups: [TodayQueue.Group] { TodayQueue.groups(visible) }
    /// 补更新队列 = 当前筛选下、展示顺序里还没更新的行
    var queue: [Project] { groups.flatMap(\.items).filter { !isUpdated($0) } }
    var doneCount: Int { scoped.count - count(.pending) }
}

/// 今日更新（对齐 Web /today，v1.106）：把还没更新的项目一条条补上。
/// 按负责人分组；行内「更新」只更新这一条，「开始补更新」进入队列（保存并下一条）。进度步长 1%。
struct TodayView: View {
    var showsClose = false
    @State private var vm = TodayVM()
    @Environment(\.ability) private var ability
    @Environment(\.dismiss) private var dismiss
    @State private var editing: [Project]?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var successTick = 0
    @State private var collapsed: Set<String> = []

    private var canUpdate: Bool { ability.can(.projectQuickUpdate) }

    var body: some View {
        ScrollView {
            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load() } }, hasContent: !vm.projects.isEmpty) {
                VStack(spacing: 14) {
                    header
                    statStrip
                    filterToolbar
                    let groups = vm.groups
                    if groups.isEmpty {
                        EmptyHint(icon: "checkmark.circle", text: vm.stat == .pending ? "今天的项目都已更新" : "没有符合条件的项目")
                    }
                    ForEach(groups) { g in group(g) }
                    Color.clear.frame(height: 84)
                }.padding(16).contentColumn()
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.bgLayout)
        .navigationTitle("今日更新")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if showsClose {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
            }
        }
        .refreshable { await vm.load() }
        .task { if vm.projects.isEmpty { await vm.load() } }
        .onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in editing = nil }
        .sensoryFeedback(.success, trigger: successTick)
        .sheet(item: Binding(get: { editing.map(EditBatch.init) }, set: { editing = $0?.projects })) { batch in
            QuickUpdateSheet(projects: batch.projects) { vm.didSave($0); successTick += 1 }
        }
        .refinedSurface()
    }

    private struct EditBatch: Identifiable {
        let projects: [Project]
        var id: String { projects.map { String($0.id) }.joined(separator: ",") }
    }

    private var header: some View {
        let queue = vm.queue
        return CardView(refined: true) {
            AdaptiveRow(spacing: 12) {
                DoneRing(done: vm.doneCount, total: vm.scoped.count)
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(vm.doneCount) / \(vm.scoped.count)").font(.title3.weight(.bold)).monospacedDigit()
                    Text("今日已更新").font(.caption).foregroundStyle(Theme.textSecondary)
                }
                Spacer()
                if canUpdate && !queue.isEmpty {
                    Button { editing = queue } label: {
                        Text("开始补更新 · \(queue.count) 条").font(.subheadline.weight(.semibold))
                    }
                    .buttonStyle(.borderedProminent).controlSize(.large).tint(Theme.accent)
                    .accessibilityLabel("开始补更新，共 \(queue.count) 条")
                }
            }
        }
    }

    private var statStrip: some View {
        AdaptiveRow {
            ForEach(TodayQueue.Stat.allCases) { s in
                let active = vm.stat == s
                Button { vm.stat = active ? nil : s } label: {
                    VStack(spacing: 2) {
                        Text("\(vm.count(s))").font(.headline).monospacedDigit()
                        Text(s.title).font(.caption2)
                    }
                    .frame(maxWidth: .infinity, minHeight: 52)
                    .background(active ? Theme.accent : Theme.bgCard)
                    .foregroundStyle(active ? Theme.accentFg : Theme.textPrimary)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radius).strokeBorder(Theme.border))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(s.title) \(vm.count(s)) 条")
                .accessibilityAddTraits(active ? .isSelected : [])
                .accessibilityHint(active ? "再点一次取消筛选" : "只看\(s.title)")
            }
        }
    }

    private var filterToolbar: some View {
        VStack(spacing: 8) {
            AdaptiveRow {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass").font(.caption).foregroundStyle(Theme.textTertiary)
                    TextField("搜索项目、负责人或部门", text: $vm.searchText)
                        .font(.footnote)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    if !vm.searchText.isEmpty {
                        Button { vm.searchText = "" } label: {
                            Image(systemName: "xmark.circle.fill").font(.body).foregroundStyle(Theme.textTertiary).touchTarget()
                        }.buttonStyle(.plain).accessibilityLabel("清空搜索")
                    }
                }
                .padding(.horizontal, 10).frame(minHeight: Theme.Spacing.touch)
                .background(Theme.bgCard)
                .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))

                if vm.owners.count > 1 {
                    Menu {
                        Button("全部负责人") { vm.ownerFilter = nil }
                        ForEach(vm.owners, id: \.self) { o in Button(o) { vm.ownerFilter = o } }
                    } label: {
                        Label(vm.ownerFilter ?? "负责人", systemImage: "person.2")
                            .font(.caption.weight(.medium))
                            .padding(.horizontal, 10).touchTarget()
                            .background(vm.ownerFilter != nil ? Theme.accent : Theme.bgCard)
                            .foregroundStyle(vm.ownerFilter != nil ? Theme.accentFg : Theme.textPrimary)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(vm.ownerFilter != nil ? Theme.accent : Theme.border))
                    }
                }
            }
            if vm.hasActiveFilters {
                HStack {
                    Text("当前筛选命中 \(vm.visible.count) 条")
                        .font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                    Spacer()
                    Button { vm.clearFilters(); successTick += 1 } label: {
                        Text("清除筛选").font(.footnote.weight(.semibold)).foregroundStyle(Theme.accent).touchTarget()
                    }
                }
            }
        }
    }

    private func group(_ g: TodayQueue.Group) -> some View {
        let pending = g.items.filter { !vm.isUpdated($0) }.count
        let isCollapsed = collapsed.contains(g.owner)
        return CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                Button {
                    withAnimation(reduceMotion ? nil : Motion.controlSnappy) {
                        if isCollapsed { collapsed.remove(g.owner) } else { collapsed.insert(g.owner) }
                    }
                } label: {
                    HStack {
                        Text(g.owner).font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                        Text(pending > 0 ? "待 \(pending)" : "已全部更新").font(.caption).foregroundStyle(Theme.textSecondary)
                        Spacer()
                        Image(systemName: "chevron.down").font(.caption).foregroundStyle(Theme.textTertiary)
                            .rotationEffect(.degrees(isCollapsed ? 0 : 180))
                    }.frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(g.owner)，\(pending > 0 ? "待更新 \(pending) 条" : "已全部更新")")
                .accessibilityHint(isCollapsed ? "展开" : "收起")
                if !isCollapsed {
                    ForEach(g.items) { p in
                        row(p)
                        if p.id != g.items.last?.id { Divider() }
                    }
                }
            }
        }
    }

    private func row(_ p: Project) -> some View {
        let change = vm.updated[p.id]
        let done = vm.isUpdated(p)
        let stale = ProjectStaleness.days(p)
        return HStack(alignment: .center, spacing: 10) {
            NavigationLink { ProjectDetailView(projectId: p.id) } label: {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Text(p.name).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary).lineLimit(2)
                        if TodayQueue.isDueToday(p) { StatusTag("今日到期", color: Theme.downSoft) }
                        if let carried = p.carriedOverLabel { StatusTag(carried, color: Theme.mute) }
                    }
                    HStack(spacing: 8) {
                        Text(p.progressText).font(.caption.weight(.semibold)).monospacedDigit().foregroundStyle(Theme.textSecondary)
                        StatusTag(p.displayStatus)
                        if done {
                            Label(change?.created_at.map(Self.hhmm) ?? "已更新", systemImage: "checkmark").font(.caption).foregroundStyle(Theme.feedbackSuccess)
                        } else if let stale, stale >= 3 {
                            Text("\(stale) 天未更新").font(.caption).foregroundStyle(Theme.downSoftText)
                        }
                    }
                    if let diffs = change?.diffs?.compactMap(\.text), !diffs.isEmpty {
                        Text(diffs.joined(separator: " · ")).font(.caption2).foregroundStyle(Theme.textTertiary).lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("\(p.name)，\(p.progressText)，\(p.displayStatus)，\(done ? "今天已更新" : "待更新")")
            if canUpdate {
                Button("更新") { editing = [p] }
                    .font(.footnote.weight(.semibold))
                    .buttonStyle(.bordered).tint(Theme.accent)
                    .frame(minHeight: 44)
                    .accessibilityLabel("更新 \(p.name)")
            }
        }
        .padding(.vertical, 2)
        .background(done ? Theme.feedbackSuccess.opacity(0.05) : Color.clear)
    }

    private static let isoFracFmt: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f
    }()
    private static let isoFmt = ISO8601DateFormatter()
    private static let hhmmFmt: DateFormatter = { let f = DateFormatter(); f.dateFormat = "HH:mm"; return f }()

    private static func hhmm(_ iso: String) -> String {
        guard let d = isoFracFmt.date(from: iso) ?? isoFmt.date(from: iso) else { return "已更新" }
        return hhmmFmt.string(from: d)
    }
}

private struct DoneRing: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let done: Int
    let total: Int
    var body: some View {
        let frac = total > 0 ? min(1, Double(done) / Double(total)) : 0
        ZStack {
            Circle().stroke(Theme.border, lineWidth: 5)
            Circle().trim(from: 0, to: frac).stroke(Theme.feedbackSuccess, style: StrokeStyle(lineWidth: 5, lineCap: .butt)).rotationEffect(.degrees(-90))
        }
        .animation(reduceMotion ? nil : Motion.settle, value: frac)
        .frame(width: 40, height: 40)
        .accessibilityHidden(true)
    }
}
