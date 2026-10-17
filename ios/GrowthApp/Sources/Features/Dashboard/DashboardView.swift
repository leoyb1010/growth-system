import SwiftUI
import Charts

@MainActor
final class DashboardVM: ObservableObject {
    @Published var data: DashboardData?
    @Published var badge: BadgeSummary?
    @Published var forecast: DashForecast?
    @Published var loading = false
    @Published var error: String?
    @Published var mode = "quarter"

    func load() async {
        loading = (data == nil); error = nil
        async let d = API.dashboard(mode: mode)
        async let b = try? API.badge()
        // 速览卡是附加信息：失败就不显示，绝不能让它把整个驾驶舱拖进错误态。
        async let f = try? API.dashboardForecast(.neutral)
        do {
            data = try await d
            badge = await b
            forecast = await f
        } catch let err { error = err.userFacingMessage }
        loading = false
    }
}

struct DashboardView: View {
    @EnvironmentObject var session: SessionManager
    @StateObject private var vm = DashboardVM()
    @State private var detail: DashDetail?
    @State private var showForecast = false

    var body: some View {
        Group {
        NavigationStack {
            ScrollView {
                LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load() } }) {
                    if let d = vm.data {
                        VStack(spacing: 18) {
                            modeSwitch
                            if let cards = d.kpi_cards { heroSection(cards, timeProgress: d.time_progress) }
                            if let b = vm.badge { badgeStrip(b) }
                            if let cards = d.kpi_cards, let biz = cards.business_cards, !biz.isEmpty {
                                businessSection(biz, timeProgress: d.time_progress)
                            }
                            if let inds = vm.forecast?.indicators, !inds.isEmpty {
                                ForecastGlanceCard(indicators: inds, onTap: { showForecast = true })
                            }
                            if let cards = d.kpi_cards, let depts = cards.dept_cards, !depts.isEmpty { deptSection(depts, timeProgress: d.time_progress) }
                            if let dist = d.project_status_distribution, !dist.isEmpty { statusSection(dist) }
                            if let focus = d.week_focus, !focus.isEmpty { weekFocus(focus) }
                            if let changes = d.today_changes, !changes.isEmpty { todayChanges(changes) }
                            if let due = d.due_soon_projects, !due.isEmpty { dueSoon(due) }
                            Color.clear.frame(height: 80)
                        }.padding(16).contentColumn()
                    }
                }
            }
            .background(Theme.bgLayout)
            .navigationTitle(session.user?.isSuperAdmin == true ? "经营驾驶舱" : "我的工作台")
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    NavigationLink(destination: DashboardForecastView()) {
                        Label("经营预测", systemImage: "chart.line.uptrend.xyaxis").font(.caption)
                    }
                }
            }
            .refreshable { await vm.load() }
            .task { if vm.data == nil { await vm.load() } }
            .sheet(item: $detail) { DashDetailSheet(kind: $0, quarter: vm.data?.effective_quarter) }
            .navigationDestination(isPresented: $showForecast) { DashboardForecastView() }
        }
            }.refinedSurface()
    }

    private var modeSwitch: some View {
        HStack {
            Picker("", selection: $vm.mode) {
                Text("本季度").tag("quarter"); Text("全年累计").tag("year")
            }.pickerStyle(.segmented).onChange(of: vm.mode) { _ in Task { await vm.load() } }
        }
    }

    private func heroSection(_ c: KpiCards, timeProgress: Double) -> some View {
        // 用带上限的自适应网格取代写死的两两 HStack：
        // iPhone 仍是每行 2 张（170..360 的档位在 390pt 宽下只能排 2 列），
        // iPad 横屏自动排 3 列且单卡不超过 360pt —— 否则两张卡各分 518pt，
        // 配 130pt 高就是 4:1 的信箱条，34pt 的数字缩在左上角。
        VStack(spacing: 12) {
            LazyVGrid(columns: .heroTiles(), spacing: 12) {
                HeroMetric(label: "GMV 完成率", rate: c.total_gmv_rate, actual: c.total_gmv_actual, target: c.total_gmv_target, timeProgress: timeProgress, icon: "dollarsign.circle")
                HeroMetric(label: "利润完成率", rate: c.hasProfit ? c.total_profit_rate : nil, actual: c.total_profit_actual, target: c.total_profit_target, timeProgress: timeProgress, icon: "chart.pie")
            }
            LazyVGrid(columns: .heroTiles(), spacing: 12) {
                Button { detail = .risks } label: {
                    StatTile(label: "风险项目", value: "\(c.risk_project_count)", sub: c.risk_project_count > 0 ? "点击查看" : "一切正常", color: c.risk_project_count > 0 ? Theme.danger : Theme.success, icon: "exclamationmark.triangle.fill")
                }.pressable()
                Button { detail = .dueSoon } label: {
                    StatTile(label: "本周待收口", value: "\(c.due_this_week_count)", sub: "点击查看", color: Theme.warning, icon: "clock.fill")
                }.pressable()
            }
        }
    }

    private func badgeStrip(_ b: BadgeSummary) -> some View {
        HStack(spacing: 10) {
            Button { detail = .risks } label: { badgePill("高风险", b.highRiskCount ?? 0, Theme.danger, "flame.fill") }.buttonStyle(.plain)
            Button { detail = .dueSoon } label: { badgePill("待收口", b.urgentCount ?? b.unclosedCount ?? 0, Theme.warning, "tray.fill") }.buttonStyle(.plain)
            Button { detail = .stale } label: { badgePill("久未更新", b.staleCount ?? 0, Theme.textSecondary, "moon.zzz.fill") }.buttonStyle(.plain)
        }
    }
    private func badgePill(_ label: String, _ n: Int, _ color: Color, _ icon: String) -> some View {
        HStack(spacing: 6) {
            // 只有真的有高风险项才呼吸。0 的时候安静，否则整条常年在动，警示就贬值了。
            if n > 0 && color == Theme.danger {
                PulseDot(color: color, size: 6)
            } else {
                Image(systemName: icon).font(.caption).foregroundStyle(color)
            }
            Text(label).font(.caption).foregroundStyle(Theme.textSecondary)
            SettleNumberText(value: Double(n), format: { "\(Int($0))" },
                             font: .subheadline.weight(.bold), color: color)
        }.frame(maxWidth: .infinity).padding(.vertical, 10)
        .background(Theme.bgCard).clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.border))
    }

    /// 重点业务指标（CPS / 学习会员 / 私域）。与 Web DashboardPage 的次指标行同口径：
    /// 参考指标(学习会员)不背目标 → 展示实际值，不展示完成率。
    private func businessSection(_ cards: [BusinessCard], timeProgress: Double) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 14) {
                SectionTitle(text: "重点业务指标")
                ForEach(cards) { b in
                    HStack(spacing: 12) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 10).fill(bizColor(b.key).opacity(0.14))
                                .frame(width: 38, height: 38)
                            Image(systemName: "chart.line.uptrend.xyaxis")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(bizColor(b.key))
                        }
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Text(b.title).font(.subheadline.weight(.semibold))
                                if b.isReference {
                                    Text("参考").font(.caption2.weight(.medium))
                                        .padding(.horizontal, 6).padding(.vertical, 2)
                                        .background(Theme.textTertiary.opacity(0.15))
                                        .clipShape(Capsule())
                                        .foregroundStyle(Theme.textSecondary)
                                }
                            }
                            Text("目标 \(bizNum(b.target)) \(b.unitText)\(b.isReference ? "（参考）" : "") · 实际 \(bizNum(b.actual)) \(b.unitText) · 时间进度 \(Fmt.pct(timeProgress))")
                                .font(.caption2).foregroundStyle(Theme.textTertiary)
                        }
                        Spacer()
                        VStack(alignment: .trailing, spacing: 2) {
                            if let rate = b.rate, !b.isReference {
                                Text(Fmt.pct(rate)).font(.headline.weight(.bold))
                                    .foregroundStyle(Theme.rateColor(rate, timeProgress: timeProgress))
                                Text("完成率").font(.caption2).foregroundStyle(Theme.textTertiary)
                            } else {
                                Text(bizNum(b.actual)).font(.headline.weight(.bold))
                                    .foregroundStyle(Theme.textPrimary)
                                Text(b.unitText).font(.caption2).foregroundStyle(Theme.textTertiary)
                            }
                        }
                    }
                    if b.id != cards.last?.id { Divider() }
                }
            }
        }
    }

    /// 重点业务指标的数值本身单位就是「万元」，不能再走 Fmt.money 的万/亿换算
    /// （否则 12000 万元会显示成「1.2万 万元」）。与 Web 一致：千分位 + 整数 + 单独带单位。
    private func bizNum(_ v: Double) -> String {
        Self.bizNumFormatter.string(from: NSNumber(value: v)) ?? String(Int(v))
    }
    private static let bizNumFormatter: NumberFormatter = {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.maximumFractionDigits = 0
        return f
    }()

    private func bizColor(_ key: String) -> Color {
        switch key {
        case "cps": return Theme.purple
        case "study_member": return Theme.teal
        case "private": return Theme.pink
        default: return Theme.primary
        }
    }

    private func deptSection(_ depts: [DeptCard], timeProgress: Double) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 14) {
                SectionTitle(text: "各部门达成")
                ForEach(depts) { d in
                    HStack(spacing: 12) {
                        RingProgress(rate: d.gmv_rate, timeProgress: timeProgress, size: 48)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(d.dept_name).font(.subheadline.weight(.semibold))
                            HStack(spacing: 8) {
                                Text("GMV \(Int(d.gmv_rate))%").font(.caption).foregroundStyle(Theme.rateColor(d.gmv_rate, timeProgress: timeProgress))
                                Text("利润 \(Int(d.profit_rate))%").font(.caption).foregroundStyle(Theme.rateColor(d.profit_rate, timeProgress: timeProgress))
                            }
                            Text("\(Fmt.money(d.gmv_actual)) / \(Fmt.money(d.gmv_target))").font(.caption2).foregroundStyle(Theme.textTertiary)
                        }
                        Spacer()
                    }
                    if d.id != depts.last?.id { Divider() }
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
                        .cornerRadius(5)
                        .annotation(position: .trailing) { Text("\(item.count)").font(.caption2.weight(.semibold)).foregroundStyle(Theme.textSecondary) }
                }
                .frame(height: max(110, CGFloat(dist.count) * 38))
                // 横条图不能跟着变宽：1080pt 的内容列会把单条拉成 1016×25pt 的丝带（40:1）。
                // 限死绘图区宽度，条长回到能比长短的比例，右边空出来也不亏——
                // 这张卡本来就有「查看全部」的钻取入口。
                .chartPlotStyle { $0.frame(maxWidth: 520) }
                .chartXAxis(.hidden)
            }
        }
    }

    private func weekFocus(_ items: [WeekFocusItem]) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(text: "⚡ 本周关注")
                ForEach(items) { item in
                    HStack(alignment: .top, spacing: 10) {
                        Circle().fill(focusColor(item.type)).frame(width: 8, height: 8).padding(.top, 6)
                        Text(item.text ?? "").font(.subheadline).foregroundStyle(Theme.textPrimary)
                        Spacer()
                    }
                }
            }
        }
    }

    private func todayChanges(_ changes: [TodayChange]) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(text: "📋 今日动态")
                // 流水式进场：新条目从左滑入并逐条错开，读起来像"事件在发生"而不是一屏静态列表。
                ForEach(Array(changes.prefix(8).enumerated()), id: \.element.id) { idx, c in
                    HStack(spacing: 8) {
                        Circle().fill(Theme.primary.opacity(0.6)).frame(width: 6, height: 6)
                        Text(c.operator_name ?? "某人").font(.caption.weight(.semibold))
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
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(text: "⏰ 即将到期", action: { detail = .dueSoon })
                ForEach(ps.prefix(6)) { p in
                    HStack {
                        Circle().fill(Theme.statusColor(p.status)).frame(width: 7, height: 7)
                        Text(p.name ?? "—").font(.subheadline).lineLimit(1)
                        Spacer()
                        if let d = p.days_until {
                            Text(d < 0 ? "逾期\(-d)天" : "剩\(d)天").font(.caption.weight(.semibold))
                                .foregroundStyle(d < 0 ? Theme.danger : Theme.warning)
                        }
                    }
                }
            }
        }
    }

    /// 后端实际只产出三种 type（dashboardController.js:314/319/327）：
    /// due_soon(本周到期) / deviation(GMV 落后于时间进度) / stale(超 3 天未更新)。
    /// 此前映射的 risk/progress 后端从未返回过——那张卡本身也从没渲染过，故一并纠正。
    private func focusColor(_ t: String?) -> Color {
        switch t {
        case "due_soon": return Theme.warning
        case "deviation": return Theme.danger
        case "stale": return Theme.textSecondary
        default: return Theme.primary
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
    @Environment(\.horizontalSizeClass) private var hClass
    var body: some View {
        Group {
        NavigationStack {
            FilteredProjectsView(kind: kind.filterKind, quarter: quarter)
        }
        // iPad 上 sheet 是居中浮窗而不是从底部升起的半屏，系统会挑 .medium，
        // 实测在 834pt 宽机型上只有约 575×370pt —— 20 条列表只露 5 行。
        // 后果不只是难看：总览卡上写「风险项目 7」，点进去只看见 5 条，
        // 会被当成数据不一致去找运维。regular 宽度下只给 .large。
        .presentationDetents(hClass == .regular ? [.large] : [.large, .medium])
        .presentationDragIndicator(.visible)
            }.refinedSurface()
    }
}
