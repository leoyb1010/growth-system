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

    func load() async {
        loading = (forecast == nil); error = nil
        do { forecast = try await API.dashboardForecast(factors()) }
        catch let err { if err.invalidatesVisibleData { forecast = nil }; error = err.userFacingMessage }
        loading = false
    }

    /// 唯一重载入口。任一时刻只有一个在飞的请求，避免多个并发结果按网络延迟互相覆盖。
    /// 离散控件（分段选择）传 0；连续控件（滑块）传 350。
    func reload(debounceMs: UInt64 = 0) {
        reloadTask?.cancel()
        reloadTask = Task { [weak self] in
            if debounceMs > 0 {
                try? await Task.sleep(nanoseconds: debounceMs * 1_000_000)
            }
            if Task.isCancelled { return }
            await self?.load()
        }
    }
}

struct DashboardForecastView: View {
    @State private var vm = DashForecastVM()

    var body: some View {
        Group {
        ScrollView {
            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { vm.reload() }, hasContent: vm.forecast != nil) {
                content
            }
            Color.clear.frame(height: 40)
        }
        .background(Theme.bgLayout)
        .navigationTitle("经营预测")
        .navigationBarTitleDisplayMode(.inline)
        .task { await vm.load() }
        .refreshable { await vm.load() }
            }.refinedSurface()
    }

    private var content: some View {
        VStack(spacing: 14) {
            factorCard
            if let f = vm.forecast {
                Text("50% / 80% 区间 · 推算、非对账数字")
                    .font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let src = ForecastPresentation.intervalSourceText(f.model?.interval_source) {
                    Text("\(src)\(f.model?.version.map { " · 模型 \($0)" } ?? "")")
                        .font(.caption2).foregroundStyle(Theme.textTertiary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if let note = f.quarter_switch_note {
                    Text(note).font(.caption2).foregroundStyle(Theme.textSecondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                HStack {
                    Text("锚点 \(f.as_of ?? "—") · 本季 \(f.current_quarter ?? "")").font(.caption2).foregroundStyle(Theme.textSecondary)
                    Spacer()
                    Text("时间进度 \(Int(f.quarter_time_progress_pct))%").font(.caption2).foregroundStyle(Theme.textTertiary)
                }
                // 达成概率 Hero 提到最前：先回答"能不能达成"，再给过程数字。
                // 用自适应网格而不是纵向堆叠：这几张卡内容很短（一个百分比 + 一行目标/缺口），
                // 在 iPad 上各占一整行的话内容全挤在左侧、右边大片空白。
                // 并排后还有个额外好处：多个指标的达成概率能同屏对比。
                LazyVGrid(columns: .adaptiveTiles(minimum: 320), spacing: 14) {
                    ForEach(Array(heroes(f).enumerated()), id: \.element.0.id) { idx, pair in
                        AchieveHero(name: pair.0.name ?? "—", unit: pair.0.unit,
                                    fullYear: pair.1, currentQuarter: pair.0.achievement?.current_quarter,
                                    // full_year 那个 horizon 才是全年收官预测；按 key 找，不按下标——
                                    // 下标 [3] 依赖后端永远返回四个 horizon，这个假设不该写进客户端。
                                    yearHorizon: pair.0.horizon("full_year"),
                                    quarterNote: ForecastPresentation.quarterNote(pair.0))
                            .staggerIn(idx)
                    }
                }
                // 目标没覆盖全年的指标：Hero 里没有它们，必须在这儿点名说明为什么，
                // 否则用户只会发现"少了几个指标"，以为系统漏了（后端 v5 口径）。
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

                // 达标路径(v1.37.0):只列有全年缺口的指标,"要达标需要什么"
                let gapInds = (f.indicators ?? []).filter { ($0.path_to_target?.gap ?? 0) > 0 && $0.path_to_target?.locked != true }
                if !gapInds.isEmpty { PathToTargetCard(indicators: gapInds) }

                // AI 经营诊断(v1.37.0)
                Gated([.aiUse]) { DiagnosisCard(vm: vm) }

                ForEach(Array((f.indicators ?? []).enumerated()), id: \.element.id) { idx, ind in
                    IndicatorCardView(ind: ind).staggerIn(idx)
                }
                if let groups = f.dept_groups, !groups.isEmpty { deptGroupsCard(groups) }
                if let cps = f.cps_linkage { cpsLinkageCard(cps) }
                Text("* KPI 为季度快照口径；所有预测均为推算、非对账数字，越靠后的季度越依赖外推与因素假设。")
                    .font(.caption2).foregroundStyle(Theme.textTertiary).frame(maxWidth: .infinity, alignment: .leading)
            }
        }.padding(16).contentColumn()
    }

    /// 只有后端算出全年概率的指标才做 Hero（目标没覆盖全年时 full_year 为 nil）。
    private func heroes(_ f: DashForecast) -> [(DashIndicator, DashAchieveBand)] {
        (f.indicators ?? []).compactMap { ind in ind.achievement?.full_year.map { (ind, $0) } }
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
            Slider(value: value, in: range, step: step) { editing in if !editing { vm.reload() } }.tint(Theme.primary)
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

    var body: some View {
        Group {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    SectionTitle(text: "AI 经营诊断")
                    Spacer()
                    Button {
                        Task { await run() }
                    } label: {
                        if loading { ProgressView().controlSize(.small) }
                        else { Text(diagnosis == nil ? "开始诊断" : "重新诊断").font(.caption.weight(.semibold)) }
                    }
                    .buttonStyle(.bordered).tint(Theme.primary)
                    .disabled(loading)
                }
                if let e = errorText {
                    Text(e).font(.caption).foregroundStyle(Theme.danger)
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
                } else {
                    Text("点击「开始诊断」,AI 将结合预测、告警与达标路径给出行动建议")
                        .font(.caption2).foregroundStyle(Theme.textTertiary)
                }
            }
        }
            }.refinedSurface()
    }

    private func run() async {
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
                    Text(outcome.title).font(.headline).foregroundStyle(outcome.isKnown ? (outcome.status == "achieved" ? Theme.success : Theme.warning) : Theme.textSecondary)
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
