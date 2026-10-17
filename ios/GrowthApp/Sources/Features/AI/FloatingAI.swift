import SwiftUI

// MARK: - 全局悬浮 AI 副驾

struct BadgeSummary: Decodable {
    let highRiskCount: Int?
    let unclosedCount: Int?
    let highSeverityGaps: Int?
    let urgentCount: Int?
    let staleCount: Int?
    let totalBadge: Int?
}

@MainActor
@Observable
final class FloatingAIVM {
    var open = false
}

/// 覆盖在整个 App 之上的悬浮球 + 展开聊天面板
struct FloatingAIOverlay: View {
    @State private var vm = FloatingAIVM()
    @Environment(\.horizontalSizeClass) private var hClass
    @State private var offset = CGSize.zero
    @State private var drag = CGSize.zero

    var body: some View {
        Group {
        GeometryReader { geo in
            ZStack(alignment: .bottomTrailing) {
                Color.clear
                bubble
                    .offset(x: offset.width + drag.width, y: offset.height + drag.height)
                    .padding(.trailing, 18)
                    .padding(.bottom, tabBarClearance)
                    .gesture(
                        DragGesture()
                            .onChanged { drag = $0.translation }
                            .onEnded { _ in
                                // 必须夹住：偏移原来是无界累加，一把甩出去球就再也点不到了
                                // （offset 是 @State，不持久化，只能杀进程重开）。
                                offset = clamped(CGSize(width: offset.width + drag.width,
                                                        height: offset.height + drag.height),
                                                 in: geo.size)
                                drag = .zero
                            }
                    )
            }
            // 旋转/进出分屏会改变可用尺寸。原来不重新夹，横屏拖到右下角再转竖屏，
            // 球就落到屏幕外了 —— iPad 解锁四个朝向之后这条路是走得通的。
            .onChange(of: geo.size) { _, newSize in offset = clamped(offset, in: newSize) }
        }
        .ignoresSafeArea(.keyboard)
        .onReceive(NotificationCenter.default.publisher(for: .growthDismissSheets)) { _ in vm.open = false }
        .sheet(isPresented: $vm.open) { AIChatPanel() }
            }.refinedSurface()
    }

    /// 底部要给 TabBar 留多少空间。
    ///
    /// ⚠️ 不能只看 size class：**iPadOS 16/17 的 iPad 仍然是底部 TabBar**，
    /// 只有 iPadOS 18 起 TabView 才渲染成顶部悬浮 pill、底部空出来。
    /// 只按 regular 就给 24pt 的话，老 iPadOS 上球会压住 TabBar。
    /// deploymentTarget 是 16.0，所以这里必须是运行时 #available 而不是编译期判断。
    private var tabBarClearance: CGFloat {
        guard hClass == .regular else { return 96 }   // iPhone、以及 iPad 分屏后的窄窗口
        if #available(iOS 18, *) { return 24 }        // 顶部悬浮 pill，底部无栏
        return 96                                     // iPadOS 16/17：底部仍有 TabBar
    }

    /// 球锚在右下角，正偏移会把它推出屏幕，所以有效范围是 [-(可用距离), 0]。
    /// 留 8pt 余量，别让球贴死在边上。
    private func clamped(_ o: CGSize, in size: CGSize) -> CGSize {
        guard size.width > 0, size.height > 0 else { return o }
        let bubble: CGFloat = 60
        let maxLeft = max(0, size.width - bubble - 26)                 // 18 trailing + 8 余量
        let maxUp = max(0, size.height - bubble - tabBarClearance - 8)
        return CGSize(width: min(0, max(-maxLeft, o.width)),
                      height: min(0, max(-maxUp, o.height)))
    }

    private var bubble: some View {
        Button { vm.open = true } label: {
            ZStack(alignment: .topTrailing) {
                ZStack {
                    // 悬浮按钮用品牌标本体。原来是 AILogo 圆形裁切，那张图是换品牌
                    // 之前的资源；圆形也不在圆角契约里（4/6/10/0）。
                    BrandMark(size: 56)
                        .shadow(color: .black.opacity(0.18), radius: 6, x: 0, y: 3)
                }
                // 已移除红色数字徽标（按用户要求，悬浮按钮不显示任何提醒数字）
            }
        }
        .buttonStyle(.plain)
    }
}

// MARK: - 聊天面板

struct ChatMessage: Identifiable {
    let id = UUID(); let isUser: Bool; var text: String
}

@MainActor
@Observable
final class AIChatVM {
    var messages: [ChatMessage] = []
    var input = ""
    var streaming = false
    var page = "dashboard"
    @ObservationIgnored private var task: Task<Void, Never>?
    struct Body: Encodable { let query: String; let currentPage: String }

    let suggestions = ["本周哪些项目有风险？", "GMV 为什么落后？", "帮我总结本周重点", "哪些事项需要今天收口？"]

    func send(_ text: String? = nil) {
        let q = (text ?? input).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, !streaming else { return }
        input = ""
        messages.append(ChatMessage(isUser: true, text: q))
        let idx = messages.count
        messages.append(ChatMessage(isUser: false, text: ""))
        streaming = true
        task = Task {
            do {
                for try await ev in APIClient.shared.stream("/ai/chat-stream", body: Body(query: q, currentPage: page)) {
                    if ev.type == "content", let t = ev.text { messages[idx].text += t }
                    else if ev.type == "error" { messages[idx].text += "\n" + (ev.message ?? "AI 暂时不可用") }
                }
            } catch {
                if error is CancellationError || (error as? URLError)?.code == .cancelled {
                    // 用户主动停止：保留已有内容，不加提示
                } else if messages[idx].text.isEmpty {
                    messages[idx].text = "连接失败：" + error.localizedDescription
                } else {
                    messages[idx].text += "\n\n（连接中断，回答可能不完整）"
                }
            }
            streaming = false
        }
    }
    func stop() { task?.cancel(); streaming = false }
}

struct AIChatPanel: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var vm = AIChatVM()
    @Environment(\.dismiss) var dismiss
    @Environment(\.horizontalSizeClass) private var hClass

    var body: some View {
        Group {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            if vm.messages.isEmpty { intro }
                            ForEach(vm.messages) { Bubble(message: $0).id($0.id) }
                        }.padding(16)
                    }
                    .onChange(of: vm.messages.count) {
                        // 走动效令牌（2026-09-23）：裸 withAnimation 用的是系统默认曲线与时长；Reduce Motion 下直接到位
                        if let last = vm.messages.last {
                            if reduceMotion { proxy.scrollTo(last.id, anchor: .bottom) }
                            else { withAnimation(Motion.standard) { proxy.scrollTo(last.id, anchor: .bottom) } }
                        }
                    }
                }
                if vm.messages.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(vm.suggestions, id: \.self) { s in
                                Button { vm.send(s) } label: {
                                    Text(s).font(.caption).padding(.horizontal, 12).padding(.vertical, 8)
                                        .background(Theme.primary.opacity(0.08)).foregroundStyle(Theme.primary)
                                        .clipShape(Capsule())
                                }
                            }
                        }.padding(.horizontal, 16)
                    }.padding(.bottom, 8)
                }
                Divider()
                HStack(spacing: 8) {
                    TextField("问问 AI 副驾…", text: $vm.input, axis: .vertical)
                        .lineLimit(1...4).padding(10).background(Theme.bgLayout).clipShape(RoundedRectangle(cornerRadius: 18))
                    if vm.streaming {
                        Button { vm.stop() } label: { Image(systemName: "stop.circle.fill").font(.title2).foregroundStyle(Theme.danger) }
                    } else {
                        Button { vm.send() } label: { Image(systemName: "arrow.up.circle.fill").font(.title2) }
                            .disabled(vm.input.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }.padding(12)
            }
            .background(Theme.bgLayout)
            .navigationTitle("AI 副驾")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
        }
        // 同 DashDetailSheet：iPad 上 sheet 是居中浮窗，系统会挑 .medium，
        // 对话面板在那个尺寸下只剩几行可见。regular 宽度下只给 .large。
        .presentationDetents(hClass == .regular ? [.large] : [.large, .medium])
        .presentationDragIndicator(.visible)
            }.refinedSurface()
    }

    private var intro: some View {
        CardView(refined: true) {
            VStack(alignment: .leading, spacing: 8) {
                HStack { Image(systemName: "sparkles").foregroundStyle(Theme.primary); Text("AI 副驾").font(.headline) }
                Text("基于你当前可见的业务数据回答。可以问风险、偏差归因、本周重点等。")
                    .font(.subheadline).foregroundStyle(Theme.textSecondary)
            }
        }
    }
}

struct Bubble: View {
    let message: ChatMessage
    var body: some View {
        Group {
        HStack {
            if message.isUser { Spacer(minLength: 40) }
            Text(message.text.isEmpty && !message.isUser ? "思考中…" : message.text)
                .font(.subheadline)
                .foregroundStyle(message.isUser ? .white : Theme.textPrimary)
                .padding(12)
                .background(message.isUser ? AnyShapeStyle(Theme.heroGradient) : AnyShapeStyle(Theme.bgCard))
                .clipShape(RoundedRectangle(cornerRadius: 16))
                .overlay(message.isUser ? nil : RoundedRectangle(cornerRadius: 16).strokeBorder(Theme.border))
            if !message.isUser { Spacer(minLength: 40) }
        }
            }.refinedSurface()
    }
}
