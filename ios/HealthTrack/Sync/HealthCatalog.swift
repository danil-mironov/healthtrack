import HealthKit

/// How the day value of a metric is computed — mirrors `agg` in supabase/functions/_shared/metrics.ts.
enum DayValue {
    /// HealthKit cumulative sum, de-duplicated across devices by HealthKit.
    case sum
    /// HealthKit average with min and max.
    case average
    /// Average of 10-minute averages, so workouts do not dominate (bucketMinutes in metrics.ts).
    case heartRate
    /// The day value is one reading (first weigh-in, last VO₂ max): samples go to the server.
    case readings
}

struct MetricSpec {
    /// Metric key on the server (metrics.ts).
    let key: String
    let id: HKQuantityTypeIdentifier
    /// The metric's canonical unit on the server.
    let unit: HKUnit
    let day: DayValue
    var scale: Double = 1
    var nutrition = false

    var type: HKQuantityType { HKQuantityType(id) }
}

private extension HKUnit {
    static let bpm = HKUnit.count().unitDivided(by: .minute())
    static let kmPerHour = HKUnit.meterUnit(with: .kilo).unitDivided(by: .hour())
    static let metersPerSecond = HKUnit.meter().unitDivided(by: .second())
    static let vo2 = HKUnit.literUnit(with: .milli).unitDivided(by: HKUnit.gramUnit(with: .kilo).unitMultiplied(by: .minute()))
    static let met = HKUnit.kilocalorie().unitDivided(by: HKUnit.gramUnit(with: .kilo).unitMultiplied(by: .hour()))
    static let glucose = HKUnit.moleUnit(with: .milli, molarMass: HKUnitMolarMassBloodGlucose).unitDivided(by: .liter())
    static let kg = HKUnit.gramUnit(with: .kilo)
    static let km = HKUnit.meterUnit(with: .kilo)
    static let cm = HKUnit.meterUnit(with: .centi)
    static let mg = HKUnit.gramUnit(with: .milli)
}

enum HealthCatalog {
    static let metrics: [MetricSpec] = [
        // Activity
        MetricSpec(key: "steps", id: .stepCount, unit: .count(), day: .sum),
        MetricSpec(key: "distance", id: .distanceWalkingRunning, unit: .km, day: .sum),
        MetricSpec(key: "distance_cycling", id: .distanceCycling, unit: .km, day: .sum),
        MetricSpec(key: "distance_swimming", id: .distanceSwimming, unit: .meter(), day: .sum),
        MetricSpec(key: "active_energy", id: .activeEnergyBurned, unit: .kilocalorie(), day: .sum),
        MetricSpec(key: "basal_energy", id: .basalEnergyBurned, unit: .kilocalorie(), day: .sum),
        MetricSpec(key: "exercise_min", id: .appleExerciseTime, unit: .minute(), day: .sum),
        MetricSpec(key: "stand_min", id: .appleStandTime, unit: .minute(), day: .sum),
        MetricSpec(key: "flights", id: .flightsClimbed, unit: .count(), day: .sum),
        MetricSpec(key: "daylight_min", id: .timeInDaylight, unit: .minute(), day: .sum),
        MetricSpec(key: "physical_effort", id: .physicalEffort, unit: .met, day: .average),
        // Heart
        MetricSpec(key: "heart_rate", id: .heartRate, unit: .bpm, day: .heartRate),
        MetricSpec(key: "resting_hr", id: .restingHeartRate, unit: .bpm, day: .average),
        MetricSpec(key: "walking_hr", id: .walkingHeartRateAverage, unit: .bpm, day: .average),
        MetricSpec(key: "hrv", id: .heartRateVariabilitySDNN, unit: .secondUnit(with: .milli), day: .average),
        MetricSpec(key: "hr_recovery", id: .heartRateRecoveryOneMinute, unit: .bpm, day: .average),
        MetricSpec(key: "vo2max", id: .vo2Max, unit: .vo2, day: .readings),
        MetricSpec(key: "bp_systolic", id: .bloodPressureSystolic, unit: .millimeterOfMercury(), day: .average),
        MetricSpec(key: "bp_diastolic", id: .bloodPressureDiastolic, unit: .millimeterOfMercury(), day: .average),
        // Vitals
        MetricSpec(key: "respiratory_rate", id: .respiratoryRate, unit: .bpm, day: .average),
        MetricSpec(key: "spo2", id: .oxygenSaturation, unit: .percent(), day: .average, scale: 100),
        MetricSpec(key: "wrist_temp", id: .appleSleepingWristTemperature, unit: .degreeCelsius(), day: .average),
        MetricSpec(key: "body_temp", id: .bodyTemperature, unit: .degreeCelsius(), day: .average),
        MetricSpec(key: "blood_glucose", id: .bloodGlucose, unit: .glucose, day: .average),
        // Body
        MetricSpec(key: "weight", id: .bodyMass, unit: .kg, day: .readings),
        MetricSpec(key: "body_fat", id: .bodyFatPercentage, unit: .percent(), day: .readings, scale: 100),
        MetricSpec(key: "lean_mass", id: .leanBodyMass, unit: .kg, day: .readings),
        MetricSpec(key: "bmi", id: .bodyMassIndex, unit: .count(), day: .readings),
        MetricSpec(key: "height", id: .height, unit: .cm, day: .readings),
        MetricSpec(key: "waist", id: .waistCircumference, unit: .cm, day: .readings),
        // Nutrition
        MetricSpec(key: "calories_in", id: .dietaryEnergyConsumed, unit: .kilocalorie(), day: .sum, nutrition: true),
        MetricSpec(key: "protein", id: .dietaryProtein, unit: .gram(), day: .sum, nutrition: true),
        MetricSpec(key: "fat", id: .dietaryFatTotal, unit: .gram(), day: .sum, nutrition: true),
        MetricSpec(key: "carbs", id: .dietaryCarbohydrates, unit: .gram(), day: .sum, nutrition: true),
        MetricSpec(key: "fiber", id: .dietaryFiber, unit: .gram(), day: .sum, nutrition: true),
        MetricSpec(key: "sugar", id: .dietarySugar, unit: .gram(), day: .sum, nutrition: true),
        MetricSpec(key: "saturated_fat", id: .dietaryFatSaturated, unit: .gram(), day: .sum, nutrition: true),
        MetricSpec(key: "sodium", id: .dietarySodium, unit: .mg, day: .sum, nutrition: true),
        MetricSpec(key: "cholesterol", id: .dietaryCholesterol, unit: .mg, day: .sum, nutrition: true),
        MetricSpec(key: "water", id: .dietaryWater, unit: .literUnit(with: .milli), day: .sum, nutrition: true),
        MetricSpec(key: "caffeine", id: .dietaryCaffeine, unit: .mg, day: .sum, nutrition: true),
        MetricSpec(key: "alcohol", id: .numberOfAlcoholicBeverages, unit: .count(), day: .sum, nutrition: true),
        // Mobility
        MetricSpec(key: "walking_speed", id: .walkingSpeed, unit: .kmPerHour, day: .average),
        MetricSpec(key: "step_length", id: .walkingStepLength, unit: .cm, day: .average),
        MetricSpec(key: "walking_asymmetry", id: .walkingAsymmetryPercentage, unit: .percent(), day: .average, scale: 100),
        MetricSpec(key: "double_support", id: .walkingDoubleSupportPercentage, unit: .percent(), day: .average, scale: 100),
        MetricSpec(key: "walking_steadiness", id: .appleWalkingSteadiness, unit: .percent(), day: .readings, scale: 100),
        MetricSpec(key: "six_min_walk", id: .sixMinuteWalkTestDistance, unit: .meter(), day: .readings),
        MetricSpec(key: "stair_up_speed", id: .stairAscentSpeed, unit: .metersPerSecond, day: .average),
        MetricSpec(key: "stair_down_speed", id: .stairDescentSpeed, unit: .metersPerSecond, day: .average),
        // Environment
        MetricSpec(key: "headphone_audio", id: .headphoneAudioExposure, unit: .decibelAWeightedSoundPressureLevel(), day: .average),
        MetricSpec(key: "env_audio", id: .environmentalAudioExposure, unit: .decibelAWeightedSoundPressureLevel(), day: .average),
    ]

    static let activeEnergy = metrics.first { $0.key == "active_energy" }!

    /// Nutrients of a food diary entry: HealthKit type → (field on the server, unit).
    static let nutrients: [HKQuantityTypeIdentifier: (field: String, unit: HKUnit)] = [
        .dietaryEnergyConsumed: ("kcal", .kilocalorie()),
        .dietaryProtein: ("protein_g", .gram()),
        .dietaryFatTotal: ("fat_g", .gram()),
        .dietaryCarbohydrates: ("carbs_g", .gram()),
        .dietaryFiber: ("fiber_g", .gram()),
        .dietarySugar: ("sugar_g", .gram()),
        .dietaryFatSaturated: ("saturated_fat_g", .gram()),
        .dietarySodium: ("sodium_mg", .mg),
        .dietaryCholesterol: ("cholesterol_mg", .mg),
    ]

    /// Everything the app asks permission to read.
    static var readTypes: Set<HKObjectType> {
        var types = Set<HKObjectType>(metrics.map(\.type))
        types.insert(HKCategoryType(.sleepAnalysis))
        types.insert(HKCategoryType(.mindfulSession))
        types.insert(HKObjectType.workoutType())
        types.insert(HKObjectType.activitySummaryType())
        types.insert(HKCharacteristicType(.dateOfBirth))
        types.insert(HKCharacteristicType(.biologicalSex))
        return types
    }
}
