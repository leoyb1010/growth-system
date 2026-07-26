import SwiftUI
import UIKit

@MainActor
final class WeeklyReportVM: ObservableObject {
    @Published var content: WeeklyReportContent?
    @Published var loading = false
    @Published var generating = false
    @Published var error: String?
    @Published var shareImage: UIImage?
    @Published var exporting = false

    func loadLatest() async {
        loading = (content == nil); error = nil
        do { content = try await API.latestReport() }
        catch let err { error = err.userFacingMessage }
        loading = false
    }

    func generate() async {
        generating = true; error = nil
        do { content = try await API.generateReport() }
        catch let err { error = err.userFacingMessage }
        generating = false
    }

    func exportPng() async {
        guard let id = content?.id else { return }
        exporting = true; error = nil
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
    @StateObject private var vm = WeeklyReportVM()
    @Environment(\.ability) private var ability
    @State private var showShare = false
    @State private var showImages = false

    var body: some View {
        NavigationStack {
            ScrollView {
                LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.loadLatest() } }) {
                    if let c = vm.content {
                        VStack(spacing: 16) {
                            if c.preview { previewBanner }
                            headerCard(c)
                            if let conclusion = c.week_conclusion, !conclusion.isEmpty {
                                CardView { VStack(alignment: .leading, spacing: 6) {
                                    SectionTitle(text: "本周核心结论")
                                    Text(conclusion).font(.subheadline)
                                }}
                            }
                            if let projects = c.project_progress, !projects.isEmpty {
                                CardView { VStack(alignment: .leading, spacing: 10) {
                                    SectionTitle(text: "重点工作进展（\(projects.count)）")
                                    ForEach(projects) { p in projectRow(p) }
                                }}
                            }
                            if let achs = c.new_achievements, !achs.isEmpty {
                                CardView { VStack(alignment: .leading, spacing: 8) {
                                    SectionTitle(text: "新增成果（\(achs.count)）")
                                    ForEach(achs) { a in
                                        VStack(alignment: .leading) {
                                            Text(a.project_name ?? a.achievement_type ?? "成果").font(.subheadline).bold()
                                            if let q = a.quantified_result { Text(q).font(.caption).foregroundStyle(Theme.textSecondary) }
                                        }.frame(maxWidth: .infinity, alignment: .leading)
                                    }
                                }}
                            }
                        }.padding(16)
                    } else {
                        emptyState
                    }
                }
            }
            .background(Theme.bgLayout)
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
                    // department_member 没有 weekly_report.generate，此前点了必然 403。
                    Button { Task { await vm.generate() } } label: {
                        if vm.generating { ProgressView() } else { Image(systemName: "arrow.clockwise") }
                    }
                    .disabled(vm.generating)
                    .gatedAction(.weeklyReportGenerate, ability)
                }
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
        }
    }

    private func headerCard(_ c: WeeklyReportContent) -> some View {
        CardView {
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
                StatusTag(p.status ?? "—")
            }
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
            Button("生成本周周报") { Task { await vm.generate() } }.buttonStyle(.borderedProminent)
        }.frame(maxWidth: .infinity, minHeight: 300)
    }
}
