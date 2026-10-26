import UIKit
import UserNotifications

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        #if DEBUG
        DebugTools.applyLaunchArguments()
        #endif
        BackgroundRefresh.register()
        UNUserNotificationCenter.current().delegate = self
        // HealthKit observer queries do not survive a relaunch: register them every time,
        // including launches in the background caused by new Health data.
        Task { await SyncEngine.shared.startObserving() }
        // Health data is encrypted while the phone is locked; catch up once it is unlocked.
        NotificationCenter.default.addObserver(
            forName: UIApplication.protectedDataDidBecomeAvailableNotification,
            object: nil,
            queue: .main
        ) { _ in
            Task { await SyncEngine.shared.sync(.recent(days: 2), reason: .unlock) }
        }
        return true
    }

    // MARK: Notifications

    /// Shown even while the app is open.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound])
    }

    /// A tap opens the page the notification is about.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let path = response.notification.request.content.userInfo["path"] as? String
        Task { @MainActor in
            if let path { DeepLink.shared.path = path }
            completionHandler()
        }
    }
}
