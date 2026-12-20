import SwiftUI
import Charts

// ============================================================================
// 重点业务（CPS 完整 7 页签工作台 + ASO 完整 6 页签工作台 · v2.6.0）
// ----------------------------------------------------------------------------
// · CPS 7 页签（与 Web CpsPage 1:1 对齐，按权限动态门控）：
//   作战室 / 看板 / 预测(内联含队列模型) / 明细 / 预警 / 投流研究(含留成环+7子模块) / 字典管理
// · ASO 6 页签（完整移入 AsoWorkspaceView）：
//   看板 / 关键词明细 / 优化分析 / 关键词覆盖 / 覆盖分析 / 日报导入
// ============================================================================

enum CpsSubTab: String, CaseIterable, PillTabItem {
    case warRoom = "war-room"
    case overview = "overview"
    case forecast = "forecast"
    case metrics = "metrics"
    case alerts = "alerts"
    case research = "research"
    case admin = "admin"

    var id: String { rawValue }
    var title: String {
        switch self {
        case .warRoom:  return "作战室"
        case .overview: return "看板"
        case .forecast: return "预测"
        case .metrics:  return "明细"
        case .alerts:   return "预警"
        case .research: return "投流研究"
        case .admin:    return "字典管理"
        }
    }
    var icon: String {
        switch self {
        case .warRoom:  return "flame"
        case .overview: return "chart.bar"
        case .forecast: return "chart.line.uptrend.xyaxis"
        case .metrics:  return "tablecells"
        case .alerts:   return "bell.badge"
        case .research: return "antenna.radiowaves.left.and.right"
        case .admin:    return "slider.horizontal.3"
        }
    }

    static func fromDeepLink(_ raw: String?) -> CpsSubTab? {
        switch raw?.lowercased() {
        case "war-room", "warroom": return .warRoom
        case "overview", "dashboard": return .overview
        case "forecast": return .forecast
        case "metrics", "daily": return .metrics
        case "alerts": return .alerts
        case "research", "sentinel": return .research
        case "admin", "dict": return .admin
        default: return nil
        }
    }
}

@MainActor
@Observable
final class BusinessVM {
    // CPS 看板
    var cps: CpsDashboard?
    let dictionaries = CpsDictionaries()
    var selectedChannelIds: Set<Int> = []
    var selectedProductIds: Set<Int> = []
    var preset: CpsDatePreset = .quarter
    var customStart: Date = CpsDatePreset.beijingCalendar.date(byAdding: .day, value: -29, to: Date()) ?? Date()
    var customEnd: Date = Date()
    var loadingCps = false
    var errCps: String?

    var cpsAiDetail: CpsAiPeriodAnalysis?
    var loadingCpsAi = false
    var errCpsAi: String?

    var hasCpsFilter: Bool { !selectedChannelIds.isEmpty || !selectedProductIds.isEmpty }
    var activeRange: (start: String, end: String) {
        preset.range(customStart: customStart, customEnd: customEnd)
    }

    @ObservationIgnored private var cpsGeneration = 0
    func loadCps() async {
        cpsGeneration += 1; let request = cpsGeneration
        loadingCps = (cps == nil); errCps = nil
        let r = activeRange
        defer { if request == cpsGeneration { loadingCps = false } }
        do {
            let value = try await API.cpsDashboard(
                startDate: r.start,
                endDate: r.end,
                channelIds: Array(selectedChannelIds).sorted(),
                productIds: Array(selectedProductIds).sorted()
            )
            guard request == cpsGeneration else { return }
            cps = value
            await dictionaries.loadDicts()
        } catch let e {
            guard request == cpsGeneration else { return }
            if e.invalidatesVisibleData { cps = nil }
            errCps = e.userFacingMessage
        }
    }

    @ObservationIgnored private var aiGeneration = 0
    func invalidateCpsAi() {
        aiGeneration += 1
        cpsAiDetail = nil; errCpsAi = nil; loadingCpsAi = false
    }

    func runCpsAiAnalysis() async {
        aiGeneration += 1
        let req = aiGeneration
        loadingCpsAi = true; errCpsAi = nil
        let r = activeRange
        let ch = Array(selectedChannelIds).sorted()
        let pr = Array(selectedProductIds).sorted()
        defer { if req == aiGeneration { loadingCpsAi = false } }
        do {
            let detail = try await API.cpsAiPeriodAnalysisDetail(
                startDate: r.start,
                endDate: r.end,
                channelIds: ch,
                productIds: pr
            )
            guard req == aiGeneration, !Task.isCancelled else { return }
            cpsAiDetail = detail
        } catch let e {
            guard req == aiGeneration, !Task.isCancelled else { return }
            if e.invalidatesVisibleData { cpsAiDetail = nil }
            errCpsAi = e.userFacingMessage
        }
    }
}

/// 当前挂载的子页将异步刷新动作交给外层 ScrollView。离开页面后偏好自动移除，
/// 不用计时器猜测请求何时结束，也不会等待已卸载页面的回调。
private struct BusinessRefreshAction: Equatable {
    let id: UUID
    let revision: Int
    let perform: @MainActor () async -> Void

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.id == rhs.id && lhs.revision == rhs.revision
    }
}

private struct BusinessRefreshKey: PreferenceKey {
    static var defaultValue: [BusinessRefreshAction] { [] }

    static func reduce(value: inout [BusinessRefreshAction], nextValue: () -> [BusinessRefreshAction]) {
        value += nextValue()
    }
}

private struct BusinessRefreshModifier: ViewModifier {
    @State private var id = UUID()
    let revision: Int
    let action: @MainActor () async -> Void

    func body(content: Content) -> some View {
        content.transformPreference(BusinessRefreshKey.self) { actions in
            actions.append(BusinessRefreshAction(id: id, revision: revision, perform: action))
        }
    }
}

extension View {
    func businessRefresh(revision: Int = 0, perform: @escaping @MainActor () async -> Void) -> some View {
        modifier(BusinessRefreshModifier(revision: revision, action: perform))
    }
}

struct BusinessView: View {
    @Environment(SessionManager.self) private var session
    @Environment(\.ability) private var ability
    @Environment(AppRouter.self) private var router
    @Environment(\.horizontalSizeClass) private var hClass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var vm = BusinessVM()
    @State private var seg = 0
    @State private var cpsSubTab: CpsSubTab = .overview
    @State private var asoSubTab: AsoSubTab = .dashboard
    @State private var initializedSubTab = false
    @State private var childRefreshes: [BusinessRefreshAction] = []
    @State private var showCpsFilter = false
    @State private var showCustomRange = false
    @State private var showCpsAiSheet = false
    @State private var showAllChannels = false
    @State private var revealChannels = false
    @Environment(\.scenePhase) private var scenePhase
    @State private var trendChartMode = 0 // 0=实收金额, 1=新签vs续费单量

    private enum Segment: Hashable { case cps, aso }
    private var segments: [Segment] {
        var s: [Segment] = []
        if ability.can(.cpsRead) { s.append(.cps) }
        if ability.can(.asoRead) { s.append(.aso) }
        return s
    }
    private var current: Segment? {
        let s = segments
        guard !s.isEmpty else { return nil }
        return s[min(seg, s.count - 1)]
    }

    private var isChannelScoped: Bool {
        session.user?.isCpsChannelUser == true || ability.cpsCountOnly
    }
    private var canChannelEntry: Bool {
        ability.can(.cpsChannelUpload) && session.user?.isCpsChannelUser == true
    }
    private var visibleCpsSubTabs: [CpsSubTab] {
        var tabs: [CpsSubTab] = []
        if ability.canAccessCpsWarRoom { tabs.append(.warRoom) }
        tabs.append(.overview)
        if !ability.cpsCountOnly { tabs.append(.forecast) }
        tabs.append(.metrics)
        tabs.append(.alerts)
        if !isChannelScoped { tabs.append(.research) }
        if ability.can(.cpsAdmin) && !isChannelScoped { tabs.append(.admin) }
        return tabs
    }
    private var effectiveCpsSubTab: CpsSubTab {
        visibleCpsSubTabs.contains(cpsSubTab) ? cpsSubTab : (visibleCpsSubTabs.first ?? .overview)
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(spacing: 0) {
                        Color.clear.frame(height: 0).id("business-start")
                        switch current {
                        case .cps: cpsWorkspace
                        case .aso: AsoWorkspaceView(subTab: $asoSubTab)
                        case nil: EmptyHint(icon: "lock", text: "当前账号没有重点业务模块的查看权限")
                        }
                    }
                    .padding(.horizontal, Theme.Spacing.page)
                    .padding(.top, Theme.Spacing.group)
                    .padding(.bottom, 84)
                    .contentColumn()
                }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: current) { proxy.scrollTo("business-start", anchor: .top) }
                .onChange(of: effectiveCpsSubTab) { proxy.scrollTo("business-start", anchor: .top) }
                .onChange(of: asoSubTab) { proxy.scrollTo("business-start", anchor: .top) }
                .safeAreaInset(edge: .top, spacing: 0) { workspaceNavigation }
            }
            .background(Theme.bgLayout)
            .navigationTitle("重点业务")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if segments.count > 1 {
                    ToolbarItem(placement: .principal) {
                        Menu {
                            Picker("重点业务", selection: $seg) {
                                ForEach(segments.indices, id: \.self) { i in
                                    Text(label(segments[i])).tag(i)
                                }
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Text(current == .aso ? "ASO" : "CPS").font(.headline)
                                Image(systemName: "chevron.down").font(.caption.bold())
                            }
                            .touchTarget()
                        }
                        .accessibilityLabel("切换重点业务，当前 \(current == .aso ? "ASO" : "CPS")")
                    }
                }
                if current == .cps {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        if effectiveCpsSubTab == .overview {
                            Button { showCpsFilter = true } label: {
                                Image(systemName: vm.hasCpsFilter ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
                            }
                            .accessibilityLabel("筛选渠道与产品")
                        }
                        if canChannelEntry {
                            NavigationLink(destination: ChannelEntryView()) {
                                Image(systemName: "square.and.pencil")
                            }
                            .accessibilityLabel("渠道日报录入")
                        }
                    }
                }
            }
            .onPreferenceChange(BusinessRefreshKey.self) { childRefreshes = $0 }
            .refreshable { await refreshCurrent() }
            .task {
                if !initializedSubTab {
                    initializedSubTab = true
                    if let first = visibleCpsSubTabs.first { cpsSubTab = first }
                } else if !visibleCpsSubTabs.contains(cpsSubTab), let first = visibleCpsSubTabs.first {
                    cpsSubTab = first
                }
                await loadCurrent()
            }
            .onChange(of: current) { Task { await loadCurrent() } }
            .onChange(of: router.activePage) { _, page in
                // 回到已缓存的业务页时，主导航会先写入一级页面键。
                if page == AppTab.business.rawValue {
                    if current == .aso { router.activePage = "aso:\(asoSubTab.rawValue)" }
                    if current == .cps { router.activePage = "cps:\(effectiveCpsSubTab.rawValue)" }
                }
            }
            .onChange(of: asoSubTab) {
                if current == .aso { router.activePage = "aso:\(asoSubTab.rawValue)" }
            }
            .onChange(of: cpsSubTab) { _, next in
                guard current == .cps else { return }
                router.activePage = "cps:\(next.rawValue)"
                if next == .overview && vm.cps == nil { Task { await vm.loadCps() } }
            }
            .onChange(of: router.businessSegment, initial: true) { _, want in
                guard let want else { return }
                router.businessSegment = nil
                if let i = segments.firstIndex(where: { want == "cps" ? $0 == .cps : $0 == .aso }) { seg = i }
            }
            .onChange(of: router.cpsSubTab, initial: true) { _, sub in
                guard let sub else { return }
                router.cpsSubTab = nil
                if sub.lowercased() == "sentinel" { router.cpsResearchSubTab = "sentinel" }
                if let parsed = CpsSubTab.fromDeepLink(sub), visibleCpsSubTabs.contains(parsed) {
                    initializedSubTab = true
                    cpsSubTab = parsed
                }
            }
            .onGrowthDismiss {
                showCpsFilter = false
                showCustomRange = false
                showCpsAiSheet = false
            }
            .onDisappear { revealChannels = false }
            .onChange(of: scenePhase) { if scenePhase != .active { revealChannels = false } }
            .onChange(of: current) { revealChannels = false }
            .onChange(of: effectiveCpsSubTab) { revealChannels = false }
            .sheet(isPresented: $showCpsFilter) {
                CpsDimensionFilterSheet(
                    dictionaries: vm.dictionaries,
                    selectedChannels: vm.selectedChannelIds,
                    selectedProducts: vm.selectedProductIds,
                    channelVisibility: $revealChannels
                ) { ch, pr in
                    vm.selectedChannelIds = ch
                    vm.selectedProductIds = pr
                    vm.cps = nil
                    vm.invalidateCpsAi()
                    Task { await vm.loadCps() }
                }
            }
            .sheet(isPresented: $showCustomRange) { customRangeSheet }
            .sheet(isPresented: $showCpsAiSheet) { cpsAiAnalysisSheet }
        }
        .refinedSurface()
    }

    private var workspaceNavigation: some View {
        Group {
            switch current {
            case .cps:
                SubTabPillBar(tabs: visibleCpsSubTabs, selection: Binding(
                    get: { effectiveCpsSubTab }, set: { cpsSubTab = $0 }
                )) { tab in
                    tab == .alerts ? (vm.cps?.alert_count ?? 0) : 0
                }
            case .aso:
                let tabs = AsoSubTab.visible(canWrite: ability.can(.asoWrite))
                SubTabPillBar(tabs: tabs, selection: Binding(
                    get: { tabs.contains(asoSubTab) ? asoSubTab : .dashboard }, set: { asoSubTab = $0 }
                ))
            case nil: EmptyView()
            }
        }
        .padding(.horizontal, Theme.Spacing.page)
        .padding(.vertical, 4)
        .contentColumn()
        .background(Theme.bgLayout)
        .overlay(alignment: .bottom) { Divider() }
    }

    private func label(_ s: Segment) -> String {
        switch s { case .cps: return "CPS 连包投流"; case .aso: return "ASO 商店优化" }
    }

    private func loadCurrent() async {
        switch current {
        case .aso:
            router.activePage = "aso:\(asoSubTab.rawValue)"
        case .cps:
            router.activePage = "cps:\(effectiveCpsSubTab.rawValue)"
            if effectiveCpsSubTab == .overview && vm.cps == nil { await vm.loadCps() }
        case nil: break
        }
    }

    private func refreshCurrent() async {
        if current == .cps && effectiveCpsSubTab == .overview {
            await vm.loadCps()
        } else {
            for refresh in childRefreshes {
                guard !Task.isCancelled, childRefreshes.contains(refresh) else { return }
                await refresh.perform()
            }
        }
    }

    // MARK: - CPS 7 页签工作台壳

    private var cpsWorkspace: some View {
        VStack(spacing: 14) {
            switch effectiveCpsSubTab {
            case .warRoom:
                CpsWarRoomView()
            case .overview:
                LoadStateView(isLoading: vm.loadingCps, error: vm.errCps, retry: { Task { await vm.loadCps() } }, hasContent: vm.cps != nil) {
                    cpsOverviewContent
                }
            case .forecast:
                ForecastView(embedded: true)
            case .metrics:
                CpsMetricsListView()
            case .alerts:
                CpsAlertsView(onCountChanged: { await vm.loadCps() })
            case .research:
                CpsResearchHubView()
            case .admin:
                CpsAdminView()
            }
        }
    }

    // MARK: - CPS 完整看板（8档时间预设 + 期间vs累计对照 + 复合图 + 全渠道占比 + 固定窗口表 + 结构化 AI）

    private var cpsOverviewContent: some View {
        VStack(spacing: 14) {
            if ability.cpsCountOnly {
                InlineBanner(text: "渠道只读 · 仅显示授权产品签约单量，金额隐藏。")
            }

            if canChannelEntry {
                NavigationLink(destination: ChannelEntryView()) {
                    CardView(refined: true, padding: 14) {
                        HStack(spacing: 12) {
                            Image(systemName: "square.and.pencil").font(.title3).foregroundStyle(Theme.accent)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("渠道日报录入").font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                                Text("直接上报今日签约、续费与退款数据").font(.caption2).foregroundStyle(Theme.textSecondary)
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption).foregroundStyle(Theme.textTertiary)
                        }
                    }
                }.buttonStyle(.plain)
            }

            // 8 档快捷时间预设 + AI 周期分析
            CardView(refined: true, padding: 12) {
                VStack(alignment: .leading, spacing: 10) {
                    PresetChipBar(values: CpsDatePreset.allCases, selection: vm.preset, title: { $0.title }) { preset in
                        if preset == .custom {
                            showCustomRange = true
                        } else if preset != vm.preset {
                            vm.preset = preset
                            vm.cps = nil
                            vm.invalidateCpsAi()
                            Task { await vm.loadCps() }
                        }
                    }
                    AdaptiveRow {
                        Text("统计区间 \(vm.activeRange.start) ~ \(vm.activeRange.end)")
                            .font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                        Spacer()
                        if ability.can(.aiUse) && !ability.cpsCountOnly {
                            Button {
                                showCpsAiSheet = true
                                if vm.cpsAiDetail == nil { Task { await vm.runCpsAiAnalysis() } }
                            } label: {
                                Label("AI 经营诊断", systemImage: "sparkles")
                                    .font(.caption.weight(.semibold))
                                    .padding(.horizontal, 10).padding(.vertical, 5)
                                    .background(Theme.accent).foregroundStyle(Theme.accentFg)
                                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    if vm.hasCpsFilter {
                        HStack(spacing: 8) {
                            StatusTag("筛选：\(vm.selectedChannelIds.count) 渠道 · \(vm.selectedProductIds.count) 产品", color: Theme.accent)
                            Spacer()
                            Button("清除筛选") {
                                vm.selectedChannelIds.removeAll()
                                vm.selectedProductIds.removeAll()
                                vm.cps = nil; vm.invalidateCpsAi()
                                Task { await vm.loadCps() }
                            }
                            .font(.caption2.weight(.semibold)).foregroundStyle(Theme.accent)
                        }
                    }
                }
            }

            // 本期 4 大核心 KPI（对齐 Web CpsDashboardTab：本期实收 / 有效签约 / 退款率 / 开放预警）
            if let t = vm.cps?.period ?? vm.cps?.quarterly {
                LazyVGrid(columns: .adaptiveTiles(minimum: 155), spacing: 10) {
                    if !t.hasRecordedRows {
                        KpiDeltaTile(label: "本期实收金额", value: "—", sub: "本期未录入日报", valueColor: Theme.textSecondary)
                    } else if let amt = t.actual_amount {
                        KpiDeltaTile(
                            label: "本期实收金额",
                            value: "¥\(Fmt.money(amt))",
                            sub: t.signingGmv.map { "签约GMV ¥\(Fmt.money($0))" } ?? vm.preset.title,
                            valueColor: Theme.up
                        )
                    } else {
                        KpiDeltaTile(label: "本期实收金额", value: "—", sub: "无金额权限", valueColor: Theme.textTertiary)
                    }
                    KpiDeltaTile(
                        label: "有效签约单量",
                        value: t.hasRecordedRows ? "\(t.effective_count)" : "—",
                        sub: t.hasRecordedRows ? "新签 \(t.new_sign) · 续费 \(t.renewal)" : "本期未录入日报"
                    )
                    KpiDeltaTile(
                        label: "综合退款率",
                        value: t.hasRecordedRows ? t.refundRateText : "—",
                        sub: t.hasRecordedRows ? "售后退款 \(t.after_sale_refund) 笔" : nil,
                        valueColor: (t.refund_rate ?? 0) >= 0.15 ? Theme.down : Theme.textPrimary
                    )
                    Button { cpsSubTab = .alerts } label: {
                        KpiDeltaTile(
                            label: "开放预警",
                            value: "\(vm.cps?.alert_count ?? 0)",
                            sub: "活跃渠道 \(vm.cps?.channel_count ?? 0) 家",
                            valueColor: (vm.cps?.alert_count ?? 0) > 0 ? Theme.down : Theme.textPrimary
                        )
                    }
                    .buttonStyle(.plain)
                }

                // 本期 vs 建库累计双行明确区分（严禁混淆口径）
                if let total = vm.cps?.total, total.hasRecordedRows, let tAmt = total.actual_amount {
                    HStack(spacing: 8) {
                        Text("建库以来全量累计参考").font(.caption2.weight(.semibold)).foregroundStyle(Theme.textTertiary)
                        Spacer()
                        Text("¥\(Fmt.money(tAmt)) · \(total.actual_count) 单")
                            .font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                    }
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(Theme.surface1)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                }
            }

            // 较前一日环比条
            if let dod = vm.cps?.day_over_day, dod.current_date != nil, vm.cps?.daily?.hasRecordedRows == true {
                CardView(refined: true, padding: 12) {
                    HStack {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("较前一日（\(dod.current_date ?? "") vs \(dod.compare_date ?? "")）")
                                .font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                            if let d = dod.actual_amount_delta {
                                HStack(alignment: .firstTextBaseline, spacing: 6) {
                                    Text(Fmt.signedMoney(d)).font(.title3.weight(.bold)).monospacedDigit()
                                        .foregroundStyle(d >= 0 ? Theme.up : Theme.down)
                                    if let pct = dod.actual_amount_delta_pct {
                                        Text(String(format: "%+.1f%%", pct * 100))
                                            .font(.caption.weight(.semibold)).monospacedDigit()
                                            .foregroundStyle(pct >= 0 ? Theme.up : Theme.down)
                                    }
                                }
                            } else {
                                Text("\(Fmt.signed(dod.actual_count_delta)) 单").font(.title3.weight(.bold)).monospacedDigit()
                                    .foregroundStyle(dod.actual_count_delta >= 0 ? Theme.up : Theme.down)
                            }
                        }
                        Spacer()
                        Text("单量 \(Fmt.signed(dod.actual_count_delta)) 单").font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary).monospacedDigit()
                    }
                }
            }

            // 趋势图 + 渠道占比排行（宽屏双栏）
            AdaptiveTwoColumn(minTier: .wide, spacing: 14, leadingRatio: 0.56) {
                if let trend = vm.cps?.trend?.filter({ $0.recorded_rows != 0 }), trend.count > 1 {
                    let hasAmount = trend.contains { $0.amount != nil }
                    CardView(refined: true) {
                        VStack(alignment: .leading, spacing: 10) {
                            AdaptiveRow {
                                SectionTitle(text: hasAmount && trendChartMode == 0 ? "实收（万元）" : "订单趋势")
                                if hasAmount {
                                    Picker("图表模式", selection: $trendChartMode) {
                                        Text("实收金额").tag(0)
                                        Text("新签/续费/退款").tag(1)
                                    }
                                    .pickerStyle(.segmented)
                                    .frame(maxWidth: 194)
                                }
                            }
                            Chart(trend) { p in
                                let fullDate = p.date ?? ""
                                if hasAmount && trendChartMode == 0 {
                                    if let amount = p.amount {
                                        BarMark(x: .value("日期", fullDate), y: .value("实收（万元）", amount / 10_000))
                                            .foregroundStyle(BusinessInk.receipt(amount))
                                            .cornerRadius(2)
                                    }
                                } else {
                                    BarMark(x: .value("日期", fullDate), y: .value("新签", p.new_sign))
                                        .foregroundStyle(Theme.up)
                                        .position(by: .value("类型", "签约"))
                                    BarMark(x: .value("日期", fullDate), y: .value("续费", p.renewal))
                                        .foregroundStyle(Theme.upSoft)
                                        .position(by: .value("类型", "签约"))
                                    BarMark(x: .value("日期", fullDate), y: .value("退款", p.refund))
                                        .foregroundStyle(Theme.down)
                                        .position(by: .value("类型", "退款"))
                                }
                            }
                            .chartFrame(185, regularScale: 1.4)
                            .chartXAxis {
                                let tickSet = Set(ChartAxis.thinned(trend.map { $0.date ?? "" }, maxCount: hClass == .regular ? 7 : 5))
                                AxisMarks { val in
                                    if let s = val.as(String.self), tickSet.contains(s) {
                                        AxisValueLabel {
                                            Text(String(s.suffix(5))).font(.caption2).monospacedDigit()
                                        }
                                    }
                                }
                            }
                            if !hasAmount || trendChartMode == 1 {
                                HStack(spacing: 12) {
                                    HStack(spacing: 4) { Rectangle().fill(Theme.up).frame(width: 8, height: 8); Text("新签").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                    HStack(spacing: 4) { Rectangle().fill(Theme.upSoft).frame(width: 8, height: 8); Text("续费").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                    HStack(spacing: 4) { Rectangle().fill(Theme.down).frame(width: 8, height: 8); Text("退款").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                }
                            }
                        }
                    }
                }
            } trailing: {
                if let top = vm.cps?.top_channels, !top.isEmpty {
                    let hasAmounts = top.contains(where: { $0.actual_amount != nil })
                    let maxVal: Double = hasAmounts
                        ? max(1, top.compactMap(\.actual_amount).max() ?? 1)
                        : max(1, Double(top.compactMap(\.count).max() ?? 1))
                    let shown = showAllChannels ? top : Array(top.prefix(6))
                    CardView(refined: true) {
                        VStack(alignment: .leading, spacing: 10) {
                            AdaptiveRow {
                                SectionTitle(text: "渠道贡献排行（\(top.count)）")
                                CpsNameToggle(revealed: $revealChannels)
                            }
                            ForEach(Array(shown.enumerated()), id: \.element.id) { idx, ch in
                                let val: Double = hasAmounts ? (ch.actual_amount ?? 0) : Double(ch.count ?? 0)
                                let frac = max(0.03, min(1, val / maxVal))
                                VStack(alignment: .leading, spacing: 4) {
                                    HStack {
                                        Text(String(format: "%02d", idx + 1)).font(.caption2.monospacedDigit()).foregroundStyle(Theme.textTertiary)
                                        Text(CpsNameToggle.label(ch.channel_name, id: ch.channel_id, revealed: revealChannels)).font(.subheadline.weight(.medium)).lineLimit(1)
                                        Spacer()
                                        if let pct = ch.amount_delta_pct {
                                            Text(String(format: "%+.1f%%", pct * 100))
                                                .font(.caption2.weight(.semibold)).monospacedDigit()
                                                .foregroundStyle(pct >= 0 ? Theme.up : Theme.down)
                                        }
                                        if hasAmounts {
                                            Text(ch.actual_amount.map { "¥\(Fmt.money($0))" } ?? "—")
                                                .font(.subheadline.weight(.bold))
                                                .foregroundStyle(ch.actual_amount != nil ? Theme.up : Theme.textTertiary)
                                                .monospacedDigit()
                                        } else {
                                            Text(ch.count.map { "\($0) 单" } ?? "—")
                                                .font(.subheadline.weight(.bold))
                                                .foregroundStyle(Theme.textPrimary)
                                                .monospacedDigit()
                                        }
                                    }
                                    GeometryReader { geo in
                                        ZStack(alignment: .leading) {
                                            Rectangle().fill(Theme.sunk).frame(height: 4)
                                            Rectangle().fill(idx == 0 ? Theme.up : (idx == 1 ? Theme.upSoft : Theme.mute)).frame(width: geo.size.width * frac, height: 4)
                                        }
                                    }.frame(height: 4)
                                    if let cnt = ch.count {
                                        HStack(spacing: 8) {
                                            if hasAmounts {
                                                Text("\(cnt) 单").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                            }
                                            if let rr = ch.refund_rate { Text("退款 \(Ratio.pctText(rr))").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit() }
                                        }
                                    }
                                }
                                if idx < shown.count - 1 { Divider() }
                            }
                            if top.count > 6 {
                                Button(showAllChannels ? "收起" : "全部 \(top.count) 家") {
                                    withAnimation(reduceMotion ? nil : Motion.quick) { showAllChannels.toggle() }
                                }.font(.subheadline).touchTarget()
                            }
                        }
                    }
                }
            }

            // 固定窗口对照表（本年累计 / 本季累计 / 昨日）
            if vm.cps?.yearly != nil || vm.cps?.quarterly != nil || vm.cps?.daily != nil {
                CardView(refined: true) {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(text: "固定经营窗口对照")
                        LazyVGrid(columns: .adaptiveTiles(minimum: 180), spacing: 10) {
                            if let y = vm.cps?.yearly { fixedWindowBox("本年累计", y) }
                            if let q = vm.cps?.quarterly { fixedWindowBox("本季累计", q) }
                            if let d = vm.cps?.daily { fixedWindowBox("昨日 (\(vm.cps?.cutoffDate ?? ""))", d) }
                        }
                    }
                }
            }
        }
    }

    private func fixedWindowBox(_ title: String, _ m: CpsMetrics) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
            Text(m.hasRecordedRows ? (m.actual_amount.map { "¥\(Fmt.money($0))" } ?? "—") : "—")
                .font(.headline.weight(.bold)).foregroundStyle(Theme.textPrimary).monospacedDigit()
            Text(m.hasRecordedRows ? "签约 \(m.actual_count) 单 · 退款率 \(m.refundRateText)" : "未录入日报")
                .font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
        }
        .padding(10).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface1).clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
        .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall).strokeBorder(Theme.border))
    }

    private var customRangeSheet: some View {
        CustomRangeSheet(start: vm.customStart, end: vm.customEnd) { start, end in
            vm.customStart = start
            vm.customEnd = end
            vm.preset = .custom
            vm.cps = nil
            vm.invalidateCpsAi()
            Task { await vm.loadCps() }
        }
    }

    private var cpsAiAnalysisSheet: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if !revealChannels {
                        Text("诊断内容可能包含渠道名称。显示后，看板也会同步显示渠道名。")
                        CpsNameToggle(revealed: $revealChannels)
                    } else if vm.loadingCpsAi {
                        VStack(spacing: 12) {
                            ProgressView()
                            Text("正在结合渠道结构、退款与客诉生成 AI 经营诊断…").font(.caption).foregroundStyle(Theme.textSecondary)
                        }
                        .frame(maxWidth: .infinity, minHeight: 200)
                    } else if let err = vm.errCpsAi {
                        EmptyHint(icon: "exclamationmark.triangle", text: err)
                    } else if let ai = vm.cpsAiDetail {
                        CardView(refined: true) {
                            VStack(alignment: .leading, spacing: 8) {
                                HStack {
                                    Text(ai.headline ?? "CPS 经营诊断（\(vm.preset.title)）").font(.headline.weight(.bold))
                                    Spacer()
                                    if let rl = ai.risk_level {
                                        BusinessRiskTag(level: rl)
                                    }
                                }
                                if let perf = ai.performance ?? ai.summary, !perf.isEmpty {
                                    Text(perf).font(.subheadline).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        }
                        if let diag = ai.diagnosis, !diag.isEmpty {
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 8) {
                                    SectionTitle(text: "问题诊断")
                                    ForEach(diag) { d in
                                        VStack(alignment: .leading, spacing: 2) {
                                            if let t = d.topic { Text(t).font(.caption.weight(.bold)).foregroundStyle(Theme.accent) }
                                            if let f = d.finding { Text(f).font(.subheadline) }
                                            if let imp = d.impact { Text("影响：\(imp)").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                        }
                                        if d.id != diag.last?.id { Divider() }
                                    }
                                }
                            }
                        }
                        if let chs = ai.channel_ranking, !chs.isEmpty {
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 8) {
                                    SectionTitle(text: "渠道评判")
                                    ForEach(chs) { c in
                                        VStack(alignment: .leading, spacing: 2) {
                                            HStack {
                                                Text(c.channel).font(.subheadline.weight(.bold))
                                                Spacer()
                                                if let cl = c.conclusion { StatusTag(cl, color: Theme.graphite) }
                                            }
                                            if let r = c.reason { Text(r).font(.caption).foregroundStyle(Theme.textSecondary) }
                                            if let a = c.action { Text("建议：\(a)").font(.caption2).foregroundStyle(Theme.up) }
                                        }
                                    }
                                }
                            }
                        }
                        if let prs = ai.product_ranking, !prs.isEmpty {
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 8) {
                                    SectionTitle(text: "产品观察")
                                    ForEach(prs) { p in
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text("\(p.product) · \(p.conclusion ?? "")").font(.subheadline.weight(.semibold))
                                            if let r = p.reason { Text(r).font(.caption).foregroundStyle(Theme.textSecondary) }
                                            if let a = p.action { Text("动作：\(a)").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                        }
                                    }
                                }
                            }
                        }
                        if let acts = ai.next_period_actions, !acts.isEmpty {
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 8) {
                                    SectionTitle(text: "下周期动作建议")
                                    ForEach(acts) { a in
                                        VStack(alignment: .leading, spacing: 3) {
                                            HStack(spacing: 6) {
                                                if let p = a.priority { StatusTag(p, color: Theme.accent) }
                                                if let o = a.owner { Text(o).font(.caption2).foregroundStyle(Theme.textTertiary) }
                                            }
                                            Text(a.action).font(.subheadline)
                                            if let m = a.check_metric { Text("验收指标：\(m)").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                        }
                                    }
                                }
                            }
                        }
                        if let qs = ai.meeting_questions, !qs.isEmpty {
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 6) {
                                    SectionTitle(text: "周会建议追问")
                                    ForEach(qs, id: \.self) { q in
                                        Text("· \(q)").font(.caption).foregroundStyle(Theme.textSecondary)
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
            .navigationTitle("CPS AI 经营诊断")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { showCpsAiSheet = false } }
                ToolbarItem(placement: .primaryAction) { Button("重新生成") { Task { await vm.runCpsAiAnalysis() } }.disabled(vm.loadingCpsAi) }
            }
        }
        .formSheet()
        .refinedSurface()
    }
}

// MARK: - 自适应换行的 FlowLayout

struct FlowLayout: SwiftUI.Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxW = proposal.width ?? .infinity
        var x: CGFloat = 0
        var y: CGFloat = 0
        var lineH: CGFloat = 0
        var usedW: CGFloat = 0

        for sub in subviews {
            let sz = sub.sizeThatFits(.unspecified)
            if x > 0 && x + sz.width > maxW {
                x = 0
                y += lineH + spacing
                lineH = 0
            }
            usedW = max(usedW, x + sz.width)
            x += sz.width + spacing
            lineH = max(lineH, sz.height)
        }
        // 避免宿主按屏幕像素取整后少半个点，布局阶段意外多换一行。
        return CGSize(width: min(maxW, ceil(usedW)), height: y + lineH)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        var y = bounds.minY
        var lineH: CGFloat = 0

        for sub in subviews {
            let sz = sub.sizeThatFits(.unspecified)
            if x > bounds.minX && x + sz.width > bounds.maxX + 0.5 {
                x = bounds.minX
                y += lineH + spacing
                lineH = 0
            }
            sub.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(sz))
            x += sz.width + spacing
            lineH = max(lineH, sz.height)
        }
    }
}

struct FlowTags: View {
    let tags: [String]
    var color: Color = Theme.primary
    var body: some View {
        FlowLayout(spacing: 6) {
            ForEach(tags, id: \.self) { tag in
                Text(tag)
                    .font(.caption)
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(color.opacity(0.12))
                    .foregroundStyle(color)
                    .clipShape(Capsule())
            }
        }
    }
}

struct CustomRangeSheet: View {
    @State var start: Date
    @State var end: Date
    let apply: (Date, Date) -> Void
    @Environment(\.dismiss) private var dismiss

    static func ordered(_ start: Date, _ end: Date) -> (start: Date, end: Date) {
        let calendar = CpsDatePreset.beijingCalendar
        return (calendar.startOfDay(for: min(start, end)), calendar.startOfDay(for: max(start, end)))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("自定义 CPS 统计区间") {
                    DatePicker("开始日期", selection: $start, in: ...Date(), displayedComponents: .date)
                    DatePicker("结束日期", selection: $end, in: ...Date(), displayedComponents: .date)
                    if CpsDatePreset.beijingCalendar.compare(start, to: end, toGranularity: .day) == .orderedDescending {
                        Text("开始日期晚于结束日期，应用时将自动交换。").font(.footnote)
                    }
                }
            }
            .environment(\.timeZone, CpsDatePreset.beijingCalendar.timeZone)
            .navigationTitle("自定义日期")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("应用") {
                        let ordered = Self.ordered(start, end)
                        apply(ordered.start, ordered.end)
                        dismiss()
                    }
                }
            }
        }
        .formSheet().refinedSurface()
    }
}

struct CpsNameToggle: View {
    @Binding var revealed: Bool

    static func label(_ name: String?, id: Int?, revealed: Bool) -> String {
        if revealed, let name, !name.isEmpty { return name }
        return id.map { "渠道 #\($0)" } ?? "渠道未标注"
    }

    var body: some View {
        Button { revealed.toggle() } label: {
            Label(revealed ? "隐藏渠道名" : "显示渠道名", systemImage: revealed ? "eye.slash" : "eye")
                .font(.subheadline.weight(.medium))
                .frame(minHeight: 44)
        }
        .buttonStyle(.borderless)
        .accessibilityIdentifier("cps.channelVisibility")
    }
}
