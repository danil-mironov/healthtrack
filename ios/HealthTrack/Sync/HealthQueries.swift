import HealthKit

/// async wrappers for the classic HealthKit queries.
extension HKHealthStore {
    func sources(for type: HKSampleType) async throws -> Set<HKSource> {
        try await withCheckedThrowingContinuation { continuation in
            execute(HKSourceQuery(sampleType: type, samplePredicate: nil) { _, sources, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: sources ?? []) }
            })
        }
    }

    /// nil when there is no data for the predicate.
    func statisticsCollection(
        _ type: HKQuantityType,
        predicate: NSPredicate?,
        options: HKStatisticsOptions,
        anchor: Date,
        interval: DateComponents
    ) async throws -> HKStatisticsCollection? {
        try await withCheckedThrowingContinuation { continuation in
            let query = HKStatisticsCollectionQuery(
                quantityType: type,
                quantitySamplePredicate: predicate,
                options: options,
                anchorDate: anchor,
                intervalComponents: interval
            )
            query.initialResultsHandler = { _, collection, error in
                if let collection {
                    continuation.resume(returning: collection)
                } else if let error = error as? HKError, error.code == .errorNoData {
                    continuation.resume(returning: nil)
                } else {
                    continuation.resume(throwing: error ?? HKError(.errorNoData))
                }
            }
            execute(query)
        }
    }

    func samples(
        _ type: HKSampleType,
        predicate: NSPredicate?,
        limit: Int = HKObjectQueryNoLimit,
        ascending: Bool = true
    ) async throws -> [HKSample] {
        try await withCheckedThrowingContinuation { continuation in
            let sort = [NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: ascending)]
            execute(HKSampleQuery(sampleType: type, predicate: predicate, limit: limit, sortDescriptors: sort) { _, samples, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: samples ?? []) }
            })
        }
    }

    func activitySummaries(_ predicate: NSPredicate) async throws -> [HKActivitySummary] {
        try await withCheckedThrowingContinuation { continuation in
            execute(HKActivitySummaryQuery(predicate: predicate) { _, summaries, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: summaries ?? []) }
            })
        }
    }
}
