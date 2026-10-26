#if DEBUG
import HealthKit

/// Simulator helpers, debug builds only. Launch arguments:
///   -HTWebURL http://localhost:5173         web app to load
///   -HTDebugToken ht_… -HTDebugIngest URL   connect without the web app
///   -HTDebugSeed YES                        write a few days of demo data to Health
///   -HTDebugSync YES                        ask for access and sync on launch
enum DebugTools {
    static let writeTypes: Set<HKSampleType> = [
        HKQuantityType(.stepCount), HKQuantityType(.activeEnergyBurned), HKQuantityType(.heartRate),
        HKQuantityType(.bodyMass), HKQuantityType(.dietaryEnergyConsumed), HKQuantityType(.dietaryProtein),
        HKCategoryType(.sleepAnalysis), HKObjectType.workoutType(),
    ]

    static func applyLaunchArguments() {
        let defaults = UserDefaults.standard
        if let token = defaults.string(forKey: "HTDebugToken") {
            Keychain.set(token, for: "token")
            Task { @MainActor in StatusStore.shared.update { $0.connected = true } }
        }
        if let ingest = defaults.string(forKey: "HTDebugIngest") { AppConfig.setIngestURL(URL(string: ingest)) }
    }

    /// Runs once the window is on screen: the Health permission sheet needs one to appear.
    static func afterLaunch() async {
        let defaults = UserDefaults.standard
        guard defaults.bool(forKey: "HTDebugSync") || defaults.bool(forKey: "HTDebugSeed") else { return }
        do {
            try await SyncEngine.shared.requestAuthorization()
            if defaults.bool(forKey: "HTDebugSeed") { try await seed() }
        } catch {
            print("HealthTrack debug:", error)
        }
        await SyncEngine.shared.startObserving()
        if defaults.bool(forKey: "HTDebugSync") { await SyncEngine.shared.sync(.recent(days: 7), reason: .manual) }
    }

    /// Three days of plausible data: steps, energy, pulse, a night of sleep, a weigh-in, a meal, a workout.
    static func seed() async throws {
        let store = HKHealthStore()
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: Date())
        var samples: [HKObject] = []
        let bpm = HKUnit.count().unitDivided(by: .minute())
        for back in 0..<3 {
            let day = calendar.date(byAdding: .day, value: -back, to: today)!
            for hour in 8..<21 {
                let start = calendar.date(byAdding: .hour, value: hour, to: day)!
                let end = start.addingTimeInterval(3600)
                guard end < Date() else { continue }
                samples.append(HKQuantitySample(type: HKQuantityType(.stepCount), quantity: HKQuantity(unit: .count(), doubleValue: Double(400 + hour * 37)), start: start, end: end))
                samples.append(HKQuantitySample(type: HKQuantityType(.activeEnergyBurned), quantity: HKQuantity(unit: .kilocalorie(), doubleValue: 30), start: start, end: end))
                for minute in stride(from: 0, to: 60, by: 10) {
                    let t = start.addingTimeInterval(Double(minute) * 60)
                    samples.append(HKQuantitySample(type: HKQuantityType(.heartRate), quantity: HKQuantity(unit: bpm, doubleValue: Double(62 + (hour * 7 + minute) % 40)), start: t, end: t))
                }
            }
            let bed = calendar.date(byAdding: .hour, value: -1, to: day)!
            let stages: [(HKCategoryValueSleepAnalysis, Double)] = [(.asleepCore, 3), (.asleepDeep, 1), (.asleepREM, 1.5), (.awake, 0.2), (.asleepCore, 1.8)]
            var t = bed
            for (stage, hours) in stages {
                let next = t.addingTimeInterval(hours * 3600)
                samples.append(HKCategorySample(type: HKCategoryType(.sleepAnalysis), value: stage.rawValue, start: t, end: next))
                t = next
            }
            let weighIn = calendar.date(byAdding: .minute, value: 7 * 60 + 5, to: day)!
            if weighIn < Date() {
                samples.append(HKQuantitySample(type: HKQuantityType(.bodyMass), quantity: HKQuantity(unit: .gramUnit(with: .kilo), doubleValue: 82.4 - Double(back) * 0.1), start: weighIn, end: weighIn))
            }
            let breakfast = calendar.date(byAdding: .hour, value: 8, to: day)!
            if breakfast < Date() {
                let meta: [String: Any] = [HKMetadataKeyFoodType: "Овсянка с бананом", "Еда": "Завтрак", HKMetadataKeyExternalUUID: "demo-\(back)"]
                let items: Set<HKSample> = [
                    HKQuantitySample(type: HKQuantityType(.dietaryEnergyConsumed), quantity: HKQuantity(unit: .kilocalorie(), doubleValue: 350), start: breakfast, end: breakfast, metadata: meta),
                    HKQuantitySample(type: HKQuantityType(.dietaryProtein), quantity: HKQuantity(unit: .gram(), doubleValue: 12), start: breakfast, end: breakfast, metadata: meta),
                ]
                samples.append(HKCorrelation(type: HKCorrelationType(.food), start: breakfast, end: breakfast, objects: items, metadata: meta))
            }
        }
        try await store.save(samples)

        let start = calendar.date(byAdding: .hour, value: -30, to: Date())!
        let builder = HKWorkoutBuilder(healthStore: store, configuration: {
            let c = HKWorkoutConfiguration()
            c.activityType = .traditionalStrengthTraining
            c.locationType = .indoor
            return c
        }(), device: .local())
        try await builder.beginCollection(at: start)
        try await builder.addMetadata([HKMetadataKeyWorkoutBrandName: "Push Day"])
        try await builder.endCollection(at: start.addingTimeInterval(65 * 60))
        _ = try await builder.finishWorkout()
    }
}
#endif
