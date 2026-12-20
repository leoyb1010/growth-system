import Foundation

/// 统一网络层：
/// - 注入 Authorization: Bearer
/// - 解析 { code, data, message } 封装，code != 0 抛 APIError
/// - 401 自动用 refresh_token 刷新并重放原请求（单飞，避免并发刷新风暴）
/// - 暴露 SSE 流式接口供 AI 问答使用
/// `Sendable`：全部存储属性要么本身 Sendable（URLSession / actor），
/// 要么被 @MainActor 隔离（onUnauthorized）。JSONDecoder 在 Swift 5.9 还不是 Sendable，
/// 故不再作为存储属性持有——按需现建，相对一次网络往返其构造成本可忽略。
final class APIClient: Sendable {
    static let shared = APIClient()

    private let session: URLSession
    /// AI 流式问答 / AI 诊断 / 周报配图上传 / PNG 下载：后端流式超时 60s 起、诊断 25s，
    /// 普通接口的 20s/30s 上限会把回答截成半截（2026-10-17 审计）。这些请求走单独的长超时连接。
    private let longSession: URLSession

    /// 刷新单飞：并发 401 共享同一次刷新。
    /// 用 actor 而非 NSLock —— 锁不能跨 await 持有（Swift 6 下是硬错误）。
    private let refreshCoordinator = RefreshCoordinator()

    /// 登出回调（刷新失败时由上层跳登录）。
    ///
    /// `@MainActor` 隔离而不是加锁：写入方（SessionManager.init）与读取方
    /// （handleUnauthorized 里的 MainActor.run）本来就都在主线程，靠隔离即可消除竞态，
    /// 且不需要引入常驻消费任务——那种写法一旦消费者没起来，强制登出会静默失效，
    /// token 过期后用户会卡在一个永远刷不出数据的界面里，比原来的竞态更难查。
    @MainActor var onUnauthorized: (() -> Void)?

    private init() {
        let cfg = URLSessionConfiguration.default
        // 单次请求 20s 无数据即超时；整个资源（含等待联网）最多 30s。
        // waitsForConnectivity 保留：电梯里短暂断网能自动续上；但必须有资源上限——
        // 此前没设 timeoutIntervalForResource，默认 7 天，断网时骨架屏会一直转而不是报离线。
        cfg.timeoutIntervalForRequest = 20
        cfg.timeoutIntervalForResource = 30
        cfg.waitsForConnectivity = true
        // 原生 App 不依赖 Cookie 鉴权，禁用 Cookie 存储更干净
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        session = URLSession(configuration: cfg)

        let longCfg = URLSessionConfiguration.default
        longCfg.timeoutIntervalForRequest = 90
        longCfg.timeoutIntervalForResource = 300
        longCfg.waitsForConnectivity = true
        longCfg.httpShouldSetCookies = false
        longCfg.httpCookieAcceptPolicy = .never
        longSession = URLSession(configuration: longCfg)
    }

    /// /ai/* 与周报配图上传走长超时连接，其余走普通连接
    private func sessionFor(_ path: String) -> URLSession {
        (path.hasPrefix("/ai/") || path.hasSuffix("/assets")) ? longSession : session
    }

    // MARK: - 请求构建

    private func makeURL(_ path: String, query: [String: String]? = nil) -> URL? {
        let base = AppConfig.apiRoot + (path.hasPrefix("/") ? path : "/" + path)
        guard var comps = URLComponents(string: base) else { return nil }
        if let query, !query.isEmpty {
            comps.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
        }
        return comps.url
    }

    private func authorizedRequest(_ url: URL, method: String, body: Data?) async -> URLRequest {
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token = await TokenStore.shared.accessToken() {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        req.httpBody = body
        return req
    }

    // MARK: - 核心请求（含 401 自动刷新）

    func request<T: Decodable>(
        _ path: String,
        method: String = "GET",
        query: [String: String]? = nil,
        body: Encodable? = nil,
        as type: T.Type = T.self,
        retryOn401: Bool = true
    ) async throws -> T {
        guard let url = makeURL(path, query: query) else { throw APIError.decoding }
        let bodyData = try body.map { try JSONEncoder().encode(AnyEncodable($0)) }
        let req = await authorizedRequest(url, method: method, body: bodyData)

        let (data, resp): (Data, URLResponse)
        do {
            (data, resp) = try await sessionFor(path).data(for: req)
        } catch is CancellationError {
            throw CancellationError()
        } catch let e as URLError where e.code == .cancelled {
            // 取消不是网络故障。SwiftUI 的 .task 在视图消失时会取消请求，
            // 若当成 APIError.network，用户切回该 Tab 会看到一屏写着「已取消」的错误页。
            throw CancellationError()
        } catch {
            throw APIError.network(error)
        }
        let http = resp as? HTTPURLResponse
        let status = http?.statusCode ?? -1

        // 401 → 刷新后重放一次；仅当明确认证失效(401/403)时清理登录态，弱网超时或 5xx 保留会话
        if status == 401, retryOn401 {
            do {
                try await refreshIfNeeded()
            } catch let refreshErr as APIError where refreshErr.httpStatus == 401 || refreshErr.httpStatus == 403 {
                await handleUnauthorized()
                throw decodeError(data: data, status: status)
            } catch {
                throw error
            }
            return try await request(path, method: method, query: query, body: body, as: type, retryOn401: false)
        }

        let env: APIEnvelope<T>
        do {
            env = try JSONDecoder().decode(APIEnvelope<T>.self, from: data)
        } catch {
            // 非标准封装（极少数）→ 尝试直接解码 T
            if let direct = try? JSONDecoder().decode(T.self, from: data) { return direct }
            throw decodeError(data: data, status: status)
        }

        if env.code == 0 {
            guard let value = env.data else {
                // data 为空但语义成功（如 EmptyResponse）
                if let empty = EmptyResponse() as? T { return empty }
                throw APIError.decoding
            }
            return value
        }
        throw APIError(code: env.code, message: env.message ?? "请求失败", httpStatus: status, errorType: env.error_type)
    }

    /// 无返回体的请求（DELETE / 某些 POST）
    @discardableResult
    func send(_ path: String, method: String, query: [String: String]? = nil, body: Encodable? = nil) async throws -> EmptyResponse {
        try await request(path, method: method, query: query, body: body, as: EmptyResponse.self)
    }

    private func decodeError(data: Data, status: Int) -> APIError {
        if let env = try? JSONDecoder().decode(APIEnvelope<EmptyResponse>.self, from: data) {
            return APIError(code: env.code, message: env.message ?? "请求失败", httpStatus: status, errorType: env.error_type)
        }
        return APIError(code: -1, message: "请求失败(\(status))", httpStatus: status, errorType: nil)
    }

    // MARK: - 刷新（单飞）

    private func refreshIfNeeded() async throws {
        try await refreshCoordinator.run { try await self.performRefresh() }
    }

    private func performRefresh() async throws {
        guard let refresh = await TokenStore.shared.refreshToken() else {
            throw APIError(code: 401, message: "未登录", httpStatus: 401, errorType: nil)
        }
        guard let url = makeURL("/auth/refresh") else { throw APIError.decoding }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(["refresh_token": refresh])

        let (data, resp) = try await session.data(for: req)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? -1
        guard status == 200,
              let env = try? JSONDecoder().decode(APIEnvelope<RefreshResult>.self, from: data),
              env.code == 0, let result = env.data else {
            throw APIError(code: 401, message: "刷新失败", httpStatus: status, errorType: nil)
        }
        await TokenStore.shared.updateAccess(result.token, refresh: result.refresh_token)
    }

    private func handleUnauthorized() async {
        await TokenStore.shared.clear()
        await MainActor.run { self.onUnauthorized?() }
    }

    // MARK: - 免登录探针（后端版本）

    /// 后端版本：先读 `/health`（无 /api 前缀，降级时 503 但 body 里仍有 version），
    /// 取不到再读 `/api/changelog` 的 latestVersion。任何失败都返回 nil，不抛错。
    func backendVersion() async -> String? {
        let root = AppConfig.baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        struct Health: Decodable { struct D: Decodable { let version: String? }; let data: D? }
        struct Changelog: Decodable { struct D: Decodable { let latestVersion: String? }; let data: D? }
        if let url = URL(string: root + "/health"),
           let (data, _) = try? await session.data(from: url),
           let v = (try? JSONDecoder().decode(Health.self, from: data))?.data?.version, !v.isEmpty {
            return v
        }
        if let url = makeURL("/changelog"),
           let (data, _) = try? await session.data(from: url),
           let v = (try? JSONDecoder().decode(Changelog.self, from: data))?.data?.latestVersion, !v.isEmpty, v != "0.0.0" {
            return v
        }
        return nil
    }

    // MARK: - 二进制下载（带鉴权，如周报 PNG / 附件原图）

    func downloadData(_ path: String, query: [String: String]? = nil, retryOn401: Bool = true) async throws -> Data {
        guard let url = makeURL(path, query: query) else { throw APIError.decoding }
        let req = await authorizedRequest(url, method: "GET", body: nil)
        let (data, resp): (Data, URLResponse)
        do {
            (data, resp) = try await longSession.data(for: req)
        } catch let e as URLError where e.code == .cancelled {
            throw CancellationError()   // 取消不是下载失败
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw APIError.network(error)  // 与 request() 同口径：传输失败归为网络错误，不当成登录失效
        }
        let status = (resp as? HTTPURLResponse)?.statusCode ?? -1
        if status == 401, retryOn401 {
            do {
                try await refreshIfNeeded()
            } catch {
                // 与 request() 一致：刷新失败要清令牌并回登录页，否则会卡在一个永远下不动的界面
                await handleUnauthorized()
                throw APIError(code: 401, message: "登录状态已失效", httpStatus: 401, errorType: nil)
            }
            return try await downloadData(path, query: query, retryOn401: false)
        }
        guard (200...299).contains(status) else {
            throw APIError(code: -1, message: "下载失败(\(status))", httpStatus: status, errorType: nil)
        }
        return data
    }

    // MARK: - SSE 流式（AI 问答）

    /// 返回一个异步字节流的事件序列。每个事件是后端 `data: {...}` 解析后的 JSON 对象。
    func stream(_ path: String, body: Encodable) -> AsyncThrowingStream<SSEEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    guard let url = makeURL(path) else { throw APIError.decoding }
                    var req = await authorizedRequest(url, method: "POST", body: try JSONEncoder().encode(AnyEncodable(body)))
                    req.setValue("text/event-stream", forHTTPHeaderField: "Accept")

                    // 401 时只重试一次，并且**重新读取重试后的状态码**。
                    // 原实现的三个问题：① 重试时又发了第三次请求（longSession.bytes(for:) 调了两次）；
                    // ② status 始终是第一次响应的值，重试仍 401 时会被当成成功，
                    //    于是 for-await 立刻结束 → 用户看到一个空回答，没有任何错误；
                    // ③ 第一次那条 401 的 bytes 流从未消费也未取消。
                    let bodyData = req.httpBody
                    var (bytes, resp) = try await longSession.bytes(for: req)
                    if (resp as? HTTPURLResponse)?.statusCode == 401 {
                        bytes.task.cancel()          // 放掉第一条没用的连接
                        try await refreshIfNeeded()
                        req = await authorizedRequest(url, method: "POST", body: bodyData)
                        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                        (bytes, resp) = try await longSession.bytes(for: req)
                    }
                    let status = (resp as? HTTPURLResponse)?.statusCode ?? -1
                    guard (200...299).contains(status) else {
                        throw APIError(code: -1, message: "AI 服务返回异常(\(status))", httpStatus: status, errorType: nil)
                    }
                    for try await line in bytes.lines {
                        guard line.hasPrefix("data:") else { continue }
                        let json = String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces)
                        guard let d = json.data(using: .utf8),
                              let event = try? JSONDecoder().decode(SSEEvent.self, from: d) else { continue }
                        continuation.yield(event)
                        if event.type == "done" || event.type == "error" {
                            continuation.finish()
                            return
                        }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}

/// 刷新单飞协调器：同一时刻只跑一次刷新，并发调用方共享同一个 Task 的结果。
/// actor 的串行执行保证了 task 读写不会竞态，且不需要跨 await 持锁。
private actor RefreshCoordinator {
    private var inFlight: Task<Void, Error>?

    func run(_ operation: @escaping @Sendable () async throws -> Void) async throws {
        // 已有刷新在跑 → 复用它的结果，不再发第二次刷新请求。
        if let inFlight {
            try await inFlight.value
            return
        }
        let task = Task { try await operation() }
        inFlight = task
        defer { inFlight = nil }
        try await task.value
    }
}

/// 刷新结果
struct RefreshResult: Decodable {
    let token: String
    let refresh_token: String?
}

/// SSE 单个事件
struct SSEEvent: Decodable {
    let type: String          // content / done / error / warning
    let text: String?
    let message: String?
}

/// 空响应占位
struct EmptyResponse: Decodable { init() {} }

/// 把任意 Encodable 擦除为可编码值
struct AnyEncodable: Encodable {
    private let encodeFunc: (Encoder) throws -> Void
    init(_ wrapped: Encodable) { encodeFunc = wrapped.encode }
    func encode(to encoder: Encoder) throws { try encodeFunc(encoder) }
}
