import SwiftUI
import UIKit

// MARK: - 全局悬浮 AI 副驾（对齐 Web v1.111.4：页面感知 + Markdown 渲染 + 流式上翻保留 + 回到底部）

struct BadgeSummary: Decodable {
    let highRiskCount: Int?
    let unclosedCount: Int?
    let highSeverityGaps: Int?
    let urgentCount: Int?
    let staleCount: Int?
    let totalBadge: Int?
}

/// 由当前可见详情页上报。离开详情时 SwiftUI 自动恢复空值，不把项目带到其他页面。
struct ActiveAIObjectKey: PreferenceKey {
    static let defaultValue: AIRequestObject? = nil
    static func reduce(value: inout AIRequestObject?, nextValue: () -> AIRequestObject?) {
        if let next = nextValue() { value = next }
    }
}

struct FloatingAIOverlay: View {
    let chat: AIChatVM
    var currentObject: AIRequestObject?
    let hasBottomTabBar: Bool
    let usesToolbar: Bool
    @Binding var open: Bool
    @Environment(AppRouter.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isCompactHeight) private var short
    @State private var offset = CGSize.zero
    @State private var drag = CGSize.zero

    var body: some View {
        GeometryReader { geo in
            let bounds = DockBounds(size: geo.size, insets: geo.safeAreaInsets,
                                    hasBottomTabBar: hasBottomTabBar, short: short)
            let position = bounds.clamp(CGSize(width: offset.width + drag.width, height: offset.height + drag.height))
            ZStack(alignment: .bottomTrailing) {
                Color.clear
                if !usesToolbar {
                    bubble
                        .offset(position)
                        .padding(.trailing, 18 + bounds.insets.trailing)
                        .padding(.bottom, bounds.tabBarClearance)
                        .gesture(
                            DragGesture()
                                .onChanged { drag = $0.translation }
                                .onEnded { value in
                                    let predictedX = offset.width + value.predictedEndTranslation.width
                                    let y = offset.height + value.translation.height
                                    withAnimation(reduceMotion ? nil : Motion.controlGentle) {
                                        offset = bounds.dock(predictedX: predictedX, y: y)
                                        drag = .zero
                                    }
                                }
                        )
                }
            }
            .onChange(of: usesToolbar) { drag = .zero }
            .onChange(of: bounds) { _, next in
                drag = .zero
                offset = next.dock(predictedX: offset.width < 0 ? -next.size.width : 0, y: offset.height)
            }
        }
        .ignoresSafeArea(.keyboard)
        .onChange(of: router.activePage, initial: true) { syncContext() }
        .onChange(of: currentObject) { syncContext() }
        .onDisappear { chat.clear() }
        .onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in open = false }
        .sheet(isPresented: $open) { AIChatPanel(vm: chat) }
        .refinedSurface()
    }

    struct DockBounds: Equatable {
        let size: CGSize
        let insets: EdgeInsets
        let hasBottomTabBar: Bool
        let short: Bool
        var tabBarClearance: CGFloat { insets.bottom + (hasBottomTabBar ? (short ? 56 : 96) : 24) }
        private var safeWidth: CGFloat { max(0, size.width - insets.leading - insets.trailing) }

        func dock(predictedX: CGFloat, y: CGFloat) -> CGSize {
            FloatingAIOverlay.docked(predictedX: predictedX, y: y,
                                     in: CGSize(width: safeWidth, height: size.height),
                                     clearance: tabBarClearance, topClearance: insets.top + 56)
        }

        func clamp(_ point: CGSize) -> CGSize {
            let limit = dock(predictedX: -size.width, y: point.height)
            return CGSize(width: min(0, max(limit.width, point.width)), height: limit.height)
        }
    }

    private func syncContext() {
        chat.setContext(currentObject, fallback: router.activePage)
    }

    nonisolated static func docked(predictedX: CGFloat, y: CGFloat, in size: CGSize,
                                   clearance: CGFloat, topClearance: CGFloat = 56) -> CGSize {
        let bubble: CGFloat = 54
        let travel = max(0, size.width - bubble - 2 * 18)
        let maxUp = max(0, size.height - bubble - clearance - topClearance)
        return CGSize(width: predictedX < -travel / 2 ? -travel : 0, height: min(0, max(-maxUp, y)))
    }

    private var bubble: some View {
        Button { open = true } label: {
            BrandMark(size: 54)
                .shadow(color: Theme.cardShadowStrong, radius: 10, x: 0, y: 4)
        }
        .pressable()
        .accessibilityLabel("打开 AI 副驾")
    }
}

// MARK: - 聊天面板

struct ChatMessage: Identifiable {
    let id = UUID()
    let isUser: Bool
    var text: String
    /// 流式生成中：气泡以纯文本显示，结束后再一次性解析 Markdown，避免每 50ms 对整条回答重解析 AttributedString。
    var isStreaming = false
    /// 思考模型的推理过程（thinking 事件），仅展示用，不参与多轮历史。
    var thinking: String = ""
    var toolLabels: [String] = []
    var sources: [SSESource] = []
    var followUps: [String] = []
    var groundingNote: String?
}

@MainActor
@Observable
final class AIChatVM {
    var messages: [ChatMessage] = []
    var input = ""
    var streaming = false
    private(set) var sendTick = 0
    var page = "dashboard"
    var conversationId: Int?
    @ObservationIgnored private(set) var task: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    var currentObject: AIRequestObject?
    struct Body: Encodable {
        struct HistoryMessage: Encodable {
            let role: String
            let content: String
        }
        let query: String
        let currentPage: String
        let currentObject: AIRequestObject
        let messages: [HistoryMessage]?
        let conversationId: Int?

        init(query: String, currentPage: String, currentObject: AIRequestObject,
             messages: [HistoryMessage]? = nil, conversationId: Int? = nil) {
            self.query = query
            self.currentObject = currentObject
            self.messages = messages
            self.conversationId = conversationId
            // 验证器只接受 Web 页面键。原生细分视角原样保留在 currentObject.page。
            switch currentPage {
            case "projects", "achievements", "week", "kpis", "weekly_reports", "monthly_tasks":
                self.currentPage = currentPage
            case "metrics": self.currentPage = "kpis"
            case "today": self.currentPage = "week"
            case "weekly-reports": self.currentPage = "weekly_reports"
            case "monthly-tasks": self.currentPage = "monthly_tasks"
            default: self.currentPage = "dashboard"
            }
        }
    }

    private let stream: (Body) -> AsyncThrowingStream<SSEEvent, Error>

    init(stream: @escaping (Body) -> AsyncThrowingStream<SSEEvent, Error> = {
        APIClient.shared.stream("/ai/chat-stream", body: $0)
    }) {
        self.stream = stream
    }

    deinit { task?.cancel() }

    var suggestions: [String] {
        if page.hasPrefix("aso") {
            return ["哪些关键词排名下滑最明显？", "本周到榜率有什么变化？", "有哪些覆盖缺口值得优先优化？", "哪些产品的优化效果最好？"]
        }
        if page == "projects", currentObject?.projectId != nil {
            let name = currentObject?.label.map { "「\($0)」" } ?? "这个项目"
            return ["\(name)最近有哪些进展？", "\(name)还有哪些风险和阻塞？", "\(name)下一步最该推动什么？"]
        }
        if page.hasPrefix("cps") || page == "business" {
            return ["昨日 CPS 异动主因是什么？", "哪些渠道近期新签下滑明显？", "帮我解读本季 CPS 预测缺口", "客诉红线目前有风险吗？"]
        }
        switch page {
        case "projects":
            return ["哪些项目高风险且超过 3 天未更新？", "总结本周需要决策的项目", "帮我梳理阻塞项目的下一步动作", "哪些承接项目进度落后？"]
        case "metrics":
            return ["GMV 和利润分别落后时间进度多少？", "哪个部门本季缺口最大？", "帮我分析全年达成概率", "重点业务指标有哪些异常？"]
        default:
            return ["本周哪些项目有风险？", "GMV 为什么落后？", "帮我总结本周经营重点", "哪些事项需要今天收口？"]
        }
    }

    func setContext(_ object: AIRequestObject?, fallback: String) {
        currentObject = object
        page = object?.page ?? fallback
    }

    func send(_ text: String? = nil) {
        let q = (text ?? input).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, !streaming else { return }
        sendTick += 1
        input = ""
        // 有界多轮：最近 6 条已完成消息作为历史（服务端按 conversationId 优先取库内历史）
        let history = messages.suffix(6).compactMap { msg -> Body.HistoryMessage? in
            let t = msg.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty, !msg.isStreaming else { return nil }
            return Body.HistoryMessage(role: msg.isUser ? "user" : "assistant", content: t)
        }
        messages.append(ChatMessage(isUser: true, text: q))
        let reply = ChatMessage(isUser: false, text: "", isStreaming: true)
        messages.append(reply)
        generation += 1
        let request = generation
        let body = Body(query: q, currentPage: page, currentObject: currentObject ?? AIRequestObject(page: page),
                        messages: history.isEmpty ? nil : history, conversationId: conversationId)
        streaming = true
        let events = stream(body)
        task = Task { [weak self] in
            defer { self?.finish(request: request, replyID: reply.id) }
            var pending = ""
            var pendingThinking = ""
            var lastFlush = ContinuousClock.now
            let flushPending: @MainActor () -> Void = { [weak self] in
                guard (!pending.isEmpty || !pendingThinking.isEmpty), let self, self.generation == request,
                      let idx = self.messages.firstIndex(where: { $0.id == reply.id }) else { return }
                self.messages[idx].text += pending
                self.messages[idx].thinking += pendingThinking
                pending.removeAll(keepingCapacity: true)
                pendingThinking.removeAll(keepingCapacity: true)
                lastFlush = ContinuousClock.now
            }
            do {
                for try await event in events {
                    guard !Task.isCancelled, let self, self.generation == request else { return }
                    if event.type == "content", let text = event.text {
                        pending += text
                        if ContinuousClock.now - lastFlush >= .milliseconds(50) {
                            flushPending()
                        }
                    } else if event.type == "thinking", let text = event.text {
                        pendingThinking += text
                        if ContinuousClock.now - lastFlush >= .milliseconds(50) {
                            flushPending()
                        }
                    } else if event.type == "tool_call" {
                        if let idx = self.messages.firstIndex(where: { $0.id == reply.id }) {
                            let label = event.label ?? event.name ?? "查询数据"
                            if !self.messages[idx].toolLabels.contains(label) {
                                self.messages[idx].toolLabels.append(label)
                            }
                        }
                    } else if event.type == "grounding" {
                        if ((event.removed ?? 0) + (event.flagged ?? 0)) > 0,
                           let idx = self.messages.firstIndex(where: { $0.id == reply.id }) {
                            self.messages[idx].groundingNote = "部分数字未在系统中核实，已过滤"
                        }
                    } else if event.type == "done" {
                        if let cid = event.conversationId { self.conversationId = cid }
                        if let idx = self.messages.firstIndex(where: { $0.id == reply.id }) {
                            self.messages[idx].sources = event.sources ?? []
                            self.messages[idx].followUps = event.suggestedFollowUps ?? []
                            if event.isMock == true { self.messages[idx].groundingNote = "当前为规则降级回答" }
                        }
                    } else if event.type == "error" {
                        flushPending()
                        if let idx = self.messages.firstIndex(where: { $0.id == reply.id }) {
                            self.messages[idx].text += "\n" + (event.message ?? "AI 暂时不可用")
                        }
                    }
                }
                flushPending()
            } catch {
                flushPending()
                guard !Task.isCancelled, let self, self.generation == request,
                      let message = error.userFacingMessage,
                      let index = self.messages.firstIndex(where: { $0.id == reply.id }) else { return }
                let suffix = self.messages[index].text.isEmpty
                    ? "连接失败，\(message)" : "\n\n（连接中断，回答可能不完整）"
                self.messages[index].text += suffix
            }
        }
    }

    private func finish(request: Int, replyID: UUID) {
        guard generation == request else { return }
        if let index = messages.firstIndex(where: { $0.id == replyID }) {
            if messages[index].text.isEmpty { messages[index].text = "未收到回答，请重试。" }
            messages[index].isStreaming = false   // 结束后一次性解析 Markdown
        }
        streaming = false
        task = nil
    }

    func stop() {
        generation += 1
        task?.cancel()
        task = nil
        if streaming, let last = messages.indices.last, messages[last].text.isEmpty {
            messages[last].text = "已停止生成"
        }
        // generation 已递增，delayed 的 finish 会直接返回，这里负责把流式标记收口。
        for index in messages.indices where messages[index].isStreaming { messages[index].isStreaming = false }
        streaming = false
    }
    func clear() { stop(); messages.removeAll(); input = ""; conversationId = nil }
}

struct AIChatPanel: View {
    var currentObject: AIRequestObject? = nil
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var hClass
    @Environment(AppRouter.self) private var router
    @State private var vm: AIChatVM
    @State private var stopTick = 0
    private let shared: Bool

    init(currentObject: AIRequestObject? = nil, vm: AIChatVM? = nil) {
        self.currentObject = currentObject
        self.shared = vm != nil
        _vm = State(initialValue: vm ?? AIChatVM())
    }

    @State private var userScrolledUp = false
    @State private var copiedId: UUID?
    @FocusState private var editingQuestion: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollViewReader { proxy in
                    ZStack(alignment: .bottomTrailing) {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 12) {
                                contextBadge.frame(maxWidth: .infinity)
                                if vm.messages.isEmpty { intro }
                                ForEach(vm.messages) { msg in
                                    Bubble(message: msg, copied: copiedId == msg.id) {
                                        UIPasteboard.general.string = msg.text
                                        copiedId = msg.id
                                    }
                                    .id(msg.id)
                                    if msg.id == vm.messages.last?.id, !vm.streaming, !msg.isUser, !msg.followUps.isEmpty {
                                        followUpChips(msg.followUps)
                                    }
                                }
                                Color.clear.frame(height: 8).id("bottom-anchor")
                            }
                            .padding(16)
                            .readableColumn()
                        }
                        .scrollDismissesKeyboard(.interactively)
                        .onAppear {
                            if !vm.messages.isEmpty { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
                        }
                        .onChange(of: editingQuestion) { _, focused in
                            if focused && !userScrolledUp && !vm.messages.isEmpty { scrollToBottom(proxy) }
                        }
                        .simultaneousGesture(
                            DragGesture().onChanged { val in
                                if val.translation.height > 12 { userScrolledUp = true }
                            }
                        )
                        .onChange(of: vm.messages.count) { _, _ in
                            userScrolledUp = false
                            scrollToBottom(proxy)
                        }
                        .onChange(of: vm.messages.last?.text) { _, _ in
                            if !userScrolledUp { scrollToBottom(proxy) }
                        }

                        if userScrolledUp && !vm.messages.isEmpty {
                            Button {
                                userScrolledUp = false
                                scrollToBottom(proxy)
                            } label: {
                                Label("回到最新", systemImage: "arrow.down")
                                    .font(.caption.weight(.semibold))
                                    .padding(.horizontal, Theme.Spacing.group).touchTarget()
                                    .background(Theme.accent).foregroundStyle(Theme.accentFg)
                                    .clipShape(Capsule())
                                    .shadow(color: Theme.cardShadowStrong, radius: 6, y: 3)
                            }
                            .padding(14)
                            .transition(.opacity.combined(with: .scale(scale: 0.92)))
                        }
                    }
                }

                if vm.messages.isEmpty && !editingQuestion {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(vm.suggestions, id: \.self) { s in
                                Button { vm.send(s) } label: {
                                    Text(s).font(.caption.weight(.medium))
                                        .padding(.horizontal, Theme.Spacing.group).touchTarget()
                                        .background(Theme.bgCard).foregroundStyle(Theme.textPrimary)
                                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                                        .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                                }
                                .pressable()
                            }
                        }
                        .padding(.horizontal, 16)
                    }
                    .readableColumn()
                    .padding(.bottom, 10)
                }

                Divider()
                HStack(spacing: 8) {
                    TextField("基于当前视角提问…", text: $vm.input, axis: .vertical)
                        .focused($editingQuestion)
                        .accessibilityLabel("向 AI 副驾提问")
                        .lineLimit(1...(typeSize.isAccessibilitySize ? 2 : 4))
                        .padding(.horizontal, 12).padding(.vertical, 10)
                        .background(Theme.bgCard)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
                        .overlay(RoundedRectangle(cornerRadius: Theme.radius).strokeBorder(Theme.border))
                        .submitLabel(.send)
                        .onSubmit { vm.send() }
                    if vm.streaming {
                        Button { vm.stop(); stopTick += 1 } label: {
                            Image(systemName: "stop.circle.fill").font(.title2).foregroundStyle(Theme.accent)
                                .frame(minWidth: 44, minHeight: 44)
                        }
                        .accessibilityLabel("停止生成")
                    } else {
                        Button { vm.send() } label: {
                            Image(systemName: "arrow.up.circle.fill").font(.title2).foregroundStyle(Theme.accent)
                                .frame(minWidth: 44, minHeight: 44)
                        }
                        .disabled(vm.input.trimmingCharacters(in: .whitespaces).isEmpty)
                        .accessibilityLabel("发送")
                    }
                }
                .padding(.horizontal, 12).padding(.vertical, 10)
                .readableColumn().background(Theme.surface1)
            }
            .background(Theme.bgLayout)
            .navigationTitle("AI 副驾")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if !vm.messages.isEmpty {
                        Button("清空") { vm.clear() }.font(.subheadline)
                    }
                }
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
            }
            .sensoryFeedback(.impact(weight: .light), trigger: vm.sendTick)
            .sensoryFeedback(.impact(weight: .light), trigger: stopTick)
            .onChange(of: router.activePage, initial: true) { syncPanelContext() }
            .onChange(of: currentObject) { syncPanelContext() }
            .onDisappear { if !shared { vm.stop() } }
        }
        .formSheet()
        .presentationDetents(hClass == .regular || typeSize.isAccessibilitySize ? [.large] : [.large, .medium])
        .presentationDragIndicator(.visible)
        .refinedSurface()
    }

    private func syncPanelContext() {
        guard !shared else { return }
        vm.page = currentObject?.page ?? router.activePage
        vm.currentObject = currentObject
    }

    private var contextBadge: some View {
        var scope = [pageLabel(vm.page)]
        if let object = vm.currentObject {
            if let name = object.label { scope.append(name) }
            if let id = object.projectId { scope.append("项目 #\(id)") }
            if let id = object.channelId { scope.append("渠道 #\(id)") }
            if let id = object.productId { scope.append("产品 #\(id)") }
            if let id = object.reportId { scope.append("周报 #\(id)") }
            let period = [object.year.map(String.init), object.quarter].compactMap { $0 }.joined(separator: " ")
            if !period.isEmpty { scope.append(period) }
        }
        let label = scope.joined(separator: " · ")
        return Label(label, systemImage: "scope")
            .font(.caption.weight(.medium)).foregroundStyle(Theme.textPrimary)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 16).padding(.vertical, 7)
            .background(Theme.sel, in: Capsule())
            .padding(.horizontal, 16).padding(.top, 6)
            .accessibilityLabel("当前提问范围，\(label)")
    }

    private func followUpChips(_ items: [String]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(items, id: \.self) { s in
                    Button { vm.send(s) } label: {
                        Text(s).font(.caption.weight(.medium))
                            .padding(.horizontal, Theme.Spacing.group).touchTarget()
                            .background(Theme.bgCard).foregroundStyle(Theme.textPrimary)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                    }
                    .pressable()
                }
            }
        }
    }

    private func scrollToBottom(_ proxy: ScrollViewProxy) {
        if reduceMotion { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
        else { withAnimation(Motion.standard) { proxy.scrollTo("bottom-anchor", anchor: .bottom) } }
    }

    private var intro: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    BrandMark(size: 24)
                    Text("AI 经营副驾").font(.headline)
                    Spacer()
                }
                Text("仅读取你当前账号数据范围内的经营事实。支持流式分析、风险归因与行动建议。")
                    .font(.subheadline).foregroundStyle(Theme.textSecondary)
            }
        }
    }

    private func pageLabel(_ page: String) -> String {
        if page.hasPrefix("cps:"), let tab = CpsSubTab(rawValue: String(page.dropFirst(4))) {
            return "CPS · \(tab.title)"
        }
        if page.hasPrefix("aso:"), let tab = AsoSubTab(rawValue: String(page.dropFirst(4))) {
            return "ASO · \(tab.title)"
        }
        if page.hasPrefix("cps") || page == "business" { return "CPS / 重点业务视角" }
        if page.hasPrefix("aso") { return "ASO 优化视角" }
        switch page {
        case "weekly-reports", "weekly_reports": return "周报复盘"
        case "today": return "今日更新"
        case "monthly-tasks": return "月度工作与成果"
        case "action-items": return "动作项"
        case "risks": return "风险台账"
        case "notifications": return "通知中心"
        case "archives": return "季度归档"
        case "insights": return "闭环洞察"
        case "projects": return "项目推进视角"
        case "metrics": return "指标与预测视角"
        case "forecast": return "经营预测"
        case "achievements": return "季度成果"
        default: return "经营主控台视角"
        }
    }
}

struct Bubble: View {
    let message: ChatMessage
    var copied: Bool = false
    var onCopy: (() -> Void)? = nil
    /// 思考过程：正文开始前展开以便看到推理，正文一到就收起；结束后由用户自行点开。
    @State private var thinkingOpen = false

    var body: some View {
        HStack {
            if message.isUser { Spacer(minLength: 36) }
            VStack(alignment: .leading, spacing: 6) {
                if !message.isUser && !message.thinking.isEmpty {
                    DisclosureGroup(isExpanded: $thinkingOpen) {
                        ScrollView {
                            // 流式期间只渲染末尾 800 字，避免长推理每 50ms 整段重排；结束后给全文。
                            Text(message.isStreaming ? String(message.thinking.suffix(800)) : message.thinking)
                                .font(.caption)
                                .foregroundStyle(Theme.textSecondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .textSelection(.enabled)
                        }
                        .frame(maxHeight: 180)
                    } label: {
                        Text("思考过程").font(.caption).foregroundStyle(Theme.textSecondary)
                    }
                    .onAppear { thinkingOpen = message.isStreaming && message.text.isEmpty }
                    .onChange(of: message.text.isEmpty) { _, isEmpty in
                        if message.isStreaming { thinkingOpen = isEmpty }
                    }
                    .onChange(of: message.isStreaming) { _, streaming in
                        thinkingOpen = streaming && message.text.isEmpty
                    }
                }
                if message.text.isEmpty && !message.isUser {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.small)
                        Text("分析业务数据中…").font(.subheadline).foregroundStyle(Theme.textSecondary)
                    }
                } else if message.isUser {
                    Text(message.text)
                        .font(.subheadline)
                        .foregroundStyle(Theme.accentFg)
                } else if message.isStreaming {
                    // 流式期间尾部用纯文本，避免每帧对整条回答重解析 AttributedString(markdown:)。
                    Text(message.text)
                        .font(.subheadline)
                        .foregroundStyle(Theme.textPrimary)
                        .textSelection(.enabled)
                } else {
                    Text(markdownText(message.text))
                        .font(.subheadline)
                        .foregroundStyle(Theme.textPrimary)
                        .textSelection(.enabled)
                }
                if !message.isUser && !message.toolLabels.isEmpty {
                    Text("已查询：" + message.toolLabels.joined(separator: "、"))
                        .font(.caption2).foregroundStyle(Theme.textSecondary)
                }
                if !message.isUser && !message.sources.isEmpty {
                    let names = message.sources.compactMap { $0.title }.prefix(4).joined(separator: " · ")
                    if !names.isEmpty {
                        Text("来源：" + names)
                            .font(.caption2).foregroundStyle(Theme.textSecondary)
                    }
                }
                if !message.isUser, let note = message.groundingNote {
                    Text(note).font(.caption2).foregroundStyle(Theme.textSecondary)
                }
                if !message.isUser && !message.text.isEmpty, let onCopy {
                    HStack {
                        Spacer()
                        Button(action: onCopy) {
                            Label(copied ? "已复制" : "复制", systemImage: copied ? "checkmark" : "doc.on.doc")
                                .font(.footnote).foregroundStyle(copied ? Theme.feedbackSuccess : Theme.textSecondary).touchTarget()
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .padding(12)
            .background(message.isUser ? Theme.accent : Theme.bgCard)
            .clipShape(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
            .overlay(message.isUser ? nil : RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).strokeBorder(Theme.border))
            if !message.isUser { Spacer(minLength: 24) }
        }
        .refinedSurface()
    }

    private func markdownText(_ raw: String) -> AttributedString {
        if let attr = try? AttributedString(markdown: raw, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
            return attr
        }
        return AttributedString(raw)
    }
}
