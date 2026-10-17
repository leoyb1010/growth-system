import XCTest
@testable import GrowthApp

/// I-2 版本脱钩 + 深链路由表。
final class VersionAndRoutingTests: XCTestCase {

    func testSemVerOrdering() {
        XCTAssertLessThan(SemVer("1.106.1")!, SemVer("1.107.0")!)
        XCTAssertLessThan(SemVer("1.99.9")!, SemVer("1.107")!)
        XCTAssertEqual(SemVer("v1.107.0"), SemVer("1.107.0"))
        XCTAssertEqual(SemVer("1.107.0-rc1"), SemVer("1.107.0"))
        XCTAssertNil(SemVer("abc"))
        XCTAssertNil(SemVer(""))
        XCTAssertNil(SemVer(nil))
    }

    func testBackendTooOldEvaluation() {
        XCTAssertEqual(BackendVersionMonitor.evaluate(backend: "1.106.1", required: "1.107.0"),
                       .tooOld(current: "1.106.1", required: "1.107.0"))
        XCTAssertEqual(BackendVersionMonitor.evaluate(backend: "1.107.0", required: "1.107.0"), .ok("1.107.0"))
        XCTAssertEqual(BackendVersionMonitor.evaluate(backend: "1.110.2", required: "1.107.0"), .ok("1.110.2"))
        // 解析不了就不报「过低」，免得误报
        XCTAssertEqual(BackendVersionMonitor.evaluate(backend: "dev", required: "1.107.0"), .unknown)
        XCTAssertEqual(BackendVersionMonitor.evaluate(backend: "1.0.0", required: nil), .ok("1.0.0"))
    }

    @MainActor
    func testMonitorBannerOnlyWhenTooOld() async {
        let old = BackendVersionMonitor(required: "1.107.0", fetch: { "1.106.1" })
        await old.check()
        XCTAssertTrue(old.isTooOld)
        XCTAssertEqual(old.bannerText?.hasPrefix("后端版本过低"), true)
        let fine = BackendVersionMonitor(required: "1.107.0", fetch: { "1.107.3" })
        await fine.check()
        XCTAssertNil(fine.bannerText)
        let offline = BackendVersionMonitor(required: "1.107.0", fetch: { nil })
        await offline.check()
        XCTAssertEqual(offline.status, .unknown, "取不到版本不提示过低（离线另有提示）")
    }

    /// Info.plist 里的最低后端版本来自 project.yml 的 GROWTH_MIN_BACKEND_VERSION（宿主 App 的 bundle）。
    func testAppDeclaresMinBackendVersion() throws {
        let app = Bundle(for: SessionManager.self)
        let min = try XCTUnwrap(app.object(forInfoDictionaryKey: "GrowthMinBackendVersion") as? String)
        XCTAssertNotNil(SemVer(min), "GROWTH_MIN_BACKEND_VERSION 必须是 x.y.z，当前「\(min)」")
        let marketing = try XCTUnwrap(app.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String)
        XCTAssertTrue(marketing.hasPrefix("2."), "D5：iOS 自己的版本号从 2.0.0 起，不再跟 Web 的 1.x")
    }

    func testDeepLinkTable() {
        XCTAssertEqual(DeepLink.parse("/"), .dashboard)
        XCTAssertEqual(DeepLink.parse("/forecast"), .forecast)
        XCTAssertEqual(DeepLink.parse("/cps"), .cps(tab: nil))
        XCTAssertEqual(DeepLink.parse("/cps?tab=research"), .cps(tab: "research"))
        XCTAssertEqual(DeepLink.parse("/projects?focus=42"), .project(id: 42))
        XCTAssertEqual(DeepLink.parse("/projects/7"), .project(id: 7))
        XCTAssertEqual(DeepLink.parse("/projects"), .projects)
        XCTAssertEqual(DeepLink.parse("/week"), .today)
        XCTAssertEqual(DeepLink.parse("/weekly-reports"), .weeklyReports)
        XCTAssertEqual(DeepLink.parse("/action-items"), .actionItems)
        XCTAssertEqual(DeepLink.parse("https://growth.leoyuan.top/cps?tab=alerts"), .cps(tab: "alerts"))
        XCTAssertNil(DeepLink.parse("/unknown-page"))
        XCTAssertNil(DeepLink.parse("   "))
        XCTAssertEqual(DeepLink.fromPushPayload(["link": "/forecast"]), .forecast)
        XCTAssertEqual(DeepLink.fromPushPayload(["data": ["link": "/projects?focus=3"]]), .project(id: 3))
        XCTAssertNil(DeepLink.fromPushPayload(["type": "forecast_alert"]), "当前后端推送 payload 还没有 link：退回通知中心")
    }

    func testPushFailureExplanation() {
        XCTAssertEqual(PushManager.explain("no valid “aps-environment” entitlement string found for application"),
                       "当前安装包未开通推送能力（需付费开发者账号签名）")
        XCTAssertEqual(PushManager.explain("remote notifications are not supported in the simulator"), "模拟器不支持远程推送")
    }

    func testSnoozeTomorrowNineIsNineLocal() throws {
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        let now = cal.date(from: DateComponents(year: 2026, month: 11, day: 16, hour: 22))!
        guard case .string(let iso)? = SnoozeOption.tomorrowNine.body(now: now, calendar: cal)["until"] else { return XCTFail("until 缺失") }
        let d = try XCTUnwrap(ISO8601DateFormatter().date(from: iso))
        XCTAssertEqual(cal.component(.day, from: d), 17)
        XCTAssertEqual(cal.component(.hour, from: d), 9)
        XCTAssertEqual(SnoozeOption.oneHour.body()["minutes"], .int(60))
    }
}
