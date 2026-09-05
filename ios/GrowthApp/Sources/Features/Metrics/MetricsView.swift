import SwiftUI

@MainActor
final class MetricsVM: ObservableObject {
    @Published var kpis: [KpiItem] = []
    @Published var perfs: [PerformanceItem] = []
    @Published var loading = false
    @Published var error: String?
    /// dept_id||indicator_name → (本季收官 P50, 置信度)。与 web KpiPage forecastMap 同键同值。
    @Published var forecastMap: [String: (close: Double, confidence: String?)] = [:]

    func load() async {
        loading = (kpis.isEmpty && perfs.isEmpty); error = nil
        async let k = try? API.kpis()
        async let p = try? API.performances()
        // 预测失败静默：微标签没了不影响指标页本身。
        async let f = try? API.dashboardForecast(.neutral)
        kpis = await k ?? []
        perfs = await p ?? []
        forecastMap = Self.buildMap(await f)
        loading = false
    }

    /// 纯函数，不碰任何 VM 状态 —— 标 nonisolated 才能在测试里直接调。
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
    @StateObject private var vm = MetricsVM()
    @State private var seg = 0

    var body: some View {
        Group {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    Segmented(items: ["KPI 指标", "业务线业绩"], selection: $seg)
                    LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load() } }) {
                        if seg == 0 { kpiList } else { perfList }
                    }
                    Color.clear.frame(height: 80)
                }.padding(16).contentColumn()
            }
            .background(Theme.bgLayout)
            .navigationTitle("指标与目标")
            .refreshable { await vm.load() }
            .task { if vm.kpis.isEmpty && vm.perfs.isEmpty { await vm.load() } }
        }
            }.refinedSurface()
    }

    private var kpiList: some View {
        // 网格而不是纵向堆叠：iPhone 390pt 下 320 的最小宽只排得下 1 列（行为不变），
        // iPad 1080pt 自动 3 列，一屏从 5 条变成 15 条，与 web 的 lg={8} 对齐。
        LazyVGrid(columns: .adaptiveTiles(minimum: 320), spacing: 12) {
            if vm.kpis.isEmpty { EmptyHint(icon: "target", text: "暂无 KPI 数据") }
            ForEach(Array(vm.kpis.enumerated()), id: \.element.id) { idx, k in
                CardView(refined: true) {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(k.indicator_name).font(.subheadline.weight(.bold))
                                Text(k.deptName).font(.caption2).foregroundStyle(Theme.textTertiary)
                            }
                            Spacer()
                            RingProgress(rate: k.completion_rate, timeProgress: k.time_progress, size: 50)
                        }
                        HStack {
                            Text("\(Fmt.money(k.actual)) / \(Fmt.money(k.target)) \(k.unit ?? "")").font(.caption).foregroundStyle(Theme.textSecondary)
                            Spacer()
                            if let label = k.progress_label { StatusTag(label, color: statusKeyColor(k.progress_status)) }
                        }
                        progressBar(rate: k.completion_rate, time: k.time_progress)
                        forecastTag(k)
                    }
                }
                .staggerIn(idx)
            }
        }
    }

    /// 「预计收官」微标签。与 web KpiPage 同规则：
    /// 分组预测只覆盖金额类指标，命中不到就不显示；close<=0 也不显示（没有预测意义）。
    /// iOS 的 API.kpis() 默认就是当前季度+当年，天然满足 web 那条「仅当前季度视图」的前置条件。
    @ViewBuilder private func forecastTag(_ k: KpiItem) -> some View {
        if let deptId = k.dept_id,
           let fc = vm.forecastMap["\(deptId)||\(k.indicator_name)"],
           fc.close > 0 {
            // 有目标才能判断达不达标；没目标就中性灰，不瞎猜。
            let hit: Bool? = k.target > 0 ? fc.close >= k.target : nil
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text("预计收官").font(.system(size: 11)).foregroundStyle(Theme.textTertiary)
                SettleNumberText(value: fc.close, format: { "\(Int($0.rounded()))" },
                                 font: .system(size: 13, weight: .semibold, design: .rounded),
                                 color: hit == nil ? Theme.textSecondary : (hit! ? Theme.success : Theme.warning))
                Text("\(k.unit ?? "") · P50").font(.system(size: 10)).foregroundStyle(Theme.textTertiary)
                Spacer()
            }
        }
    }

    private var perfList: some View {
        LazyVGrid(columns: .adaptiveTiles(minimum: 320), spacing: 12) {
            if vm.perfs.isEmpty { EmptyHint(icon: "chart.bar", text: "暂无业绩数据") }
            ForEach(vm.perfs) { p in
                CardView(refined: true) {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(p.business_type) · \(p.indicator)").font(.subheadline.weight(.bold))
                                Text(p.deptName).font(.caption2).foregroundStyle(Theme.textTertiary)
                            }
                            Spacer()
                            if let w = p.warning_status { StatusTag(w) }
                        }
                        HStack {
                            Text("\(Fmt.money(p.total_actual)) / \(Fmt.money(p.total_target)) \(p.unit ?? "")").font(.caption).foregroundStyle(Theme.textSecondary)
                            Spacer()
                            Text("\(Int(p.completion_rate))%").font(.subheadline.weight(.bold)).foregroundStyle(Theme.rateColor(p.completion_rate))
                            if p.gap != 0 { Text("差 \(Fmt.money(abs(p.gap)))").font(.caption2).foregroundStyle(Theme.danger) }
                        }
                        progressBar(rate: p.completion_rate, time: nil)
                    }
                }
            }
        }
    }

    private func progressBar(rate: Double, time: Double?) -> some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.border).frame(height: 8)
                Capsule().fill(Theme.gradient(for: rate, timeProgress: time)).frame(width: geo.size.width * min(rate,100)/100, height: 8)
                if let time { // 时间进度刻度线
                    Rectangle().fill(Theme.textTertiary).frame(width: 2, height: 12)
                        .offset(x: geo.size.width * min(time,100)/100 - 1)
                }
            }
        }.frame(height: 12)
    }

    private func statusKeyColor(_ key: String?) -> Color {
        switch key { case "success", "normal": return Theme.success; case "warning": return Theme.warning; case "error": return Theme.danger; default: return Theme.textSecondary }
    }
}
