import SwiftUI

@MainActor
final class DashForecastVM: ObservableObject {
    @Published var forecast: DashForecast?
    @Published var loading = false
    @Published var error: String?

    @Published var scenario = "neutral"
    @Published var growth: Double = 0      // 季度环比增速 %
    @Published var season: Double = 100    // 季节系数 %
    @Published var event: Double = 0       // 事件加成 %

    private var reloadTask: Task<Void, Never>?

    func factors() -> DashFactors {
        // growth == 0 → 传 nil，让后端用历史环比增速（与 web buildFactors 同语义）。
        DashFactors(scenario: scenario, global_growth: growth == 0 ? nil : growth,
                    season_factor: season / 100, event_pct: event)
    }

    func load() async {
        loading = (forecast == nil); error = nil
        do { forecast = try await API.dashboardForecast(factors()) }
        catch let err { error = err.userFacingMessage }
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
    @StateObject private var vm = DashForecastVM()

    var body: some View {
        ScrollView {
            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { vm.reload() }) {
                content
            }
            Color.clear.frame(height: 40)
        }
        .background(Theme.bgLayout)
        .navigationTitle("经营预测")
        .navigationBarTitleDisplayMode(.inline)
        .task { await vm.load() }
        .refreshable { await vm.load() }
    }

    private var content: some View {
        VStack(spacing: 14) {
            factorCard
            if let f = vm.forecast {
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
                                    fullYear: pair.1, currentQuarter: pair.0.achievement?.current_quarter)
                            .staggerIn(idx)
                    }
                }
                ForEach(Array((f.indicators ?? []).enumerated()), id: \.element.id) { idx, ind in
                    IndicatorCardView(ind: ind).staggerIn(idx)
                }
                if let groups = f.dept_groups, !groups.isEmpty { deptGroupsCard(groups) }
                if let cps = f.cps_linkage { cpsLinkageCard(cps) }
                Text("* KPI 为季度快照口径，本季已过越多越准；越靠后的季度越依赖外推与因素假设，请按“情景参考”看待。")
                    .font(.caption2).foregroundStyle(Theme.textTertiary).frame(maxWidth: .infinity, alignment: .leading)
            }
        }.padding(16).contentColumn()
    }

    /// 只有后端算出全年概率的指标才做 Hero（target<=0 时 achievement 整个为 null）。
    private func heroes(_ f: DashForecast) -> [(DashIndicator, DashAchieveBand)] {
        (f.indicators ?? []).compactMap { ind in ind.achievement?.full_year.map { (ind, $0) } }
    }

    private var factorCard: some View {
        CardView {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(text: "影响因素")
                VStack(alignment: .leading, spacing: 6) {
                    Text("情景").font(.caption).foregroundStyle(Theme.textSecondary)
                    Picker("情景", selection: $vm.scenario) {
                        Text("保守").tag("conservative"); Text("中性").tag("neutral"); Text("乐观").tag("optimistic")
                    }.pickerStyle(.segmented).onChange(of: vm.scenario) { _ in vm.reload() }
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
        CardView {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "各部门产值预测")
                Text("各部门 KPI 即该组产值（项目滚动进部门 KPI）").font(.caption2).foregroundStyle(Theme.textTertiary)
                ForEach(groups) { g in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(g.dept_name ?? "—").font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                        ForEach(g.indicators ?? []) { ind in
                            HStack {
                                Text(ind.name ?? "").font(.caption).foregroundStyle(Theme.textSecondary)
                                Spacer()
                                Text(money(ind.full_year, ind.unit)).font(.footnote.weight(.bold)).foregroundStyle(Theme.textPrimary)
                                confTag(ind.confidence)
                            }
                        }
                    }.padding(.vertical, 4)
                }
            }
        }
    }

    private func confTag(_ c: String?) -> some View {
        let label: String = c == "high" ? "高" : c == "medium" ? "中" : "低"
        let color: Color = c == "high" ? Theme.success : c == "medium" ? Theme.warning : Theme.textTertiary
        return Text(label).font(.caption2.weight(.semibold)).padding(.horizontal, 6).padding(.vertical, 1)
            .background(color.opacity(0.14)).foregroundStyle(color).clipShape(Capsule())
    }

    private func money(_ v: Double, _ unit: String?) -> String {
        let u = unit ?? ""
        return abs(v) >= 10000 ? String(format: "%.1f万%@", v / 10000, u) : "\(Int(v))\(u)"
    }

    private func cpsLinkageCard(_ cps: DashCpsLinkage) -> some View {
        CardView {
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

private struct IndicatorCardView: View {
    let ind: DashIndicator
    private func conf(_ c: String?) -> (String, Color) {
        switch c { case "high": return ("高", Theme.success); case "medium": return ("中", Theme.warning); default: return ("低", Theme.textTertiary) }
    }
    private func money(_ v: Double, _ unit: String?) -> String {
        let u = unit ?? ""
        return abs(v) >= 10000 ? String(format: "%.1f万%@", v / 10000, u) : "\(Int(v))\(u)"
    }
    var body: some View {
        CardView(padding: 14) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Text(ind.name ?? "—").font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                    Text(ind.unit ?? "").font(.caption2).foregroundStyle(Theme.textTertiary)
                    if let att = ind.basis?.attainment_pct {
                        Text("达成\(Int(att))%").font(.caption2.weight(.semibold))
                            .padding(.horizontal, 6).padding(.vertical, 1)
                            .background((att >= (ind.basis?.time_progress_pct ?? 0) ? Theme.success : Theme.warning).opacity(0.14))
                            .foregroundStyle(att >= (ind.basis?.time_progress_pct ?? 0) ? Theme.success : Theme.warning).clipShape(Capsule())
                    }
                    Spacer()
                    if let b = ind.basis {
                        Text("实际\(Int(b.current_actual))/目标\(Int(b.current_target))").font(.caption2).foregroundStyle(Theme.textTertiary)
                    }
                }
                let cols: [GridItem] = .adaptiveTiles(minimum: 88, spacing: 8)
                LazyVGrid(columns: cols, spacing: 8) {
                    ForEach(ind.horizons ?? []) { h in
                        let cf = conf(h.confidence)
                        VStack(spacing: 2) {
                            Text(h.label ?? "").font(.caption2).foregroundStyle(Theme.textSecondary)
                            Text(money(h.p50, ind.unit)).font(.footnote.weight(.bold)).foregroundStyle(Theme.textPrimary).minimumScaleFactor(0.5).lineLimit(1)
                            Text(cf.0).font(.system(size: 10).weight(.semibold)).foregroundStyle(cf.1)
                        }.frame(maxWidth: .infinity).padding(.vertical, 6).background(Theme.bgLayout).clipShape(RoundedRectangle(cornerRadius: 8))
                    }
                }
                if let proj = ind.quarter_projection, !proj.isEmpty {
                    // 置信区间图取代原来的等宽柱：柱子只能表达点估计，
                    // 而后端 v1.31 已经给出 p25/p75，把不确定性画出来才是这张图的价值。
                    QuarterBandChart(points: proj, unit: ind.unit)
                }
            }
        }
    }
}
