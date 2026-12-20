import SwiftUI
import PhotosUI
import UIKit

@MainActor
@Observable
final class ReportImagesVM {
    let reportId: Int
    var assets: [ReportAsset] = []
    var loading = false
    var uploading = false
    var error: String?
    init(reportId: Int) { self.reportId = reportId }

    func load() async {
        loading = assets.isEmpty; error = nil
        do { assets = try await API.reportAssets(reportId) }
        catch let err { if err.invalidatesVisibleData { assets = [] }; error = err.userFacingMessage }
        loading = false
    }

    /// 收原始 Data 而不是 UIImage：缩放/编码/base64 全在后台做（见 ImagePipeline），
    /// 主线程不再因为一张 12MP 照片卡住几百毫秒。
    func upload(data: Data, projectId: Int?, section: String) async {
        uploading = true; error = nil
        guard let base64 = await ImagePipeline.prepareUpload(data) else {
            // 原来这里是 `guard ... else { uploading = false; return }` —— 静默失败，
            // 用户选完图什么都不发生，也不知道为什么。
            error = "图片处理失败，请换一张试试"
            uploading = false
            return
        }
        do {
            _ = try await API.uploadAsset(reportId: reportId, projectId: projectId, section: section, base64: base64, mime: "image/jpeg", caption: nil)
            await load()
        } catch let err { error = err.userFacingMessage }
        uploading = false
    }

    func delete(_ asset: ReportAsset) async {
        do { try await API.deleteAsset(reportId: reportId, assetId: asset.id); assets.removeAll { $0.id == asset.id } }
        catch { self.error = "删除失败" }
    }
}

struct ReportImagesView: View {
    @State private var vm: ReportImagesVM
    let projects: [ReportProject]
    @Environment(\.dismiss) var dismiss
    @State private var selectedScope: String = "cover" // "cover" 或 project id 字符串
    @State private var showingPicker = false
    @State private var pickerItem: PhotosPickerItem?

    init(reportId: Int, projects: [ReportProject]) {
        _vm = State(initialValue: ReportImagesVM(reportId: reportId))
        self.projects = projects
    }

    private var scopeOptions: [(String, String)] {
        var opts = [("cover", "📌 整报封面 / 通用图")]
        for p in projects { opts.append((String(p.id), "\(p.dept_name ?? "")\(p.dept_name != nil ? " · " : "")\(p.name ?? "项目")")) }
        return opts
    }

    private var currentAssets: [ReportAsset] {
        if selectedScope == "cover" { return vm.assets.filter { $0.section == "cover" || $0.project_id == nil } }
        return vm.assets.filter { String($0.project_id ?? -1) == selectedScope }
    }

    var body: some View {
        Group {
        NavigationStack {
            VStack(spacing: 12) {
                Picker("配图位置", selection: $selectedScope) {
                    ForEach(scopeOptions, id: \.0) { Text($0.1).tag($0.0) }
                }.pickerStyle(.menu).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal)

                Button { showingPicker = true } label: {
                    HStack { Image(systemName: "plus"); Text("添加图片") }
                        .frame(maxWidth: .infinity).padding()
                        .background(Theme.primary.opacity(0.1)).foregroundStyle(Theme.primary)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
                }.padding(.horizontal)

                if vm.uploading { ProgressView("上传中…") }
                if let err = vm.error { Text(err).font(.caption).foregroundStyle(Theme.feedbackError) }

                ScrollView {
                    if currentAssets.isEmpty {
                        Text("该位置暂无配图").foregroundStyle(Theme.textSecondary).padding(.top, 40)
                    } else {
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150, maximum: 220), spacing: 12)], spacing: 12) {
                            ForEach(currentAssets) { asset in
                                assetCell(asset)
                            }
                        }.padding(.horizontal)
                    }
                }
            }
            .padding(.top)
            .navigationTitle("周报配图")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .task { if vm.assets.isEmpty { await vm.load() } }
            .photosPicker(isPresented: $showingPicker, selection: $pickerItem, matching: .images)
            .onGrowthDismiss { showingPicker = false; pickerItem = nil }
            .onChange(of: pickerItem) { _, newItem in
                guard let newItem else { return }
                Task {
                    // loadTransferable 本来给的就是 Data，此前多绕一次 UIImage(data:)——
                    // 既在主线程整张解码，又让失败时无声无息（if let 直接落空）。
                    if let data = try? await newItem.loadTransferable(type: Data.self) {
                        let pid = selectedScope == "cover" ? nil : Int(selectedScope)
                        await vm.upload(data: data, projectId: pid, section: selectedScope == "cover" ? "cover" : "project")
                    } else {
                        vm.error = "读取所选照片失败"
                    }
                    pickerItem = nil
                }
            }
        }
            }.refinedSurface()
    }

    private func assetCell(_ asset: ReportAsset) -> some View {
        VStack(spacing: 6) {
            // 4:3 而不是写死 110pt 高：格子在 iPad 上会更宽，
            // 固定高会把 scaledToFill 的图裁成一条认不出内容的横带。
            // displayMaxPoints 同步抬到 200，否则 220px 解码铺 1290px 是糊的。
            AuthAsyncImage(path: asset.url, displayMaxPoints: 200)
                .aspectRatio(4.0 / 3.0, contentMode: .fill)
                .frame(maxWidth: .infinity)
                .clipShape(RoundedRectangle(cornerRadius: 8))
            HStack {
                if let c = asset.caption, !c.isEmpty { Text(c).font(.caption2).lineLimit(1) }
                Spacer()
                Button(role: .destructive) { Task { await vm.delete(asset) } } label: {
                    Image(systemName: "trash").font(.caption)
                }
            }
        }
        .padding(8)
        .background(Theme.bgCard)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusSmall))
        .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall).strokeBorder(Theme.border))
    }
}

/// 带鉴权的异步图片（附件 raw 需要 Bearer）。
///
/// 相比原实现修了三点：
///   · 走 ImageCache——原来每次视图出现都重新下载 + 重新解码，而它在 LazyVGrid 里，
///     滚动时 cell 复用会反复触发；
///   · 按显示尺寸解码，不再把原图整张解进内存；
///   · 失败不再是永久转圈（原来 `try?` 落空后 image 恒为 nil，ProgressView 转到天荒地老），
///     改为可点击重试的占位。
struct AuthAsyncImage: View {
    let path: String
    /// 展示尺寸（pt）。按 3x 屏换算成像素上限解码。
    var displayMaxPoints: CGFloat = 110

    private enum Phase: Equatable { case loading, loaded(UIImage), failed }
    @State private var phase: Phase = .loading

    var body: some View {
        Group {
        Group {
            switch phase {
            case .loaded(let img):
                Image(uiImage: img).resizable().scaledToFill()
            case .loading:
                Rectangle().fill(Theme.bgLayout).overlay(ProgressView())
            case .failed:
                Button {
                    phase = .loading
                    Task { await load() }
                } label: {
                    Rectangle().fill(Theme.bgLayout).overlay(
                        VStack(spacing: 4) {
                            Image(systemName: "photo.badge.exclamationmark")
                                .foregroundStyle(Theme.textTertiary)
                            Text("加载失败，点击重试").font(.caption2).foregroundStyle(Theme.textTertiary)
                        }
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel("图片加载失败，点击重试")
            }
        }
        .clipped()
        .task { await load() }
            }.refinedSurface()
    }

    private func load() async {
        // path 形如 /api/weekly-reports/:id/assets/:assetId/raw → 去掉 /api 前缀给 downloadData
        let apiPath = path.hasPrefix("/api") ? String(path.dropFirst(4)) : path
        let px = Int(displayMaxPoints * UIScreen.main.scale)
        if let img = await ImageCache.shared.image(path: apiPath, maxPixel: px) {
            phase = .loaded(img)
        } else if !Task.isCancelled {
            phase = .failed
        }
    }
}
