import SwiftUI

// ============================================================================
// 首页主动经营脉冲（对齐 Mac mini v1.112.0 HomeOperatingPulse.jsx）
// ----------------------------------------------------------------------------
// · 数据源：GET /api/dashboard/proactive-pulse（纯只读聚合）
// · 展示 overall_state（需关注 / 数据滞后 / 降级 / 平稳）、摘要芯片、新鲜度告警、最多 6 条高优动作
// · 点动作直接跳转对应页面；项目类动作支持行内直接唤起快速更新
// ============================================================================

private struct DashboardProjectPeriodKey: EnvironmentKey {
    static let defaultValue: ReportingPeriod? = nil
}

extension EnvironmentValues {
    var dashboardProjectPeriod: ReportingPeriod? {
        get { self[DashboardProjectPeriodKey.self] }
        set { self[DashboardProjectPeriodKey.self] = newValue }
    }
}

struct DashboardProjectDestination: View {
    let project: Project

    static func period(for project: Project) -> ReportingPeriod? {
        if project.isContinuous {
            if let goal = project.goal_period {
                return ReportingPeriod(year: goal.year, quarter: goal.quarter)
            }
            if let year = project.cycle_goal?.year, let quarter = project.cycle_goal?.quarter {
                return ReportingPeriod(year: year, quarter: quarter)
            }
        }
        guard let year = project.year, let quarter = project.quarter else { return nil }
        return ReportingPeriod(year: year, quarter: quarter)
    }

    var body: some View {
        let period = Self.period(for: project)
        ProjectDetailView(projectId: project.id)
            .environment(\.dashboardProjectPeriod, period)
            .safeAreaInset(edge: .top, spacing: 0) {
                if project.isContinuous, let period {
                    Text("运营目标 · \(period.label)　\(project.progressText)")
                        .font(.caption.weight(.medium)).monospacedDigit()
                        .foregroundStyle(Theme.textSecondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 16).padding(.vertical, 8)
                        .background(Theme.bgCard)
                }
            }
    }
}

// MARK: - 共用的单行入口与可读宽度详情

struct CompactReportButton: View {
    let title: String
    let summary: String
    var icon: String? = nil
    var tone: Color = Theme.accent
    var refreshing = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 9) {
                Group {
                    if refreshing {
                        ProgressView().controlSize(.small)
                    } else if let icon {
                        Image(systemName: icon).font(.subheadline)
                    } else {
                        Circle().fill(tone).frame(width: 7, height: 7)
                    }
                }
                .foregroundStyle(tone)
                .accessibilityHidden(true)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 9) { reportText }.fixedSize(horizontal: true, vertical: false)
                    VStack(alignment: .leading, spacing: 3) { reportText }.padding(.vertical, 8)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.textTertiary).accessibilityHidden(true)
            }
            .padding(.horizontal, Theme.Spacing.group)
            .frame(maxWidth: .infinity, minHeight: Theme.Spacing.touch)
            .background(Theme.bgCard)
            .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
            .overlay(RoundedRectangle(cornerRadius: Theme.radius).strokeBorder(Theme.border))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title)，\(summary)")
    }

    @ViewBuilder private var reportText: some View {
        Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary)
        Text(summary).font(.footnote).monospacedDigit().foregroundStyle(Theme.textSecondary)
    }
}

struct CompactReportSheet<Content: View>: View {
    @Environment(\.dismiss) private var dismiss
    let title: String
    @ViewBuilder var content: Content

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) { content }
                    .padding(16)
                    .frame(maxWidth: Layout.readableMax, alignment: .leading)
                    .frame(maxWidth: .infinity)
            }
            .background(Theme.bgLayout)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
            }
        }
        .formSheet()
        .refinedSurface()
    }
}

extension ProactivePulseData {
    var pulseStateLabel: String {
        switch overall_state {
        case "attention": return "今日需关注"
        case "stale": return "数据有滞后"
        case "degraded": return "部分降级"
        default: return stale_warnings.isEmpty ? "经营平稳" : "数据有滞后"
        }
    }

    // 摘要分类可能重叠。入口只计实际可读的高优事项。
    var compactSummary: String {
        items.isEmpty ? pulseStateLabel : "\(items.count) 项待看"
    }

    var pulseTone: Color {
        overall_state == "attention" || overall_state == "degraded" ? Theme.down : Theme.graphite
    }
}

struct HomeOperatingPulseView: View {
    let pulse: ProactivePulseData
    var projects: [Project] = []
    var onOpenUrl: (String) -> Void
    var onRefresh: () -> Void
    var onQuickUpdate: ((Int) -> Void)? = nil
    var refreshing = false
    var refreshError: String? = nil

    private enum Destination {
        case url(String)
        case quickUpdate(Int)
    }

    @State private var showingPulse = false
    @State private var next: Destination?

    var body: some View {
        CompactReportButton(
            title: "经营脉冲", summary: refreshing ? "正在刷新" : pulse.compactSummary,
            tone: refreshError == nil ? pulse.pulseTone : Theme.feedbackError, refreshing: refreshing
        ) { showingPulse = true }
        .onGrowthDismiss { next = nil; showingPulse = false }
        .sheet(isPresented: $showingPulse, onDismiss: openDestination) {
            HomeOperatingPulseSheet(
                pulse: pulse, projects: projects, refreshing: refreshing, refreshError: refreshError,
                onRefresh: onRefresh,
                onOpenUrl: { next = .url($0); showingPulse = false },
                onQuickUpdate: onQuickUpdate == nil ? nil : { next = .quickUpdate($0); showingPulse = false }
            )
        }
    }

    // 先等脉冲完全退场，再让首页或全局路由展示下一个弹窗。
    private func openDestination() {
        defer { next = nil }
        switch next {
        case .url(let url): onOpenUrl(url)
        case .quickUpdate(let id): onQuickUpdate?(id)
        case nil: break
        }
    }
}

struct HomeOperatingPulseSheet: View {
    let pulse: ProactivePulseData
    let projects: [Project]
    let refreshing: Bool
    let refreshError: String?
    let onRefresh: () -> Void
    let onOpenUrl: (String) -> Void
    let onQuickUpdate: ((Int) -> Void)?

    @Environment(\.ability) private var ability
    @State private var showAI = false

    var body: some View {
        CompactReportSheet(title: "经营脉冲") {
            HStack(spacing: 10) {
                StatusTag(pulse.pulseStateLabel, color: pulse.pulseTone)
                Spacer(minLength: 0)
                Button(action: onRefresh) {
                    Group {
                        if refreshing { ProgressView().controlSize(.small) }
                        else { Image(systemName: "arrow.clockwise") }
                    }
                    .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .disabled(refreshing)
                .accessibilityLabel("刷新经营脉冲")
                if ability.can(.aiUse) {
                    Button { showAI = true } label: {
                        Label("问 AI", systemImage: "sparkles").font(.subheadline.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .sheet(isPresented: $showAI) {
                        AIChatPanel(currentObject: AIRequestObject(page: "dashboard", label: "经营脉冲"))
                            .trackAdaptiveTier()
                    }
                }
            }
            if let refreshError { InlineBanner(text: refreshError, tone: .warning) }
            summary
            if pulse.items.isEmpty {
                Text("暂无高优事项").font(.subheadline).foregroundStyle(Theme.textSecondary)
            } else {
                ForEach(pulse.items) { item in actionCard(item) }
            }
        }
    }

    private var summary: some View {
        VStack(alignment: .leading, spacing: 8) {
            FlowLayout(spacing: 6) {
                if let p = pulse.sections?.projects, p.status != "forbidden" {
                    if let count = p.risk_count, count > 0 { chip("风险项目 \(count)", "/projects", alert: true) }
                    if let count = p.due_count, count > 0 { chip("到期/逾期 \(count)", "/today") }
                    if let count = p.stale_count, count > 0 { chip("久未更新 \(count)", "/today") }
                }
                if let alerts = pulse.sections?.forecast_alerts, alerts.status != "forbidden",
                   let count = alerts.open_count, count > 0 {
                    chip("预测告警 \(count)", "/forecast", alert: true)
                }
                if let room = pulse.sections?.cps_war_room, room.status == "ok", ability.canAccessCpsWarRoom {
                    chip("CPS 作战室 · P0 \(room.p0_count ?? 0) / P1 \(room.p1_count ?? 0)",
                         "/cps?tab=war-room", alert: (room.p0_count ?? 0) > 0)
                }
                if let weekly = pulse.sections?.weekly_insights, weekly.status != "forbidden",
                   let count = weekly.draft_count, count > 0 {
                    chip("待确认洞察 \(count)", "/insights")
                }
                if let cps = pulse.freshness?.cps, cps.status != "forbidden", let date = cps.latest_date {
                    chip("CPS 至 \(date)", "/cps?tab=overview", alert: cps.stale == true || cps.status == "stale")
                }
                if let aso = pulse.freshness?.aso, aso.status != "forbidden", let date = aso.latest_date {
                    chip("ASO 至 \(date)", "/aso", alert: aso.stale == true || aso.status == "stale")
                }
            }
            if let date = pulse.freshness?.data_as_of ?? pulse.generated_at {
                Text("数据截至 \(String(date.prefix(16)).replacingOccurrences(of: "T", with: " "))")
                    .font(.caption).monospacedDigit().foregroundStyle(Theme.textSecondary)
            }
            ForEach(Array(pulse.stale_warnings.enumerated()), id: \.offset) { _, warning in
                InlineBanner(text: warning)
            }
        }
    }

    private func chip(_ text: String, _ url: String, alert: Bool = false) -> some View {
        Button { onOpenUrl(url) } label: {
            Text(text).font(.caption.weight(.semibold))
                .foregroundStyle(alert ? Theme.down : Theme.graphite)
                .padding(.horizontal, 10).frame(minHeight: 36)
                .background(Theme.bgCard)
                .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
        }
        .buttonStyle(.plain)
    }

    private func actionCard(_ item: ProactivePulseData.Item) -> some View {
        CardView(refined: true, padding: 12) {
            VStack(alignment: .leading, spacing: 7) {
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    Circle().fill(["critical", "P0"].contains(item.priority) ? Theme.down : Theme.graphite)
                        .frame(width: 6, height: 6)
                    Text(item.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                }
                if let summary = item.summary, !summary.isEmpty {
                    Text(summary).font(.footnote).foregroundStyle(Theme.textSecondary)
                }
                FlowLayout(spacing: 8) {
                    if let owner = item.owner_name { Text(owner).lineLimit(1) }
                    if let dept = item.dept_name { Text(dept) }
                    if let impact = item.impact_amount, impact != 0 {
                        Text("影响 \(Fmt.signedMoney(impact))").monospacedDigit()
                            .foregroundStyle(impact >= 0 ? Theme.up : Theme.down)
                    }
                }
                .font(.caption).foregroundStyle(Theme.textSecondary)
                HStack(spacing: 10) {
                    if item.can_quick_update, item.source_type == "project", let id = item.source_id, let onQuickUpdate {
                        Button("快速更新") { onQuickUpdate(id) }.buttonStyle(.borderedProminent)
                    }
                    if let url = item.action_url, !url.isEmpty,
                       DeepLink.parse(url) != .cps(tab: "war-room") || ability.canAccessCpsWarRoom {
                        if item.source_type == "project", let id = item.source_id,
                           let project = projects.first(where: { $0.id == id && $0.isContinuous }),
                           DeepLink.parse(url) == .project(id: id) {
                            NavigationLink(item.action_label ?? "查看") { DashboardProjectDestination(project: project) }
                        } else {
                            Button(item.action_label ?? "查看") { onOpenUrl(url) }
                        }
                    }
                }
                .font(.footnote.weight(.semibold)).buttonStyle(.bordered)
            }
        }
    }
}
