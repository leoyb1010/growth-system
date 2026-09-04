import Foundation

// 站内通知（接 GET /notifications 等，v1.36.0 通知中枢）

struct NotificationList: Decodable {
    let items: [AppNotification]
    let has_more: Bool?
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        items = (try? c.decode([AppNotification].self, forKey: .items)) ?? []
        has_more = try? c.decode(Bool.self, forKey: .has_more)
    }
    enum K: String, CodingKey { case items, has_more }
}

struct AppNotification: Decodable, Identifiable {
    let id: Int
    let type: String?
    let level: String?
    let title: String?
    let body: String?
    let link: String?
    var readAt: String?
    let createdAt: String?

    enum CodingKeys: String, CodingKey {
        case id, type, level, title, body, link
        case readAt = "read_at"
        case createdAt = "created_at"
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(Int.self, forKey: .id)) ?? 0
        type = try? c.decode(String.self, forKey: .type)
        level = try? c.decode(String.self, forKey: .level)
        title = try? c.decode(String.self, forKey: .title)
        body = try? c.decode(String.self, forKey: .body)
        link = try? c.decode(String.self, forKey: .link)
        readAt = try? c.decode(String.self, forKey: .readAt)
        createdAt = try? c.decode(String.self, forKey: .createdAt)
    }

    var isUnread: Bool { readAt == nil }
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
