import Foundation
import Observation

/// iOS 版本与后端兼容性（D5：iOS 版本号与 Web 脱钩，改为声明「需要后端 ≥ x」）。
///
/// - `MARKETING_VERSION`：iOS 自己的版本（2.0.0 起），只在 iOS 能力变化时涨；
/// - `CURRENT_PROJECT_VERSION`：build 号，构建前由 tools/set-build-number.sh 按 git 提交数注入；
/// - `GROWTH_MIN_BACKEND_VERSION`：project.yml 声明的最低后端版本，经 Info.plist 的
///   `GrowthMinBackendVersion` 带进 App。部署校验读的也是同一行。
enum AppVersion {
    static var marketing: String { info("CFBundleShortVersionString") ?? "—" }
    static var build: String { info("CFBundleVersion") ?? "—" }
    static var minBackend: String? { info("GrowthMinBackendVersion") }

    /// 「App 2.0.0 (57) · 需要后端 ≥1.107.0」
    static var summary: String {
        var s = "App \(marketing) (\(build))"
        if let min = minBackend { s += " · 需要后端 ≥\(min)" }
        return s
    }

    private static func info(_ key: String) -> String? {
        guard let v = Bundle.main.object(forInfoDictionaryKey: key) as? String,
              !v.isEmpty, !v.hasPrefix("$(") else { return nil }   // 未展开的占位符当作没有
        return v
    }
}

/// 语义化版本「x.y.z」比较。解析不了的版本一律视为未知（不据此提示过低，免得误报）。
struct SemVer: Comparable, CustomStringConvertible {
    let parts: [Int]
    init?(_ text: String?) {
        guard let text else { return nil }
        let core = text.trimmingCharacters(in: .whitespaces)
            .trimmingCharacters(in: CharacterSet(charactersIn: "vV"))
            .split(separator: "-").first.map(String.init) ?? ""
        let ps = core.split(separator: ".").map { Int($0) }
        guard !ps.isEmpty, ps.count <= 4, ps.allSatisfy({ $0 != nil && $0! >= 0 }) else { return nil }
        parts = ps.map { $0! }
    }
    static func < (a: SemVer, b: SemVer) -> Bool {
        for i in 0..<max(a.parts.count, b.parts.count) {
            let x = i < a.parts.count ? a.parts[i] : 0
            let y = i < b.parts.count ? b.parts[i] : 0
            if x != y { return x < y }
        }
        return false
    }
    static func == (a: SemVer, b: SemVer) -> Bool { !(a < b) && !(b < a) }
    var description: String { parts.map(String.init).joined(separator: ".") }
}

/// 启动时读一次后端版本：`/health` 的 data.version（进程启动时钉住的版本），
/// 取不到再退回 `/api/changelog` 的 latestVersion。两个都是免登录接口。
@MainActor
@Observable
final class BackendVersionMonitor {
    enum Status: Equatable {
        case unknown
        case ok(String)
        /// 后端版本低于本 App 声明的最低版本
        case tooOld(current: String, required: String)
    }
    private(set) var status: Status = .unknown
    private(set) var backendVersion: String?
    @ObservationIgnored private let fetch: @Sendable () async -> String?
    @ObservationIgnored private let required: String?

    init(required: String? = AppVersion.minBackend,
         fetch: @escaping @Sendable () async -> String? = { await APIClient.shared.backendVersion() }) {
        self.required = required
        self.fetch = fetch
    }

    func check() async {
        guard let v = await fetch() else { return }      // 拿不到不报错：离线态另有提示
        backendVersion = v
        status = Self.evaluate(backend: v, required: required)
    }

    nonisolated static func evaluate(backend: String?, required: String?) -> Status {
        guard let b = SemVer(backend) else { return .unknown }
        guard let r = SemVer(required) else { return .ok(b.description) }
        return b < r ? .tooOld(current: b.description, required: r.description) : .ok(b.description)
    }

    var isTooOld: Bool { if case .tooOld = status { return true }; return false }

    var bannerText: String? {
        guard case let .tooOld(current, required) = status else { return nil }
        return "后端版本过低（当前 \(current)，需要 ≥\(required)），部分功能可能不可用"
    }
}
