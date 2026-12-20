import SwiftUI

// ============================================================================
// 闭环洞察（对齐 Web InsightsPage / backend insightController.js）
// ----------------------------------------------------------------------------
// · 四阶段闭环漏斗（发现 → 转为动作 → 已完成 → 指标改善）
// · 来源拆解统计（各渠道动作闭环率）
// · 行动结果与指标变化清单
// · 提醒有效性反馈统计（已发 / 已读 / 有用 / 误报）
// · 管理员周度洞察（立即生成 / 确认发布 / 忽略）
// ============================================================================

@MainActor
@Observable
final class InsightsLoopVM {
    var loop: InsightsLoopData?
    var reminderStats: ReminderStatsData?
    var weekly: [WeeklyInsightItem] = []
    var days = 30
    var loading = false
    var runningWeekly = false
    var actingWeeklyIds: Set<Int> = []
    var error: String?
    var actionError: String?
    var notice: String?
    @ObservationIgnored private var generation = 0

    func load(isSuperAdmin: Bool) async {
        generation += 1
        let req = generation
        let d = days
        loading = (loop == nil)
        error = nil
        do {
            async let l = API.insightsLoop(days: d)
            async let r = try? API.insightsReminderStats(days: min(d, 30))
            async let w: [WeeklyInsightItem]? = isSuperAdmin ? (try? await API.weeklyInsights()) : nil
            let loopVal = try await l
            let remVal = await r
            let wVal = await w
            guard req == generation else { return }
            loop = loopVal
            reminderStats = remVal
            if let wVal { weekly = wVal }
        } catch let err {
            guard req == generation else { return }
            if err.invalidatesVisibleData { loop = nil }
            error = err.userFacingMessage
        }
        if req == generation { loading = false }
    }

    func generateWeekly() async {
        runningWeekly = true; notice = nil; actionError = nil
        do {
            let item = try await API.runWeeklyInsight()
            weekly.removeAll { $0.id == item.id }
            weekly.insert(item, at: 0)
            notice = "已生成新一条周度洞察草稿"
        } catch let err {
            actionError = err.userFacingMessage
        }
        runningWeekly = false
    }

    func confirmWeekly(_ id: Int) async {
        guard !actingWeeklyIds.contains(id) else { return }
        actingWeeklyIds.insert(id)
        defer { actingWeeklyIds.remove(id) }
        actionError = nil
        notice = nil
        do {
            try await API.confirmWeeklyInsight(id)
            notice = "已确认该条周度洞察"
            await load(isSuperAdmin: true)
        } catch let err { actionError = err.userFacingMessage }
    }

    func dismissWeekly(_ id: Int) async {
        guard !actingWeeklyIds.contains(id) else { return }
        actingWeeklyIds.insert(id)
        defer { actingWeeklyIds.remove(id) }
        actionError = nil
        notice = nil
        do {
            try await API.dismissWeeklyInsight(id)
            weekly.removeAll { $0.id == id }
            notice = "已忽略该条周度洞察"
        } catch let err { actionError = err.userFacingMessage }
    }
}

struct InsightsLoopView: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(SessionManager.self) private var session
    @State private var vm = InsightsLoopVM()
    @State private var showWeekly = false

    private var isAdmin: Bool { session.user?.isSuperAdmin == true }

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                HStack {
                    Picker("统计窗口", selection: $vm.days) {
                        Text("近 7 天").tag(7)
                        Text("近 30 天").tag(30)
                        Text("近 90 天").tag(90)
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: vm.days) { Task { await vm.load(isSuperAdmin: isAdmin) } }
                }

                LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load(isSuperAdmin: isAdmin) } }, hasContent: vm.loop != nil) {
                    if let loop = vm.loop {
                        VStack(spacing: 16) {
                            funnelCard(loop.stages)
                            AdaptiveTwoColumn(minTier: .duoExpanded, spacing: 16) {
                                bySourceCard(loop.by_source)
                            } trailing: {
                                reminderStatsCard
                            }
                            if isAdmin {
                                let drafts = vm.weekly.filter { $0.status == "draft" }.count
                                CompactReportButton(title: "周度管理洞察", summary: "\(vm.weekly.count) 篇 · \(drafts) 待确认",
                                                    icon: "doc.text", refreshing: vm.runningWeekly) {
                                    showWeekly = true
                                }
                                .onGrowthDismiss { showWeekly = false }
                                .sheet(isPresented: $showWeekly) {
                                    CompactReportSheet(title: "周度管理洞察") {
                                        if let error = vm.actionError {
                                            InlineBanner(text: error, tone: .warning) { vm.actionError = nil }
                                        }
                                        if let notice = vm.notice {
                                            InlineBanner(text: notice, tone: .success) { vm.notice = nil }
                                        }
                                        weeklyInsightsCard
                                    }
                                }
                            }
                            itemsCard(loop.items)
                        }
                    }
                }
                Color.clear.frame(height: 84)
            }
            .padding(16)
            .contentColumn()
        }
        .background(Theme.bgLayout)
        .navigationTitle("闭环洞察")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await vm.load(isSuperAdmin: isAdmin) }
        .task { if vm.loop == nil { await vm.load(isSuperAdmin: isAdmin) } }
        .refinedSurface()
    }

    static func funnelColor(_ key: String) -> Color {
        switch key {
        case "verified": return Theme.up
        case "adopted", "actioned": return Theme.upSoft
        default: return Theme.graphite
        }
    }

    private func funnelCard(_ stages: [InsightsLoopData.Stage]) -> some View {
        let maxVal = max(1, stages.map(\.value).max() ?? 1)
        return CardView(refined: true) {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(text: "管理闭环漏斗（近 \(vm.days) 天）")
                if stages.isEmpty {
                    EmptyHint(icon: "chart.bar.doc.horizontal", text: "暂无闭环阶段数据")
                } else {
                    LazyVGrid(columns: typeSize.isAccessibilitySize ? [GridItem(.flexible())] : .adaptiveTiles(minimum: 140), spacing: 10) {
                        ForEach(stages) { st in
                            VStack(alignment: .leading, spacing: 6) {
                                Text(st.label).font(.caption2).foregroundStyle(Theme.textSecondary)
                                Text("\(st.value)").font(.title2.weight(.bold)).monospacedDigit()
                                GeometryReader { geo in
                                    ZStack(alignment: .leading) {
                                        Rectangle().fill(Theme.sunk).frame(height: 5)
                                        Rectangle().fill(Self.funnelColor(st.key)).frame(width: geo.size.width * CGFloat(st.value) / CGFloat(maxVal), height: 5)
                                    }
                                }
                                .frame(height: 5)
                            }
                            .padding(10)
                            .background(Theme.surface1)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                        }
                    }
                }
            }
        }
    }

    private func bySourceCard(_ list: [InsightsLoopData.SourceStat]) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "动作来源拆解")
                if list.isEmpty {
                    EmptyHint(icon: "tray", text: "暂无来源统计")
                } else {
                    ForEach(list) { row in
                        let rate = row.actions > 0 ? Double(row.done) / Double(row.actions) * 100 : 0
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(row.label).font(.subheadline.weight(.semibold))
                                Text("总 \(row.actions) · 完成 \(row.done) · 待办 \(row.open)")
                                    .font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                            }
                            Spacer()
                            Text(Fmt.pct(rate)).font(.subheadline.weight(.bold)).monospacedDigit()
                                .foregroundStyle(Theme.rateTextColor(rate))
                        }
                        if row.id != list.last?.id { Divider() }
                    }
                }
            }
        }
    }

    private var reminderStatsCard: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "提醒有效性")
                if let rows = vm.reminderStats?.rows, !rows.isEmpty {
                    ForEach(rows) { r in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(r.label).font(.subheadline.weight(.semibold))
                                Text("发出 \(r.sent) · 已读 \(r.read)")
                                    .font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                            }
                            Spacer()
                            HStack(spacing: 6) {
                                StatusTag("有用 \(r.useful)", color: Theme.up)
                                if r.false_alarm > 0 {
                                    StatusTag("误报 \(r.false_alarm)", color: Theme.down)
                                }
                            }
                        }
                        if r.id != rows.last?.id { Divider() }
                    }
                } else {
                    EmptyHint(icon: "bell", text: "暂无提醒反馈统计")
                }
            }
        }
    }

    private var weeklyInsightsCard: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    SectionTitle(text: "洞察记录（\(vm.weekly.count)）")
                    Button {
                        Task { await vm.generateWeekly() }
                    } label: {
                        if vm.runningWeekly { ProgressView().controlSize(.small) }
                        else { Label("生成洞察", systemImage: "sparkles").font(.caption.weight(.semibold)) }
                    }
                    .buttonStyle(.bordered).tint(Theme.accent)
                    .disabled(vm.runningWeekly)
                }

                if vm.weekly.isEmpty {
                    EmptyHint(icon: "doc.text.magnifyingglass", text: "暂无周度洞察记录")
                } else {
                    ForEach(vm.weekly) { item in
                        VStack(alignment: .leading, spacing: 6) {
                            AdaptiveRow {
                                Text(item.title ?? "周度洞察 · \(item.week_start ?? "—")").font(.subheadline.weight(.bold))
                                Spacer()
                                StatusTag(item.status == "confirmed" ? "已确认" : item.status == "dismissed" ? "已忽略" : "草稿")
                            }
                            if let s = item.summary, !s.isEmpty {
                                Text(s).font(.caption).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
                            }
                            if let hs = item.highlights, !hs.isEmpty {
                                ForEach(Array(hs.enumerated()), id: \.offset) { _, h in
                                    Text("· \(h)").font(.caption2).foregroundStyle(Theme.textSecondary)
                                }
                            }
                            if item.status == "draft" {
                                let busy = vm.actingWeeklyIds.contains(item.id)
                                AdaptiveRow {
                                    Button(busy ? "处理中…" : "确认采纳") { Task { await vm.confirmWeekly(item.id) } }
                                        .font(.caption.weight(.semibold)).buttonStyle(.borderedProminent).controlSize(.large).tint(Theme.accent)
                                        .disabled(busy)
                                    Button { Task { await vm.dismissWeekly(item.id) } } label: {
                                        Text("忽略").font(.footnote).foregroundStyle(Theme.textSecondary).touchTarget()
                                    }
                                        .disabled(busy)
                                }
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

    private func itemsCard(_ items: [InsightsLoopData.LoopItem]) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "近期动作与结果追踪（\(items.count)）")
                if items.isEmpty {
                    EmptyHint(icon: "checklist", text: "所选窗口内暂无动作项追踪记录")
                } else {
                    ForEach(items.prefix(20)) { item in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text(item.title).font(.subheadline.weight(.semibold))
                                Spacer()
                                StatusTag(StatusLabels.actionItem(item.status))
                            }
                            HStack(spacing: 10) {
                                if let src = item.source_label { Text(src).font(.caption2).foregroundStyle(Theme.textTertiary) }
                                if let o = item.owner_name { Label(o, systemImage: "person").font(.caption2).foregroundStyle(Theme.textSecondary) }
                                if let d = item.due_date { Text(d).font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit() }
                                Spacer()
                                if let mc = item.metric_change, let f = mc.from, let t = mc.to {
                                    let delta = t - f
                                    Text("\(Fmt.decimal(f)) → \(Fmt.decimal(t))\(mc.unit ?? "")")
                                        .font(.caption2.weight(.semibold)).monospacedDigit()
                                        .foregroundStyle(delta >= 0 ? Theme.up : Theme.down)
                                }
                            }
                        }
                        if item.id != items.prefix(20).last?.id { Divider() }
                    }
                }
            }
        }
    }
}
