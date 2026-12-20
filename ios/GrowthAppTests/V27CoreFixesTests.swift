import XCTest
@testable import GrowthApp

final class V27CoreFixesTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    func testConflictPreservesMessageAndExistingRow() throws {
        let json = #"{"code":409,"message":"记录已存在","existing":{"id":23,"actual":12.5},"data":[]}"#
        let existing: JSONValue = .object(["id": .int(23), "actual": .double(12.5)])
        XCTAssertEqual(try decode(APIEnvelope<[Int]>.self, json).existing, existing)
        for status in [409, 200] {
            XCTAssertThrowsError(try APIClient.decodeResponse(data: Data(json.utf8), status: status, as: EmptyResponse.self)) {
                let error = $0 as? APIError
                XCTAssertEqual(error?.isConflict, true)
                XCTAssertEqual(error?.message, "记录已存在")
                XCTAssertEqual(error?.existing, existing)
                XCTAssertEqual(error?.httpStatus, status)
            }
        }
    }

    func testHTTPStatusPrecedesFlexibleAndDirectDecoding() throws {
        let data = Data(#"{"code":0,"data":[]}"#.utf8)
        for status in [302, 400, 409, 500] {
            XCTAssertThrowsError(try APIClient.decodeResponse(data: data, status: status, as: ListWrap<Int>.self)) {
                XCTAssertEqual(($0 as? APIError)?.httpStatus, status)
            }
            XCTAssertThrowsError(try APIClient.decodeResponse(data: Data("{}".utf8), status: status, as: EmptyResponse.self))
            XCTAssertThrowsError(try APIClient.decodeResponse(data: Data("[1]".utf8), status: status, as: [Int].self))
        }
        XCTAssertEqual(try APIClient.decodeResponse(data: Data("[1]".utf8), status: 200, as: [Int].self), [1])
        XCTAssertNoThrow(try APIClient.decodeResponse(data: Data(), status: 204, as: EmptyResponse.self))
    }

    @MainActor
    func testTodayUsesExplicitProjectIDsEvenWhenEmpty() throws {
        let projects = try decode([Project].self, #"[{"id":1},{"id":2}]"#)
        let vm = TodayVM()
        func apply(_ extra: String) throws -> TodayChangesResult {
            let json = #"{"code":0,"data":[{"id":9,"table_name":"projects","record_id":1}]\#(extra)}"#
            let result = try APIClient.decodeResponse(data: Data(json.utf8), status: 200, as: TodayChangesResult.self)
            vm.apply(result, projects: projects)
            return result
        }
        XCTAssertNil(try apply("").updatedProjectIds)
        XCTAssertEqual(vm.queue.map(\.id), [2])
        XCTAssertEqual(try apply(#","updated_project_ids":[]"#).updatedProjectIds, [])
        XCTAssertEqual(vm.queue.map(\.id), [1, 2])
        XCTAssertEqual(try apply(#","updated_project_ids":[2,2,99]"#).updatedProjectIds, [2, 2, 99])
        XCTAssertEqual(vm.queue.map(\.id), [1])
        XCTAssertEqual(vm.doneCount, 1)
        XCTAssertTrue(vm.updated.isEmpty)
        let nested = try decode(TodayChangesResult.self, #"{"data":{"changes":[],"updated_project_ids":[8]}}"#)
        XCTAssertEqual(nested.updatedProjectIds, [8])
    }

    func testBoundedIntDecodingRejectsOverflow() throws {
        struct Row: Decodable {
            enum K: String, CodingKey { case n }
            let n: Int?
            init(from decoder: Decoder) throws {
                n = try decoder.container(keyedBy: K.self).decodeBoundedIntOptional(forKey: .n)
            }
        }
        for input in ["1e100", "-1e100", "\"1e100\"", "\"nan\"", "\"inf\"", "null", "9223372036854775808", "-9223372036854775809"] {
            XCTAssertNil(try decode(Row.self, "{\"n\":\(input)}").n, input)
        }
        XCTAssertEqual(try decode(Row.self, #"{"n":42}"#).n, 42)
        XCTAssertEqual(try decode(Row.self, #"{"n":"-17"}"#).n, -17)
        XCTAssertEqual(try decode(Row.self, #"{"n":3.9}"#).n, 3)
        XCTAssertEqual(try decode(Row.self, #"{"n":"9223372036854775807"}"#).n, Int.max)
        XCTAssertEqual(try decode(Row.self, #"{"n":-9223372036854775808}"#).n, Int.min)
        XCTAssertNil(try decode(Row.self, "{}").n)
    }

    func testReportAndNotificationCountsSurviveOverflow() throws {
        let report = try decode(WeeklyReportContent.self,
            #"{"content_rev":1e100,"business_summary":{"aso":{"current":{"t1_keywords":"1e100"}},"cps":{"current":{"new_sign":1e100,"renewal":"9"}}}}"#)
        XCTAssertNil(report.content_rev)
        XCTAssertNil(report.business_summary?.aso?.current?.t1_keywords)
        XCTAssertNil(report.business_summary?.cps?.current?.new_sign)
        XCTAssertEqual(report.business_summary?.cps?.current?.renewal, 9)
        XCTAssertEqual(try decode(AppNotification.self, #"{"id":1,"digest_count":1e100}"#).digestCount, 1)
    }

    func testWeeklySaveResultUsesNormalizedContentAndOuterRevision() throws {
        let data = Data(#"{"code":0,"data":{"id":7,"content_json":{"week_conclusion":"规范化结论","content_rev":3},"content_rev":"4"}}"#.utf8)
        let saved = try APIClient.decodeResponse(data: data, status: 200, as: WeeklyReportSaveResult.self)
        XCTAssertEqual(saved.id, 7)
        XCTAssertEqual(saved.content_rev, 4)
        XCTAssertEqual(saved.content_json.id, 7)
        XCTAssertEqual(saved.content_json.content_rev, 4)
        XCTAssertEqual(saved.content_json.displayConclusion, "规范化结论")
        let flat = try decode(WeeklyReportSaveResult.self, #"{"id":5,"week_conclusion":"旧版","content_rev":1}"#)
        XCTAssertEqual(flat.content_json.displayConclusion, "旧版")
        XCTAssertThrowsError(try decode(WeeklyReportSaveResult.self, #"{"id":7,"content_rev":1e100}"#))
    }

    func testQuickUpdateMergesIndependentEditsAndFlagsOnlyOverlaps() throws {
        let base = try decode(Project.self, #"{"id":1,"progress_pct":10,"status":"未启动"}"#)
        let latest = try decode(Project.self, #"{"id":1,"progress_pct":50,"status":"进行中"}"#)
        let merged = QuickUpdate.merge(original: base, progress: 10, status: "进行中", latest: latest)
        XCTAssertEqual(merged.progress, 50)
        XCTAssertEqual(merged.status, "进行中")
        XCTAssertTrue(merged.conflicts.isEmpty)
        let conflict = QuickUpdate.merge(original: base, progress: 30, status: "未启动", latest: latest)
        XCTAssertEqual(conflict.progress, 30)
        XCTAssertEqual(conflict.status, "进行中")
        XCTAssertEqual(conflict.conflicts.count, 1)
        let mine = QuickUpdate.merge(original: base, progress: 35, status: "风险", latest: base)
        XCTAssertEqual(mine.progress, 35)
        XCTAssertEqual(mine.status, "风险")
        XCTAssertTrue(mine.conflicts.isEmpty)
    }

    @MainActor
    func testClearedAIStreamCannotTouchNewReplyOrUnlockIt() async throws {
        var streams: [AsyncThrowingStream<SSEEvent, Error>.Continuation] = []
        var requests: [AIChatVM.Body] = []
        let vm = AIChatVM { body in
            requests.append(body)
            let pair = AsyncThrowingStream<SSEEvent, Error>.makeStream()
            streams.append(pair.continuation)
            return pair.stream
        }
        vm.page = "projects"
        vm.currentObject = AIRequestObject(page: "projects", projectId: 42, label: "复盘")
        vm.send("第一次")
        let old = vm.task
        vm.clear()
        vm.send("第二次")
        let current = vm.task
        streams[0].yield(SSEEvent(type: "content", text: "过期", message: nil))
        streams[0].finish()
        await old?.value
        XCTAssertTrue(vm.streaming)
        XCTAssertEqual(vm.messages.count, 2)
        XCTAssertEqual(requests.last?.currentObject.projectId, 42)
        XCTAssertEqual(vm.currentObject?.toJSONDictionary()["projectId"] as? Int, 42)
        XCTAssertNil(vm.currentObject?.toJSONDictionary()["channelId"])
        streams[1].yield(SSEEvent(type: "content", text: "有效", message: nil))
        streams[1].finish()
        await current?.value
        XCTAssertEqual(vm.messages.last?.text, "有效")
        XCTAssertFalse(vm.streaming)
        vm.page = "aso"
        XCTAssertFalse(vm.suggestions.contains { $0.contains("CPS") })
    }

    @MainActor
    func testAIStreamingFlagDrivesPlainTextUntilFinishedOrStopped() async throws {
        var streams: [AsyncThrowingStream<SSEEvent, Error>.Continuation] = []
        let vm = AIChatVM { _ in
            let pair = AsyncThrowingStream<SSEEvent, Error>.makeStream()
            streams.append(pair.continuation)
            return pair.stream
        }
        vm.send("总结一下")
        let reply = try XCTUnwrap(vm.messages.last)
        XCTAssertFalse(reply.isUser)
        XCTAssertTrue(reply.isStreaming)   // 流式期间气泡走纯文本
        streams[0].yield(SSEEvent(type: "content", text: "**重点**", message: nil))
        streams[0].yield(SSEEvent(type: "done", text: nil, message: nil))
        streams[0].finish()
        await vm.task?.value
        XCTAssertEqual(vm.messages.last?.text, "**重点**")
        XCTAssertEqual(vm.messages.last?.isStreaming, false)   // 结束后才解析 Markdown

        // 用户点停止：generation 递增会绕过 finish，流式标记仍须收口
        vm.send("再问一次")
        XCTAssertEqual(vm.messages.last?.isStreaming, true)
        vm.stop()
        XCTAssertEqual(vm.messages.last?.isStreaming, false)
        XCTAssertFalse(vm.streaming)
    }

    @MainActor
    func testArchivedNeverMarksInboxAndCursorDeduplicates() async throws {
        let rows = try decode([AppNotification].self, #"[{"id":3},{"id":2},{"id":1}]"#)
        var cursors: [Int?] = []
        var markedAll = false
        let vm = NotificationInboxVM(fetchPage: { _, _, cursor in
            cursors.append(cursor)
            return cursor == nil ? NotificationList(items: Array(rows.prefix(2)), has_more: true)
                : NotificationList(items: Array(rows.suffix(2)), has_more: false)
        }, markAll: { markedAll = true })
        vm.filter = .archived
        await vm.load()
        await vm.markAllRead()
        XCTAssertFalse(markedAll)
        XCTAssertTrue(vm.hasMore)
        await vm.loadMore()
        XCTAssertEqual(cursors, [nil, 2])
        XCTAssertEqual(vm.items.map(\.id), [3, 2, 1])
        XCTAssertFalse(vm.hasMore)
    }

    func testReminderLinksAndStatusLabels() throws {
        let item = try decode(ReminderItem.self, #"{"id":"8","link":"/week"}"#)
        XCTAssertEqual(item.link, "/week")
        XCTAssertEqual(item.destination(group: "stale"), .project(id: 8))
        XCTAssertEqual(item.destination(group: "cps_alert"), .cps(tab: "alerts"))
        XCTAssertEqual(["critical","warning","info"].map(StatusLabels.alertLevel), ["严重","预警","提示"])
        XCTAssertEqual(["active","paused","inactive"].map(StatusLabels.activityStatus), ["启用","暂停","停用"])
        XCTAssertEqual(["manual_update","excel_import","channel_entry","create","delete"].map(StatusLabels.snapshotReason),
                       ["手工修改","表格导入","渠道录入","新建","删除"])
    }

    func testCancelledQuickUpdateNeverSignalsSuccess() async {
        let task = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return await QuickUpdate.submit(projectId: 1, fields: [:], updatedAt: nil)
        }
        let result = await task.value
        XCTAssertEqual(result, .cancelled)
    }

    @MainActor
    func testOlderSearchCannotOverwriteLatestResults() async throws {
        let old = try decode(GlobalSearchItem.self, #"{"id":1,"type":"project","title":"旧"}"#)
        let new = try decode(GlobalSearchItem.self, #"{"id":2,"type":"project","title":"新"}"#)
        let started = AsyncStream<Void>.makeStream()
        let release = AsyncStream<Void>.makeStream()
        let vm = GlobalSearchVM { query in
            if query == "旧" {
                started.continuation.finish()
                for await _ in release.stream {}
                return [old]
            }
            return [new]
        }
        let pending = Task { await vm.execute("旧") }
        for await _ in started.stream {}
        await vm.execute("新")
        release.continuation.finish()
        await pending.value
        XCTAssertEqual(vm.results.map(\.id), [2])
        XCTAssertFalse(vm.loading)
        vm.query = ""
        vm.scheduleSearch()
        XCTAssertFalse(vm.hasSearched)
        XCTAssertTrue(vm.results.isEmpty)
    }

    func testAIPageKeysKeepNativeContext() throws {
        for (page, key) in [("metrics", "kpis"), ("today", "week"), ("projects", "projects"),
                            ("weekly-reports", "weekly_reports"), ("aso", "dashboard"), ("cps:alerts", "dashboard")] {
            let object = AIRequestObject(page: page, year: 2026, quarter: "Q4", channelId: 3)
            let request = AIChatVM.Body(query: "进度如何？", currentPage: page, currentObject: object)
            let payload = try JSONDecoder().decode([String: JSONValue].self, from: JSONEncoder().encode(request))
            XCTAssertEqual(payload["currentPage"], .string(key))
            XCTAssertEqual(payload["currentObject"], .object(["page": .string(page), "year": 2026, "quarter": "Q4", "channelId": 3]))
        }
    }

    func testFormattedPrecisionAndGrouping() {
        XCTAssertEqual(Fmt.decimal(1234.567, digits: 2), "1,234.57")
        XCTAssertEqual(Fmt.decimal(3, digits: 3), "3.000")
        XCTAssertEqual(Fmt.decimal(0, digits: 0), "0")
        XCTAssertEqual(Fmt.money(9999), "9,999")
        XCTAssertEqual(Fmt.signed(12000), "+12,000")
    }
}
