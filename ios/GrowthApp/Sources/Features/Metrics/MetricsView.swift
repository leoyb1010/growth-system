import SwiftUI

@MainActor
@Observable
final class MetricsVM {
    var kpis: [KpiItem] = []
    var perfs: [PerformanceItem] = []
    var loading = false
    var error: String?
    var kpiError: String?
    var perfError: String?
    @ObservationIgnored private var generation = 0
    // @Sendable：三个请求用 async let 并发跑在子任务里，闭包要离开主 actor。
    // 不标 Sendable 时 Xcode 27 报 3 条 NonSendableExitingActor（Swift 6 模式下是 error）。
    private let fetchKpis: @Sendable () async throws -> [KpiItem]
    private let fetchPerfs: @Sendable () async throws -> [PerformanceItem]
    private let fetchForecast: @Sendable () async throws -> DashForecast
    /// dept_id||indicator_name → (本季收官 P50, 置信度)。与 web KpiPage forecastMap 同键同值。
    var forecastMap: [String: (close: Double, confidence: String?)] = [:]

    init(fetchKpis: @escaping @Sendable () async throws -> [KpiItem] = { try await API.kpis() },
         fetchPerfs: @escaping @Sendable () async throws -> [PerformanceItem] = { try await API.performances() },
         fetchForecast: @escaping @Sendable () async throws -> DashForecast = { try await API.dashboardForecast(.neutral) }) {
        self.fetchKpis = fetchKpis
        self.fetchPerfs = fetchPerfs
        self.fetchForecast = fetchForecast
    }

    func load() async {
        generation += 1
        let request = generation
        loading = (kpis.isEmpty && perfs.isEmpty)
        error = nil; kpiError = nil; perfError = nil
        defer { if request == generation { loading = false } }
        async let k = fetchKpis()
        async let p = fetchPerfs()
        // 预测失败静默：微标签没了不影响指标页本身。
        async let f = try? fetchForecast()
        do {
            let rows = try await k
            guard request == generation, !Task.isCancelled else { return }
            kpis = rows
        } catch {
            guard request == generation, !Task.isCancelled else { return }
            if error.invalidatesVisibleData { kpis = []; forecastMap = [:] }
            kpiError = error.userFacingMessage
        }
        do {
            let rows = try await p
            guard request == generation, !Task.isCancelled else { return }
            perfs = rows
        } catch {
            guard request == generation, !Task.isCancelled else { return }
            if error.invalidatesVisibleData { perfs = [] }
            perfError = error.userFacingMessage
        }
        self.error = kpiError ?? perfError
        loading = false
        let forecast = await f
        guard request == generation, !Task.isCancelled else { return }
        // A denied KPI scope must not retain its old prediction micro-labels.
        if kpiError != nil && kpis.isEmpty { forecastMap = [:]; return }
        forecastMap = Self.buildMap(forecast)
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
    @State private var vm = MetricsVM()
    @State private var seg = 0
    private var currentError: String? { seg == 0 ? vm.kpiError : vm.perfError }
    private var hasCurrentData: Bool { seg == 0 ? !vm.kpis.isEmpty : !vm.perfs.isEmpty }

    var body: some View {
        Group {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    Segmented(items: ["KPI 指标", "业务线业绩"], selection: $seg)
                    if let currentError, hasCurrentData {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("\(currentError) · 仍显示上次成功加载的数据").font(.footnote).foregroundStyle(Theme.textSecondary)
                            Button("重新加载") { Task { await vm.load() } }.frame(minHeight: 44)
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }
                    LoadStateView(isLoading: vm.loading, error: hasCurrentData ? nil : currentError, retry: { Task { await vm.load() } }) {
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
                                Text(k.deptName).font(.footnote).foregroundStyle(Theme.textTertiary)
                            }
                            Spacer()
                            RingProgress(rate: k.completion_rate, timeProgress: k.time_progress, size: 50)
                        }
                        HStack {
                            Text("\(DashPresentation.amount(k.actual, k.unit)) / \(DashPresentation.amount(k.target, k.unit))").font(.footnote).foregroundStyle(Theme.textSecondary)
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
                Text("预计收官").font(.footnote).foregroundStyle(Theme.textTertiary)
                SettleNumberText(value: fc.close, format: { "\(Int($0.rounded()))" },
                                 font: .system(.footnote, design: .rounded, weight: .semibold),
                                 color: hit == nil ? Theme.textSecondary : (hit! ? Theme.success : Theme.warning))
                Text("\(k.unit ?? "") · P50").font(.footnote).foregroundStyle(Theme.textTertiary)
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
                            Text("\(DashPresentation.amount(p.total_actual, p.unit)) / \(DashPresentation.amount(p.total_target, p.unit))").font(.footnote).foregroundStyle(Theme.textSecondary)
                            Spacer()
                            Text("\(Int(p.completion_rate))%").font(.subheadline.weight(.bold)).foregroundStyle(Theme.rateTextColor(p.completion_rate))
                            if p.gap != 0 { Text("差 \(DashPresentation.amount(abs(p.gap), p.unit))").font(.footnote).foregroundStyle(Theme.danger) }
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
                Capsule().fill(Theme.gradient(for: rate, timeProgress: time)).frame(width: geo.size.width * max(0, min(rate,100))/100, height: 8)
                if let time { // 时间进度刻度线
                    Rectangle().fill(Theme.textTertiary).frame(width: 2, height: 12)
                        .offset(x: geo.size.width * max(0, min(time,100))/100 - 1)
                }
            }
        }.frame(height: 12)
    }

    private func statusKeyColor(_ key: String?) -> Color {
        switch key { case "success", "normal": return Theme.success; case "warning": return Theme.warning; case "error": return Theme.danger; default: return Theme.textSecondary }
    }
}
