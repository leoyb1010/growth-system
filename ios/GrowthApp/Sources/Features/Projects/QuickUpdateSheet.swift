import SwiftUI

/// 快速更新（PUT /projects/:id/quick-update）。项目详情与今日更新队列共用同一套提交逻辑。
enum QuickUpdate {
    /// `.conflict`：乐观锁撞车（409）。保留草稿，与最新快照逐字段合并后再提交。
    enum Result: Equatable {
        case cancelled
        case success
        case conflict(String)
        case failure(String)
    }

    enum Conflict: Hashable {
        case progress(original: Int, latest: Int)
        case status(original: String, latest: String)

        var summary: String {
            switch self {
            case let .progress(original, latest): return "进度 · 原来 \(original)% · 最新 \(latest)%"
            case let .status(original, latest): return "状态 · 原来 \(original) · 最新 \(latest)"
            }
        }
    }

    struct Merge {
        let progress: Int
        let status: String
        let conflicts: [Conflict]
    }

    /// weekly_progress 为追加文本，不回传历史。只比较会覆盖服务端值的两个字段。
    static func merge(original: Project, progress: Int, status: String, latest: Project) -> Merge {
        let editedProgress = !original.isContinuous && !latest.isContinuous && progress != original.progress_pct
        let editedStatus = status != original.status
        var conflicts: [Conflict] = []
        if editedProgress && latest.progress_pct != original.progress_pct && progress != latest.progress_pct {
            conflicts.append(.progress(original: original.progress_pct, latest: latest.progress_pct))
        }
        if editedStatus && latest.status != original.status && status != latest.status {
            conflicts.append(.status(original: original.status, latest: latest.status))
        }
        return Merge(progress: editedProgress ? progress : latest.progress_pct,
                     status: editedStatus ? status : latest.status, conflicts: conflicts)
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
        guard !Task.isCancelled else { return .cancelled }
        guard !fields.isEmpty else { return .failure("没有可提交的内容") }
        guard let updatedAt, !updatedAt.isEmpty else { return .failure("缺少项目版本，请刷新后再试") }
        do {
            try await API.quickUpdateProject(projectId, fields: fields, updatedAt: updatedAt)
            return .success
        } catch let e as APIError {
            if e.isConflict { return .conflict(e.message) }
            return .failure(e.userFacingMessage ?? e.message)
        } catch {
            guard let msg = error.userFacingMessage else { return .cancelled }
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
                                    if index + 1 < projects.count { index += 1 } else { dismiss() }
                                    await onSaved(p)
                                },
                                onSkip: projects.count > 1 ? {
                                    if index + 1 < projects.count { index += 1 } else { dismiss() }
                                } : nil)
                    // 换下一条时重建表单状态（进度/状态/输入框都按新项目初始化）
                    .id(projects[index].id)
            }
        }
        .formSheet()
        .presentationDetents([.large])
        .refinedSurface()
    }
}

private struct QuickUpdateForm: View {
    @FocusState private var editingNote: Bool
    @State private var project: Project
    /// (第几条, 共几条)；nil = 单条模式
    let position: (Int, Int)?
    let onSaved: (Project) async -> Void
    let onSkip: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @State private var progress: Int
    @State private var status: String
    @State private var weeklyProgress = ""
    @State private var conflicts: [QuickUpdate.Conflict] = []
    @State private var saving = false
    @State private var error: String?
    @State private var confirmOverwrite = false

    private var isDirty: Bool {
        progress != project.progress_pct || status != project.status || !weeklyProgress.isEmpty || !conflicts.isEmpty
    }

    private let statuses = ["未启动", "进行中", "合作中", "阻塞中", "风险", "完成"]

    init(project: Project, position: (Int, Int)?, onSaved: @escaping (Project) async -> Void, onSkip: (() -> Void)?) {
        _project = State(initialValue: project); self.position = position; self.onSaved = onSaved; self.onSkip = onSkip
        _progress = State(initialValue: project.progress_pct)
        _status = State(initialValue: project.status)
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
                    ForEach(statuses.contains(status) ? statuses : statuses + [status], id: \.self) { Text($0).tag($0) }
                }.pickerStyle(.menu)
            }
            Section("追加本周进展（可选）") {
                TextEditor(text: $weeklyProgress).frame(minHeight: 100).focused($editingNote)
                    .accessibilityLabel("本周进展")
            }
            if let error {
                Section {
                    Text(error).foregroundStyle(Theme.feedbackError).font(.footnote)
                    ForEach(conflicts, id: \.self) { detail in
                        Text(detail.summary).font(.footnote).foregroundStyle(Theme.textPrimary)
                    }
                    if !conflicts.isEmpty {
                        Button("冲突字段采用最新值，保留其余修改") {
                            for conflict in conflicts {
                                switch conflict {
                                case .progress: progress = project.progress_pct
                                case .status: status = project.status
                                }
                            }
                            conflicts = []
                            self.error = nil
                        }
                    }
                }
            }
        }
        .disabled(saving)
        .interactiveDismissDisabled(saving || isDirty)
        .onGrowthDismiss { confirmOverwrite = false }
        .confirmationDialog("确认用当前填写的值覆盖冲突字段？", isPresented: $confirmOverwrite, titleVisibility: .visible) {
            Button("确认保存", role: .destructive) { submitDraft() }
            Button("返回核对", role: .cancel) {}
        } message: {
            if project.isContinuous {
                Text("最新状态 \(project.status)\n当前填写 \(status)")
            } else {
                Text("最新进度 \(project.progress_pct)% · \(project.status)\n当前填写 \(progress)% · \(status)")
            }
        }
        .navigationTitle(position.map { "补更新 \($0.0) / \($0.1)" } ?? "更新项目")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button(position == nil ? "取消" : "结束") { dismiss() }.disabled(saving) }
            ToolbarItem(placement: .confirmationAction) {
                Button(position.map { $0.0 < $0.1 ? "保存并下一条" : "保存" } ?? "保存") {
                    if conflicts.isEmpty { submitDraft() } else { confirmOverwrite = true }
                }
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(saving || confirmOverwrite)
            }
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("完成") { editingNote = false }
            }
            if let onSkip {
                ToolbarItem(placement: .bottomBar) { Button("跳过这条", action: onSkip).disabled(saving) }
            }
        }
    }

    private func submitDraft() {
        guard !saving else { return }
        saving = true
        Task { await save() }
    }

    private func save() async {
        defer { saving = false }
        let f = QuickUpdate.fields(original: project, progress: progress, status: status, weeklyProgress: weeklyProgress)
        switch await QuickUpdate.submit(projectId: project.id, fields: f, updatedAt: project.updated_at) {
        case .cancelled:
            return
        case .success:
            error = nil
            await onSaved(project)
        case .conflict:
            do {
                let latest = try await API.projectRelations(project.id).project
                guard latest.id == project.id, let version = latest.updated_at, !version.isEmpty else {
                    throw APIError.local("未取得最新项目版本")
                }
                let merged = QuickUpdate.merge(original: project, progress: progress, status: status, latest: latest)
                project = latest
                progress = merged.progress
                status = merged.status
                conflicts = merged.conflicts
                error = conflicts.isEmpty ? "已合并他人的更新。请核对后再次保存。" : "以下字段也被他人修改，请核对后保存。"
            } catch let err {
                if let message = err.userFacingMessage { error = "无法合并最新版本，草稿已保留。" + message }
            }
        case .failure(let msg):
            error = msg
        }
    }
}
