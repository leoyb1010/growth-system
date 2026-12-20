import SwiftUI

// ============================================================================
// 指标与目标（3 页签完整版：核心指标 / 年度指标汇总 / 业务线业绩 · v2.6.0）
// ----------------------------------------------------------------------------
// · 核心指标：四季度部门 GMV 汇总条 + 本周环比变化 + 预计收官 + 新增/编辑(乐观锁)/删除 KPI
// · 年度指标汇总：按部门×指标聚合 Q1–Q4 四季度网格 + 年度累计完成率 + 批量创建年度指标
// · 业务线业绩：完整展示 Q1–Q4 季度目标/完成拆解 + 差额预警 + 新增/编辑/删除业绩
// ============================================================================

@MainActor
@Observable
final class MetricsVM {
    var kpis: [KpiItem] = []
    var annualKpis: [KpiItem] = []
    var quarterGmvSummary: [KpiQuarterGmvCard] = []
    var weeklyDelta: KpiWeeklyDeltaResponse?
    var perfs: [PerformanceItem] = []
    var departments: [DeptFull] = []
    var period = ReportingPeriod.current()
    var loading = false
    var error: String?
    var kpiError: String?
    var perfError: String?
    var annualError: String?
    var annualLoading = false
    var notice: String?
    @ObservationIgnored private var generation = 0
    private let fetchKpis: (@Sendable () async throws -> [KpiItem])?
    private let fetchPerfs: @Sendable () async throws -> [PerformanceItem]
    private let fetchForecast: @Sendable () async throws -> DashForecast
    var forecastMap: [String: (close: Double, confidence: String?)] = [:]

    init(fetchKpis: (@Sendable () async throws -> [KpiItem])? = nil,
         fetchPerfs: @escaping @Sendable () async throws -> [PerformanceItem] = { try await API.performances() },
         fetchForecast: @escaping @Sendable () async throws -> DashForecast = { try await API.dashboardForecast(.neutral) }) {
        self.fetchKpis = fetchKpis
        self.fetchPerfs = fetchPerfs
        self.fetchForecast = fetchForecast
    }

    func load() async {
        generation += 1
        let request = generation
        let p = period
        loading = (kpis.isEmpty && perfs.isEmpty)
        annualLoading = annualKpis.isEmpty
        error = nil; kpiError = nil; perfError = nil; annualError = nil
        defer { if request == generation { loading = false; annualLoading = false } }

        let kpiLoader: @Sendable () async throws -> [KpiItem] = fetchKpis ?? {
            try await API.kpis(quarter: p.quarter, year: p.year)
        }
        async let k = kpiLoader()
        async let pf = fetchPerfs()
        async let f = try? fetchForecast()
        async let gmvSum = try? API.kpiQuarterGmvSummary(year: p.year)
        async let wkDelta = try? API.kpiWeeklyDelta(quarter: p.quarter, year: p.year)
        async let annual = API.kpis(year: p.year, allQuarters: true)

        do {
            let rows = try await k
            guard request == generation, !Task.isCancelled else { return }
            kpis = rows
        } catch {
            guard request == generation, !Task.isCancelled else { return }
            if error.invalidatesVisibleData {
                kpis = []; annualKpis = []; quarterGmvSummary = []; weeklyDelta = nil; forecastMap = [:]
            }
            kpiError = error.userFacingMessage
        }
        do {
            let rows = try await pf
            guard request == generation, !Task.isCancelled else { return }
            perfs = rows
        } catch {
            guard request == generation, !Task.isCancelled else { return }
            if error.invalidatesVisibleData { perfs = [] }
            perfError = error.userFacingMessage
        }
        self.error = kpiError ?? perfError
        loading = false

        do {
            let rows = try await annual
            guard request == generation, !Task.isCancelled else { return }
            annualKpis = rows
        } catch {
            guard request == generation, !Task.isCancelled else { return }
            if error.invalidatesVisibleData { annualKpis = [] }
            annualError = error.userFacingMessage
        }
        annualLoading = false
        let (forecast, gSum, wDel) = await (f, gmvSum, wkDelta)
        guard request == generation, !Task.isCancelled else { return }
        quarterGmvSummary = gSum ?? []
        weeklyDelta = wDel
        if kpiError != nil && kpis.isEmpty { forecastMap = [:]; return }
        forecastMap = (p == ReportingPeriod.current()) ? Self.buildMap(forecast) : [:]
    }

    var departmentError: String?
    func ensureDepartments() async {
        guard departments.isEmpty else { return }
        do {
            departments = try await API.departments()
            departmentError = departments.isEmpty ? "暂无可用部门，请检查部门配置" : nil
        } catch {
            departmentError = error.userFacingMessage ?? "部门列表加载失败"
        }
    }

    func selectPeriod(_ next: ReportingPeriod) async {
        guard next != period else { return }
        period = next
        kpis = []
        annualKpis = []
        quarterGmvSummary = []
        weeklyDelta = nil
        forecastMap = [:]
        notice = nil
        await load()
    }

    struct AnnualGroup: Identifiable {
        let key: String
        let deptName: String
        let indicatorName: String
        let unit: String
        let byQuarter: [String: KpiItem]
        var id: String { key }
    }

    var annualGroups: [AnnualGroup] {
        var order: [String] = []
        var map: [String: (dept: String, ind: String, unit: String, qs: [String: KpiItem])] = [:]
        for item in annualKpis {
            let k = "\(item.dept_id ?? 0)||\(item.indicator_name)"
            if map[k] == nil {
                order.append(k)
                map[k] = (item.deptName, item.indicator_name, item.unit ?? "万元", [:])
            }
            if let q = item.quarter { map[k]?.qs[q] = item }
        }
        return order.compactMap { k in
            guard let g = map[k] else { return nil }
            return AnnualGroup(key: k, deptName: g.dept, indicatorName: g.ind, unit: g.unit, byQuarter: g.qs)
        }
    }

    nonisolated static func buildMap(_ f: DashForecast?) -> [String: (close: Double, confidence: String?)] {
        var map: [String: (close: Double, confidence: String?)] = [:]
        for g in f?.dept_groups ?? [] {
            guard let deptId = g.dept_id else { continue }
            for ind in g.indicators ?? [] {
                guard let name = ind.name else { continue }
                map["\(deptId)||\(name)"] = (ind.current_quarter_close, ind.confidence)
            }
        }
        return map
    }
}

struct MetricsView: View {
    @Environment(SessionManager.self) private var session
    @Environment(\.ability) private var ability
    @Environment(\.adaptiveTier) private var tier
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var vm = MetricsVM()

    private func cardColumns(minimum: CGFloat) -> [GridItem] {
        tier == .compact || typeSize.isAccessibilitySize ? [GridItem(.flexible())] : .adaptiveTiles(minimum: minimum)
    }

    private var quarterColumns: [GridItem] {
        Array(repeating: GridItem(.flexible(), spacing: 8), count: typeSize.isAccessibilitySize ? 1 : (tier == .compact ? 2 : 4))
    }

    private func edit(_ item: KpiItem) {
        guard ability.can(.kpiUpdate), item.year == nil || item.year == vm.period.year,
              seg == 1 || item.quarter == nil || item.quarter == vm.period.quarter else { return }
        editingKpi = item
    }
    @State private var seg = 0 // 0=核心指标, 1=年度汇总, 2=业务线业绩
    @State private var editingKpi: KpiItem?
    @State private var showCreateKpi = false
    @State private var showCreateAnnual = false
    @State private var showCreatePerf = false
    @State private var editingPerf: PerformanceItem?

    private var currentError: String? { seg == 2 ? vm.perfError : (seg == 1 ? vm.annualError : vm.kpiError) }
    private var hasCurrentData: Bool { seg == 2 ? !vm.perfs.isEmpty : (seg == 1 ? !vm.annualKpis.isEmpty : !vm.kpis.isEmpty) }
    private var canViewInsights: Bool { ability.canViewInsights }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    Segmented(items: ["核心指标", "年度汇总", "业务线业绩"], selection: $seg)

                    if seg == 0 || seg == 1 {
                        kpiPeriodPicker(showQuarters: seg == 0)
                    }

                    if let note = vm.notice { InlineBanner(text: note, tone: .success) { vm.notice = nil } }

                    LoadStateView(isLoading: seg == 1 ? vm.annualLoading : vm.loading,
                                  error: currentError, retry: { Task { await vm.load() } }, hasContent: hasCurrentData) {
                        switch seg {
                        case 0: kpiSection
                        case 1: annualSection
                        default: perfSection
                        }
                    }
                    Color.clear.frame(height: 80)
                }.padding(16).contentColumn()
            }
            .background(Theme.bgLayout)
            .navigationTitle("指标与目标")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if seg == 0 && ability.can(.kpiCreate) {
                        Button {
                            showCreateKpi = true
                        } label: { Image(systemName: "plus") }
                        .accessibilityLabel("新增 KPI")
                    } else if seg == 1 && ability.can(.kpiCreate) {
                        Button {
                            showCreateAnnual = true
                        } label: { Image(systemName: "plus") }
                        .accessibilityLabel("批量创建年度指标")
                    } else if seg == 2 && ability.can(.performanceCreate) {
                        Button {
                            showCreatePerf = true
                        } label: { Image(systemName: "plus") }
                        .accessibilityLabel("新增业务线业绩")
                    }

                    Gated([.dashboardRead]) {
                        NavigationLink(destination: DashboardForecastView()) {
                            Image(systemName: "chart.line.uptrend.xyaxis")
                        }
                        .accessibilityLabel("经营预测")
                    }
                    if canViewInsights {
                        NavigationLink(destination: InsightsLoopView()) {
                            Image(systemName: "point.3.connected.trianglepath.dotted")
                        }
                        .accessibilityLabel("闭环洞察")
                    }
                }
            }
            .onChange(of: vm.period) { editingKpi = nil }
            .onGrowthDismiss {
                editingKpi = nil
                editingPerf = nil
                showCreateKpi = false
                showCreateAnnual = false
                showCreatePerf = false
            }
            .sheet(item: $editingKpi) { kpi in
                EditKpiSheet(kpi: kpi, canDelete: ability.can(.kpiDelete)) {
                    vm.notice = "KPI 已更新"
                    await vm.load()
                }
            }
            .sheet(isPresented: $showCreateKpi) {
                CreateKpiSheet(vm: vm, defaultYear: vm.period.year, defaultQuarter: vm.period.quarter, userDeptId: session.user?.dept_id) {
                    vm.notice = "KPI 创建成功"
                    await vm.load()
                }
            }
            .sheet(isPresented: $showCreateAnnual) {
                CreateAnnualKpisSheet(vm: vm, defaultYear: vm.period.year, userDeptId: session.user?.dept_id) {
                    vm.notice = "年度四季指标批量创建成功"
                    await vm.load()
                }
            }
            .sheet(isPresented: $showCreatePerf) {
                PerformanceEditorSheet(vm: vm, existing: nil, userDeptId: session.user?.dept_id) {
                    vm.notice = "业务线业绩已保存"
                    await vm.load()
                }
            }
            .sheet(item: $editingPerf) { p in
                PerformanceEditorSheet(vm: vm, existing: p, userDeptId: session.user?.dept_id, canDelete: ability.can(.performanceDelete)) {
                    vm.notice = "业务线业绩已更新"
                    await vm.load()
                }
            }
            .refreshable { await vm.load() }
            .task { if vm.kpis.isEmpty && vm.perfs.isEmpty { await vm.load() } }
        }
        .refinedSurface()
    }

    private func kpiPeriodPicker(showQuarters: Bool) -> some View {
        ReportingPeriodBar(period: vm.period, scope: showQuarters ? .quarters : .annualSummary) { next in
            Task { await vm.selectPeriod(next) }
        }
    }

    // MARK: Tab 1 核心指标
    private var kpiSection: some View {
        VStack(spacing: 14) {
            if !vm.quarterGmvSummary.isEmpty {
                CardView(refined: true, padding: 12) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("\(String(vm.period.year)) 年四季度部门 GMV 汇总（万元）")
                            .font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                        LazyVGrid(columns: quarterColumns, spacing: 8) {
                            ForEach(vm.quarterGmvSummary) { q in
                                let active = q.quarter == vm.period.quarter
                                Button {
                                    var next = vm.period; next.quarter = q.quarter
                                    Task { await vm.selectPeriod(next) }
                                } label: {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(q.quarter).font(.caption2.weight(.bold))
                                            .foregroundStyle(active ? Theme.accentFg : Theme.textSecondary)
                                        Text(q.has_data ? Fmt.decimal(q.actual, digits: 0) : "—")
                                            .font(.subheadline.weight(.bold)).monospacedDigit()
                                            .foregroundStyle(active ? Theme.accentFg : Theme.textPrimary)
                                        Text((q.has_data && q.target > 0 ? q.rate : nil).flatMap { safeInt(from: $0) }.map { "\($0)%" } ?? "—")
                                            .font(.caption2.weight(.semibold)).monospacedDigit()
                                            .foregroundStyle(active ? Theme.accentFg.opacity(0.85) : (q.rate.map { Theme.rateTextColor($0) } ?? Theme.textTertiary))
                                    }
                                    .padding(8).frame(maxWidth: .infinity, alignment: .leading)
                                    .background(active ? Theme.accent : Theme.surface1)
                                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }

            LazyVGrid(columns: cardColumns(minimum: 320), spacing: 12) {
                if vm.kpis.isEmpty { EmptyHint(icon: "target", text: "\(vm.period.label) 暂无 KPI 数据") }
                ForEach(Array(vm.kpis.enumerated()), id: \.element.id) { idx, k in
                    CardView(refined: true, fillHeight: true) {
                        VStack(alignment: .leading, spacing: 10) {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(k.indicator_name).font(.subheadline.weight(.bold))
                                    HStack(spacing: 6) {
                                        Text(k.deptName).font(.footnote).foregroundStyle(Theme.textTertiary)
                                        if let delta = vm.weeklyDelta?.delta(for: k.id), delta != 0 {
                                            Text("周环比 \(delta > 0 ? "+" : "")\(Fmt.decimal(delta))")
                                                .font(.caption2.weight(.semibold)).monospacedDigit()
                                                .foregroundStyle(delta > 0 ? Theme.up : Theme.down)
                                        }
                                    }
                                }
                                Spacer()
                                if let rate = k.observedRate {
                                    RingProgress(rate: rate, timeProgress: k.time_progress, size: 50)
                                } else {
                                    Text("—").foregroundStyle(Theme.textSecondary).accessibilityLabel("暂无完成率")
                                }
                            }
                            HStack {
                                Text("\(k.observedActual.map { DashPresentation.amount($0, k.unit) } ?? "—") / \(k.observedTarget.map { DashPresentation.amount($0, k.unit) } ?? "—")")
                                    .font(.footnote).foregroundStyle(Theme.textSecondary).monospacedDigit()
                                Spacer()
                                if k.observedRate != nil, let label = k.progress_label { StatusTag(label, color: statusKeyColor(k.progress_status)) }
                                if ability.can(.kpiUpdate) {
                                    Button { edit(k) } label: {
                                        Image(systemName: "pencil").font(.caption).foregroundStyle(Theme.accent)
                                            .frame(width: 28, height: 28)
                                            .background(Theme.surface1)
                                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                                            .frame(minWidth: 44, minHeight: 44)
                                            .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("编辑 \(k.indicator_name)")
                                }
                            }
                            if let rate = k.observedRate { progressBar(rate: rate, time: k.time_progress) }
                            forecastTag(k)
                        }
                    }
                    .staggerIn(idx)
                }
            }
        }
    }

    // MARK: Tab 2 年度指标汇总（Q1-Q4 网格）
    private var annualSection: some View {
        LazyVGrid(columns: cardColumns(minimum: 340), spacing: 12) {
            if vm.annualGroups.isEmpty {
                EmptyHint(icon: "calendar", text: "\(String(vm.period.year)) 年暂无年度指标记录")
            }
            ForEach(vm.annualGroups) { grp in
                CardView(refined: true, fillHeight: true) {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(grp.indicatorName).font(.subheadline.weight(.bold))
                                Text("\(grp.deptName) · 单位 \(grp.unit)").font(.caption2).foregroundStyle(Theme.textTertiary)
                            }
                            Spacer()
                            VStack(alignment: .trailing, spacing: 2) {
                                Text(grp.totalRate.map { "\(Fmt.decimal($0, digits: 0))%" } ?? "—")
                                    .font(.headline.weight(.bold)).monospacedDigit()
                                    .foregroundStyle(grp.totalRate.map { Theme.rateTextColor($0) } ?? Theme.textSecondary)
                                Text("\(Fmt.decimal(grp.totalActual)) / \(Fmt.decimal(grp.totalTarget))")
                                    .font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                            }
                        }
                        LazyVGrid(columns: quarterColumns, spacing: 6) {
                            ForEach(["Q1", "Q2", "Q3", "Q4"], id: \.self) { q in
                                let item = grp.byQuarter[q]
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(q).font(.caption2.weight(.bold)).foregroundStyle(Theme.textSecondary)
                                    Text(item.map { Fmt.decimal($0.observedActual, digits: 0) } ?? "—")
                                        .font(.caption.weight(.bold)).monospacedDigit().foregroundStyle(Theme.textPrimary)
                                    Text(item.map { "/\(Fmt.decimal($0.observedTarget, digits: 0))" } ?? "未设")
                                        .font(.system(size: 10)).monospacedDigit().foregroundStyle(Theme.textTertiary)
                                }
                                .padding(7).frame(maxWidth: .infinity, alignment: .leading)
                                .background(Theme.surface1)
                                .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                                .onTapGesture {
                                    if let item { edit(item) }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: Tab 3 业务线业绩（完整 Q1–Q4 季度拆解 + CRUD）
    private var perfSection: some View {
        LazyVGrid(columns: cardColumns(minimum: 320), spacing: 12) {
            if vm.perfs.isEmpty { EmptyHint(icon: "chart.bar", text: "暂无业绩数据") }
            ForEach(vm.perfs) { p in
                CardView(refined: true, fillHeight: true) {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(p.business_type) · \(p.indicator)").font(.subheadline.weight(.bold))
                                Text("\(p.deptName)\(p.year.map { " · \($0)年" } ?? "")").font(.caption2).foregroundStyle(Theme.textTertiary)
                            }
                            Spacer()
                            if p.observedRate != nil, let w = p.warning_status { StatusTag(w) }
                            if ability.can(.performanceUpdate) {
                                Button {
                                    editingPerf = p
                                } label: {
                                    Image(systemName: "pencil").font(.caption).foregroundStyle(Theme.accent)
                                        .frame(width: 28, height: 28)
                                        .background(Theme.surface1)
                                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                                        .frame(minWidth: 44, minHeight: 44)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("编辑业绩 \(p.business_type) \(p.indicator)")
                            }
                        }
                        HStack {
                            Text("\(p.observedActual.map { DashPresentation.amount($0, p.unit) } ?? "—") / \(p.observedTarget.map { DashPresentation.amount($0, p.unit) } ?? "—")")
                                .font(.footnote).foregroundStyle(Theme.textSecondary).monospacedDigit()
                            Spacer()
                            Text(p.observedRate.map { "\(Fmt.decimal($0, digits: 0))%" } ?? "—")
                                .font(.subheadline.weight(.bold)).foregroundStyle(p.observedRate.map { Theme.rateTextColor($0) } ?? Theme.textSecondary).monospacedDigit()
                            if p.gap != 0 { Text("差 \(DashPresentation.amount(abs(p.gap), p.unit))").font(.footnote).foregroundStyle(Theme.danger).monospacedDigit() }
                        }
                        if let rate = p.observedRate { progressBar(rate: rate, time: nil) }

                        // Q1–Q4 季度完成/目标细分
                        LazyVGrid(columns: quarterColumns, spacing: 6) {
                            ForEach(p.quarters, id: \.label) { q in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(q.label).font(.system(size: 10, weight: .bold)).foregroundStyle(Theme.textTertiary)
                                    Text(q.actual.map { Fmt.decimal($0, digits: 0) } ?? "—")
                                        .font(.caption.weight(.bold)).monospacedDigit().foregroundStyle(Theme.textPrimary)
                                    Text(q.target.map { "目 \(Fmt.decimal($0, digits: 0))" } ?? "—")
                                        .font(.system(size: 10)).monospacedDigit().foregroundStyle(Theme.textTertiary)
                                }
                                .padding(7).frame(maxWidth: .infinity, alignment: .leading)
                                .background(Theme.surface1)
                                .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            }
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func forecastTag(_ k: KpiItem) -> some View {
        if let deptId = k.dept_id,
           let fc = vm.forecastMap["\(deptId)||\(k.indicator_name)"],
           fc.close > 0 {
            let hit: Bool? = k.target > 0 ? fc.close >= k.target : nil
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text("预计收官").font(.footnote).foregroundStyle(Theme.textTertiary)
                SettleNumberText(value: fc.close, format: { "\(safeIntValue($0))" },
                                 font: .system(.footnote, design: .rounded, weight: .semibold),
                                 color: BusinessInk.annual(hit))
                Text("\(k.unit ?? "") · P50").font(.footnote).foregroundStyle(Theme.textTertiary)
                Spacer()
            }
        }
    }

    private func progressBar(rate: Double, time: Double?) -> some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.border).frame(height: 8)
                Capsule().fill(Theme.gradient(for: rate, timeProgress: time)).frame(width: geo.size.width * max(0, min(rate, 100)) / 100, height: 8)
                if let time {
                    Rectangle().fill(Theme.textTertiary).frame(width: 2, height: 12)
                        .offset(x: geo.size.width * max(0, min(time, 100)) / 100 - 1)
                }
            }
        }.frame(height: 12)
    }

    private func statusKeyColor(_ key: String?) -> Color {
        switch key { case "success", "normal": return Theme.success; case "warning": return Theme.warning; case "error": return Theme.danger; default: return Theme.textSecondary }
    }
}

// MARK: - 编辑 / 删除 KPI

private struct EditKpiSheet: View {
    @Environment(\.dismiss) private var dismiss
    let kpi: KpiItem
    var canDelete: Bool = false
    let onSaved: () async -> Void
    private let initialActualText: String
    private let initialTargetText: String
    @State private var actualText: String
    @State private var targetText: String
    @State private var saving = false
    @State private var confirmDelete = false
    @State private var error: String?

    private static func exactDecimal(_ v: Double) -> String {
        if v.rounded() == v, abs(v) < 1e12 { return String(Int64(v)) }
        return String(v)
    }

    init(kpi: KpiItem, canDelete: Bool = false, onSaved: @escaping () async -> Void) {
        self.kpi = kpi; self.canDelete = canDelete; self.onSaved = onSaved
        let aStr = kpi.observedActual.map(Self.exactDecimal) ?? ""
        let tStr = kpi.observedTarget.map(Self.exactDecimal) ?? ""
        self.initialActualText = aStr; self.initialTargetText = tStr
        _actualText = State(initialValue: aStr)
        _targetText = State(initialValue: tStr)
    }

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [actualText, targetText]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        isDirty && (actualText == initialActualText || BusinessNumber.validDecimal(actualText))
            && (targetText == initialTargetText || BusinessNumber.validDecimal(targetText))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("\(kpi.deptName) · \(kpi.indicator_name)（\(kpi.unit ?? "万元")）") {
                    HStack { Text("完成值"); TextField("0", text: $actualText).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                    HStack { Text("目标值"); TextField("0", text: $targetText).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                }
                if canDelete {
                    Section { Button("删除此 KPI 指标", role: .destructive) { confirmDelete = true } }
                }
                if let error {
                    Section { Label(error, systemImage: "exclamationmark.circle").font(.caption).foregroundStyle(Theme.feedbackError) }
                }
            }
            .numericKeyboardDone()
            .onAppear {
                guard initialDraft == nil else { return }
                initialDraft = draftValues
            }
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle("更新 KPI 数值")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "保存中…" : "保存") { Task { await save() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || !canSave)
                }
            }
            .onGrowthDismiss { confirmDelete = false }
            .alert("确认删除指标「\(kpi.indicator_name)」？", isPresented: $confirmDelete) {
                Button("取消", role: .cancel) {}
                Button("删除", role: .destructive) { Task { await deleteSelf() } }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func save() async {
        guard !saving else { return }
        let aTrim = actualText.trimmingCharacters(in: .whitespaces)
        let tTrim = targetText.trimmingCharacters(in: .whitespaces)
        var patch: [String: JSONValue] = [:]
        do {
            if aTrim != initialActualText { patch["actual"] = .double(try BusinessNumber.decimal(aTrim, "完成值")) }
            if tTrim != initialTargetText { patch["target"] = .double(try BusinessNumber.decimal(tTrim, "目标值")) }
        } catch let e {
            error = e.userFacingMessage
            return
        }
        guard !patch.isEmpty else { dismiss(); return }
        saving = true; error = nil
        do {
            try await API.updateKpi(kpi.id, body: patch, updatedAt: kpi.updated_at)
            await onSaved(); dismiss()
        } catch let err { error = err.userFacingMessage }
        saving = false
    }

    private func deleteSelf() async {
        saving = true; error = nil
        do { try await API.deleteKpi(kpi.id); await onSaved(); dismiss() }
        catch let err { error = err.userFacingMessage }
        saving = false
    }
}

// MARK: - 新增单季 KPI / 批量建年度 KPI / 业绩 CRUD

private struct CreateKpiSheet: View {
    let vm: MetricsVM
    private var departments: [DeptFull] { vm.departments }
    let defaultYear: Int
    let defaultQuarter: String
    let userDeptId: Int?
    let onSaved: () async -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var deptId = 0
    @State private var quarter = "Q1"
    @State private var name = ""
    @State private var unit = "万元"
    @State private var target = ""
    @State private var actual = "0"
    @State private var saving = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [String(deptId), quarter, name, unit, target,
         actual]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        deptId > 0 && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && BusinessNumber.validDecimal(target) && BusinessNumber.validDecimal(actual)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("新建季度 KPI（\(String(defaultYear)) 年）") {
                    DepartmentPicker(vm: vm, selection: $deptId, preferred: userDeptId)
                    Picker("季度", selection: $quarter) { ForEach(["Q1", "Q2", "Q3", "Q4"], id: \.self) { Text($0).tag($0) } }.pickerStyle(.segmented)
                    TextField("指标名称（如 GMV / 净利润）", text: $name)
                    TextField("单位（默认 万元）", text: $unit)
                    HStack { Text("目标值"); TextField("0", text: $target).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                    HStack { Text("当前完成"); TextField("0", text: $actual).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
            }
            .numericKeyboardDone()
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle("新增 KPI")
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
                quarter = defaultQuarter
                deptId = userDeptId ?? departments.first?.id ?? 0
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func save() async {
        guard !saving else { return }
        let ind = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard departments.contains(where: { $0.id == deptId }), !ind.isEmpty else { error = "请填写部门与指标名称"; return }
        saving = true; error = nil
        do {
            _ = try await API.createKpi([
                "dept_id": JSONValue(deptId), "year": JSONValue(defaultYear), "quarter": JSONValue(quarter),
                "indicator_name": JSONValue(ind), "unit": JSONValue(unit.isEmpty ? "万元" : unit),
                "target": .double(try BusinessNumber.decimal(target, "目标值")),
                "actual": .double(try BusinessNumber.decimal(actual, "当前完成")),
            ])
            await onSaved(); dismiss()
        } catch let e { error = e.userFacingMessage }
        saving = false
    }
}

private struct CreateAnnualKpisSheet: View {
    let vm: MetricsVM
    private var departments: [DeptFull] { vm.departments }
    let defaultYear: Int
    let userDeptId: Int?
    let onSaved: () async -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var deptId = 0
    @State private var name = ""
    @State private var unit = "万元"
    @State private var q1 = ""
    @State private var q2 = ""
    @State private var q3 = ""
    @State private var q4 = ""
    @State private var saving = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [String(deptId), name, unit, q1, q2,
         q3, q4]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        deptId > 0 && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && [q1, q2, q3, q4].contains { BusinessNumber.validDecimal($0) }
            && [q1, q2, q3, q4].allSatisfy { BusinessNumber.validDecimal($0, optional: true) }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("批量建 \(String(defaultYear)) 年四季指标（原子提交）") {
                    DepartmentPicker(vm: vm, selection: $deptId, preferred: userDeptId)
                    TextField("指标名称", text: $name)
                    TextField("单位", text: $unit)
                }
                Section("各季度目标（留空季度不创建）") {
                    HStack { Text("Q1 目标"); TextField("留空跳过", text: $q1).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                    HStack { Text("Q2 目标"); TextField("留空跳过", text: $q2).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                    HStack { Text("Q3 目标"); TextField("留空跳过", text: $q3).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                    HStack { Text("Q4 目标"); TextField("留空跳过", text: $q4).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
            }
            .numericKeyboardDone()
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle("批量创建年度指标")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("创建") { Task { await save() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || !canSave)
                }
            }
            .onAppear {
                guard initialDraft == nil else { return }
                defer { initialDraft = draftValues }
                deptId = userDeptId ?? departments.first?.id ?? 0
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func save() async {
        guard !saving else { return }
        let ind = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard departments.contains(where: { $0.id == deptId }), !ind.isEmpty else { error = "请填写部门与指标名"; return }
        var quarters: [JSONValue] = []
        for (q, txt) in [("Q1", q1), ("Q2", q2), ("Q3", q3), ("Q4", q4)] {
            guard !txt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            do {
                let value = try BusinessNumber.decimal(txt, "\(q) 目标")
                quarters.append(.object(["quarter": .string(q), "target": .double(value), "actual": .int(0)]))
            } catch let e {
                error = e.userFacingMessage
                return
            }
        }
        guard !quarters.isEmpty else { error = "请至少填写一个季度的目标"; return }
        saving = true; error = nil
        do {
            try await API.createAnnualKpis([
                "dept_id": JSONValue(deptId), "year": JSONValue(defaultYear),
                "indicator_name": JSONValue(ind), "unit": JSONValue(unit.isEmpty ? "万元" : unit),
                "quarters": .array(quarters),
            ])
            await onSaved(); dismiss()
        } catch let e { error = e.userFacingMessage }
        saving = false
    }
}

private struct PerformanceEditorSheet: View {
    let vm: MetricsVM
    private var departments: [DeptFull] { vm.departments }
    let existing: PerformanceItem?
    let userDeptId: Int?
    var canDelete: Bool = false
    let onSaved: () async -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var deptId = 0
    @State private var businessType = ""
    @State private var indicator = ""
    @State private var unit = "万元"
    @State private var q1T = ""; @State private var q1A = ""
    @State private var q2T = ""; @State private var q2A = ""
    @State private var q3T = ""; @State private var q3A = ""
    @State private var q4T = ""; @State private var q4A = ""
    @State private var saving = false
    @State private var confirmDelete = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [String(deptId), businessType, indicator, unit, q1T,
         q1A, q2T, q2A, q3T, q3A,
         q4T, q4A]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        deptId > 0 && !businessType.isEmpty && !indicator.isEmpty
            && [q1T, q1A, q2T, q2A, q3T, q3A, q4T, q4A].allSatisfy { BusinessNumber.validDecimal($0, optional: true) }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("业务线信息") {
                    DepartmentPicker(vm: vm, selection: $deptId, preferred: userDeptId)
                    TextField("业务类型（如 连包 / 会员）", text: $businessType)
                    TextField("指标名（如 GMV / 收入）", text: $indicator)
                    TextField("单位", text: $unit)
                }
                Section("季度目标 / 实际") {
                    qRow("Q1", $q1T, $q1A)
                    qRow("Q2", $q2T, $q2A)
                    qRow("Q3", $q3T, $q3A)
                    qRow("Q4", $q4T, $q4A)
                }
                if existing != nil && canDelete {
                    Section { Button("删除此条业绩记录", role: .destructive) { confirmDelete = true } }
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
            }
            .numericKeyboardDone()
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle(existing == nil ? "新增业务线业绩" : "编辑业务线业绩")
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
                    businessType = ex.business_type; indicator = ex.indicator; unit = ex.unit ?? "万元"
                    q1T = ex.q1_target.map { String($0) } ?? ""; q1A = ex.q1_actual.map { String($0) } ?? ""
                    q2T = ex.q2_target.map { String($0) } ?? ""; q2A = ex.q2_actual.map { String($0) } ?? ""
                    q3T = ex.q3_target.map { String($0) } ?? ""; q3A = ex.q3_actual.map { String($0) } ?? ""
                    q4T = ex.q4_target.map { String($0) } ?? ""; q4A = ex.q4_actual.map { String($0) } ?? ""
                } else {
                    deptId = userDeptId ?? departments.first?.id ?? 0
                }
            }
            .onGrowthDismiss { confirmDelete = false }
            .alert("确认删除此业务线业绩？", isPresented: $confirmDelete) {
                Button("取消", role: .cancel) {}
                Button("删除", role: .destructive) { Task { await deleteSelf() } }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func qRow(_ q: String, _ t: Binding<String>, _ a: Binding<String>) -> some View {
        HStack(spacing: 8) {
            Text(q).font(.subheadline.weight(.bold)).frame(width: 30, alignment: .leading)
            TextField("目标", text: t).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
            Text("/").foregroundStyle(Theme.textTertiary)
            TextField("实际", text: a).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
        }
    }

    private func save() async {
        guard !saving else { return }
        guard departments.contains(where: { $0.id == deptId }), !businessType.isEmpty, !indicator.isEmpty else { error = "请填写部门、业务类型与指标"; return }
        saving = true; error = nil
        var body: [String: JSONValue] = [
            "dept_id": JSONValue(deptId),
            "business_type": JSONValue(businessType),
            "indicator": JSONValue(indicator),
            "unit": JSONValue(unit.isEmpty ? "万元" : unit),
        ]
        do {
            for (quarter, target, actual) in [("q1", q1T, q1A), ("q2", q2T, q2A), ("q3", q3T, q3A), ("q4", q4T, q4A)] {
                let prior = existing?.quarters.first { $0.label == quarter.uppercased() }
                if prior?.target != nil || !target.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    body["\(quarter)_target"] = .double(try BusinessNumber.decimal(target, "\(quarter.uppercased()) 目标"))
                }
                if prior?.actual != nil || !actual.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    body["\(quarter)_actual"] = .double(try BusinessNumber.decimal(actual, "\(quarter.uppercased()) 实际"))
                }
            }
            if let ex = existing { try await API.updatePerformance(ex.id, body: body) }
            else { _ = try await API.createPerformance(body) }
            await onSaved(); dismiss()
        } catch let e { error = e.userFacingMessage }
        saving = false
    }

    private func deleteSelf() async {
        guard let ex = existing else { return }
        saving = true
        do { try await API.deletePerformance(ex.id); await onSaved(); dismiss() }
        catch let e { error = e.userFacingMessage }
        saving = false
    }
}

extension MetricsVM.AnnualGroup {
    private func sum(_ key: KeyPath<KpiItem, Double?>) -> Double? {
        let values = byQuarter.values.compactMap { $0[keyPath: key] }
        guard !values.isEmpty, values.count == byQuarter.count else { return nil }
        return values.reduce(0, +)
    }

    var totalTarget: Double? { sum(\.observedTarget) }
    var totalActual: Double? { sum(\.observedActual) }
    var totalRate: Double? {
        guard let totalTarget, totalTarget > 0, let totalActual else { return nil }
        return totalActual / totalTarget * 100
    }
}

private struct DepartmentPicker: View {
    let vm: MetricsVM
    @Binding var selection: Int
    let preferred: Int?

    var body: some View {
        Group {
            if let error = vm.departmentError {
                DictionaryRetry(message: error) { await load() }
            } else if vm.departments.isEmpty {
                ProgressView("正在加载部门")
            } else {
                Picker("部门", selection: $selection) {
                    ForEach(vm.departments) { Text($0.name).tag($0.id) }
                }
            }
        }
        .task { await load() }
    }

    private func load() async {
        await vm.ensureDepartments()
        guard !vm.departments.contains(where: { $0.id == selection }) else { return }
        selection = vm.departments.first(where: { $0.id == preferred })?.id ?? vm.departments.first?.id ?? 0
    }
}
