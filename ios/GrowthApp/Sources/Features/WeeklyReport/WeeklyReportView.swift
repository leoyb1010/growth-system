import SwiftUI
import UIKit

@MainActor
@Observable
final class WeeklyReportVM {
    var content: WeeklyReportContent?
    var loading = false
    var generating = false
    var genStep = 0
    var error: String?
    var shareImage: UIImage?
    var exporting = false

    func loadLatest() async {
        loading = (content == nil); error = nil
        do { content = try await API.latestReport() }
        catch let err { if err.invalidatesVisibleData { content = nil }; error = err.userFacingMessage }
        loading = false
    }

    /// 生成周报的步骤名，与 web WeeklyReportPage 的 StepProgress 一致。
    static let genSteps = ["汇总数据", "整理内容", "排版输出"]

    /// 抛错而不是只记 error：三态按钮要靠 throw 切到 failure 态。
    /// 调用方要么 `try await`（按钮），要么 `try?`（工具栏图标，错误已经进 vm.error）。
    func generate() async throws {
        generating = true; error = nil; genStep = 0
        // 后端是一次调用，这里按耗时推进步骤（与 web 的 genStep 同为演出型进度）。
        // 真正的完成信号仍然只有请求返回，不会提前走到最后一步。
        let ticker = Task { [weak self] in
            for step in 1..<Self.genSteps.count {
                try? await Task.sleep(nanoseconds: 900_000_000)
                if Task.isCancelled { return }
                self?.genStep = step
            }
        }
        defer { ticker.cancel(); generating = false }
        do { content = try await API.generateReport() }
        catch let err {
            error = err.userFacingMessage
            throw err
        }
        genStep = Self.genSteps.count
    }

    func exportPng() async {
        guard let id = content?.id else { return }
        shareImage = nil; exporting = true; error = nil
        do {
            // 后端未对 PNG 设 no-store，重复导出会命中 URLSession 缓存拿到旧图。
            // 与 Web(WeeklyReportPage 的 ?t=Date.now()) 同样加时间戳打散缓存。
            let ts = String(Int(Date().timeIntervalSince1970 * 1000))
            let data = try await APIClient.shared.downloadData("/weekly-reports/\(id)/png", query: ["t": ts])
            if let img = UIImage(data: data) { shareImage = img }
            else { error = "PNG 生成异常" }
        } catch let err { error = err.userFacingMessage }
        exporting = false
    }
}

struct WeeklyReportView: View {
    @State private var vm = WeeklyReportVM()
    @Environment(\.ability) private var ability
    @State private var showShare = false
    @State private var showImages = false
    @State private var showRegenerateConfirm = false

    var body: some View {
        Group {
        // ⚠️ 这里**没有** NavigationStack：本页唯一入口是 ProfileView 里的 NavigationLink，
        // 已经在别人的栈里了。原先自带一层栈会造成嵌套：iPad 上外层栏被 tab pill 占住，
        // 「周报」标题掉出导航栏、降级成内容区顶部一行小字，两个 toolbar 按钮被上提去和 pill 抢同一行。
        // 同目录的 ActionItemsView / MonthlyAchievementView 都是不自带栈的正确写法。
        ScrollView {
            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.loadLatest() } }, hasContent: vm.content != nil) {
                if let c = vm.content {
                    VStack(spacing: 16) {
                        if c.preview { previewBanner }
                        headerCard(c)
                        if let conclusion = c.week_conclusion, !conclusion.isEmpty {
                            CardView(refined: true) { VStack(alignment: .leading, spacing: 6) {
                                SectionTitle(text: "本周核心结论")
                                Text(conclusion).font(.subheadline)
                            }}
                        }
                        if let projects = c.project_progress, !projects.isEmpty {
                            CardView(refined: true) { VStack(alignment: .leading, spacing: 10) {
                                SectionTitle(text: "重点工作进展（\(projects.count)）")
                                ForEach(projects) { p in projectRow(p) }
                            }}
                        }
                        if let achs = c.new_achievements, !achs.isEmpty {
                            CardView(refined: true) { VStack(alignment: .leading, spacing: 8) {
                                SectionTitle(text: "新增成果（\(achs.count)）")
                                ForEach(achs) { a in
                                    VStack(alignment: .leading) {
                                        Text(a.project_name ?? a.achievement_type ?? "成果").font(.subheadline).bold()
                                        if let q = a.quantified_result { Text(q).font(.caption).foregroundStyle(Theme.textSecondary) }
                                    }.frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }}
                        }
                    }.padding(16).readableColumn()
                } else {
                    emptyState
                }
            }
        }
        .refreshable { await vm.loadLatest() }
        .background(Theme.bgLayout)
        .overlay(alignment: .center) { if vm.generating { generatingOverlay } }
        .animation(Motion.standard, value: vm.generating)
        .navigationTitle("周报")
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                if vm.content?.id != nil {
                    Button { showImages = true } label: { Image(systemName: "photo.on.rectangle") }
                        .gatedAction(.weeklyReportUpdate, ability)
                    Button { Task { await vm.exportPng(); if vm.shareImage != nil { showShare = true } } } label: {
                        if vm.exporting { ProgressView() } else { Image(systemName: "square.and.arrow.up") }
                    }.disabled(vm.exporting)
                }
                // 刷新只读取最新周报，绝不静默覆盖手工编辑内容
                Button { Task { await vm.loadLatest() } } label: {
                    if vm.loading { ProgressView() } else { Image(systemName: "arrow.clockwise") }
                }
                .disabled(vm.loading || vm.generating)
                // 重新生成需显式二次确认（防误覆盖手工结论）
                Button { showRegenerateConfirm = true } label: {
                    if vm.generating { ProgressView() } else { Image(systemName: "sparkles") }
                }
                .disabled(vm.generating)
                .gatedAction(.weeklyReportGenerate, ability)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in showShare = false; showImages = false }
        .confirmationDialog("重新生成本周周报？", isPresented: $showRegenerateConfirm, titleVisibility: .visible) {
            Button("重新生成并覆盖", role: .destructive) { Task { try? await vm.generate() } }
            Button("取消", role: .cancel) {}
        } message: {
            Text("将根据最新业务数据重新汇总生成周报，可能覆盖此前手工修改的结论。")
        }
        .sheet(isPresented: $showShare) {
            if let img = vm.shareImage { ShareSheet(items: [img]) }
        }
        .sheet(isPresented: $showImages) {
            if let id = vm.content?.id {
                ReportImagesView(reportId: id, projects: vm.content?.project_progress ?? [])
            }
        }
        .task { if vm.content == nil { await vm.loadLatest() } }
            }.refinedSurface()
    }

    private func headerCard(_ c: WeeklyReportContent) -> some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 6) {
                Text("增长组业务周报").font(.title3).bold()
                Text("📅 \(c.week_start ?? "") 至 \(c.week_end ?? "")").font(.caption).foregroundStyle(Theme.textSecondary)
            }
        }
    }

    /// 部门口径周报只生成预览、不入库，配图与导出按钮会因此不可用。
    /// 不说明的话用户会以为已经保存成功。
    private var previewBanner: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "eye.circle.fill")
                .foregroundStyle(Theme.warning)
            VStack(alignment: .leading, spacing: 3) {
                Text("预览模式").font(.subheadline.weight(.semibold))
                Text("部门口径周报仅生成预览，不会入库，因此无法配图或导出 PNG。需要正式周报请联系管理员生成。")
                    .font(.caption).foregroundStyle(Theme.textSecondary)
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(Theme.warning.opacity(0.10))
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
        .overlay(
            RoundedRectangle(cornerRadius: Theme.radiusSmall)
                .strokeBorder(Theme.warning.opacity(0.35))
        )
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
            if let w = p.weekly_progress, !w.isEmpty { Text(w).font(.caption).foregroundStyle(Theme.textSecondary) }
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

    /// 生成期间的步骤条。压在内容上方而不是替换内容——刷新时旧周报还能继续看。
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
