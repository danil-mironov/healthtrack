import HealthKit

/// Which data third-party apps may contribute — the same rule as
/// supabase/functions/_shared/source-policy.ts: meals from FatSecret (not its weight), workouts
/// from Strong (not its estimated energy). The server applies it again to what it receives.
enum SourcePolicy {
    enum App {
        case fatSecret
        case strong
    }

    static func app(name: String, bundle: String = "") -> App? {
        let name = name.trimmingCharacters(in: .whitespaces)
        if name.range(of: #"fat\s*secret"#, options: [.regularExpression, .caseInsensitive]) != nil
            || bundle.localizedCaseInsensitiveContains("fatsecret") {
            return .fatSecret
        }
        if name.range(of: #"^strong\b"#, options: [.regularExpression, .caseInsensitive]) != nil { return .strong }
        return nil
    }

    static func app(_ source: HKSource) -> App? { app(name: source.name, bundle: source.bundleIdentifier) }

    static func accepts(_ source: HKSource, metric: MetricSpec) -> Bool {
        switch app(source) {
        case nil: true
        case .fatSecret: metric.nutrition
        case .strong: false
        }
    }

    /// Sleep, mindfulness: only regular sources.
    static func acceptsCategory(_ source: HKSource) -> Bool { app(source) == nil }

    static func acceptsFood(_ source: HKSource) -> Bool { app(source) != .strong }
}
