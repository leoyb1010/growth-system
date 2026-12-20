import SwiftUI
import UniformTypeIdentifiers

// ============================================================================
// CPS 预警中心 & 全量 20 字段日报明细（含筛选 / 录入 / 编辑乐观锁 / 删除 / 快照 / Excel 导入）
// ============================================================================

@MainActor
@Observable
final class CpsAlertsVM {
    var alerts: [CpsAlertItem] = []
    var statusFilter = "open"
    var loading = false
    var checking = false
    var error: String?
    var actionError: String?
    var notice: String?
    @ObservationIgnored private var generation = 0

    func load() async {
        generation += 1
        let req = generation
        let targetStatus = statusFilter
        loading = alerts.isEmpty
        error = nil
        do {
            let list = try await API.cpsAlerts(status: targetStatus)
            guard req == generation else { return }
            alerts = list
        } catch let err {
            guard req == generation else { return }
            if err.invalidatesVisibleData { alerts = [] }
            error = err.userFacingMessage
        }
        if req == generation { loading = false }
    }

    private(set) var actingIds: Set<Int> = []

    func ack(_ id: Int, onCountChanged: () async -> Void = {},
             submit: (Int) async throws -> Void = { try await API.cpsAckAlert($0) }) async {
        guard actingIds.insert(id).inserted else { return }
        defer { actingIds.remove(id) }
        actionError = nil
        do {
            try await submit(id)
            if statusFilter == "open" { alerts.removeAll { $0.id == id } }
            await onCountChanged()
        } catch let err {
            actionError = err.userFacingMessage
        }
    }

    func checkYesterday(onCountChanged: () async -> Void = {}) async {
        guard !checking else { return }
        checking = true; notice = nil; actionError = nil
        do {
            let res = try await API.cpsCheckAlertsNow()
            notice = "已检查 \(res.date ?? "昨日") 数据，新触发 \(res.events_count ?? 0) 条预警"
            await load()
            await onCountChanged()
        } catch let err {
            actionError = err.userFacingMessage
        }
        checking = false
    }
}

struct CpsAlertsView: View {
    var onCountChanged: () async -> Void = {}
    var refreshTick: Int = 0
    @Environment(\.ability) private var ability
    @State private var vm = CpsAlertsVM()
    @State private var seg = 0

    private let statusKeys = ["open", "ack"]

    var body: some View {
        VStack(spacing: 12) {
            HStack(spacing: 8) {
                Segmented(items: ["未处理", "已确认"], selection: $seg)
                if ability.can(.cpsAdmin) {
                    Button {
                        Task { await vm.checkYesterday(onCountChanged: onCountChanged) }
                    } label: {
                        Group {
                            if vm.checking { ProgressView().controlSize(.small) }
                            else { Image(systemName: "arrow.triangle.2.circlepath") }
                        }.touchTarget()
                    }
                    .background(Theme.bgCard)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                    .accessibilityLabel("检查昨日预警")
                    .disabled(vm.checking)
                }
            }

            if let err = vm.actionError { InlineBanner(text: err, tone: .warning) { vm.actionError = nil } }
            if let notice = vm.notice { InlineBanner(text: notice, tone: .success) { vm.notice = nil } }

            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load() } }, hasContent: !vm.alerts.isEmpty) {
                if vm.alerts.isEmpty {
                    EmptyHint(icon: "bell.slash", text: seg == 0 ? "当前没有未处理预警" : "暂无已确认预警记录")
                } else {
                    LazyVStack(spacing: 10) {
                        ForEach(vm.alerts) { alert in
                            CardView(refined: true, padding: 14) {
                                VStack(alignment: .leading, spacing: 8) {
                                    AdaptiveRow {
                                        StatusTag(StatusLabels.alertLevel(alert.level), color: alert.level == "critical" ? Theme.feedbackError : Theme.feedbackWarning)
                                        Text(alert.title).font(.subheadline.weight(.semibold))
                                        Spacer()
                                        if let dt = alert.stat_date {
                                            Text(dt).font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                        }
                                    }
                                    if let msg = alert.message, !msg.isEmpty, msg != alert.title {
                                        Text(msg).font(.caption).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
                                    }
                                    HStack(spacing: 10) {
                                        if let ch = alert.channel?.name { Label(ch, systemImage: "antenna.radiowaves.left.and.right").font(.caption2).foregroundStyle(Theme.textSecondary) }
                                        if let pr = alert.product?.name { Label(pr, systemImage: "shippingbox").font(.caption2).foregroundStyle(Theme.textSecondary) }
                                        Spacer()
                                    }
                                    AdaptiveRow {
                                        Text("当前值 \(alert.metric_value.map { alert.isRateMetric ? Ratio.pctText($0) : Fmt.decimal($0, digits: 1) } ?? "—") · 阈值 \(alert.thresholdText)")
                                            .font(.caption).foregroundStyle(Theme.textSecondary).monospacedDigit()
                                        Spacer()
                                        if alert.status == "open" && ability.can(.cpsWrite) {
                                            Button("确认处理") { Task { await vm.ack(alert.id, onCountChanged: onCountChanged) } }
                                                .disabled(vm.actingIds.contains(alert.id))
                                                .font(.caption.weight(.semibold))
                                                .buttonStyle(.borderedProminent).controlSize(.large).tint(Theme.accent)
                                        }
                                    }
                                    if let sug = alert.suggestion, !sug.isEmpty {
                                        Text("建议：\(sug)").font(.caption2).foregroundStyle(Theme.textTertiary)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        .onChange(of: seg) { _, idx in
            vm.statusFilter = statusKeys[min(idx, statusKeys.count - 1)]
            vm.alerts = []
            Task { await vm.load() }
        }
        .businessRefresh(revision: refreshTick) { await vm.load() }
        .onChange(of: refreshTick) { _, _ in Task { await vm.load() } }
        .task { if vm.alerts.isEmpty { await vm.load() } }
    }
}

/// 每个页面持有独立实例，筛选弹层共享该页加载结果，只重试缺失的一侧。
@MainActor
@Observable
final class CpsDictionaries {
    var channels: [CpsDictItem] = []
    var products: [CpsDictItem] = []
    var dictionaryError: String?
    var needsDictionaries: Bool { channels.isEmpty || products.isEmpty }
    private(set) var loadingDictionaries = false

    func loadDicts(fetchChannels: () async throws -> [CpsDictItem] = { try await API.cpsChannels() },
                   fetchProducts: () async throws -> [CpsDictItem] = { try await API.cpsProducts() }) async {
        guard needsDictionaries, !loadingDictionaries else { return }
        loadingDictionaries = true
        defer { loadingDictionaries = false }
        var failed: [String] = []
        if channels.isEmpty {
            do { channels = try await fetchChannels() }
            catch { failed.append("渠道") }
        }
        if products.isEmpty {
            do { products = try await fetchProducts() }
            catch { failed.append("产品") }
        }
        if !failed.isEmpty {
            dictionaryError = failed.joined(separator: "、") + "列表加载失败"
        } else {
            dictionaryError = needsDictionaries ? "暂无可用渠道或产品，请检查配置" : nil
        }
    }
}

// MARK: - CPS 日报明细全功能列表

@MainActor
@Observable
final class CpsMetricsListVM {
    var rows: [CpsMetricRow] = []
    let dictionaries = CpsDictionaries()
    var channels: [CpsDictItem] { dictionaries.channels }
    var products: [CpsDictItem] { dictionaries.products }
    var selectedChannels: Set<Int> = [] { didSet { if selectedChannels != oldValue { invalidatePage() } } }
    var selectedProducts: Set<Int> = [] { didSet { if selectedProducts != oldValue { invalidatePage() } } }
    var rangeDays = 30 { didSet { if rangeDays != oldValue { invalidatePage() } } } // 7 / 30 / 90 / 0(全部)

    var total = 0
    var page = 1
    var isRefreshing = false
    var isLoadingMore = false
    var loadedOnce = false
    var importing = false
    var error: String?
    var notice: String?
    @ObservationIgnored private var generation = 0

    var hasMore: Bool { rows.count < total }
    var hasFilter: Bool { !selectedChannels.isEmpty || !selectedProducts.isEmpty }

    private func invalidatePage() {
        generation += 1
        rows = []
        total = 0
        page = 1
        isRefreshing = false
        isLoadingMore = false
        loadedOnce = false
        error = nil
    }

    var dictionaryError: String? { dictionaries.dictionaryError }
    var needsDictionaries: Bool { dictionaries.needsDictionaries }
    var loadingDictionaries: Bool { dictionaries.loadingDictionaries }

    func loadDicts(fetchChannels: () async throws -> [CpsDictItem] = { try await API.cpsChannels() },
                   fetchProducts: () async throws -> [CpsDictItem] = { try await API.cpsProducts() }) async {
        await dictionaries.loadDicts(fetchChannels: fetchChannels, fetchProducts: fetchProducts)
    }

    func load(reset: Bool = true) async {
        let targetPage: Int
        if reset {
            generation += 1
            targetPage = 1
            isRefreshing = true
            isLoadingMore = false
        } else {
            guard !isRefreshing && !isLoadingMore && hasMore else { return }
            isLoadingMore = true
            targetPage = page + 1
        }
        let req = generation
        error = nil
        let today = CpsDatePreset.ymdString(Date())
        let start = rangeDays > 0 ? CpsDatePreset.addDays(today, -(rangeDays - 1)) : nil
        let end = rangeDays > 0 ? today : nil
        do {
            let resp = try await API.cpsMetrics(
                page: targetPage,
                pageSize: 30,
                startDate: start,
                endDate: end,
                channelIds: Array(selectedChannels).sorted(),
                productIds: Array(selectedProducts).sorted()
            )
            guard req == generation else { return }
            if reset { rows = resp.rows } else { rows.append(contentsOf: resp.rows) }
            page = targetPage
            total = resp.total ?? rows.count
            loadedOnce = true
        } catch let err {
            guard req == generation else { return }
            if reset && err.invalidatesVisibleData { rows = [] }
            error = err.userFacingMessage
        }
        if req == generation {
            isRefreshing = false
            isLoadingMore = false
        }
    }

    private(set) var actingIds: Set<Int> = []

    func deleteRow(_ id: Int) async {
        guard actingIds.insert(id).inserted else { return }
        defer { actingIds.remove(id) }
        do {
            try await API.cpsDeleteMetric(id)
            rows.removeAll { $0.id == id }
            total = max(0, total - 1)
            notice = "已删除日报记录（已保留审计快照）"
        } catch let err {
            error = err.userFacingMessage
        }
    }

    func importExcel(url: URL) async {
        importing = true; error = nil; notice = nil
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() }; importing = false }
        do {
            let maxBytes = 20 * 1024 * 1024
            if let fileSize = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize, fileSize > maxBytes {
                error = "导入文件超过 20 MB 上限，请拆分后上传"
                return
            }
            let data = try Data(contentsOf: url)
            guard data.count <= maxBytes else {
                error = "导入文件超过 20 MB 上限，请拆分后上传"
                return
            }
            let name = url.lastPathComponent
            let mime = name.lowercased().hasSuffix(".csv")
                ? "text/csv"
                : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            let res = try await API.cpsImportExcel(fileName: name, mimeType: mime, fileData: data)
            var parts: [String] = ["导入成功 \(res.success) 行"]
            if res.skip > 0 { parts.append("跳过 \(res.skip)") }
            if res.error > 0 { parts.append("异常 \(res.error)") }
            if res.created_channels > 0 || res.created_products > 0 {
                parts.append("新建渠道 \(res.created_channels)/产品 \(res.created_products)")
            }
            if res.cohort_rows > 0 { parts.append("队列 \(res.cohort_rows) 行") }
            notice = "Excel 导入完成：" + parts.joined(separator: " · ")
            await load(reset: true)
        } catch let err {
            error = err.userFacingMessage
        }
    }
}

struct CpsMetricsListView: View {
    var refreshTick: Int = 0
    @Environment(\.ability) private var ability
    @State private var vm = CpsMetricsListVM()
    @State private var showFilter = false
    @State private var selectedRow: CpsMetricRow?
    @State private var editingRow: CpsMetricRow?
    @State private var pendingEdit: CpsMetricRow?
    @State private var showCreate = false
    @State private var showImporter = false

    private static var excelTypes: [UTType] {
        var types: [UTType] = [.commaSeparatedText, .spreadsheet]
        if let xlsx = UTType(filenameExtension: "xlsx") { types.append(xlsx) }
        return types
    }

    var body: some View {
        VStack(spacing: 10) {
            if let error = vm.dictionaryError {
                DictionaryRetry(message: error) { await vm.loadDicts() }
            }
            if vm.loadingDictionaries {
                ProgressView("正在加载渠道和产品").font(.footnote)
            }
            // 筛选与写操作条
            CardView(refined: true, padding: 12) {
                VStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 6) {
                        PresetChipBar(values: [7, 30, 90, 0], selection: vm.rangeDays, title: { $0 == 0 ? "全部" : "近\($0)天" }) { days in
                            vm.rangeDays = days
                            Task { await vm.load(reset: true) }
                        }
                        Button { showFilter = true } label: {
                            Label(vm.hasFilter ? "已筛选" : "渠道/产品", systemImage: vm.hasFilter ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 9).touchTarget()
                                .background(Theme.surface1).foregroundStyle(Theme.textPrimary)
                                .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                                .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                        }
                        .buttonStyle(.plain)
                        .disabled(vm.needsDictionaries)
                    }

                    if ability.can(.cpsWrite) {
                        FlowLayout(spacing: 8) {
                            Button { showCreate = true } label: {
                                Label("录入日报", systemImage: "plus")
                                    .font(.caption.weight(.semibold))
                                    .padding(.horizontal, 10).touchTarget()
                                    .background(Theme.accent).foregroundStyle(Theme.accentFg)
                                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            }.buttonStyle(.plain)
                            .disabled(vm.needsDictionaries)

                            Button { showImporter = true } label: {
                                Label(vm.importing ? "导入中…" : "导入 Excel", systemImage: "square.and.arrow.down")
                                    .font(.caption.weight(.semibold))
                                    .padding(.horizontal, 10).touchTarget()
                                    .background(Theme.surface1).foregroundStyle(Theme.textPrimary)
                                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                            }
                            .buttonStyle(.plain)
                            .disabled(vm.importing)


                        }
                    }
                }
            }

            if let notice = vm.notice { InlineBanner(text: notice, tone: .success) { vm.notice = nil } }

            LoadStateView(
                isLoading: vm.rows.isEmpty && (vm.isRefreshing || (!vm.loadedOnce && vm.error == nil)),
                error: vm.error,
                retry: { Task { await vm.load(reset: true) } },
                hasContent: !vm.rows.isEmpty
            ) {
                if vm.rows.isEmpty {
                    EmptyHint(icon: "tablecells", text: "暂无匹配的 CPS 日报明细")
                } else {
                    LazyVStack(spacing: 10) {
                        HStack {
                            Text("共 \(vm.total) 条日报记录").font(.caption).foregroundStyle(Theme.textSecondary).monospacedDigit()
                            Spacer()
                            if vm.hasFilter {
                                Button("清除筛选") {
                                    vm.selectedChannels.removeAll(); vm.selectedProducts.removeAll()
                                    Task { await vm.load(reset: true) }
                                }.font(.caption2.weight(.semibold)).foregroundStyle(Theme.accent)
                            }
                        }
                        ForEach(vm.rows) { row in
                            Button { selectedRow = row } label: {
                                CardView(refined: true, padding: 12) {
                                    VStack(alignment: .leading, spacing: 6) {
                                        AdaptiveRow {
                                            Text(row.stat_date).font(.caption.weight(.bold)).monospacedDigit()
                                            Text("· \(row.displayChannel)").font(.caption.weight(.semibold))
                                            Text("· \(row.displayProduct)").font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(2)
                                            Spacer()
                                            if let amt = row.actual_amount {
                                                Text("¥\(Fmt.money(amt))").font(.subheadline.weight(.bold)).foregroundStyle(amt < 0 ? Theme.down : Theme.textPrimary).monospacedDigit().layoutPriority(1)
                                            } else {
                                                Text("—").font(.subheadline).foregroundStyle(Theme.textTertiary)
                                            }
                                        }
                                        AdaptiveRow(spacing: 10) {
                                            Text("实收 \(row.actual_count) · 有效 \(row.effective_count)").font(.caption2.weight(.semibold)).monospacedDigit()
                                            Text("新签 \(row.new_sign_count) / 续费 \(row.renewal_count)").font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                                            Spacer()
                                            if row.isHighNewRefund {
                                                StatusTag("高退款 \(Ratio.pctText(row.new_refund_rate))", color: Theme.down)
                                            }
                                        }
                                        AdaptiveRow(spacing: 10) {
                                            if row.new_terminate_count > 0 {
                                                Text("解约 \(row.new_terminate_count)(\(Ratio.pctText(row.new_terminate_rate)))").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                            }
                                            if row.new_refund_count > 0 || row.after_sale_refund_count > 0 {
                                                Text("新退 \(row.new_refund_count) · 售后 \(row.after_sale_refund_count)").font(.caption2).foregroundStyle(Theme.downSoftText).monospacedDigit()
                                            }
                                            if row.complaint_count > 0 {
                                                Text("客诉 \(row.complaint_count)").font(.caption2.weight(.semibold)).foregroundStyle(Theme.down).monospacedDigit()
                                            }
                                            Spacer()
                                            Text(row.version.map { "v\($0)" } ?? "无版本").font(.caption2).foregroundStyle(Theme.textTertiary)
                                        }
                                    }
                                }
                                .overlay(alignment: .leading) {
                                    if row.isHighNewRefund {
                                        Rectangle().fill(Theme.down).frame(width: 3)
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                        }
                        if vm.hasMore {
                            Button { Task { await vm.load(reset: false) } } label: {
                                if vm.isLoadingMore { ProgressView().controlSize(.small) }
                                else { Text("加载更多（已显示 \(vm.rows.count)/\(vm.total)）").font(.caption.weight(.semibold)) }
                            }
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .buttonStyle(.bordered).tint(Theme.accent)
                            .disabled(vm.isRefreshing || vm.isLoadingMore)
                        }
                    }
                }
            }
        }
        .task {
            await vm.loadDicts()
            if !vm.loadedOnce { await vm.load(reset: true) }
        }
        .businessRefresh(revision: refreshTick) { await vm.load(reset: true) }
        .onChange(of: refreshTick) { _, _ in Task { await vm.load(reset: true) } }
        .onGrowthDismiss {
            pendingEdit = nil
            selectedRow = nil
            editingRow = nil
            showFilter = false
            showCreate = false
            showImporter = false
        }
        .sheet(isPresented: $showFilter) {
            CpsDimensionFilterSheet(
                dictionaries: vm.dictionaries,
                selectedChannels: vm.selectedChannels,
                selectedProducts: vm.selectedProducts
            ) { ch, pr in
                vm.selectedChannels = ch; vm.selectedProducts = pr
                Task { await vm.load(reset: true) }
            }
        }
        .sheet(item: $selectedRow, onDismiss: {
            defer { pendingEdit = nil }
            if ability.can(.cpsWrite), let pendingEdit { editingRow = pendingEdit }
        }) { row in
            CpsMetricDetailSheet(
                row: row,
                canWrite: ability.can(.cpsWrite),
                canSeeSnapshots: !ability.cpsCountOnly,
                onEdit: {
                    pendingEdit = row
                    selectedRow = nil
                },
                onDelete: {
                    selectedRow = nil
                    Task { await vm.deleteRow(row.id) }
                }
            )
        }
        .sheet(isPresented: $showCreate) {
            CpsMetricEditorSheet(channels: vm.channels, products: vm.products, existing: nil) {
                Task { await vm.load(reset: true) }
            }
        }
        .sheet(item: $editingRow) { row in
            CpsMetricEditorSheet(channels: vm.channels, products: vm.products, existing: row) {
                Task { await vm.load(reset: true) }
            }
        }
        .fileImporter(isPresented: $showImporter, allowedContentTypes: Self.excelTypes, allowsMultipleSelection: false) { result in
            if case .success(let urls) = result, let url = urls.first {
                Task { await vm.importExcel(url: url) }
            }
        }
    }
}

private struct CpsMetricDetailSheet: View {
    let row: CpsMetricRow
    let canWrite: Bool
    let canSeeSnapshots: Bool
    let onEdit: () -> Void
    let onDelete: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var snapshots: [CpsMetricSnapshot] = []
    @State private var loadedSnaps = false
    @State private var confirmDelete = false

    var body: some View {
        NavigationStack {
            List {
                Section("维度与版本") {
                    kv("统计日期", row.stat_date)
                    kv("投放渠道", row.displayChannel)
                    kv("产品", row.displayProduct)
                    kv("单价", row.unit_price.map { "¥\(Fmt.decimal($0))" } ?? "—")
                    kv("版本 / 来源", "\(row.version.map { "v\($0)" } ?? "—") · \(snapshotReason(row.source))")
                    if let rm = row.remark, !rm.isEmpty { kv("备注", rm) }
                }
                Section("新签与质量") {
                    kv("新签单数 / 金额", "\(row.new_sign_count) 单 · \(row.new_sign_amount.map { "¥\(Fmt.money($0))" } ?? "—")")
                    kv("新签解约 / 率", "\(row.new_terminate_count) 单 · \(Ratio.pctText(row.new_terminate_rate))")
                    kv("新签退款 / 率", "\(row.new_refund_count) 笔 · \(Ratio.pctText(row.new_refund_rate))")
                }
                Section("续费与售后") {
                    kv("续费单数 / 金额", "\(row.renewal_count) 单 · \(row.renewal_amount.map { "¥\(Fmt.money($0))" } ?? "—")")
                    kv("续费退款 / 率", "\(row.renewal_refund_count) 笔 · \(Ratio.pctText(row.renewal_refund_rate))")
                    kv("售后退款 / 率", "\(row.after_sale_refund_count) 笔 · \(Ratio.pctText(row.after_sale_refund_rate))")
                    kv("客诉 / 客诉率", "\(row.complaint_count) 件 · \(Ratio.pctText(row.complaint_rate))")
                }
                Section("有效与实收口径") {
                    kv("有效签约", "\(row.effective_count) 单 · \(row.effective_amount.map { "¥\(Fmt.money($0))" } ?? "—")")
                    kv("实际到账", "\(row.actual_count) 单 · \(row.actual_amount.map { "¥\(Fmt.money($0))" } ?? "—")")
                }
                if canSeeSnapshots {
                    Section("版本变更快照（\(snapshots.count)）") {
                        if !loadedSnaps {
                            ProgressView()
                        } else if snapshots.isEmpty {
                            Text("暂无历史修改快照").font(.caption).foregroundStyle(Theme.textTertiary)
                        } else {
                            ForEach(snapshots) { s in
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack {
                                        Text(s.version.map { "v\($0)" } ?? "—").font(.caption.weight(.bold))
                                        Text(s.changed_by_name ?? "系统").font(.caption).foregroundStyle(Theme.textSecondary)
                                        Spacer()
                                        Text(String((s.created_at ?? "").prefix(16))).font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                    }
                                    if let reason = s.change_reason { Text("原因：\(snapshotReason(reason))").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                }
                            }
                        }
                    }
                }
                if canWrite {
                    Section {
                        if row.version != nil && row.id > 0 {
                            Button("编辑此条日报（带版本校验）") { onEdit() }.foregroundStyle(Theme.accent)
                        } else {
                            Text("缺少有效版本，请刷新后再编辑").foregroundStyle(Theme.feedbackError)
                        }
                        Button("删除此条日报", role: .destructive) { confirmDelete = true }
                    }
                }
            }
            .navigationTitle("CPS 日报全字段")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } } }
            .task {
                guard canSeeSnapshots, !loadedSnaps else { return }
                snapshots = (try? await API.cpsMetricSnapshots(row.id)) ?? []
                loadedSnaps = true
            }
            .onGrowthDismiss { confirmDelete = false }
            .alert("确认删除此条 CPS 日报？", isPresented: $confirmDelete) {
                Button("取消", role: .cancel) {}
                Button("删除", role: .destructive) { onDelete() }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func snapshotReason(_ raw: String?) -> String {
        switch raw {
        case "manual": return "手工录入"
        case "hard_delete_before_reimport": return "重新导入前清理已删除记录"
        case "flow_dims_enrich": return "补录投流维度"
        default: return StatusLabels.snapshotReason(raw)
        }
    }

    private func kv(_ k: String, _ v: String) -> some View {
        HStack {
            Text(k).font(.subheadline).foregroundStyle(Theme.textSecondary)
            Spacer()
            Text(v).font(.subheadline.weight(.medium)).foregroundStyle(Theme.textPrimary).monospacedDigit()
        }
    }
}

private struct CpsMetricEditorSheet: View {
    let channels: [CpsDictItem]
    let products: [CpsDictItem]
    let existing: CpsMetricRow?
    let onSaved: () -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var statDate = Date()
    @State private var channelId = 0
    @State private var productId = 0
    @State private var unitPrice = ""
    @State private var newSign = "0"
    @State private var newTerminate = "0"
    @State private var newRefund = "0"
    @State private var renewal = "0"
    @State private var renewalRefund = "0"
    @State private var afterSale = "0"
    @State private var complaints = "0"
    @State private var remark = ""
    @State private var saving = false
    @State private var error: String?
    @State private var conflict: CpsMetricRow?
    @State private var conflictEditor: CpsMetricRow?
    @State private var initialized = false
    @State private var initialDraft: [String] = []
    private var draft: [String] {
        [CpsDatePreset.ymdString(statDate), String(channelId), String(productId), unitPrice,
         newSign, newTerminate, newRefund, renewal, renewalRefund, afterSale, complaints, remark]
    }
    private var isDirty: Bool { initialized && draft != initialDraft }
    private var canSave: Bool {
        (existing.map { $0.id > 0 && $0.version != nil } ?? (channelId > 0 && productId > 0))
            && BusinessNumber.validDecimal(unitPrice, optional: true)
            && [newSign, newTerminate, newRefund, renewal, renewalRefund, afterSale, complaints]
                .allSatisfy { BusinessNumber.validInteger($0) }
    }
    @FocusState private var focusedField: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("基础维度") {
                    if let ex = existing {
                        LabeledContent("日期", value: ex.stat_date)
                        LabeledContent("渠道", value: ex.displayChannel)
                        LabeledContent("产品", value: ex.displayProduct)
                    } else {
                        DatePicker("统计日期", selection: $statDate, in: ...CpsDatePreset.todayEnd, displayedComponents: .date)
                            .environment(\.calendar, CpsDatePreset.beijingCalendar)
                            .environment(\.timeZone, CpsDatePreset.beijingCalendar.timeZone)
                        Picker("渠道", selection: $channelId) { ForEach(channels) { Text($0.name).tag($0.id) } }
                        Picker("产品", selection: $productId) { ForEach(products) { Text($0.name).tag($0.id) } }
                    }
                    AdaptiveRow {
                        Text("单价（元）")
                        TextField("留空使用字典价", text: $unitPrice).keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing).focused($focusedField, equals: "单价")
                            .accessibilityLabel("单价，留空使用字典价")
                    }
                }
                Section("成交与退款数据") {
                    intRow("新签单数", $newSign)
                    intRow("新签解约", $newTerminate)
                    intRow("新签退款", $newRefund)
                    intRow("续费单数", $renewal)
                    intRow("续费退款", $renewalRefund)
                    intRow("售后退款", $afterSale)
                    intRow("客诉件数", $complaints)
                    TextField("备注", text: $remark, axis: .vertical).focused($focusedField, equals: "备注")
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
                if let original = conflict {
                    Section("已有日报") {
                        Text("\(original.stat_date) · \(original.displayChannel) · \(original.displayProduct)")
                        Text("新签 \(original.new_sign_count) · 续费 \(original.renewal_count) · 实收 \(original.actual_count) 笔")
                        if let amount = original.actual_amount {
                            LabeledContent("实收金额", value: "¥\(Fmt.decimal(amount, digits: 2))")
                        }
                        if let version = original.version, original.id > 0 {
                            LabeledContent("原记录版本", value: "v\(version)")
                            Button("切换到编辑原记录") { conflictEditor = original }
                            Text("将打开原记录，取消编辑可返回当前草稿。").font(.caption)
                        } else {
                            Text("缺少有效版本，请刷新列表后编辑。").foregroundStyle(Theme.feedbackError)
                        }
                    }
                }
            }
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .onChange(of: statDate) { conflict = nil; error = nil }
            .onChange(of: channelId) { conflict = nil; error = nil }
            .onChange(of: productId) { conflict = nil; error = nil }
            .onGrowthDismiss { conflictEditor = nil }
            .sheet(item: $conflictEditor) { original in
                CpsMetricEditorSheet(channels: channels, products: products, existing: original) {
                    onSaved()
                    dismiss()
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(existing == nil ? "录入 CPS 日报" : "编辑 CPS 日报")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("完成") { focusedField = nil }
                }
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "保存中…" : "保存") { Task { await save() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || !canSave)
                }
            }
            .onAppear {
                guard !initialized else { return }
                initialized = true
                if let ex = existing {
                    channelId = ex.channel_id ?? 0
                    productId = ex.product_id ?? 0
                    unitPrice = ex.unit_price.map { String($0) } ?? ""
                    newSign = String(ex.new_sign_count)
                    newTerminate = String(ex.new_terminate_count)
                    newRefund = String(ex.new_refund_count)
                    renewal = String(ex.renewal_count)
                    renewalRefund = String(ex.renewal_refund_count)
                    afterSale = String(ex.after_sale_refund_count)
                    complaints = String(ex.complaint_count)
                    remark = ex.remark ?? ""
                } else {
                    channelId = channels.first?.id ?? 0
                    productId = products.first?.id ?? 0
                }
                initialDraft = draft
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func intRow(_ title: String, _ binding: Binding<String>) -> some View {
        AdaptiveRow {
            Text(title)
            TextField("0", text: binding).keyboardType(.numberPad).multilineTextAlignment(.trailing)
                .monospacedDigit().focused($focusedField, equals: title).accessibilityLabel(title)
        }
    }

    private func save() async {
        guard !saving else { return }
        saving = true
        error = nil
        conflict = nil
        defer { saving = false }
        do {
            var body: [String: JSONValue] = [
                "new_sign_count": .int(try BusinessNumber.integer(newSign, "新签单数")),
                "new_terminate_count": .int(try BusinessNumber.integer(newTerminate, "新签解约")),
                "new_refund_count": .int(try BusinessNumber.integer(newRefund, "新签退款")),
                "renewal_count": .int(try BusinessNumber.integer(renewal, "续费单数")),
                "renewal_refund_count": .int(try BusinessNumber.integer(renewalRefund, "续费退款")),
                "after_sale_refund_count": .int(try BusinessNumber.integer(afterSale, "售后退款")),
                "complaint_count": .int(try BusinessNumber.integer(complaints, "客诉件数")),
                "remark": .string(remark)
            ]
            if !unitPrice.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                body["unit_price"] = .double(try BusinessNumber.decimal(unitPrice, "单价"))
            }
            if let ex = existing {
                guard let version = ex.version, ex.id > 0 else { error = "缺少有效版本，请刷新后再编辑"; return }
                body["version"] = .int(version)
                _ = try await API.cpsUpdateMetric(ex.id, body: body)
            } else {
                guard channelId > 0, productId > 0 else { error = "请选择渠道和产品"; return }
                let date = CpsDatePreset.ymdString(statDate)
                // 兼容尚未实现 create_only 的服务端。并发创建仍由支持该标记的后端原子拒绝。
                let matches = try await API.cpsMetrics(pageSize: 1, startDate: date, endDate: date,
                                                       channelIds: [channelId], productIds: [productId])
                if let row = matches.rows.first, row.stat_date == date,
                   row.channel_id == channelId, row.product_id == productId {
                    conflict = row
                    error = "同日期、渠道和产品已有日报。草稿已保留，未覆盖原记录。"
                    return
                }
                guard matches.total == 0, matches.rows.isEmpty else {
                    error = "无法核对是否已有该日报，请刷新后重试。"
                    return
                }
                try Task.checkCancellation()
                body["stat_date"] = .string(date)
                body["channel_id"] = .int(channelId)
                body["product_id"] = .int(productId)
                _ = try await Services.cpsCreateMetric(body)
            }
            onSaved()
            dismiss()
        } catch let api as APIError where api.isConflict && existing == nil {
            error = "同日期、渠道和产品已有日报。草稿已保留，未覆盖原记录。"
            if let raw = api.existing, let encoded = try? JSONEncoder().encode(raw),
               let row = try? JSONDecoder().decode(CpsMetricRow.self, from: encoded),
               row.id > 0, row.stat_date == CpsDatePreset.ymdString(statDate),
               row.channel_id == channelId, row.product_id == productId {
                conflict = row
            } else {
                error = "日报已存在，未能核对原记录。草稿已保留，请刷新列表后编辑。"
            }
        } catch let e {
            error = e.userFacingMessage
        }
    }
}
