import SwiftUI

// ============================================================================
// CPS 字典与规则管理（对齐 Web CpsAdminTab，严格受 cps.admin 权限门控）
// ----------------------------------------------------------------------------
// · 渠道管理（新增 / 编辑 / 停启用）
// · 产品管理（新增 / 编辑单价与类型 / 停启用）
// · 预警规则（新增 / 编辑阈值与开关 / 删除）
// ============================================================================

@MainActor
@Observable
final class CpsAdminVM {
    private(set) var actingIds: Set<Int> = []
    var channels: [CpsChannelAdmin] = []
    var products: [CpsProductAdmin] = []
    var rules: [CpsAlertRule] = []
    var loading = false
    var error: String?
    var notice: String?

    func loadAll() async {
        loading = channels.isEmpty && products.isEmpty && rules.isEmpty
        error = nil
        async let ch = API.cpsAdminChannels()
        async let pr = API.cpsAdminProducts()
        async let ru = API.cpsAlertRules()
        do {
            channels = try await ch
            products = try await pr
            rules = try await ru
        } catch let e {
            error = e.userFacingMessage
        }
        loading = false
    }

    func toggleChannel(_ ch: CpsChannelAdmin) async {
        guard actingIds.insert(ch.id).inserted else { return }
        defer { actingIds.remove(ch.id) }
        let next = ch.status == "active" ? "inactive" : "active"
        do {
            try await API.cpsUpdateChannel(ch.id, body: ["status": JSONValue(next)])
            notice = "渠道「\(ch.name)」已\(next == "active" ? "启用" : "停用")"
            await loadAll()
        } catch let e { error = e.userFacingMessage }
    }

    func toggleProduct(_ p: CpsProductAdmin) async {
        guard actingIds.insert(p.id).inserted else { return }
        defer { actingIds.remove(p.id) }
        let next = p.status == "active" ? "inactive" : "active"
        do {
            try await API.cpsUpdateProduct(p.id, body: ["status": JSONValue(next)])
            notice = "产品「\(p.name)」已\(next == "active" ? "启用" : "停用")"
            await loadAll()
        } catch let e { error = e.userFacingMessage }
    }

    func toggleRule(_ r: CpsAlertRule) async {
        guard actingIds.insert(r.id).inserted else { return }
        defer { actingIds.remove(r.id) }
        do {
            try await API.cpsUpsertAlertRule([
                "id": JSONValue(r.id),
                "code": JSONValue(r.code),
                "name": JSONValue(r.name),
                "level": JSONValue(r.level),
                "metric": JSONValue(r.metric),
                "operator": JSONValue(r.operatorSymbol),
                "threshold_value": JSONValue(r.threshold_value),
                "scope_type": JSONValue(r.scope_type ?? "global"),
                "enabled": .bool(!r.enabled),
                "notify_enabled": .bool(r.notify_enabled),
            ])
            await loadAll()
        } catch let e { error = e.userFacingMessage }
    }

    func deleteRule(_ id: Int) async {
        guard actingIds.insert(id).inserted else { return }
        defer { actingIds.remove(id) }
        do {
            try await API.cpsDeleteAlertRule(id)
            rules.removeAll { $0.id == id }
            notice = "已删除预警规则"
        } catch let e { error = e.userFacingMessage }
    }
}

struct CpsAdminView: View {
    var refreshTick: Int = 0
    @State private var vm = CpsAdminVM()
    @State private var seg = 0
    @State private var showCreateChannel = false
    @State private var editingChannel: CpsChannelAdmin?
    @State private var showCreateProduct = false
    @State private var editingProduct: CpsProductAdmin?
    @State private var showCreateRule = false
    @State private var pendingDeleteRule: CpsAlertRule?

    var body: some View {
        VStack(spacing: 12) {
            Segmented(items: ["渠道(\(vm.channels.count))", "产品(\(vm.products.count))", "预警规则(\(vm.rules.count))"], selection: $seg)

            if let note = vm.notice { InlineBanner(text: note, tone: .success) { vm.notice = nil } }

            LoadStateView(isLoading: vm.loading, error: vm.error, retry: { Task { await vm.loadAll() } }, hasContent: !vm.channels.isEmpty || !vm.products.isEmpty || !vm.rules.isEmpty) {
                switch seg {
                case 0: channelsSection
                case 1: productsSection
                default: rulesSection
                }
            }
        }
        .task { if vm.channels.isEmpty { await vm.loadAll() } }
        .businessRefresh(revision: refreshTick) { await vm.loadAll() }
        .onChange(of: refreshTick) { _, _ in Task { await vm.loadAll() } }
        .onGrowthDismiss {
            showCreateChannel = false
            editingChannel = nil
            showCreateProduct = false
            editingProduct = nil
            showCreateRule = false
            pendingDeleteRule = nil
        }
        .sheet(isPresented: $showCreateChannel) { CreateCpsChannelSheet(existing: nil) { Task { await vm.loadAll() } } }
        .sheet(item: $editingChannel) { ch in CreateCpsChannelSheet(existing: ch) { Task { await vm.loadAll() } } }
        .sheet(isPresented: $showCreateProduct) { CreateCpsProductSheet(existing: nil) { Task { await vm.loadAll() } } }
        .sheet(item: $editingProduct) { p in CreateCpsProductSheet(existing: p) { Task { await vm.loadAll() } } }
        .sheet(isPresented: $showCreateRule) { CreateCpsAlertRuleSheet { Task { await vm.loadAll() } } }
        .confirmationDialog("确认删除预警规则？", isPresented: Binding(get: { pendingDeleteRule != nil }, set: { if !$0 { pendingDeleteRule = nil } }), titleVisibility: .visible) {
            if let r = pendingDeleteRule {
                Button("删除「\(r.name)」", role: .destructive) {
                    pendingDeleteRule = nil
                    Task { await vm.deleteRule(r.id) }
                }
            }
            Button("取消", role: .cancel) { pendingDeleteRule = nil }
        }
    }

    private var channelsSection: some View {
        VStack(spacing: 10) {
            HStack {
                Text("共 \(vm.channels.count) 个渠道").font(.caption).foregroundStyle(Theme.textSecondary)
                Spacer()
                Button { showCreateChannel = true } label: {
                    Label("新增渠道", systemImage: "plus")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10).padding(.vertical, 6)
                        .background(Theme.accent).foregroundStyle(Theme.accentFg)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                }.buttonStyle(.plain)
            }
            ForEach(vm.channels) { ch in
                CardView(refined: true, padding: 12) {
                    HStack {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Text(ch.name).font(.subheadline.weight(.bold))
                                if let code = ch.code { Text(code).font(.caption2).foregroundStyle(Theme.textTertiary) }
                            }
                            HStack(spacing: 8) {
                                if let c = ch.contact_name, !c.isEmpty { Text("联系人 \(c)").font(.caption2).foregroundStyle(Theme.textSecondary) }
                                if let rate = ch.commission_rate { Text("分成 \(Ratio.pctText(rate))").font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit() }
                            }
                        }
                        Spacer()
                        StatusTag(ch.status == "active" ? "启用" : "停用", color: ch.status == "active" ? Theme.feedbackSuccess : Theme.mute)
                        Button("编辑") { editingChannel = ch }
                            .font(.caption2.weight(.semibold)).foregroundStyle(Theme.accent)
                        Button(ch.status == "active" ? "停用" : "启用") { Task { await vm.toggleChannel(ch) } }
                            .disabled(vm.actingIds.contains(ch.id))
                            .font(.caption2.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                    }
                }
            }
        }
    }

    private var productsSection: some View {
        VStack(spacing: 10) {
            HStack {
                Text("共 \(vm.products.count) 个产品").font(.caption).foregroundStyle(Theme.textSecondary)
                Spacer()
                Button { showCreateProduct = true } label: {
                    Label("新增产品", systemImage: "plus")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10).padding(.vertical, 6)
                        .background(Theme.accent).foregroundStyle(Theme.accentFg)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                }.buttonStyle(.plain)
            }
            ForEach(vm.products) { p in
                CardView(refined: true, padding: 12) {
                    HStack {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Text(p.name).font(.subheadline.weight(.bold))
                                if let pt = p.product_type, !pt.isEmpty { StatusTag(pt, color: Theme.graphite) }
                            }
                            Text("单价 \(p.unit_price.map { "¥\(Fmt.decimal($0))" } ?? "—") · 编码 \(p.code ?? "—")")
                                .font(.caption2).foregroundStyle(Theme.textSecondary).monospacedDigit()
                        }
                        Spacer()
                        StatusTag(p.status == "active" ? "启用" : "停用", color: p.status == "active" ? Theme.feedbackSuccess : Theme.mute)
                        Button("编辑") { editingProduct = p }
                            .font(.caption2.weight(.semibold)).foregroundStyle(Theme.accent)
                        Button(p.status == "active" ? "停用" : "启用") { Task { await vm.toggleProduct(p) } }
                            .disabled(vm.actingIds.contains(p.id))
                            .font(.caption2.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                    }
                }
            }
        }
    }

    private var rulesSection: some View {
        VStack(spacing: 10) {
            HStack {
                Text("共 \(vm.rules.count) 条预警规则").font(.caption).foregroundStyle(Theme.textSecondary)
                Spacer()
                Button { showCreateRule = true } label: {
                    Label("新增规则", systemImage: "plus")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10).padding(.vertical, 6)
                        .background(Theme.accent).foregroundStyle(Theme.accentFg)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                }.buttonStyle(.plain)
            }
            ForEach(vm.rules) { r in
                CardView(refined: true, padding: 12) {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            StatusTag(StatusLabels.alertLevel(r.level), color: r.level == "critical" ? Theme.feedbackError : Theme.feedbackWarning)
                            Text(r.name).font(.subheadline.weight(.bold))
                            Spacer()
                            Toggle("", isOn: Binding(get: { r.enabled }, set: { _ in Task { await vm.toggleRule(r) } }))
                                .disabled(vm.actingIds.contains(r.id))
                                .labelsHidden().tint(Theme.accent)
                        }
                        HStack(spacing: 8) {
                            Text("\(r.metric) \(r.operatorSymbol) \(Fmt.decimal(r.threshold_value, digits: 2))")
                                .font(.caption).foregroundStyle(Theme.textSecondary).monospacedDigit()
                            if let minB = r.min_base_value {
                                Text("最小基数 \(safeIntValue(minB))").font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
                            }
                            Spacer()
                            Button("删除", role: .destructive) { pendingDeleteRule = r }
                                .disabled(vm.actingIds.contains(r.id))
                                .font(.caption2.weight(.semibold)).foregroundStyle(Theme.destructive)
                        }
                    }
                }
            }
        }
    }
}

private struct CreateCpsChannelSheet: View {
    let existing: CpsChannelAdmin?
    let onSaved: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var code = ""
    @State private var contactName = ""
    @State private var commission = ""
    @State private var saving = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [name, code, contactName, commission]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && BusinessNumber.validDecimal(commission, optional: true, maximum: 1)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section(existing == nil ? "新建 CPS 渠道" : "编辑 CPS 渠道") {
                    TextField("渠道名称（必填）", text: $name)
                    TextField("编码（留空自动生成）", text: $code)
                    TextField("对接人（可选）", text: $contactName)
                    HStack { Text("分成比例(0-1)"); TextField("如 0.7", text: $commission).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
            }
            .numericKeyboardDone()
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle(existing == nil ? "新增渠道" : "编辑渠道")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { Task { await save() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || !canSave)
                }
            }
            .onAppear {
                guard initialDraft == nil else { return }
                defer { initialDraft = draftValues }
                guard let ex = existing else { return }
                name = ex.name
                code = ex.code ?? ""
                contactName = ex.contact_name ?? ""
                commission = ex.commission_rate.map { String($0) } ?? ""
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func save() async {
        guard !saving else { return }
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !n.isEmpty else { error = "请填写渠道名称"; return }
        var body: [String: JSONValue] = ["name": JSONValue(n)]
        if !code.isEmpty { body["code"] = JSONValue(code) }
        if !contactName.isEmpty { body["contact_name"] = JSONValue(contactName) }
        let cStr = commission.trimmingCharacters(in: .whitespaces)
        if !cStr.isEmpty {
            guard let v = try? BusinessNumber.decimal(cStr, "分成比例"), v <= 1 else {
                error = "分成比例需在 0–1 之间（如 0.7 表示 70%）"; return
            }
            body["commission_rate"] = JSONValue(v)
        }
        saving = true; error = nil
        do {
            if let ex = existing {
                try await API.cpsUpdateChannel(ex.id, body: body)
            } else {
                try await API.cpsCreateChannel(body)
            }
            onSaved(); dismiss()
        } catch let e { error = e.userFacingMessage }
        saving = false
    }
}

private struct CreateCpsProductSheet: View {
    let existing: CpsProductAdmin?
    let onSaved: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var code = ""
    @State private var productType = "连包会员"
    @State private var unitPrice = ""
    @State private var saving = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [name, code, productType, unitPrice]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && BusinessNumber.validDecimal(unitPrice, optional: true)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section(existing == nil ? "新建 CPS 产品" : "编辑 CPS 产品") {
                    TextField("产品名称（必填）", text: $name)
                    TextField("编码（留空自动生成）", text: $code)
                    TextField("产品类型", text: $productType)
                    HStack { Text("单价(元)"); TextField("如 49.9", text: $unitPrice).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
            }
            .numericKeyboardDone()
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle(existing == nil ? "新增产品" : "编辑产品")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { Task { await save() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || !canSave)
                }
            }
            .onAppear {
                guard initialDraft == nil else { return }
                defer { initialDraft = draftValues }
                guard let ex = existing else { return }
                name = ex.name
                code = ex.code ?? ""
                productType = ex.product_type ?? "连包会员"
                unitPrice = ex.unit_price.map { String($0) } ?? ""
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func save() async {
        guard !saving else { return }
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !n.isEmpty else { error = "请填写产品名称"; return }
        var body: [String: JSONValue] = ["name": JSONValue(n), "product_type": JSONValue(productType)]
        if !code.isEmpty { body["code"] = JSONValue(code) }
        let pStr = unitPrice.trimmingCharacters(in: .whitespaces)
        if !pStr.isEmpty {
            guard let p = try? BusinessNumber.decimal(pStr, "产品单价") else {
                error = "单价需为非负数字"; return
            }
            body["unit_price"] = JSONValue(p)
        }
        saving = true; error = nil
        do {
            if let ex = existing {
                try await API.cpsUpdateProduct(ex.id, body: body)
            } else {
                try await API.cpsCreateProduct(body)
            }
            onSaved(); dismiss()
        } catch let e { error = e.userFacingMessage }
        saving = false
    }
}

private struct CreateCpsAlertRuleSheet: View {
    let onSaved: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var code = ""
    @State private var name = ""
    @State private var level = "warning"
    @State private var metric = "new_refund_rate"
    @State private var op = ">="
    @State private var threshold = "0.25"
    @State private var minBase = "20"
    @State private var saving = false
    @State private var error: String?

    @State private var initialDraft: [String]?
    private var draftValues: [String] {
        [code, name, level, metric, op,
         threshold, minBase]
    }
    private var isDirty: Bool { initialDraft.map { $0 != draftValues } ?? false }
    private var canSave: Bool {
        !code.isEmpty && !name.isEmpty && BusinessNumber.validDecimal(threshold)
            && BusinessNumber.validInteger(minBase, optional: true)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("规则配置") {
                    TextField("规则编码（如 high_refund）", text: $code)
                    TextField("规则名称（必填）", text: $name)
                    Picker("级别", selection: $level) {
                        Text("预警").tag("warning"); Text("严重").tag("critical")
                    }.pickerStyle(.segmented)
                    Picker("监控指标", selection: $metric) {
                        Text("新签退款率").tag("new_refund_rate")
                        Text("续费退款率").tag("renewal_refund_rate")
                        Text("售后退款率").tag("after_sale_refund_rate")
                        Text("新签退订率").tag("new_terminate_rate")
                    }
                    HStack { Text("触发阈值"); TextField("如 0.25", text: $threshold).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                    HStack { Text("最小样本基数"); TextField("如 20", text: $minBase).keyboardType(.numberPad).multilineTextAlignment(.trailing) }
                }
                if let error { Section { Text(error).font(.caption).foregroundStyle(Theme.feedbackError) } }
            }
            .numericKeyboardDone()
            .onAppear {
                guard initialDraft == nil else { return }
                initialDraft = draftValues
            }
            .disabled(saving)
            .interactiveDismissDisabled(saving || isDirty)
            .navigationTitle("新增预警规则")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { Task { await save() } }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || !canSave)
                }
            }
        }
        .formSheet()
        .refinedSurface()
    }

    private func save() async {
        guard !saving else { return }
        guard !code.isEmpty, !name.isEmpty, let th = try? BusinessNumber.decimal(threshold, "触发阈值") else {
            error = "请填写完整编码、名称与阈值"; return
        }
        saving = true; error = nil
        var body: [String: JSONValue] = [
            "code": JSONValue(code), "name": JSONValue(name), "level": JSONValue(level),
            "metric": JSONValue(metric), "operator": JSONValue(op), "threshold_value": JSONValue(th),
            "scope_type": JSONValue("global"), "enabled": .bool(true),
        ]
        do {
            if !minBase.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                body["min_base_value"] = .int(try BusinessNumber.integer(minBase, "最小样本基数"))
            }
            try await API.cpsUpsertAlertRule(body)
            onSaved()
            dismiss()
        }
        catch let e { error = e.userFacingMessage }
        saving = false
    }
}
