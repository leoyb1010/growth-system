import SwiftUI
import Charts

// ============================================================================
// CPS 投流研究台（对齐 Web CpsResearchTab 全部 7 个子模块 + 三七留成环）
// ----------------------------------------------------------------------------
// · 顶部：日期范围（近7天 / 近14天 / 近30天 / 近90天）+ 三七留成环（敏感授权可见）
// · 7 个研究子页签：
//   1. 异动哨兵（嵌入 CpsSentinelView）
//   2. 投流日表（覆盖率 + 行内补录支付通道/投放消耗/冲量单/冲量成本 PATCH flow-dims）
//   3. 渠道记分卡（续签比 / 退款率 / 退订率 / 客诉 / GMV / 回款率 / 上报覆盖率）
//   4. 续费概览（月度新签 vs 续费对比图 + 续新比 + 头部渠道）
//   5. 客诉台账（全字段 + 新增/编辑/删除 CRUD）
//   6. 支付通道（红线 bp / 结算周期 / 费率 / 留成比例或脱敏 + CRUD）
//   7. 情报流（可展开正文 + 影响级别 + 生效日 + CRUD）
// ============================================================================

enum CpsResearchSubTab: String, CaseIterable, PillTabItem {
    case sentinel = "sentinel"
    case flowDaily = "flow"
    case scorecard = "scorecard"
    case renewal = "renewal"
    case complaints = "complaints"
    case payChannels = "pay-channels"
    case intel = "intel"

    var id: String { rawValue }
    var title: String {
        switch self {
        case .sentinel: return "异动哨兵"
        case .flowDaily: return "投流日表"
        case .scorecard: return "渠道记分卡"
        case .renewal: return "续费概览"
        case .complaints: return "客诉台账"
        case .payChannels: return "支付通道"
        case .intel: return "情报流"
        }
    }
    var icon: String {
        switch self {
        case .sentinel: return "antenna.radiowaves.left.and.right"
        case .flowDaily: return "tablecells.badge.ellipsis"
        case .scorecard: return "checklist.checked"
        case .renewal: return "arrow.triangle.2.circlepath"
        case .complaints: return "exclamationmark.bubble"
        case .payChannels: return "creditcard.and.123"
        case .intel: return "newspaper"
        }
    }
}

@MainActor
@Observable
final class CpsResearchHubVM {
    var meta: CpsResearchMeta?
    var economics: CpsShareEconomics?
    var rangeDays = 30
    var loadingMeta = false
    var error: String?

    var toDate: String { CpsDatePreset.ymdString(Date()) }
    var fromDate: String { CpsDatePreset.addDays(toDate, -(rangeDays - 1)) }
    var canWrite: Bool { meta?.can_write == true }
    var canSeeSensitive: Bool { meta?.can_see_sensitive == true }

    func loadHeader() async {
        loadingMeta = (meta == nil)
        error = nil
        do {
            let m = try await API.cpsResearchMeta()
            meta = m
            if m.can_see_sensitive == true {
                economics = try? await API.cpsResearchEconomics(from: fromDate, to: toDate)
            } else {
                economics = nil
            }
        } catch let e {
            if e.invalidatesVisibleData { meta = nil; economics = nil }
            error = e.userFacingMessage
        }
        loadingMeta = false
    }
}

struct CpsResearchHubView: View {
    var refreshTick: Int = 0
    @Environment(\.ability) private var ability
    @Environment(AppRouter.self) private var router
    @State private var vm = CpsResearchHubVM()
    @State private var subTab: CpsResearchSubTab = .sentinel
    @State private var innerRefresh = 0
    @State private var sentinelRefresh = 0

    private var effectiveCanWrite: Bool { ability.can(.cpsWrite) && vm.canWrite }

    var body: some View {
        VStack(spacing: 14) {
            // 日期窗控制条
            HStack(spacing: 6) {
                Text("研究窗口").font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                PresetChipBar(values: [7, 14, 30, 90], selection: vm.rangeDays, title: { "近\($0)天" }) { days in
                    vm.rangeDays = days
                    Task {
                        await vm.loadHeader()
                        innerRefresh += 1
                    }
                }
            }

            if let err = vm.error {
                InlineBanner(text: err, tone: .warning) { vm.error = nil }
            }

            // 三七留成环（授权可见且有数据）
            if vm.canSeeSensitive, let econ = vm.economics, econ.has_data {
                CpsShareRingView(econ: econ)
            }

            SubTabPillBar(tabs: CpsResearchSubTab.allCases, selection: $subTab)

            switch subTab {
            case .sentinel:
                CpsSentinelView(refreshTick: refreshTick + innerRefresh + sentinelRefresh)
                    .businessRefresh { sentinelRefresh += 1 }
            case .flowDaily:
                CpsFlowDailySubView(from: vm.fromDate, to: vm.toDate, meta: vm.meta, canWrite: effectiveCanWrite, refreshTick: refreshTick + innerRefresh) {
                    Task { await vm.loadHeader() }
                }
            case .scorecard:
                CpsScorecardSubView(from: vm.fromDate, to: vm.toDate, refreshTick: refreshTick + innerRefresh)
            case .renewal:
                CpsRenewalSubView(from: CpsDatePreset.addDays(vm.toDate, -179), to: vm.toDate, refreshTick: refreshTick + innerRefresh)
            case .complaints:
                CpsComplaintsSubView(from: vm.fromDate, to: vm.toDate, meta: vm.meta, canWrite: effectiveCanWrite, refreshTick: refreshTick + innerRefresh)
            case .payChannels:
                CpsPayChannelsSubView(canWrite: effectiveCanWrite, canSeeSensitive: vm.canSeeSensitive, refreshTick: refreshTick + innerRefresh)
            case .intel:
                CpsIntelSubView(from: vm.fromDate, to: vm.toDate, meta: vm.meta, canWrite: effectiveCanWrite, refreshTick: refreshTick + innerRefresh)
            }
        }
        .task { if vm.meta == nil { await vm.loadHeader() } }
        .businessRefresh(revision: refreshTick) { await vm.loadHeader() }
        .onChange(of: refreshTick) { _, _ in Task { await vm.loadHeader() } }
        .onChange(of: router.cpsResearchSubTab, initial: true) { _, raw in
            guard let raw else { return }
            router.cpsResearchSubTab = nil
            if let parsed = CpsResearchSubTab(rawValue: raw) { subTab = parsed }
        }
    }
}

// MARK: - 1. 投流日表 + 补录投流维度

private struct CpsFlowDailySubView: View {
    let from: String
    let to: String
    let meta: CpsResearchMeta?
    let canWrite: Bool
    let refreshTick: Int
    let onEnriched: () -> Void

    @State private var data: CpsFlowDailyResponse?
    @State private var onlyPending = false
    @State private var loading = false
    @State private var error: String?
    @State private var editingRow: CpsFlowDailyRow?

    private var canEnrich: Bool { canWrite && meta?.can_see_sensitive == true }
    private var visibleRows: [CpsFlowDailyRow] {
        let all = data?.rows ?? []
        return onlyPending ? all.filter { !$0.enriched } : all
    }

    var body: some View {
        VStack(spacing: 10) {
            if let d = data {
                CardView(refined: true, padding: 12) {
                    HStack {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("投流维度补录覆盖率").font(.caption).foregroundStyle(Theme.textSecondary)
                            Text("\(Fmt.decimal(d.coverage_pct))%（已补 \(d.enriched) / \(d.total) 行）")
                                .font(.subheadline.weight(.bold)).monospacedDigit()
                        }
                        Spacer()
                        Toggle("仅待补", isOn: $onlyPending)
                            .labelsHidden()
                        Text("仅待补").font(.caption2).foregroundStyle(Theme.textSecondary)
                    }
                }
            }

            LoadStateView(isLoading: loading, error: error, retry: { Task { await load() } }, hasContent: data != nil) {
                if visibleRows.isEmpty {
                    EmptyHint(icon: "tablecells", text: onlyPending ? "本窗口日报均已补齐投流维度" : "本窗口暂无投流日报")
                } else {
                    LazyVStack(spacing: 8) {
                        ForEach(visibleRows.prefix(120)) { row in
                            CardView(refined: true, padding: 12) {
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack {
                                        Text(row.stat_date).font(.caption.weight(.bold)).monospacedDigit()
                                        Text("· \(row.channel_name)").font(.caption.weight(.semibold))
                                        Text("· \(row.product_name)").font(.caption2).foregroundStyle(Theme.textSecondary).lineLimit(1)
                                        Spacer()
                                        StatusTag(row.enriched ? "已补录" : "待补", color: row.enriched ? Theme.up : Theme.mute)
                                    }
                                    HStack(spacing: 12) {
                                        Text("有效 \(row.order_count) 单").font(.caption2).monospacedDigit()
                                        if let gmv = row.gmv_amount { Text("GMV ¥\(Fmt.money(gmv))").font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit() }
                                        if let act = row.actual_amount { Text("实收 ¥\(Fmt.money(act))").font(.caption2.weight(.semibold)).foregroundStyle(Theme.up).monospacedDigit() }
                                        Spacer()
                                    }
                                    HStack(spacing: 10) {
                                        Text("通道：\(row.pay_channel_name ?? "未补")").font(.caption2).foregroundStyle(Theme.textTertiary)
                                        if let sp = row.spend_amount { Text("消耗 ¥\(Fmt.money(sp))").font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit() }
                                        if let bc = row.boost_cost { Text("冲量 ¥\(Fmt.money(bc))").font(.caption2).foregroundStyle(Theme.down).monospacedDigit() }
                                        Spacer()
                                        if canEnrich {
                                            Button("补录维度") { editingRow = row }
                                                .font(.caption2.weight(.semibold)).foregroundStyle(Theme.accent)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        .task { await load() }
        .businessRefresh(revision: refreshTick) { await load() }
        .onChange(of: refreshTick) { _, _ in Task { await load() } }
        .onGrowthDismiss { editingRow = nil }
        .sheet(item: $editingRow) { row in
            FlowDimsEnrichSheet(row: row, payChannels: meta?.pay_channels ?? []) {
                Task { await load(); onEnriched() }
            }
        }
    }

    private func load() async {
        loading = data == nil; error = nil
        do { data = try await API.cpsResearchFlowDaily(from: from, to: to) }
        catch let e { error = e.userFacingMessage }
        loading = false
    }
}

private struct FlowDimsEnrichSheet: View {
    let row: CpsFlowDailyRow
    let payChannels: [CpsDictItem]
    let onSaved: () -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var payChannelId: Int = 0
    @State private var spend = ""
    @State private var boostOrders = ""
    @State private var boostCost = ""
    @State private var saving = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [String(payChannelId), spend, boostOrders, boostCost]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        isDirty && BusinessNumber.validDecimal(spend, optional: true) && BusinessNumber.validInteger(boostOrders, optional: true)
            && BusinessNumber.validDecimal(boostCost, optional: true)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("\(row.stat_date) · \(row.channel_name) · \(row.product_name)") {
                    Picker("支付通道", selection: $payChannelId) {
                        Text("不指定").tag(0)
                        ForEach(payChannels) { pc in Text(pc.name).tag(pc.id) }
                    }
                    HStack { Text("投放消耗(元)"); TextField("0", text: $spend).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                    HStack { Text("冲量单数"); TextField("0", text: $boostOrders).keyboardType(.numberPad).multilineTextAlignment(.trailing) }
                    HStack { Text("冲量成本(元)"); TextField("0", text: $boostCost).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
            }
            .numericKeyboardDone()
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle("补录投流维度")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "保存中…" : "保存") { Task { await save() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || !canSave)
                }
            }
            .onAppear {
                guard initialDraft == nil else { return }
                defer { initialDraft = draftValues }
                payChannelId = row.pay_channel_id ?? 0
                spend = row.spend_amount.map { String($0) } ?? ""
                boostOrders = row.boost_order_count.map(String.init) ?? ""
                boostCost = row.boost_cost.map { String($0) } ?? ""
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func save() async {
        guard !saving else { return }
        saving = true; error = nil
        var body: [String: JSONValue] = [
            "pay_channel_id": payChannelId > 0 ? JSONValue(payChannelId) : .null,
        ]
        if let v = try? BusinessNumber.decimal(spend, ""), v.isFinite, v >= 0 { body["spend_amount"] = JSONValue(v) }
        if let v = try? BusinessNumber.integer(boostOrders, ""), v >= 0 { body["boost_order_count"] = JSONValue(v) }
        if let v = try? BusinessNumber.decimal(boostCost, ""), v.isFinite, v >= 0 { body["boost_cost"] = JSONValue(v) }
        do {
            try await API.cpsUpdateFlowDims(row.id, body: body)
            onSaved(); dismiss()
        } catch let e { error = e.userFacingMessage }
        saving = false
    }
}

// MARK: - 2. 渠道记分卡

private struct CpsScorecardSubView: View {
    let from: String
    let to: String
    let refreshTick: Int
    @State private var data: CpsScorecardResponse?
    @State private var loading = false
    @State private var error: String?

    var body: some View {
        LoadStateView(isLoading: loading, error: error, retry: { Task { await load() } }, hasContent: data != nil) {
            if let d = data {
                if d.channels.isEmpty {
                    EmptyHint(icon: "checklist.checked", text: "暂无渠道记分数据")
                } else {
                    LazyVGrid(columns: .adaptiveTiles(minimum: 300), spacing: 10) {
                        ForEach(d.channels) { ch in
                            CardView(refined: true, padding: 14) {
                                VStack(alignment: .leading, spacing: 8) {
                                    HStack {
                                        Text(ch.channel).font(.subheadline.weight(.bold))
                                        Spacer()
                                        if ch.has_data {
                                            if let act = ch.actual_amount {
                                                Text("实收 ¥\(Fmt.money(act))").font(.subheadline.weight(.bold)).foregroundStyle(Theme.up).monospacedDigit()
                                            }
                                        } else {
                                            StatusTag("窗口无数据", color: Theme.mute)
                                        }
                                    }
                                    if ch.has_data {
                                        LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible()), GridItem(.flexible())], spacing: 6) {
                                            scCell("新签/续费", "\(ch.new_sign)/\(ch.renewal)")
                                            scCell("续签比", ch.renew_ratio.map { String(format: "%.2fx", $0) } ?? "—")
                                            scCell("回款率", ch.collect_rate_pct.map { "\(Fmt.decimal($0))%" } ?? "—")
                                            scCell("退款率", ch.refund_rate_pct.map { "\(Fmt.decimal($0))%" } ?? "—", danger: (ch.refund_rate_pct ?? 0) >= 15)
                                            scCell("退订率", ch.terminate_rate_pct.map { "\(Fmt.decimal($0))%" } ?? "—", danger: (ch.terminate_rate_pct ?? 0) >= 20)
                                            scCell("上报覆盖", ch.report_coverage_pct.map { "\($0)%" } ?? "—")
                                        }
                                        if let c = ch.complaint_count, c > 0 {
                                            Text("窗口客诉 \(c) 件 · 有效 GMV ¥\(Fmt.money(ch.gmv_amount ?? 0))")
                                                .font(.caption2).foregroundStyle(Theme.down).monospacedDigit()
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        .task { await load() }
        .businessRefresh(revision: refreshTick) { await load() }
        .onChange(of: refreshTick) { _, _ in Task { await load() } }
    }

    private func scCell(_ title: String, _ val: String, danger: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.system(size: 10)).foregroundStyle(Theme.textTertiary)
            Text(val).font(.caption.weight(.bold)).foregroundStyle(danger ? Theme.down : Theme.textPrimary).monospacedDigit().lineLimit(1)
        }
        .padding(7).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface1).clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
    }

    private func load() async {
        loading = data == nil; error = nil
        do { data = try await API.cpsResearchScorecard(from: from, to: to) }
        catch let e { error = e.userFacingMessage }
        loading = false
    }
}

// MARK: - 3. 续费概览

private struct CpsRenewalSubView: View {
    let from: String
    let to: String
    let refreshTick: Int
    @State private var data: CpsRenewalOverviewResponse?
    @State private var loading = false
    @State private var error: String?

    var body: some View {
        LoadStateView(isLoading: loading, error: error, retry: { Task { await load() } }, hasContent: data != nil) {
            if let d = data {
                VStack(spacing: 12) {
                    if d.months.count > 1 {
                        CardView(refined: true) {
                            VStack(alignment: .leading, spacing: 10) {
                                SectionTitle(text: "月度新签 vs 续费单量")
                                Chart {
                                    ForEach(d.months) { m in
                                        BarMark(x: .value("月", m.month), y: .value("单量", m.new_sign))
                                            .foregroundStyle(Theme.up)
                                            .position(by: .value("类型", "新签"))
                                        BarMark(x: .value("月", m.month), y: .value("单量", m.renewal))
                                            .foregroundStyle(Theme.upSoft)
                                            .position(by: .value("类型", "续费"))
                                    }
                                }
                                .chartFrame(180, regularScale: 1.35)
                                .chartXAxis {
                                    let tickSet = Set(ChartAxis.thinned(d.months.map(\.month), maxCount: 6))
                                    AxisMarks { val in
                                        if let s = val.as(String.self), tickSet.contains(s) {
                                            AxisValueLabel { Text(String(s.suffix(5))).font(.caption2).monospacedDigit() }
                                        }
                                    }
                                }
                                HStack(spacing: 12) {
                                    HStack(spacing: 4) { Rectangle().fill(Theme.up).frame(width: 8, height: 8); Text("新签单").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                    HStack(spacing: 4) { Rectangle().fill(Theme.upSoft).frame(width: 8, height: 8); Text("续费单").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                }
                            }
                        }
                    }

                    ForEach(d.months.reversed()) { m in
                        CardView(refined: true, padding: 12) {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(m.month).font(.subheadline.weight(.bold)).monospacedDigit()
                                    if let top = m.top_channel { StatusTag("主力 \(top)", color: Theme.graphite) }
                                    Spacer()
                                    if let amt = m.renewal_amount {
                                        Text("续费 ¥\(Fmt.money(amt))").font(.subheadline.weight(.bold)).foregroundStyle(Theme.up).monospacedDigit()
                                    }
                                }
                                HStack(spacing: 12) {
                                    Text("新签 \(m.new_sign)").font(.caption2).monospacedDigit()
                                    Text("续费 \(m.renewal)").font(.caption2.weight(.semibold)).monospacedDigit()
                                    if let r2n = m.renew_to_new {
                                        Text("续新比 \(String(format: "%.2fx", r2n))")
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(BusinessInk.renewalRatio(r2n))
                                            .monospacedDigit()
                                    }
                                    Spacer()
                                    Text("退订 \(m.terminate) · 续退 \(m.renewal_refund)").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                }
                            }
                        }
                    }
                    if d.months.isEmpty { EmptyHint(icon: "arrow.triangle.2.circlepath", text: "暂无月度续费数据") }
                }
            }
        }
        .task { await load() }
        .businessRefresh(revision: refreshTick) { await load() }
        .onChange(of: refreshTick) { _, _ in Task { await load() } }
    }

    private func load() async {
        loading = data == nil; error = nil
        do { data = try await API.cpsResearchRenewal(from: from, to: to) }
        catch let e { error = e.userFacingMessage }
        loading = false
    }
}

// MARK: - 4. 客诉台账 CRUD

private struct CpsComplaintsSubView: View {
    let from: String
    let to: String
    let meta: CpsResearchMeta?
    let canWrite: Bool
    let refreshTick: Int
    @State private var rows: [CpsComplaintRow] = []
    @State private var loading = false
    @State private var error: String?
    @State private var showCreate = false
    @State private var pendingDelete: CpsComplaintRow?

    var body: some View {
        VStack(spacing: 10) {
            HStack {
                Text("共 \(rows.count) 条客诉记录").font(.caption).foregroundStyle(Theme.textSecondary).monospacedDigit()
                Spacer()
                if canWrite {
                    Button { showCreate = true } label: {
                        Label("登记客诉", systemImage: "plus")
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 10).padding(.vertical, 6)
                            .background(Theme.accent).foregroundStyle(Theme.accentFg)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    }.buttonStyle(.plain)
                }
            }
            LoadStateView(isLoading: loading, error: error, retry: { Task { await load() } }, hasContent: !rows.isEmpty) {
                if rows.isEmpty {
                    EmptyHint(icon: "exclamationmark.bubble", text: "本窗口暂无客诉台账")
                } else {
                    LazyVStack(spacing: 8) {
                        ForEach(rows) { r in
                            CardView(refined: true, padding: 12) {
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack {
                                        Text(r.stat_date).font(.caption.weight(.bold)).monospacedDigit()
                                        if let pc = payChannelName(r.pay_channel_id) { StatusTag(pc, color: Theme.accent) }
                                        Spacer()
                                        Text("客诉 \(r.complaint_count) 件").font(.subheadline.weight(.bold)).foregroundStyle(Theme.down).monospacedDigit()
                                    }
                                    HStack(spacing: 10) {
                                        if let bp = r.official_rate_bp { Text("官方率 \(Fmt.decimal(bp))‱").font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit() }
                                        if let h = r.handled_count { Text("已处理 \(h)").font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit() }
                                        if let rec = r.recorder_name { Text("记录人 \(rec)").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                        Spacer()
                                        if canWrite {
                                            Button("删除") { pendingDelete = r }
                                                .font(.caption2.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                                        }
                                    }
                                    if let rm = r.remark, !rm.isEmpty { Text(rm).font(.caption2).foregroundStyle(Theme.textSecondary) }
                                }
                            }
                        }
                    }
                }
            }
        }
        .task { await load() }
        .businessRefresh(revision: refreshTick) { await load() }
        .onChange(of: refreshTick) { _, _ in Task { await load() } }
        .onGrowthDismiss { showCreate = false; pendingDelete = nil }
        .sheet(isPresented: $showCreate) {
            CpsComplaintCreateSheet(meta: meta) { Task { await load() } }
        }
        .confirmationDialog("确认删除该客诉记录？", isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }), titleVisibility: .visible) {
            if let r = pendingDelete {
                Button("删除 \(r.stat_date) 客诉记录", role: .destructive) {
                    pendingDelete = nil
                    Task { await remove(r.id) }
                }
            }
            Button("取消", role: .cancel) { pendingDelete = nil }
        }
    }

    private func payChannelName(_ id: Int?) -> String? {
        guard let id else { return nil }
        return meta?.pay_channels?.first(where: { $0.id == id })?.name ?? "通道#\(id)"
    }

    private func load() async {
        loading = rows.isEmpty; error = nil
        do { rows = try await API.cpsResearchComplaints(from: from, to: to) }
        catch let e { error = e.userFacingMessage }
        loading = false
    }

    private func remove(_ id: Int) async {
        do { try await API.cpsResearchDelete(resource: "complaints", id: id); rows.removeAll { $0.id == id } }
        catch let e { error = e.userFacingMessage }
    }
}

private struct CpsComplaintCreateSheet: View {
    let meta: CpsResearchMeta?
    let onSaved: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var date = Date()
    @State private var payChannelId = 0
    @State private var channelId = 0
    @State private var count = ""
    @State private var handled = ""
    @State private var rateBp = ""
    @State private var remark = ""
    @State private var saving = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [CpsDatePreset.ymdString(date), String(payChannelId), String(channelId), count, handled,
         rateBp, remark]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        BusinessNumber.validInteger(count) && BusinessNumber.validInteger(handled, optional: true)
            && BusinessNumber.validDecimal(rateBp, optional: true)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("客诉记录") {
                    DatePicker("日期", selection: $date, in: ...CpsDatePreset.todayEnd, displayedComponents: .date)
                        .environment(\.calendar, CpsDatePreset.beijingCalendar)
                        .environment(\.timeZone, CpsDatePreset.beijingCalendar.timeZone)
                    Picker("支付通道", selection: $payChannelId) {
                        Text("不指定").tag(0)
                        ForEach(meta?.pay_channels ?? []) { Text($0.name).tag($0.id) }
                    }
                    Picker("投放渠道", selection: $channelId) {
                        Text("不指定").tag(0)
                        ForEach(meta?.channels ?? []) { Text($0.name).tag($0.id) }
                    }
                    HStack { Text("客诉件数"); TextField("必填", text: $count).keyboardType(.numberPad).multilineTextAlignment(.trailing) }
                    HStack { Text("已处理数"); TextField("可选", text: $handled).keyboardType(.numberPad).multilineTextAlignment(.trailing) }
                    HStack { Text("官方客诉率(‱)"); TextField("可选", text: $rateBp).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                    TextField("备注", text: $remark)
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
            }
            .numericKeyboardDone()
            .onAppear {
                guard initialDraft == nil else { return }
                initialDraft = draftValues
            }
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle("登记客诉")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { Task { await save() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || !canSave)
                }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func save() async {
        guard !saving else { return }
        guard let c = try? BusinessNumber.integer(count, ""), c >= 0 else { error = "请填写非负整数客诉件数"; return }
        saving = true; error = nil
        var body: [String: JSONValue] = [
            "stat_date": JSONValue(CpsDatePreset.ymdString(date)),
            "complaint_count": JSONValue(c),
            "remark": JSONValue(remark),
        ]
        if payChannelId > 0 { body["pay_channel_id"] = JSONValue(payChannelId) }
        if channelId > 0 { body["channel_id"] = JSONValue(channelId) }
        if let h = try? BusinessNumber.integer(handled, ""), h >= 0 { body["handled_count"] = JSONValue(h) }
        if let bp = try? BusinessNumber.decimal(rateBp, ""), bp.isFinite, bp >= 0 { body["official_rate_bp"] = JSONValue(bp) }
        do { try await API.cpsResearchCreate(resource: "complaints", body: body); onSaved(); dismiss() }
        catch let e { error = e.userFacingMessage }
        saving = false
    }
}

// MARK: - 5. 支付通道档案 CRUD

private struct CpsPayChannelsSubView: View {
    let canWrite: Bool
    let canSeeSensitive: Bool
    let refreshTick: Int
    @State private var rows: [CpsPayChannelRow] = []
    @State private var loading = false
    @State private var error: String?
    @State private var showCreate = false
    @State private var editingChannel: CpsPayChannelRow?

    var body: some View {
        VStack(spacing: 10) {
            HStack {
                Text("共 \(rows.count) 条支付通道档案").font(.caption).foregroundStyle(Theme.textSecondary)
                Spacer()
                if canWrite {
                    Button { showCreate = true } label: {
                        Label("新增通道", systemImage: "plus")
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 10).padding(.vertical, 6)
                            .background(Theme.accent).foregroundStyle(Theme.accentFg)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    }.buttonStyle(.plain)
                }
            }
            LoadStateView(isLoading: loading, error: error, retry: { Task { await load() } }, hasContent: !rows.isEmpty) {
                if rows.isEmpty {
                    EmptyHint(icon: "creditcard", text: "暂无支付通道档案")
                } else {
                    LazyVGrid(columns: .adaptiveTiles(minimum: 280), spacing: 10) {
                        ForEach(rows) { pc in
                            CardView(refined: true, padding: 12, fillHeight: true) {
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack {
                                        Text(pc.name).font(.subheadline.weight(.bold))
                                        if let code = pc.code, !code.isEmpty { Text(code).font(.caption2).foregroundStyle(Theme.textTertiary) }
                                        Spacer()
                                        StatusTag(StatusLabels.activityStatus(pc.status ?? "active"), color: pc.status == "paused" ? Theme.mute : Theme.graphite)
                                        if canWrite {
                                            Button("编辑") { editingChannel = pc }
                                                .font(.caption2.weight(.semibold)).foregroundStyle(Theme.accent)
                                        }
                                    }
                                    HStack(spacing: 10) {
                                        if let bp = pc.complaint_redline_bp {
                                            Text("红线 \(Fmt.decimal(bp))‱").font(.caption2.weight(.semibold)).foregroundStyle(Theme.down).monospacedDigit()
                                        }
                                        if let sc = pc.settle_cycle, !sc.isEmpty {
                                            Text("结算 \(sc)").font(.caption2).foregroundStyle(Theme.textSecondary)
                                        }
                                        if canSeeSensitive && pc._masked != true {
                                            if let sr = pc.our_share_rate { Text("留成 \(Ratio.pctText(sr))").font(.caption2).foregroundStyle(Theme.up).monospacedDigit() }
                                            if let fr = pc.fee_rate { Text("费率 \(Ratio.pctText(fr))").font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit() }
                                        } else {
                                            Text("费率/留成已脱敏").font(.caption2).foregroundStyle(Theme.textTertiary)
                                        }
                                    }
                                    if let act = pc.redline_action, !act.isEmpty {
                                        Text("触线预案：\(act)").font(.caption2).foregroundStyle(Theme.textSecondary)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        .task { await load() }
        .businessRefresh(revision: refreshTick) { await load() }
        .onChange(of: refreshTick) { _, _ in Task { await load() } }
        .onGrowthDismiss { showCreate = false; editingChannel = nil }
        .sheet(isPresented: $showCreate) {
            CpsPayChannelCreateSheet(existing: nil, canSeeSensitive: canSeeSensitive) { Task { await load() } }
        }
        .sheet(item: $editingChannel) { pc in
            CpsPayChannelCreateSheet(existing: pc, canSeeSensitive: canSeeSensitive) { Task { await load() } }
        }
    }

    private func load() async {
        loading = rows.isEmpty; error = nil
        do { rows = try await API.cpsResearchPayChannels() }
        catch let e { error = e.userFacingMessage }
        loading = false
    }
}

private struct CpsPayChannelCreateSheet: View {
    let existing: CpsPayChannelRow?
    let canSeeSensitive: Bool
    let onSaved: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var code = ""
    @State private var settleCycle = "T+1"
    @State private var status = "active"
    @State private var redlineBp = ""
    @State private var redlineAction = ""
    @State private var shareRate = ""
    @State private var feeRate = ""
    @State private var saving = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [name, code, settleCycle, status, redlineBp,
         redlineAction, shareRate, feeRate]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && BusinessNumber.validDecimal(redlineBp, optional: true)
            && [shareRate, feeRate].allSatisfy { BusinessNumber.validDecimal($0, optional: true, maximum: 1) }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("支付通道信息") {
                    TextField("通道名称（必填）", text: $name)
                    TextField("编码（可选）", text: $code)
                    TextField("结算周期（如 T+1）", text: $settleCycle)
                    if existing != nil {
                        Picker("状态", selection: $status) {
                            Text("正常").tag("active")
                            Text("暂停").tag("paused")
                        }
                    }
                    HStack { Text("客诉红线(‱)"); TextField("如 40", text: $redlineBp).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                    TextField("触线处置预案", text: $redlineAction)
                }
                if canSeeSensitive {
                    Section("费率与留成（0–1 小数，如 0.7 表示 70%）") {
                        HStack { Text("我方留成率"); TextField("如 0.7", text: $shareRate).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                        HStack { Text("通道费率"); TextField("如 0.006", text: $feeRate).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                    }
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
            }
            .numericKeyboardDone()
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle(existing == nil ? "新增支付通道" : "编辑支付通道")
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
                guard let ex = existing else { return }
                name = ex.name
                code = ex.code ?? ""
                settleCycle = ex.settle_cycle ?? "T+1"
                status = ex.status ?? "active"
                redlineBp = ex.complaint_redline_bp.map { String($0) } ?? ""
                redlineAction = ex.redline_action ?? ""
                if canSeeSensitive && ex._masked != true {
                    shareRate = ex.our_share_rate.map { String($0) } ?? ""
                    feeRate = ex.fee_rate.map { String($0) } ?? ""
                }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func save() async {
        guard !saving else { return }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { error = "请填写通道名称"; return }
        var body: [String: JSONValue] = [
            "name": JSONValue(trimmed),
            "settle_cycle": JSONValue(settleCycle),
            "redline_action": JSONValue(redlineAction),
            "status": JSONValue(status),
        ]
        if !code.isEmpty { body["code"] = JSONValue(code) }
        if let bp = try? BusinessNumber.decimal(redlineBp, ""), bp.isFinite, bp >= 0 { body["complaint_redline_bp"] = JSONValue(bp) }
        if canSeeSensitive {
            let srStr = shareRate.trimmingCharacters(in: .whitespaces)
            if !srStr.isEmpty {
                guard let v = Double(srStr), v.isFinite, v >= 0, v <= 1 else {
                    error = "我方留成率需在 0–1 之间"; return
                }
                body["our_share_rate"] = JSONValue(v)
            }
            let frStr = feeRate.trimmingCharacters(in: .whitespaces)
            if !frStr.isEmpty {
                guard let v = Double(frStr), v.isFinite, v >= 0, v <= 1 else {
                    error = "通道费率需在 0–1 之间"; return
                }
                body["fee_rate"] = JSONValue(v)
            }
        }
        saving = true; error = nil
        do {
            if let ex = existing {
                try await API.cpsResearchUpdate(resource: "pay-channels", id: ex.id, body: body)
            } else {
                try await API.cpsResearchCreate(resource: "pay-channels", body: body)
            }
            onSaved(); dismiss()
        } catch let e { error = e.userFacingMessage }
        saving = false
    }
}

// MARK: - 6. 情报流 CRUD

private struct CpsIntelSubView: View {
    let from: String
    let to: String
    let meta: CpsResearchMeta?
    let canWrite: Bool
    let refreshTick: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var rows: [CpsIntelRow] = []
    @State private var expandedIds: Set<Int> = []
    @State private var loading = false
    @State private var error: String?
    @State private var showCreate = false
    @State private var pendingDelete: CpsIntelRow?

    var body: some View {
        VStack(spacing: 10) {
            HStack {
                Text("共 \(rows.count) 条行业与通道情报").font(.caption).foregroundStyle(Theme.textSecondary)
                Spacer()
                if canWrite {
                    Button { showCreate = true } label: {
                        Label("记录情报", systemImage: "plus")
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 10).padding(.vertical, 6)
                            .background(Theme.accent).foregroundStyle(Theme.accentFg)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    }.buttonStyle(.plain)
                }
            }
            LoadStateView(isLoading: loading, error: error, retry: { Task { await load() } }, hasContent: !rows.isEmpty) {
                if rows.isEmpty {
                    EmptyHint(icon: "newspaper", text: "暂无情报记录")
                } else {
                    LazyVStack(spacing: 8) {
                        ForEach(rows) { item in
                            let open = expandedIds.contains(item.id)
                            CardView(refined: true, padding: 12) {
                                VStack(alignment: .leading, spacing: 6) {
                                    Button {
                                        withAnimation(reduceMotion ? nil : Motion.quick) {
                                            if open { expandedIds.remove(item.id) } else { expandedIds.insert(item.id) }
                                        }
                                    } label: {
                                        HStack(alignment: .top, spacing: 6) {
                                            BusinessRiskTag(level: item.impact_level)
                                            Text(item.title).font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary).multilineTextAlignment(.leading)
                                            Spacer()
                                            Image(systemName: open ? "chevron.up" : "chevron.down").font(.caption2).foregroundStyle(Theme.textTertiary)
                                        }
                                    }
                                    .buttonStyle(.plain)

                                    HStack(spacing: 10) {
                                        if let dt = item.happened_at { Text(String(dt.prefix(10))).font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit() }
                                        if let eff = item.effective_date { Text("生效 \(eff)").font(.caption2.weight(.semibold)).foregroundStyle(Theme.up).monospacedDigit() }
                                        if let au = item.author_name { Text(au).font(.caption2).foregroundStyle(Theme.textTertiary) }
                                        Spacer()
                                        if canWrite {
                                            Button("删除") { pendingDelete = item }
                                                .font(.caption2.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                                        }
                                    }
                                    if open, let content = item.content, !content.isEmpty {
                                        Divider()
                                        Text(content).font(.caption).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        .task { await load() }
        .businessRefresh(revision: refreshTick) { await load() }
        .onChange(of: refreshTick) { _, _ in Task { await load() } }
        .onGrowthDismiss { showCreate = false; pendingDelete = nil }
        .sheet(isPresented: $showCreate) {
            CpsIntelCreateSheet(meta: meta) { Task { await load() } }
        }
        .confirmationDialog("确认删除该情报？", isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }), titleVisibility: .visible) {
            if let item = pendingDelete {
                Button("删除「\(item.title)」", role: .destructive) {
                    pendingDelete = nil
                    Task { await remove(item.id) }
                }
            }
            Button("取消", role: .cancel) { pendingDelete = nil }
        }
    }

    private func load() async {
        loading = rows.isEmpty; error = nil
        do { rows = try await API.cpsResearchIntel(from: from, to: to) }
        catch let e { error = e.userFacingMessage }
        loading = false
    }

    private func remove(_ id: Int) async {
        do { try await API.cpsResearchDelete(resource: "intel", id: id); rows.removeAll { $0.id == id } }
        catch let e { error = e.userFacingMessage }
    }
}

private struct CpsIntelCreateSheet: View {
    let meta: CpsResearchMeta?
    let onSaved: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var intelType = "industry"
    @State private var impactLevel = "medium"
    @State private var content = ""
    @State private var hasEffectiveDate = false
    @State private var effectiveDate = Date()
    @State private var saving = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [title, intelType, impactLevel, content, String(hasEffectiveDate),
         CpsDatePreset.ymdString(effectiveDate)]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("情报内容") {
                    TextField("标题（必填）", text: $title)
                    Picker("类型", selection: $intelType) {
                        Text("行业政策").tag("industry")
                        Text("平台规则").tag("platform")
                        Text("渠道动态").tag("channel")
                        Text("通道风控").tag("risk")
                    }
                    Picker("影响程度", selection: $impactLevel) {
                        Text("高").tag("high"); Text("中").tag("medium"); Text("低").tag("low")
                    }.pickerStyle(.segmented)
                    Toggle("设置生效日期", isOn: $hasEffectiveDate)
                    if hasEffectiveDate {
                        DatePicker("生效日期", selection: $effectiveDate, displayedComponents: .date)
                            .environment(\.calendar, CpsDatePreset.beijingCalendar)
                            .environment(\.timeZone, CpsDatePreset.beijingCalendar.timeZone)
                    }
                    TextEditor(text: $content).frame(minHeight: 100)
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
            }
            .onAppear {
                guard initialDraft == nil else { return }
                initialDraft = draftValues
            }
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle("记录投流情报")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { Task { await save() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || !canSave)
                }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func save() async {
        guard !saving else { return }
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { error = "请填写标题"; return }
        saving = true; error = nil
        var body: [String: JSONValue] = [
            "title": JSONValue(t),
            "intel_type": JSONValue(intelType),
            "impact_level": JSONValue(impactLevel),
            "content": JSONValue(content),
            "happened_at": JSONValue(CpsDatePreset.ymdString(Date())),
        ]
        if hasEffectiveDate { body["effective_date"] = JSONValue(CpsDatePreset.ymdString(effectiveDate)) }
        do { try await API.cpsResearchCreate(resource: "intel", body: body); onSaved(); dismiss() }
        catch let e { error = e.userFacingMessage }
        saving = false
    }
}
