import SwiftUI

// ============================================================================
// CPS 异动哨兵（对齐 Web CpsSentinelTab / backend cpsSentinelService.js）
// ----------------------------------------------------------------------------
// · 日期选择 + 重新扫描
// · 5 瓷砖哨兵总览（负向异动 / 持续异动 / 客诉红线 / 断更渠道 / 即将生效情报）
// · 数据健康：空白字段 & 断更渠道提示
// · 客诉红线滚动监控卡（bp 读数、红线倒计时、Top 贡献渠道）
// · 生效倒计时（upcoming_intel）
// · 分组异动看板（全部 / 整体 / 渠道 / 产品 + 占比条 + 归因 + 折叠正向变化）
// ============================================================================

@MainActor
@Observable
final class CpsSentinelVM {
    static let shanghaiTZ = TimeZone(identifier: "Asia/Shanghai") ?? .current
    static var shanghaiCalendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = shanghaiTZ
        return c
    }

    var data: CpsSentinelData?
    var selectedDate: Date = CpsSentinelVM.shanghaiCalendar.date(byAdding: .day, value: -1, to: Date()) ?? Date()
    var loading = false
    var error: String?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored var suppressNextDateReload = false

    private static let ymd: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = shanghaiTZ
        return f
    }()

    var dateString: String { Self.ymd.string(from: selectedDate) }

    func load(useSelectedDate: Bool = false) async {
        generation += 1
        let req = generation
        loading = (data == nil)
        error = nil
        do {
            let val = try await API.cpsSentinel(date: useSelectedDate ? dateString : nil)
            guard req == generation else { return }
            data = val
            if !useSelectedDate, let ds = val.date, let parsed = Self.ymd.date(from: ds), Self.ymd.string(from: selectedDate) != ds {
                suppressNextDateReload = true
                selectedDate = parsed
            }
        } catch let err {
            guard req == generation else { return }
            if err.invalidatesVisibleData { data = nil }
            error = err.userFacingMessage
        }
        if req == generation { loading = false }
    }
}

struct CpsSentinelView: View {
    var refreshTick: Int = 0
    @State private var vm = CpsSentinelVM()
    @State private var scopeTab = 0 // 0=全部 1=整体 2=渠道 3=产品
    @State private var showPositive = false

    var body: some View {
        VStack(spacing: 14) {
            dateToolbar
            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load(useSelectedDate: true) } }, hasContent: vm.data != nil) {
                if let d = vm.data {
                    if d.no_data == true {
                        EmptyHint(icon: "antenna.radiowaves.left.and.right.slash", text: "所选日期暂无日报数据（最近有数日：\(d.last_data_date ?? "—")）")
                    } else {
                        VStack(spacing: 14) {
                            summaryTiles(d)
                            dataHealthSection(d)
                            if let redline = d.redline, let chs = redline.channels, !chs.isEmpty {
                                redlineSection(redline)
                            }
                            if let up = d.upcoming_intel, !up.isEmpty {
                                upcomingIntelSection(up)
                            }
                            anomalyBoard(d.anomalies ?? [])
                        }
                    }
                }
            }
        }
        .task { if vm.data == nil { await vm.load(useSelectedDate: false) } }
        .businessRefresh { await vm.load(useSelectedDate: true) }
        .onChange(of: refreshTick) { _, _ in Task { await vm.load(useSelectedDate: true) } }
    }

    private var dateToolbar: some View {
        CardView(refined: true, padding: 12) {
            HStack(spacing: 10) {
                DatePicker("巡检日期", selection: $vm.selectedDate, in: ...Date(), displayedComponents: .date)
                    .labelsHidden()
                    .environment(\.calendar, CpsSentinelVM.shanghaiCalendar)
                    .environment(\.timeZone, CpsSentinelVM.shanghaiTZ)
                    .onChange(of: vm.selectedDate) {
                        if vm.suppressNextDateReload {
                            vm.suppressNextDateReload = false
                            return
                        }
                        Task { await vm.load(useSelectedDate: true) }
                    }
                if let base = vm.data?.baseline_days {
                    Text("基线近 \(base) 日").font(.caption2).foregroundStyle(Theme.textTertiary)
                }
                Spacer()
                Button {
                    Task { await vm.load(useSelectedDate: true) }
                } label: {
                    Label("重新扫描", systemImage: "arrow.clockwise")
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
                .buttonStyle(.bordered).tint(Theme.accent)
            }
        }
    }

    private func summaryTiles(_ d: CpsSentinelData) -> some View {
        let bad = (d.anomalies ?? []).filter { $0.is_bad }
        let persist = bad.filter { ($0.persist_days ?? 0) >= 2 }
        let redAlert = (d.redline?.summary?.over ?? 0) + (d.redline?.summary?.near ?? 0)
        let stale = d.stale_channels?.count ?? 0
        let intel = d.upcoming_intel?.count ?? 0

        return LazyVGrid(columns: .adaptiveTiles(minimum: 120), spacing: 10) {
            StatTile(label: "负向异动", value: "\(bad.count)", color: bad.isEmpty ? Theme.textPrimary : Theme.down, icon: "waveform.path.ecg")
            StatTile(label: "持续异动", value: "\(persist.count)", color: persist.isEmpty ? Theme.textPrimary : Theme.downSoftText, icon: "clock.badge.exclamationmark")
            StatTile(label: "客诉红线", value: "\(redAlert)", color: redAlert > 0 ? Theme.down : Theme.textPrimary, icon: "exclamationmark.shield")
            StatTile(label: "断更渠道", value: "\(stale)", color: stale > 0 ? Theme.downSoftText : Theme.textPrimary, icon: "wifi.slash")
            StatTile(label: "即将生效", value: "\(intel)", color: Theme.accent, icon: "calendar.badge.clock")
        }
    }

    @ViewBuilder
    private func dataHealthSection(_ d: CpsSentinelData) -> some View {
        let blanks = d.blank_fields ?? []
        let stales = d.stale_channels ?? []
        if !blanks.isEmpty || !stales.isEmpty {
            CardView(refined: true) {
                VStack(alignment: .leading, spacing: 10) {
                    SectionTitle(text: "数据健康提示")
                    if !blanks.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("疑似未报/空白字段").font(.caption.weight(.semibold)).foregroundStyle(Theme.downSoftText)
                            FlowTags(tags: blanks.map { "\($0.metric_label)\($0.days.map { "(\($0)天)" } ?? "")" }, color: Theme.downSoftText)
                        }
                    }
                    if !stales.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("断更渠道").font(.caption.weight(.semibold)).foregroundStyle(Theme.down)
                            ForEach(stales) { st in
                                HStack {
                                    Text(st.channel).font(.caption.weight(.semibold))
                                    Spacer()
                                    Text("最后有数 \(st.last_date ?? "—") · 断更 \(st.days ?? 0) 天")
                                        .font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private func redlineSection(_ redline: CpsRedlineData) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "客诉红线（近 \(redline.rolling_days ?? 30) 天滚动）")
                LazyVGrid(columns: .adaptiveTiles(minimum: 260), spacing: 10) {
                    ForEach(redline.channels ?? []) { ch in
                        let isDanger = ch.status == "over" || ch.status == "near"
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(ch.pay_channel).font(.subheadline.weight(.bold))
                                Spacer()
                                StatusTag(redlineStatusLabel(ch.status), color: ch.status == "over" ? Theme.down : ch.status == "near" ? Theme.downSoftText : Theme.up)
                            }
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Text(ch.rolling_rate_bp.map { String(format: "%.1f bp", $0) } ?? "—")
                                    .font(.title3.weight(.bold)).monospacedDigit()
                                    .foregroundStyle(isDanger ? Theme.down : Theme.textPrimary)
                                if let limit = ch.redline_bp {
                                    Text("/ 红线 \(String(format: "%.1f", limit)) bp")
                                        .font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                }
                            }
                            if let dtr = ch.days_to_redline {
                                Text("预计 \(dtr) 天触碰红线").font(.caption2.weight(.semibold)).foregroundStyle(Theme.down)
                            }
                            if let note = ch.basis_note, !note.isEmpty {
                                Text(note).font(.caption2).foregroundStyle(Theme.textSecondary)
                            }
                            if let top = ch.top_contributors, !top.isEmpty {
                                Text("主要贡献：" + top.prefix(3).map { "\($0.name)(\($0.complaints))" }.joined(separator: "、"))
                                    .font(.caption2).foregroundStyle(Theme.textTertiary)
                            }
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                        .background(Theme.surface1)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
                        .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall).strokeBorder(isDanger ? Theme.down.opacity(0.45) : Theme.border))
                    }
                }
            }
        }
    }

    private func redlineStatusLabel(_ status: String) -> String {
        switch status {
        case "over": return "已超红线"
        case "near": return "逼近红线"
        case "safe", "ok": return "安全"
        default: return status
        }
    }

    private func upcomingIntelSection(_ list: [CpsUpcomingIntel]) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 8) {
                SectionTitle(text: "情报生效倒计时")
                ForEach(list) { item in
                    HStack(spacing: 10) {
                        StatusTag(item.days_left <= 0 ? "已生效" : "T-\(item.days_left)天", color: item.days_left <= 3 ? Theme.down : Theme.graphite)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.title).font(.subheadline.weight(.semibold)).lineLimit(2)
                            Text("\(item.type_label ?? "情报") · 生效日 \(item.effective_date ?? "—")")
                                .font(.caption2).foregroundStyle(Theme.textTertiary)
                        }
                        Spacer()
                    }
                    if item.id != list.last?.id { Divider() }
                }
            }
        }
    }

    private func anomalyBoard(_ all: [CpsSentinelAnomaly]) -> some View {
        let scoped = all.filter { item in
            switch scopeTab {
            case 1: return item.scopeType == "all"
            case 2: return item.scopeType == "channel"
            case 3: return item.scopeType == "product"
            default: return true
            }
        }
        let bad = scoped.filter { $0.is_bad }
        let good = scoped.filter { !$0.is_bad }

        return CardView(refined: true) {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(text: "异动明细看板")
                Segmented(items: ["全部", "整体", "渠道", "产品"], selection: $scopeTab)

                if bad.isEmpty {
                    EmptyHint(icon: "checkmark.shield", text: "当前筛选范围内无负向异动")
                } else {
                    VStack(spacing: 10) {
                        ForEach(bad) { item in anomalyRow(item) }
                    }
                }

                if !good.isEmpty {
                    DisclosureGroup("展开正向异动（\(good.count) 条）", isExpanded: $showPositive) {
                        VStack(spacing: 8) {
                            ForEach(good) { item in anomalyRow(item) }
                        }
                        .padding(.top, 8)
                    }
                    .font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                }
            }
        }
    }

    private func anomalyRow(_ item: CpsSentinelAnomaly) -> some View {
        let tone = item.is_bad ? Theme.down : Theme.up
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                StatusTag(item.scope, color: Theme.graphite)
                Text(item.metric_label).font(.subheadline.weight(.bold))
                Spacer()
                if let pct = item.pct_change {
                    Text(String(format: "%+.1f%%", pct)).font(.subheadline.weight(.bold)).monospacedDigit().foregroundStyle(tone)
                } else if let pp = item.shift_pp {
                    Text(String(format: "%+.1fpp", pp)).font(.subheadline.weight(.bold)).monospacedDigit().foregroundStyle(tone)
                }
            }
            HStack(spacing: 10) {
                if let v = item.value, let b = item.baseline {
                    let vText = item.isAmountMetric ? "¥\(Fmt.money(v))" : Fmt.decimal(v, digits: 1)
                    let bText = item.isAmountMetric ? "¥\(Fmt.money(b))" : Fmt.decimal(b, digits: 1)
                    Text("当日 \(vText) vs 基线 \(bText)").font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                }
                if let pd = item.persist_days, pd >= 2 {
                    Text("连续 \(pd) 天").font(.caption2.weight(.semibold)).foregroundStyle(tone)
                }
                Spacer()
            }
            if let byCh = item.by_channel, !byCh.isEmpty {
                Text("渠道归因：" + byCh.prefix(3).map { "\($0.name)(\($0.share_pct ?? 0)%)" }.joined(separator: "、"))
                    .font(.caption2).foregroundStyle(Theme.textTertiary)
            }
            if let byPr = item.by_product, !byPr.isEmpty {
                Text("产品归因：" + byPr.prefix(3).map { "\($0.name)(\($0.share_pct ?? 0)%)" }.joined(separator: "、"))
                    .font(.caption2).foregroundStyle(Theme.textTertiary)
            }
        }
        .padding(10)
        .background(Theme.surface1)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
        .overlay(alignment: .leading) {
            Rectangle().fill(tone).frame(width: 3)
        }
    }
}
