import SwiftUI

// ============================================================================
// CPS 作战室（对齐 Web v1.110.0 CpsWarRoomTab）
// ----------------------------------------------------------------------------
// · 核心 KPI 4 瓷砖（昨日实收 / 新签 / 解约 / 本季 P50）
// · 每日分析师简报（支持管理员立即生成 + 数据覆盖度说明）
// · 三类洞察栏（待解决的问题 / 机会 / 需要你判断的），支持一键「转为事项」与「忽略」
// · 情景试算器（快捷档位 + 自定义日新签滑块防抖试算）+ 单客经济模型 LTV 卡
// · 事项台账（新建 / 改状态 / 填复盘结论）
// · 情报投喂站（粘贴文本或网址 → AI 整理草稿 → 编辑字段 → 确认入库）
// ============================================================================

// 复盘写入的是事项。只使用服务端的 action_id 绑定，不用标题或洞察 id 猜测事项。
struct WarRoomSnapshot: Decodable {
    let data: CpsWarRoomData
    let linkedActions: [Int: CpsWarRoomAction]

    private enum CodingKeys: String, CodingKey { case problems }
    private struct Link: Decodable {
        let id: Int
        let action_id: Int?
    }

    init(from decoder: Decoder) throws {
        data = try CpsWarRoomData(from: decoder)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let links = try? container.decode(LossyArray<Link>.self, forKey: .problems)
        let actions = data.actions ?? []
        var matches: [Int: CpsWarRoomAction] = [:]
        for link in links?.items ?? [] where link.id > 0 {
            guard let actionID = link.action_id, actionID > 0 else { continue }
            matches[link.id] = actions.first { $0.id == actionID }
        }
        linkedActions = matches
    }

    func pending(_ panel: WarRoomPanel) -> [CpsWarRoomInsight] {
        panel.items(in: data).filter { item in
            if panel == .problems, let action = linkedActions[item.id] {
                return ["open", "doing"].contains(action.status)
            }
            return item.isOpen
        }
    }
}

enum WarRoomPanel: String, Identifiable, CaseIterable {
    case brief = "今日简报"
    case problems = "待解决问题"
    case questions = "需要判断"
    case opportunities = "机会"

    var id: String { rawValue }
    var icon: String {
        switch self {
        case .brief: return "doc.text"
        case .problems: return "exclamationmark.circle"
        case .questions: return "questionmark.circle"
        case .opportunities: return "lightbulb"
        }
    }

    func items(in data: CpsWarRoomData) -> [CpsWarRoomInsight] {
        switch self {
        case .brief: return []
        case .problems: return data.problems ?? []
        case .questions: return data.questions ?? []
        case .opportunities: return data.opportunities ?? []
        }
    }

    static func preview(_ brief: CpsWarRoomBrief?) -> String {
        for text in [brief?.headline, brief?.body].compactMap({ $0 }) {
            let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
            let sentence = clean.prefix { !$0.isNewline && $0 != "。" }
            if !sentence.isEmpty { return String(sentence) }
        }
        return "今日尚未生成"
    }

    static func columns(width: CGFloat, accessible: Bool) -> Int {
        if accessible { return 1 }
        return width >= 680 ? 4 : 2
    }
}

struct WarRoomEntries: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let snapshot: WarRoomSnapshot
    let columns: Int
    let open: (WarRoomPanel) -> Void

    var body: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: columns), spacing: 10) {
            ForEach(WarRoomPanel.allCases) { panel in
                entry(panel)
            }
        }
    }

    private func entry(_ panel: WarRoomPanel) -> some View {
        let items = snapshot.pending(panel)
        let urgent = panel == .problems ? items.filter { $0.priority?.uppercased() == "P0" }.count : 0
        let title = panel == .brief ? panel.rawValue : "\(panel.rawValue) (\(items.count))"
        let preview = panel == .brief ? WarRoomPanel.preview(snapshot.data.brief) : (items.first?.title ?? "暂无待处理项")
        return Button { open(panel) } label: {
            VStack(alignment: .leading, spacing: 7) {
                HStack(spacing: 5) {
                    Image(systemName: panel.icon).foregroundStyle(urgent > 0 ? Theme.feedbackError : Theme.accent)
                    Text(title).fontWeight(.semibold).foregroundStyle(Theme.textPrimary)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(Theme.textTertiary)
                }
                .font(.footnote).minimumScaleFactor(0.8)
                HStack(spacing: 5) {
                    if urgent > 0 {
                        Text("P0 \(urgent)").fontWeight(.bold)
                            .foregroundStyle(Theme.feedbackError)
                            .padding(.horizontal, 4)
                            .background(Theme.feedbackError.opacity(0.09))
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            .layoutPriority(1)
                    }
                    Text(preview).foregroundStyle(Theme.textSecondary)
                }
                .font(.caption)
            }
            .lineLimit(typeSize.isAccessibilitySize ? nil : 1).monospacedDigit()
            .padding(11)
            .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
            .background(Theme.bgCard)
            .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
            .overlay(RoundedRectangle(cornerRadius: Theme.radius).strokeBorder(Theme.border))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title)，\(urgent > 0 ? "P0 \(urgent) 项，" : "")\(preview)")
    }
}

@MainActor
@Observable
final class CpsWarRoomVM {
    private(set) var snapshot: WarRoomSnapshot?
    var data: CpsWarRoomData? { snapshot?.data }
    @ObservationIgnored private var loadGeneration = 0
    var meta: CpsResearchMeta?
    var loading = false
    var runningBrief = false
    var error: String?
    var bannerMsg: String?

    // 情景试算
    var customDaily: Double = 200
    var scenarioResult: CpsWarRoomScenarioResult?
    var scenarioError: String?
    var scenarioLoading = false
    @ObservationIgnored private var scenarioTask: Task<Void, Never>?
    @ObservationIgnored private var scenarioGeneration = 0

    var sliderMaxDaily: Double {
        let base = data?.kpis?.new_sign ?? 500
        return max(3000, ceil((base * 3.0) / 100.0) * 100.0)
    }

    func load() async {
        loadGeneration += 1
        let generation = loadGeneration
        loading = (data == nil)
        error = nil
        defer { if generation == loadGeneration { loading = false } }
        do {
            async let wr = APIClient.shared.request("/cps/war-room", as: WarRoomSnapshot.self)
            async let rm = try? API.cpsResearchMeta()
            let val = try await wr
            let newMeta = await rm
            guard generation == loadGeneration, !Task.isCancelled else { return }
            meta = newMeta
            snapshot = val
            if let ns = val.data.kpis?.new_sign, ns > 0 {
                customDaily = min(sliderMaxDaily, max(10, (ns / 10).rounded() * 10))
            }
        } catch let err {
            guard generation == loadGeneration else { return }
            if err.invalidatesVisibleData { snapshot = nil; meta = nil }
            error = err.userFacingMessage
        }
    }

    func runNow() async {
        runningBrief = true
        bannerMsg = nil
        do {
            let res = try await API.cpsWarRoomRunNow()
            bannerMsg = "已更新简报（\(res.mode == "ai" ? "AI" : "规则") · \(res.items ?? 0) 条洞察）"
            await load()
        } catch let err {
            error = err.userFacingMessage
        }
        runningBrief = false
    }

    private(set) var actingIds: Set<Int> = []
    private(set) var updatingActionIds: Set<Int> = []

    func dismissInsight(_ id: Int) async {
        guard actingIds.insert(id).inserted else { return }
        defer { actingIds.remove(id) }
        do {
            try await API.cpsWarRoomUpdateInsight(id, status: "dismissed")
            await load()
        } catch let err {
            error = err.userFacingMessage
        }
    }

    func convertInsight(_ id: Int, title: String, ownerName: String?, reviewDate: String?) async throws {
        try await API.cpsWarRoomConvertInsight(id, title: title, ownerName: ownerName, reviewDate: reviewDate)
        await load()
    }

    func createAction(title: String, ownerName: String?, reviewDate: String?) async throws {
        try await API.cpsWarRoomCreateAction(title: title, ownerName: ownerName, reviewDate: reviewDate)
        await load()
    }

    func updateAction(_ id: Int, status: String? = nil, conclusion: String? = nil) async throws {
        guard updatingActionIds.insert(id).inserted else { throw APIError.local("事项正在更新") }
        defer { updatingActionIds.remove(id) }
        var patch: [String: JSONValue] = [:]
        if let status { patch["status"] = JSONValue(status) }
        if let conclusion { patch["review_conclusion"] = JSONValue(conclusion) }
        guard !patch.isEmpty else { return }
        try await API.cpsWarRoomUpdateAction(id, patch: patch)
        await load()
    }

    func runScenario(daily: Int, debounceMs: UInt64 = 300) {
        scenarioTask?.cancel()
        scenarioGeneration += 1
        let gen = scenarioGeneration
        scenarioTask = Task { [weak self] in
            if debounceMs > 0 { try? await Task.sleep(nanoseconds: debounceMs * 1_000_000) }
            guard !Task.isCancelled, let self, self.scenarioGeneration == gen else { return }
            self.scenarioLoading = true
            self.scenarioError = nil
            do {
                let res = try await API.cpsWarRoomScenario(daily: max(0, daily))
                guard !Task.isCancelled, self.scenarioGeneration == gen else { return }
                self.scenarioResult = res
            } catch is CancellationError {
                return
            } catch let err {
                guard self.scenarioGeneration == gen else { return }
                self.scenarioError = err.userFacingMessage
            }
            if self.scenarioGeneration == gen { self.scenarioLoading = false }
        }
    }
}

struct CpsWarRoomView: View {
    var refreshTick: Int = 0
    @Environment(\.ability) private var ability
    @State private var vm = CpsWarRoomVM()
    @Environment(\.containerWidth) private var width
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var panel: WarRoomPanel?
    @State private var problemReview: WarRoomReviewTarget?
    private var columns: Int { WarRoomPanel.columns(width: width, accessible: textSize.isAccessibilitySize) }
    @State private var convertTarget: CpsWarRoomInsight?
    @State private var showCreateAction = false
    @State private var reviewTarget: CpsWarRoomAction?
    @State private var showFeedSheet = false

    private var canWrite: Bool { ability.can(.cpsWrite) }
    private var canAdmin: Bool { ability.can(.cpsAdmin) && vm.data?.can_admin != false }

    var body: some View {
        VStack(spacing: 14) {
            LoadStateView(
                isLoading: vm.loading || (vm.data == nil && vm.error == nil),
                error: vm.error,
                retry: { Task { await vm.load() } },
                hasContent: vm.data != nil
            ) {
                if let snapshot = vm.snapshot {
                    let d = snapshot.data
                    VStack(spacing: 14) {
                        if let msg = vm.bannerMsg {
                            InlineBanner(text: msg, tone: .success) { vm.bannerMsg = nil }
                        }

                        kpiStrip(d)
                        WarRoomEntries(snapshot: snapshot, columns: columns) { panel = $0 }

                        AdaptiveTwoColumn(minTier: .duoExpanded, spacing: 14) {
                            scenarioSection(d)
                        } trailing: {
                            unitEconomicsSection(d.unit_economics)
                        }

                        actionsSection(d.actions ?? [])
                        feedQuickCard
                    }
                }
            }
        }
        .task { if vm.data == nil { await vm.load() } }
        .businessRefresh(revision: refreshTick) { await vm.load() }
        .onChange(of: refreshTick) { _, _ in Task { await vm.load() } }
        .onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in
            convertTarget = nil; problemReview = nil; panel = nil
            showCreateAction = false; reviewTarget = nil; showFeedSheet = false
        }
        .sheet(item: $panel, onDismiss: {
            convertTarget = nil
            problemReview = nil
        }) { selection in
            CompactReportSheet(title: selection.rawValue) {
                if let error = vm.error {
                    InlineBanner(text: error, tone: .warning)
                    Button("重新加载") { Task { await vm.load() } }
                }
                if let d = vm.data {
                    if selection == .brief {
                        if let msg = vm.bannerMsg {
                            InlineBanner(text: msg, tone: .success) { vm.bannerMsg = nil }
                        }
                        briefCard(d)
                    } else {
                        insightsSection(selection, data: d)
                    }
                }
            }
            .sheet(item: $convertTarget) { ins in
                WarRoomActionSheet(title: "转为跟进事项", initialTitle: ins.actionTitle) { title, owner, reviewDate in
                    try await vm.convertInsight(ins.id, title: title, ownerName: owner, reviewDate: reviewDate)
                }
            }
            .sheet(item: $problemReview) { target in
                reviewSheet(target)
            }
        }
        .sheet(isPresented: $showCreateAction) {
            WarRoomActionSheet(title: "新建作战室事项", initialTitle: "") { title, owner, reviewDate in
                try await vm.createAction(title: title, ownerName: owner, reviewDate: reviewDate)
            }
        }
        .sheet(item: $reviewTarget) { act in
            reviewSheet(.action(act))
        }
        .sheet(isPresented: $showFeedSheet) {
            CpsFeedStationSheet(meta: vm.meta) {
                vm.bannerMsg = "情报已入库，将在下轮作战室简报自动纳入上下文"
                Task { await vm.load() }
            }
        }
    }

    private func reviewSheet(_ target: WarRoomReviewTarget) -> some View {
        WarRoomReviewSheet(
            target: target,
            onPartialConvertDismiss: { Task { await vm.load() } }
        ) { id, conclusion in
            try await vm.updateAction(id, status: "done", conclusion: conclusion)
        }
    }

    // MARK: - KPI 4 瓷砖

    private func kpiStrip(_ d: CpsWarRoomData) -> some View {
        let k = d.kpis
        let q = k?.quarter
        return LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: columns), spacing: 10) {
            StatTile(
                label: "昨日实收",
                value: k?.actual_amount.map { "¥\(Fmt.money($0))" } ?? "—",
                sub: k?.actual_amount_vs_7d_pct.map { String(format: "较近7日 %+.1f%%", $0) },
                color: (k?.actual_amount_vs_7d_pct ?? 0) >= 0 ? Theme.up : Theme.down,
                icon: "yensign.circle"
            )
            StatTile(
                label: "昨日新签",
                value: k?.new_sign.flatMap { safeInt(from: $0) }.map { "\($0) 单" } ?? "—",
                sub: k?.new_sign_vs_7d_pct.map { String(format: "较近7日 %+.1f%%", $0) },
                color: (k?.new_sign_vs_7d_pct ?? 0) >= 0 ? Theme.up : Theme.down,
                icon: "person.badge.plus"
            )
            StatTile(
                label: "昨日解约",
                value: k?.terminate.flatMap { safeInt(from: $0) }.map { "\($0) 单" } ?? "—",
                sub: k?.terminate_per_new_pct.map { String(format: "占新签 %.1f%%", $0) },
                color: (k?.terminate_per_new_pct ?? 0) > 35 ? Theme.down : Theme.textPrimary,
                icon: "arrow.uturn.left.circle"
            )
            StatTile(
                label: "本季 P50",
                value: q?.p50.map { "¥\(Fmt.money($0))" } ?? "—",
                sub: q?.realized_pct.flatMap { safeInt(from: $0) }.map { "已落袋 \($0)%" },
                color: Theme.textPrimary,
                icon: "chart.line.uptrend.xyaxis"
            )
        }
    }

    // MARK: - 每日分析师简报

    private func briefCard(_ d: CpsWarRoomData) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .center, spacing: 8) {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 8) {
                            RoundedRectangle(cornerRadius: 2).fill(Theme.accent).frame(width: 4, height: 16)
                            Text("分析师简报").font(.headline.weight(.bold)).lineLimit(1)
                        }
                        HStack(spacing: 6) {
                            if let dt = d.brief?.brief_date {
                                Text(dt).font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                            }
                            if let mode = d.brief?.mode {
                                StatusTag(mode == "ai" ? "AI" : "规则", color: mode == "ai" ? Theme.accent : Theme.mute)
                            }
                        }
                    }
                    Spacer(minLength: 8)
                    if canAdmin {
                        Button {
                            Task { await vm.runNow() }
                        } label: {
                            if vm.runningBrief {
                                ProgressView().controlSize(.small)
                            } else {
                                Label("立即生成", systemImage: "sparkles")
                                    .font(.caption.weight(.semibold))
                                    .lineLimit(1)
                                    .fixedSize(horizontal: true, vertical: false)
                            }
                        }
                        .buttonStyle(.bordered).tint(Theme.accent)
                        .disabled(vm.runningBrief)
                    }
                }

                if let headline = d.brief?.headline, !headline.isEmpty {
                    Text(headline).font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                }
                if let body = d.brief?.body, !body.isEmpty {
                    Text(body).font(.footnote).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
                } else if d.brief?.headline?.isEmpty != false {
                    Text("今日尚未生成简报。")
                        .font(.footnote).foregroundStyle(Theme.textTertiary)
                }

                if let cov = d.coverage, !cov.isEmpty {
                    Divider()
                    Text("数据覆盖度").font(.footnote.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                    LazyVGrid(columns: .adaptiveTiles(minimum: 140, spacing: 8), spacing: 8) {
                        ForEach(cov) { item in
                            HStack(spacing: 4) {
                                Text(item.name ?? "—").font(.caption.weight(.medium))
                                Spacer(minLength: 2)
                                if let p = item.coverage_pct, let pct = safeInt(from: p) {
                                    Text("\(pct)%").font(.caption.monospacedDigit())
                                        .foregroundStyle(p >= 90 ? Theme.up : Theme.downSoftText)
                                }
                            }
                            .padding(8)
                            .background(Theme.surface1)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                        }
                    }
                }
            }
        }
    }

    // MARK: - 三栏洞察（问题 / 机会 / 待判断）

    @ViewBuilder
    private func insightsSection(_ selection: WarRoomPanel, data: CpsWarRoomData) -> some View {
        let list = selection.items(in: data)
        if list.isEmpty {
            EmptyHint(icon: "checkmark.seal", text: "当前分类暂无未处理洞察")
        } else {
            LazyVStack(spacing: 10) {
                ForEach(list) { item in
                    insightRow(item, isProblem: selection == .problems)
                }
            }
        }
    }

    private func insightRow(_ item: CpsWarRoomInsight, isProblem: Bool) -> some View {
        let linked = isProblem ? vm.snapshot?.linkedActions[item.id] : nil
        let isActionable = item.isOpen && linked == nil
        let review = isProblem ? WarRoomReviewTarget.review(for: item, linked: linked) : nil
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                if let pri = item.priority {
                    let pUpper = pri.uppercased()
                    let isTop = (pUpper == "P0" || pUpper == "HIGH")
                    StatusTag(pUpper, color: isTop && isProblem ? Theme.feedbackError : Theme.graphite)
                }
                Text(item.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                Spacer(minLength: 4)
                if let linked {
                    StatusTag(warRoomActionLabel(linked.status), color: Theme.accent)
                } else if item.status == "resolved" {
                    StatusTag("已解决", color: Theme.feedbackSuccess)
                } else if item.status == "converted" {
                    StatusTag("已转事项", color: Theme.accent)
                } else if let days = item.seen_days, days > 1 {
                    Text("连续\(days)天").font(.caption2).foregroundStyle(Theme.textSecondary)
                }
            }
            if let ev = item.evidence, !ev.isEmpty {
                Text(ev).font(.caption).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
            }
            if let amt = item.impact_amount {
                HStack(spacing: 6) {
                    Text("预估影响").font(.caption2).foregroundStyle(Theme.textTertiary)
                    Text(Fmt.signedMoney(amt)).font(.caption.weight(.bold)).monospacedDigit()
                        .foregroundStyle(amt >= 0 ? Theme.up : Theme.down)
                    if let m = item.impact_month { Text("(\(m))").font(.caption2).foregroundStyle(Theme.textTertiary) }
                }
            }
            if let sug = item.suggested_action, !sug.isEmpty {
                Text("建议：\(sug)").font(.caption).foregroundStyle(Theme.textPrimary)
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.bgCard)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
            }
            if let conclusion = linked?.review_conclusion, !conclusion.isEmpty {
                Text("复盘结论 · \(conclusion)").font(.footnote).foregroundStyle(Theme.textSecondary)
            }
            if canWrite && (isActionable || review != nil) {
                FlowLayout(spacing: 8) {
                    if let review {
                        Button("完成并复盘") { problemReview = review }
                            .buttonStyle(.borderedProminent).tint(Theme.accent)
                    }
                    if isActionable {
                        Button("转为事项") { convertTarget = item }
                            .buttonStyle(.bordered).tint(Theme.accent)
                        Button("忽略") { Task { await vm.dismissInsight(item.id) } }
                            .disabled(vm.actingIds.contains(item.id))
                            .foregroundStyle(Theme.textSecondary)
                    }
                }
                .font(.footnote.weight(.semibold))
            }
        }
        .padding(12)
        .background(Theme.surface1)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
        .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall).strokeBorder(Theme.border))
    }

    // MARK: - 情景试算器

    private func scenarioSection(_ d: CpsWarRoomData) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(text: "情景试算")
                if let presets = d.scenarios, !presets.isEmpty {
                    VStack(spacing: 8) {
                        ForEach(presets) { sc in
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(sc.label).font(.caption.weight(.semibold))
                                    if let m = sc.target_month {
                                        Text("目标月 \(m)").font(.caption2).foregroundStyle(Theme.textTertiary)
                                    }
                                }
                                Spacer()
                                VStack(alignment: .trailing, spacing: 2) {
                                    Text(sc.value.map { "¥\(Fmt.money($0))" } ?? "—").font(.subheadline.weight(.bold)).monospacedDigit()
                                    if let delta = sc.delta {
                                        Text(Fmt.signedMoney(delta)).font(.caption2.weight(.semibold)).monospacedDigit()
                                            .foregroundStyle(delta >= 0 ? Theme.up : Theme.down)
                                    }
                                }
                            }
                            .padding(8)
                            .background(Theme.surface1)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                        }
                    }
                }

                Divider()
                HStack {
                    Text("自定义日均新签").font(.caption).foregroundStyle(Theme.textSecondary)
                    Spacer()
                    Text("\(safeIntValue(vm.customDaily)) 单/日").font(.subheadline.weight(.bold)).monospacedDigit()
                }
                Slider(value: $vm.customDaily, in: 0...vm.sliderMaxDaily, step: 10) { editing in
                    if !editing { vm.runScenario(daily: safeIntValue(vm.customDaily), debounceMs: 120) }
                }
                .tint(Theme.accent)

                HStack(spacing: 8) {
                    PresetChipBar(values: [100, 300, 800, 2000], selection: safeIntValue(vm.customDaily), title: { "\($0)单" }) { value in
                        vm.customDaily = min(vm.sliderMaxDaily, Double(value))
                        vm.runScenario(daily: safeIntValue(vm.customDaily), debounceMs: 0)
                    }
                    if vm.scenarioLoading { ProgressView().controlSize(.small) }
                }

                if let err = vm.scenarioError {
                    Text(err).font(.caption2).foregroundStyle(Theme.feedbackError)
                } else if let res = vm.scenarioResult {
                    if res.ok == true, let t = res.target {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(t.month ?? "下月") 试算实收").font(.caption2).foregroundStyle(Theme.textSecondary)
                                Text(t.scenario.map { "¥\(Fmt.money($0))" } ?? "—").font(.title3.weight(.bold)).monospacedDigit()
                            }
                            Spacer()
                            if let delta = t.delta {
                                Text(Fmt.signedMoney(delta)).font(.subheadline.weight(.bold)).monospacedDigit()
                                    .foregroundStyle(delta >= 0 ? Theme.up : Theme.down)
                            }
                        }
                        .padding(10)
                        .background(Theme.surface1)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
                    } else if let reason = res.reason {
                        Text(reason).font(.caption2).foregroundStyle(Theme.textTertiary)
                    }
                }
            }
        }
    }

    // MARK: - 单客经济模型

    private func unitEconomicsSection(_ ue: CpsUnitEconomics?) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "单客经济模型 (LTV)")
                if let ue, ue.ok == true {
                    LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
                        ueCell("毛 LTV", ue.ltv_gross.map { "¥\(Fmt.decimal($0, digits: 1))" } ?? "—")
                        ueCell("净 LTV（扣售后）", ue.ltv_net.map { "¥\(Fmt.decimal($0, digits: 1))" } ?? "—")
                        ueCell("渠道分成价值", ue.share_masked == true ? "权限遮罩" : (ue.channel_value.map { "¥\(Fmt.decimal($0, digits: 1))" } ?? "—"))
                        ueCell("我方留存价值", ue.share_masked == true ? "权限遮罩" : (ue.our_value.map { "¥\(Fmt.decimal($0, digits: 1))" } ?? "—"))
                    }
                    if let f = ue.formula, !f.isEmpty {
                        Text("口径：\(f)").font(.caption2).foregroundStyle(Theme.textSecondary)
                    }
                    if let note = ue.share_note, !note.isEmpty {
                        Text(note).font(.caption2).foregroundStyle(Theme.textTertiary)
                    }
                } else {
                    EmptyHint(icon: "function", text: "历史样本不足，暂无法估算单客 LTV")
                }
            }
        }
    }

    private func ueCell(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.caption2).foregroundStyle(Theme.textSecondary)
            Text(value).font(.headline.weight(.bold)).monospacedDigit()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(Theme.surface1)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
    }

    // MARK: - 事项台账

    private func actionsSection(_ actions: [CpsWarRoomAction]) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(
                    text: "事项台账（\(actions.count)）",
                    action: canWrite ? { showCreateAction = true } : nil,
                    actionLabel: "新建事项"
                )
                if actions.isEmpty {
                    EmptyHint(icon: "checklist", text: "暂无作战室跟进事项")
                } else {
                    ForEach(actions) { act in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(alignment: .top) {
                                Text(act.title).font(.subheadline.weight(.semibold))
                                Spacer()
                                StatusTag(warRoomActionLabel(act.status), color: act.status == "done" ? Theme.feedbackSuccess : Theme.graphite)
                            }
                            HStack(spacing: 10) {
                                if let o = act.owner_name, !o.isEmpty {
                                    Label(o, systemImage: "person").font(.caption2).foregroundStyle(Theme.textSecondary)
                                }
                                if let rd = act.review_date, !rd.isEmpty {
                                    Label("复盘 \(rd)", systemImage: "calendar").font(.caption2).foregroundStyle(Theme.textTertiary)
                                }
                                Spacer()
                            }
                            if let c = act.review_conclusion, !c.isEmpty {
                                Text("复盘结论：\(c)").font(.caption).foregroundStyle(Theme.textSecondary)
                            }
                            if canWrite && act.status != "done" && act.status != "dropped" {
                                HStack(spacing: 8) {
                                    if act.status != "doing" {
                                        Button("标为进行中") {
                                            Task {
                                                do { try await vm.updateAction(act.id, status: "doing") }
                                                catch { vm.error = error.userFacingMessage }
                                            }
                                        }
                                        .font(.caption2.weight(.semibold)).buttonStyle(.bordered).tint(Theme.accent)
                                    }
                                    Button("完成并复盘") {
                                        reviewTarget = act
                                    }
                                    .font(.caption2.weight(.semibold)).buttonStyle(.borderedProminent).tint(Theme.accent)
                                }
                                .disabled(vm.updatingActionIds.contains(act.id))
                            }
                        }
                        .padding(10)
                        .background(Theme.surface1)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
                    }
                }
            }
        }
    }

    private func warRoomActionLabel(_ status: String) -> String {
        switch status {
        case "done": return "已完成"
        case "doing": return "进行中"
        case "dropped": return "已放弃"
        default: return "待跟进"
        }
    }

    // MARK: - 情报投喂站入口

    private var feedQuickCard: some View {
        CardView(refined: true, padding: 14) {
            HStack(spacing: 12) {
                Image(systemName: "tray.and.arrow.down.fill").font(.title3).foregroundStyle(Theme.accent)
                VStack(alignment: .leading, spacing: 2) {
                    Text("情报投喂站").font(.subheadline.weight(.bold))
                    Text("粘贴群消息、渠道公告或链接，AI 自动提取生效时间与影响等级入库")
                        .font(.caption2).foregroundStyle(Theme.textSecondary)
                }
                Spacer()
                if canWrite {
                    Button("投喂") { showFeedSheet = true }
                        .font(.caption.weight(.semibold))
                        .buttonStyle(.borderedProminent).tint(Theme.accent)
                }
            }
        }
    }
}

// MARK: - 作战室弹窗（新建事项 / 复盘结论 / 情报投喂）

private struct WarRoomActionSheet: View {
    @Environment(\.dismiss) private var dismiss
    let title: String
    @State var itemTitle: String
    @State private var ownerName = ""
    @State private var hasReviewDate = true
    @State private var reviewDate = Calendar.current.date(byAdding: .day, value: 7, to: Date()) ?? Date()
    @State private var saving = false
    @State private var error: String?
    let onSave: (String, String?, String?) async throws -> Void

    private static let ymd: DateFormatter = {
        let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; f.locale = Locale(identifier: "en_US_POSIX"); return f
    }()

    init(title: String, initialTitle: String, onSave: @escaping (String, String?, String?) async throws -> Void) {
        self.title = title
        _itemTitle = State(initialValue: initialTitle)
        self.onSave = onSave
    }

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [itemTitle, ownerName, String(hasReviewDate), Self.ymd.string(from: reviewDate)]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }

    var body: some View {
        NavigationStack {
            Form {
                Section("事项内容") {
                    TextField("需要推进的具体动作", text: $itemTitle, axis: .vertical).lineLimit(2...4)
                    TextField("负责人姓名（可选）", text: $ownerName)
                }
                Section("复盘节点") {
                    Toggle("设定复盘日期", isOn: $hasReviewDate)
                    if hasReviewDate {
                        DatePicker("复盘日期", selection: $reviewDate, displayedComponents: .date)
                    }
                }
                if let error {
                    Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) }
                }
            }
            .readableColumn()
            .onAppear {
                guard initialDraft == nil else { return }
                initialDraft = draftValues
            }
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "保存中…" : "保存") {
                        Task { await submit() }
                    }
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(saving || itemTitle.trimmingCharacters(in: .whitespacesAndNewlines).count < 2)
                }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func submit() async {
        guard !saving else { return }
        saving = true; error = nil
        do {
            let rd = hasReviewDate ? Self.ymd.string(from: reviewDate) : nil
            try await onSave(itemTitle.trimmingCharacters(in: .whitespacesAndNewlines), ownerName.trimmingCharacters(in: .whitespacesAndNewlines), rd)
            dismiss()
        } catch let err {
            error = err.userFacingMessage
        }
        saving = false
    }
}

private extension CpsWarRoomInsight {
    var isOpen: Bool { id > 0 && (status == nil || status == "open") }
    var actionTitle: String {
        let suggestion = suggested_action?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return suggestion.isEmpty ? title : suggestion
    }
}

enum WarRoomReviewTarget: Identifiable {
    case action(CpsWarRoomAction)
    case problem(CpsWarRoomInsight)

    var id: String {
        switch self {
        case .action(let action): return "action-\(action.id)"
        case .problem(let item): return "problem-\(item.id)"
        }
    }

    var title: String {
        switch self {
        case .action(let action): return action.title
        case .problem(let item): return item.actionTitle
        }
    }

    static func review(for item: CpsWarRoomInsight, linked: CpsWarRoomAction?) -> Self? {
        if let linked {
            return linked.id > 0 && ["open", "doing"].contains(linked.status) ? .action(linked) : nil
        }
        return item.isOpen ? .problem(item) : nil
    }
}

@MainActor
@Observable
final class WarRoomReviewDraft {
    var conclusion = ""
    private(set) var saving = false
    private(set) var saveError: String?
    private(set) var createdAction: CpsWarRoomAction?

    // 只在用户明确提交时转事项。若第二步失败，保留事项编号和原文，重试只补交复盘。
    func submit(
        target: WarRoomReviewTarget,
        convert: (CpsWarRoomInsight) async throws -> CpsWarRoomAction,
        confirm: (Int, String) async throws -> Void
    ) async -> Bool {
        guard !saving else { return false }
        saving = true
        saveError = nil
        defer { saving = false }
        do {
            let action: CpsWarRoomAction
            switch target {
            case .action(let existing): action = existing
            case .problem(let item):
                if let createdAction { action = createdAction }
                else {
                    action = try await convert(item)
                    createdAction = action
                }
            }
            guard action.id > 0, ["open", "doing"].contains(action.status) else {
                throw APIError.local("事项已关闭或不可用，请刷新作战室。")
            }
            try await confirm(action.id, conclusion.trimmingCharacters(in: .whitespacesAndNewlines))
            return true
        } catch {
            saveError = error.userFacingMessage
            return false
        }
    }
}

private struct WarRoomReviewSheet: View {
    @Environment(\.dismiss) private var dismiss
    let target: WarRoomReviewTarget
    var onPartialConvertDismiss: () -> Void = {}
    let onConfirm: (Int, String) async throws -> Void
    @State private var draft = WarRoomReviewDraft()
    @State private var completed = false

    var body: some View {
        NavigationStack {
            Form {
                Section("事项") {
                    Text(target.title).font(.subheadline.weight(.semibold))
                    if case .problem = target {
                        Text(draft.createdAction == nil ? "确认后将此问题转为事项并标记为已完成。" : "已转为事项，复盘结论待提交。")
                            .font(.footnote).foregroundStyle(Theme.textSecondary)
                    }
                }
                Section("复盘结论") {
                    TextField("填写执行结果、量化产出或沉淀经验", text: $draft.conclusion, axis: .vertical)
                        .lineLimit(3...6).disabled(draft.saving)
                }
                if let error = draft.saveError {
                    Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) }
                }
            }
            .readableColumn()
            .interactiveDismissDisabled(
                draft.saving || draft.createdAction != nil
                || !draft.conclusion.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            )
            .navigationTitle("完成并复盘")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(draft.saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(draft.saving ? "提交中…" : (draft.saveError == nil ? "确认完成" : "重试")) {
                        Task {
                            if await draft.submit(target: target, convert: convert, confirm: onConfirm) {
                                completed = true
                                dismiss()
                            }
                        }
                    }
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(draft.saving || draft.conclusion.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .onDisappear {
                if !completed && draft.createdAction != nil {
                    onPartialConvertDismiss()
                }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func convert(_ item: CpsWarRoomInsight) async throws -> CpsWarRoomAction {
        try await APIClient.shared.request(
            "/cps/war-room/insights/\(item.id)/convert", method: "POST",
            body: ["title": item.actionTitle], as: CpsWarRoomAction.self
        )
    }
}

private struct CpsFeedStationSheet: View {
    @Environment(\.dismiss) private var dismiss
    let meta: CpsResearchMeta?
    let onSaved: () -> Void

    @State private var rawText = ""
    @State private var rawUrl = ""
    @State private var parsing = false
    @State private var saving = false
    @State private var error: String?
    @State private var parseMode: String?
    @State private var draft: CpsFeedDraft?
    private var isDirty: Bool { !rawText.isEmpty || !rawUrl.isEmpty || draft != nil }

    var body: some View {
        NavigationStack {
            Form {
                Section("原始情报输入") {
                    TextField("粘贴群聊通知、政策变化、竞品动态或运营笔记…", text: $rawText, axis: .vertical)
                        .lineLimit(4...8)
                    TextField("来源链接（可选，https://…）", text: $rawUrl)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button {
                        Task { await parse() }
                    } label: {
                        HStack {
                            if parsing { ProgressView().controlSize(.small) }
                            Text(parsing ? "AI 正在解析结构化草稿…" : "AI 整理草稿")
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent).tint(Theme.accent)
                    .disabled(parsing || (rawText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && rawUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                }

                if let error {
                    Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) }
                }

                if draft != nil {
                    Section("草稿校对\(parseMode == "ai" ? " · AI 抽取" : " · 规则抽取")") {
                        TextField("标题", text: Binding(get: { draft?.title ?? "" }, set: { draft?.title = $0 }))
                        Picker("分类", selection: Binding(get: { draft?.intel_type ?? "industry" }, set: { draft?.intel_type = $0 })) {
                            Text("通道政策").tag("pay_policy")
                            Text("渠道舆情").tag("provider_news")
                            Text("行业动态").tag("industry")
                            Text("事件复盘").tag("postmortem")
                        }
                        Picker("影响等级", selection: Binding(get: { draft?.impact_level ?? "medium" }, set: { draft?.impact_level = $0 })) {
                            Text("高").tag("high")
                            Text("中").tag("medium")
                            Text("低").tag("low")
                        }
                        TextField("生效日期（YYYY-MM-DD，可选）", text: Binding(
                            get: { draft?.effective_date ?? "" },
                            set: { draft?.effective_date = $0.isEmpty ? nil : $0 }
                        ))
                        TextField("详细正文", text: Binding(
                            get: { draft?.content ?? "" },
                            set: { draft?.content = $0 }
                        ), axis: .vertical).lineLimit(3...6)
                    }
                }
            }
            .readableColumn()
            .interactiveDismissDisabled(isDirty || parsing || saving)
            .navigationTitle("情报投喂站")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
                if draft != nil {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(saving ? "入库中…" : "确认入库") {
                            Task { await confirm() }
                        }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(parsing || saving || (draft?.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true))
                    }
                }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func parse() async {
        parsing = true; error = nil
        do {
            let res = try await API.cpsWarRoomParseFeed(
                text: rawText.trimmingCharacters(in: .whitespacesAndNewlines),
                url: rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
            )
            draft = res.draft
            parseMode = res.mode
        } catch let err {
            error = err.userFacingMessage
        }
        parsing = false
    }

    private func confirm() async {
        guard let draft else { return }
        saving = true; error = nil
        do {
            try await API.cpsWarRoomConfirmFeed(draft)
            onSaved()
            dismiss()
        } catch let err {
            error = err.userFacingMessage
        }
        saving = false
    }
}
