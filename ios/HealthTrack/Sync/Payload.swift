import Foundation
import UIKit

/// `healthtrack.app.v1` — parsed by supabase/functions/_shared/app-sync.ts.
/// Encoded with snake_case keys; nil fields are left out.
struct AppPayload: Encodable {
    let format = "healthtrack.app.v1"
    let app: AppInfo
    let range: DayRange
    var daily: [DailyRow] = []
    var samples: [SampleRow] = []
    var sleep: [SleepRow] = []
    var workouts: [WorkoutRow] = []
    var food: [FoodRow] = []
    var rings: [RingRow] = []
    var profile: ProfileRow?
}

struct AppInfo: Encodable {
    let version: String
    let device: String
    let os: String

    @MainActor static var current: AppInfo {
        AppInfo(version: AppConfig.version, device: UIDevice.current.model, os: UIDevice.current.systemVersion)
    }
}

struct DayRange: Encodable {
    let from: String
    let to: String
}

struct DailyRow: Encodable {
    let metric: String
    let date: String
    let value: Double
    var min: Double?
    var max: Double?
    var samples: Int?
    var source: String? = "HealthKit"
}

struct SampleRow: Encodable {
    let metric: String
    let start: String
    let end: String
    let value: Double
    let source: String
}

struct SleepRow: Encodable {
    let start: String
    let end: String
    let stage: String
    let source: String
}

struct WorkoutRow: Encodable {
    let startAt: String
    let endAt: String
    let localStart: String
    let tzOffsetMin: Int
    let sourceName: String
    let externalId: String
    let activityType: String
    var name: String?
    var durationMin: Double?
    var distanceKm: Double?
    var activeKcal: Double?
    var avgHr: Double?
    var minHr: Double?
    var maxHr: Double?
    var avgMets: Double?
    var elevationM: Double?
    var indoor: Bool?
    var metadata: [String: MetaValue] = [:]
}

struct FoodRow: Encodable {
    let source: String
    let externalId: String
    let date: String
    let eatenAt: String
    var meal: String?
    var foodName: String?
    var kcal: Double?
    var proteinG: Double?
    var fatG: Double?
    var carbsG: Double?
    var fiberG: Double?
    var sugarG: Double?
    var saturatedFatG: Double?
    var sodiumMg: Double?
    var cholesterolMg: Double?
}

struct RingRow: Encodable {
    let date: String
    var moveKcal: Double?
    var moveGoal: Double?
    var exerciseMin: Double?
    var exerciseGoal: Double?
    var standHours: Double?
    var standGoal: Double?
}

struct ProfileRow: Encodable {
    var birthDate: String?
    var sex: String?
    var heightCm: Double?
}

enum MetaValue: Encodable {
    case bool(Bool)
    case number(Double)
    case string(String)

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .bool(let v): try c.encode(v)
        case .number(let v): try c.encode(v)
        case .string(let v): try c.encode(v)
        }
    }
}

struct ServerReply: Decodable {
    let ok: Bool?
    let message: String?
    let error: String?
    /// Early signs of illness or poor recovery in this morning's data.
    let alert: Notifier.Alert?
}
