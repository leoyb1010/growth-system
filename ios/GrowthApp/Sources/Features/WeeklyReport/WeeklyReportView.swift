import SwiftUI
import UIKit

@MainActor
@Observable
final class WeeklyReportVM {
    var history: [WeeklyReportSummary] = []
    var selectedReportId: Int?
    var content: WeeklyReportContent?
    var loading = false
    var generating = false
    var savingConclusion = false
    var genStep = 0
    var error: String?
    var saveMessage: String?
    var shareImage: UIImage?
    var exporting = false
    @ObservationIgnored private var generation = 0

    func loadInitial(reportID: Int? = nil) async {
        generation += 1
        let req = generation
        loading = (content == nil); error = nil
        async let histTask = try? API.weeklyReports()
        async let latestTask = Self.fetchReport(reportID)
        do {
            let latest = try await latestTask
            let h = (await histTask) ?? []
            guard req == generation else { return }
            history = h
            content = latest
            selectedReportId = latest.id
        } catch let err {
            let h = (await histTask) ?? []
            guard req == generation else { return }
            history = h
            // 无历史周报时后端返回 404/空：退回空态展示「生成本周周报」按钮，而非报错页
            if reportID == nil, let api = err as? APIError, api.httpStatus == 404 || api.code == 404 {
                content = nil; error = nil
            } else {
                if err.invalidatesVisibleData { content = nil }
                error = err.userFacingMessage
            }
        }
        if req == generation { loading = false }
    }

    private static func fetchReport(_ id: Int?) async throws -> WeeklyReportContent {
        if let id { return try await API.report(id) }
        return try await API.latestReport()
    }

    func selectReport(_ id: Int) async {
        if id == selectedReportId && content != nil && error == nil { return }
        generation += 1
        let req = generation
        loading = true; error = nil; saveMessage = nil
        do {
            let loaded = try await API.report(id)
            guard req == generation else { return }
            content = loaded
            selectedReportId = id
        } catch let err {
            guard req == generation else { return }
            error = err.userFacingMessage
        }
        if req == generation { loading = false }
    }

    static let genSteps = ["汇总数据", "整理内容", "排版输出"]

    func generate() async throws {
        generation += 1
        loading = false
        generating = true; error = nil; genStep = 0; saveMessage = nil; shareImage = nil
        let ticker = Task { [weak self] in
            for step in 1..<Self.genSteps.count {
                try? await Task.sleep(nanoseconds: 900_000_000)
                if Task.isCancelled { return }
                self?.genStep = step
            }
        }
        defer { ticker.cancel(); generating = false }
        do {
            let latest = try await API.generateReport()
            content = latest
            selectedReportId = latest.id
            if let list = try? await API.weeklyReports() { history = list }
        } catch let err {
            error = err.userFacingMessage
            throw err
        }
        genStep = Self.genSteps.count
    }

    func saveConclusion(reportId: Int, baseRev: Int, text: String) async throws {
        savingConclusion = true; error = nil; saveMessage = nil
        defer { savingConclusion = false }
        let saved = try await API.saveWeeklyReportContent(reportId, conclusion: text, baseRev: baseRev)
        guard selectedReportId == reportId, saved.id == reportId else { return }
        content = saved.content_json
        shareImage = nil
        saveMessage = "核心结论已保存"
    }

    func exportPng() async {
        guard !exporting else { return }
        shareImage = nil
        guard let id = content?.id else { return }
        let request = generation
        exporting = true; error = nil
        defer { exporting = false }
        do {
            let ts = String(Int(Date().timeIntervalSince1970 * 1000))
            let data = try await APIClient.shared.downloadData("/weekly-reports/\(id)/png", query: ["t": ts])
            guard request == generation, content?.id == id else { return }
            if let img = UIImage(data: data) { shareImage = img }
            else { error = "PNG 生成异常" }
        } catch let err {
            if request == generation, content?.id == id { error = err.userFacingMessage }
        }
    }
}

private struct EditConclusionTarget: Identifiable {
    let id: Int
    let baseRev: Int
    let initialText: String
}

struct WeeklyReportView: View {
    var initialReportID: Int? = nil
    @Environment(SessionManager.self) private var session
    @Environment(\.ability) private var ability
    @Environment(\.adaptiveTier) private var tier
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var vm = WeeklyReportVM()
    private var showsHistoryColumn: Bool {
        tier.isWide && !typeSize.isAccessibilitySize && vm.history.count > 1
    }
    @State private var showShare = false
    @State private var showRegenerateConfirm = false
    @State private var shareTask: Task<Void, Never>?
    @State private var showImages = false
    @State private var editConclusionTarget: EditConclusionTarget?
    @State private var showHistorySheet = false
    @State private var showRiskDetails = false

    private var canEditConclusion: Bool {
        ability.can(.weeklyReportUpdate) && session.user?.isSuperAdmin == true && vm.content?.id != nil && vm.content?.preview != true
    }

    var body: some View {
        ScrollView {
            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.loadInitial(reportID: initialReportID) } }, hasContent: vm.content != nil) {
                if let c = vm.content {
                    Group {
                        if showsHistoryColumn {
                            AdaptiveTwoColumn(minTier: .wide, spacing: 16, leadingRatio: 0.28) {
                                historyListCard
                            } trailing: {
                                reportDetailBody(c)
                            }
                        } else {
                            reportDetailBody(c).readableColumn()
                        }
                    }
                    .padding(16)
                    .contentColumn()
                } else {
                    emptyState
                }
            }
        }
        .refreshable { await vm.loadInitial(reportID: vm.selectedReportId) }
        .background(Theme.bgLayout)
        .overlay(alignment: .center) { if vm.generating { generatingOverlay } }
        .animation(reduceMotion ? nil : Motion.standard, value: vm.generating)
        .preference(key: ActiveAIObjectKey.self, value: vm.content?.id.map {
            AIRequestObject(page: "weekly-reports", reportId: $0, label: vm.content?.week_start)
        })
        .navigationTitle("周报与复盘")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                if !showsHistoryColumn && vm.history.count > 1 {
                    Button { showHistorySheet = true } label: { Image(systemName: "clock.arrow.circlepath") }
                        .accessibilityLabel("切换历史周报")
                }
                if vm.content?.id != nil && vm.content?.preview != true {
                    Button {
                        shareTask = Task {
                            await vm.exportPng()
                            if !Task.isCancelled, vm.shareImage != nil { showShare = true }
                        }
                    } label: {
                        if vm.exporting { ProgressView() } else { Image(systemName: "square.and.arrow.up") }
                    }
                    .disabled(vm.exporting || vm.generating || vm.loading)
                    .accessibilityLabel("导出周报长图")
                }
                Menu {
                    if vm.content?.id != nil && vm.content?.preview != true {
                        Button { showImages = true } label: { Label("周报配图", systemImage: "photo.on.rectangle") }
                            .gatedAction(.weeklyReportUpdate, ability)
                    }
                    Button { Task { await vm.loadInitial(reportID: vm.selectedReportId) } } label: {
                        Label("刷新当前周报", systemImage: "arrow.clockwise")
                    }
                    .disabled(vm.loading || vm.generating)
                    Button(role: .destructive) { showRegenerateConfirm = true } label: {
                        Label("重新生成本周周报", systemImage: "sparkles")
                    }
                    .disabled(vm.generating || vm.exporting || vm.loading)
                    .gatedAction(.weeklyReportGenerate, ability)
                } label: {
                    if vm.generating { ProgressView() } else { Image(systemName: "ellipsis.circle") }
                }
                .accessibilityLabel("更多周报操作")
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in
            shareTask?.cancel()
            showShare = false; showImages = false; editConclusionTarget = nil; showHistorySheet = false
            showRiskDetails = false
        }
        .confirmationDialog("重新生成本周周报？", isPresented: $showRegenerateConfirm, titleVisibility: .visible) {
            Button("重新生成并覆盖", role: .destructive) { Task { try? await vm.generate() } }
            Button("取消", role: .cancel) {}
        } message: {
            Text("将根据最新业务数据重新汇总生成周报，可能覆盖此前手工修改的结论。")
        }
        .sheet(isPresented: $showShare, onDismiss: { vm.shareImage = nil }) {
            if let img = vm.shareImage { ShareSheet(items: [img]) }
        }
        .sheet(isPresented: $showImages) {
            if let id = vm.content?.id {
                ReportImagesView(reportId: id, projects: vm.content?.project_progress ?? [])
            }
        }
        .sheet(item: $editConclusionTarget) { target in
            EditConclusionSheet(target: target) { revision, text in
                try await vm.saveConclusion(reportId: target.id, baseRev: revision, text: text)
            } onLatest: { latest in
                if vm.selectedReportId == target.id { vm.content = latest }
            }
        }
        .sheet(isPresented: $showHistorySheet) {
            NavigationStack {
                List(vm.history) { item in
                    Button {
                        showHistorySheet = false
                        Task { await vm.selectReport(item.id) }
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text("\(item.week_start ?? "—") 至 \(item.week_end ?? "—")")
                                    .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary).monospacedDigit()
                                if let g = item.generated_at {
                                    Text("生成于 \(String(g.prefix(16)))").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                }
                            }
                            Spacer()
                            if item.id == vm.selectedReportId {
                                Image(systemName: "checkmark").foregroundStyle(Theme.accent)
                            }
                        }
                    }
                }
                .navigationTitle("历史周报（\(vm.history.count)）")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("关闭") { showHistorySheet = false } }
                }
            }
            .formSheet()
            .refinedSurface()
        }
        .task { if vm.content == nil { await vm.loadInitial(reportID: initialReportID) } }
        .refinedSurface()
    }

    private var historyListCard: some View {
        CardView(refined: true) {
            LazyVStack(alignment: .leading, spacing: 8) {
                SectionTitle(text: "历史期次（\(vm.history.count)）")
                ForEach(vm.history) { item in
                    let active = item.id == vm.selectedReportId
                    Button {
                        Task { await vm.selectReport(item.id) }
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(item.week_start ?? "—") ~ \(item.week_end ?? "—")")
                                    .font(.caption.weight(active ? .bold : .medium)).monospacedDigit()
                                    .foregroundStyle(active ? Theme.accentFg : Theme.textPrimary)
                            }
                            Spacer()
                        }
                        .padding(.horizontal, 10).touchTarget()
                        .background(active ? Theme.accent : Theme.surface1)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(active ? .isSelected : [])
                }
            }
        }
    }

    private func reportDetailBody(_ c: WeeklyReportContent) -> some View {
        VStack(spacing: 12) {
            if let msg = vm.saveMessage {
                InlineBanner(text: msg, tone: .success) { vm.saveMessage = nil }
            }
            headerCard(c)
            CardView(refined: true) {
                VStack(alignment: .leading, spacing: 8) {
                    SectionTitle(
                        text: "本周核心结论",
                        action: canEditConclusion ? {
                            if let id = c.id {
                                editConclusionTarget = EditConclusionTarget(
                                    id: id,
                                    baseRev: c.content_rev ?? 0,
                                    initialText: c.displayConclusion ?? ""
                                )
                            }
                        } : nil,
                        actionLabel: "编辑"
                    )
                    if let conclusion = c.displayConclusion, !conclusion.isEmpty {
                        Text(conclusion).font(.subheadline).foregroundStyle(Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
                    } else {
                        Text("暂无核心结论").font(.caption).foregroundStyle(Theme.textTertiary)
                    }
                }
            }
            if let deptSummary = c.kpi_dept_summary {
                kpiDeptSummaryCard(deptSummary)
            } else if let kpiRows = c.kpi_summary, !kpiRows.isEmpty {
                kpiSummaryFallbackCard(kpiRows)
            }
            if let biz = c.business_summary,
               ((biz.aso?.enabled != false && biz.aso?.has_data == true) || (biz.cps?.enabled != false && biz.cps?.has_data == true)) {
                businessSummaryCard(biz)
            }
            if let att = c.week_attention, !att.isEmpty {
                weekAttentionCard(att)
            }
            if let rw = c.risk_and_warnings,
               !((rw.risk_projects ?? []).isEmpty && (rw.severe_warnings ?? []).isEmpty) {
                CompactReportButton(title: "风险与预警", summary: "\(rw.risk_projects?.count ?? 0) 个项目 · \(rw.severe_warnings?.count ?? 0) 条预警",
                                    icon: "exclamationmark.circle", tone: Theme.feedbackError) {
                    showRiskDetails = true
                }
                .sheet(isPresented: $showRiskDetails) {
                    CompactReportSheet(title: "风险与预警") { riskAndWarningsCard(rw) }
                }
            }
            if let projects = c.project_progress, !projects.isEmpty {
                CardView(refined: true) { VStack(alignment: .leading, spacing: 10) {
                    SectionTitle(text: "重点工作进展（\(projects.count)）")
                    ForEach(projects) { p in projectRow(p) }
                }}
            }
            if let nextWork = c.next_week_key_work, !nextWork.isEmpty {
                CardView(refined: true) { VStack(alignment: .leading, spacing: 10) {
                    SectionTitle(text: "下周重点工作（\(nextWork.count)）")
                    ForEach(nextWork) { p in projectRow(p) }
                }}
            }
            if let achs = c.new_achievements, !achs.isEmpty {
                CardView(refined: true) { VStack(alignment: .leading, spacing: 8) {
                    SectionTitle(text: "新增成果（\(achs.count)）")
                    ForEach(achs) { a in
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                if let d = a.dept_name, !d.isEmpty {
                                    Text(d).font(.caption2).foregroundStyle(Theme.textTertiary)
                                }
                                Text(a.project_name ?? a.achievement_type ?? "成果").font(.subheadline).bold()
                                Spacer()
                                if let pr = a.priority, !pr.isEmpty { StatusTag(pr) }
                            }
                            if let q = a.quantified_result, !q.isEmpty {
                                Text(q).font(.caption).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        if a.id != achs.last?.id { Divider() }
                    }
                }}
            }
            Color.clear.frame(height: 84)
        }
    }

    private func headerCard(_ c: WeeklyReportContent) -> some View {
        CardView(refined: true) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("增长组业务周报").font(.title3).bold()
                    if c.preview {
                        Text("部门预览 · 不入库，无法配图或导出")
                            .font(.caption).foregroundStyle(Theme.textSecondary)
                            .accessibilityHint("正式周报请联系管理员生成")
                    }
                    Label("\(c.week_start ?? "—") 至 \(c.week_end ?? "—")", systemImage: "calendar")
                        .font(.caption).foregroundStyle(Theme.textSecondary).monospacedDigit()
                    if let gen = c.generated_at, !gen.isEmpty {
                        Text("生成于 \(String(gen.prefix(16)).replacingOccurrences(of: "T", with: " "))")
                            .font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                    }
                }
                Spacer()
            }
        }
    }

    private func kpiDeptSummaryCard(_ summary: ReportKpiDeptSummary) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    SectionTitle(text: "部门 KPI 计分卡")
                    Spacer()
                    if let tp = summary.time_progress {
                        Text("时间进度 \(Fmt.pct(tp))")
                            .font(.caption2.weight(.semibold)).monospacedDigit()
                            .foregroundStyle(Theme.textSecondary)
                            .padding(.horizontal, 8).padding(.vertical, 3)
                            .background(Theme.sunk)
                            .clipShape(Capsule())
                    }
                }
                if let total = summary.total_gmv {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("总 GMV 达成").font(.caption2).foregroundStyle(Theme.textSecondary)
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Text(total.actual.map { Fmt.decimal($0) } ?? "—")
                                    .font(.title3.weight(.bold)).monospacedDigit()
                                if let t = total.target {
                                    Text("/ \(Fmt.decimal(t))")
                                        .font(.caption).foregroundStyle(Theme.textTertiary).monospacedDigit()
                                }
                            }
                        }
                        Spacer()
                        VStack(alignment: .trailing, spacing: 3) {
                            if let rate = total.rate {
                                Text(Fmt.pct(rate))
                                    .font(.headline.weight(.bold)).monospacedDigit()
                                    .foregroundStyle(rate >= (summary.time_progress ?? 50) ? Theme.up : Theme.down)
                            }
                            if let wow = total.wow_actual_delta, wow != 0 {
                                Text("周环比 \(wow > 0 ? "+" : "")\(Fmt.decimal(wow))")
                                    .font(.caption2.weight(.medium)).monospacedDigit()
                                    .foregroundStyle(wow > 0 ? Theme.up : Theme.down)
                            }
                        }
                    }
                    .padding(10)
                    .background(Theme.surface1)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
                }
                if let depts = summary.departments, !depts.isEmpty {
                    VStack(spacing: 10) {
                        ForEach(depts) { d in
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(d.dept_name).font(.subheadline.weight(.semibold))
                                    Spacer()
                                    if let gmv = d.gmv {
                                        if let actual = gmv.actual, let target = gmv.target {
                                            Text("\(Fmt.decimal(actual)) / \(Fmt.decimal(target))")
                                                .font(.caption).foregroundStyle(Theme.textSecondary).monospacedDigit()
                                        }
                                        if let rate = gmv.rate {
                                            StatusTag(Fmt.pct(rate), color: rate >= (summary.time_progress ?? 50) ? Theme.up : Theme.down)
                                        }
                                    }
                                }
                                if let others = d.others, !others.isEmpty {
                                    ScrollView(.horizontal, showsIndicators: false) {
                                        HStack(spacing: 6) {
                                            ForEach(others) { o in
                                                HStack(spacing: 4) {
                                                    Text(o.indicator).font(.caption2).foregroundStyle(Theme.textSecondary)
                                                    if let r = o.rate {
                                                        Text(Fmt.pct(r)).font(.caption2.weight(.semibold)).monospacedDigit()
                                                            .foregroundStyle(Theme.textPrimary)
                                                    }
                                                }
                                                .padding(.horizontal, 7).padding(.vertical, 3)
                                                .background(Theme.surface1)
                                                .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                                            }
                                        }
                                    }
                                }
                            }
                            if d.id != depts.last?.id { Divider() }
                        }
                    }
                }
            }
        }
    }

    private func kpiSummaryFallbackCard(_ rows: [ReportKpiRow]) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 8) {
                SectionTitle(text: "核心指标汇总（\(rows.count)）")
                ForEach(rows) { r in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            if let d = r.dept_name, !d.isEmpty {
                                Text(d).font(.caption2).foregroundStyle(Theme.textTertiary)
                            }
                            Text(r.indicator).font(.subheadline.weight(.medium))
                        }
                        Spacer()
                        VStack(alignment: .trailing, spacing: 2) {
                            if let a = r.actual, let t = r.target {
                                Text("\(Fmt.decimal(a))/\(Fmt.decimal(t))\(r.unit ?? "")")
                                    .font(.caption).monospacedDigit().foregroundStyle(Theme.textSecondary)
                            }
                            if let rate = r.completion_rate {
                                Text(Fmt.pct(rate)).font(.caption.weight(.bold)).monospacedDigit()
                                    .foregroundStyle(rate >= 80 ? Theme.up : Theme.textPrimary)
                            }
                        }
                    }
                    if r.id != rows.last?.id { Divider() }
                }
            }
        }
    }

    private func businessSummaryCard(_ biz: ReportBusinessSummary) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(text: "重点业务速览")
                if let aso = biz.aso, aso.enabled != false, aso.has_data == true, let cur = aso.current {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text("ASO 优化").font(.subheadline.weight(.semibold))
                            Spacer()
                            if let ch = aso.keyword_changes {
                                let up = (ch.new_t1?.count ?? 0) + (ch.new_t3?.count ?? 0)
                                let dn = (ch.lost_t1?.count ?? 0) + (ch.lost_t3?.count ?? 0)
                                if up > 0 || dn > 0 {
                                    Text("新进 \(up) · 掉出 \(dn)")
                                        .font(.caption2).monospacedDigit().foregroundStyle(Theme.textSecondary)
                                }
                            }
                        }
                        LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible()), GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
                            miniMetricCell("优化词", cur.optimized_keywords.map(String.init) ?? "—")
                            miniMetricCell("T1", cur.t1_keywords.map(String.init) ?? "—")
                            miniMetricCell("T3", cur.t3_keywords.map(String.init) ?? "—")
                            miniMetricCell("总消耗", cur.total_cost.map { "¥\(Fmt.money($0))" } ?? "—")
                        }
                    }
                    .padding(10)
                    .background(Theme.surface1)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
                }
                if let cps = biz.cps, cps.enabled != false, cps.has_data == true, let cur = cps.current {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text("连包投流（CPS）").font(.subheadline.weight(.semibold))
                            Spacer()
                            if let dod = cps.day_over_day?.actual_amount_delta_pct {
                                Text("环比 \(dod >= 0 ? "+" : "")\(Fmt.pct(dod))")
                                    .font(.caption2.weight(.semibold)).monospacedDigit()
                                    .foregroundStyle(dod >= 0 ? Theme.up : Theme.down)
                            }
                        }
                        LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible()), GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
                            miniMetricCell("实收", cur.actual_amount.map { "¥\(Fmt.money($0))" } ?? "—")
                            miniMetricCell("新签", cur.new_sign.map(String.init) ?? "—")
                            miniMetricCell("续费", cur.renewal.map(String.init) ?? "—")
                            miniMetricCell("预警", cur.alert_count.map(String.init) ?? "0")
                        }
                    }
                    .padding(10)
                    .background(Theme.surface1)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
                }
            }
        }
    }

    private func miniMetricCell(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption2).foregroundStyle(Theme.textTertiary)
            Text(value).font(.subheadline.weight(.bold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func weekAttentionCard(_ items: [ReportAttentionItem]) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "本周重点关注（\(items.count)）")
                ForEach(items) { item in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            if let d = item.dept_name, !d.isEmpty {
                                Text(d).font(.caption2).foregroundStyle(Theme.textTertiary)
                            }
                            Text(item.name).font(.subheadline.weight(.semibold))
                            Spacer()
                            if item.decision_needed == true { StatusTag("需决策", color: Theme.accent) }
                            if let st = item.status, !st.isEmpty { StatusTag(st) }
                        }
                        if let pt = item.project_progress_text, !pt.isEmpty {
                            Text(pt).font(.caption).foregroundStyle(Theme.textSecondary)
                        }
                        if let risk = item.risk_desc, !risk.isEmpty {
                            Text("风险：\(risk)").font(.caption).foregroundStyle(Theme.feedbackError)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    if item.id != items.last?.id { Divider() }
                }
            }
        }
    }

    private func riskAndWarningsCard(_ rw: ReportRiskAndWarnings) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(text: "风险与指标预警")
                if let risks = rw.risk_projects, !risks.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("风险项目（\(risks.count)）").font(.caption.weight(.semibold)).foregroundStyle(Theme.feedbackError)
                        ForEach(risks) { r in
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) {
                                    if let d = r.dept_name, !d.isEmpty {
                                        Text(d).font(.caption2).foregroundStyle(Theme.textTertiary)
                                    }
                                    Text(r.name).font(.subheadline.weight(.medium))
                                }
                                if let desc = r.risk_desc, !desc.isEmpty {
                                    Text(desc).font(.caption).foregroundStyle(Theme.textSecondary)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(8)
                            .background(Theme.surface1)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                        }
                    }
                }
                if let warnings = rw.severe_warnings, !warnings.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("滞后指标预警（\(warnings.count)）").font(.caption.weight(.semibold)).foregroundStyle(Theme.feedbackError)
                        ForEach(warnings) { w in
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("\(w.dept_name ?? "") · \(w.indicator)").font(.caption.weight(.semibold))
                                    if let gap = w.gap, !gap.isEmpty {
                                        Text("缺口 \(gap)").font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                                    }
                                }
                                Spacer()
                                if let rate = w.completion_rate {
                                    StatusTag(Fmt.pct(rate), color: Theme.down)
                                }
                            }
                            .padding(8)
                            .background(Theme.surface1)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                        }
                    }
                }
            }
        }
    }

    private func projectRow(_ p: ReportProject) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                if let d = p.dept_name, !d.isEmpty { Text(d).font(.caption2).foregroundStyle(Theme.textSecondary) }
                Text(p.name ?? "—").font(.subheadline).bold()
                Spacer()
                StatusTag(p.displayStatus)
            }
            Text(p.progressText).font(.caption).foregroundStyle(Theme.textSecondary)
            if let w = p.weekly_progress, !w.isEmpty { Text(w).font(.caption).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true) }
            if let next = p.next_week_focus, !next.isEmpty {
                Text("下周计划：\(next)").font(.caption).foregroundStyle(Theme.textTertiary).fixedSize(horizontal: false, vertical: true)
            }
            Divider()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 4)
    }

    private var emptyState: some View {
        VStack(spacing: 12) {
            Image(systemName: "doc.text").font(.largeTitle).foregroundStyle(Theme.textSecondary)
            Text("还没有周报").foregroundStyle(Theme.textSecondary)
            StatusButton(title: "生成本周周报", successText: "已生成", icon: "sparkles",
                         fullWidth: false) { try await vm.generate() }
                .gatedAction(.weeklyReportGenerate, ability)
        }.frame(maxWidth: .infinity, minHeight: 300)
    }

    private var generatingOverlay: some View {
        VStack(spacing: 10) {
            Text("正在生成周报…").font(.caption).foregroundStyle(Theme.textSecondary)
            StepProgress(steps: WeeklyReportVM.genSteps, current: vm.genStep)
                .frame(maxWidth: 300)
        }
        .padding(16)
        .background(Theme.bgCard)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
        .shadow(color: Theme.cardShadowStrong, radius: 18, y: 8)
        .padding(.horizontal, 24)
        .transition(.opacity.combined(with: .scale(scale: 0.96)))
    }
}

private struct EditConclusionSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var text: String
    @State private var saving = false
    @State private var error: String?
    @State private var latest: WeeklyReportContent?
    @State private var needsComparison = false
    @State private var confirmSave = false
    let target: EditConclusionTarget
    let onSave: (Int, String) async throws -> Void
    let onLatest: (WeeklyReportContent) -> Void

    init(target: EditConclusionTarget, onSave: @escaping (Int, String) async throws -> Void,
         onLatest: @escaping (WeeklyReportContent) -> Void) {
        self.target = target
        _text = State(initialValue: target.initialText)
        self.onSave = onSave
        self.onLatest = onLatest
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("本周核心结论（将保留手工编辑标记，不被自动重生成覆盖）") {
                    TextEditor(text: $text)
                        .disabled(saving)
                        .frame(minHeight: 160)
                        .font(.subheadline)
                }
                if let error {
                    Section { Text(error).font(.footnote).foregroundStyle(Theme.feedbackError) }
                }
                if let latest {
                    Section("服务端最新结论 · 版本 \(latest.content_rev ?? 0)") {
                        Text(latest.displayConclusion ?? "暂无核心结论").textSelection(.enabled)
                        Button("采用最新结论并关闭") { dismiss() }.disabled(saving)
                    }
                } else if needsComparison {
                    Button("重新获取最新结论") { Task { await fetchLatest() } }.disabled(saving)
                }
            }
            .navigationTitle("编辑核心结论")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "处理中…" : "保存") {
                        if needsComparison { confirmSave = true }
                        else { Task { await save() } }
                    }
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(saving || confirmSave || (needsComparison && latest == nil))
                }
            }
            .onGrowthDismiss { confirmSave = false }
            .confirmationDialog("用当前草稿替换服务端最新结论？", isPresented: $confirmSave, titleVisibility: .visible) {
                Button("确认保存草稿", role: .destructive) { Task { await save() } }
                Button("返回核对", role: .cancel) {}
            }
        }
        .interactiveDismissDisabled(saving || needsComparison || text != target.initialText)
        .formSheet()
        .refinedSurface()
    }

    private func fetchLatest() async {
        saving = true
        defer { saving = false }
        do {
            let report = try await API.report(target.id)
            guard report.id == target.id else { throw APIError.decoding }
            latest = report
            onLatest(report)
            error = "周报已被他人修改。上方保留了你的草稿，请与最新结论核对。"
        } catch let err {
            error = "草稿已保留，暂时无法读取最新结论。" + (err.userFacingMessage ?? "")
        }
    }

    private func save() async {
        guard !saving, !needsComparison || latest != nil else { return }
        saving = true; error = nil
        do {
            let revision = latest.map { $0.content_rev ?? 0 } ?? target.baseRev
            try await onSave(revision, text.trimmingCharacters(in: .whitespacesAndNewlines))
            dismiss()
        } catch let err as APIError where err.isConflict {
            needsComparison = true
            latest = nil
            await fetchLatest()
        } catch let err {
            error = err.userFacingMessage
        }
        saving = false
    }
}
