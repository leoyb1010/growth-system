import Foundation

// 站内通知（接 GET /notifications 等，v1.36.0 通知中枢）

struct NotificationList: Decodable {
    let items: [AppNotification]
    let has_more: Bool?
    init(items: [AppNotification], has_more: Bool? = nil) { self.items = items; self.has_more = has_more }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        items = (try? c.decode(LossyArray<AppNotification>.self, forKey: .items))?.items ?? []
        has_more = try? c.decode(Bool.self, forKey: .has_more)
    }
    enum K: String, CodingKey { case items, has_more }
}

/// 站内通知。字段契约与后端 notificationController.serialize 一致（Web / iOS 共用）：
/// id, type, level, title, body, link, data_json, read_at, feedback, feedback_at, created_at,
/// reason（owner/collaborator/manager/threshold/deadline/digest/system/mention，旧数据 null）,
/// critical, snoozed_until, archived_at, digest_count（≥1）, digest_key。
/// 旧后端没有这些新字段时全部按「无」处理，不报错。
struct AppNotification: Decodable, Identifiable {
    let id: Int
    let type: String?
    let level: String?
    let title: String?
    let body: String?
    let link: String?
    var readAt: String?
    let createdAt: String?
    var feedback: String?
    let reason: String?
    let critical: Bool
    var snoozedUntil: String?
    var archivedAt: String?
    let digestCount: Int
    let digestKey: String?
    /// data_json 里的告警键：有它才能「误报 / 稍后提醒」（后端按它静音同类告警）
    let muteKeys: [String]

    enum CodingKeys: String, CodingKey {
        case id, type, level, title, body, link, feedback, reason, critical
        case readAt = "read_at"
        case createdAt = "created_at"
        case snoozedUntil = "snoozed_until"
        case archivedAt = "archived_at"
        case digestCount = "digest_count"
        case digestKey = "digest_key"
        case dataJson = "data_json"
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(FlexibleInt.self, forKey: .id).wrappedValue
        type = try? c.decode(String.self, forKey: .type)
        level = try? c.decode(String.self, forKey: .level)
        title = try? c.decode(String.self, forKey: .title)
        body = try? c.decode(String.self, forKey: .body)
        link = try? c.decode(String.self, forKey: .link)
        readAt = try? c.decode(String.self, forKey: .readAt)
        createdAt = try? c.decode(String.self, forKey: .createdAt)
        feedback = try? c.decode(String.self, forKey: .feedback)
        reason = try? c.decode(String.self, forKey: .reason)
        if let b = try? c.decode(Bool.self, forKey: .critical) { critical = b }
        else { critical = c.decodeFiniteDoubleOptional(.critical) == 1 }
        snoozedUntil = try? c.decode(String.self, forKey: .snoozedUntil)
        archivedAt = try? c.decode(String.self, forKey: .archivedAt)
        digestCount = max(1, c.decodeFiniteDoubleOptional(.digestCount).map { Int($0) } ?? 1)
        digestKey = try? c.decode(String.self, forKey: .digestKey)
        if let raw = try? c.decode(String.self, forKey: .dataJson), let data = raw.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let keys = obj["mute_keys"] as? [String] {
            muteKeys = keys
        } else { muteKeys = [] }
    }

    var isUnread: Bool { readAt == nil }
    var isArchived: Bool { archivedAt != nil }
    /// 「为什么是我」标签；未知枚举不显示（不把英文原值甩给用户）
    var reasonLabel: String? { reason.flatMap { NotificationReason.label[$0] } }
    /// 有告警键才能标误报 / 稍后（与 Web FeedbackBar 同条件）
    var canMute: Bool { !muteKeys.isEmpty }
    var feedbackLabel: String? { feedback.map { NotificationFeedback.doneLabel[$0] ?? "已反馈" } }
    var deepLink: DeepLink? { DeepLink.parse(link) }
}

enum NotificationReason {
    /// 与 Web NotificationCenter.REASON_LABEL 同表
    static let label: [String: String] = [
        "owner": "负责人", "collaborator": "协作人", "manager": "部门负责人", "threshold": "阈值",
        "deadline": "到期", "digest": "汇总", "system": "系统", "mention": "提及",
    ]
}

/// POST /notifications/:id/feedback { kind }：useful 只记录；false_alarm 静音同类 14 天；snooze 静音 3 天。
enum NotificationFeedback: String, CaseIterable {
    case useful, false_alarm, snooze
    var title: String {
        switch self { case .useful: return "有用"; case .false_alarm: return "误报"; case .snooze: return "稍后提醒" }
    }
    static let doneLabel: [String: String] = [
        "useful": "已标记有用", "false_alarm": "已标记误报 · 14 天内同类不再提醒", "snooze": "3 天内同类不再提醒",
    ]
}

/// 稍后：1 小时 / 明天 9:00（POST /notifications/:id/snooze {minutes} | {until}）
enum SnoozeOption: Hashable {
    case oneHour
    case tomorrowNine
    var title: String { self == .oneHour ? "稍后 1 小时" : "明天 9:00" }
    var doneText: String { self == .oneHour ? "1 小时后再提醒" : "明天 9:00 再提醒" }
    /// 请求体
    func body(now: Date = Date(), calendar: Calendar = .current) -> [String: JSONValue] {
        switch self {
        case .oneHour: return ["minutes": JSONValue(60)]
        case .tomorrowNine:
            let tomorrow = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) ?? now
            let nine = calendar.date(bySettingHour: 9, minute: 0, second: 0, of: tomorrow) ?? tomorrow
            let f = ISO8601DateFormatter()
            return ["until": JSONValue(f.string(from: nine))]
        }
    }
}

/// 收件箱筛选：全部（默认排除「稍后」未到期与已归档，由后端过滤）/ 未读 / 已归档
enum InboxFilter: String, CaseIterable, Identifiable {
    case all, unread, archived
    var id: String { rawValue }
    var title: String { switch self { case .all: return "全部"; case .unread: return "未读"; case .archived: return "已归档" } }
    var emptyText: String { switch self { case .all: return "暂无通知"; case .unread: return "没有未读通知"; case .archived: return "没有已归档的通知" } }
}

struct UnreadCountData: Decodable {
    var count: Int
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        count = c.decodeFlexInt(.count)
    }
    enum K: String, CodingKey { case count }
}

struct NotificationPreferenceData: Decodable {
    var dailySummaryOptIn: Bool
    var email: String?
    var effectiveEmail: String?
    var emailEnabled: Bool
    var popoEnabled: Bool
    var pushEnabled: Bool
    var digestEnabled: Bool
    var minLevel: String

    enum CodingKeys: String, CodingKey {
        case dailySummaryOptIn = "daily_summary_opt_in"
        case email
        case effectiveEmail = "effective_email"
        case emailEnabled = "email_enabled"
        case popoEnabled = "popo_enabled"
        case pushEnabled = "push_enabled"
        case digestEnabled = "digest_enabled"
        case minLevel = "min_level"
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        dailySummaryOptIn = (try? c.decode(Bool.self, forKey: .dailySummaryOptIn)) ?? false
        email = try? c.decode(String.self, forKey: .email)
        effectiveEmail = try? c.decode(String.self, forKey: .effectiveEmail)
        emailEnabled = (try? c.decode(Bool.self, forKey: .emailEnabled)) ?? true
        popoEnabled = (try? c.decode(Bool.self, forKey: .popoEnabled)) ?? true
        pushEnabled = (try? c.decode(Bool.self, forKey: .pushEnabled)) ?? true
        digestEnabled = (try? c.decode(Bool.self, forKey: .digestEnabled)) ?? true
        minLevel = (try? c.decode(String.self, forKey: .minLevel)) ?? "info"
    }
}
