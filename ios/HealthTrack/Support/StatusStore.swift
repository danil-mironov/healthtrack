import Foundation

struct SyncStatus: Codable, Equatable {
    var connected = false
    var syncing = false
    var progress: String?
    var lastSyncAt: Date?
    var lastMessage: String?
    var lastError: String?
    var historySyncedAt: Date?
    /// Recent sync events, newest last.
    var log: [String] = []
    /// Permission for morning alerts: "authorized" | "denied" | "notDetermined".
    var notifications: String?
}

/// Sync state shown by the web app (Sources page) through the bridge.
@MainActor
final class StatusStore: ObservableObject {
    static let shared = StatusStore()
    private static let key = "syncStatus"

    @Published private(set) var status: SyncStatus

    private init() {
        var saved = UserDefaults.standard.data(forKey: Self.key)
            .flatMap { try? JSONDecoder().decode(SyncStatus.self, from: $0) } ?? SyncStatus()
        saved.syncing = false
        saved.progress = nil
        saved.connected = Keychain.get("token") != nil
        status = saved
    }

    func update(_ change: (inout SyncStatus) -> Void) {
        var next = status
        change(&next)
        guard next != status else { return }
        status = next
        if let data = try? JSONEncoder().encode(next) { UserDefaults.standard.set(data, forKey: Self.key) }
    }

    private static let logTime: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "dd.MM HH:mm:ss"
        return f
    }()

    func log(_ line: String) {
        update { status in
            status.log.append("\(Self.logTime.string(from: Date())) \(line)")
            if status.log.count > 60 { status.log.removeFirst(status.log.count - 60) }
        }
    }

    /// `{ connected, syncing, progress, lastSyncAt, …, log, version }` with ISO dates.
    func json() -> String {
        struct Out: Encodable {
            let status: SyncStatus
            let version: String
            func encode(to encoder: Encoder) throws {
                try status.encode(to: encoder)
                var c = encoder.container(keyedBy: Key.self)
                try c.encode(version, forKey: .version)
            }
            enum Key: String, CodingKey { case version }
        }
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let data = (try? encoder.encode(Out(status: status, version: AppConfig.version))) ?? Data("{}".utf8)
        return String(decoding: data, as: UTF8.self)
    }
}
