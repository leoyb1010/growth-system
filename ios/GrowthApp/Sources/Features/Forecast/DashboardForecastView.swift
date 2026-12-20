import SwiftUI

@MainActor
@Observable
final class DashForecastVM {
    var forecast: DashForecast?
    var loading = false
    var error: String?

    var scenario = "neutral"
    var growth: Double = 0      // 季度环比增速 %
    var season: Double = 100    // 季节系数 %
    var event: Double = 0       // 事件加成 %

    @ObservationIgnored private var reloadTask: Task<Void, Never>?

    func factors() -> DashFactors {
        // growth == 0 → 传 nil，让后端用历史环比增速（与 web buildFactors 同语义）。
        DashFactors(scenario: scenario, global_growth: growth == 0 ? nil : growth,
                    season_factor: season / 100, event_pct: event)
    }

    @ObservationIgnored private var generation = 0

    func load() async {
        reloadTask?.cancel()
        generation += 1
        await fetch(request: generation)
    }

    private func fetch(request: Int) async {
        loading = (forecast == nil); error = nil
        defer { if request == generation { loading = false } }
        do {
            let result = try await API.dashboardForecast(factors())
            guard request == generation, !Task.isCancelled else { return }
            forecast = result
        } catch let err {
            guard request == generation, !Task.isCancelled else { return }
            if err.invalidatesVisibleData { forecast = nil }
            error = err.userFacingMessage
        }
    }

    /// 唯一重载入口。任一时刻只有一个在飞的请求，避免多个并发结果按网络延迟互相覆盖。
    /// 离散控件（分段选择）传 0；连续控件（滑块）传 350。
    func reload(debounceMs: UInt64 = 0) {
        reloadTask?.cancel()
        generation += 1
        let request = generation
        reloadTask = Task { [weak self] in
            if debounceMs > 0 {
                try? await Task.sleep(nanoseconds: debounceMs * 1_000_000)
            }
            if Task.isCancelled { return }
            await self?.fetch(request: request)
        }
    }
}

// 告警独立于情景试算，拖动滑块不会重新请求或覆盖知悉状态。
struct ForecastAlertEvent: Decodable, Identifiable {
    let id: Int
    let title: String
    let level: String
    let snapshot_date: String?
    let message: String
    let suggestion: String?
    let status: String

    var levelLabel: String {
        switch level {
        case "critical": return "告急"
        case "info": return "提示"
        default: return "预警"
        }
    }
}

@MainActor
@Observable
final class ForecastAlertsVM {
    static let limit = 200
    private(set) var items: [ForecastAlertEvent] = []
    private(set) var loading = false
    private(set) var confirming: Int?
    private(set) var error: String?
    private(set) var failedID: Int?

    var summary: String {
        if items.isEmpty && error != nil { return "加载失败 · 点击重试" }
        return "\(items.count)\(items.count == Self.limit ? "+" : "") 条 · 点击查看"
    }

    func load(fetch: () async throws -> [ForecastAlertEvent] = {
        try await APIClient.shared.request("/forecast/alerts",
            query: ["status": "open", "limit": String(ForecastAlertsVM.limit)], as: [ForecastAlertEvent].self)
    }) async {
        guard confirming == nil, !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let result = try await fetch()
            guard !Task.isCancelled else { return }
            items = result.filter { $0.id > 0 && $0.status == "open" }
            error = nil
            failedID = nil
        } catch {
            if error.invalidatesVisibleData { items = [] }
            failedID = nil
            self.error = error.userFacingMessage
        }
    }

    func acknowledge(_ id: Int, send: (Int) async throws -> ForecastAlertEvent = { id in
        try await APIClient.shared.request("/forecast/alerts/\(id)/ack", method: "POST", as: ForecastAlertEvent.self)
    }) async {
        guard !loading, confirming == nil, items.contains(where: { $0.id == id }) else { return }
        confirming = id
        failedID = nil
        error = nil
        defer { confirming = nil }
        do {
            let response = try await send(id)
            guard response.id == id, ["ack", "resolved"].contains(response.status) else {
                throw APIError.local("未收到知悉回执，请刷新后重试。")
            }
            items.removeAll { $0.id == id }
        } catch {
            if error.invalidatesVisibleData { items = [] }
            failedID = items.isEmpty ? nil : id
            self.error = error.userFacingMessage
        }
    }
}

private struct ForecastAlertsSheet: View {
    let vm: ForecastAlertsVM

    var body: some View {
        CompactReportSheet(title: "预测告警") {
            if let error = vm.error, vm.failedID == nil {
                InlineBanner(text: error, tone: .warning)
                Button { Task { await vm.load() } } label: {
                    Label("重新加载", systemImage: "arrow.clockwise").touchTarget()
                }.disabled(vm.loading)
            } else if vm.items.isEmpty {
                EmptyHint(icon: "checkmark.circle", text: "暂无待知悉告警")
            }
            LazyVStack(spacing: 10) {
                ForEach(vm.items) { alert in
                    CardView(refined: true, padding: 12) {
                        VStack(alignment: .leading, spacing: 8) {
                            AdaptiveRow {
                                StatusTag(alert.levelLabel, color: alert.level == "critical" ? Theme.feedbackError : Theme.accent)
                                if let date = alert.snapshot_date {
                                    Text(date).font(.caption).monospacedDigit().foregroundStyle(Theme.textSecondary)
                                }
                                Spacer(minLength: 0)
                                Button(vm.confirming == alert.id ? "提交中…" : "已知悉") {
                                    Task {
                                        let full = vm.items.count == ForecastAlertsVM.limit
                                        await vm.acknowledge(alert.id)
                                        if full && vm.error == nil { await vm.load() }
                                    }
                                }
                                .font(.footnote.weight(.semibold)).buttonStyle(.bordered).controlSize(.large)
                                .disabled(vm.confirming != nil || vm.loading)
                                .accessibilityLabel("已知悉，\(alert.title)")
                            }
                            Text(alert.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                            Text(alert.message).font(.footnote).foregroundStyle(Theme.textSecondary)
                            if let suggestion = alert.suggestion, !suggestion.isEmpty {
                                Text("建议 · \(suggestion)").font(.footnote).foregroundStyle(Theme.textPrimary)
                            }
                            if let error = vm.error, vm.failedID == alert.id {
                                InlineBanner(text: error, tone: .warning)
                            }
                        }
                    }
                }
            }
        }
        .refreshable { await vm.load() }
    }
}

struct DashboardForecastView: View {
    @Environment(AppRouter.self) private var router
    @State private var priorPage: String?
    @State private var vm = DashForecastVM()
    @State private var alerts = ForecastAlertsVM()
    @State private var showAlerts = false
    @Environment(\.adaptiveTier) private var tier
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        ScrollView {
            VStack(spacing: 12) {
                if !alerts.items.isEmpty || alerts.error != nil {
                    CompactReportButton(
                        title: "预测告警", summary: alerts.summary, icon: "bell.badge",
                        tone: alerts.items.contains { $0.level == "critical" } || alerts.error != nil ? Theme.feedbackError : Theme.accent,
                        refreshing: alerts.loading
                    ) { showAlerts = true }
                }
                LoadStateView(isLoading: vm.loading, error: vm.error, retry: { vm.reload() }, hasContent: vm.forecast != nil) {
                    content
                }
            }
            .padding(16)
            .contentColumn()
            Color.clear.frame(height: 84)
        }
        .background(Theme.bgLayout)
        .navigationTitle("经营预测")
        .navigationBarTitleDisplayMode(.inline)
        .task { await vm.load() }
        .task { await alerts.load() }
        .refreshable {
            async let refreshAlerts: Void = alerts.load()
            await vm.load()
            await refreshAlerts
        }
        .onAppear {
            if router.activePage != "forecast" { priorPage = router.activePage }
            router.activePage = "forecast"
        }
        .onDisappear {
            if router.activePage == "forecast", let priorPage { router.activePage = priorPage }
        }
        .onGrowthDismiss { showAlerts = false }
        .sheet(isPresented: $showAlerts) { ForecastAlertsSheet(vm: alerts) }
        .refinedSurface()
    }

    @ViewBuilder
    private var content: some View {
        if let f = vm.forecast {
            let headline = Self.headlineIndicators(f)
            let count = tier.isExpanded && !textSize.isAccessibilitySize ? min(2, headline.count) : 1
            if !headline.isEmpty {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .top), count: count), spacing: 12) {
                    ForEach(headline) { indicator in
                        if let band = indicator.achievement?.full_year, indicator.annual_outcome == nil {
                            AchieveHero(name: indicator.name ?? "—", unit: indicator.unit,
                                        fullYear: band, currentQuarter: indicator.achievement?.current_quarter,
                                        yearHorizon: indicator.horizon("full_year"),
                                        quarterNote: ForecastPresentation.quarterNote(indicator))
                        } else {
                            IndicatorCardView(ind: indicator)
                        }
                    }
                }
            }
        }
        AdaptiveTwoColumn(minTier: .wide, spacing: 16, leadingRatio: 0.34) {
            VStack(spacing: 14) {
                factorCard
                if let f = vm.forecast {
                    CardView(refined: true, padding: 12) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("50% / 80% 区间 · 推算、非对账数字")
                                .font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                            if let src = ForecastPresentation.intervalSourceText(f.model?.interval_source) {
                                Text("\(src)\(f.model?.version.map { " · 模型 \($0)" } ?? "")")
                                    .font(.caption2).foregroundStyle(Theme.textTertiary)
                            }
                            if let note = f.quarter_switch_note {
                                Text(note).font(.caption2).foregroundStyle(Theme.textSecondary)
                            }
                            HStack {
                                Text("锚点 \(f.as_of ?? "—") · 本季 \(f.current_quarter ?? "")").font(.caption2).foregroundStyle(Theme.textSecondary)
                                Spacer()
                                Text("时间进度 \(Int(f.quarter_time_progress_pct))%").font(.caption2).foregroundStyle(Theme.textTertiary)
                            }
                        }
                    }
                    Gated([.aiUse]) {
                        DiagnosisCard(vm: vm)
                            .id("\(vm.scenario)-\(vm.growth)-\(vm.season)-\(vm.event)")
                    }
                }
            }
        } trailing: {
            VStack(spacing: 14) {
                if let f = vm.forecast {
                    let partial = partialTargetNotes(f)
                    if !partial.isEmpty {
                        CardView(refined: true) {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("未列入全年对照").font(.footnote.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                                ForEach(partial, id: \.0) { name, note in
                                    Text("\(name) · 目标仅 \(note.target_quarters ?? 0) 季，不作全年达成判断")
                                        .font(.caption).foregroundStyle(Theme.textSecondary)
                                }
                            }.frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }

                    let gapInds = (f.indicators ?? []).filter { ($0.path_to_target?.gap ?? 0) > 0 && $0.path_to_target?.locked != true }
                    if !gapInds.isEmpty { PathToTargetCard(indicators: gapInds) }

                    // 没有全年概率的指标已经在顶部展示完整卡片。
                    let shown = Self.headlineIndicators(f).filter { $0.achievement?.full_year == nil || $0.annual_outcome != nil }
                    let remaining = (f.indicators ?? []).filter { ind in !shown.contains { $0.id == ind.id } }
                    ForEach(Array(remaining.enumerated()), id: \.element.id) { idx, ind in
                        IndicatorCardView(ind: ind).staggerIn(idx)
                    }
                    if let groups = f.dept_groups, !groups.isEmpty { deptGroupsCard(groups) }
                    if let cps = f.cps_linkage { cpsLinkageCard(cps) }
                    Text("* KPI 为季度快照口径；所有预测均为推算、非对账数字，越靠后的季度越依赖外推与因素假设。")
                        .font(.caption2).foregroundStyle(Theme.textTertiary).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    static func headlineIndicators(_ forecast: DashForecast) -> [DashIndicator] {
        let indicators = forecast.indicators ?? []
        let core = indicators.filter { ["GMV", "净利润", "利润"].contains($0.name ?? "") }
        let other = indicators.filter { ind in
            ind.achievement?.full_year != nil && !core.contains { $0.id == ind.id }
        }
        return core.isEmpty && other.isEmpty ? Array(indicators.prefix(2)) : core + other
    }

    /// 被排除在全年对照之外的指标 + 原因。与 Web 端「未列入全年对照」一致。
    private func partialTargetNotes(_ f: DashForecast) -> [(String, DashTargetNote)] {
        (f.indicators ?? []).compactMap { ind in
            guard let note = ind.achievement?.full_year_target_note else { return nil }
            return (ind.name ?? "—", note)
        }
    }

    private var factorCard: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(text: "影响因素")
                VStack(alignment: .leading, spacing: 6) {
                    Text("情景").font(.caption).foregroundStyle(Theme.textSecondary)
                    Picker("情景", selection: $vm.scenario) {
                        Text("保守").tag("conservative"); Text("中性").tag("neutral"); Text("乐观").tag("optimistic")
                    }.pickerStyle(.segmented).onChange(of: vm.scenario) { vm.reload() }
                }
                sliderRow(title: "季度环比增速", value: $vm.growth, range: -50...100, step: 5, suffix: "%")
                sliderRow(title: "季节系数", value: $vm.season, range: 50...150, step: 5, suffix: "%", display: { String(format: "%.2f×", $0 / 100) })
                sliderRow(title: "事件加成", value: $vm.event, range: -50...50, step: 5, suffix: "%")
            }
        }
    }

    private func sliderRow(title: String, value: Binding<Double>, range: ClosedRange<Double>, step: Double, suffix: String, display: ((Double) -> String)? = nil) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(title).font(.caption).foregroundStyle(Theme.textSecondary)
                Spacer()
                Text(display?(value.wrappedValue) ?? "\(value.wrappedValue > 0 ? "+" : "")\(Int(value.wrappedValue))\(suffix)")
                    .font(.caption.weight(.semibold)).foregroundStyle(Theme.textPrimary)
            }
            Slider(value: value, in: range, step: step)
                .tint(Theme.primary)
                .onChange(of: value.wrappedValue) { vm.reload(debounceMs: 350) }
        }
    }

    private func deptGroupsCard(_ groups: [DashDeptGroup]) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: groups.contains { ($0.indicators ?? []).contains { $0.annual_outcome != nil } } ? "各部门年度结果" : "各部门产值预测")
                Text("各部门 KPI 即该组产值（项目滚动进部门 KPI）").font(.caption2).foregroundStyle(Theme.textTertiary)
                ForEach(groups) { g in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(g.dept_name ?? "—").font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                        ForEach(g.indicators ?? []) { ind in
                            HStack {
                                Text(ind.name ?? "").font(.caption).foregroundStyle(Theme.textSecondary)
                                Spacer()
                                if let outcome = ind.annual_outcome {
                                    Text(outcome.isKnown ? money(outcome.actual ?? 0, ind.unit) : "资料待补齐").font(.footnote.weight(.bold)).foregroundStyle(Theme.textPrimary)
                                    Text(outcome.title).font(.caption).foregroundStyle(Theme.textSecondary)
                                } else {
                                    Text(money(ind.full_year, ind.unit)).font(.footnote.weight(.bold)).foregroundStyle(Theme.textPrimary)
                                    confTag(ind.confidence)
                                }
                            }
                        }
                    }.padding(.vertical, 4)
                }
            }
        }
    }

    private func confTag(_ c: String?) -> some View {
        let label: String = c == "high" ? "高" : c == "medium" ? "中" : "低"
        let color: Color = c == "high" ? Theme.textPrimary : c == "medium" ? Theme.textSecondary : Theme.textTertiary
        return Text(label).font(.caption2.weight(.semibold)).padding(.horizontal, 6).padding(.vertical, 1)
            .background(color.opacity(0.14)).foregroundStyle(color).clipShape(Capsule())
    }

    private func money(_ v: Double, _ unit: String?) -> String {
        DashPresentation.amount(v, unit)
    }

    private func cpsLinkageCard(_ cps: DashCpsLinkage) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "CPS 业务联动")
                Text("真实日流速 · 续费日均 ¥\(Fmt.money(cps.renewal_daily)) / 新签日均 ¥\(Fmt.money(cps.newsign_daily))")
                    .font(.caption2).foregroundStyle(Theme.textTertiary)
                HStack(spacing: 8) {
                    ForEach(cps.horizons ?? []) { h in
                        VStack(spacing: 2) {
                            Text(h.label ?? "").font(.caption2).foregroundStyle(Theme.textSecondary)
                            Text("¥\(Fmt.money(h.p50))").font(.footnote.weight(.bold)).foregroundStyle(Theme.textPrimary).minimumScaleFactor(0.6).lineLimit(1)
                        }.frame(maxWidth: .infinity).padding(.vertical, 6).background(Theme.bgLayout).clipShape(RoundedRectangle(cornerRadius: 8))
                    }
                }
            }
        }
    }
}

/// 达标路径卡（v1.37.0）：全年目标 − 预计收官 = 缺口,及补缺所需力度
private struct PathToTargetCard: View {
    let indicators: [DashIndicator]

    private func wan(_ v: Double) -> String {
        abs(v) >= 10000 ? String(format: "%.1f亿", v / 10000) : "\(Int(v))万"
    }

    var body: some View {
        Group {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "达标路径 · 要达标需要什么")
                ForEach(indicators) { ind in
                    if let p = ind.path_to_target {
                        VStack(alignment: .leading, spacing: 5) {
                            HStack(spacing: 6) {
                                Text(ind.name ?? "—").font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                                Text("缺口 \(wan(p.gap))").font(.caption2.weight(.semibold))
                                    .padding(.horizontal, 6).padding(.vertical, 1)
                                    .background(Theme.danger.opacity(0.14)).foregroundStyle(Theme.danger).clipShape(Capsule())
                                Spacer()
                                Text("目标 \(wan(p.year_target)) / 预计 \(wan(p.projected_total))")
                                    .font(.caption2).foregroundStyle(Theme.textTertiary)
                            }
                            if let req = p.required_qoq_pct {
                                Text("剩余季度环比需达 \(String(format: "%.1f", req))%（当前外推 \(String(format: "%.1f", p.applied_qoq_pct ?? 0))%）")
                                    .font(.caption).foregroundStyle(Theme.textSecondary)
                            } else if p.feasible == false {
                                Text("剩余季度按任何环比都难以追回，需单独补量").font(.caption).foregroundStyle(Theme.textSecondary)
                            }
                            if let need = p.required_current_quarter {
                                Text("已是最后一季：本季还需完成 \(wan(need))").font(.caption).foregroundStyle(Theme.textSecondary)
                            }
                            if let daily = p.required_daily_uplift, daily > 0 {
                                Text("折合日均增量 ¥\(Fmt.money(daily))/日（剩余 \(p.days_left ?? 0) 天）")
                                    .font(.caption).foregroundStyle(Theme.textSecondary)
                            }
                            if let lines = p.line_contributions, !lines.isEmpty {
                                Text("分线补量：" + lines.compactMap { l in l.name.map { "\($0) 补 \(wan(l.needed_extra))" } }.joined(separator: "、"))
                                    .font(.caption2).foregroundStyle(Theme.textTertiary)
                            }
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.bgLayout)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                    }
                }
            }
        }
            }.refinedSurface()
    }
}

/// AI 经营诊断卡（v1.37.0）：按需触发,结论+归因+行动建议
private struct DiagnosisCard: View {
    let vm: DashForecastVM
    @State private var diagnosis: ForecastDiagnosis?
    @State private var loading = false
    @State private var errorText: String?

    @State private var showing = false

    var body: some View {
        CompactReportButton(title: "AI 经营诊断", summary: diagnosis == nil ? "开始诊断" : "查看诊断",
                            icon: "sparkles", refreshing: loading) {
            showing = true
            if diagnosis == nil && !loading { Task { await run() } }
        }
        .onGrowthDismiss { showing = false }
        .sheet(isPresented: $showing) {
            CompactReportSheet(title: "AI 经营诊断") {
                if loading {
                    ProgressView("正在诊断").frame(maxWidth: .infinity)
                } else {
                    Button("重新诊断") { Task { await run() } }
                        .font(.footnote.weight(.semibold)).buttonStyle(.bordered)
                }
                if let e = errorText {
                    Text(e).font(.caption).foregroundStyle(Theme.feedbackError)
                } else if let d = diagnosis {
                    if let c = d.conclusion {
                        Text(c).font(.footnote.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                    }
                    if let causes = d.causes, !causes.isEmpty {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("归因").font(.caption2.weight(.bold)).foregroundStyle(Theme.textSecondary)
                            ForEach(causes, id: \.self) { Text("· \($0)").font(.caption2).foregroundStyle(Theme.textSecondary) }
                        }
                    }
                    if let actions = d.actions, !actions.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("行动建议").font(.caption2.weight(.bold)).foregroundStyle(Theme.textSecondary)
                            ForEach(actions) { a in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(a.title ?? "—").font(.caption.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                                    if let desc = a.description, !desc.isEmpty {
                                        Text(desc).font(.caption2).foregroundStyle(Theme.textSecondary)
                                    }
                                }
                                .padding(8)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Theme.bgLayout)
                                .clipShape(RoundedRectangle(cornerRadius: 8))
                            }
                        }
                    }
                    Text(d.generated_by == "ai" ? "AI 生成 · 已结合实时预测/告警/达标路径" : "规则诊断（AI 暂不可用）")
                        .font(.caption2).foregroundStyle(Theme.textTertiary)
                }
            }
        }
    }

    private func run() async {
        guard !loading else { return }
        loading = true; errorText = nil
        do { diagnosis = try await API.forecastDiagnosis(vm.factors()) }
        catch let err { errorText = err.userFacingMessage }
        loading = false
    }
}

private struct IndicatorCardView: View {
    let ind: DashIndicator
    private func stateChip(_ text: String, locked: Bool) -> some View {
        Text(text).font(.caption2.weight(.semibold))
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(locked ? Theme.upWash : Theme.sunk)
            .foregroundStyle(locked ? Theme.up : Theme.textSecondary)
            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
    }
    private func conf(_ c: String?) -> (String, Color) {
        switch c { case "high": return ("高", Theme.textPrimary); case "medium": return ("中", Theme.textSecondary); default: return ("低", Theme.textTertiary) }
    }
    private func money(_ v: Double, _ unit: String?) -> String {
        DashPresentation.amount(v, unit)
    }
    var body: some View {
        Group {
        CardView(refined: true, padding: 14) {
            VStack(alignment: .leading, spacing: 8) {
                if let outcome = ind.annual_outcome {
                    Text(ind.name ?? "—").font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                    Text(outcome.title).font(.headline).foregroundStyle(BusinessInk.annual(outcome.isKnown ? outcome.status == "achieved" : nil))
                    if outcome.isKnown, let actual = outcome.actual, let target = outcome.target {
                        Text("已录入实际 \(money(actual, ind.unit)) / 目标 \(money(target, ind.unit))")
                            .font(.subheadline).foregroundStyle(Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
                    }
                    Text(outcome.reason ?? "请在指标与目标中补齐四季资料后再查看年度结果")
                        .font(.caption).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
                } else {
                HStack(spacing: 6) {
                    Text(ind.name ?? "—").font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                    Text(ind.unit ?? "").font(.caption2).foregroundStyle(Theme.textTertiary)
                    if let att = ind.basis?.attainment_pct {
                        Text("达成\(Int(att))%").font(.caption2.weight(.semibold))
                            .padding(.horizontal, 6).padding(.vertical, 1)
                            .background(Theme.rateColor(att, timeProgress: ind.basis?.time_progress_pct).opacity(0.1))
                            .foregroundStyle(Theme.rateTextColor(att, timeProgress: ind.basis?.time_progress_pct)).clipShape(Capsule())
                    }
                    if ind.basis?.applied_model == "cps_daily" {
                        Text("日流速").font(.caption2.weight(.semibold))
                            .padding(.horizontal, 6).padding(.vertical, 1)
                            .background(Theme.teal.opacity(0.14)).foregroundStyle(Theme.teal).clipShape(Capsule())
                    }
                    if ind.basis?.season_source == "prev_year_actual" {
                        Text("季节校准").font(.caption2.weight(.semibold))
                            .padding(.horizontal, 6).padding(.vertical, 1)
                            .background(Theme.primary.opacity(0.12)).foregroundStyle(Theme.primary).clipShape(Capsule())
                    }
                    if let st = ind.basis?.quarter_state, let label = ForecastPresentation.stateText[st] {
                        stateChip(label, locked: st == "locked")
                    }
                    if ForecastPresentation.isStale(ind.basis) {
                        stateChip("断更 \(ind.basis?.stale_days ?? 0) 天", locked: false)
                    }
                    Spacer()
                    if let b = ind.basis {
                        Text("实际\(Int(b.current_actual))/目标\(Int(b.current_target))").font(.caption2).foregroundStyle(Theme.textTertiary)
                    }
                }
                if let note = ForecastPresentation.quarterNote(ind) {
                    Text(note).font(.caption).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
                }
                if let line = ForecastPresentation.methodLine(ind.basis) {
                    Text(line).font(.caption2).foregroundStyle(Theme.textTertiary).fixedSize(horizontal: false, vertical: true)
                }
                if let interval = ForecastPresentation.intervalText(ind.horizon("current_quarter"), unit: ind.unit) {
                    Text("本季 \(interval)").font(.caption2).foregroundStyle(Theme.textTertiary).fixedSize(horizontal: false, vertical: true)
                }
                let cols: [GridItem] = .adaptiveTiles(minimum: 88, spacing: 8)
                LazyVGrid(columns: cols, spacing: 8) {
                    ForEach(ind.horizons ?? []) { h in
                        let cf = conf(h.confidence)
                        VStack(spacing: 2) {
                            Text(h.label ?? "").font(.caption2).foregroundStyle(Theme.textSecondary)
                            Text(h.is_partial == true || h.outcome_status == "unknown" ? "资料待补齐" : money(h.p50, ind.unit)).font(.footnote.weight(.bold)).foregroundStyle(Theme.textPrimary).minimumScaleFactor(0.75).lineLimit(2)
                            if h.isLocked {
                                Text("已达成").font(.footnote.weight(.semibold)).foregroundStyle(Theme.up)
                            }
                            if h.is_partial != true && h.outcome_status != "unknown" {
                                Text("\(cf.0)置信").font(.footnote.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                                    .padding(.horizontal, 6).background(Theme.textPrimary.opacity(0.1))
                                    .overlay(alignment: .leading) { Rectangle().fill(cf.1).frame(width: 2) }
                            }
                        }.frame(maxWidth: .infinity).padding(.vertical, 6).background(Theme.bgLayout).clipShape(RoundedRectangle(cornerRadius: 8))
                    }
                }
                if let proj = ind.quarter_projection, !proj.isEmpty {
                    // 置信区间图取代原来的等宽柱：柱子只能表达点估计，
                    // 而后端 v1.31 已经给出 p25/p75，把不确定性画出来才是这张图的价值。
                    QuarterBandChart(points: proj, unit: ind.unit)
                    if proj.contains(where: { $0.backfill_pending == true }) {
                        Text("上季补录中：图中上季为外推值，补录完成后自动更新").font(.caption2).foregroundStyle(Theme.textTertiary)
                    }
                }
                if let bt = ForecastPresentation.backtestLine(ind.backtestSummary) {
                    Text(bt).font(.caption2).foregroundStyle(Theme.textTertiary)
                }
                }
            }
        }
            }.refinedSurface()
    }
}
