import UIKit
import UserNotifications

/// Morning notifications about early signs of illness or poor recovery. The server decides
/// (supabase/functions/_shared/early-warning.ts) and sends `alert` with the sync reply.
enum Notifier {
    struct Alert: Decodable, Sendable {
        let date: String
        let kind: String?
        let title: String
        let body: String
    }

    private static let notifiedDatesKey = "alertDates"
    private static let lastAlertKey = "lastAlertAt"
    /// Where a tap on the notification opens the web app.
    static let signalsPath = "/heart#signals"

    /// "authorized" | "denied" | "notDetermined", as the web app shows it.
    static func status() async -> String {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: "authorized"
        case .denied: "denied"
        default: "notDetermined"
        }
    }

    /// Asks for permission the first time the app is active with Health connected; iOS shows
    /// the prompt only once, later the choice is in Settings.
    static func refresh(ask: Bool) async {
        if ask, Keychain.get("token") != nil, await status() == "notDetermined" {
            _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
        }
        let current = await status()
        await MainActor.run { StatusStore.shared.update { $0.notifications = current } }
    }

    /// From the web app: ask again, or open Settings when notifications were turned off.
    @MainActor static func enable() async {
        if await status() == "denied", let settings = URL(string: UIApplication.openSettingsURLString) {
            await UIApplication.shared.open(settings)
        } else {
            _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
        }
        await refresh(ask: false)
    }

    /// Once per morning and not again within three days, so one cold means one notification.
    static func post(_ alert: Alert) async {
        let defaults = UserDefaults.standard
        var dates = defaults.stringArray(forKey: notifiedDatesKey) ?? []
        guard !dates.contains(alert.date) else { return }
        dates = Array((dates + [alert.date]).suffix(30))
        defaults.set(dates, forKey: notifiedDatesKey)
        if let last = defaults.object(forKey: lastAlertKey) as? Date, Date().timeIntervalSince(last) < 3 * 86_400 { return }
        guard await status() == "authorized" else { return }
        defaults.set(Date(), forKey: lastAlertKey)
        try? await UNUserNotificationCenter.current().add(request(id: "alert-\(alert.date)", title: alert.title, body: alert.body, trigger: morning()))
    }

    /// A sample notification in a few seconds, to check that they arrive.
    static func test() async {
        if await status() == "notDetermined" { await refresh(ask: true) }
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: 3, repeats: false)
        try? await UNUserNotificationCenter.current().add(request(
            id: "test-\(Date().timeIntervalSince1970)",
            title: "Похоже, организм с чем-то борется",
            body: "Так будет выглядеть утреннее предупреждение: пульс в покое +7 уд/мин, частота дыхания +1,8 вдоха/мин к вашей норме.",
            trigger: trigger
        ))
    }

    private static func request(id: String, title: String, body: String, trigger: UNNotificationTrigger?) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.userInfo = ["path": signalsPath]
        return UNNotificationRequest(identifier: id, content: content, trigger: trigger)
    }

    /// Not at night: an alert computed before 07:00 waits until 07:30.
    private static func morning() -> UNNotificationTrigger? {
        let calendar = Calendar.current
        let now = Date()
        guard calendar.component(.hour, from: now) < 7 else { return nil }
        var at = calendar.dateComponents([.year, .month, .day], from: now)
        at.hour = 7
        at.minute = 30
        return UNCalendarNotificationTrigger(dateMatching: at, repeats: false)
    }
}

/// A path the web app should open, e.g. after a tap on a notification.
@MainActor
final class DeepLink: ObservableObject {
    static let shared = DeepLink()
    @Published var path: String?
}
