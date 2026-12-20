import SwiftUI

/// 登录页（对齐 Web v1.111.5：坐标纸网格画布 + 建筑风账本双栏布局 + 能力胶囊条，零装饰渐变）
struct LoginView: View {
    @Environment(SessionManager.self) private var session
    @Environment(\.adaptiveTier) private var tier
    @AppStorage("api_base_url") private var savedBaseURL = AppConfig.defaultBaseURL
    @State private var username = ""
    @State private var password = ""
    @State private var loading = false
    @State private var showSettings = false
    @FocusState private var focused: Field?

    private var activeServerDisplay: String {
        #if DEBUG
        let raw = AppConfig.debugOverrideBaseURL ?? savedBaseURL
        #else
        let raw = savedBaseURL
        #endif
        return raw.replacingOccurrences(of: "https://", with: "").replacingOccurrences(of: "http://", with: "")
    }

    private enum Field { case username, password }

    private let capabilities: [(String, String, String)] = [
        ("square.grid.2x2", "经营主控台", "部门 GMV、利润与日实收热力日历一屏贯通"),
        ("bolt.horizontal", "CPS 作战室", "AI 每日分析员、异动哨兵、客诉红线与情景模拟"),
        ("folder", "项目 360", "持续运营与交付双模推进、体检 2.0 与快速补更新"),
        ("sparkles", "AI 副驾", "基于当前视角实时流式问答与经营归因诊断"),
    ]

    var body: some View {
        ZStack {
            CoordinateGridBackground(spacing: 28)

            GeometryReader { geo in
                ScrollView {
                    VStack(spacing: 0) {
                        // 双栏需要 >=740pt 才舒适，560–739pt 保持单列不拥挤
                        if geo.size.width >= 740 {
                            HStack(alignment: .center, spacing: 40) {
                                brandEditorialColumn
                                    .frame(maxWidth: 440, alignment: .leading)
                                signInCard
                                    .frame(maxWidth: 400)
                            }
                            .padding(.horizontal, 40)
                            .padding(.vertical, 48)
                            .frame(maxWidth: 960)
                        } else {
                            VStack(spacing: 24) {
                                compactBrandHeader
                                signInCard
                                compactCapabilityStrip
                            }
                            .padding(.horizontal, 22)
                            .padding(.vertical, 40)
                            .formColumn()
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: max(560, geo.size.height))
                }
                .scrollBounceBehavior(.basedOnSize)
            }
        }
        .sheet(isPresented: $showSettings) { ServerSettingsView() }
        .refinedSurface()
    }

    private var brandEditorialColumn: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack(spacing: 14) {
                BrandMark(size: 52)
                VStack(alignment: .leading, spacing: 3) {
                    Text("增长系统")
                        .font(.system(size: 30, weight: .bold))
                        .foregroundStyle(Theme.textPrimary)
                    Text("业务经营与团队协作工作台")
                        .font(.subheadline)
                        .foregroundStyle(Theme.textSecondary)
                }
            }
            Divider()
            VStack(alignment: .leading, spacing: 12) {
                ForEach(Array(capabilities.enumerated()), id: \.offset) { idx, cap in
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: cap.0)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.accent)
                            .frame(width: 28, height: 28)
                            .background(Theme.bgCard)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(cap.1).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                            Text(cap.2).font(.caption).foregroundStyle(Theme.textSecondary)
                        }
                    }
                    .staggerIn(idx)
                }
            }
            Text("App \(AppVersion.marketing) · 原生适配 iPhone / iPhone Duo / iPad Pro")
                .font(.caption2).foregroundStyle(Theme.textTertiary).monospacedDigit()
        }
    }

    private var compactBrandHeader: some View {
        VStack(spacing: 12) {
            BrandMark(size: 64)
            Text("增长系统")
                .font(.title.weight(.bold))
                .foregroundStyle(Theme.textPrimary)
            Text("团队业务经营工作台")
                .font(.subheadline)
                .foregroundStyle(Theme.textSecondary)
        }
    }

    private var compactCapabilityStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(capabilities, id: \.1) { cap in
                    HStack(spacing: 5) {
                        Image(systemName: cap.0).font(.caption2).foregroundStyle(Theme.accent)
                        Text(cap.1).font(.caption.weight(.medium)).foregroundStyle(Theme.textSecondary)
                    }
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .background(Theme.bgCard)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.border))
                }
            }
        }
    }

    private var signInCard: some View {
        CardView(padding: 22) {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("账号登录").font(.headline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                    Text("连接线上经营数据，按账号权限自动加载工作区").font(.caption).foregroundStyle(Theme.textSecondary)
                }

                VStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("用户名").font(.caption.weight(.medium)).foregroundStyle(Theme.textSecondary)
                        TextField("请输入用户名", text: $username)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(.next)
                            .focused($focused, equals: .username)
                            .onSubmit { focused = .password }
                            .padding(.horizontal, 12).padding(.vertical, 11)
                            .background(Theme.surface1)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl)
                                .strokeBorder(focused == .username ? Theme.accent : Theme.border, lineWidth: focused == .username ? 1.5 : 1))
                    }

                    VStack(alignment: .leading, spacing: 5) {
                        Text("密码").font(.caption.weight(.medium)).foregroundStyle(Theme.textSecondary)
                        SecureField("请输入密码", text: $password)
                            .submitLabel(.go)
                            .focused($focused, equals: .password)
                            .onSubmit { submit() }
                            .padding(.horizontal, 12).padding(.vertical, 11)
                            .background(Theme.surface1)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                            .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl)
                                .strokeBorder(focused == .password ? Theme.accent : Theme.border, lineWidth: focused == .password ? 1.5 : 1))
                    }
                }

                if let err = session.loginError {
                    HStack(spacing: 6) {
                        Image(systemName: "exclamationmark.circle").font(.caption).foregroundStyle(Theme.accent)
                        Text(err).font(.caption).foregroundStyle(Theme.textPrimary)
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.surface1)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusControl).strokeBorder(Theme.accent.opacity(0.35)))
                }

                Button(action: submit) {
                    HStack(spacing: 8) {
                        if loading { ProgressView().controlSize(.small).tint(Theme.accentFg) }
                        Text(loading ? "登录中…" : "登录工作台").font(.subheadline.weight(.semibold))
                    }
                    .frame(maxWidth: .infinity, minHeight: 46)
                    .background(canSubmit ? Theme.accent : Theme.mute)
                    .foregroundStyle(Theme.accentFg)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusControl))
                }
                .pressable()
                .disabled(!canSubmit)

                HStack {
                    Text(activeServerDisplay)
                        .font(.caption2).foregroundStyle(Theme.textTertiary).lineLimit(1)
                    Spacer()
                    Button("服务器设置") { showSettings = true }
                        .font(.caption.weight(.medium)).foregroundStyle(Theme.accent)
                }
            }
        }
    }

    private var canSubmit: Bool {
        !loading && !username.trimmingCharacters(in: .whitespaces).isEmpty && !password.isEmpty
    }

    private func submit() {
        guard canSubmit else { return }
        focused = nil
        Task {
            loading = true
            await session.login(username: username.trimmingCharacters(in: .whitespaces), password: password)
            loading = false
        }
    }
}

/// 允许联调时切换 baseURL；切换主机时强制清理当前令牌，避免 Bearer 发送到新服务器。
struct ServerSettingsView: View {
    @Environment(\.dismiss) var dismiss
    @Environment(SessionManager.self) private var session
    @State private var url = AppConfig.baseURL
    @State private var validationError: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("API 地址（Release 强制 HTTPS）") {
                    TextField("https://...", text: $url)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                if let validationError {
                    Section {
                        Label(validationError, systemImage: "exclamationmark.circle")
                            .font(.caption).foregroundStyle(Theme.textPrimary)
                    }
                }
                Section {
                    Button("恢复默认线上地址（growth.leoyuan.top）") {
                        url = AppConfig.defaultBaseURL
                        validationError = nil
                    }
                    .font(.footnote)
                }
                Section {
                    Text("默认指向线上 Cloudflare 隧道域名。修改服务器地址将自动退出当前会话以保护令牌安全。")
                        .font(.caption).foregroundStyle(Theme.textSecondary)
                }
            }
            .navigationTitle("服务器设置")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { save() }
                }
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
            }
        }
        .refinedSurface()
    }

    private func save() {
        let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parsed = URL(string: trimmed), let scheme = parsed.scheme?.lowercased(), parsed.host != nil else {
            validationError = "请输入合法的完整服务器地址"
            return
        }
        #if !DEBUG
        guard scheme == "https" else {
            validationError = "正式环境必须使用 HTTPS 地址"
            return
        }
        #else
        guard scheme == "https" || scheme == "http" else {
            validationError = "地址协议须为 http 或 https"
            return
        }
        #endif
        let previous = AppConfig.baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if previous != trimmed {
            Task {
                await session.switchServer(to: trimmed)
                dismiss()
            }
        } else {
            dismiss()
        }
    }
}
