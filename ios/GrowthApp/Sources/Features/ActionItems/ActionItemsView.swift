import SwiftUI

@MainActor
@Observable
final class ActionItemsVM {
    var items: [ActionItem] = []
    var loading = false
    var error: String?
    func load() async {
        loading = items.isEmpty; error = nil
        do { items = try await API.actionItems() } catch let err { if err.invalidatesVisibleData { items = [] }; error = err.userFacingMessage }
        loading = false
    }
}

struct ActionItemsView: View {
    @State private var vm = ActionItemsVM()
    var body: some View {
        Group {
        ScrollView {
            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.load() } }, hasContent: !vm.items.isEmpty) {
                VStack(spacing: 10) {
                    ForEach(vm.items) { i in
                        CardView(refined: true) {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(i.title).font(.subheadline.weight(.semibold))
                                    Spacer()
                                    if let s = i.status { StatusTag(StatusLabels.actionItem(s)) }
                                }
                                HStack(spacing: 8) {
                                    if let p = i.priority { StatusTag(StatusLabels.priority(p), color: Theme.priorityColor(p)) }
                                    if let d = i.due_date { Label(d, systemImage: "calendar").font(.caption2).foregroundStyle(Theme.textTertiary) }
                                    Spacer()
                                }
                                if let d = i.description, !d.isEmpty { Text(d).font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(2) }
                            }
                        }
                    }
                    if vm.items.isEmpty { EmptyHint(icon: "checklist", text: "暂无动作项") }
                    Color.clear.frame(height: 40)
                }.padding(16).contentColumn()
            }
        }
        .background(Theme.bgLayout)
        .navigationTitle("动作项")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await vm.load() }
        .task { if vm.items.isEmpty { await vm.load() } }
            }.refinedSurface()
    }
}
