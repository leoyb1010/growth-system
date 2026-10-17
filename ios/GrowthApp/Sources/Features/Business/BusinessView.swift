import SwiftUI
import Charts

@MainActor
@Observable
final class BusinessVM {
    var aso: AsoDashboard?
    var cps: CpsDashboard?
    var loadingAso = false
    var loadingCps = false
    var errAso: String?
    var errCps: String?
    /// CPS 看板期间：默认本季，可切本年。卡片、趋势、渠道排行都按这个窗口取数。
    var cpsPeriod: CpsPeriod = .quarter

    func loadAso() async {
        loadingAso = (aso == nil); errAso = nil
        do { aso = try await API.asoDashboard() } catch let e {
            if e.invalidatesVisibleData { aso = nil }
            errAso = e.userFacingMessage
        }
        loadingAso = false
    }
    @ObservationIgnored private var cpsGeneration = 0
    func loadCps() async {
        cpsGeneration += 1; let request = cpsGeneration
        loadingCps = (cps == nil); errCps = nil
        let r = cpsPeriod.range()
        defer { if request == cpsGeneration { loadingCps = false } }
        do {
            let value = try await API.cpsDashboard(startDate: r.start, endDate: r.end)
            guard request == cpsGeneration else { return }   // 快速切期间：只认最后一次
            cps = value
        } catch let e {
            guard request == cpsGeneration else { return }
            if e.invalidatesVisibleData { cps = nil }
            errCps = e.userFacingMessage
        }
    }
}

struct BusinessView: View {
    @Environment(SessionManager.self) private var session
    @Environment(\.ability) private var ability
    @Environment(AppRouter.self) private var router
    @State private var vm = BusinessVM()
    @State private var seg = 0

    /// 本页可见的业务段。此前这里定义了 canAso/canCps 却从未使用，
    /// 两段对所有人无条件渲染——没权限的角色只会看到两屏 403。
    private enum Segment: Hashable { case aso, cps }
    private var segments: [Segment] {
        var s: [Segment] = []
        if ability.can(.asoRead) { s.append(.aso) }
        if ability.can(.cpsRead) { s.append(.cps) }
        return s
    }
    private var current: Segment? {
        let s = segments
        guard !s.isEmpty else { return nil }
        return s[min(seg, s.count - 1)]
    }

    var body: some View {
        Group {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    // 只有一段可见时不显示切换器——一个选项的分段控件是噪音。
                    if segments.count > 1 {
                        Segmented(items: segments.map(label), selection: $seg)
                    }
                    switch current {
                    case .aso:
                        LoadStateView(isLoading: vm.loadingAso, error: vm.errAso, retry: { Task { await vm.loadAso() } }, hasContent: vm.aso != nil) { asoContent }
                    case .cps:
                        LoadStateView(isLoading: vm.loadingCps, error: vm.errCps, retry: { Task { await vm.loadCps() } }, hasContent: vm.cps != nil) { cpsContent }
                    case nil:
                        EmptyHint(icon: "lock", text: "当前账号没有重点业务模块的查看权限")
                    }
                    Color.clear.frame(height: 80)
                }.padding(16).contentColumn()
            }
            .background(Theme.bgLayout)
            .navigationTitle("重点业务")
            .refreshable { await loadCurrent() }
            .task { await loadCurrent() }
            .onChange(of: seg) { Task { await loadCurrent() } }
            .onChange(of: router.businessSegment, initial: true) { _, want in
                // 通知深链（/cps?tab=…）要求切到某一段
                guard let want else { return }
                router.businessSegment = nil
                if let i = segments.firstIndex(where: { want == "cps" ? $0 == .cps : $0 == .aso }) { seg = i }
            }
        }
            }.refinedSurface()
    }

    private func label(_ s: Segment) -> String {
        switch s { case .aso: return "ASO 优化"; case .cps: return "CPS 投流" }
    }

    /// 只加载当前这一段，且已有数据就不重复拉。
    private func loadCurrent() async {
        switch current {
        case .aso: if vm.aso == nil { await vm.loadAso() }
        case .cps: if vm.cps == nil { await vm.loadCps() }
        case nil: break
        }
    }

    // MARK: ASO
    private var asoContent: some View {
        VStack(spacing: 14) {
            if vm.aso?.hasKeywordObservations == true, let s = vm.aso?.summary {
                LazyVGrid(columns: .adaptiveTiles(), spacing: 12) {
                    StatTile(label: "优化词", value: "\(s.optimized_keywords)", color: Theme.primary, icon: "magnifyingglass")
                    StatTile(label: "T3 到榜", value: "\(s.t3_keywords)", sub: "到榜率 \(s.t3RateText)", color: Theme.success, icon: "trophy")
                    StatTile(label: "T1 到榜", value: s.t1KeywordsText, sub: "到榜率 \(s.t1RateText)", color: Theme.warning, icon: "star")
                    StatTile(label: "总消耗", value: "¥\(Fmt.money(s.total_cost))", color: Theme.purple, icon: "yensign.circle")
                }
            }
            if vm.aso?.hasKeywordObservations == true, let trend = vm.aso?.trend, trend.count > 1 {
                CardView(refined: true) {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(text: "T3 到榜趋势")
                        Chart(trend) { p in
                            LineMark(x: .value("日期", p.date ?? ""), y: .value("T3", p.t3_keywords))
                                .foregroundStyle(Theme.success).interpolationMethod(.catmullRom)
                            AreaMark(x: .value("日期", p.date ?? ""), y: .value("T3", p.t3_keywords))
                                .foregroundStyle(Theme.success.opacity(0.1))
                                .interpolationMethod(.catmullRom)
                        }.chartFrame(160).chartXAxis(.hidden)
                    }
                }
            }
            if let observation = vm.aso?.keyword_changes, observation.has_data == false || observation.partial == true {
                Text(observation.reason?.isEmpty == false ? observation.reason! : "仅比较两端均有排名观测的关键词")
                    .font(.caption).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
            }
            if vm.aso?.keyword_changes?.canShowChanges == true, let nt = vm.aso?.keyword_changes?.new_t1, !nt.isEmpty {
                CardView(refined: true) {
                    VStack(alignment: .leading, spacing: 8) {
                        SectionTitle(text: "新到 T1 关键词")
                        FlowTags(tags: Array(nt.prefix(12)), color: Theme.success)
                    }
                }
            }
            if vm.aso != nil && vm.aso?.hasKeywordObservations != true { EmptyHint(icon: "magnifyingglass", text: "暂无关键词日报观测，请先在 Web 导入日报；未录入不代表到榜数量为零") }
        }
    }

    // MARK: CPS
    private var cpsContent: some View {
        VStack(spacing: 14) {
            // 只读观察者点进去必然 403（cpsController.js:135 denyCountOnly，预测含收入口径）。
            // 藏掉入口，而不是让人撞一次错误页。
            if !ability.cpsCountOnly {
                NavigationLink(destination: ForecastView()) {
                    CardView(refined: true, padding: 14) {
                        HStack(spacing: 12) {
                            Image(systemName: "chart.line.uptrend.xyaxis").font(.title3).foregroundStyle(Theme.primary)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("经营预测").font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                                Text("季度 / 半年 / 年度预测 + 新签情景模拟").font(.caption2).foregroundStyle(Theme.textSecondary)
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption).foregroundStyle(Theme.textTertiary)
                        }
                    }
                }.buttonStyle(.plain)
            }
            if ability.cpsCountOnly {
                // 说清楚为什么没有金额，否则会被当成数据缺失去找运维。
                HStack(spacing: 8) {
                    Image(systemName: "eye.slash").font(.caption).foregroundStyle(Theme.warning)
                    Text("当前为渠道只读视图：仅展示订单数，金额字段不在授权范围内。")
                        .font(.caption2).foregroundStyle(Theme.textSecondary)
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.warning.opacity(0.10))
                .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall, style: .continuous))
            }
            // 与 routes/index.js:255 实际校验的权限一致（cps.channel_upload）。
            // 原来按 cps_channel_id/role 判断，会漏掉靠 cps_role=ops 叠加拿到上传权限、
            // 但没有绑定 channel_id 的用户。
            Gated([.cpsChannelUpload]) {
                NavigationLink(destination: ChannelEntryView()) {
                    CardView(refined: true, padding: 14) {
                        HStack(spacing: 12) {
                            Image(systemName: "square.and.pencil").font(.title3).foregroundStyle(Theme.success)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("渠道日报录入").font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                                Text("手机端直接上报今日签约数据").font(.caption2).foregroundStyle(Theme.textSecondary)
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption).foregroundStyle(Theme.textTertiary)
                        }
                    }
                }.buttonStyle(.plain)
            }
            cpsPeriodPicker
            if let t = vm.cps?.metrics(for: vm.cpsPeriod) {
                Text(vm.cpsPeriod.label())
                    .font(.caption).foregroundStyle(Theme.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityLabel("统计期间：\(vm.cpsPeriod.label())")
                LazyVGrid(columns: .adaptiveTiles(), spacing: 12) {
                    if let amount = t.actual_amount {
                        StatTile(label: "实收金额", value: "¥\(Fmt.money(amount))", sub: vm.cpsPeriod.title, color: Theme.success, icon: "creditcard")
                    } else {
                        StatTile(label: "实收金额", value: "—", sub: "无金额权限", color: Theme.textTertiary, icon: "eye.slash")
                    }
                    StatTile(label: "签约单数", value: "\(t.actual_count)", sub: vm.cpsPeriod.title, color: Theme.primary, icon: "doc.text")
                    StatTile(label: "退款率", value: t.refundRateText, color: Theme.warning, icon: "arrow.uturn.backward")
                    StatTile(label: "客诉率", value: t.complaintRateText, sub: t.totalDeals > 0 ? "客诉 \(t.complaints) 单" : nil, color: Theme.danger, icon: "exclamationmark.bubble")
                }
            }
            if let dod = vm.cps?.day_over_day, dod.current_date != nil {
                CardView(refined: true) {
                    HStack {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("较前一日").font(.caption).foregroundStyle(Theme.textSecondary)
                            if let d = dod.actual_amount_delta {
                                Text(Fmt.signedMoney(d)).font(.title3.weight(.bold))
                                    .foregroundStyle(d >= 0 ? Theme.success : Theme.danger)
                            } else {
                                // 无金额权限时，日环比只能靠单数说话。
                                Text("\(Fmt.signed(dod.actual_count_delta)) 单").font(.title3.weight(.bold))
                                    .foregroundStyle(dod.actual_count_delta >= 0 ? Theme.success : Theme.danger)
                            }
                        }
                        Spacer()
                        VStack(alignment: .trailing, spacing: 4) {
                            Text("签约 \(Fmt.signed(dod.actual_count_delta)) 单").font(.caption).foregroundStyle(Theme.textSecondary)
                            Text("\(dod.current_date ?? "") vs \(dod.compare_date ?? "")").font(.caption2).foregroundStyle(Theme.textTertiary)
                        }
                    }
                }
            }
            HStack(spacing: 12) {
                StatTile(label: "预警", value: "\(vm.cps?.alert_count ?? 0)", color: (vm.cps?.alert_count ?? 0) > 0 ? Theme.danger : Theme.success, icon: "bell")
                StatTile(label: "渠道数", value: "\(vm.cps?.channel_count ?? 0)", color: Theme.primary, icon: "point.3.connected.trianglepath.dotted")
            }
            if let trend = vm.cps?.trend, trend.count > 1 {
                // 金额被脱敏时改画签约单数：同一张图换口径，比留一张空图有用。
                let hasAmount = trend.contains { $0.amount != nil }
                CardView(refined: true) {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(text: hasAmount ? "实收金额趋势" : "签约单数趋势")
                        Chart(trend) { p in
                            BarMark(x: .value("日期", p.date ?? ""),
                                    y: .value(hasAmount ? "实收" : "单数", hasAmount ? (p.amount ?? 0) : Double(p.count)))
                                .foregroundStyle(Theme.heroGradient).cornerRadius(3)
                        }.chartFrame(150).chartXAxis(.hidden)
                    }
                }
            }
            if let top = vm.cps?.top_channels, !top.isEmpty, top.contains(where: { $0.actual_amount != nil }) {
                // 渠道排行只有金额一个维度，脱敏后整张卡无信息量，直接不渲染。
                CardView(refined: true) {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(text: "渠道排行")
                        ForEach(top.prefix(5)) { ch in
                            HStack {
                                Text(ch.channel_name ?? "渠道\(ch.channel_id ?? 0)").font(.subheadline)
                                Spacer()
                                Text("¥\(Fmt.money(ch.actual_amount ?? 0))").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.success)
                            }
                        }
                    }
                }
            }
            if vm.cps != nil && vm.cps?.metrics(for: vm.cpsPeriod) == nil { EmptyHint(icon: "creditcard", text: "暂无 CPS 数据") }
        }
    }
}

extension BusinessView {
    /// 本季 / 本年切换。切换即按新窗口重拉（趋势与渠道排行跟着期间走）。
    fileprivate var cpsPeriodPicker: some View {
        Picker("统计期间", selection: $vm.cpsPeriod) {
            ForEach(CpsPeriod.allCases) { Text($0.title).tag($0) }
        }
        .pickerStyle(.segmented)
        // 换期间后旧数字不再代表当前选择：先清掉，避免「本季的数顶着本年的标题」
        .onChange(of: vm.cpsPeriod) { vm.cps = nil; Task { await vm.loadCps() } }
    }
}

// 标签流式布局
struct FlowTags: View {
    let tags: [String]
    var color: Color = Theme.primary
    var body: some View {
        Group {
        FlexibleWrap(data: tags) { tag in
            Text(tag).font(.caption).padding(.horizontal, 10).padding(.vertical, 5)
                .background(color.opacity(0.12)).foregroundStyle(color).clipShape(Capsule())
        }
            }.refinedSurface()
    }
}

struct FlexibleWrap<Data: RandomAccessCollection, Content: View>: View where Data.Element: Hashable {
    let data: Data
    @ViewBuilder let content: (Data.Element) -> Content
    var body: some View {
        Group {
        var width = CGFloat.zero
        var height = CGFloat.zero
        return GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                ForEach(Array(data), id: \.self) { item in
                    content(item)
                        .padding(.trailing, 6).padding(.bottom, 6)
                        .alignmentGuide(.leading) { d in
                            if abs(width - d.width) > geo.size.width { width = 0; height -= d.height }
                            let result = width
                            if item == data.last { width = 0 } else { width -= d.width }
                            return result
                        }
                        .alignmentGuide(.top) { _ in
                            let result = height
                            if item == data.last { height = 0 }
                            return result
                        }
                }
            }
        }.frame(height: 80)
            }.refinedSurface()
    }
}
