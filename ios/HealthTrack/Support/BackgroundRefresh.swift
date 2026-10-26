import BackgroundTasks

/// A periodic catch-up in addition to HealthKit background delivery.
enum BackgroundRefresh {
    static let identifier = "io.github.ayopeepee.healthtrack.refresh"

    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { task in
            schedule()
            let work = Task { await SyncEngine.shared.sync(.recent(days: 2), reason: .refresh) }
            task.expirationHandler = { work.cancel() }
            Task {
                let ok = await work.value
                task.setTaskCompleted(success: ok)
            }
        }
    }

    static func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 2 * 3600)
        try? BGTaskScheduler.shared.submit(request)
    }
}
