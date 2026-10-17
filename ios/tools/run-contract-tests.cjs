#!/usr/bin/env node
// Runs the real DTOs and exact ViewModel/navigation source with synthetic transports.
// No app startup, credentials, database, network or device operations.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
assert.equal(process.platform, 'darwin', 'Swift Foundation/Observation contracts run on macOS');
const root = path.resolve(__dirname, '../..');
const sources = path.join(root, 'ios/GrowthApp/Sources');
const tests = path.join(root, 'ios/Tests');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-ios-contracts-'));
const cache = path.join(os.tmpdir(), 'growth-native-contract-cache');
const src = relative => path.join(sources, relative);
const write = (name, text) => { const file = path.join(work, name); fs.writeFileSync(file, text); return file; };
function extract(relative, startMarker, endMarker, imports) {
  const text = fs.readFileSync(src(relative), 'utf8');
  const start = text.indexOf(startMarker), end = text.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'Exact source boundaries required for ' + relative);
  return write(path.basename(relative), imports + '\n' + text.slice(start, end));
}
function run(name, files) {
  const executable = path.join(work, name);
  cp.execFileSync('swiftc', ['-parse-as-library', '-module-cache-path', cache, ...files, '-o', executable], { cwd: root, stdio: 'inherit', timeout: 120000 });
  cp.execFileSync(executable, [], { cwd: root, stdio: 'inherit', timeout: 30000 });
}
try {
  run('forecast-observation', [
    src('Models/Flexible.swift'), src('Models/DashboardForecastModels.swift'), src('Models/BusinessModels.swift'),
    path.join(tests, 'ForecastObservationContract.swift'),
  ]);
  const metrics = extract('Features/Metrics/MetricsView.swift', '@MainActor\n@Observable\nfinal class MetricsVM', '\nstruct MetricsView', 'import Foundation\nimport Observation');
  const metricsStubs = write('MetricsStubs.swift', `import Foundation
struct KpiItem { let id: Int }
struct PerformanceItem { let id: Int }
struct DashForecast { var dept_groups: [DashDept]? = nil }
struct DashDept { var dept_id: Int?; var indicators: [DashDeptIndicator]? }
struct DashDeptIndicator { var name: String?; var current_quarter_close: Double; var confidence: String? }
enum SyntheticScenario { case neutral }
@MainActor enum API {
 static var kpiResult: () async throws -> [KpiItem] = { [] }
 static var perfResult: () async throws -> [PerformanceItem] = { [] }
 static func kpis() async throws -> [KpiItem] { try await kpiResult() }
 static func performances() async throws -> [PerformanceItem] { try await perfResult() }
 static func dashboardForecast(_ value: SyntheticScenario) async throws -> DashForecast { DashForecast() }
}
`);
  run('metrics-loading', [metrics, metricsStubs, src('Core/APIError.swift'), path.join(tests, 'MetricsLoadingContract.swift')]);
  const inbox = extract('Features/Notifications/NotificationInboxView.swift', '@MainActor\n@Observable\nfinal class NotificationInboxVM', '\n/// 通知中心', 'import Foundation\nimport Observation');
  const inboxStubs = write('InboxStubs.swift', `import Foundation
enum SyntheticFailure {
 static var network: APIError { APIError.network(URLError(.timedOut)) }
 static var forbidden: APIError { APIError(code:403,message:"forbidden",httpStatus:403,errorType:nil) }
}
enum API {
 static func notifications(filter: InboxFilter) async throws -> NotificationList { throw SyntheticFailure.network }
 static func markNotificationRead(_ id:Int) async throws { throw SyntheticFailure.network }
 static func markAllNotificationsRead() async throws { throw SyntheticFailure.network }
 static func snoozeNotification(_ id:Int, _ option: SnoozeOption) async throws { throw SyntheticFailure.network }
 static func setNotificationArchived(_ id:Int, archived: Bool) async throws { throw SyntheticFailure.network }
 static func notificationFeedback(_ id:Int, _ kind: NotificationFeedback) async throws { throw SyntheticFailure.network }
}
`);
  run('notification-inbox', [inbox, inboxStubs, src('Core/APIError.swift'), src('Core/JSONValue.swift'), src('Core/AppRouter.swift'), src('Models/Flexible.swift'), src('Models/NotificationModels.swift'), path.join(tests, 'NotificationInboxContract.swift')]);
  const tabs = extract('App/MainTabView.swift', 'enum AppTab:', '\n/// iPad', 'import Foundation\nenum Perm { case dashboardRead, projectRead, kpiRead, performanceRead, cpsRead, asoRead }');
  run('navigation-selection', [tabs, path.join(tests, 'NavigationSelectionContract.swift')]);
  console.log('PASS: all native synthetic contracts; actual source, no live operations');
  fs.rmSync(work, { recursive: true, force: true });
} catch (error) {
  console.error('Native contract failure; generated source retained:', work);
  process.exitCode = 1;
}
