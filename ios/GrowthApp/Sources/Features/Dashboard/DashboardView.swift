import SwiftUI
import Charts

// ============================================================================
// 经营主控台（对齐 Web v1.111.5 ManagementDashboard + 三档自适应 Bento）
// ----------------------------------------------------------------------------
// · 顶栏：全局搜索 + 站内通知（未读角标）+ 今日更新队列 + 整体业务预测
// · 期间选择：年份 + 全年 / Q1–Q4 + 快捷「回当期」
// · 部门经营双核心卡：GMV & 利润，带时间进度刻度线 + 精准超前/落后文案 + 部门构成标签
// · CPS 业务简报区：渠道/产品多选筛选 + 实收单量/签约GMV/实收金额 + 每日签约GMV断线趋势图 + 昨日明细
// · 下半区双栏 Bento：左「全部项目」（搜索 + 交付/运营筛选），右「日实收热力日历」（金额/日环比）
// · 运营脉搏区：风险/待收口/久未更新状态条 + 经营预测速览 + 项目状态分布 + 本周关注 + 今日动态
// ============================================================================

@MainActor
@Observable
final class DashboardVM {
    var data: DashboardData?
    var pulse: ProactivePulseData?
    var pulseRefreshing = false
    var pulseError: String?
    var badge: BadgeSummary?
    var forecast: DashForecast?
    var projects: [Project] = []
    var cps: CpsDashboard?
    let dictionaries = CpsDictionaries()

    var selectedChannelIds: Set<Int> = []
    var selectedProductIds: Set<Int> = []

    var loading = false
    var cpsLoading = false
    var projectsLoading = false
    var error: String?
    var cpsError: String?

    var period = ReportingPeriod.current()
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var cpsGeneration = 0
    @ObservationIgnored private var pulseGeneration = 0

    var hasActiveCpsFilters: Bool { !selectedChannelIds.isEmpty || !selectedProductIds.isEmpty }

    func load(allowCps: Bool, allowProjects: Bool) async {
        generation += 1
        let request = generation
        let requested = period
        loading = (data == nil)
        error = nil

        cpsGeneration += 1
        pulseGeneration += 1
        let cpsRequest = cpsGeneration
        let pulseRequest = pulseGeneration
        pulseRefreshing = false
        pulseError = nil
        projectsLoading = allowProjects && projects.isEmpty
        if !allowProjects { projects = [] }
        if !allowCps { cps = nil; cpsError = nil; cpsLoading = false }
        defer {
            if request == generation { loading = false; projectsLoading = false }
        }

        async let cpsTask: Void = loadPeriodCps(allowed: allowCps, request: cpsRequest, dashboard: request)
        async let pulseTask = try? API.proactivePulse()
        async let badgeTask = try? API.badge()
        async let fcTask = try? API.dashboardForecast(.neutral)
        async let projTask: [Project]? = allowProjects ? (try? await API.projects(period: requested, sort: "priority")) : nil
        do {
            let value = try await API.dashboard(period: requested)
            guard request == generation, !Task.isCancelled else { return }
            data = value
            loading = false
        } catch let err {
            guard request == generation else { return }
            if err.invalidatesVisibleData {
                cpsGeneration += 1
                pulseGeneration += 1
                data = nil; pulse = nil; badge = nil; forecast = nil; projects = []
                cps = nil; cpsLoading = false
            }
            error = err.userFacingMessage
            loading = false
            if err.invalidatesVisibleData { return }
        }

        let projectResult = await projTask
        guard request == generation, !Task.isCancelled else { return }
        if let projectResult { projects = projectResult }
        projectsLoading = false
        let (pulseResult, badgeResult, forecastResult) = await (pulseTask, badgeTask, fcTask)
        guard request == generation, !Task.isCancelled else { return }
        if pulseRequest == pulseGeneration { pulse = pulseResult }
        badge = badgeResult
        forecast = forecastResult
        await cpsTask
    }

    private func loadPeriodCps(allowed: Bool, request: Int, dashboard: Int) async {
        guard allowed, dashboard == generation else { return }
        async let metrics: Void = loadCps(request: request)
        await dictionaries.loadDicts()
        await metrics
    }

    func loadCps() async {
        cpsGeneration += 1
        await loadCps(request: cpsGeneration)
    }

    private func loadCps(request req: Int) async {
        guard req == cpsGeneration else { return }
        defer { if req == cpsGeneration { cpsLoading = false } }
        let range = HeatmapLogic.periodRange(for: period)
        let cutoff = CpsDashboard.beijingYesterday()
        if range.start > cutoff {
            cps = nil; cpsError = nil; cpsLoading = false
            return
        }
        let endDate = range.end < cutoff ? range.end : cutoff
        cpsLoading = (cps == nil)
        cpsError = nil
        do {
            let val = try await API.cpsDashboard(
                startDate: range.start,
                endDate: endDate,
                channelIds: Array(selectedChannelIds).sorted(),
                productIds: Array(selectedProductIds).sorted()
            )
            guard req == cpsGeneration, !Task.isCancelled else { return }
            cps = val
        } catch let err {
            guard req == cpsGeneration else { return }
            if err.invalidatesVisibleData { cps = nil }
            cpsError = err.userFacingMessage
        }
    }

    func select(_ next: ReportingPeriod, allowCps: Bool, allowProjects: Bool) async {
        guard next != period else { return }
        period = next
        projects = []
        data = nil
        pulse = nil
        forecast = nil
        badge = nil
        cpsGeneration += 1
        cps = nil
        cpsError = nil
        cpsLoading = allowCps
        await load(allowCps: allowCps, allowProjects: allowProjects)
    }

    func refreshPulse() async {
        pulseGeneration += 1
        let request = pulseGeneration
        pulseRefreshing = true
        pulseError = nil
        defer { if request == pulseGeneration { pulseRefreshing = false } }
        do {
            let result = try await API.proactivePulse(refresh: true)
            guard request == pulseGeneration, !Task.isCancelled else { return }
            pulse = result
        } catch {
            guard request == pulseGeneration else { return }
            if error.invalidatesVisibleData { pulse = nil }
            pulseError = error.userFacingMessage
        }
    }

    func applyCpsFilters(channels: Set<Int>, products: Set<Int>) async {
        cps = nil
        selectedChannelIds = channels
        selectedProductIds = products
        await loadCps()
    }
}

struct DashboardView: View {
    @Environment(SessionManager.self) private var session: SessionManager?
    @Environment(\.ability) private var ability
    @Environment(AppRouter.self) private var router
    @Environment(\.adaptiveTier) private var tier
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var vm: DashboardVM
    private let autoRefresh: Bool
    private let openChat: (() -> Void)?

    init(vm: DashboardVM? = nil, autoRefresh: Bool = true, selectedCpsDate: String = "", openChat: (() -> Void)? = nil) {
        self.openChat = openChat
        _selectedCpsDate = State(initialValue: selectedCpsDate)
        _vm = State(initialValue: vm ?? DashboardVM())
        self.autoRefresh = autoRefresh
    }

    @State private var detail: DashDetail?
    @State private var showForecast = false
    @State private var badgeTick = 0
    @State private var showToday = false
    @State private var showSearch = false
    @State private var showNotifications = false
    @State private var showCpsFilter = false
    @State private var showMethodNote = false
    @State private var expandYesterday = false
    @State private var projectSearch = ""
    @State private var projectModeFilter = "all"
    @State private var selectedCpsDate = ""
    @State private var expandAllProjects = false
    @State private var quickUpdateProject: Project?

    private var allowCps: Bool { ability.can(.cpsRead) }
    private var allowProjects: Bool { ability.can(.projectRead) }
    private var allowCpsWarRoom: Bool { ability.canAccessCpsWarRoom }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    periodHeader.padding(.horizontal, 16).padding(.top, 8).contentColumn()

                    LoadStateView(
                        isLoading: vm.loading,
                        error: vm.error,
                        retry: { Task { await vm.load(allowCps: allowCps, allowProjects: allowProjects) } },
                        hasContent: vm.data != nil
                    ) {
                        if let d = vm.data {
                            VStack(spacing: 16) {
                                dataBasisLine(d)
                                if let pulse = vm.pulse {
                                    HomeOperatingPulseView(
                                        pulse: pulse,
                                        projects: vm.projects,
                                        onOpenUrl: { url in router.open(url) },
                                        onRefresh: { Task { await vm.refreshPulse() } },
                                        onQuickUpdate: ability.can(.projectQuickUpdate) ? { pid in
                                            if let found = vm.projects.first(where: { $0.id == pid }) {
                                                quickUpdateProject = found
                                            } else {
                                                router.open(.project(id: pid))
                                            }
                                        } : nil,
                                        refreshing: vm.pulseRefreshing,
                                        refreshError: vm.pulseError
                                    )
                                }
                                if d.has_period_data == false {
                                    EmptyHint(icon: "calendar.badge.exclamationmark", text: "\(vm.period.label) 暂无部门指标记录")
                                }
                                if let cards = d.kpi_cards {
                                    departmentExecutiveSection(cards, data: d)
                                }
                                if let b = vm.badge {
                                    badgeStrip(b)
                                }
                                if allowCps {
                                    cpsBriefSection
                                }
                                // 按本地可用列宽排布项目与热力图。
                                AdaptiveTwoColumn(minTier: .duoExpanded, spacing: 16, leadingRatio: 0.43) {
                                    if allowProjects { allProjectsSection }
                                } trailing: {
                                    if allowCps { heatmapCardSection }
                                }

                                // 经营预测速览 + 重点业务指标 + 状态分布
                                AdaptiveTwoColumn(minTier: .duoExpanded, spacing: 16) {
                                    VStack(spacing: 16) {
                                        if let inds = vm.forecast?.indicators, !inds.isEmpty {
                                            ForecastGlanceCard(indicators: inds, onTap: { showForecast = true })
                                        }
                                        if let cards = d.kpi_cards, let biz = cards.business_cards, !biz.isEmpty {
                                            businessSection(biz, timeProgress: d.time_progress)
                                        }
                                    }
                                } trailing: {
                                    VStack(spacing: 16) {
                                        if let dist = d.project_status_distribution, !dist.isEmpty {
                                            statusSection(dist)
                                        }
                                        if let focus = d.week_focus, !focus.isEmpty {
                                            weekFocus(focus)
                                        }
                                    }
                                }

                                AdaptiveTwoColumn(minTier: .duoExpanded, spacing: 16) {
                                    if let changes = d.today_changes, !changes.isEmpty {
                                        todayChanges(changes)
                                    }
                                } trailing: {
                                    if let due = d.due_soon_projects, !due.isEmpty {
                                        dueSoon(due)
                                    }
                                }

                                Color.clear.frame(height: 84)
                            }
                            .padding(.horizontal, 16)
                            .padding(.bottom, 16)
                            .contentColumn()
                        }
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.bgLayout)
            .navigationTitle(session?.user?.isSuperAdmin == true ? "经营主控台" : "我的工作台")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if ability.can(.aiUse), let openChat {
                        Button(action: openChat) { Label("AI 副驾", systemImage: "sparkles") }
                            .accessibilityIdentifier("dashboard.ai")
                    }
                    Gated([.searchUse]) {
                        Button { showSearch = true } label: {
                            Image(systemName: "magnifyingglass")
                        }
                        .accessibilityLabel("全局搜索")
                    }
                    Button { showNotifications = true } label: {
                        ZStack(alignment: .topTrailing) {
                            Image(systemName: "bell")
                            if router.unreadNotifications > 0 {
                                Circle()
                                    .fill(Theme.accent)
                                    .frame(width: 7, height: 7)
                                    .offset(x: 3, y: -2)
                            }
                        }
                    }
                    .accessibilityLabel(router.unreadNotifications > 0 ? "通知中心，\(router.unreadNotifications) 条未读" : "通知中心")
                    Menu {
                        if allowProjects {
                            Button { showToday = true } label: { Label("今日更新队列", systemImage: "checklist") }
                        }
                        Button { showForecast = true } label: {
                            Label("整体业务预测", systemImage: "chart.line.uptrend.xyaxis")
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                    }
                    .accessibilityLabel("更多工作台操作")
                }
            }
            .onChange(of: vm.period) { selectedCpsDate = ""; expandYesterday = false; quickUpdateProject = nil }
            .refreshable {
                await vm.load(allowCps: allowCps, allowProjects: allowProjects)
                await router.refreshUnreadCount()
            }
            .task {
                guard autoRefresh else { return }
                router.activePage = "dashboard"
                if vm.data == nil {
                    await vm.load(allowCps: allowCps, allowProjects: allowProjects)
                }
                await router.refreshUnreadCount()
            }
            .onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in
                detail = nil; showToday = false; showSearch = false; showForecast = false; showMethodNote = false
                showNotifications = false; showCpsFilter = false; quickUpdateProject = nil
            }
            .sheet(item: $detail) { kind in
                DashDetailSheet(kind: kind, quarter: vm.period.isYear ? nil : vm.period.quarter, year: vm.period.year).formSheet()
            }
            .sheet(isPresented: $showToday) { NavigationStack { TodayView(showsClose: true) }.pageSheet() }
            .sheet(isPresented: $showSearch) { GlobalSearchView().formSheet() }
            .sheet(isPresented: $showNotifications) {
                NavigationStack {
                    NotificationInboxView()
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button("关闭") { showNotifications = false }
                            }
                        }
                }
                .formSheet()
                .onDisappear { Task { await router.refreshUnreadCount() } }
            }
            .sheet(isPresented: $showCpsFilter) {
                CpsDimensionFilterSheet(
                    dictionaries: vm.dictionaries,
                    selectedChannels: vm.selectedChannelIds,
                    selectedProducts: vm.selectedProductIds
                ) { ch, pr in
                    Task { await vm.applyCpsFilters(channels: ch, products: pr) }
                }
            }
            .sheet(item: $quickUpdateProject) { p in
                QuickUpdateSheet(projects: [p]) { _ in
                    await vm.load(allowCps: allowCps, allowProjects: allowProjects)
                }
            }
            .navigationDestination(isPresented: $showForecast) { DashboardForecastView() }
        }
        .refinedSurface()
    }

    // MARK: - 期间选择器

    private var periodHeader: some View {
        ReportingPeriodBar(period: vm.period, offersReset: true) { next in
            Task { await vm.select(next, allowCps: allowCps, allowProjects: allowProjects) }
        }
    }

    private func dataBasisLine(_ d: DashboardData) -> some View {
        AdaptiveRow(spacing: 6) {
            Text(vm.period.isYear ? vm.period.label + "累计简报" : vm.period.label + " 经营简报")
                .font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
            Text("· 金额单位：万元").font(.caption2).foregroundStyle(Theme.textTertiary)
            if d.is_historical == true { StatusTag("历史归档", color: Theme.mute) }
            Spacer()
            if let asOf = d.data_as_of {
                Text("更新 \(Self.shortTime(asOf))").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
            }
        }
    }

    // MARK: - 部门经营双核心卡（GMV + 利润，含时间进度线与构成分解）

    private func departmentExecutiveSection(_ c: KpiCards, data: DashboardData) -> some View {
        let gmvDepts = (c.dept_cards ?? []).filter { $0.gmv_in_total == true }
        let profitDepts = (c.dept_cards ?? []).filter { $0.hasProfit }

        return CardView(refined: true) {
            VStack(alignment: .leading, spacing: 14) {
                SectionTitle(text: "部门经营", action: { showForecast = true }, actionLabel: "整体预测")
                AdaptiveTwoColumn(minTier: .duoExpanded, spacing: 16) {
                    ExecutiveMetricCard(
                        title: "部门 GMV",
                        unit: "万元",
                        value: data.has_period_data == false ? nil : c.total_gmv_actual,
                        target: c.total_gmv_target,
                        rate: c.total_gmv_rate,
                        timeProgress: data.time_progress,
                        chips: gmvDepts.map { ($0.dept_name, Fmt.decimal(data.has_period_data == false ? nil : $0.gmv_actual)) },
                        footnote: gmvDepts.isEmpty ? nil : "构成分解，不重复相加"
                    )
                } trailing: {
                    ExecutiveMetricCard(
                        title: "部门利润",
                        unit: "万元",
                        value: c.hasProfit ? c.total_profit_actual : nil,
                        target: c.hasProfit ? c.total_profit_target : nil,
                        rate: c.hasProfit ? c.total_profit_rate : nil,
                        timeProgress: data.time_progress,
                        chips: profitDepts.map { ($0.dept_name, Fmt.decimal($0.profit_actual)) },
                        footnote: profitDepts.isEmpty ? "独立录入口径，未提供部门利润分解" : "独立录入口径，非对账"
                    )
                }
            }
        }
    }

    // MARK: - CPS 业务简报区（签约 GMV + 实收 + 昨日明细 + 筛选）

    private var cpsBriefSection: some View {
        let range = HeatmapLogic.periodRange(for: vm.period)
        let cutoff = vm.cps?.cutoffDate ?? CpsDashboard.beijingYesterday()
        let futurePeriod = range.start > cutoff
        let inRange = cutoff >= range.start && cutoff <= range.end
        let showYesterday = !futurePeriod && (inRange || expandYesterday)
        let trend = vm.cps?.trend ?? []
        let hasTrend = trend.lazy.filter {
            $0.recorded_rows != 0 && $0.signingGmv?.isFinite == true && ($0.date?.count ?? 0) >= 10
        }.prefix(2).count == 2

        return CardView(refined: true, padding: 12) {
            VStack(alignment: .leading, spacing: 10) {
                HomeCpsHeader(
                    filtered: vm.hasActiveCpsFilters, allowWarRoom: allowCpsWarRoom,
                    clear: { Task { await vm.applyCpsFilters(channels: [], products: []) } },
                    filter: { showCpsFilter = true },
                    openWarRoom: { router.open(.cps(tab: "war-room")) }
                )

                if let err = vm.cpsError {
                    StaleDataBanner(message: err, retry: { Task { await vm.loadCps() } })
                }

                if vm.cpsLoading && vm.cps == nil {
                    SkeletonView(lines: 3, showsHeader: false)
                } else {
                    Text("\(vm.period.label) · \(vm.selectedChannelIds.isEmpty ? "全部授权渠道" : "\(vm.selectedChannelIds.count) 个渠道") · \(vm.selectedProductIds.isEmpty ? "全部授权产品" : "\(vm.selectedProductIds.count) 个产品")")
                        .font(.caption).foregroundStyle(Theme.textSecondary)
                    HomeCpsTotals(period: vm.cps?.period)
                    if hasTrend && showYesterday && vm.cps?.daily?.hasRecordedRows == true {
                        AdaptiveTwoColumn(spacing: 12, leadingRatio: 0.54) {
                            HomeCpsTrendChart(rows: trend, selectedDate: $selectedCpsDate)
                        } trailing: {
                            yesterdayDetails(cutoff: cutoff, inRange: inRange, columns: 2)
                        }
                    } else {
                        if hasTrend {
                            HomeCpsTrendChart(rows: trend, selectedDate: $selectedCpsDate)
                        }
                        if showYesterday {
                            yesterdayDetails(cutoff: cutoff, inRange: inRange, columns: tier.isExpanded ? 4 : 2)
                        } else if futurePeriod {
                            Text("所选期间尚未开始，暂无昨日明细。")
                                .font(.caption).foregroundStyle(Theme.textSecondary)
                        } else {
                            Button("昨日 \(cutoff) 在本期外 · 查看明细") { expandYesterday = true }
                                .font(.footnote.weight(.semibold)).foregroundStyle(Theme.accent)
                        }
                    }
                    DisclosureGroup("签约 GMV 与实收口径", isExpanded: $showMethodNote) {
                        Text("签约 GMV = 新签金额 + 续费金额，独立于实收金额，不参与部门 GMV 总计。实收单量 = 新签 + 续费 − 售后退款。未录入日不按 0 汇总，未授权金额显示「—」。")
                            .padding(.top, 4)
                    }
                    .font(.caption).foregroundStyle(Theme.textSecondary)
                }
            }
        }
    }

    private func yesterdayDetails(cutoff: String, inRange: Bool, columns: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Text("昨日明细").font(.subheadline.weight(.bold))
                Text(cutoff).font(.caption).foregroundStyle(Theme.textSecondary).monospacedDigit()
                Spacer(minLength: 0)
                if !inRange { Button("收起") { expandYesterday = false }.font(.caption) }
            }
            if let yesterday = vm.cps?.daily, yesterday.hasRecordedRows {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: columns), spacing: 8) {
                    yesterdayCell("新签单量", Fmt.integer(yesterday.new_sign), "笔")
                    yesterdayCell("续费单量", Fmt.integer(yesterday.renewal), "笔")
                    yesterdayCell("新签金额", Fmt.wanFromYuan(yesterday.new_sign_amount), "万元")
                    yesterdayCell("续费金额", Fmt.wanFromYuan(yesterday.renewal_amount), "万元")
                }
                Text("售后退款 −\(yesterday.after_sale_refund) 笔 · 随筛选联动")
                    .font(.caption).foregroundStyle(Theme.textSecondary)
            } else {
                Text("昨日尚未录入，不按 0 展示。").font(.caption).foregroundStyle(Theme.textSecondary)
            }
        }
        .padding(10)
        .background(Theme.surface1)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
    }

    private func yesterdayCell(_ label: String, _ value: String, _ unit: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text("\(label) / \(unit)").font(.caption).foregroundStyle(Theme.textSecondary)
            Text(value).font(.headline.weight(.bold)).monospacedDigit().foregroundStyle(Theme.textPrimary)
                .contentTransition(reduceMotion ? .identity : .numericText())
                .animation(reduceMotion ? nil : Motion.quick, value: value)
        }
        .lineLimit(1).minimumScaleFactor(0.7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(8)
        .background(Theme.bgCard)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
    }

    // MARK: - 全部项目速览（支持搜索 + 模式筛选）

    private var filteredHomeProjects: [Project] {
        let q = projectSearch.trimmingCharacters(in: .whitespacesAndNewlines)
        return vm.projects.filter { p in
            let modeOk = projectModeFilter == "all"
                || (projectModeFilter == "continuous" && p.isContinuous)
                || (projectModeFilter == "delivery" && !p.isContinuous)
            if !modeOk { return false }
            if q.isEmpty { return true }
            return p.name.localizedCaseInsensitiveContains(q)
                || (p.owner_name ?? "").localizedCaseInsensitiveContains(q)
                || (p.type ?? "").localizedCaseInsensitiveContains(q)
        }
    }

    private var allProjectsSection: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "全部项目（\(filteredHomeProjects.count)）", action: { detail = .allProjects }, actionLabel: "全部")
                AdaptiveRow {
                    HStack(spacing: 6) {
                        Image(systemName: "magnifyingglass").font(.caption).foregroundStyle(Theme.textTertiary)
                        TextField("筛选项目 / 负责人", text: $projectSearch)
                            .font(.caption)
                            .textInputAutocapitalization(.never)
                    }
                    .padding(.horizontal, Theme.Spacing.control).touchTarget()
                    .background(Theme.surface1)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))

                    Menu {
                        Button("全部类型") { projectModeFilter = "all" }
                        Button("持续运营") { projectModeFilter = "continuous" }
                        Button("一次性交付") { projectModeFilter = "delivery" }
                    } label: {
                        Text(projectModeFilter == "all" ? "全部类型" : projectModeFilter == "continuous" ? "持续运营" : "一次性交付")
                            .font(.caption.weight(.medium))
                            .padding(.horizontal, Theme.Spacing.control).touchTarget()
                            .background(Theme.surface1)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                    }
                }

                if vm.projectsLoading {
                    SkeletonView(lines: 3, showsHeader: false)
                } else if filteredHomeProjects.isEmpty {
                    EmptyHint(icon: "folder", text: vm.projects.isEmpty ? "\(vm.period.label) 暂无项目" : "没有匹配的项目")
                } else {
                    let displayed = expandAllProjects ? filteredHomeProjects : Array(filteredHomeProjects.prefix(8))
                    VStack(spacing: 0) {
                        ForEach(Array(displayed.enumerated()), id: \.element.id) { idx, p in
                            HStack(alignment: .center, spacing: 8) {
                                NavigationLink {
                                    DashboardProjectDestination(project: p)
                                } label: {
                                    AdaptiveRow(spacing: 10) {
                                        Text(String(format: "%02d", idx + 1))
                                            .font(.caption2.monospacedDigit()).foregroundStyle(Theme.textTertiary)
                                        VStack(alignment: .leading, spacing: 3) {
                                            HStack(spacing: 5) {
                                                Text(p.name).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary).lineLimit(2)
                                                Text(p.isContinuous ? "运营" : "交付")
                                                    .font(.caption2.weight(.medium))
                                                    .padding(.horizontal, 5).padding(.vertical, 1)
                                                    .background(Theme.sunk).foregroundStyle(Theme.textSecondary)
                                                    .clipShape(RoundedRectangle(cornerRadius: 3))
                                            }
                                            Text("\(p.owner_name ?? "未指派") · \(p.progressText)")
                                                .font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(2)
                                        }
                                        Spacer(minLength: 4)
                                        StatusTag(p.displayStatus)
                                    }
                                    .padding(.vertical, 9)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)

                                if ability.can(.projectQuickUpdate) && p.status != "完成" {
                                    Button { quickUpdateProject = p } label: {
                                        Image(systemName: "square.and.pencil")
                                            .font(.caption).foregroundStyle(Theme.accent)
                                            .frame(width: 30, height: 30)
                                            .background(Theme.surface1)
                                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                                            .frame(minWidth: 44, minHeight: 44)
                                            .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("快速更新 \(p.name)")
                                }
                            }
                            if idx < displayed.count - 1 { Divider() }
                        }
                    }
                    if filteredHomeProjects.count > 8 {
                        Button {
                            withAnimation(reduceMotion ? nil : Motion.quick) { expandAllProjects.toggle() }
                        } label: {
                            Label(expandAllProjects ? "收起至前 8 项" : "展开全部 \(filteredHomeProjects.count) 个项目",
                                  systemImage: expandAllProjects ? "chevron.up" : "chevron.down")
                                .font(.footnote.weight(.semibold)).foregroundStyle(Theme.accent).touchTarget()
                        }
                    }
                }
            }
        }
    }

    // MARK: - 日实收热力图卡片

    private var heatmapCardSection: some View {
        let recorded = vm.cps?.period?.hasRecordedRows == true
        let totalWan = recorded ? Fmt.wanFromYuan(vm.cps?.period?.actual_amount) : "—"
        return CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                AdaptiveRow {
                    SectionTitle(text: "日实收热力图")
                    Text("合计 \(totalWan) 万元")
                        .font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary).monospacedDigit()
                }
                if vm.cps != nil || HeatmapLogic.periodRange(for: vm.period).start > CpsDashboard.beijingYesterday() {
                    HomeHeatmapView(
                        period: vm.period,
                        rows: vm.cps?.trend ?? [],
                        cutoff: vm.cps?.cutoffDate ?? CpsDashboard.beijingYesterday(),
                        externalSelectedDate: $selectedCpsDate
                    ) { nextPeriod in
                        Task { await vm.select(nextPeriod, allowCps: allowCps, allowProjects: allowProjects) }
                    }
                } else if vm.cpsLoading {
                    SkeletonView(lines: 3, showsHeader: false)
                } else {
                    Text(vm.cpsError ?? "暂时无法获取日实收数据")
                        .font(.caption).foregroundStyle(Theme.feedbackError)
                    Button("重试") { Task { await vm.loadCps() } }
                        .buttonStyle(.bordered).tint(Theme.accent)
                }
            }
        }
    }

    // MARK: - 运营脉搏与次级区

    private func badgeStrip(_ b: BadgeSummary) -> some View {
        AdaptiveRow(spacing: 6) {
            Button { badgeTick += 1; detail = .risks } label: { badgePill("高风险", b.highRiskCount ?? 0, Theme.danger, "flame.fill") }.pressable()
            Button { badgeTick += 1; detail = .dueSoon } label: { badgePill("待收口", b.urgentCount ?? b.unclosedCount ?? 0, Theme.warning, "tray.fill") }.pressable()
            Button { badgeTick += 1; showToday = true } label: { badgePill("久未更新", b.staleCount ?? 0, Theme.textSecondary, "moon.zzz.fill") }.pressable()
        }
        .sensoryFeedback(.impact(weight: .light), trigger: badgeTick)
    }

    private func badgePill(_ label: String, _ n: Int, _ color: Color, _ icon: String) -> some View {
        HStack(spacing: 4) {
            if n > 0 && color == Theme.danger {
                PulseDot(color: color, size: 6)
            } else {
                Image(systemName: icon).font(.caption).foregroundStyle(color)
            }
            Text(label).font(.caption.weight(.medium)).foregroundStyle(Theme.textSecondary)
            Spacer(minLength: 1)
            SettleNumberText(value: Double(n), format: { "\(Int($0))" }, font: .subheadline.weight(.bold), color: color)
        }
        .padding(.horizontal, 7).frame(maxWidth: .infinity, minHeight: Theme.Spacing.touch)
        .background(Theme.bgCard)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
        .overlay(RoundedRectangle(cornerRadius: Theme.radius).strokeBorder(Theme.border))
    }

    private func businessSection(_ cards: [BusinessCard], timeProgress: Double) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(text: "重点业务指标")
                ForEach(cards) { b in
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Text(b.title).font(.subheadline.weight(.semibold))
                                if b.isReference { StatusTag("参考", color: Theme.mute) }
                            }
                            Text("目标 \(Fmt.decimal(b.target, digits: 0)) \(b.unitText) · 实际 \(Fmt.decimal(b.actual, digits: 0)) \(b.unitText)")
                                .font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                        }
                        Spacer()
                        VStack(alignment: .trailing, spacing: 2) {
                            if let rate = b.rate, !b.isReference {
                                Text(Fmt.pct(rate)).font(.headline.weight(.bold)).monospacedDigit()
                                    .foregroundStyle(Theme.rateTextColor(rate, timeProgress: timeProgress))
                                Text("完成率").font(.caption2).foregroundStyle(Theme.textTertiary)
                            } else {
                                Text(Fmt.decimal(b.actual, digits: 0)).font(.headline.weight(.bold)).monospacedDigit()
                                Text(b.unitText).font(.caption2).foregroundStyle(Theme.textTertiary)
                            }
                        }
                    }
                    if b.id != cards.last?.id { Divider() }
                }
            }
        }
    }

    private func statusSection(_ dist: [StatusCount]) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(text: "项目状态分布", action: { detail = .allProjects })
                Chart(dist) { item in
                    BarMark(x: .value("数量", item.count), y: .value("状态", item.status))
                        .foregroundStyle(Theme.statusColor(item.status))
                        .cornerRadius(3)
                        .annotation(position: .trailing) {
                            Text("\(item.count)").font(.caption2.weight(.semibold)).foregroundStyle(Theme.textSecondary).monospacedDigit()
                        }
                }
                .frame(height: max(108, CGFloat(dist.count) * 34))
                .chartXAxis(.hidden)
            }
        }
    }

    private func weekFocus(_ items: [WeekFocusItem]) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "本周关注")
                ForEach(items) { item in
                    HStack(alignment: .top, spacing: 10) {
                        Circle().fill(focusColor(item.type)).frame(width: 7, height: 7).padding(.top, 6)
                        Text(item.text ?? "").font(.subheadline).foregroundStyle(Theme.textPrimary)
                        Spacer()
                    }
                }
            }
        }
    }

    private func todayChanges(_ changes: [TodayChange]) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "今日动态")
                ForEach(Array(changes.prefix(8).enumerated()), id: \.element.id) { idx, c in
                    HStack(spacing: 8) {
                        Circle().fill(Theme.graphite.opacity(0.6)).frame(width: 6, height: 6)
                        Text(c.operator_name ?? "成员").font(.caption.weight(.semibold))
                        Text("\(actionLabel(c.action)) \(tableLabel(c.table_name))").font(.caption).foregroundStyle(Theme.textSecondary)
                        Spacer()
                    }
                    .ledgerEnter(idx)
                }
            }
        }
    }

    private func dueSoon(_ ps: [ProjectBrief]) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "即将到期", action: { detail = .dueSoon })
                ForEach(ps.prefix(6)) { p in
                    HStack {
                        Circle().fill(Theme.statusColor(p.status)).frame(width: 7, height: 7)
                        Text(p.name ?? "—").font(.subheadline).lineLimit(1)
                        Spacer()
                        if let d = p.days_until {
                            Text(d < 0 ? "逾期\(-d)天" : "剩\(d)天").font(.caption.weight(.semibold)).monospacedDigit()
                                .foregroundStyle(d < 0 ? Theme.danger : Theme.downSoftText)
                        }
                    }
                }
            }
        }
    }

    private static let isoFracFmt: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f
    }()
    private static let isoFmt = ISO8601DateFormatter()
    private static let shortTimeFmt: DateFormatter = {
        let out = DateFormatter(); out.locale = Locale(identifier: "zh_CN"); out.dateFormat = "M/d HH:mm"; return out
    }()

    private static func shortTime(_ iso: String) -> String {
        guard let date = isoFracFmt.date(from: iso) ?? isoFmt.date(from: iso) else { return String(iso.prefix(16)) }
        return shortTimeFmt.string(from: date)
    }

    private func focusColor(_ t: String?) -> Color {
        switch t {
        case "due_soon": return Theme.warning
        case "deviation": return Theme.danger
        case "stale": return Theme.textSecondary
        default: return Theme.accent
        }
    }
    private func actionLabel(_ a: String?) -> String {
        switch a { case "create": return "新增了"; case "update": return "更新了"; case "delete": return "删除了"; default: return "操作了" }
    }
    private func tableLabel(_ t: String?) -> String {
        switch t {
        case "projects": return "项目"; case "kpis": return "指标"; case "achievements": return "成果"
        case "monthly_tasks": return "月度任务"; case "action_items": return "动作项"; case "risk_register": return "风险"
        default: return t ?? "" }
    }
}

// MARK: - 部门经营核心指标卡（时间进度线 + 构成分解）

struct ExecutiveMetricCard: View {
    let title: String
    let unit: String
    let value: Double?
    let target: Double?
    let rate: Double?
    let timeProgress: Double
    let chips: [(String, String)]
    let footnote: String?

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var filled = false

    private var completion: Double? {
        guard let value, let target, target > 0 else { return nil }
        return rate ?? (value / target) * 100.0
    }
    private var achieved: Bool { (completion ?? 0) >= 100 }
    private var paceColor: Color {
        guard let completion else { return Theme.textTertiary }
        if achieved { return Theme.up }
        return Theme.rateTextColor(completion, timeProgress: timeProgress > 0 ? timeProgress : nil)
    }
    private var paceText: String {
        guard let completion else { return "本视角无此指标" }
        if achieved { return "目标已达成" }
        guard timeProgress > 0 else { return "时间进度未提供" }
        let gap = completion - timeProgress
        if abs(gap) < 0.05 { return "与时间进度持平" }
        if gap > 0 { return "领先时间进度 \(Fmt.decimal(gap)) 个百分点" }
        if gap >= -5 { return "接近时间进度（差 \(Fmt.decimal(abs(gap))) 个百分点）" }
        return "落后时间进度 \(Fmt.decimal(abs(gap))) 个百分点"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                Text("/ \(unit)").font(.caption2).foregroundStyle(Theme.textTertiary)
                Spacer()
                if let completion {
                    Text("达成 \(Fmt.decimal(completion))%")
                        .font(.caption.weight(.bold)).monospacedDigit()
                        .foregroundStyle(paceColor)
                }
            }
            if let value {
                SettleNumberText(
                    value: value,
                    format: { Fmt.decimal($0) },
                    font: .system(size: 32, weight: .bold, design: .rounded),
                    color: Theme.textPrimary
                )
            } else {
                Text("—").font(.system(size: 32, weight: .bold, design: .rounded)).foregroundStyle(Theme.textTertiary)
            }

            HStack {
                Text("目标 \(Fmt.decimal(target)) \(unit)").font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                if let val = value, let tgt = target, tgt > 0, val < tgt {
                    Text("· 差额 \(Fmt.decimal(tgt - val))").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                }
                Spacer()
                if timeProgress > 0 {
                    Text("时间 \(Fmt.decimal(timeProgress))%").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                }
            }

            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Rectangle().fill(Theme.border).frame(height: 5)
                    if let completion {
                        let fill = achieved ? Theme.up : Theme.rateColor(completion, timeProgress: timeProgress > 0 ? timeProgress : nil)
                        Rectangle().fill(fill)
                            .frame(width: geo.size.width, height: 5)
                            .scaleEffect(x: filled ? max(0, min(completion, 100)) / 100 : 0, y: 1, anchor: .leading)
                    }
                    if timeProgress > 0 {
                        Rectangle().fill(Theme.textPrimary)
                            .frame(width: 1.5, height: 11)
                            .offset(x: max(0, min(geo.size.width - 1.5, geo.size.width * min(timeProgress, 100) / 100)))
                    }
                }
            }
            .frame(height: 11)

            Text(paceText).font(.caption2.weight(.medium)).foregroundStyle(paceColor)

            if !chips.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Array(chips.enumerated()), id: \.offset) { idx, pair in
                            HStack(spacing: 4) {
                                Rectangle().fill(idx == 0 ? Theme.graphite : Theme.mute).frame(width: 6, height: 6)
                                Text("\(pair.0) \(pair.1)").font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                            }
                        }
                    }
                }
            }
            if let footnote {
                Text(footnote).font(.caption2).foregroundStyle(Theme.textTertiary)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Theme.surface1)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall, style: .continuous).strokeBorder(Theme.border))
        .onAppear {
            if reduceMotion { filled = true }
            else { withAnimation(Motion.settle.delay(0.06)) { filled = true } }
        }
        .onChange(of: reduceMotion) { _, on in
            if on { Motion.withoutAnimation { filled = true } }
        }
    }
}

struct HomeCpsTotals: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let period: CpsMetrics?
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.adaptiveTier) private var tier

    var body: some View {
        let value = period?.hasRecordedRows == true ? period : nil
        let fullRow = tier.isExpanded && !size.isAccessibilitySize
        let columns = size.isAccessibilitySize ? 1 : (fullRow ? 5 : 3)
        VStack(alignment: .leading, spacing: 6) {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: columns), spacing: 8) {
                metric("实收单量 / 笔", value.map { Fmt.integer($0.actual_count) } ?? "—")
                metric("签约 GMV / 万元", Fmt.wanFromYuan(value?.signingGmv))
                metric("实收金额 / 万元", Fmt.wanFromYuan(value?.actual_amount))
                if fullRow {
                    metric("新签 / 笔", value.map { Fmt.integer($0.new_sign) } ?? "—")
                    metric("续费 / 笔", value.map { Fmt.integer($0.renewal) } ?? "—")
                }
            }
            if !fullRow {
                Text("新签 \(value.map { Fmt.integer($0.new_sign) } ?? "—") 笔 · 续费 \(value.map { Fmt.integer($0.renewal) } ?? "—") 笔")
                    .font(.caption).monospacedDigit().foregroundStyle(Theme.textSecondary)
            }
        }
        .padding(.vertical, 4)
    }

    private func metric(_ name: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(name).font(.caption).foregroundStyle(Theme.textSecondary)
            Text(value).font(.system(.title3, design: .rounded, weight: .bold))
                .monospacedDigit().foregroundStyle(Theme.textPrimary)
                .contentTransition(reduceMotion ? .identity : .numericText())
                .animation(reduceMotion ? nil : Motion.quick, value: value)
        }
        .lineLimit(1).minimumScaleFactor(0.68)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - CPS 渠道 / 产品多选筛选弹窗

struct CpsDimensionFilterSheet: View {
    let dictionaries: CpsDictionaries
    private var channels: [CpsDictItem] { dictionaries.channels }
    private var products: [CpsDictItem] { dictionaries.products }
    @State var selectedChannels: Set<Int>
    @State var selectedProducts: Set<Int>
    var channelVisibility: Binding<Bool>? = nil
    let onApply: (Set<Int>, Set<Int>) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if dictionaries.loadingDictionaries {
                    ProgressView("正在加载筛选项")
                } else if let error = dictionaries.dictionaryError {
                    DictionaryRetry(message: error) { await dictionaries.loadDicts() }
                }
                Section("渠道（空为全部授权渠道）") {
                    if let channelVisibility { CpsNameToggle(revealed: channelVisibility) }
                    if channels.isEmpty {
                        Text("暂无可选渠道").font(.caption).foregroundStyle(Theme.textTertiary)
                    } else {
                        ForEach(channels) { ch in
                            let on = selectedChannels.contains(ch.id)
                            Button {
                                if on { selectedChannels.remove(ch.id) } else { selectedChannels.insert(ch.id) }
                            } label: {
                                HStack {
                                    Text(CpsNameToggle.label(ch.name, id: ch.id, revealed: channelVisibility?.wrappedValue ?? true)).foregroundStyle(Theme.textPrimary)
                                    Spacer()
                                    if on { Image(systemName: "checkmark").foregroundStyle(Theme.accent) }
                                }
                            }
                        }
                    }
                }
                Section("产品（空为全部授权产品）") {
                    if products.isEmpty {
                        Text("暂无可选产品").font(.caption).foregroundStyle(Theme.textTertiary)
                    } else {
                        ForEach(products) { pr in
                            let on = selectedProducts.contains(pr.id)
                            Button {
                                if on { selectedProducts.remove(pr.id) } else { selectedProducts.insert(pr.id) }
                            } label: {
                                HStack {
                                    Text(pr.name).foregroundStyle(Theme.textPrimary)
                                    Spacer()
                                    if on { Image(systemName: "checkmark").foregroundStyle(Theme.accent) }
                                }
                            }
                        }
                    }
                }
                Section {
                    Button("清除所有筛选") {
                        selectedChannels.removeAll()
                        selectedProducts.removeAll()
                    }
                    .foregroundStyle(Theme.accent)
                }
            }
            .task {
                if dictionaries.dictionaryError == nil { await dictionaries.loadDicts() }
            }
            .navigationTitle("CPS 维度筛选")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("应用") {
                        onApply(selectedChannels, selectedProducts)
                        dismiss()
                    }
                    .bold()
                }
            }
        }
        .formSheet()
        .refinedSurface()
    }
}

// MARK: - 详情 Sheet（驾驶舱钻取，与计数同口径，保证数量=内容）

enum DashDetail: Identifiable {
    case risks, dueSoon, stale, allProjects
    var id: Int { switch self { case .risks: return 0; case .dueSoon: return 1; case .stale: return 2; case .allProjects: return 3 } }
    var filterKind: ProjectFilterKind {
        switch self { case .risks: return .risk; case .dueSoon: return .dueSoon; case .stale: return .stale; case .allProjects: return .all }
    }
}

struct DashDetailSheet: View {
    let kind: DashDetail
    var quarter: String? = nil
    var year: Int? = nil
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var hClass
    var body: some View {
        NavigationStack {
            FilteredProjectsView(kind: kind.filterKind, quarter: quarter, year: year)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("关闭") { dismiss() }
                    }
                }
        }
        .presentationDetents(hClass == .regular ? [.large] : [.large, .medium])
        .presentationDragIndicator(.visible)
        .refinedSurface()
    }
}

/// 以卡片实际宽度决定是否换行，保留筛选态的三个完整操作。
struct HomeCpsHeader: View {
    let filtered: Bool
    let allowWarRoom: Bool
    let clear: () -> Void
    let filter: () -> Void
    let openWarRoom: () -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) {
                Text("CPS 业务").font(.headline.bold()).fixedSize()
                Spacer(minLength: 0)
                actions.fixedSize(horizontal: true, vertical: false)
            }
            VStack(alignment: .leading, spacing: 0) {
                Text("CPS 业务").font(.headline.bold())
                actions
            }
        }
    }

    private var actions: some View {
        FlowLayout(spacing: 6) {
            if filtered {
                Button(action: clear) { Text("清除").fixedSize().touchTarget() }
            }
            Button(action: filter) {
                Label(filtered ? "已筛选" : "筛选", systemImage: "line.3.horizontal.decrease.circle")
                    .fixedSize().touchTarget()
            }
            if allowWarRoom {
                Button(action: openWarRoom) { Text("作战室").fixedSize().touchTarget() }
            }
        }
        .font(.footnote.weight(.semibold)).foregroundStyle(Theme.accent)
    }
}
