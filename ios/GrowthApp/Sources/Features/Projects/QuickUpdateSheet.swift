import SwiftUI

/// 快速更新（PUT /projects/:id/quick-update）。项目详情与今日更新队列共用同一套提交逻辑。
enum QuickUpdate {
    /// `.conflict`：乐观锁撞车（409）。不关面板，换上最新的 updated_at，让用户在新版本上再提交一次。
    enum Result: Equatable {
        case success
        case conflict(String)
        case failure(String)
    }

    /// 运营项目只更新实际进展与状态，不回写历史百分比；交付项目进度与状态总是带上：「进度没变」也是一次有效更新（今日更新队列靠这次留痕判定「今天已更新」）
    static func fields(original: Project, progress: Int, status: String, weeklyProgress: String) -> [String: JSONValue] {
        var f: [String: JSONValue] = [
            "status": JSONValue(status),
        ]
        if !original.isContinuous { f["progress_pct"] = JSONValue(max(0, min(100, progress))) }
        let text = weeklyProgress.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { f["weekly_progress"] = JSONValue(text) }
        return f
    }

    /// ⚠️ updatedAt 必须原样回传服务端给的值（projectController 乐观锁，缺了直接 400）
    static func submit(projectId: Int, fields: [String: JSONValue], updatedAt: String?) async -> Result {
        guard !fields.isEmpty else { return .success }
        do {
            try await API.quickUpdateProject(projectId, fields: fields, updatedAt: updatedAt)
            return .success
        } catch let e as APIError {
            if e.httpStatus == 409 { return .conflict(e.message) }
            return .failure(e.userFacingMessage ?? e.message)
        } catch {
            guard let msg = error.userFacingMessage else { return .success }  // 取消不算失败
            return .failure(msg)
        }
    }
}

/// 快速更新弹层。传一个项目 = 单条更新（只有「保存」）；传多个 = 补更新队列（「保存并下一条」）。
struct QuickUpdateSheet: View {
    let projects: [Project]
    /// 每保存成功一条回调一次（调用方刷新列表 / 详情）
    var onSaved: (Project) async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var index = 0

    var body: some View {
        NavigationStack {
            if projects.indices.contains(index) {
                QuickUpdateForm(project: projects[index],
                                position: projects.count > 1 ? (index + 1, projects.count) : nil,
                                onSaved: { p in
                                    await onSaved(p)
                                    if index + 1 < projects.count { index += 1 } else { dismiss() }
                                },
                                onSkip: projects.count > 1 ? {
                                    if index + 1 < projects.count { index += 1 } else { dismiss() }
                                } : nil)
                    // 换下一条时重建表单状态（进度/状态/输入框都按新项目初始化）
                    .id(projects[index].id)
            }
        }
        .presentationDetents([.large])
        .refinedSurface()
    }
}

private struct QuickUpdateForm: View {
    let project: Project
    /// (第几条, 共几条)；nil = 单条模式
    let position: (Int, Int)?
    let onSaved: (Project) async -> Void
    let onSkip: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @State private var progress: Int
    @State private var status: String
    @State private var weeklyProgress = ""
    @State private var token: String?
    @State private var saving = false
    @State private var error: String?
    @State private var isConflict = false

    private let statuses = ["未启动", "进行中", "合作中", "阻塞中", "风险", "完成"]

    init(project: Project, position: (Int, Int)?, onSaved: @escaping (Project) async -> Void, onSkip: (() -> Void)?) {
        self.project = project; self.position = position; self.onSaved = onSaved; self.onSkip = onSkip
        _progress = State(initialValue: project.progress_pct)
        _status = State(initialValue: project.status)
        _token = State(initialValue: project.updated_at)
    }

    var body: some View {
        Form {
            Section {
                Text(project.name).font(.subheadline.weight(.semibold))
                if let owner = project.owner_name { Text("负责人 \(owner)").font(.caption).foregroundStyle(Theme.textSecondary) }
            }
            if project.isContinuous {
                Section("本期目标") {
                    Text(project.progressText).font(.subheadline)
                    Text("运营状态由周期目标、检查点及风险评估。更新进展会保留历史记录。")
                        .font(.caption).foregroundStyle(Theme.textSecondary)
                }
            } else {
                Section("交付进度 \(progress)%") {
                    // 步长 1%（与 Web 今日更新一致）；滑块粗调 + 步进器微调
                    Slider(value: Binding(get: { Double(progress) }, set: { progress = Int($0.rounded()) }), in: 0...100, step: 1)
                        .accessibilityLabel("进度")
                        .accessibilityValue("\(progress)%")
                    Stepper("微调 \(progress)%", value: $progress, in: 0...100, step: 1)
                }
            }
            Section(project.isContinuous ? "执行状态" : "状态") {
                Picker("状态", selection: $status) {
                    ForEach(statuses, id: \.self) { Text($0).tag($0) }
                }.pickerStyle(.menu)
            }
            Section("追加本周进展（可选）") {
                TextEditor(text: $weeklyProgress).frame(minHeight: 80)
                    .accessibilityLabel("本周进展")
            }
            if let error {
                Section {
                    Text(error).foregroundStyle(isConflict ? Theme.downSoftText : Theme.danger).font(.caption)
                    if isConflict {
                        Text("已为你载入最新版本，再点一次「保存」即可按你的修改提交。")
                            .font(.caption2).foregroundStyle(Theme.textSecondary)
                    }
                }
            }
        }
        .navigationTitle(position.map { "补更新 \($0.0) / \($0.1)" } ?? "更新项目")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button(position == nil ? "取消" : "结束") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button(position.map { $0.0 < $0.1 ? "保存并下一条" : "保存" } ?? "保存") { Task { await save() } }
                    .disabled(saving)
            }
            if let onSkip {
                ToolbarItem(placement: .bottomBar) { Button("跳过这条", action: onSkip) }
            }
        }
    }

    private func save() async {
        saving = true; defer { saving = false }
        let f = QuickUpdate.fields(original: project, progress: progress, status: status, weeklyProgress: weeklyProgress)
        switch await QuickUpdate.submit(projectId: project.id, fields: f, updatedAt: token) {
        case .success:
            error = nil
            await onSaved(project)
        case .conflict(let msg):
            // 别人先改了：保留用户输入，只换最新版本号
            isConflict = true; error = msg
            if let latest = try? await API.projectRelations(project.id).project { token = latest.updated_at }
        case .failure(let msg):
            isConflict = false; error = msg
        }
    }
}
