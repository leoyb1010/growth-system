import SwiftUI

struct GrowthReleaseNote: Identifiable, Equatable {
    let version: String
    let date: String
    let title: String
    let highlights: [String]
    var id: String { version }
}

enum GrowthWhatsNew {
    static let lastSeenKey = "growth.whatsnew.lastSeenVersion"

    static let current = GrowthReleaseNote(
        version: "2.7.0",
        date: "2026-12-19",
        title: "流畅度全面升级、防误覆盖与 AI 副驾驶加速",
        highlights: [
            "AI 副驾驶全面提速：流式输出按帧合批更跟手，并同步对接后端 v1.113.0 的 CPS / ASO / 经营预测实时业务摘要与 WorkBuddy 直连加速。",
            "数据安全防误覆盖：周报新增下拉只读刷新与「重新生成」二次确认，CPS 渠道日报默认防静默覆盖，修正预测「停此线」在加投态下的口径误差。",
            "弱网与 120Hz 体验精修：弱网超时、限流或服务端抖动不再误登出，今日更新消除逐行日期格式器分配，按钮取消后自动复位，周报导出长图关闭后即时释放内存。"
        ]
    )

    static func shouldPresent() -> Bool {
        let seen = UserDefaults.standard.string(forKey: lastSeenKey)
        if seen == current.version { return false }
        return true
    }

    static func markSeen() {
        UserDefaults.standard.set(current.version, forKey: lastSeenKey)
    }
}

struct GrowthWhatsNewSheet: View {
    let note: GrowthReleaseNote
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("版本 \(note.version)")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Theme.accent)
                        Text(note.title)
                            .font(.title3.weight(.bold))
                            .foregroundStyle(Theme.textPrimary)
                        Text(note.date)
                            .font(.caption)
                            .foregroundStyle(Theme.textTertiary)
                    }
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(note.highlights, id: \.self) { item in
                            HStack(alignment: .top, spacing: 10) {
                                Image(systemName: "checkmark.circle.fill")
                                    .font(.subheadline)
                                    .foregroundStyle(Theme.accent)
                                    .padding(.top, 2)
                                Text(item)
                                    .font(.subheadline)
                                    .foregroundStyle(Theme.textPrimary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
                .padding(20)
            }
            .background(Theme.bgLayout)
            .safeAreaInset(edge: .bottom) {
                Button {
                    GrowthWhatsNew.markSeen()
                    dismiss()
                } label: {
                    Text("知道了")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.accent)
                .padding(.horizontal, 20)
                .padding(.vertical, 12)
                .background(.ultraThinMaterial)
            }
            .navigationTitle("更新说明")
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}
