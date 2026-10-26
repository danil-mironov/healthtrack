import HealthKit
import UIKit

enum SyncError: LocalizedError {
    case server(String)
    case locked

    var errorDescription: String? {
        switch self {
        case .server(let message): message
        case .locked: "Данные «Здоровья» недоступны, пока iPhone заблокирован — синхронизация продолжится после разблокировки"
        }
    }
}

/// Reads Apple Health and sends it to the ingest Edge Function.
///
/// Every sync re-sends a window of complete local days, so repeated or overlapping syncs change
/// nothing on the server: the regular one covers the last days (late watch data, edits in
/// FatSecret), `history` walks the whole store in 30-day chunks.
actor SyncEngine {
    static let shared = SyncEngine()

    enum Mode {
        case recent(days: Int)
        case history

        var label: String {
            switch self {
            case .recent(let days): "последние \(days) дн."
            case .history: "вся история"
            }
        }
    }

    enum Reason {
        case connect, manual, foreground, health, unlock, refresh, strong
    }

    private let store = HKHealthStore()
    private var running = false
    private var runningSince: Date?
    /// A request made while another sync runs: it starts right after, nothing is lost.
    private var pending: Mode?
    private var observing = false
    private var lastRecentSync: Date?
    private var sourceCache: [HKSampleType: Set<HKSource>] = [:]

    private nonisolated static let calendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = .current
        return c
    }()

    // MARK: - Setup

    func requestAuthorization() async throws {
        var share: Set<HKSampleType> = []
        #if DEBUG
        share = DebugTools.writeTypes
        #endif
        try await store.requestAuthorization(toShare: share, read: HealthCatalog.readTypes)
        UserDefaults.standard.set(true, forKey: "healthAuthorizationRequested")
    }

    /// Wakes the app when Health gets new data (at most hourly, decided by iOS).
    func startObserving() async {
        guard !observing, HKHealthStore.isHealthDataAvailable(), Keychain.get("token") != nil,
              UserDefaults.standard.bool(forKey: "healthAuthorizationRequested") else { return }
        observing = true
        // The overnight metrics arrive in the morning: they decide the morning alert.
        let triggers: [HKSampleType] = [
            HKQuantityType(.stepCount), HKQuantityType(.activeEnergyBurned), HKQuantityType(.heartRate),
            HKQuantityType(.bodyMass), HKQuantityType(.dietaryEnergyConsumed), HKCategoryType(.sleepAnalysis),
            HKObjectType.workoutType(), HKQuantityType(.heartRateVariabilitySDNN), HKQuantityType(.restingHeartRate),
            HKQuantityType(.respiratoryRate), HKQuantityType(.appleSleepingWristTemperature),
        ]
        for type in triggers {
            let query = HKObserverQuery(sampleType: type, predicate: nil) { _, completion, error in
                guard error == nil else {
                    completion()
                    return
                }
                Task {
                    await SyncEngine.shared.sync(.recent(days: 2), reason: .health)
                    completion()
                }
            }
            store.execute(query)
            try? await store.enableBackgroundDelivery(for: type, frequency: .hourly)
        }
    }

    func disconnect() async {
        try? await store.disableAllBackgroundDelivery()
        lastRecentSync = nil
    }

    // MARK: - Sync

    /// Where an interrupted history upload continues (the app was closed or the phone locked).
    private static let historyCursorKey = "historyCursor"

    nonisolated static var historyInterrupted: Bool {
        UserDefaults.standard.object(forKey: historyCursorKey) != nil
    }

    @discardableResult
    func sync(_ mode: Mode, reason: Reason) async -> Bool {
        guard HKHealthStore.isHealthDataAvailable(), let token = Keychain.get("token"), let ingest = AppConfig.ingestURL,
              UserDefaults.standard.bool(forKey: "healthAuthorizationRequested") else { return false }
        if running {
            if let since = runningSince, Date().timeIntervalSince(since) > 15 * 60 {
                // HealthKit or the network never answered: do not block syncs forever.
                await log("предыдущая синхронизация не завершилась за 15 мин — запускаю заново")
                running = false
            } else {
                if [.manual, .connect, .strong].contains(reason) {
                    if case .history = mode { pending = .history } else if pending == nil { pending = mode }
                    await log("в очереди: \(mode.label)")
                }
                return false
            }
        }
        // Several observers fire together and the app is foregrounded often: one sync is enough.
        if case .recent = mode, [.health, .unlock, .foreground, .refresh].contains(reason),
           let last = lastRecentSync, Date().timeIntervalSince(last) < 600 {
            return true
        }
        // Claim the engine before the first await: the actor lets other calls in while we wait.
        running = true
        runningSince = Date()
        guard await MainActor.run(body: { UIApplication.shared.isProtectedDataAvailable }) else {
            running = false
            runningSince = nil
            return false
        }
        let task = await MainActor.run { UIApplication.shared.beginBackgroundTask(withName: "HealthTrack sync") }
        await setStatus {
            $0.syncing = true
            $0.progress = "Синхронизация…"
        }
        await log("старт: \(mode.label)")
        defer {
            running = false
            runningSince = nil
            Task { @MainActor in UIApplication.shared.endBackgroundTask(task) }
            if let next = pending {
                pending = nil
                Task { await SyncEngine.shared.sync(next, reason: .manual) }
            }
        }

        do {
            sourceCache = [:]
            let today = Self.calendar.startOfDay(for: Date())
            let message: String
            switch mode {
            case .recent(let days):
                let from = Self.calendar.date(byAdding: .day, value: -(max(days, 1) - 1), to: today)!
                message = try await syncRange(from: from, to: today, token: token, ingest: ingest)
                lastRecentSync = Date()
            case .history:
                message = try await syncHistory(until: today, token: token, ingest: ingest)
            }
            await setStatus {
                $0.syncing = false
                $0.progress = nil
                $0.lastSyncAt = Date()
                $0.lastMessage = message
                $0.lastError = nil
            }
            await log("готово: \(message)")
            return true
        } catch {
            let text = Self.describe(error)
            await setStatus {
                $0.syncing = false
                $0.progress = nil
                $0.lastError = text
            }
            await log("ошибка: \(text)")
            return false
        }
    }

    /// The whole store in 30-day chunks. The screen stays on meanwhile; if the app is closed or
    /// the phone locks, the next launch continues from the chunk that was not sent yet.
    private func syncHistory(until today: Date, token: String, ingest: URL) async throws -> String {
        let first = Self.calendar.startOfDay(for: try await earliestDate() ?? today)
        let saved = UserDefaults.standard.object(forKey: Self.historyCursorKey) as? Date
        var chunk = max(saved ?? first, first)
        if saved != nil { await log("продолжаю историю с \(Self.dayKey(chunk))") }
        await MainActor.run { UIApplication.shared.isIdleTimerDisabled = true }
        defer { Task { @MainActor in UIApplication.shared.isIdleTimerDisabled = false } }
        var days = 0
        while chunk <= today {
            let end = min(Self.calendar.date(byAdding: .day, value: 29, to: chunk)!, today)
            let label = "История: \(Self.dayKey(chunk)) — \(Self.dayKey(end))"
            await setStatus { $0.progress = label }
            let started = Date()
            UserDefaults.standard.set(chunk, forKey: Self.historyCursorKey)
            let reply = try await syncRange(from: chunk, to: end, token: token, ingest: ingest)
            days += (Self.calendar.dateComponents([.day], from: chunk, to: end).day ?? 0) + 1
            await log("\(Self.dayKey(chunk))…\(Self.dayKey(end)) за \(Int(Date().timeIntervalSince(started))) с: \(reply)")
            chunk = Self.calendar.date(byAdding: .day, value: 1, to: end)!
            UserDefaults.standard.set(chunk, forKey: Self.historyCursorKey)
        }
        UserDefaults.standard.removeObject(forKey: Self.historyCursorKey)
        lastRecentSync = Date()
        await setStatus { $0.historySyncedAt = Date() }
        return "История загружена с \(Self.dayKey(first)) (\(days) дн.)"
    }

    private func syncRange(from: Date, to: Date, token: String, ingest: URL) async throws -> String {
        let end = Self.calendar.date(byAdding: .day, value: 1, to: to)!
        let window = HKQuery.predicateForSamples(withStart: from, end: end, options: [])
        var payload = AppPayload(app: await AppInfo.current, range: DayRange(from: Self.dayKey(from), to: Self.dayKey(to)))

        for spec in HealthCatalog.metrics {
            try await tolerant(spec.key) {
                guard let filter = try await sourceFilter(spec.type, accepts: { SourcePolicy.accepts($0, metric: spec) }) else { return }
                let predicate = filter.and(window)
                switch spec.day {
                case .sum:
                    payload.daily += try await daily(spec, predicate, from, end, options: .cumulativeSum)
                case .average:
                    payload.daily += try await daily(spec, predicate, from, end, options: [.discreteAverage, .discreteMin, .discreteMax])
                case .heartRate:
                    payload.daily += try await heartRate(spec, predicate, from, end)
                case .readings:
                    payload.samples += try await readings(spec, predicate)
                }
            }
        }
        try await tolerant("mindful") { payload.daily += try await mindfulMinutes(window) }
        // From noon of the day before, so the first night of the window is complete.
        try await tolerant("sleep") { payload.sleep = try await sleep(from: Self.calendar.date(byAdding: .hour, value: -12, to: from)!, to: end) }
        try await tolerant("workouts") { payload.workouts = try await workouts(from, end) }
        try await tolerant("food") { payload.food = try await foodDiary(from, end) }
        try await tolerant("rings") { payload.rings = try await rings(from, to) }
        // Rings before the watch have no stand goal and zero hours: not a measurement.
        payload.daily += payload.rings.compactMap { ring in
            guard let hours = ring.standHours, hours > 0 || (ring.standGoal ?? 0) > 0 else { return nil }
            return DailyRow(metric: "stand_hours", date: ring.date, value: hours, source: "Activity")
        }
        payload.profile = try? await profile()
        return try await upload(payload, token: token, ingest: ingest)
    }

    /// A type the user did not allow, or that this iPhone does not support, is skipped;
    /// a locked Health database stops the whole sync (nothing can be read).
    private func tolerant(_ what: String, _ body: () async throws -> Void) async throws {
        do {
            try await body()
        } catch let error as HKError where error.code == .errorDatabaseInaccessible {
            throw error
        } catch let error as HKError {
            await log("пропущено \(what): \(error.localizedDescription)")
        }
    }

    // MARK: - Metrics

    private struct SourceFilter {
        let predicate: NSPredicate?
        func and(_ other: NSPredicate) -> NSPredicate {
            predicate.map { NSCompoundPredicate(andPredicateWithSubpredicates: [other, $0]) } ?? other
        }
    }

    /// nil: no allowed source has data of this type.
    private func sourceFilter(_ type: HKSampleType, accepts: (HKSource) -> Bool) async throws -> SourceFilter? {
        let all: Set<HKSource>
        if let cached = sourceCache[type] {
            all = cached
        } else {
            all = try await store.sources(for: type)
            sourceCache[type] = all
        }
        let allowed = all.filter(accepts)
        if allowed.isEmpty { return nil }
        return SourceFilter(predicate: allowed.count == all.count ? nil : HKQuery.predicateForObjects(from: allowed))
    }

    private func daily(_ spec: MetricSpec, _ predicate: NSPredicate, _ from: Date, _ end: Date, options: HKStatisticsOptions) async throws -> [DailyRow] {
        guard let collection = try await store.statisticsCollection(spec.type, predicate: predicate, options: options, anchor: from, interval: DateComponents(day: 1)) else { return [] }
        var rows: [DailyRow] = []
        let value = { (q: HKQuantity?) in q.map { $0.doubleValue(for: spec.unit) * spec.scale } }
        collection.enumerateStatistics(from: from, to: end.addingTimeInterval(-1)) { stats, _ in
            let date = Self.dayKey(stats.startDate)
            if options.contains(.cumulativeSum) {
                if let sum = value(stats.sumQuantity()) { rows.append(DailyRow(metric: spec.key, date: date, value: sum)) }
            } else if let avg = value(stats.averageQuantity()) {
                rows.append(DailyRow(metric: spec.key, date: date, value: avg, min: value(stats.minimumQuantity()), max: value(stats.maximumQuantity())))
            }
        }
        return rows
    }

    private func heartRate(_ spec: MetricSpec, _ predicate: NSPredicate, _ from: Date, _ end: Date) async throws -> [DailyRow] {
        let options: HKStatisticsOptions = [.discreteAverage, .discreteMin, .discreteMax]
        guard let collection = try await store.statisticsCollection(spec.type, predicate: predicate, options: options, anchor: from, interval: DateComponents(minute: 10)) else { return [] }
        var days: [String: (sum: Double, count: Int, min: Double, max: Double)] = [:]
        collection.enumerateStatistics(from: from, to: end.addingTimeInterval(-1)) { stats, _ in
            guard let avg = stats.averageQuantity()?.doubleValue(for: spec.unit) else { return }
            let key = Self.dayKey(stats.startDate)
            var day = days[key] ?? (0, 0, .infinity, -.infinity)
            day.sum += avg
            day.count += 1
            day.min = Swift.min(day.min, stats.minimumQuantity()?.doubleValue(for: spec.unit) ?? avg)
            day.max = Swift.max(day.max, stats.maximumQuantity()?.doubleValue(for: spec.unit) ?? avg)
            days[key] = day
        }
        return days.sorted { $0.key < $1.key }.map { date, d in
            DailyRow(metric: spec.key, date: date, value: d.sum / Double(d.count), min: d.min, max: d.max, samples: d.count)
        }
    }

    private func readings(_ spec: MetricSpec, _ predicate: NSPredicate) async throws -> [SampleRow] {
        try await store.samples(spec.type, predicate: predicate).compactMap { sample in
            guard let s = sample as? HKQuantitySample else { return nil }
            return SampleRow(
                metric: spec.key,
                start: Self.iso(s.startDate),
                end: Self.iso(s.endDate),
                value: s.quantity.doubleValue(for: spec.unit) * spec.scale,
                source: s.sourceRevision.source.name
            )
        }
    }

    private func mindfulMinutes(_ window: NSPredicate) async throws -> [DailyRow] {
        let type = HKCategoryType(.mindfulSession)
        guard let filter = try await sourceFilter(type, accepts: SourcePolicy.acceptsCategory) else { return [] }
        var minutes: [String: Double] = [:]
        for sample in try await store.samples(type, predicate: filter.and(window)) {
            minutes[Self.dayKey(sample.startDate), default: 0] += sample.endDate.timeIntervalSince(sample.startDate) / 60
        }
        return minutes.map { DailyRow(metric: "mindful_min", date: $0.key, value: $0.value) }
    }

    // MARK: - Sleep, workouts, food, rings

    private static let stages = ["in_bed", "unspecified", "awake", "core", "deep", "rem"]

    private func sleep(from: Date, to: Date) async throws -> [SleepRow] {
        let type = HKCategoryType(.sleepAnalysis)
        guard let filter = try await sourceFilter(type, accepts: SourcePolicy.acceptsCategory) else { return [] }
        let window = HKQuery.predicateForSamples(withStart: from, end: to, options: [])
        return try await store.samples(type, predicate: filter.and(window)).compactMap { sample in
            guard let s = sample as? HKCategorySample, Self.stages.indices.contains(s.value) else { return nil }
            return SleepRow(start: Self.iso(s.startDate), end: Self.iso(s.endDate), stage: Self.stages[s.value], source: s.sourceRevision.source.name)
        }
    }

    private static let distanceTypes: [HKQuantityTypeIdentifier] = [
        .distanceWalkingRunning, .distanceCycling, .distanceSwimming, .distanceDownhillSnowSports, .distanceWheelchair,
    ]

    private func workouts(_ from: Date, _ end: Date) async throws -> [WorkoutRow] {
        let window = HKQuery.predicateForSamples(withStart: from, end: end, options: .strictStartDate)
        var rows: [WorkoutRow] = []
        for case let w as HKWorkout in try await store.samples(.workoutType(), predicate: window) {
            let source = w.sourceRevision.source
            let app = SourcePolicy.app(source)
            if app == .fatSecret { continue }
            // Strong only knows exercises and sets: calories and pulse come from the watch.
            let strong = app == .strong
            let meta = w.metadata ?? [:]
            let zone = (meta[HKMetadataKeyTimeZone] as? String).flatMap(TimeZone.init(identifier:)) ?? .current
            var extra: [String: MetaValue] = ["hk_uuid": .string(w.uuid.uuidString)]

            var energy = strong ? nil : w.statistics(for: HKQuantityType(.activeEnergyBurned))?.sumQuantity()?.doubleValue(for: .kilocalorie())
            var pulse = strong ? nil : Self.pulse(w.statistics(for: HKQuantityType(.heartRate)))
            if energy == nil, let measured = try await watchEnergy(from: w.startDate, to: w.endDate) {
                energy = measured
                extra["kcal_derived"] = .bool(true)
            }
            if pulse == nil, let measured = try await watchPulse(from: w.startDate, to: w.endDate) {
                pulse = measured
                extra["hr_derived"] = .bool(true)
            }
            let distance = Self.distanceTypes.lazy
                .compactMap { w.statistics(for: HKQuantityType($0))?.sumQuantity()?.doubleValue(for: .meterUnit(with: .kilo)) }
                .first
            if let t = (meta[HKMetadataKeyWeatherTemperature] as? HKQuantity)?.doubleValue(for: .degreeCelsius()) { extra["temperature_c"] = .number(t) }
            if let h = (meta[HKMetadataKeyWeatherHumidity] as? HKQuantity)?.doubleValue(for: .percent()) { extra["humidity_pct"] = .number(h * 100) }
            if let sync = meta[HKMetadataKeySyncIdentifier] as? String { extra["sync_id"] = .string(sync) }

            var row = WorkoutRow(
                startAt: Self.iso(w.startDate, zone),
                endAt: Self.iso(w.endDate, zone),
                localStart: Self.localTime(w.startDate, zone),
                tzOffsetMin: zone.secondsFromGMT(for: w.startDate) / 60,
                sourceName: source.name,
                externalId: "hk:\(w.uuid.uuidString)",
                activityType: WorkoutActivityNames.name(w.workoutActivityType.rawValue)
            )
            row.name = meta[HKMetadataKeyWorkoutBrandName] as? String
            row.durationMin = w.duration / 60
            row.distanceKm = distance
            row.activeKcal = energy
            row.avgHr = pulse?.avg
            row.minHr = pulse?.min
            row.maxHr = pulse?.max
            row.avgMets = (meta[HKMetadataKeyAverageMETs] as? HKQuantity)?
                .doubleValue(for: HKUnit.kilocalorie().unitDivided(by: HKUnit.gramUnit(with: .kilo).unitMultiplied(by: .hour())))
            row.elevationM = (meta[HKMetadataKeyElevationAscended] as? HKQuantity)?.doubleValue(for: .meter())
            row.indoor = (meta[HKMetadataKeyIndoorWorkout] as? NSNumber)?.boolValue
            row.metadata = extra
            rows.append(row)
        }
        return rows
    }

    private static func pulse(_ stats: HKStatistics?) -> (avg: Double, min: Double?, max: Double?)? {
        let bpm = HKUnit.count().unitDivided(by: .minute())
        guard let avg = stats?.averageQuantity()?.doubleValue(for: bpm) else { return nil }
        return (avg, stats?.minimumQuantity()?.doubleValue(for: bpm), stats?.maximumQuantity()?.doubleValue(for: bpm))
    }

    /// Active energy the watch and phone measured during [from, to]; nil when they recorded less
    /// than half of the session (not worn), which would understate it.
    private func watchEnergy(from: Date, to: Date) async throws -> Double? {
        let spec = HealthCatalog.activeEnergy
        guard to.timeIntervalSince(from) >= 60,
              let filter = try await sourceFilter(spec.type, accepts: { SourcePolicy.accepts($0, metric: spec) }) else { return nil }
        let window = HKQuery.predicateForSamples(withStart: from, end: to, options: [])
        guard let collection = try await store.statisticsCollection(
            spec.type, predicate: filter.and(window), options: .cumulativeSum, anchor: from, interval: DateComponents(minute: 1)
        ) else { return nil }
        var total = 0.0
        var minutes = 0
        var covered = 0
        collection.enumerateStatistics(from: from, to: to) { stats, _ in
            minutes += 1
            if let q = stats.sumQuantity() {
                total += q.doubleValue(for: .kilocalorie())
                covered += 1
            }
        }
        guard minutes > 0, Double(covered) / Double(minutes) >= 0.5, total > 0 else { return nil }
        return total
    }

    private func watchPulse(from: Date, to: Date) async throws -> (avg: Double, min: Double?, max: Double?)? {
        let bpm = HKUnit.count().unitDivided(by: .minute())
        let window = HKQuery.predicateForSamples(withStart: from, end: to, options: [])
        let values = try await store.samples(HKQuantityType(.heartRate), predicate: window)
            .compactMap { ($0 as? HKQuantitySample)?.quantity.doubleValue(for: bpm) }
        guard values.count >= 5 else { return nil }
        return (values.reduce(0, +) / Double(values.count), values.min(), values.max())
    }

    private static let mealKeys = ["Еда", "Прием пищи", "Приём пищи", "Meal", "meal", "HKFoodMeal", "MealType"]

    private func foodDiary(_ from: Date, _ end: Date) async throws -> [FoodRow] {
        let window = HKQuery.predicateForSamples(withStart: from, end: end, options: .strictStartDate)
        return try await store.samples(HKCorrelationType(.food), predicate: window).compactMap { sample in
            guard let c = sample as? HKCorrelation, SourcePolicy.acceptsFood(c.sourceRevision.source) else { return nil }
            let meta = c.metadata ?? [:]
            let inner = c.objects.compactMap(\.metadata).first ?? [:]
            func text(_ key: String) -> String? { (meta[key] ?? inner[key]) as? String }
            var amounts: [String: Double] = [:]
            for case let s as HKQuantitySample in c.objects {
                guard let nutrient = HealthCatalog.nutrients[HKQuantityTypeIdentifier(rawValue: s.quantityType.identifier)] else { continue }
                amounts[nutrient.field, default: 0] += s.quantity.doubleValue(for: nutrient.unit)
            }
            var row = FoodRow(
                source: c.sourceRevision.source.name.lowercased(),
                // the export keys food by HKExternalUUID too, so both imports update the same rows
                externalId: text(HKMetadataKeyExternalUUID) ?? text(HKMetadataKeySyncIdentifier) ?? c.uuid.uuidString,
                date: Self.dayKey(c.startDate),
                eatenAt: Self.iso(c.startDate)
            )
            row.meal = Self.mealKeys.lazy.compactMap(text).first
            row.foodName = text(HKMetadataKeyFoodType)
            row.kcal = amounts["kcal"]
            row.proteinG = amounts["protein_g"]
            row.fatG = amounts["fat_g"]
            row.carbsG = amounts["carbs_g"]
            row.fiberG = amounts["fiber_g"]
            row.sugarG = amounts["sugar_g"]
            row.saturatedFatG = amounts["saturated_fat_g"]
            row.sodiumMg = amounts["sodium_mg"]
            row.cholesterolMg = amounts["cholesterol_mg"]
            return row
        }
    }

    private func rings(_ from: Date, _ to: Date) async throws -> [RingRow] {
        var start = Self.calendar.dateComponents([.year, .month, .day], from: from)
        var end = Self.calendar.dateComponents([.year, .month, .day], from: to)
        start.calendar = Self.calendar
        end.calendar = Self.calendar
        let predicate = HKQuery.predicate(forActivitySummariesBetweenStart: start, end: end)
        return try await store.activitySummaries(predicate).compactMap { s in
            guard let date = Self.calendar.date(from: s.dateComponents(for: Self.calendar)) else { return nil }
            var row = RingRow(date: Self.dayKey(date))
            row.moveKcal = s.activeEnergyBurned.doubleValue(for: .kilocalorie())
            row.moveGoal = s.activeEnergyBurnedGoal.doubleValue(for: .kilocalorie())
            row.exerciseMin = s.appleExerciseTime.doubleValue(for: .minute())
            row.exerciseGoal = s.exerciseTimeGoal?.doubleValue(for: .minute())
            row.standHours = s.appleStandHours.doubleValue(for: .count())
            row.standGoal = s.standHoursGoal?.doubleValue(for: .count())
            return row
        }
    }

    private func profile() async throws -> ProfileRow {
        var p = ProfileRow()
        if let dob = try? store.dateOfBirthComponents(), let date = Self.calendar.date(from: dob) { p.birthDate = Self.dayKey(date) }
        switch (try? store.biologicalSex())?.biologicalSex {
        case .male: p.sex = "male"
        case .female: p.sex = "female"
        default: break
        }
        let latest = try await store.samples(HKQuantityType(.height), predicate: nil, limit: 1, ascending: false).first as? HKQuantitySample
        p.heightCm = latest?.quantity.doubleValue(for: .meterUnit(with: .centi))
        return p
    }

    private func earliestDate() async throws -> Date? {
        let types: [HKSampleType] = [
            HKQuantityType(.stepCount), HKQuantityType(.heartRate), HKQuantityType(.bodyMass), HKCategoryType(.sleepAnalysis),
            HKObjectType.workoutType(),
        ]
        var earliest: Date?
        for type in types {
            if let first = try await store.samples(type, predicate: nil, limit: 1).first?.startDate {
                earliest = min(earliest ?? first, first)
            }
        }
        return earliest
    }

    // MARK: - Upload

    private func upload(_ payload: AppPayload, token: String, ingest: URL) async throws -> String {
        var request = URLRequest(url: ingest, timeoutInterval: 90)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("ios/\(AppConfig.version)", forHTTPHeaderField: "X-HealthTrack-Client")
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        request.httpBody = try encoder.encode(payload)
        let (data, response) = try await URLSession.shared.data(for: request)
        let reply = try? JSONDecoder().decode(ServerReply.self, from: data)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code), reply?.ok != false else {
            throw SyncError.server(reply?.message ?? reply?.error ?? "Сервер ответил \(code)")
        }
        if let alert = reply?.alert {
            await log("сигнал организма: \(alert.title)")
            await Notifier.post(alert)
        }
        return reply?.message ?? "Готово"
    }

    // MARK: - Helpers

    private func setStatus(_ change: @escaping @Sendable (inout SyncStatus) -> Void) async {
        await MainActor.run { StatusStore.shared.update(change) }
    }

    /// A line in the sync log shown on the Sources page.
    private func log(_ line: String) async {
        print("HealthTrack:", line)
        await MainActor.run { StatusStore.shared.log(line) }
    }

    private nonisolated static let dayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.calendar = calendar
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = .current
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    nonisolated static func dayKey(_ date: Date) -> String { dayFormatter.string(from: date) }

    /// "2026-10-25T08:01:00+03:00" — the offset tells the server the local day.
    nonisolated static func iso(_ date: Date, _ zone: TimeZone = .current) -> String {
        let f = ISO8601DateFormatter()
        f.timeZone = zone
        f.formatOptions = [.withInternetDateTime]
        return f.string(from: date)
    }

    /// "2026-10-25 17:26:51" — Strong's CSV uses the same wall-clock time, so both copies merge.
    nonisolated static func localTime(_ date: Date, _ zone: TimeZone) -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = zone
        f.dateFormat = "yyyy-MM-dd HH:mm:ss"
        return f.string(from: date)
    }

    nonisolated static func describe(_ error: Error) -> String {
        if let error = error as? SyncError { return error.localizedDescription }
        if let error = error as? HKError, error.code == .errorDatabaseInaccessible { return SyncError.locked.localizedDescription }
        if error is URLError { return "Нет соединения с сервером HealthTrack" }
        return error.localizedDescription
    }
}
