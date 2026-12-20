import Foundation
import SwiftUI

/// 全局会话状态：登录态、当前用户、登出。驱动根视图在 登录 / 主界面 间切换。
@MainActor
@Observable
final class SessionManager {
    enum State { case loading, loggedOut, offline, needsPasswordChange, loggedIn }

    var state: State = .loading
    /// 权限集随 user 一起算好存起来——在 body 里反复 new 一个 Set 是白费。
    var user: CurrentUser? { didSet { ability = Ability(user: user) } }
    private(set) var ability: Ability = .empty
    var loginError: String?

    init() {
        APIClient.shared.onUnauthorized = { [weak self] in
            Task { @MainActor in self?.forceLogout() }
        }
    }

    /// 启动时尝试恢复会话（有 refresh token → 拉 /auth/me）
    func bootstrap() async {
        #if DEBUG
        // 进入主界面后按启动参数深链（隔离验收截图用）
        defer { if state == .loggedIn, let link = DebugLaunch.openLink, !link.isEmpty { AppRouter.shared.open(link) } }
        if let (u, p) = DebugLaunch.login, !(await TokenStore.shared.hasSession) {
            await login(username: u, password: p)
            if state != .loggedIn && state != .needsPasswordChange { state = .loggedOut }
            return
        }
        #endif
        guard await TokenStore.shared.hasSession else {
            state = .loggedOut; return
        }
        state = .loading
        do {
            let me = try await API.me()
            user = me
            state = (me.must_change_password == true) ? .needsPasswordChange : .loggedIn
            if state == .loggedIn && !Self.quietLaunch { PushManager.shared.requestAndRegister() }
        } catch is CancellationError {
            // 启动请求被取消（如冷启动途中切后台）：登录态未受影响，保持 .loading，
            // 下次 bootstrap 会重来。绝不能落到下面的 .loggedOut——那会把用户踢下线。
            return
        } catch let e as APIError where e.isNetworkFailure || e.errorType == "transient_server" || (e.httpStatus ?? 0) >= 500 || e.httpStatus == 429 || e.httpStatus == 408 {
            // 断网/服务瞬时异常/限流：令牌仍然有效，不能把用户踢回登录页。
            // 停在可重试的离线态，恢复网络后重试即可继续原会话。
            state = .offline
        } catch {
            // 服务端明确拒绝（401 且刷新失败等）。此时 APIClient 已清空 Keychain 并触发 onUnauthorized。
            state = .loggedOut
        }
    }

    func login(username: String, password: String) async {
        loginError = nil
        do {
            let resp = try await API.login(username: username, password: password)
            await TokenStore.shared.save(access: resp.token, refresh: resp.refresh_token)
            user = resp.user
            state = (resp.user.must_change_password == true) ? .needsPasswordChange : .loggedIn
            if state == .loggedIn && !Self.quietLaunch { PushManager.shared.requestAndRegister() }
        } catch let e as APIError {
            loginError = e.message
        } catch {
            loginError = error.localizedDescription
        }
    }

    func changePassword(old: String, new: String) async -> String? {
        do {
            try await API.changePassword(old: old, new: new)
            // 改密后通常需重登（token_version 失效），这里直接登出回登录
            await logout()
            return nil
        } catch let e as APIError {
            return e.message
        } catch {
            return error.localizedDescription
        }
    }

    func logout() async {
        await PushManager.shared.unregister()   // 先注销设备（需有效 token），再登出
        await API.logout()
        await TokenStore.shared.clear()
        user = nil
        state = .loggedOut
    }

    /// Debug 截图模式不弹通知授权（Release 恒为 false）
    static var quietLaunch: Bool {
        #if DEBUG
        return DebugLaunch.quiet
        #else
        return false
        #endif
    }

    func forceLogout() {
        Task {
            await PushManager.shared.unregister()
            await TokenStore.shared.clear()
        }
        user = nil
        state = .loggedOut
    }

    /// 切换服务器主机前：必须先在旧主机上注销设备与登出、清空 Keychain，再写入新 baseURL，避免将旧令牌发往新主机。
    func switchServer(to newURL: String) async {
        let previous = AppConfig.baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard previous != newURL else { return }
        if state == .loggedIn {
            await PushManager.shared.unregister()
            await API.logout()
        } else {
            await PushManager.shared.unregister()
        }
        await TokenStore.shared.clear()
        AppConfig.baseURL = newURL
        user = nil
        state = .loggedOut
    }
}
