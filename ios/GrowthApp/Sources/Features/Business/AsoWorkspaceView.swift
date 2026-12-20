import SwiftUI
import Charts
import UniformTypeIdentifiers

// ============================================================================
// ASO 苹果商店优化完整 6 页签工作台（对齐 Web AsoPage 全部 6 个页签）
// ----------------------------------------------------------------------------
// 1. 看板：日期选择（无数据自动跳最近有数日）+ 产品筛选 + 7 KPI & 日环比 + 总榜/分类榜
//         + 当月维度汇总 + 6档排名分布条 + 7日双指标趋势 + 3列关键词变化(新到T1/新到T3/掉出T3)
//         + 结构化 AI ASO 洞察
// 2. 关键词明细：产品/日期/关键词检索 + 全字段详情 + 新增/编辑(version乐观锁)/删除/批量删除
// 3. 优化分析：产品 + 7/14/30天对比 + 全量不截断词表 + 排序 + 点击任意词看「倒Y轴历史排名曲线」
// 4. 关键词覆盖：产品/日期筛选 + 覆盖基础表 + 新增/更新覆盖记录
// 5. 覆盖分析：产品 + 7/14/30天首尾对比（覆盖/T1/T3/T10/总数）+ 多系列覆盖趋势图
// 6. 日报导入（aso.write）：系统文件选择器(.xlsx/.csv) → 在线预检 → 正式落库回执
// ============================================================================

private func asoLabel(_ raw: String) -> String {
    switch raw.lowercased() {
    case "active", "paused", "inactive": return StatusLabels.activityStatus(raw)
    case "manual": return "手工录入"
    case "excel_import", "import": return "表格导入"
    case "create", "new": return "新增"
    case "update": return "更新"
    case "ignored", "skip": return "跳过"
    case "lost_t1": return "掉出 T1"
    case "lost_t3", "lost": return "掉出 T3"
    case "new_t1": return "新到 T1"
    case "new_t3": return "新到 T3"
    case "up", "rising": return "上升"
    case "down", "falling": return "下降"
    case "stable", "flat": return "持平"
    case "unranked": return "未上榜"
    case "brand": return "品牌词"
    case "competitor": return "竞品词"
    case "generic": return "通用词"
    case "optimized_keywords": return "优化关键词"
    case "t1_rate": return "T1 到榜率"
    case "t3_rate": return "T3 到榜率"
    case "total_volume": return "总量级"
    case "total_cost": return "总消耗"
    default: return raw
    }
}

enum AsoSubTab: String, CaseIterable, PillTabItem {
    static func visible(canWrite: Bool) -> [Self] {
        allCases.filter { $0 != .dailyImport || canWrite }
    }

    case dashboard = "dashboard"
    case keywords = "keywords"
    case analysis = "analysis"
    case coverage = "coverage"
    case coverageAnalysis = "coverage-analysis"
    case dailyImport = "import"

    var id: String { rawValue }
    var title: String {
        switch self {
        case .dashboard: return "看板"
        case .keywords: return "关键词明细"
        case .analysis: return "优化分析"
        case .coverage: return "关键词覆盖"
        case .coverageAnalysis: return "覆盖分析"
        case .dailyImport: return "日报导入"
        }
    }
    var icon: String {
        switch self {
        case .dashboard: return "chart.bar.doc.horizontal"
        case .keywords: return "list.bullet.rectangle"
        case .analysis: return "chart.line.uptrend.xyaxis"
        case .coverage: return "square.grid.3x3"
        case .coverageAnalysis: return "waveform.path.ecg"
        case .dailyImport: return "square.and.arrow.down"
        }
    }

    static func fromDeepLink(_ raw: String?) -> AsoSubTab? {
        switch raw?.lowercased() {
        case "dashboard", "overview": return .dashboard
        case "keywords", "daily-metrics": return .keywords
        case "analysis", "keyword-analysis": return .analysis
        case "coverage", "metadata", "baseline": return .coverage
        case "coverage-analysis": return .coverageAnalysis
        case "import", "daily-import": return .dailyImport
        default: return nil
        }
    }
}

// MARK: - ASO 工作台主壳

@MainActor
@Observable
final class AsoWorkspaceVM {
    var products: [AsoProduct] = []
    var selectedProductId: Int? = nil
    var loadedProducts = false
    var productError: String?
    var loadingProducts = false

    func loadProducts() async {
        guard !loadedProducts, !loadingProducts else { return }
        loadingProducts = true
        productError = nil
        defer { loadingProducts = false }
        do {
            products = try await API.asoProducts()
            loadedProducts = !products.isEmpty
            if products.isEmpty { productError = "暂无可用产品，请检查配置" }
        } catch {
            if error.invalidatesVisibleData { products = [] }
            productError = error.userFacingMessage
        }
    }
}

struct AsoWorkspaceView: View {
    var refreshTick: Int = 0
    @Environment(\.ability) private var ability
    @Environment(AppRouter.self) private var router
    @State private var sharedVM = AsoWorkspaceVM()
    @Binding var subTab: AsoSubTab

    private var visibleTabs: [AsoSubTab] { AsoSubTab.visible(canWrite: ability.can(.asoWrite)) }

    private var effectiveTab: AsoSubTab {
        visibleTabs.contains(subTab) ? subTab : .dashboard
    }

    var body: some View {
        VStack(spacing: 14) {
            if let error = sharedVM.productError {
                AdaptiveRow {
                    Label("产品列表加载失败，" + error, systemImage: "exclamationmark.triangle")
                        .font(.footnote).foregroundStyle(Theme.feedbackError)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button { Task { await sharedVM.loadProducts() } } label: {
                        Text("重试加载").font(.footnote.weight(.semibold)).touchTarget()
                    }
                }
            }
            switch effectiveTab {
            case .dashboard:
                AsoDashboardTabView(products: sharedVM.products, refreshTick: refreshTick)
            case .keywords:
                AsoKeywordsTabView(products: sharedVM.products, refreshTick: refreshTick)
            case .analysis:
                AsoKeywordAnalysisTabView(products: sharedVM.products, refreshTick: refreshTick)
            case .coverage:
                AsoBaselineTabView(products: sharedVM.products, refreshTick: refreshTick)
            case .coverageAnalysis:
                AsoCoverageAnalysisTabView(products: sharedVM.products, refreshTick: refreshTick)
            case .dailyImport:
                AsoDailyImportTabView(products: sharedVM.products)
                    .businessRefresh {
                        sharedVM.loadedProducts = false
                        await sharedVM.loadProducts()
                    }
            }
        }
        .task {
            await sharedVM.loadProducts()
        }
        .onChange(of: router.asoSubTab, initial: true) { _, raw in
            guard let raw else { return }
            router.asoSubTab = nil
            if let parsed = AsoSubTab.fromDeepLink(raw), visibleTabs.contains(parsed) {
                subTab = parsed
            }
        }
    }
}

// MARK: - Tab 1: ASO 看板

@MainActor
@Observable
final class AsoDashboardTabVM {
    var selectedDate = Date() { didSet { if oldValue != selectedDate { invalidateScope() } } }
    var selectedProductId: Int? { didSet { if oldValue != selectedProductId { invalidateScope() } } }
    var compareData: AsoDashboard?
    var rangeData: AsoDashboard?
    var aiInsight: AsoAiDailyInsight?
    var loading = false
    var loadingAi = false
    var error: String?
    var aiError: String?
    var autoJumpedNotice: String?
    @ObservationIgnored private var didInitialAutoJump = false
    @ObservationIgnored private var gen = 0

    @ObservationIgnored private var aiGeneration = 0

    private func invalidateScope() {
        gen += 1
        aiGeneration += 1
        compareData = nil
        rangeData = nil
        aiInsight = nil
        aiError = nil
        loadingAi = false
        autoJumpedNotice = nil
    }

    var dateStr: String { CpsDatePreset.ymdString(selectedDate) }
    var compareDateStr: String { CpsDatePreset.addDays(dateStr, -1) }
    var productIds: [Int] { selectedProductId.map { [$0] } ?? [] }

    func load(allowAutoJump: Bool = false) async {
        gen += 1
        let req = gen
        loading = (compareData == nil && rangeData == nil)
        error = nil
        let targetDate = dateStr
        let compDate = compareDateStr
        let start7 = CpsDatePreset.addDays(targetDate, -6)
        let pids = productIds

        async let cmpTask = API.asoDashboardCompare(date: targetDate, compareDate: compDate, productIds: pids)
        async let rngTask = API.asoDashboardRange(startDate: start7, endDate: targetDate, productIds: pids)

        do {
            let cmp = try await cmpTask
            let rng = try? await rngTask
            guard req == gen else { return }

            // 若当天无数据且允许自动跳转，探测最近 30 天内最后一个有数据的日期（对齐 Web 逻辑）
            if allowAutoJump, !didInitialAutoJump, cmp.current?.has_data != true {
                didInitialAutoJump = true
                let probeStart = CpsDatePreset.addDays(targetDate, -30)
                if let probe = try? await API.asoDashboardRange(startDate: probeStart, endDate: targetDate, productIds: pids),
                   let latestStr = probe.trend?.last(where: { $0.has_keyword_data == true })?.date,
                   latestStr != targetDate,
                   let latestDate = CpsDatePreset.date(from: latestStr) {
                    guard req == gen else { return }
                    selectedDate = latestDate
                    autoJumpedNotice = "今日暂未录入日报，已自动定位到最近有数日 \(latestStr)"
                    loading = false
                    await load(allowAutoJump: false)
                    return
                }
            }
            guard req == gen else { return }
            compareData = cmp
            rangeData = rng
        } catch let e {
            guard req == gen else { return }
            if e.invalidatesVisibleData { compareData = nil; rangeData = nil }
            error = e.userFacingMessage
        }
        if req == gen { loading = false }
    }

    func runAiInsight() async {
        aiGeneration += 1
        let request = aiGeneration
        loadingAi = true; aiError = nil
        defer { if request == aiGeneration { loadingAi = false } }
        do {
            let result = try await API.asoAiDailyInsightDetail(date: dateStr, compareDate: compareDateStr, productIds: productIds)
            guard request == aiGeneration else { return }
            aiInsight = result
        } catch let e {
            guard request == aiGeneration else { return }
            aiError = e.userFacingMessage
        }
    }
}

private struct AsoDashboardTabView: View {
    let products: [AsoProduct]
    let refreshTick: Int
    @Environment(\.ability) private var ability
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var vm = AsoDashboardTabVM()
    @State private var showAiSheet = false
    @State private var trendMetric = 0 // 0 = T3到榜, 1 = 总量级

    var body: some View {
        VStack(spacing: 14) {
            // 顶部筛选栏：日期 + 产品 + AI洞察
            CardView(refined: true, padding: 12) {
                VStack(spacing: 10) {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 10) {
                            asoDatePicker
                            asoProductMenu
                            Spacer(minLength: 8)
                            asoAiButton
                        }
                        VStack(spacing: 8) {
                            HStack(spacing: 8) {
                                asoDatePicker
                                Spacer(minLength: 4)
                                asoAiButton
                            }
                            HStack {
                                asoProductMenu
                                Spacer(minLength: 0)
                            }
                        }
                    }
                    if let note = vm.autoJumpedNotice {
                        InlineBanner(text: note, tone: .info) { vm.autoJumpedNotice = nil }
                    }
                }
            }

            LoadStateView(
                isLoading: vm.loading,
                error: vm.error,
                retry: { Task { await vm.load(allowAutoJump: false) } },
                hasContent: vm.compareData != nil || vm.rangeData != nil
            ) {
                VStack(spacing: 14) {
                    if let cur = vm.compareData?.current {
                        let d = cur.has_keyword_data && vm.compareData?.compare?.has_keyword_data == true ? vm.compareData?.delta : nil
                        // 7 项核心 KPI + 日环比
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Text("当日快照 · \(vm.compareData?.selected_date ?? vm.dateStr)")
                                    .font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary).monospacedDigit()
                                Spacer()
                                Text("对比 \(vm.compareData?.compare_date ?? vm.compareDateStr)")
                                    .font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                            }
                            if !cur.has_keyword_data {
                                InlineBanner(text: "当日暂无关键词日报，可切换日期或导入。", tone: .warning)
                            }
                            LazyVGrid(columns: typeSize.isAccessibilitySize ? [GridItem(.flexible())] : .adaptiveTiles(minimum: 145), spacing: 10) {
                                KpiDeltaTile(
                                    label: "优化关键词",
                                    value: cur.has_keyword_data ? "\(cur.optimized_keywords)" : "—",
                                    deltaText: d?.optimized_keywords.map { fmtSignedInt($0) },
                                    deltaValue: d?.optimized_keywords.map(Double.init)
                                )
                                KpiDeltaTile(
                                    label: "T3 到榜",
                                    value: cur.has_keyword_data ? "\(cur.t3_keywords)" : "—",
                                    sub: "到榜率 \(cur.t3RateText)",
                                    deltaText: d?.t3_keywords.map { fmtSignedInt($0) },
                                    deltaValue: d?.t3_keywords.map(Double.init),
                                    valueColor: Theme.up
                                )
                                KpiDeltaTile(
                                    label: "T1 到榜",
                                    value: cur.has_keyword_data ? "\(cur.t1_keywords)" : "—",
                                    sub: "到榜率 \(cur.t1RateText)",
                                    deltaText: d?.t1_keywords.map { fmtSignedInt($0) },
                                    deltaValue: d?.t1_keywords.map(Double.init),
                                    valueColor: Theme.up
                                )
                                KpiDeltaTile(
                                    label: "当日总量级",
                                    value: cur.has_keyword_data ? Fmt.decimal(Double(cur.total_volume), digits: 0) : "—",
                                    deltaText: d?.total_volume.map { fmtSignedInt($0) },
                                    deltaValue: d?.total_volume.map(Double.init)
                                )
                                KpiDeltaTile(
                                    label: "当日总消耗",
                                    value: cur.has_keyword_data ? "¥\(Fmt.money(cur.total_cost))" : "—",
                                    deltaText: d?.total_cost.map { Fmt.signedMoney($0) },
                                    deltaPositiveIsGood: false,
                                    deltaValue: d?.total_cost
                                )
                                KpiDeltaTile(
                                    label: "总榜 / 分类榜",
                                    value: "\(cur.overall_rank.map { "#\($0)" } ?? "—") / \(cur.category_rank.map { "#\($0)" } ?? "—")",
                                    sub: rankDeltaSub(overall: vm.compareData?.delta?.overall_rank, category: vm.compareData?.delta?.category_rank),
                                    deltaValue: vm.compareData?.delta?.category_rank.map(Double.init)
                                )
                            }
                        }
                    }

                    // 当月汇总条（8 项指标）
                    if let m = vm.compareData?.monthly ?? vm.rangeData?.monthly {
                        CardView(refined: true) {
                            VStack(alignment: .leading, spacing: 10) {
                                HStack {
                                    SectionTitle(text: "月度维度（\(m.month)）")
                                    Text("自然月固定口径").font(.caption2).foregroundStyle(Theme.textTertiary)
                                }
                                LazyVGrid(columns: .adaptiveTiles(minimum: 120), spacing: 8) {
                                    monthlyCell("本月新增词", "\(m.new_keywords)")
                                    monthlyCell("新增词 T3", "\(m.new_kw_t3_count)（\(Ratio.pctText(m.new_kw_t3_rate))）", highlight: true)
                                    monthlyCell("新增词 T1", "\(m.new_kw_t1_count)（\(Ratio.pctText(m.new_kw_t1_rate))）", highlight: true)
                                    monthlyCell("优化天数", "\(m.opt_days) 天")
                                    monthlyCell("月总量级", Fmt.decimal(Double(m.total_volume), digits: 0))
                                    monthlyCell("日均量级", m.avg_volume.map { Fmt.decimal($0, digits: 1) } ?? "—")
                                }
                            }
                        }
                    }

                    // 排名档位分布 + 7日趋势（宽屏并排）
                    AdaptiveTwoColumn(minTier: .wide, spacing: 14) {
                        if let buckets = vm.compareData?.rank_buckets ?? vm.rangeData?.rank_buckets, buckets.total > 0 {
                            CardView(refined: true) {
                                AsoRankBucketsBar(buckets: buckets)
                            }
                        } else {
                            EmptyView()
                        }
                    } trailing: {
                        if let trend = vm.rangeData?.trend?.filter({ $0.has_keyword_data == true }), !trend.isEmpty {
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 10) {
                                    HStack {
                                        SectionTitle(text: "近 7 日走势")
                                        Picker("走势指标", selection: $trendMetric) {
                                            Text("T3 到榜").tag(0)
                                            Text("总量级").tag(1)
                                        }
                                        .pickerStyle(.segmented)
                                        .frame(maxWidth: 160)
                                    }
                                    Chart(trend) { pt in
                                        let label = String((pt.date ?? "").suffix(5))
                                        if trendMetric == 0 {
                                            BarMark(x: .value("日期", label), y: .value("T3 词数", pt.t3_keywords))
                                                .foregroundStyle(Theme.up)
                                                .cornerRadius(2)
                                            LineMark(x: .value("日期", label), y: .value("T1 词数", pt.t1_keywords))
                                                .foregroundStyle(Theme.heatUp(5))
                                                .lineStyle(StrokeStyle(lineWidth: 2))
                                        } else {
                                            BarMark(x: .value("日期", label), y: .value("总量级", pt.total_volume))
                                                .foregroundStyle(Theme.up)
                                                .cornerRadius(2)
                                        }
                                    }
                                    .chartFrame(170, regularScale: 1.35)
                                    .chartXAxis {
                                        let tickSet = Set(ChartAxis.thinned(trend.map { String(($0.date ?? "").suffix(5)) }, maxCount: 5))
                                        AxisMarks { val in
                                            if let s = val.as(String.self), tickSet.contains(s) {
                                                AxisValueLabel { Text(s).font(.caption2).monospacedDigit() }
                                            }
                                        }
                                    }
                                    HStack(spacing: 12) {
                                        if trendMetric == 0 {
                                            HStack(spacing: 4) { Rectangle().fill(Theme.up).frame(width: 8, height: 8); Text("T3 到榜词").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                            HStack(spacing: 4) { Rectangle().fill(Theme.heatUp(5)).frame(width: 10, height: 2); Text("T1 到榜词").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                        } else {
                                            Text("每日完成优化量级合计").font(.caption2).foregroundStyle(Theme.textTertiary)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // 3 类关键词异动：新到 T1 / 新到 T3 / 掉出 T3
                    if let chg = vm.rangeData?.keyword_changes {
                        CardView(refined: true) {
                            VStack(alignment: .leading, spacing: 12) {
                                SectionTitle(text: "近 7 日到榜与掉榜变化")
                                if chg.has_data == false || chg.partial == true {
                                    Text(chg.reason?.isEmpty == false ? chg.reason! : "仅比较两端均有排名观测的关键词，缺失记录不计掉榜")
                                        .font(.caption).foregroundStyle(Theme.textSecondary)
                                }
                                if chg.canShowChanges {
                                    LazyVGrid(columns: .adaptiveTiles(minimum: 220), spacing: 12) {
                                        keywordChangeBox(title: "新到 T1（\(chg.new_t1?.count ?? 0)）", words: chg.new_t1 ?? [], color: Theme.up)
                                        keywordChangeBox(title: "新到 T3（\(chg.new_t3?.count ?? 0)）", words: chg.new_t3 ?? [], color: Theme.upSoftText)
                                        keywordChangeBox(title: "掉出 T3（\(chg.lost_t3?.count ?? 0)）", words: chg.lost_t3 ?? [], color: Theme.down)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        .task { if vm.compareData == nil { await vm.load(allowAutoJump: true) } }
        .businessRefresh(revision: refreshTick) { await vm.load(allowAutoJump: false) }
        .onChange(of: refreshTick) { _, _ in Task { await vm.load(allowAutoJump: false) } }
        .onGrowthDismiss { showAiSheet = false }
        .sheet(isPresented: $showAiSheet) { asoAiInsightSheet }
    }

    private func fmtSignedInt(_ v: Int) -> String {
        v > 0 ? "▲+\(v)" : v < 0 ? "▼\(v)" : "持平"
    }

    private var asoDatePicker: some View {
        DatePicker("统计日期", selection: Binding(get: { vm.selectedDate }, set: { date in
            vm.selectedDate = date
            Task { await vm.load() }
        }), in: ...CpsDatePreset.todayEnd, displayedComponents: .date)
            .environment(\.calendar, CpsDatePreset.beijingCalendar)
            .environment(\.timeZone, CpsDatePreset.beijingCalendar.timeZone)
            .labelsHidden()
            .environment(\.locale, Locale(identifier: "zh_CN"))
            .fixedSize()
    }

    private var asoProductMenu: some View {
        Menu {
            Button("全部产品") {
                vm.selectedProductId = nil
                Task { await vm.load(allowAutoJump: false) }
            }
            ForEach(products) { p in
                Button(p.name) {
                    vm.selectedProductId = p.id
                    Task { await vm.load(allowAutoJump: false) }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Text(products.first(where: { $0.id == vm.selectedProductId })?.name ?? "全部产品")
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                    .truncationMode(.middle)
                Image(systemName: "chevron.down").font(.caption2)
            }
            .padding(.horizontal, 10).touchTarget()
            .background(Theme.surface1)
            .foregroundStyle(Theme.textPrimary)
            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
            .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
        }
    }

    @ViewBuilder
    private var asoAiButton: some View {
        if ability.can(.aiUse) {
            Button {
                showAiSheet = true
                if vm.aiInsight == nil { Task { await vm.runAiInsight() } }
            } label: {
                Label("AI 洞察", systemImage: "sparkles")
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .padding(.horizontal, 11).touchTarget()
                    .background(Theme.accent)
                    .foregroundStyle(Theme.accentFg)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
            }
            .buttonStyle(.plain)
        }
    }

    private func rankDeltaSub(overall: Int?, category: Int?) -> String? {
        var parts: [String] = []
        if let o = overall, o != 0 { parts.append("总榜 \(o > 0 ? "▲\(o)" : "▼\(o.magnitude)")") }
        if let c = category, c != 0 { parts.append("分类 \(c > 0 ? "▲\(c)" : "▼\(c.magnitude)")") }
        return parts.isEmpty ? "较前一日持平" : parts.joined(separator: " · ")
    }

    private func monthlyCell(_ label: String, _ value: String, highlight: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.caption2).foregroundStyle(Theme.textTertiary)
            Text(value).font(.footnote.weight(.bold)).foregroundStyle(highlight ? Theme.up : Theme.textPrimary).monospacedDigit()
        }
        .padding(9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface1)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
    }

    private func keywordChangeBox(title: String, words: [String], color: Color) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.caption.weight(.bold)).foregroundStyle(color)
            if words.isEmpty {
                Text("暂无变化").font(.caption2).foregroundStyle(Theme.textTertiary)
            } else {
                FlowTags(tags: words, color: color)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Theme.surface1)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
        .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall).strokeBorder(Theme.border))
    }

    private var asoAiInsightSheet: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if vm.loadingAi {
                        VStack(spacing: 10) {
                            ProgressView()
                            Text("正在结合当日排名波动与到榜率生成 ASO 诊断…").font(.caption).foregroundStyle(Theme.textSecondary)
                        }
                        .frame(maxWidth: .infinity, minHeight: 200)
                    } else if let err = vm.aiError {
                        InlineBanner(text: err, tone: .warning)
                    } else if let ai = vm.aiInsight {
                        CardView(refined: true) {
                            VStack(alignment: .leading, spacing: 8) {
                                HStack {
                                    Text(ai.headline ?? "ASO 日度洞察").font(.headline.weight(.bold))
                                    Spacer()
                                    if let rl = ai.risk_level {
                                        BusinessRiskTag(level: rl)
                                    }
                                }
                                if let s = ai.summary, !s.isEmpty {
                                    Text(s).font(.subheadline).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        }
                        if let findings = ai.key_findings, !findings.isEmpty {
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 8) {
                                    SectionTitle(text: "关键发现")
                                    ForEach(findings) { f in
                                        HStack(alignment: .top, spacing: 8) {
                                            StatusTag(asoLabel(f.metric ?? "指标"), color: f.type == "bad" ? Theme.down : f.type == "good" ? Theme.up : Theme.graphite)
                                            Text(f.detail).font(.caption).foregroundStyle(Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
                                        }
                                    }
                                }
                            }
                        }
                        if let focus = ai.keyword_focus, !focus.isEmpty {
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 8) {
                                    SectionTitle(text: "重点关注词")
                                    ForEach(focus) { kw in
                                        VStack(alignment: .leading, spacing: 3) {
                                            HStack {
                                                Text(kw.keyword).font(.subheadline.weight(.semibold))
                                                Spacer()
                                                if let st = kw.status { StatusTag(asoLabel(st), color: st.contains("lost") ? Theme.down : Theme.up) }
                                            }
                                            if let sug = kw.suggestion { Text(sug).font(.caption).foregroundStyle(Theme.textSecondary) }
                                        }
                                        if kw.id != focus.last?.id { Divider() }
                                    }
                                }
                            }
                        }
                        if let actions = ai.actions, !actions.isEmpty {
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 8) {
                                    SectionTitle(text: "执行建议")
                                    ForEach(actions) { a in
                                        VStack(alignment: .leading, spacing: 3) {
                                            HStack {
                                                if let o = a.owner { StatusTag(o, color: Theme.accent) }
                                                Text(a.action).font(.subheadline.weight(.medium))
                                            }
                                            if let eff = a.expected_effect, !eff.isEmpty {
                                                Text("预期效果：\(eff)").font(.caption2).foregroundStyle(Theme.textTertiary)
                                            }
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
            .navigationTitle("ASO AI 洞察")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { showAiSheet = false } }
                ToolbarItem(placement: .primaryAction) {
                    Button("重新生成") { Task { await vm.runAiInsight() } }.disabled(vm.loadingAi)
                }
            }
        }
        .formSheet()
        .refinedSurface()
    }
}

// MARK: - Tab 2: 关键词明细（筛选 + 全字段详情 + 新增/编辑/删除/批量删除）

@MainActor
@Observable
final class AsoKeywordsTabVM {
    private(set) var actingIds: Set<Int> = []
    var rows: [AsoDailyMetricRow] = []
    var total = 0
    var page = 1
    var rangeDays = 14 { didSet { if oldValue != rangeDays { resetScope() } } }
    var selectedProductId: Int? { didSet { if oldValue != selectedProductId { resetScope() } } }
    var search = "" { didSet { if oldValue != search { selectedIds.removeAll() } } }
    var selectedIds: Set<Int> = []
    var deleting = false
    var loading = false
    var loadingMore = false
    var loadedOnce = false
    var error: String?
    var notice: String?
    @ObservationIgnored private var generation = 0

    var hasMore: Bool { rows.count < total }

    private func resetScope() {
        generation += 1
        selectedIds.removeAll()
        rows = []
        total = 0
        page = 1
        loadedOnce = false
        loading = false
        loadingMore = false
        error = nil
        notice = nil
    }

    var filteredRows: [AsoDailyMetricRow] {
        let q = search.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return rows }
        return rows.filter {
            $0.keywordText.localizedCaseInsensitiveContains(q)
            || $0.productName.localizedCaseInsensitiveContains(q)
            || ($0.keyword_status ?? "").localizedCaseInsensitiveContains(q)
            || asoLabel($0.keyword_status ?? "").localizedCaseInsensitiveContains(q)
        }
    }

    func load(reset: Bool = true) async {
        let targetPage: Int
        let reqGen: Int
        if reset {
            generation += 1
            reqGen = generation
            targetPage = 1
            loading = true
            loadingMore = false
            selectedIds.removeAll()
        } else {
            guard !loading, !loadingMore, !deleting, hasMore else { return }
            reqGen = generation
            loadingMore = true
            targetPage = page + 1
        }
        defer {
            if reqGen == generation {
                loading = false
                loadingMore = false
            }
        }
        error = nil
        let today = CpsDatePreset.ymdString(Date())
        let start = rangeDays > 0 ? CpsDatePreset.addDays(today, -(rangeDays - 1)) : nil
        let end = rangeDays > 0 ? today : nil
        let pids = selectedProductId.map { [$0] } ?? []
        do {
            let resp = try await API.asoDailyMetrics(
                page: targetPage,
                pageSize: 50,
                startDate: start,
                endDate: end,
                productIds: pids
            )
            guard reqGen == generation, !Task.isCancelled else { return }
            if reset { rows = resp.rows } else { rows.append(contentsOf: resp.rows) }
            page = targetPage
            total = resp.total
            loadedOnce = true
        } catch let e {
            guard reqGen == generation, !Task.isCancelled else { return }
            if e.invalidatesVisibleData { rows = []; total = 0; selectedIds.removeAll() }
            error = e.userFacingMessage
        }
    }

    func deleteOne(_ id: Int) async {
        guard !deleting, actingIds.insert(id).inserted else { return }
        defer { actingIds.remove(id) }
        do {
            try await API.asoDeleteDailyMetric(id)
            rows.removeAll { $0.id == id }
            total = max(0, total - 1)
            notice = "已删除该条日报记录"
        } catch let e { error = e.userFacingMessage }
    }

    func batchDelete(_ ids: Set<Int>) async {
        guard !deleting, actingIds.isDisjoint(with: ids), !ids.isEmpty, ids.allSatisfy({ $0 > 0 }), ids.isSubset(of: Set(filteredRows.map(\.id))) else { return }
        deleting = true
        defer { deleting = false }
        let allIds = ids.sorted()
        var deleted = 0
        var failure: String?
        do {
            for start in stride(from: 0, to: allIds.count, by: 500) {
                try Task.checkCancellation()
                let chunk = Array(allIds[start..<min(start + 500, allIds.count)])
                deleted += try await API.deleteAsoBatchCountingRows(chunk)
                // 同批中可能有已被他人删除的行；成功后从本地移除，最终总数按服务器重读。
                let submitted = Set(chunk)
                rows.removeAll { submitted.contains($0.id) }
            }
        } catch {
            failure = error.userFacingMessage ?? "操作已取消，请刷新后核对。"
        }
        await load()
        if let failure {
            error = "已删除 \(deleted) 条，部分记录未处理。\(failure)"
        } else {
            notice = "已批量删除 \(deleted) 条记录"
        }
    }
}

private extension API {
    static func deleteAsoBatchCountingRows(_ ids: [Int]) async throws -> Int {
        struct Result: Decodable { let deleted: Int }
        let result = try await APIClient.shared.request(
            "/aso/daily-metrics/batch-delete", method: "POST",
            body: ["ids": JSONValue.array(ids.map(JSONValue.int))], as: Result.self
        )
        guard (0...ids.count).contains(result.deleted) else { throw APIError.decoding }
        return result.deleted
    }
}

private struct AsoKeywordsTabView: View {
    let products: [AsoProduct]
    let refreshTick: Int
    @Environment(\.ability) private var ability
    @State private var vm = AsoKeywordsTabVM()
    @State private var selectedRow: AsoDailyMetricRow?
    @State private var pendingEditRow: AsoDailyMetricRow?
    @State private var showCreateSheet = false
    @State private var editingRow: AsoDailyMetricRow?
    @State private var batchMode = false
    @State private var confirmBatchDelete = false

    private var deletionScope: String {
        let product = products.first { $0.id == vm.selectedProductId }?.name ?? "全部产品"
        let days = vm.rangeDays == 0 ? "全部日期" : "近 \(vm.rangeDays) 天"
        let query = vm.search.trimmingCharacters(in: .whitespacesAndNewlines)
        return "\(product) · \(days)" + (query.isEmpty ? "" : " · 搜索「\(query)」")
    }

    var body: some View {
        VStack(spacing: 12) {
            CardView(refined: true, padding: 12) {
                VStack(spacing: 10) {
                    HStack(spacing: 8) {
                        HStack(spacing: 6) {
                            Image(systemName: "magnifyingglass").font(.caption).foregroundStyle(Theme.textTertiary)
                            TextField("筛选关键词 / 状态", text: $vm.search).font(.caption).textInputAutocapitalization(.never)
                        }
                        .padding(.horizontal, 8).touchTarget()
                        .background(Theme.surface1)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                        .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))

                        Menu {
                            Button("全部产品") { vm.selectedProductId = nil; Task { await vm.load(reset: true) } }
                            ForEach(products) { p in
                                Button(p.name) { vm.selectedProductId = p.id; Task { await vm.load(reset: true) } }
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Text(products.first(where: { $0.id == vm.selectedProductId })?.name ?? "全部产品")
                                    .font(.caption.weight(.semibold)).lineLimit(1)
                                Image(systemName: "chevron.down").font(.caption2)
                            }
                            .padding(.horizontal, 9).touchTarget()
                            .background(Theme.surface1).foregroundStyle(Theme.textPrimary)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                        }
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        PresetChipBar(values: [7, 14, 30, 0], selection: vm.rangeDays, title: { $0 == 0 ? "全部" : "近\($0)天" }) { days in
                            vm.rangeDays = days
                            Task { await vm.load(reset: true) }
                        }
                        if ability.can(.asoWrite) {
                            HStack(spacing: 10) {
                                Button(batchMode ? "完成" : "批量") {
                                    batchMode.toggle()
                                    if !batchMode { vm.selectedIds.removeAll() }
                                }
                                .font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                                .lineLimit(1).fixedSize(horizontal: true, vertical: false).touchTarget()

                                Button { showCreateSheet = true } label: {
                                    Label("新增", systemImage: "plus")
                                        .font(.caption.weight(.semibold))
                                        .lineLimit(1).fixedSize(horizontal: true, vertical: false)
                                        .padding(.horizontal, 9).padding(.vertical, 5)
                                        .background(Theme.accent).foregroundStyle(Theme.accentFg)
                                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                                }
                                .buttonStyle(.plain)
                                .touchTarget()
                                .disabled(products.isEmpty)
                            }
                        }
                    }
                }
            }

            if batchMode && !vm.selectedIds.isEmpty {
                HStack {
                    Text("已选 \(vm.selectedIds.count) 条").font(.caption.weight(.bold))
                    Spacer()
                    Button("批量删除", role: .destructive) { confirmBatchDelete = true }
                        .font(.caption.weight(.semibold)).foregroundStyle(Theme.destructive)
                        .lineLimit(1).fixedSize(horizontal: true, vertical: false)
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(Theme.surface1)
                .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
                .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall).strokeBorder(Theme.border))
            }

            if let note = vm.notice {
                InlineBanner(text: note, tone: .success) { vm.notice = nil }
            }

            LoadStateView(
                isLoading: vm.rows.isEmpty && (vm.loading || (!vm.loadedOnce && vm.error == nil)),
                error: vm.error,
                retry: { Task { await vm.load(reset: true) } },
                hasContent: !vm.rows.isEmpty
            ) {
                if vm.filteredRows.isEmpty {
                    EmptyHint(icon: "list.bullet.rectangle", text: "暂无匹配的 ASO 关键词明细")
                } else {
                    LazyVStack(spacing: 8) {
                        HStack {
                            Text("共 \(vm.total) 条 · 当前展示 \(vm.filteredRows.count) 条")
                                .font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                            Spacer()
                            Text("点条目查看完整字段与编辑").font(.caption2).foregroundStyle(Theme.textTertiary)
                        }
                        ForEach(vm.filteredRows) { row in
                            Button {
                                if batchMode {
                                    if vm.selectedIds.contains(row.id) { vm.selectedIds.remove(row.id) }
                                    else { vm.selectedIds.insert(row.id) }
                                } else {
                                    selectedRow = row
                                }
                            } label: {
                                CardView(refined: true, padding: 12) {
                                    HStack(spacing: 10) {
                                        if batchMode {
                                            Image(systemName: vm.selectedIds.contains(row.id) ? "checkmark.square.fill" : "square")
                                                .foregroundStyle(vm.selectedIds.contains(row.id) ? Theme.accent : Theme.textTertiary)
                                        }
                                        VStack(alignment: .leading, spacing: 5) {
                                            HStack(spacing: 6) {
                                                Text(row.keywordText).font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary).lineLimit(1)
                                                Text(row.productName).font(.caption2).foregroundStyle(Theme.textTertiary).lineLimit(1)
                                                if let st = row.keyword_status, !st.isEmpty { StatusTag(asoLabel(st), color: Theme.graphite) }
                                                Spacer()
                                                Text(row.stat_date).font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                            }
                                            HStack(spacing: 12) {
                                                HStack(spacing: 3) {
                                                    Text("排名").font(.caption2).foregroundStyle(Theme.textTertiary)
                                                    Text(row.current_rank.map { "#\($0)" } ?? "—")
                                                        .font(.caption.weight(.bold)).monospacedDigit()
                                                        .foregroundStyle((row.current_rank ?? 999) <= 3 ? Theme.up : Theme.textPrimary)
                                                    if let d = row.rank_delta, d != 0 {
                                                        Text(d > 0 ? "▲\(d)" : "▼\(d.magnitude)")
                                                            .font(.caption2.weight(.semibold)).monospacedDigit()
                                                            .foregroundStyle(d > 0 ? Theme.up : Theme.down)
                                                    }
                                                }
                                                Text("量级 \(row.today_volume)").font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                                                if let idx = row.search_index {
                                                    Text("指数 \(idx)").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                                }
                                                Spacer()
                                                Text("¥\(Fmt.money(row.cost_amount))").font(.caption.weight(.semibold)).foregroundStyle(Theme.textPrimary).monospacedDigit()
                                            }
                                        }
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                if vm.hasMore {
                    Button { Task { await vm.load(reset: false) } } label: {
                        if vm.loadingMore { ProgressView().controlSize(.small) }
                        else { Text("加载更多（\(vm.rows.count)/\(vm.total)）").font(.caption.weight(.semibold)) }
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .buttonStyle(.bordered).tint(Theme.accent)
                    .disabled(vm.loading || vm.loadingMore)
                }
            }
        }
        .disabled(vm.deleting)
        .onChange(of: vm.selectedIds) { if vm.selectedIds.isEmpty { confirmBatchDelete = false } }
        .task { if !vm.loadedOnce { await vm.load(reset: true) } }
        .businessRefresh(revision: refreshTick) { await vm.load(reset: true) }
        .onChange(of: refreshTick) { _, _ in Task { await vm.load(reset: true) } }
        .alert("确认批量删除 \(vm.selectedIds.count) 条记录？", isPresented: $confirmBatchDelete) {
            Button("取消", role: .cancel) {}
            Button("确认删除", role: .destructive) {
                let ids = vm.selectedIds
                vm.selectedIds.removeAll()
                batchMode = false
                Task { await vm.batchDelete(ids) }
            }
        } message: {
            Text("\(deletionScope)\n只删除当前筛选内选中的 \(vm.selectedIds.count) 条日报。删除后无法撤销。")
        }
        .onGrowthDismiss {
            pendingEditRow = nil
            selectedRow = nil
            editingRow = nil
            showCreateSheet = false
            confirmBatchDelete = false
        }
        .sheet(item: $selectedRow, onDismiss: {
            if let next = pendingEditRow {
                pendingEditRow = nil
                editingRow = next
            }
        }) { row in
            AsoDailyMetricDetailSheet(
                row: row,
                canWrite: ability.can(.asoWrite) && !vm.actingIds.contains(row.id),
                onEdit: {
                    pendingEditRow = row
                    selectedRow = nil
                },
                onDelete: {
                    selectedRow = nil
                    Task { await vm.deleteOne(row.id) }
                }
            )
        }
        .sheet(isPresented: $showCreateSheet) {
            AsoDailyMetricEditorSheet(products: products, existing: nil) {
                Task { await vm.load(reset: true) }
            }
        }
        .sheet(item: $editingRow) { row in
            AsoDailyMetricEditorSheet(products: products, existing: row) {
                Task { await vm.load(reset: true) }
            }
        }
    }
}

private struct AsoDailyMetricDetailSheet: View {
    let row: AsoDailyMetricRow
    let canWrite: Bool
    let onEdit: () -> Void
    let onDelete: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var confirmDelete = false

    var body: some View {
        NavigationStack {
            List {
                Section("基础信息") {
                    kv("日期", row.stat_date)
                    kv("产品", row.productName)
                    kv("关键词", row.keywordText)
                    if let cat = row.keywordCategory { kv("分类", asoLabel(cat)) }
                    if let st = row.keyword_status { kv("词状态", asoLabel(st)) }
                    kv("版本", row.version.map { "v\($0)" } ?? "—")
                }
                Section("排名与热度") {
                    kv("当前排名", row.current_rank.map { "#\($0)" } ?? "—")
                    kv("昨日排名", row.yesterday_rank.map { "#\($0)" } ?? "—")
                    kv("初始排名", row.initial_rank.map { "#\($0)" } ?? "—")
                    kv("历史最佳", row.best_rank.map { "#\($0)" } ?? "—")
                    kv("排名变动", row.rank_delta.map { $0 > 0 ? "上升 +\($0)" : $0 < 0 ? "下降 \($0)" : "持平" } ?? "—")
                    kv("搜索指数", row.search_index.map(String.init) ?? "—")
                    kv("流行度", row.popularity.map(String.init) ?? "—")
                }
                Section("量级与消耗") {
                    kv("昨日量级", "\(row.yesterday_volume)")
                    kv("今日计划量级", "\(row.planned_volume)")
                    kv("今日完成量级", "\(row.today_volume)")
                    kv("消耗金额", "¥\(Fmt.money(row.cost_amount))")
                    if let src = row.source { kv("来源", asoLabel(src)) }
                    if let rm = row.remark, !rm.isEmpty { kv("备注", rm) }
                }
                if canWrite {
                    Section {
                        if row.version != nil, row.id > 0 {
                            Button("编辑此条日报") { onEdit() }.foregroundStyle(Theme.accent)
                        } else {
                            Text("缺少有效版本，请刷新后再编辑").foregroundStyle(Theme.feedbackError)
                        }
                        Button("删除此条日报", role: .destructive) { confirmDelete = true }
                    }
                }
            }
            .navigationTitle("关键词日报详情")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
            }
            .onGrowthDismiss { confirmDelete = false }
            .alert("确认删除此条 ASO 日报？", isPresented: $confirmDelete) {
                Button("取消", role: .cancel) {}
                Button("删除", role: .destructive) { onDelete() }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func kv(_ k: String, _ v: String) -> some View {
        HStack {
            Text(k).font(.subheadline).foregroundStyle(Theme.textSecondary)
            Spacer()
            Text(v).font(.subheadline.weight(.medium)).foregroundStyle(Theme.textPrimary).monospacedDigit()
        }
    }
}

private struct AsoDailyMetricEditorSheet: View {
    let products: [AsoProduct]
    let existing: AsoDailyMetricRow?
    let onSaved: () -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var statDate = Date()
    @State private var productId: Int = 0
    @State private var keywordId: Int = 0
    @State private var keywords: [AsoKeywordOption] = []
    @State private var keywordError: String?
    @State private var currentRank = ""
    @State private var yesterdayRank = ""
    @State private var searchIndex = ""
    @State private var popularity = ""
    @State private var todayVolume = "0"
    @State private var costAmount = "0"
    @State private var keywordStatus = ""
    @State private var remark = ""
    @State private var saving = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [CpsDatePreset.ymdString(statDate), String(productId), String(keywordId == keywords.first?.id ? 0 : keywordId), currentRank, yesterdayRank,
         searchIndex, popularity, todayVolume, costAmount, keywordStatus,
         remark]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        (existing.map { $0.id > 0 && $0.version != nil } ?? (productId > 0 && keywordId > 0))
            && BusinessNumber.validInteger(todayVolume) && BusinessNumber.validDecimal(costAmount)
            && [currentRank, yesterdayRank, searchIndex, popularity].allSatisfy { BusinessNumber.validInteger($0, optional: true) }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("归属维度") {
                    if let ex = existing {
                        LabeledContent("日期", value: ex.stat_date)
                        LabeledContent("产品", value: ex.productName)
                        LabeledContent("关键词", value: ex.keywordText)
                    } else {
                        DatePicker("统计日期", selection: $statDate, in: ...CpsDatePreset.todayEnd, displayedComponents: .date)
                            .environment(\.calendar, CpsDatePreset.beijingCalendar)
                            .environment(\.timeZone, CpsDatePreset.beijingCalendar.timeZone)
                        Picker("产品", selection: $productId) {
                            ForEach(products) { p in Text(p.name).tag(p.id) }
                        }
                        .task(id: productId) { await loadKeywords(productId) }
                        if let keywordError {
                            DictionaryRetry(message: keywordError) { await loadKeywords(productId) }
                        }
                        Picker("关键词", selection: $keywordId) {
                            ForEach(keywords) { k in Text(k.keyword).tag(k.id) }
                        }
                    }
                }
                Section("核心指标") {
                    numField("当前排名", text: $currentRank, keyboard: .numberPad)
                    numField("昨日排名", text: $yesterdayRank, keyboard: .numberPad)
                    numField("搜索指数", text: $searchIndex, keyboard: .numberPad)
                    numField("流行度", text: $popularity, keyboard: .numberPad)
                    numField("今日完成量级", text: $todayVolume, keyboard: .numberPad)
                    numField("消耗金额(元)", text: $costAmount, keyboard: .decimalPad)
                    TextField("关键词状态（可选）", text: $keywordStatus)
                    TextField("备注（可选）", text: $remark)
                }
                if let error {
                    Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) }
                }
            }
            .numericKeyboardDone()
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle(existing == nil ? "新增 ASO 日报" : "编辑 ASO 日报")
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
                if let ex = existing {
                    productId = ex.product_id ?? 0
                    keywordId = ex.keyword_id ?? 0
                    currentRank = ex.current_rank.map(String.init) ?? ""
                    yesterdayRank = ex.yesterday_rank.map(String.init) ?? ""
                    searchIndex = ex.search_index.map(String.init) ?? ""
                    popularity = ex.popularity.map(String.init) ?? ""
                    todayVolume = String(ex.today_volume)
                    costAmount = String(ex.cost_amount)
                    keywordStatus = ex.keyword_status ?? ""
                    remark = ex.remark ?? ""
                } else if let first = products.first {
                    productId = first.id
                }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func numField(_ label: String, text: Binding<String>, keyboard: UIKeyboardType) -> some View {
        HStack {
            Text(label)
            TextField("—", text: text).keyboardType(keyboard).multilineTextAlignment(.trailing)
        }
    }

    private func loadKeywords(_ pid: Int) async {
        keywords = []
        keywordError = nil
        keywordId = 0
        guard pid > 0 else { return }
        do {
            let list = try await API.asoKeywords(productId: pid)
            guard !Task.isCancelled, productId == pid else { return }
            keywords = list
            keywordId = list.first?.id ?? 0
            if list.isEmpty { keywordError = "该产品暂无可用关键词" }
        } catch let e {
            guard !Task.isCancelled, productId == pid else { return }
            keywordError = e.userFacingMessage ?? "关键词加载失败"
        }
    }

    private func save() async {
        guard !saving else { return }
        saving = true; error = nil
        var body: [String: JSONValue] = [:]
        // 后端 PUT /aso/daily-metrics/:id 按整行 sanitize 覆盖：编辑时先保留原记录未在表单暴露的字段，防止静默置空/归零
        if let ex = existing {
            if let v = ex.initial_rank { body["initial_rank"] = JSONValue(v) }
            if let v = ex.best_rank { body["best_rank"] = JSONValue(v) }
            body["yesterday_volume"] = JSONValue(ex.yesterday_volume)
            body["planned_volume"] = JSONValue(ex.planned_volume)
        }
        do {
            for (key, text, title) in [
                ("current_rank", currentRank, "当前排名"), ("yesterday_rank", yesterdayRank, "昨日排名"),
                ("search_index", searchIndex, "搜索指数"), ("popularity", popularity, "流行度")
            ] where !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                body[key] = .int(try BusinessNumber.integer(text, title))
            }
            body["today_volume"] = .int(try BusinessNumber.integer(todayVolume, "今日完成量级"))
            body["cost_amount"] = .double(try BusinessNumber.decimal(costAmount, "消耗金额"))
            if !keywordStatus.isEmpty { body["keyword_status"] = .string(keywordStatus) }
            body["remark"] = .string(remark)
            if let ex = existing {
                guard let version = ex.version, ex.id > 0 else {
                    error = "缺少有效版本，请刷新后再编辑"; saving = false; return
                }
                body["version"] = .int(version)
                _ = try await API.asoUpdateDailyMetric(ex.id, body: body)
            } else {
                guard productId > 0, keywordId > 0 else {
                    error = "请先选择产品和关键词"; saving = false; return
                }
                body["create_only"] = .bool(true)
                body["stat_date"] = JSONValue(CpsDatePreset.ymdString(statDate))
                body["product_id"] = JSONValue(productId)
                body["keyword_id"] = JSONValue(keywordId)
                _ = try await API.asoCreateDailyMetric(body)
            }
            onSaved()
            dismiss()
        } catch let e {
            error = e.userFacingMessage
        }
        saving = false
    }
}

// MARK: - Tab 3: 关键词优化分析（全量词表 + 排序 + 点击打开倒 Y 轴历史曲线）

@MainActor
@Observable
final class AsoKeywordAnalysisTabVM {
    enum SortBy: String, CaseIterable, Identifiable {
        case rankAsc, deltaDesc, deltaAsc, indexDesc
        var id: String { rawValue }
        var title: String {
            switch self {
            case .rankAsc: return "排名升序"
            case .deltaDesc: return "涨幅最大"
            case .deltaAsc: return "跌幅最大"
            case .indexDesc: return "指数最高"
            }
        }
    }

    @ObservationIgnored private var generation = 0
    var productId: Int? { didSet { if oldValue != productId { rows = []; generation += 1 } } }
    var rangeDays = 7 { didSet { if oldValue != rangeDays { rows = []; generation += 1 } } }
    var search = ""
    var sortBy: SortBy = .rankAsc
    var rows: [AsoKeywordAnalysisRow] = []
    var loading = false
    var error: String?

    var startDate: String { CpsDatePreset.addDays(endDate, -(rangeDays - 1)) }
    var endDate: String { CpsDatePreset.ymdString(Date()) }

    var risenCount: Int { rows.filter { ($0.rank_delta ?? 0) > 0 }.count }
    var fallenCount: Int { rows.filter { ($0.rank_delta ?? 0) < 0 }.count }
    var flatCount: Int { rows.filter { ($0.rank_delta ?? 0) == 0 && $0.rank_delta != nil }.count }

    var displayRows: [AsoKeywordAnalysisRow] {
        let q = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let filtered = q.isEmpty ? rows : rows.filter { $0.keyword.localizedCaseInsensitiveContains(q) }
        return filtered.sorted { a, b in
            switch sortBy {
            case .rankAsc:
                return (a.rank ?? Int.max) < (b.rank ?? Int.max)
            case .deltaDesc:
                return (a.rank_delta ?? Int.min) > (b.rank_delta ?? Int.min)
            case .deltaAsc:
                return (a.rank_delta ?? Int.max) < (b.rank_delta ?? Int.max)
            case .indexDesc:
                return (a.search_index ?? -1) > (b.search_index ?? -1)
            }
        }
    }

    func load() async {
        generation += 1
        let request = generation
        guard let pid = productId else { loading = false; return }
        loading = rows.isEmpty; error = nil
        defer { if request == generation { loading = false } }
        do {
            let result = try await API.asoKeywordAnalysis(productId: pid, startDate: startDate, endDate: endDate)
            guard request == generation, !Task.isCancelled else { return }
            rows = result
        } catch let e {
            guard request == generation, !Task.isCancelled else { return }
            if e.invalidatesVisibleData { rows = [] }
            error = e.userFacingMessage
        }
    }
}

private struct AsoKeywordAnalysisTabView: View {
    let products: [AsoProduct]
    let refreshTick: Int
    @State private var vm = AsoKeywordAnalysisTabVM()
    @State private var historyTarget: AsoKeywordAnalysisRow?

    var body: some View {
        VStack(spacing: 12) {
            CardView(refined: true, padding: 12) {
                VStack(spacing: 10) {
                    AdaptiveRow(spacing: 8) {
                        Menu {
                            ForEach(products) { p in
                                Button(p.name) {
                                    vm.productId = p.id
                                    Task { await vm.load() }
                                }
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Text(products.first(where: { $0.id == vm.productId })?.name ?? "选择产品")
                                    .font(.caption.weight(.semibold)).lineLimit(1)
                                Image(systemName: "chevron.down").font(.caption2)
                            }
                            .padding(.horizontal, 10).touchTarget()
                            .background(Theme.surface1).foregroundStyle(Theme.textPrimary)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                        }

                        PresetChipBar(values: [7, 14, 30], selection: vm.rangeDays, title: { $0 == 0 ? "全部" : "近\($0)天" }) { days in
                            vm.rangeDays = days
                            Task { await vm.load() }
                        }
                    }

                    HStack(spacing: 8) {
                        HStack(spacing: 6) {
                            Image(systemName: "magnifyingglass").font(.caption).foregroundStyle(Theme.textTertiary)
                            TextField("搜索关键词", text: $vm.search).font(.caption).textInputAutocapitalization(.never)
                        }
                        .padding(.horizontal, 8).touchTarget()
                        .background(Theme.surface1)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                        .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))

                        Menu {
                            ForEach(AsoKeywordAnalysisTabVM.SortBy.allCases) { s in
                                Button(s.title) { vm.sortBy = s }
                            }
                        } label: {
                            Label(vm.sortBy.title, systemImage: "arrow.up.arrow.down")
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 9).touchTarget()
                                .background(Theme.surface1).foregroundStyle(Theme.textPrimary)
                                .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                                .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                        }
                    }
                }
            }

            if !vm.rows.isEmpty {
                HStack(spacing: 12) {
                    Text("共 \(vm.rows.count) 词").font(.caption.weight(.bold)).monospacedDigit()
                    Text("上升 \(vm.risenCount)").font(.caption.weight(.semibold)).foregroundStyle(Theme.up).monospacedDigit()
                    Text("下降 \(vm.fallenCount)").font(.caption.weight(.semibold)).foregroundStyle(Theme.down).monospacedDigit()
                    Text("持平 \(vm.flatCount)").font(.caption).foregroundStyle(Theme.textTertiary).monospacedDigit()
                    Spacer()
                    Text("点词看历史走势").font(.caption2).foregroundStyle(Theme.textTertiary)
                }
                .padding(.horizontal, 4)
            }

            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load() } }, hasContent: !vm.rows.isEmpty) {
                if vm.displayRows.isEmpty {
                    EmptyHint(icon: "magnifyingglass", text: "该区间暂无关键词优化对比数据")
                } else {
                    LazyVStack(spacing: 8) {
                        ForEach(vm.displayRows) { row in
                            Button {
                                guard row.keyword_id != nil, vm.productId != nil else { return }
                                historyTarget = row
                            } label: {
                                CardView(refined: true, padding: 12) {
                                    HStack(spacing: 10) {
                                        VStack(alignment: .leading, spacing: 4) {
                                            Text(row.keyword).font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary).lineLimit(1)
                                            HStack(spacing: 10) {
                                                Text("期初 \(row.start_rank.map { "#\($0)" } ?? "—") → 期末 \(row.end_rank.map { "#\($0)" } ?? "—")")
                                                    .font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                                                if let idx = row.search_index {
                                                    Text("指数 \(idx)").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                                }
                                                if let pop = row.popularity {
                                                    Text("流行 \(pop)").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                                }
                                            }
                                        }
                                        Spacer()
                                        VStack(alignment: .trailing, spacing: 2) {
                                            Text(row.rank.map { "#\($0)" } ?? "—")
                                                .font(.headline.weight(.bold)).monospacedDigit()
                                                .foregroundStyle((row.rank ?? 999) <= 3 ? Theme.up : Theme.textPrimary)
                                            if let d = row.rank_delta {
                                                Text(d > 0 ? "▲+\(d)" : d < 0 ? "▼\(d)" : "持平")
                                                    .font(.caption2.weight(.bold)).monospacedDigit()
                                                    .foregroundStyle(d > 0 ? Theme.up : d < 0 ? Theme.down : Theme.textTertiary)
                                            }
                                        }
                                        Image(systemName: "chevron.right").font(.caption2).foregroundStyle(Theme.textTertiary)
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
        .onChange(of: products.count, initial: true) { _, _ in
            if vm.productId == nil, let first = products.first {
                vm.productId = first.id
                Task { await vm.load() }
            }
        }
        .businessRefresh(revision: refreshTick) { await vm.load() }
        .onChange(of: refreshTick) { _, _ in Task { await vm.load() } }
        .onGrowthDismiss { historyTarget = nil }
        .sheet(item: $historyTarget) { row in
            if let pid = vm.productId, let kid = row.keyword_id {
                AsoKeywordHistorySheet(productId: pid, keywordId: kid, keywordName: row.keyword, startDate: vm.startDate, endDate: vm.endDate)
            }
        }
    }
}

private struct AsoKeywordHistorySheet: View {
    let productId: Int
    let keywordId: Int
    let keywordName: String
    let startDate: String
    let endDate: String
    @Environment(\.dismiss) private var dismiss
    @State private var data: AsoKeywordHistoryResponse?
    @State private var loading = true
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                LoadStateView(isLoading: loading, error: error, retry: { Task { await load() } }, hasContent: data != nil) {
                    if let d = data {
                        VStack(spacing: 14) {
                            let segmented: [(seg: Int, date: String, rank: Int)] = {
                                var out: [(Int, String, Int)] = []
                                var seg = 0
                                var lastObservedDate: String? = nil
                                for pt in d.points {
                                    if let r = pt.rank, r > 0 {
                                        // 后端缺失日不返回行：检测日历非连续（跳天）也自动递增 seg 断线
                                        if let prev = lastObservedDate, CpsDatePreset.addDays(prev, 1) != pt.date {
                                            seg += 1
                                        }
                                        out.append((seg, pt.date, r))
                                        lastObservedDate = pt.date
                                    } else {
                                        seg += 1
                                        lastObservedDate = nil
                                    }
                                }
                                return out
                            }()
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 10) {
                                    HStack {
                                        SectionTitle(text: "排名历史曲线（越靠上排名越高）")
                                        Text("\(startDate.dropFirst(5)) ~ \(endDate.dropFirst(5))")
                                            .font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                    }
                                    if segmented.count > 1 {
                                        Chart(segmented, id: \.date) { item in
                                            LineMark(
                                                x: .value("日期", String(item.date.suffix(5))),
                                                y: .value("排名", item.rank),
                                                series: .value("段", "seg-\(item.seg)")
                                            )
                                            .foregroundStyle(Theme.up)
                                            .lineStyle(StrokeStyle(lineWidth: 2.2))
                                            PointMark(x: .value("日期", String(item.date.suffix(5))), y: .value("排名", item.rank))
                                                .foregroundStyle(item.rank <= 3 ? Theme.up : Theme.graphite)
                                        }
                                        // 倒置 Y 轴：排名 #1 在顶部，缺失日自动断线
                                        .chartYScale(domain: .automatic(includesZero: false, reversed: true))
                                        .chartXAxis {
                                            let tickSet = Set(ChartAxis.thinned(segmented.map { String($0.date.suffix(5)) }, maxCount: 5))
                                            AxisMarks { val in
                                                if let s = val.as(String.self), tickSet.contains(s) {
                                                    AxisValueLabel { Text(s).font(.caption2).monospacedDigit() }
                                                }
                                            }
                                        }
                                        .chartYAxis {
                                            AxisMarks(position: .leading) { v in
                                                AxisGridLine()
                                                AxisValueLabel {
                                                    if let n = v.as(Int.self) { Text("#\(n)").font(.caption2).monospacedDigit() }
                                                }
                                            }
                                        }
                                        .frame(height: 210)
                                        Text("注：排名数字越小越靠前（#1 为榜首）；无数据日期自动断线，不补零。").font(.caption2).foregroundStyle(Theme.textTertiary)
                                    } else {
                                        EmptyHint(icon: "chart.xyaxis.line", text: "有效观测点不足 2 天，暂无法绘制走势线")
                                    }
                                }
                            }
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 8) {
                                    SectionTitle(text: "逐日观测明细（\(d.points.count) 天）")
                                    let reversedPoints = Array(d.points.reversed())
                                    ForEach(reversedPoints) { pt in
                                        HStack {
                                            Text(pt.date).font(.caption.weight(.semibold)).monospacedDigit()
                                            Spacer()
                                            Text(pt.rank.map { "#\($0)" } ?? "未上榜")
                                                .font(.subheadline.weight(.bold)).monospacedDigit()
                                                .foregroundStyle((pt.rank ?? 999) <= 3 ? Theme.up : Theme.textPrimary)
                                            if let idx = pt.search_index {
                                                Text("指数 \(idx)").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                            }
                                        }
                                        if pt.id != reversedPoints.last?.id { Divider() }
                                    }
                                }
                            }
                        }
                        .padding(16)
                    }
                }
            }
            .background(Theme.bgLayout)
            .navigationTitle("词走势 · \(keywordName)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
            }
            .task { await load() }
        }
        .formSheet()
        .refinedSurface()
    }

    private func load() async {
        loading = true; error = nil
        do {
            data = try await API.asoKeywordHistory(productId: productId, keywordId: keywordId, startDate: startDate, endDate: endDate)
        } catch let e { error = e.userFacingMessage }
        loading = false
    }
}

// MARK: - Tab 4: 关键词覆盖（基线覆盖列表 + 录入/更新）

private struct AsoBaselineTabView: View {
    let products: [AsoProduct]
    let refreshTick: Int
    @Environment(\.ability) private var ability
    @State private var selectedProductId: Int? = nil
    @State private var generation = 0
    @State private var rows: [AsoBaselineMetricRow] = []
    @State private var loading = false
    @State private var error: String?
    @State private var showCreate = false
    @State private var editingRow: AsoBaselineMetricRow?

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                Menu {
                    Button("全部产品") { selectedProductId = nil; rows = []; Task { await load() } }
                    ForEach(products) { p in Button(p.name) { selectedProductId = p.id; rows = []; Task { await load() } } }
                } label: {
                    HStack(spacing: 4) {
                        Text(products.first(where: { $0.id == selectedProductId })?.name ?? "全部产品").font(.caption.weight(.semibold))
                        Image(systemName: "chevron.down").font(.caption2)
                    }
                    .padding(.horizontal, 10).touchTarget()
                    .background(Theme.bgCard).foregroundStyle(Theme.textPrimary)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                }
                Spacer()
                if ability.can(.asoWrite) {
                    Button { showCreate = true } label: {
                        Label("录入覆盖", systemImage: "plus")
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 10).touchTarget()
                            .background(Theme.accent).foregroundStyle(Theme.accentFg)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    }
                    .buttonStyle(.plain)
                }
            }

            LoadStateView(isLoading: loading, error: error, retry: { Task { await load() } }, hasContent: !rows.isEmpty) {
                if rows.isEmpty {
                    EmptyHint(icon: "square.grid.3x3", text: "暂无关键词覆盖基础记录")
                } else {
                    LazyVStack(spacing: 10) {
                        ForEach(rows) { r in
                            CardView(refined: true, padding: 12) {
                                VStack(alignment: .leading, spacing: 8) {
                                    HStack {
                                        Text(r.productName).font(.subheadline.weight(.bold))
                                        Text(r.stat_date).font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                        Spacer()
                                        if ability.can(.asoWrite) {
                                            Button("编辑") { editingRow = r }
                                                .font(.caption.weight(.semibold)).foregroundStyle(Theme.accent)
                                        }
                                    }
                                    LazyVGrid(columns: .adaptiveTiles(minimum: 110), spacing: 8) {
                                        covCell("总覆盖", r.keyword_coverage.map(String.init) ?? "—")
                                        covCell("有效覆盖", r.effective_keyword_coverage.map(String.init) ?? "—")
                                        covCell("有效 T3", r.effective_t3_keywords.map(String.init) ?? "—", highlight: true)
                                        covCell("有效 T10", r.effective_t10_keywords.map(String.init) ?? "—")
                                        covCell("总榜", r.overall_rank.map { "#\($0)" } ?? "—")
                                        covCell("分类榜", r.category_rank.map { "#\($0)" } ?? "—")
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
        .onGrowthDismiss { showCreate = false; editingRow = nil }
        .sheet(isPresented: $showCreate) {
            AsoBaselineEditorSheet(products: products, existing: nil) { Task { await load() } }
        }
        .sheet(item: $editingRow) { row in
            AsoBaselineEditorSheet(products: products, existing: row) { Task { await load() } }
        }
    }

    private func covCell(_ label: String, _ value: String, highlight: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption2).foregroundStyle(Theme.textTertiary)
            Text(value).font(.footnote.weight(.bold)).foregroundStyle(highlight ? Theme.up : Theme.textPrimary).monospacedDigit()
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface1)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
    }

    private func load() async {
        generation += 1
        let request = generation
        let product = selectedProductId
        loading = rows.isEmpty; error = nil
        defer { if request == generation { loading = false } }
        do {
            let result = try await API.asoBaselineMetrics(productIds: product.map { [$0] } ?? [])
            guard request == generation, product == selectedProductId, !Task.isCancelled else { return }
            rows = result
        } catch let e {
            guard request == generation, product == selectedProductId, !Task.isCancelled else { return }
            if e.invalidatesVisibleData { rows = [] }
            error = e.userFacingMessage
        }
    }
}

private struct AsoBaselineEditorSheet: View {
    let products: [AsoProduct]
    let existing: AsoBaselineMetricRow?
    let onSaved: () -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var productId: Int = 0
    @State private var statDate = Date()
    @State private var keywordCoverage = ""
    @State private var effectiveCoverage = ""
    @State private var effectiveT3 = ""
    @State private var effectiveT10 = ""
    @State private var overallRank = ""
    @State private var categoryRank = ""
    @State private var remark = ""
    @State private var saving = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [String(productId), CpsDatePreset.ymdString(statDate), keywordCoverage, effectiveCoverage, effectiveT3,
         effectiveT10, overallRank, categoryRank, remark]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        productId > 0 && [keywordCoverage, effectiveCoverage, effectiveT3, effectiveT10, overallRank, categoryRank]
            .allSatisfy { BusinessNumber.validInteger($0, optional: true) }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("基础信息") {
                    if let existing {
                        LabeledContent("产品", value: existing.productName)
                        LabeledContent("统计日期", value: existing.stat_date)
                    } else {
                        Picker("产品", selection: $productId) {
                            ForEach(products) { p in Text(p.name).tag(p.id) }
                        }
                        DatePicker("统计日期", selection: $statDate, in: ...CpsDatePreset.todayEnd, displayedComponents: .date)
                            .environment(\.calendar, CpsDatePreset.beijingCalendar)
                            .environment(\.timeZone, CpsDatePreset.beijingCalendar.timeZone)
                    }
                }
                Section("覆盖与榜单") {
                    numField("总覆盖词数", $keywordCoverage)
                    numField("有效覆盖词数", $effectiveCoverage)
                    numField("有效 T3 词数", $effectiveT3)
                    numField("有效 T10 词数", $effectiveT10)
                    numField("总榜排名", $overallRank)
                    numField("分类榜排名", $categoryRank)
                    TextField("备注", text: $remark)
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
            }
            .numericKeyboardDone()
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle(existing == nil ? "录入覆盖基线" : "更新覆盖基线")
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
                if let ex = existing {
                    productId = ex.product_id ?? ex.product?.id ?? 0
                    keywordCoverage = ex.keyword_coverage.map(String.init) ?? ""
                    effectiveCoverage = ex.effective_keyword_coverage.map(String.init) ?? ""
                    effectiveT3 = ex.effective_t3_keywords.map(String.init) ?? ""
                    effectiveT10 = ex.effective_t10_keywords.map(String.init) ?? ""
                    overallRank = ex.overall_rank.map(String.init) ?? ""
                    categoryRank = ex.category_rank.map(String.init) ?? ""
                    remark = ex.remark ?? ""
                } else {
                    productId = products.first?.id ?? 0
                }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func numField(_ title: String, _ binding: Binding<String>) -> some View {
        HStack {
            Text(title)
            TextField("—", text: binding).keyboardType(.numberPad).multilineTextAlignment(.trailing)
        }
    }

    private func save() async {
        guard !saving else { return }
        let date = existing?.stat_date ?? CpsDatePreset.ymdString(statDate)
        guard productId > 0, let parsed = CpsDatePreset.date(from: date), CpsDatePreset.ymdString(parsed) == date else {
            error = "请核对产品和日期，原记录维度不完整时无法保存"
            return
        }
        saving = true; error = nil
        var body: [String: JSONValue] = [
            "product_id": .int(productId), "stat_date": .string(date),
            "source": .string("manual"), "remark": .string(remark)
        ]
        do {
            for (key, value, title) in [
                ("keyword_coverage", keywordCoverage, "总覆盖词数"),
                ("effective_keyword_coverage", effectiveCoverage, "有效覆盖词数"),
                ("effective_t3_keywords", effectiveT3, "有效 T3 词数"),
                ("effective_t10_keywords", effectiveT10, "有效 T10 词数"),
                ("overall_rank", overallRank, "总榜排名"),
                ("category_rank", categoryRank, "分类榜排名")
            ] {
                if !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    body[key] = .int(try BusinessNumber.integer(value, title))
                } else if existing != nil {
                    body[key] = .null
                }
            }
            _ = try await API.asoUpsertBaselineMetric(body)
            onSaved(); dismiss()
        } catch let e { error = e.userFacingMessage }
        saving = false
    }
}

// MARK: - Tab 5: 覆盖分析（5 维首尾对比 + 多系列趋势图）

private struct AsoCoverageAnalysisTabView: View {
    let products: [AsoProduct]
    let refreshTick: Int
    @State private var productId: Int? = nil
    @State private var rangeDays = 14
    @State private var generation = 0
    @State private var data: AsoCoverageAnalysisResponse?
    @State private var loading = false
    @State private var error: String?

    private var endDate: String { CpsDatePreset.ymdString(Date()) }
    private var startDate: String { CpsDatePreset.addDays(endDate, -(rangeDays - 1)) }

    var body: some View {
        VStack(spacing: 12) {
            AdaptiveRow(spacing: 8) {
                Menu {
                    ForEach(products) { p in Button(p.name) { productId = p.id; data = nil; Task { await load() } } }
                } label: {
                    HStack(spacing: 4) {
                        Text(products.first(where: { $0.id == productId })?.name ?? "选择产品").font(.caption.weight(.semibold))
                        Image(systemName: "chevron.down").font(.caption2)
                    }
                    .padding(.horizontal, 10).touchTarget()
                    .background(Theme.bgCard).foregroundStyle(Theme.textPrimary)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                }
                PresetChipBar(values: [7, 14, 30], selection: rangeDays, title: { $0 == 0 ? "全部" : "近\($0)天" }) { days in
                    rangeDays = days
                    data = nil
                    Task { await load() }
                }
            }

            LoadStateView(isLoading: loading, error: error, retry: { Task { await load() } }, hasContent: data != nil) {
                if let d = data {
                    VStack(spacing: 14) {
                        if let cmp = d.compare, let s = cmp.start, let e = cmp.end, let dl = cmp.delta {
                            let bothHaveData = s.has_data && e.has_data
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 10) {
                                    SectionTitle(text: "首尾对比（\(startDate.dropFirst(5)) → \(endDate.dropFirst(5))）")
                                    if !bothHaveData {
                                        Text("期初或期末缺少覆盖观测，暂不计算区间涨跌差值").font(.caption2).foregroundStyle(Theme.textTertiary)
                                    }
                                    LazyVGrid(columns: .adaptiveTiles(minimum: 148), spacing: 8) {
                                        KpiDeltaTile(label: "覆盖词数", value: e.has_data ? "\(e.covered)" : "—", sub: "期初 \(s.has_data ? "\(s.covered)" : "—")", deltaText: bothHaveData ? fmtDelta(dl.covered) : nil, deltaValue: bothHaveData ? Double(dl.covered) : nil)
                                        KpiDeltaTile(label: "T1 词数", value: e.has_data ? "\(e.t1)" : "—", sub: "期初 \(s.has_data ? "\(s.t1)" : "—")", deltaText: bothHaveData ? fmtDelta(dl.t1) : nil, deltaValue: bothHaveData ? Double(dl.t1) : nil, valueColor: Theme.up)
                                        KpiDeltaTile(label: "T3 词数", value: e.has_data ? "\(e.t3)" : "—", sub: "期初 \(s.has_data ? "\(s.t3)" : "—")", deltaText: bothHaveData ? fmtDelta(dl.t3) : nil, deltaValue: bothHaveData ? Double(dl.t3) : nil, valueColor: Theme.up)
                                        KpiDeltaTile(label: "T10 词数", value: e.has_data ? "\(e.t10)" : "—", sub: "期初 \(s.has_data ? "\(s.t10)" : "—")", deltaText: bothHaveData ? fmtDelta(dl.t10) : nil, deltaValue: bothHaveData ? Double(dl.t10) : nil)
                                        KpiDeltaTile(label: "词库总数", value: e.has_data ? "\(e.total)" : "—", sub: "期初 \(s.has_data ? "\(s.total)" : "—")", deltaText: bothHaveData ? fmtDelta(dl.total) : nil, deltaValue: bothHaveData ? Double(dl.total) : nil)
                                    }
                                }
                            }
                        }

                        if d.detail.count > 1 {
                            CardView(refined: true) {
                                VStack(alignment: .leading, spacing: 10) {
                                    SectionTitle(text: "覆盖走势曲线")
                                    Chart {
                                        ForEach(d.detail.filter(\.has_data)) { pt in
                                            let day = String(pt.date.suffix(5))
                                            LineMark(x: .value("日期", day), y: .value("词数", pt.covered), series: .value("维度", "覆盖"))
                                                .foregroundStyle(Theme.graphite)
                                            LineMark(x: .value("日期", day), y: .value("词数", pt.t10), series: .value("维度", "T10"))
                                                .foregroundStyle(Theme.upSoft)
                                            LineMark(x: .value("日期", day), y: .value("词数", pt.t3), series: .value("维度", "T3"))
                                                .foregroundStyle(Theme.up)
                                            LineMark(x: .value("日期", day), y: .value("词数", pt.t1), series: .value("维度", "T1"))
                                                .foregroundStyle(Theme.heatUp(5))
                                        }
                                    }
                                    .chartFrame(190, regularScale: 1.35)
                                    .chartXAxis {
                                        let tickSet = Set(ChartAxis.thinned(d.detail.map { String($0.date.suffix(5)) }, maxCount: 5))
                                        AxisMarks { val in
                                            if let s = val.as(String.self), tickSet.contains(s) {
                                                AxisValueLabel { Text(s).font(.caption2).monospacedDigit() }
                                            }
                                        }
                                    }
                                    HStack(spacing: 12) {
                                        legendDot(Theme.graphite, "覆盖")
                                        legendDot(Theme.upSoft, "T10")
                                        legendDot(Theme.up, "T3")
                                        legendDot(Theme.heatUp(5), "T1")
                                    }.font(.caption2).foregroundStyle(Theme.textTertiary)
                                }
                            }
                        } else {
                            EmptyHint(icon: "waveform.path.ecg", text: "区间内少于 2 天覆盖记录")
                        }
                    }
                }
            }
        }
        .onChange(of: products.count, initial: true) { _, _ in
            if productId == nil, let first = products.first {
                productId = first.id
                Task { await load() }
            }
        }
        .businessRefresh(revision: refreshTick) { await load() }
        .onChange(of: refreshTick) { _, _ in Task { await load() } }
    }

    private func fmtDelta(_ v: Int) -> String { v > 0 ? "+\(v)" : "\(v)" }
    private func legendDot(_ color: Color, _ label: String) -> some View {
        HStack(spacing: 4) { Circle().fill(color).frame(width: 7, height: 7); Text(label) }
    }

    private func load() async {
        generation += 1
        let request = generation
        let days = rangeDays
        guard let pid = productId else { loading = false; data = nil; return }
        loading = data == nil; error = nil
        defer { if request == generation { loading = false } }
        do {
            let result = try await API.asoCoverageAnalysis(productId: pid, startDate: startDate, endDate: endDate)
            guard request == generation, pid == productId, days == rangeDays, !Task.isCancelled else { return }
            data = result
        } catch let e {
            guard request == generation, pid == productId, days == rangeDays, !Task.isCancelled else { return }
            if e.invalidatesVisibleData { data = nil }
            error = e.userFacingMessage
        }
    }
}

// MARK: - Tab 6: ASO 日报导入（.fileImporter 预检 + 正式导入）

private struct AsoDailyImportTabView: View {
    private struct ConfirmedPreview {
        let fileName: String
        let mimeType: String
        let fileData: Data
        let productId: Int?
        let result: AsoImportPreviewResult
    }

    let products: [AsoProduct]
    @State private var defaultProductId: Int = 0
    @State private var showImporter = false
    @State private var pickedFile: (name: String, mime: String, data: Data)?
    @State private var confirmedPreview: ConfirmedPreview?
    @State private var commitResult: AsoImportCommitResult?
    @State private var showImportErrors = false
    @State private var showPreviewErrors = false
    @State private var busy = false
    @State private var previewGen = 0
    @State private var error: String?

    private static let maxFileBytes = 20 * 1024 * 1024 // 20 MiB 上限

    private static var allowedTypes: [UTType] {
        var types: [UTType] = [.commaSeparatedText, .spreadsheet]
        if let xlsx = UTType(filenameExtension: "xlsx") { types.append(xlsx) }
        return types
    }

    var body: some View {
        VStack(spacing: 14) {
            CardView(refined: true) {
                VStack(alignment: .leading, spacing: 12) {
                    SectionTitle(text: "ASO 日报 Excel / CSV 导入")
                    Text("先预检文件，确认后导入。")
                        .font(.caption).foregroundStyle(Theme.textSecondary)

                    HStack {
                        Text("默认归属产品").font(.subheadline)
                        Spacer()
                        Picker("默认产品", selection: $defaultProductId) {
                            ForEach(products) { p in Text(p.name).tag(p.id) }
                        }
                        .labelsHidden()
                        .onChange(of: defaultProductId) { _, _ in
                            // 切换默认产品后无论是否已有旧预检或正在预检，立即作废旧代际并重预检
                            previewGen += 1
                            confirmedPreview = nil
                            if let f = pickedFile {
                                Task { await runPreview(file: f) }
                            }
                        }
                    }

                    Button {
                        showImporter = true
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "doc.badge.plus")
                            Text(pickedFile == nil ? "选择 .xlsx / .csv 日报文件" : "重选文件")
                                .font(.subheadline.weight(.semibold))
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 12)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(Theme.accent).foregroundStyle(Theme.accentFg)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)

                    if let f = pickedFile {
                        Text("当前文件：\(f.name)（\(ByteCountFormatter.string(fromByteCount: Int64(f.data.count), countStyle: .file))）")
                            .font(.caption2).foregroundStyle(Theme.textTertiary).lineLimit(2)
                    }
                }
            }

            if busy {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("正在解析与校验文件…").font(.caption).foregroundStyle(Theme.textSecondary)
                }
                .padding(16)
            }

            if let error {
                InlineBanner(text: error, tone: .warning) { self.error = nil }
            }

            if let commitResult {
                let failures = max(commitResult.error, commitResult.errors.count)
                InlineBanner(
                    text: "共 \(commitResult.total) 行 · 成功 \(commitResult.success) · 跳过 \(commitResult.skip) · 忽略 \(commitResult.ignored_count)",
                    tone: failures == 0 ? .success : .warning
                ) { self.commitResult = nil }
                if failures > 0 {
                    CompactReportButton(title: "导入异常", summary: "\(failures) 条 · 点击查看",
                                        icon: "exclamationmark.circle", tone: Theme.feedbackError) {
                        showImportErrors = true
                    }
                    .sheet(isPresented: $showImportErrors) {
                        CompactReportSheet(title: "导入异常") {
                            if commitResult.errors.isEmpty {
                                Text("共 \(failures) 条异常，服务端未返回明细。").font(.subheadline)
                            } else {
                                LazyVStack(alignment: .leading, spacing: 12) {
                                    ForEach(Array(commitResult.errors.enumerated()), id: \.offset) { _, error in
                                        Text(error).font(.subheadline).foregroundStyle(Theme.textPrimary)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if let cp = confirmedPreview {
                let pv = cp.result
                CardView(refined: true) {
                    VStack(alignment: .leading, spacing: 12) {
                        SectionTitle(text: "预检结果")
                        if let pid = cp.productId, let pname = products.first(where: { $0.id == pid })?.name {
                            Text("本次预检绑定：\(cp.fileName) · 默认产品「\(pname)」")
                                .font(.caption2).foregroundStyle(Theme.textTertiary)
                        }
                        LazyVGrid(columns: .adaptiveTiles(minimum: 148), spacing: 8) {
                            KpiDeltaTile(label: "总行数", value: "\(pv.total_rows)")
                            KpiDeltaTile(label: "将新增", value: "\(pv.create)", valueColor: Theme.up)
                            KpiDeltaTile(label: "将更新", value: "\(pv.update)")
                            KpiDeltaTile(label: "已忽略", value: "\(pv.ignored_rows)")
                        }
                        if !pv.errors.isEmpty {
                            CompactReportButton(title: "校验异常", summary: "\(pv.errors.count) 条 · 点击查看",
                                                icon: "exclamationmark.circle", tone: Theme.feedbackError) {
                                showPreviewErrors = true
                            }
                            .sheet(isPresented: $showPreviewErrors) {
                                CompactReportSheet(title: "校验异常") {
                                    Text(cp.fileName).font(.footnote).foregroundStyle(Theme.textSecondary)
                                    LazyVStack(alignment: .leading, spacing: 12) {
                                        ForEach(Array(pv.errors.enumerated()), id: \.offset) { _, error in
                                            Text("\(error.row.map { "第 \($0) 行 · " } ?? "")\(error.message)")
                                                .font(.subheadline).foregroundStyle(Theme.textPrimary)
                                        }
                                    }
                                }
                            }
                        }
                        if !pv.sample.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("样例预览（前 \(pv.sample.count) 行）").font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                                ForEach(pv.sample.prefix(6)) { s in
                                    HStack {
                                        Text(s.stat_date ?? "—").font(.caption2).monospacedDigit()
                                        Text(s.keyword ?? "—").font(.caption.weight(.semibold)).lineLimit(1)
                                        Spacer()
                                        Text(s.current_rank.map { "#\($0)" } ?? "—").font(.caption2).monospacedDigit()
                                        if let act = s.action { StatusTag(asoLabel(act), color: Theme.graphite) }
                                    }
                                }
                            }
                        }
                        if pv.can_commit {
                            StatusButton(title: "确认正式导入（\(pv.create + pv.update) 条）", successText: "导入完成", icon: "checkmark.circle") {
                                try await commitImport(cp)
                            }
                        }
                    }
                }
            }
        }
        .onAppear {
            if defaultProductId == 0, let first = products.first { defaultProductId = first.id }
        }
        .onGrowthDismiss {
            showImporter = false
            showImportErrors = false
            showPreviewErrors = false
        }
        .fileImporter(isPresented: $showImporter, allowedContentTypes: Self.allowedTypes, allowsMultipleSelection: false) { result in
            switch result {
            case .success(let urls):
                guard let url = urls.first else { return }
                Task { await handlePicked(url) }
            case .failure(let e):
                error = e.localizedDescription
            }
        }
    }

    private func handlePicked(_ url: URL) async {
        error = nil; confirmedPreview = nil; commitResult = nil
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }
        do {
            let values = try? url.resourceValues(forKeys: [.fileSizeKey])
            if let sz = values?.fileSize, sz > Self.maxFileBytes {
                error = "文件超过 20 MB 上限，请拆分后导入"
                return
            }
            let data = try Data(contentsOf: url)
            if data.count > Self.maxFileBytes {
                error = "文件超过 20 MB 上限，请拆分后导入"
                return
            }
            let name = url.lastPathComponent
            let mime = name.lowercased().hasSuffix(".csv")
                ? "text/csv"
                : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            let file = (name: name, mime: mime, data: data)
            pickedFile = file
            await runPreview(file: file)
        } catch let e {
            error = e.userFacingMessage
        }
    }

    private func runPreview(file: (name: String, mime: String, data: Data)) async {
        previewGen += 1
        let req = previewGen
        busy = true; error = nil; confirmedPreview = nil
        let targetPid: Int? = defaultProductId > 0 ? defaultProductId : nil
        defer { if req == previewGen { busy = false } }
        do {
            let res = try await API.asoPreviewDailyImport(
                fileName: file.name,
                mimeType: file.mime,
                fileData: file.data,
                defaultProductId: targetPid
            )
            guard req == previewGen, !Task.isCancelled else { return }
            confirmedPreview = ConfirmedPreview(
                fileName: file.name,
                mimeType: file.mime,
                fileData: file.data,
                productId: targetPid,
                result: res
            )
        } catch let e {
            guard req == previewGen, !Task.isCancelled else { return }
            error = e.userFacingMessage
        }
    }

    private func commitImport(_ snapshot: ConfirmedPreview) async throws {
        let res = try await API.asoCommitDailyImport(
            fileName: snapshot.fileName,
            mimeType: snapshot.mimeType,
            fileData: snapshot.fileData,
            defaultProductId: snapshot.productId
        )
        commitResult = res
        confirmedPreview = nil
    }
}
