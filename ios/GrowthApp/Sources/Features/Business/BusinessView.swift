import SwiftUI
import Charts

@MainActor
final class BusinessVM: ObservableObject {
    @Published var aso: AsoDashboard?
    @Published var cps: CpsDashboard?
    @Published var loadingAso = false
    @Published var loadingCps = false
    @Published var errAso: String?
    @Published var errCps: String?

    func loadAso() async {
        loadingAso = (aso == nil); errAso = nil
        do { aso = try await API.asoDashboard() } catch let e as APIError { errAso = e.message } catch let e { errAso = e.localizedDescription }
        loadingAso = false
    }
    func loadCps() async {
        loadingCps = (cps == nil); errCps = nil
        do { cps = try await API.cpsDashboard() } catch let e as APIError { errCps = e.message } catch let e { errCps = e.localizedDescription }
        loadingCps = false
    }
}

struct BusinessView: View {
    @EnvironmentObject var session: SessionManager
    @Environment(\.ability) private var ability
    @StateObject private var vm = BusinessVM()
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
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    // 只有一段可见时不显示切换器——一个选项的分段控件是噪音。
                    if segments.count > 1 {
                        Segmented(items: segments.map(label), selection: $seg)
                    }
                    switch current {
                    case .aso:
                        LoadStateView(isLoading: vm.loadingAso, error: vm.errAso, retry: { Task { await vm.loadAso() } }) { asoContent }
                    case .cps:
                        LoadStateView(isLoading: vm.loadingCps, error: vm.errCps, retry: { Task { await vm.loadCps() } }) { cpsContent }
                    case nil:
                        EmptyHint(icon: "lock", text: "当前账号没有重点业务模块的查看权限")
                    }
                    Color.clear.frame(height: 80)
                }.padding(16)
            }
            .background(Theme.bgLayout)
            .navigationTitle("重点业务")
            .refreshable { await loadCurrent() }
            .task { await loadCurrent() }
            .onChange(of: seg) { _ in Task { await loadCurrent() } }
        }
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
            if let s = vm.aso?.summary {
                LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 12) {
                    StatTile(label: "优化词", value: "\(s.optimized_keywords)", color: Theme.primary, icon: "magnifyingglass")
                    StatTile(label: "T3 到榜", value: "\(s.t3_keywords)", sub: "\(Int(s.t3_rate))%", color: Theme.success, icon: "trophy")
                    StatTile(label: "T1-2 到榜", value: "\(s.t1_2_keywords)", sub: "\(Int(s.t1_2_rate))%", color: Theme.warning, icon: "star")
                    StatTile(label: "总消耗", value: "¥\(Fmt.money(s.total_cost))", color: Theme.purple, icon: "yensign.circle")
                }
            }
            if let trend = vm.aso?.trend, trend.count > 1 {
                CardView {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(text: "T3 到榜趋势")
                        Chart(trend) { p in
                            LineMark(x: .value("日期", p.date ?? ""), y: .value("T3", p.t3_keywords))
                                .foregroundStyle(Theme.success).interpolationMethod(.catmullRom)
                            AreaMark(x: .value("日期", p.date ?? ""), y: .value("T3", p.t3_keywords))
                                .foregroundStyle(LinearGradient(colors: [Theme.success.opacity(0.2), .clear], startPoint: .top, endPoint: .bottom))
                                .interpolationMethod(.catmullRom)
                        }.frame(height: 160).chartXAxis(.hidden)
                    }
                }
            }
            if let nt = vm.aso?.keyword_changes?.new_t1, !nt.isEmpty {
                CardView {
                    VStack(alignment: .leading, spacing: 8) {
                        SectionTitle(text: "新到 T1 关键词")
                        FlowTags(tags: Array(nt.prefix(12)), color: Theme.success)
                    }
                }
            }
            if vm.aso?.summary == nil { EmptyHint(icon: "magnifyingglass", text: "暂无 ASO 数据") }
        }
    }

    // MARK: CPS
    private var cpsContent: some View {
        VStack(spacing: 14) {
            NavigationLink(destination: ForecastView()) {
                CardView(padding: 14) {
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
            // 与 routes/index.js:255 实际校验的权限一致（cps.channel_upload）。
            // 原来按 cps_channel_id/role 判断，会漏掉靠 cps_role=ops 叠加拿到上传权限、
            // 但没有绑定 channel_id 的用户。
            Gated([.cpsChannelUpload]) {
                NavigationLink(destination: ChannelEntryView()) {
                    CardView(padding: 14) {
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
            if let t = vm.cps?.total {
                LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 12) {
                    StatTile(label: "实收金额", value: "¥\(Fmt.money(t.actual_amount))", color: Theme.success, icon: "creditcard")
                    StatTile(label: "签约单数", value: "\(t.actual_count)", color: Theme.primary, icon: "doc.text")
                    StatTile(label: "退款率", value: "\(String(format: "%.1f", t.refund_rate))%", color: Theme.warning, icon: "arrow.uturn.backward")
                    StatTile(label: "客诉率", value: "\(String(format: "%.1f", t.complaint_rate))%", color: Theme.danger, icon: "exclamationmark.bubble")
                }
            }
            if let dod = vm.cps?.day_over_day, dod.current_date != nil {
                CardView {
                    HStack {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("较前一日").font(.caption).foregroundStyle(Theme.textSecondary)
                            Text(Fmt.signedMoney(dod.actual_amount_delta)).font(.title3.weight(.bold))
                                .foregroundStyle(dod.actual_amount_delta >= 0 ? Theme.success : Theme.danger)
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
                CardView {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(text: "实收金额趋势")
                        Chart(trend) { p in
                            BarMark(x: .value("日期", p.date ?? ""), y: .value("实收", p.amount))
                                .foregroundStyle(Theme.heroGradient).cornerRadius(3)
                        }.frame(height: 150).chartXAxis(.hidden)
                    }
                }
            }
            if let top = vm.cps?.top_channels, !top.isEmpty {
                CardView {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(text: "渠道排行")
                        ForEach(top.prefix(5)) { ch in
                            HStack {
                                Text(ch.channel_name ?? "渠道\(ch.channel_id ?? 0)").font(.subheadline)
                                Spacer()
                                Text("¥\(Fmt.money(ch.actual_amount))").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.success)
                            }
                        }
                    }
                }
            }
            if vm.cps?.total == nil { EmptyHint(icon: "creditcard", text: "暂无 CPS 数据") }
        }
    }
}

// 标签流式布局
struct FlowTags: View {
    let tags: [String]
    var color: Color = Theme.primary
    var body: some View {
        FlexibleWrap(data: tags) { tag in
            Text(tag).font(.caption).padding(.horizontal, 10).padding(.vertical, 5)
                .background(color.opacity(0.12)).foregroundStyle(color).clipShape(Capsule())
        }
    }
}

struct FlexibleWrap<Data: RandomAccessCollection, Content: View>: View where Data.Element: Hashable {
    let data: Data
    @ViewBuilder let content: (Data.Element) -> Content
    var body: some View {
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
    }
}
