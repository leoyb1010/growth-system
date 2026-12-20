import SwiftUI
import Charts

// ============================================================================
// CPS 经营预测全功能工作台（对齐 Web CpsForecastTab）
// ----------------------------------------------------------------------------
// · 支持直接嵌入 BusinessView「预测」子页签（embedded: true）或独立推入
// · 日流速模型：新签强度(0~300%) + 恢复天数 + 续费衰减(0~40%/月) + 产品线拆分 & 一键「停此线/恢复」
// · 月度队列模型（GET /cps/forecast/cohort）：队列断档预警 + 7参数芯片 + 人工口径覆盖 + 月 GMV 图表 + 12月队列明细表
// · AI 预测解读（POST /cps/ai/forecast-insight）：结构化结论 / 驱动拆解 / 分周期解读 / 行动建议
// ============================================================================

@MainActor
@Observable
final class ForecastVM {
    var forecast: CpsForecast?
    var cohort: CpsCohortForecast?
    var aiInsight: CpsAiForecastInsight?
    var loading = false
    var loadingCohort = false
    var loadingAi = false
    var error: String?
    var cohortError: String?
    var aiError: String?

    // 维度筛选
    let dictionaries = CpsDictionaries()
    var channels: [CpsDictItem] { dictionaries.channels }
    var products: [CpsDictItem] { dictionaries.products }
    var selectedChannels: Set<Int> = [] { didSet { if oldValue != selectedChannels { invalidateInsight() } } }
    var selectedProducts: Set<Int> = [] { didSet { if oldValue != selectedProducts { invalidateInsight() } } }

    // 新签情景
    var factor: Double = 100 { didSet { if oldValue != factor { invalidateInsight() } } }       // 新签强度 %
    var recover = false { didSet { if oldValue != recover { invalidateInsight() } } }
    var recoverDays = 14 { didSet { if oldValue != recoverDays { invalidateInsight() } } }
    var decay: Double = 0 { didSet { if oldValue != decay { invalidateInsight() } } }          // 续费衰减 0~40 %/月
    var targetProductIds: Set<Int> = [] { didSet { if oldValue != targetProductIds { invalidateInsight() } } }

    // 队列模型人工口径覆盖
    var overrideKeep: Double? = nil { didSet { if oldValue != overrideKeep { invalidateInsight() } } }
    var overrideArpuNew: Double? = nil { didSet { if oldValue != overrideArpuNew { invalidateInsight() } } }
    var overrideArpuRen: Double? = nil { didSet { if oldValue != overrideArpuRen { invalidateInsight() } } }
    var overrideRetention: Double? = nil { didSet { if oldValue != overrideRetention { invalidateInsight() } } }

    @ObservationIgnored private var reloadTask: Task<Void, Never>?
    @ObservationIgnored private var dailyGeneration = 0
    @ObservationIgnored private var cohortGeneration = 0

    var scenarioActive: Bool { factor != 100 || decay > 0 || !targetProductIds.isEmpty }
    var hasFilter: Bool { !selectedChannels.isEmpty || !selectedProducts.isEmpty }
    var hasCohortOverride: Bool {
        overrideKeep != nil || overrideArpuNew != nil || overrideArpuRen != nil || overrideRetention != nil
    }

    func loadDicts() async { await dictionaries.loadDicts() }

    private func dailyQuery() -> [String: String] {
        var q: [String: String] = [:]
        if !selectedChannels.isEmpty { q["channel_ids"] = selectedChannels.sorted().map(String.init).joined(separator: ",") }
        if !selectedProducts.isEmpty { q["product_ids"] = selectedProducts.sorted().map(String.init).joined(separator: ",") }
        q["new_sign_factor"] = String(factor / 100)
        if recover { q["recover_after_days"] = String(recoverDays) }
        if decay > 0 { q["renewal_decay_monthly"] = String(decay / 100) }
        if !targetProductIds.isEmpty {
            q["target_product_ids"] = targetProductIds.sorted().map(String.init).joined(separator: ",")
        }
        return q
    }

    private func cohortQuery() -> [String: String] {
        var q: [String: String] = ["horizon_months": "12"]
        if !selectedChannels.isEmpty { q["channel_ids"] = selectedChannels.sorted().map(String.init).joined(separator: ",") }
        if !selectedProducts.isEmpty { q["product_ids"] = selectedProducts.sorted().map(String.init).joined(separator: ",") }
        if let v = overrideKeep { q["keep"] = String(v) }
        if let v = overrideArpuNew { q["arpu_new"] = String(v) }
        if let v = overrideArpuRen { q["arpu_ren"] = String(v) }
        if let v = overrideRetention { q["retention"] = String(v) }
        return q
    }

    func load() async {
        dailyGeneration += 1
        cohortGeneration += 1
        let dReq = dailyGeneration
        let cReq = cohortGeneration
        loading = (forecast == nil); error = nil
        async let fcTask = API.cpsForecast(query: dailyQuery())
        async let chTask: CpsCohortForecast? = {
            do { return try await API.cpsCohortForecast(query: cohortQuery()) }
            catch { return nil }
        }()
        do {
            let fcVal = try await fcTask
            let chVal = await chTask
            if dReq == dailyGeneration { forecast = fcVal }
            if cReq == cohortGeneration { cohort = chVal }
        } catch let err {
            _ = await chTask
            guard dReq == dailyGeneration else { return }
            if err.invalidatesVisibleData {
                forecast = nil
                if cReq == cohortGeneration { cohort = nil }
            }
            error = err.userFacingMessage
        }
        if dReq == dailyGeneration { loading = false }
    }

    func reloadCohort() async {
        cohortGeneration += 1
        let cReq = cohortGeneration
        loadingCohort = true; cohortError = nil
        do {
            let val = try await API.cpsCohortForecast(query: cohortQuery())
            guard cReq == cohortGeneration else { return }
            cohort = val
        } catch let err {
            guard cReq == cohortGeneration else { return }
            if err.invalidatesVisibleData { cohort = nil }
            cohortError = err.userFacingMessage
        }
        if cReq == cohortGeneration { loadingCohort = false }
    }

    @ObservationIgnored private var factorBeforeStop: Double?

    func toggleStopProductLine(_ productId: Int) {
        if targetProductIds.contains(productId) {
            targetProductIds.remove(productId)
            if targetProductIds.isEmpty && factor == 0 {
                factor = factorBeforeStop ?? 100
                factorBeforeStop = nil
            }
        } else {
            if factor != 0 { factorBeforeStop = factor }
            targetProductIds.insert(productId)
            factor = 0
        }
        reload()
    }

    @ObservationIgnored private var insightGeneration = 0

    private func invalidateInsight() {
        insightGeneration += 1
        aiInsight = nil
        aiError = nil
        loadingAi = false
    }

    func runAiForecastInsight() async {
        insightGeneration += 1
        let request = insightGeneration
        loadingAi = true; aiError = nil
        var body: [String: JSONValue] = [
            "new_sign_factor": JSONValue(factor / 100),
            "renewal_decay_monthly": JSONValue(decay / 100),
        ]
        if !selectedChannels.isEmpty { body["channel_ids"] = JSONValue(selectedChannels.sorted().map(String.init).joined(separator: ",")) }
        if !selectedProducts.isEmpty { body["product_ids"] = JSONValue(selectedProducts.sorted().map(String.init).joined(separator: ",")) }
        if recover { body["recover_after_days"] = JSONValue(recoverDays) }
        if !targetProductIds.isEmpty { body["target_product_ids"] = JSONValue(targetProductIds.sorted().map(String.init).joined(separator: ",")) }
        defer { if request == insightGeneration { loadingAi = false } }
        do {
            let result = try await API.cpsAiForecastInsight(body)
            guard request == insightGeneration else { return }
            aiInsight = result
        } catch let err {
            guard request == insightGeneration else { return }
            aiError = err.userFacingMessage
        }
    }

    func reload(debounceMs: UInt64 = 0) {
        reloadTask?.cancel()
        reloadTask = Task { [weak self] in
            if debounceMs > 0 { try? await Task.sleep(nanoseconds: debounceMs * 1_000_000) }
            if Task.isCancelled { return }
            await self?.load()
        }
    }
}

struct ForecastView: View {
    var embedded: Bool = false
    var refreshTick: Int = 0

    @Environment(\.ability) private var ability
    @State private var vm = ForecastVM()
    @Environment(\.dynamicTypeSize) private var typeSize

    private func tiles(_ minimum: CGFloat) -> [GridItem] {
        typeSize.isAccessibilitySize ? [GridItem(.flexible())] : .adaptiveTiles(minimum: minimum)
    }
    @State private var showFilter = false
    @State private var showCohortOverride = false
    @State private var showAiSheet = false
    @State private var showCohortGap = false

    var body: some View {
        Group {
            if embedded {
                forecastBody
            } else {
                ScrollView {
                    forecastBody
                        .padding(16)
                        .contentColumn()
                    Color.clear.frame(height: 40)
                }
                .background(Theme.bgLayout)
                .navigationTitle("CPS 经营预测")
                .navigationBarTitleDisplayMode(.inline)
                .refreshable { await vm.load() }
            }
        }
        .onGrowthDismiss {
            showFilter = false
            showCohortOverride = false
            showAiSheet = false
            showCohortGap = false
        }
        .sheet(isPresented: $showFilter) {
            CpsDimensionFilterSheet(
                dictionaries: vm.dictionaries,
                selectedChannels: vm.selectedChannels,
                selectedProducts: vm.selectedProducts
            ) { ch, pr in
                vm.selectedChannels = ch
                vm.selectedProducts = pr
                vm.reload()
            }
        }
        .sheet(isPresented: $showCohortOverride) {
            CohortOverrideSheet(vm: vm) { Task { await vm.reloadCohort() } }
        }
        .sheet(isPresented: $showAiSheet) { forecastAiSheet }
        .task {
            if vm.channels.isEmpty || vm.products.isEmpty { await vm.loadDicts() }
            if vm.forecast == nil { await vm.load() }
        }
        .businessRefresh(revision: refreshTick) { await vm.load() }
        .onChange(of: refreshTick) { _, _ in Task { await vm.load() } }
    }

    private var forecastBody: some View {
        VStack(spacing: 14) {
            // 工具条：维度筛选 + AI 预测解读
            AdaptiveRow {
                Button { showFilter = true } label: {
                    Label(
                        vm.hasFilter ? "已选 \(vm.selectedChannels.count)渠道/\(vm.selectedProducts.count)产品" : "筛选渠道与产品",
                        systemImage: vm.hasFilter ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle"
                    )
                    .font(.caption.weight(.semibold))
                    .padding(.horizontal, 10).touchTarget()
                    .background(Theme.bgCard).foregroundStyle(Theme.textPrimary)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                }
                .buttonStyle(.plain)

                if vm.hasFilter {
                    Button {
                        vm.selectedChannels.removeAll()
                        vm.selectedProducts.removeAll()
                        vm.reload()
                    } label: {
                        Text("重置").font(.footnote.weight(.semibold)).foregroundStyle(Theme.accent).touchTarget()
                    }
                }

                Spacer()

                if ability.can(.aiUse) && !ability.cpsCountOnly {
                    Button {
                        showAiSheet = true
                        if vm.aiInsight == nil { Task { await vm.runAiForecastInsight() } }
                    } label: {
                        Label("AI 解读", systemImage: "sparkles")
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 10).touchTarget()
                            .background(Theme.accent).foregroundStyle(Theme.accentFg)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    }
                    .buttonStyle(.plain)
                }
            }

            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { vm.reload() }, hasContent: vm.forecast != nil) {
                if vm.forecast?.insufficient_data == true {
                    EmptyHint(icon: "chart.line.flattrend.xyaxis", text: vm.forecast?.message ?? "连续日数据不足，无法预测")
                } else {
                    VStack(spacing: 16) {
                        // 上半区：日流速情景 + 四周期卡 + 分叉图
                        AdaptiveTwoColumn(minTier: .wide, spacing: 14, leadingRatio: 0.36) {
                            VStack(spacing: 14) {
                                scenarioCard
                                modelMeta
                            }
                        } trailing: {
                            VStack(spacing: 14) {
                                horizonGrid
                                forkChart
                            }
                        }

                        // 产品线拆分 + 一键「停此线 / 恢复」
                        if let pb = vm.forecast?.product_breakdown, !pb.isEmpty {
                            productBreakdownCard(pb)
                        }

                        // 下半区：月度队列预测（完整 Cohort 模块）
                        if let c = vm.cohort {
                            cohortSection(c)
                        }

                        Text("* P25–P75 四分位带；所有预测均为推算、非对账数字，越长周期不确定性越大。")
                            .font(.caption2).foregroundStyle(Theme.textTertiary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
        }
    }

    // MARK: 新签情景控制卡
    private var scenarioCard: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    SectionTitle(text: "新签情景模拟")
                    if vm.scenarioActive {
                        Button("重置情景") {
                            vm.factor = 100; vm.decay = 0; vm.recover = false; vm.targetProductIds.removeAll()
                            vm.reload()
                        }
                        .font(.caption2.weight(.semibold)).foregroundStyle(Theme.accent)
                    }
                }
                Text("调整新签强度或暂停产品线，查看各期实收变化。")
                    .font(.caption).foregroundStyle(Theme.textSecondary)

                HStack {
                    Text("新签强度").font(.subheadline)
                    Spacer()
                    Text("\(safeIntValue(vm.factor))%").font(.subheadline.weight(.bold)).monospacedDigit()
                        .foregroundStyle(vm.factor < 100 ? Theme.down : vm.factor > 100 ? Theme.up : Theme.textPrimary)
                }
                PresetChipBar(values: [0, 50, 100, 150], selection: vm.factor, title: {
                    [0: "停投", 50: "腰斩", 100: "维持", 150: "加投"][$0] ?? ""
                }) { vm.factor = $0; vm.reload() }
                Slider(value: $vm.factor, in: 0...300, step: 10) { editing in if !editing { vm.reload() } }
                    .tint(Theme.accent)

                Divider()

                Toggle(isOn: $vm.recover) { Text("设定恢复").font(.subheadline) }
                    .onChange(of: vm.recover) { vm.reload() }
                if vm.recover {
                    Stepper("\(vm.recoverDays) 天后恢复到正常", value: $vm.recoverDays, in: 1...180, step: 1)
                        .font(.caption)
                        .onChange(of: vm.recoverDays) { vm.reload(debounceMs: 350) }
                }

                HStack {
                    Text("续费延迟衰减").font(.subheadline)
                    Spacer()
                    Text("\(safeIntValue(vm.decay))%/月").font(.subheadline.weight(.semibold)).monospacedDigit()
                }
                Text("按月模拟续费衰减，范围 0–40%。")
                    .font(.caption2).foregroundStyle(Theme.textTertiary)
                Slider(value: $vm.decay, in: 0...40, step: 1) { editing in if !editing { vm.reload() } }
                    .tint(Theme.accent)
            }
        }
    }

    // MARK: 模型口径（含日波动 / R² / 补水比）
    private var modelMeta: some View {
        Group {
            if let m = vm.forecast?.model {
                CardView(refined: true, padding: 12) {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Label("锚点 \(vm.forecast?.as_of ?? "—")", systemImage: "calendar").font(.caption2).foregroundStyle(Theme.textSecondary)
                            Spacer()
                            Text("连续数据 \(vm.forecast?.data_days ?? 0) 天").font(.caption2).foregroundStyle(Theme.textTertiary)
                        }
                        LazyVGrid(columns: tiles(92), spacing: 8) {
                            metaItem("续费日均", "¥\(Fmt.money(m.renewal_daily))")
                            metaItem("新签日均", "¥\(Fmt.money(m.newsign_daily))")
                            metaItem("续费占比", "\(Fmt.decimal(m.renewal_share_pct))%")
                            metaItem("日波动 σ", "¥\(Fmt.money(m.daily_volatility))")
                            metaItem("趋势 R²", String(format: "%.2f", m.trend_r2))
                            metaItem("池补水比", m.pool_inflow_ratio.map { Ratio.pctText($0, digits: 0) } ?? "—")
                        }
                    }
                }
            }
        }
    }

    private func metaItem(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption2).foregroundStyle(Theme.textTertiary)
            Text(value).font(.footnote.weight(.bold)).foregroundStyle(Theme.textPrimary).monospacedDigit()
        }
        .padding(7).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface1).clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
    }

    // MARK: 周期卡
    private var horizonGrid: some View {
        LazyVGrid(columns: tiles(180), spacing: 12) {
            ForEach(vm.forecast?.horizons ?? []) { h in
                HorizonCard(h: h, scenarioActive: vm.scenarioActive)
            }
        }
    }

    // MARK: 分叉图
    private var forkChart: some View {
        Group {
            let weeks = vm.forecast?.series_weekly ?? []
            if weeks.count > 1 {
                CardView(refined: true) {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(text: "周实收：实际 → 预测分叉")
                        Chart {
                            ForEach(weeks) { w in
                                if let a = w.actual {
                                    AreaMark(x: .value("周", String((w.week ?? "").suffix(5))), y: .value("实收", a))
                                        .foregroundStyle(Theme.upWash)
                                    LineMark(x: .value("周", String((w.week ?? "").suffix(5))), y: .value("实收", a), series: .value("类型", "历史实际"))
                                        .foregroundStyle(Theme.up)
                                        .lineStyle(StrokeStyle(lineWidth: 2))
                                }
                            }
                            ForEach(weeks) { w in
                                if let b = w.baseline {
                                    LineMark(x: .value("周", String((w.week ?? "").suffix(5))), y: .value("实收", b), series: .value("类型", "基准预测"))
                                        .foregroundStyle(Theme.up)
                                        .lineStyle(StrokeStyle(lineWidth: 2, dash: [5, 3]))
                                }
                            }
                            if vm.scenarioActive {
                                ForEach(weeks) { w in
                                    if let s = w.scenario {
                                        LineMark(x: .value("周", String((w.week ?? "").suffix(5))), y: .value("实收", s), series: .value("类型", "情景预测"))
                                            .foregroundStyle(Theme.down)
                                            .lineStyle(StrokeStyle(lineWidth: 2, dash: [5, 3]))
                                    }
                                }
                            }
                        }
                        .chartFrame(200, regularScale: 1.45)
                        .chartXAxis {
                            let tickSet = Set(ChartAxis.thinned(weeks.map { String(($0.week ?? "").suffix(5)) }, maxCount: 6))
                            AxisMarks { val in
                                if let s = val.as(String.self), tickSet.contains(s) {
                                    AxisValueLabel { Text(s).font(.caption2).monospacedDigit() }
                                }
                            }
                        }
                        HStack(spacing: 14) {
                            forkLegend(Theme.up, "历史实际", dashed: false)
                            forkLegend(Theme.up, "基准预测", dashed: true)
                            if vm.scenarioActive { forkLegend(Theme.down, "情景推演", dashed: true) }
                        }.font(.caption2).foregroundStyle(Theme.textSecondary)
                    }
                }
            }
        }
    }

    private func forkLegend(_ color: Color, _ title: String, dashed: Bool) -> some View {
        HStack(spacing: 4) {
            Path { path in
                path.move(to: CGPoint(x: 0, y: 2))
                path.addLine(to: CGPoint(x: 20, y: 2))
            }
            .stroke(color, style: StrokeStyle(lineWidth: 2, dash: dashed ? [5, 3] : []))
            .frame(width: 20, height: 4)
            Text(title)
        }
    }

    // MARK: 产品线拆分 + 一键停线模拟
    private func productBreakdownCard(_ items: [CpsProductBreakdown]) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    SectionTitle(text: "产品线日均拆分（\(items.count)）")
                    if !vm.targetProductIds.isEmpty {
                        StatusTag("已模拟暂停 \(vm.targetProductIds.count) 条线", color: Theme.down)
                    }
                }
                LazyVGrid(columns: tiles(260), spacing: 10) {
                    ForEach(items) { p in
                        let stopped = vm.targetProductIds.contains(p.product_id)
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    Text(p.name).font(.subheadline.weight(.bold)).lineLimit(1)
                                    Text("\(Fmt.decimal(p.share_pct))%").font(.caption2.weight(.semibold)).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                }
                                Text("日均合计 ¥\(Fmt.money(p.total_daily)) · 新签 ¥\(Fmt.money(p.newsign_daily)) · 续费 ¥\(Fmt.money(p.renewal_daily))")
                                    .font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                            }
                            Spacer(minLength: 4)
                            Button(stopped ? "恢复" : "停此线") {
                                vm.toggleStopProductLine(p.product_id)
                            }
                            .font(.caption2.weight(.semibold))
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                            .padding(.horizontal, 10).padding(.vertical, 6)
                            .background(stopped ? Theme.accent : Theme.surface1)
                            .foregroundStyle(stopped ? Theme.accentFg : Theme.textPrimary)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(stopped ? Theme.accent : Theme.border))
                            .buttonStyle(.plain)
                        }
                        .padding(10)
                        .background(stopped ? Theme.downWash : Theme.surface1)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
                    }
                }
            }
        }
    }

    // MARK: 月度队列预测（CohortSection）
    private func cohortSection(_ c: CpsCohortForecast) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    SectionTitle(text: "月度队列预测（Cohort）")
                    if let mv = c.model_version {
                        Text(mv).font(.caption2).foregroundStyle(Theme.textTertiary)
                    }
                    Spacer()
                    Button(vm.hasCohortOverride ? "已覆盖口径" : "人工口径") {
                        showCohortOverride = true
                    }
                    .font(.caption.weight(.semibold))
                    .padding(.horizontal, 9).padding(.vertical, 5)
                    .background(vm.hasCohortOverride ? Theme.accent : Theme.surface1)
                    .foregroundStyle(vm.hasCohortOverride ? Theme.accentFg : Theme.textPrimary)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                    .buttonStyle(.plain)
                }

                if c.insufficient_data == true {
                    EmptyHint(icon: "calendar.badge.exclamationmark", text: c.insufficientReasonText)
                } else {
                    // 队列断档预警
                    if let gap = c.cohort_gap, gap.detected {
                        CompactReportButton(title: "队列断档预警", summary: gap.displayHeadline,
                                            icon: "exclamationmark.triangle", tone: Theme.feedbackError) {
                            showCohortGap = true
                        }
                        .sheet(isPresented: $showCohortGap) {
                            CompactReportSheet(title: "队列断档预警") {
                                Text(gap.displayHeadline).font(.headline).foregroundStyle(Theme.textPrimary)
                                if let summary = gap.displaySummary, !summary.isEmpty {
                                    Text(summary).font(.subheadline).foregroundStyle(Theme.textSecondary)
                                }
                                ForEach(gap.impacts) { impact in
                                    CardView(refined: true, padding: 12) {
                                        HStack {
                                            Text(impact.month).foregroundStyle(Theme.textSecondary)
                                            Spacer(minLength: 4)
                                            Text("预计缺口 \(impact.lost_gmv.map { "¥\(Fmt.money(abs($0)))" } ?? "—")")
                                                .fontWeight(.semibold).foregroundStyle(Theme.textPrimary)
                                        }
                                        .font(.subheadline).monospacedDigit()
                                    }
                                }
                            }
                        }
                    }

                    // 7 参数芯片条
                    if let p = c.params {
                        LazyVGrid(columns: tiles(115), spacing: 8) {
                            metaItem("首单留存 Keep", p.keep.map { Ratio.pctText($0) } ?? "—")
                            metaItem("新签 ARPU", p.arpu_new.map { "¥\(Fmt.decimal($0))" } ?? "—")
                            metaItem("续费 ARPU", p.arpu_ren.map { "¥\(Fmt.decimal($0))" } ?? "—")
                            metaItem("月留存 r", p.retention.map { Ratio.pctText($0) } ?? "—")
                            metaItem("平均生命周期", p.lifetime_months.map { "\(Fmt.decimal($0)) 月" } ?? "—")
                            metaItem("通道标注覆盖", p.pay_channel_coverage_pct.map { "\(Fmt.decimal($0))%" } ?? "—")
                            metaItem("实测队列行", "\(p.cohort_table_rows) 行")
                        }
                    }

                    // 季度对照
                    if !c.quarters.isEmpty {
                        LazyVGrid(columns: tiles(150), spacing: 8) {
                            ForEach(c.quarters) { q in
                                VStack(alignment: .leading, spacing: 3) {
                                    Text("队列 · \(q.label)").font(.caption2).foregroundStyle(Theme.textSecondary)
                                    Text("¥\(Fmt.money(q.total_gmv))").font(.headline.weight(.bold)).foregroundStyle(Theme.up).monospacedDigit()
                                    if let p25 = q.p25, let p75 = q.p75 {
                                        Text("区间 \(Fmt.money(p25))~\(Fmt.money(p75))").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                    }
                                }
                                .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                                .background(Theme.surface1).clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            }
                        }
                    }

                    // 月度 GMV 柱状图（历史实际 vs 队列推演）
                    if !c.monthly.isEmpty {
                        let shownMonths = CohortChart.displayedMonths(c.monthly)
                        let baselineMean = CohortChart.baselineMean(c.monthly)
                        Chart(shownMonths) { m in
                            BarMark(x: .value("月", m.month), y: .value("月 GMV", m.total_gmv))
                                .foregroundStyle(CohortChart.color(m, baselineMean: baselineMean))
                                .cornerRadius(2)
                        }
                        .chartFrame(170, regularScale: 1.35)
                        .chartXAxis {
                            let tickSet = Set(ChartAxis.thinned(shownMonths.map(\.month), maxCount: 6))
                            AxisMarks { val in
                                if let s = val.as(String.self), tickSet.contains(s) {
                                    AxisValueLabel { Text(String(s.suffix(5))).font(.caption2).monospacedDigit() }
                                }
                            }
                        }
                        FlowLayout(spacing: 10) {
                            if baselineMean != nil {
                                legendDot(Theme.graphite, "历史实绩")
                                legendDot(Theme.up, "预测 ≥ 近三月均值")
                                legendDot(Theme.down, "低于均值")
                            } else {
                                legendDot(Theme.graphite, "预测 · 暂无实际基准")
                            }
                        }.font(.caption2).foregroundStyle(Theme.textTertiary)

                        // 月度队列明细表
                        VStack(spacing: 6) {
                            ForEach(shownMonths) { m in
                                HStack(spacing: 8) {
                                    HStack(spacing: 4) {
                                        Text(m.month).font(.caption.weight(.bold)).monospacedDigit()
                                        StatusTag(m.is_actual ? (m.is_partial ? "当月" : "实际") : "预测", color: CohortChart.color(m, baselineMean: baselineMean))
                                    }
                                    Spacer()
                                    VStack(alignment: .trailing, spacing: 2) {
                                        Text("¥\(Fmt.money(m.total_gmv))").font(.caption.weight(.bold)).foregroundStyle(Theme.textPrimary).monospacedDigit()
                                        Text("首月 ¥\(Fmt.money(m.first_month_gmv)) + 续费 ¥\(Fmt.money(m.renewal_gmv))")
                                            .font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                    }
                                }
                                .padding(.vertical, 4)
                                if m.id != shownMonths.last?.id { Divider() }
                            }
                        }
                    }
                }
            }
        }
    }

    private func legendDot(_ color: Color, _ text: String) -> some View {
        HStack(spacing: 4) { Circle().fill(color).frame(width: 7, height: 7); Text(text) }
    }

    // MARK: AI 预测解读 Sheet
    private var forecastAiSheet: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if vm.loadingAi {
                        VStack(spacing: 10) {
                            ProgressView()
                            Text("正在结合当前情景参数与续费地板生成 AI 预测解读…").font(.caption).foregroundStyle(Theme.textSecondary)
                        }
                        .frame(maxWidth: .infinity, minHeight: 200)
                    } else if let err = vm.aiError {
                        EmptyHint(icon: "exclamationmark.triangle", text: err)
                    } else if let ai = vm.aiInsight {
                        CardView(refined: true) {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(ai.headline ?? "CPS 预测解读").font(.headline.weight(.bold))
                                if let note = ai.confidence_note, !note.isEmpty {
                                    Text(note).font(.caption).foregroundStyle(Theme.textSecondary)
                                }
                                if let sr = ai.scenario_read, !sr.isEmpty {
                                    Divider()
                                    Text(sr).font(.subheadline).foregroundStyle(Theme.textPrimary)
                                }
                            }
                        }
                        if let drivers = ai.drivers, !drivers.isEmpty {
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 8) {
                                    SectionTitle(text: "核心驱动拆解")
                                    ForEach(drivers) { d in
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text("\(d.factor) · \(d.reading ?? "")").font(.subheadline.weight(.semibold))
                                            if let ev = d.evidence { Text(ev).font(.caption2).foregroundStyle(Theme.textTertiary) }
                                        }
                                    }
                                }
                            }
                        }
                        if let reads = ai.horizon_reads, !reads.isEmpty {
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 8) {
                                    SectionTitle(text: "分周期读数")
                                    ForEach(reads) { r in
                                        VStack(alignment: .leading, spacing: 2) {
                                            HStack {
                                                Text(r.horizon).font(.subheadline.weight(.bold))
                                                Spacer()
                                                if let num = r.number { Text(num).font(.caption2).foregroundStyle(Theme.up).monospacedDigit() }
                                            }
                                            if let t = r.read { Text(t).font(.caption).foregroundStyle(Theme.textSecondary) }
                                        }
                                        if r.id != reads.last?.id { Divider() }
                                    }
                                }
                            }
                        }
                        if let actions = ai.actions, !actions.isEmpty {
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 8) {
                                    SectionTitle(text: "建议动作")
                                    ForEach(actions) { a in
                                        VStack(alignment: .leading, spacing: 2) {
                                            HStack(spacing: 6) {
                                                if let pr = a.priority { StatusTag(pr, color: Theme.accent) }
                                                if let o = a.owner { Text(o).font(.caption2).foregroundStyle(Theme.textTertiary) }
                                            }
                                            Text(a.action).font(.subheadline)
                                            if let m = a.watch_metric { Text("盯控指标：\(m)").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                .padding(16)
                .readableColumn()
            }
            .background(Theme.bgLayout)
            .navigationTitle("AI 预测解读")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { showAiSheet = false } }
                ToolbarItem(placement: .primaryAction) { Button("重新生成") { Task { await vm.runAiForecastInsight() } }.disabled(vm.loadingAi) }
            }
        }
        .formSheet()
        .refinedSurface()
    }
}

private struct CohortOverrideSheet: View {
    @FocusState private var focusedField: String?
    let vm: ForecastVM
    let onApply: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var keepText = ""
    @State private var arpuNewText = ""
    @State private var arpuRenText = ""
    @State private var retentionText = ""
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [keepText, arpuNewText, arpuRenText, retentionText]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }

    var body: some View {
        NavigationStack {
            Form {
                Section("人工口径覆盖（留空则使用历史自动校准值）") {
                    field("首单留存率 keep (0~1)", $keepText, placeholder: vm.cohort?.params?.keep.map { String(format: "%.3f", $0) } ?? "如 0.78")
                    field("新签 ARPU (元)", $arpuNewText, placeholder: vm.cohort?.params?.arpu_new.map { String(format: "%.1f", $0) } ?? "如 49.9")
                    field("续费 ARPU (元)", $arpuRenText, placeholder: vm.cohort?.params?.arpu_ren.map { String(format: "%.1f", $0) } ?? "如 39.5")
                    field("月留存 r (0.30~0.99)", $retentionText, placeholder: vm.cohort?.params?.retention.map { String(format: "%.3f", $0) } ?? "如 0.76")
                }
                Section {
                    Button("恢复全部自动校准默认值") {
                        vm.overrideKeep = nil; vm.overrideArpuNew = nil; vm.overrideArpuRen = nil; vm.overrideRetention = nil
                        onApply(); dismiss()
                    }
                    .foregroundStyle(Theme.accent)
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
            }
            .interactiveDismissDisabled(isDirty)
            .navigationTitle("队列预测人工口径")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("应用") { apply() }.keyboardShortcut(.return, modifiers: .command) }
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("完成") { focusedField = nil }
                }
            }
            .onAppear {
                guard initialDraft == nil else { return }
                defer { initialDraft = draftValues }
                keepText = vm.overrideKeep.map { String($0) } ?? ""
                arpuNewText = vm.overrideArpuNew.map { String($0) } ?? ""
                arpuRenText = vm.overrideArpuRen.map { String($0) } ?? ""
                retentionText = vm.overrideRetention.map { String($0) } ?? ""
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func field(_ label: String, _ text: Binding<String>, placeholder: String) -> some View {
        AdaptiveRow {
            Text(label).font(.subheadline)
            TextField(placeholder, text: text).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                .focused($focusedField, equals: label).accessibilityLabel(label)
        }
    }

    private func apply() {
        error = nil
        func parseOpt(_ s: String, lo: Double, hi: Double, name: String) -> (ok: Bool, val: Double?) {
            let t = s.trimmingCharacters(in: .whitespaces)
            if t.isEmpty { return (true, nil) }
            guard let v = Double(t), v.isFinite, v >= lo, v <= hi else {
                error = "\(name) 须在 \(lo) ~ \(hi) 之间"
                return (false, nil)
            }
            return (true, v)
        }
        let k = parseOpt(keepText, lo: 0, hi: 1, name: "首单留存率")
        guard k.ok else { return }
        let an = parseOpt(arpuNewText, lo: 0, hi: 10000, name: "新签 ARPU")
        guard an.ok else { return }
        let ar = parseOpt(arpuRenText, lo: 0, hi: 10000, name: "续费 ARPU")
        guard ar.ok else { return }
        let r = parseOpt(retentionText, lo: 0.3, hi: 0.99, name: "月留存 r")
        guard r.ok else { return }

        vm.overrideKeep = k.val
        vm.overrideArpuNew = an.val
        vm.overrideArpuRen = ar.val
        vm.overrideRetention = r.val
        onApply()
        dismiss()
    }
}

// MARK: - 周期卡片（含续费地板 vs 新签拆解）
private struct HorizonCard: View {
    let h: ForecastHorizon
    let scenarioActive: Bool

    private var confColor: Color {
        switch h.confidence {
        case "high": return Theme.textPrimary
        case "medium": return Theme.textSecondary
        default: return Theme.textTertiary
        }
    }
    private var confLabel: String {
        switch h.confidence {
        case "high": return "高置信"
        case "medium": return "中置信"
        default: return "低·参考"
        }
    }

    var body: some View {
        CardView(refined: true, padding: 14, fillHeight: true) {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text(h.label ?? "—").font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                    Spacer()
                    Text(confLabel).font(.system(size: 12.5, weight: .semibold))
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .foregroundStyle(Theme.textPrimary)
                        .background(confColor.opacity(0.10))
                        .overlay(alignment: .leading) { Rectangle().fill(confColor).frame(width: 2) }
                }
                Text(h.baseline.map { "¥\(Fmt.money($0.p50))" } ?? "—")
                    .font(.system(.title2, design: .rounded, weight: .bold)).foregroundStyle(Theme.textPrimary)
                    .monospacedDigit().minimumScaleFactor(0.7).lineLimit(1)
                if let b = h.baseline {
                    Text("区间 \(Fmt.money(b.p25))~\(Fmt.money(b.p75))")
                        .font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                } else {
                    Text("区间 —")
                        .font(.caption2).foregroundStyle(Theme.textTertiary)
                }
                Text("已落袋 ¥\(Fmt.money(h.actual_to_date)) · 待预测 \(h.projected_days)天")
                    .font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()

                if let bd = h.breakdown {
                    HStack(spacing: 8) {
                        Text("续费地板 ¥\(Fmt.money(bd.renewal_floor))").font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                        Text("· 新签 ¥\(Fmt.money(bd.newsign_baseline))").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                    }
                }

                if scenarioActive, let delta = h.delta {
                    Divider().padding(.vertical, 2)
                    let neg = delta.amount < 0
                    HStack {
                        Text("情景").font(.caption2).foregroundStyle(Theme.textSecondary)
                        Spacer()
                        Text(h.scenario.map { "¥\(Fmt.money($0.p50))" } ?? "—")
                            .font(.footnote.weight(.bold)).foregroundStyle(Theme.textPrimary).monospacedDigit()
                    }
                    Text("\(neg ? "▼" : (delta.amount > 0 ? "▲" : "")) ¥\(Fmt.money(abs(delta.amount)))（\(delta.pct.map { String(format: "%+.1f%%", $0) } ?? "—")）")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(delta.amount == 0 ? Theme.textTertiary : (neg ? Theme.down : Theme.up))
                        .frame(maxWidth: .infinity, alignment: .trailing)
                }
            }
        }
        .refinedSurface()
    }
}

enum CohortChart {
    // 预测期本身就有 12 个月，截取末尾 12 项会把所有历史柱裁掉。
    static func displayedMonths(_ months: [CpsCohortMonth]) -> [CpsCohortMonth] {
        let ordered = months.sorted { $0.month < $1.month }
        return Array(ordered.filter(\.is_actual).suffix(6)) + ordered.filter { !$0.is_actual }
    }

    // 不因可见范围变化而改变比较基准。
    static func baselineMean(_ months: [CpsCohortMonth]) -> Double? {
        let recent = months.filter(\.is_actual).sorted { $0.month < $1.month }.suffix(3)
        guard !recent.isEmpty else { return nil }
        return recent.reduce(0) { $0 + $1.total_gmv } / Double(recent.count)
    }

    static func color(_ month: CpsCohortMonth, baselineMean: Double?) -> Color {
        if month.is_actual { return Theme.graphite }
        guard let baselineMean else { return Theme.graphite }
        return month.total_gmv >= baselineMean ? Theme.up : Theme.down
    }
}
