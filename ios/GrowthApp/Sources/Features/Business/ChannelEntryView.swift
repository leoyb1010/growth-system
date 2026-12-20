import SwiftUI

@MainActor
@Observable
final class ChannelEntryVM {
    var products: [CpsDictItem] = []
    var loadingProducts = false
    var productError: String?
    var canSubmit: Bool {
        !loadingProducts && !saving && productError == nil && date <= CpsDatePreset.todayEnd
            && products.contains { $0.id == productId }
    }
    private(set) var productId: Int?
    var date = CpsDatePreset.beijingCalendar.date(byAdding: .day, value: -1, to: Date()) ?? Date() {
        didSet { toast = nil }
    }

    struct Draft: Equatable {
        var unitPriceText: String
        var newSign = 0
        var newTerminate = 0
        var newRefund = 0
        var renewal = 0
        var renewalRefund = 0
        var afterSaleRefund = 0
        var complaint = 0
    }

    private var unavailableSlot: String?
    private var draftsBySlot: [String: Draft] = [:]
    private var slot: String { "\(CpsDatePreset.ymdString(date))#\(productId ?? 0)" }
    private var defaultDraft: Draft {
        Draft(unitPriceText: products.first { $0.id == productId }.map { String($0.unit_price) } ?? "0")
    }
    var draft: Draft {
        get {
            if products.isEmpty, let unavailableSlot, unavailableSlot.hasPrefix(CpsDatePreset.ymdString(date) + "#"),
               var previous = draftsBySlot[unavailableSlot] {
                previous.unitPriceText = "0"
                return previous
            }
            return draftsBySlot[slot] ?? defaultDraft
        }
        set { draftsBySlot[slot] = newValue == defaultDraft ? nil : newValue }
    }
    var isDirty: Bool { !draftsBySlot.isEmpty }
    var unitPriceText: String {
        get { draft.unitPriceText }
        set { draft.unitPriceText = newValue }
    }
    var newSign: Int {
        get { draft.newSign }
        set { draft.newSign = newValue }
    }
    var saving = false
    var toast: String?
    var toastOK = true

    private func clearSelection() {
        // 权限或字典变化时原稿仍归原产品；未绑定产品的录入只展示计数，不冒用旧单价。
        guard productId != nil else { return }
        unavailableSlot = slot
        productId = nil
    }

    func loadProducts(fetch: () async throws -> [CpsDictItem] = { try await API.cpsProducts() }) async {
        guard !loadingProducts else { return }
        loadingProducts = true
        productError = nil
        defer { loadingProducts = false }
        do {
            let result = try await fetch()
            try Task.checkCancellation()
            unavailableSlot = nil
            products = result
            if !products.contains(where: { $0.id == productId }) { clearSelection() }
        } catch {
            if error.invalidatesVisibleData {
                products = []
                clearSelection()
            }
            productError = error.userFacingMessage
        }
    }

    func pickProduct(_ id: Int) {
        guard !saving, id != productId, products.contains(where: { $0.id == id }) else { return }
        let unassigned = productId == nil ? draftsBySlot.removeValue(forKey: slot) : nil
        productId = id
        if var unassigned, draftsBySlot[slot] == nil {
            unassigned.unitPriceText = defaultDraft.unitPriceText
            draft = unassigned
        }
        toast = nil
    }

    /// 抛错让三态按钮切 failure；错误文案仍然照旧进 toast。
    func submit(send: ([String: JSONValue]) async throws -> CpsEntryResult = { try await API.cpsChannelEntry($0) }) async throws {
        guard !saving else { return }
        let submittedSlot = slot
        let data = draft
        guard let pid = productId, canSubmit else {
            toastOK = false; toast = "请先选择产品"
            throw APIError.local("请先选择产品")
        }
        let unitPrice: Double
        do {
            unitPrice = try BusinessNumber.decimal(unitPriceText, "产品单价")
            guard [data.newSign, data.newTerminate, data.newRefund, data.renewal, data.renewalRefund, data.afterSaleRefund, data.complaint].allSatisfy({ $0 >= 0 }) else {
                throw APIError.local("单数和客诉数不能小于 0")
            }
        } catch {
            toastOK = false
            toast = error.userFacingMessage
            throw error
        }
        saving = true; toast = nil
        let body: [String: JSONValue] = [
            "stat_date": JSONValue(CpsDatePreset.ymdString(date)),
            "product_id": JSONValue(pid),
            "unit_price": JSONValue(unitPrice),
            "new_sign_count": JSONValue(data.newSign),
            "new_terminate_count": JSONValue(data.newTerminate),
            "new_refund_count": JSONValue(data.newRefund),
            "renewal_count": JSONValue(data.renewal),
            "renewal_refund_count": JSONValue(data.renewalRefund),
            "after_sale_refund_count": JSONValue(data.afterSaleRefund),
            "complaint_count": JSONValue(data.complaint),
            "source": .string("channel_entry"),
            "create_only": .bool(true),
        ]
        defer { saving = false }
        do {
            let r = try await send(body)
            draftsBySlot[submittedSlot] = nil
            guard slot == submittedSlot else { return }
            toastOK = true
            toast = "已提交！有效签约 \(r.effective_count)，有效收入 ¥\(Fmt.money(r.effective_amount))"
        } catch let e as APIError {
            toastOK = false; toast = e.message
            throw e
        } catch {
            toastOK = false; toast = "提交失败"
            throw error
        }
    }
}

struct ChannelEntryView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var confirmDiscard = false
    @State private var vm = ChannelEntryVM()
    @FocusState private var editingPrice: Bool

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                CardView(refined: true) {
                    VStack(alignment: .leading, spacing: 14) {
                        SectionTitle(text: "日期与产品")
                        DatePicker("数据日期", selection: $vm.date, in: ...CpsDatePreset.todayEnd, displayedComponents: .date)
                            .environment(\.calendar, CpsDatePreset.beijingCalendar)
                            .environment(\.timeZone, CpsDatePreset.beijingCalendar.timeZone)
                            .font(.subheadline)

                        VStack(alignment: .leading, spacing: 6) {
                            Text("产品").font(.caption).foregroundStyle(Theme.textSecondary)
                            if vm.loadingProducts {
                                ProgressView("正在加载产品").frame(minHeight: Theme.Spacing.touch)
                            } else if let message = vm.productError {
                                AdaptiveRow {
                                    Label(message, systemImage: "exclamationmark.triangle")
                                        .font(.footnote).foregroundStyle(Theme.feedbackError)
                                    retryProducts
                                }
                            } else if vm.products.isEmpty {
                                AdaptiveRow {
                                    Text("暂无可录入的产品").font(.footnote).foregroundStyle(Theme.textSecondary)
                                    retryProducts
                                }
                            } else {
                                productMenu
                            }
                        }

                        stepperRow("产品单价（元）", value: $vm.unitPriceText)
                            .disabled(vm.productId == nil)
                    }
                }

                CardView(refined: true) {
                    VStack(alignment: .leading, spacing: 4) {
                        SectionTitle(text: "签约与退款")
                        intRow("新签数", $vm.newSign)
                        intRow("解约数", $vm.draft.newTerminate)
                        intRow("新签退款数", $vm.draft.newRefund)
                        Divider()
                        intRow("续费数", $vm.draft.renewal)
                        intRow("续费退款数", $vm.draft.renewalRefund)
                        Divider()
                        intRow("售后退款数", $vm.draft.afterSaleRefund)
                        intRow("客诉数", $vm.draft.complaint)
                    }.disabled(vm.products.isEmpty && vm.productId == nil)
                }
            }
            .padding(Theme.Spacing.page).readableColumn()
            .disabled(vm.saving)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !editingPrice {
                VStack(spacing: Theme.Spacing.control) {
                    if let toast = vm.toast {
                        InlineBanner(text: toast, tone: vm.toastOK ? .success : .warning) { vm.toast = nil }
                    }
                    StatusButton(title: "提交数据", successText: "已提交", failureText: "提交失败",
                                 icon: "paperplane.fill") {
                        editingPrice = false
                        try await vm.submit()
                    }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(!vm.canSubmit || !BusinessNumber.validDecimal(vm.unitPriceText))
                        .opacity(vm.productId == nil ? 0.5 : 1)
                }
                .padding(.horizontal, Theme.Spacing.page).padding(.vertical, Theme.Spacing.control)
                .readableColumn().background(Theme.surface1)
            }
        }
        .background(Theme.bgLayout)
        .navigationTitle("日报录入")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(vm.isDirty || vm.saving)
        .interactiveDismissDisabled(vm.saving || vm.isDirty)
        .onGrowthDismiss { confirmDiscard = false; editingPrice = false }
        .confirmationDialog("放弃所有未提交的日报草稿？", isPresented: $confirmDiscard, titleVisibility: .visible) {
            Button("放弃并返回", role: .destructive) { dismiss() }
            Button("继续填写", role: .cancel) {}
        }
        .toolbar {
            if vm.isDirty || vm.saving {
                ToolbarItem(placement: .topBarLeading) {
                    Button { confirmDiscard = true } label: { Label("返回", systemImage: "chevron.backward") }
                        .disabled(vm.saving)
                }
            }
            if editingPrice {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("提交") {
                        editingPrice = false
                        Task { try? await vm.submit() }
                    }
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(!vm.canSubmit || !BusinessNumber.validDecimal(vm.unitPriceText))
                }
            }
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("完成") { editingPrice = false }
            }
        }
        .task { if vm.products.isEmpty { await vm.loadProducts() } }
        .refinedSurface()
    }

    private var retryProducts: some View {
        Button { Task { await vm.loadProducts() } } label: {
            Label("重新加载", systemImage: "arrow.clockwise").font(.footnote.weight(.semibold)).touchTarget()
        }
    }

    private var productMenu: some View {
        Menu {
            ForEach(vm.products) { p in
                Button("\(p.name)（¥\(Fmt.money(p.unit_price))）") { vm.pickProduct(p.id) }
            }
        } label: {
            HStack {
                Text(vm.products.first(where: { $0.id == vm.productId })?.name ?? "选择产品")
                    .foregroundStyle(vm.productId == nil ? Theme.textTertiary : Theme.textPrimary)
                Spacer()
                Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(Theme.textSecondary)
            }
            .padding(.horizontal, Theme.Spacing.group).touchTarget()
            .background(Theme.bgLayout, in: RoundedRectangle(cornerRadius: Theme.radiusControl))
        }
    }

    private func intRow(_ label: String, _ value: Binding<Int>) -> some View {
        AdaptiveRow {
            Text(label).font(.subheadline).foregroundStyle(Theme.textSecondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: Theme.Spacing.group) {
                Text("\(value.wrappedValue)").font(.body.weight(.semibold)).monospacedDigit()
                    .foregroundStyle(Theme.textPrimary).accessibilityHidden(true)
                Stepper(label, value: value, in: 0...100000)
                    .labelsHidden().accessibilityLabel(label).accessibilityValue("\(value.wrappedValue)")
            }
        }
        .frame(minHeight: Theme.Spacing.touch)
    }

    private func stepperRow(_ label: String, value: Binding<String>) -> some View {
        AdaptiveRow {
            Text(label).font(.subheadline).foregroundStyle(Theme.textSecondary)
            TextField("0", text: value)
                .keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                .monospacedDigit().focused($editingPrice).accessibilityLabel(label)
                .padding(.horizontal, Theme.Spacing.group).frame(minWidth: 116, minHeight: Theme.Spacing.touch)
                .background(Theme.bgLayout, in: RoundedRectangle(cornerRadius: Theme.radiusControl))
        }
    }
}
