import UIKit

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        #if DEBUG
        DebugTools.applyLaunchArguments()
        #endif
        BackgroundRefresh.register()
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
}
