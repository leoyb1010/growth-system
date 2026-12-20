import Foundation

// 每日提醒（接 GET /me/daily-reminders）

struct DailyReminders: Decodable {
    let date: String?
    var count: Int
    let groups: [ReminderGroup]?
    enum CodingKeys: String, CodingKey { case date, count, groups }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        date = try? c.decode(String.self, forKey: .date)
        count = c.decodeFlexInt(.count)
        groups = try? c.decode([ReminderGroup].self, forKey: .groups)
    }
}

struct ReminderGroup: Decodable, Identifiable {
    let type: String?
    let title: String?
    var count: Int
    let items: [ReminderItem]?
    /// 解码时定死一次。原为计算属性，每次读取都重算，会打乱 ForEach 的 diff。
    let id: String
    enum CodingKeys: String, CodingKey { case type, title, count, items }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        type = try? c.decode(String.self, forKey: .type)
        title = try? c.decode(String.self, forKey: .title)
        count = c.decodeFlexInt(.count)
        items = try? c.decode([ReminderItem].self, forKey: .items)
    
        id = type ?? UUID().uuidString
    }
}

struct ReminderItem: Decodable, Identifiable {
    let refId: Int?
    let link: String?
    let name: String?
    let days: Int?
    let level: String?
    let overdue: Bool?
    let dept: String?
    var id: String { "\(refId ?? 0)-\(name ?? "")" }
    enum CodingKeys: String, CodingKey { case refId = "id", link, name, days, level, overdue, dept }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        refId = c.decodeBoundedIntOptional(forKey: .refId)
        link = try? c.decode(String.self, forKey: .link)
        name = try? c.decode(String.self, forKey: .name)
        days = c.decodeBoundedIntOptional(forKey: .days)
        level = try? c.decode(String.self, forKey: .level)
        overdue = try? c.decode(Bool.self, forKey: .overdue)
        dept = try? c.decode(String.self, forKey: .dept)
    }

    func destination(group: String?) -> DeepLink? {
        let parsed = DeepLink.parse(link)
        switch group {
        case "cps_alert": return .cps(tab: "alerts")
        case "risk", "stale":
            if case .project = parsed { return parsed }
            if let refId, refId > 0 { return .project(id: refId) }
            return parsed
        case "action_due": return parsed ?? .actionItems
        default: return parsed
        }
    }
}
