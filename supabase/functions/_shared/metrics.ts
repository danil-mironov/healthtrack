// Catalog of daily metrics stored in `daily_metrics`.
// One place maps HealthKit identifiers and Health Auto Export names to our metric keys,
// canonical units and day-level aggregation rules.

export type MetricCategory =
  | 'activity'
  | 'heart'
  | 'body'
  | 'nutrition'
  | 'vitals'
  | 'mobility'
  | 'environment';

/** How samples within one day are combined. */
export type DayAgg = 'sum' | 'avg' | 'first' | 'last' | 'max' | 'min';

export interface MetricDef {
  key: string;
  label: string;
  /** Canonical unit the value is stored in (see units.ts). */
  unit: string;
  /** Human-readable unit (RU). */
  unitLabel: string;
  agg: DayAgg;
  category: MetricCategory;
  decimals: number;
  /** Direction that is generally "good" for trend colouring. */
  better?: 'up' | 'down';
  /** Cumulative metric written by several devices: de-duplicate overlapping samples. */
  dedupe?: boolean;
  /** HealthKit stores the percentage as a 0..1 fraction. */
  fraction?: boolean;
  /**
   * Average over N-minute buckets first, so bursts of high-frequency samples (e.g. a chest strap
   * during a workout) do not dominate the daily average.
   */
  bucketMinutes?: number;
  hk?: string[];
  hae?: string[];
  /** Extra aliases accepted by the Shortcuts/JSON ingest. */
  aliases?: string[];
}

const Q = 'HKQuantityTypeIdentifier';

export const METRICS: MetricDef[] = [
  // ---------- Activity ----------
  { key: 'steps', label: 'Шаги', unit: 'count', unitLabel: 'шаг.', agg: 'sum', category: 'activity', decimals: 0, better: 'up', dedupe: true, hk: [`${Q}StepCount`], hae: ['step_count'] },
  { key: 'distance', label: 'Дистанция (ходьба и бег)', unit: 'km', unitLabel: 'км', agg: 'sum', category: 'activity', decimals: 2, better: 'up', dedupe: true, hk: [`${Q}DistanceWalkingRunning`], hae: ['walking_running_distance'] },
  { key: 'distance_cycling', label: 'Дистанция на велосипеде', unit: 'km', unitLabel: 'км', agg: 'sum', category: 'activity', decimals: 2, better: 'up', dedupe: true, hk: [`${Q}DistanceCycling`], hae: ['cycling_distance'] },
  { key: 'distance_swimming', label: 'Дистанция в бассейне', unit: 'm', unitLabel: 'м', agg: 'sum', category: 'activity', decimals: 0, better: 'up', dedupe: true, hk: [`${Q}DistanceSwimming`], hae: ['swimming_distance'] },
  { key: 'active_energy', label: 'Активные калории', unit: 'kcal', unitLabel: 'ккал', agg: 'sum', category: 'activity', decimals: 0, better: 'up', dedupe: true, hk: [`${Q}ActiveEnergyBurned`], hae: ['active_energy'] },
  { key: 'basal_energy', label: 'Калории покоя', unit: 'kcal', unitLabel: 'ккал', agg: 'sum', category: 'activity', decimals: 0, dedupe: true, hk: [`${Q}BasalEnergyBurned`], hae: ['basal_energy_burned', 'resting_energy'] },
  { key: 'exercise_min', label: 'Минуты упражнений', unit: 'min', unitLabel: 'мин', agg: 'sum', category: 'activity', decimals: 0, better: 'up', dedupe: true, hk: [`${Q}AppleExerciseTime`], hae: ['apple_exercise_time'] },
  { key: 'stand_min', label: 'Время стоя', unit: 'min', unitLabel: 'мин', agg: 'sum', category: 'activity', decimals: 0, better: 'up', dedupe: true, hk: [`${Q}AppleStandTime`], hae: ['apple_stand_time'] },
  { key: 'stand_hours', label: 'Часы с разминкой', unit: 'count', unitLabel: 'ч', agg: 'sum', category: 'activity', decimals: 0, better: 'up', hae: ['apple_stand_hour'] },
  { key: 'flights', label: 'Пролёты лестниц', unit: 'count', unitLabel: 'прол.', agg: 'sum', category: 'activity', decimals: 0, better: 'up', dedupe: true, hk: [`${Q}FlightsClimbed`], hae: ['flights_climbed'] },
  { key: 'daylight_min', label: 'Время на дневном свету', unit: 'min', unitLabel: 'мин', agg: 'sum', category: 'activity', decimals: 0, better: 'up', hk: [`${Q}TimeInDaylight`], hae: ['time_in_daylight'] },
  { key: 'physical_effort', label: 'Физическая нагрузка', unit: 'MET', unitLabel: 'MET', agg: 'avg', category: 'activity', decimals: 2, hk: [`${Q}PhysicalEffort`], hae: ['physical_effort'] },
  { key: 'mindful_min', label: 'Осознанность', unit: 'min', unitLabel: 'мин', agg: 'sum', category: 'activity', decimals: 0, better: 'up', hae: ['mindful_minutes'] },

  // ---------- Heart ----------
  { key: 'heart_rate', label: 'Пульс', unit: 'bpm', unitLabel: 'уд/мин', agg: 'avg', category: 'heart', decimals: 0, bucketMinutes: 10, hk: [`${Q}HeartRate`], hae: ['heart_rate'] },
  { key: 'resting_hr', label: 'Пульс в покое', unit: 'bpm', unitLabel: 'уд/мин', agg: 'avg', category: 'heart', decimals: 0, better: 'down', hk: [`${Q}RestingHeartRate`], hae: ['resting_heart_rate'] },
  { key: 'walking_hr', label: 'Средний пульс при ходьбе', unit: 'bpm', unitLabel: 'уд/мин', agg: 'avg', category: 'heart', decimals: 0, better: 'down', hk: [`${Q}WalkingHeartRateAverage`], hae: ['walking_heart_rate', 'walking_heart_rate_average'] },
  { key: 'hrv', label: 'Вариабельность пульса (HRV)', unit: 'ms', unitLabel: 'мс', agg: 'avg', category: 'heart', decimals: 0, better: 'up', hk: [`${Q}HeartRateVariabilitySDNN`], hae: ['heart_rate_variability', 'heart_rate_variability_sdnn'] },
  { key: 'hr_recovery', label: 'Восстановление пульса за 1 мин', unit: 'bpm', unitLabel: 'уд/мин', agg: 'avg', category: 'heart', decimals: 0, better: 'up', hk: [`${Q}HeartRateRecoveryOneMinute`], hae: ['cardio_recovery', 'heart_rate_recovery'] },
  { key: 'vo2max', label: 'VO₂ max', unit: 'ml/kg/min', unitLabel: 'мл/кг/мин', agg: 'last', category: 'heart', decimals: 1, better: 'up', hk: [`${Q}VO2Max`], hae: ['vo2max', 'vo2_max'] },
  { key: 'bp_systolic', label: 'Давление (систолическое)', unit: 'mmHg', unitLabel: 'мм рт. ст.', agg: 'avg', category: 'heart', decimals: 0, better: 'down', hk: [`${Q}BloodPressureSystolic`] },
  { key: 'bp_diastolic', label: 'Давление (диастолическое)', unit: 'mmHg', unitLabel: 'мм рт. ст.', agg: 'avg', category: 'heart', decimals: 0, better: 'down', hk: [`${Q}BloodPressureDiastolic`] },

  // ---------- Vitals ----------
  { key: 'respiratory_rate', label: 'Частота дыхания', unit: 'breaths/min', unitLabel: 'вд/мин', agg: 'avg', category: 'vitals', decimals: 1, hk: [`${Q}RespiratoryRate`], hae: ['respiratory_rate'] },
  { key: 'spo2', label: 'Кислород в крови', unit: '%', unitLabel: '%', agg: 'avg', category: 'vitals', decimals: 1, better: 'up', fraction: true, hk: [`${Q}OxygenSaturation`], hae: ['blood_oxygen_saturation'] },
  { key: 'wrist_temp', label: 'Температура запястья во сне', unit: 'degC', unitLabel: '°C', agg: 'avg', category: 'vitals', decimals: 2, hk: [`${Q}AppleSleepingWristTemperature`], hae: ['apple_sleeping_wrist_temperature'] },
  { key: 'body_temp', label: 'Температура тела', unit: 'degC', unitLabel: '°C', agg: 'avg', category: 'vitals', decimals: 1, hk: [`${Q}BodyTemperature`], hae: ['body_temperature'] },
  { key: 'blood_glucose', label: 'Глюкоза', unit: 'mmol/L', unitLabel: 'ммоль/л', agg: 'avg', category: 'vitals', decimals: 1, hk: [`${Q}BloodGlucose`], hae: ['blood_glucose'] },

  // ---------- Body ----------
  { key: 'weight', label: 'Вес', unit: 'kg', unitLabel: 'кг', agg: 'first', category: 'body', decimals: 1, hk: [`${Q}BodyMass`], hae: ['weight_body_mass', 'body_mass', 'weight'] },
  { key: 'body_fat', label: 'Процент жира', unit: '%', unitLabel: '%', agg: 'first', category: 'body', decimals: 1, better: 'down', fraction: true, hk: [`${Q}BodyFatPercentage`], hae: ['body_fat_percentage'] },
  { key: 'lean_mass', label: 'Безжировая масса', unit: 'kg', unitLabel: 'кг', agg: 'first', category: 'body', decimals: 1, better: 'up', hk: [`${Q}LeanBodyMass`], hae: ['lean_body_mass'] },
  { key: 'bmi', label: 'Индекс массы тела', unit: 'count', unitLabel: '', agg: 'first', category: 'body', decimals: 1, hk: [`${Q}BodyMassIndex`], hae: ['body_mass_index'] },
  { key: 'height', label: 'Рост', unit: 'cm', unitLabel: 'см', agg: 'last', category: 'body', decimals: 0, hk: [`${Q}Height`], hae: ['height'] },
  { key: 'waist', label: 'Обхват талии', unit: 'cm', unitLabel: 'см', agg: 'first', category: 'body', decimals: 1, better: 'down', hk: [`${Q}WaistCircumference`], hae: ['waist_circumference'] },

  // ---------- Nutrition ----------
  { key: 'calories_in', label: 'Калорийность рациона', unit: 'kcal', unitLabel: 'ккал', agg: 'sum', category: 'nutrition', decimals: 0, hk: [`${Q}DietaryEnergyConsumed`], hae: ['dietary_energy'], aliases: ['calories', 'kcal'] },
  { key: 'protein', label: 'Белки', unit: 'g', unitLabel: 'г', agg: 'sum', category: 'nutrition', decimals: 0, hk: [`${Q}DietaryProtein`], hae: ['protein'] },
  { key: 'fat', label: 'Жиры', unit: 'g', unitLabel: 'г', agg: 'sum', category: 'nutrition', decimals: 0, hk: [`${Q}DietaryFatTotal`], hae: ['total_fat'] },
  { key: 'carbs', label: 'Углеводы', unit: 'g', unitLabel: 'г', agg: 'sum', category: 'nutrition', decimals: 0, hk: [`${Q}DietaryCarbohydrates`], hae: ['carbohydrates'] },
  { key: 'fiber', label: 'Клетчатка', unit: 'g', unitLabel: 'г', agg: 'sum', category: 'nutrition', decimals: 0, better: 'up', hk: [`${Q}DietaryFiber`], hae: ['fiber'] },
  { key: 'sugar', label: 'Сахар', unit: 'g', unitLabel: 'г', agg: 'sum', category: 'nutrition', decimals: 0, better: 'down', hk: [`${Q}DietarySugar`], hae: ['dietary_sugar'] },
  { key: 'saturated_fat', label: 'Насыщенные жиры', unit: 'g', unitLabel: 'г', agg: 'sum', category: 'nutrition', decimals: 0, better: 'down', hk: [`${Q}DietaryFatSaturated`], hae: ['saturated_fat'] },
  { key: 'sodium', label: 'Натрий', unit: 'mg', unitLabel: 'мг', agg: 'sum', category: 'nutrition', decimals: 0, better: 'down', hk: [`${Q}DietarySodium`], hae: ['sodium'] },
  { key: 'cholesterol', label: 'Холестерин', unit: 'mg', unitLabel: 'мг', agg: 'sum', category: 'nutrition', decimals: 0, better: 'down', hk: [`${Q}DietaryCholesterol`], hae: ['cholesterol'] },
  { key: 'water', label: 'Вода', unit: 'mL', unitLabel: 'мл', agg: 'sum', category: 'nutrition', decimals: 0, better: 'up', hk: [`${Q}DietaryWater`], hae: ['dietary_water'] },
  { key: 'caffeine', label: 'Кофеин', unit: 'mg', unitLabel: 'мг', agg: 'sum', category: 'nutrition', decimals: 0, hk: [`${Q}DietaryCaffeine`], hae: ['caffeine'] },
  { key: 'alcohol', label: 'Алкоголь', unit: 'count', unitLabel: 'порц.', agg: 'sum', category: 'nutrition', decimals: 1, better: 'down', hk: [`${Q}NumberOfAlcoholicBeverages`], hae: ['number_of_alcoholic_beverages'] },

  // ---------- Mobility ----------
  { key: 'walking_speed', label: 'Скорость ходьбы', unit: 'km/h', unitLabel: 'км/ч', agg: 'avg', category: 'mobility', decimals: 1, better: 'up', hk: [`${Q}WalkingSpeed`], hae: ['walking_speed'] },
  { key: 'step_length', label: 'Длина шага', unit: 'cm', unitLabel: 'см', agg: 'avg', category: 'mobility', decimals: 0, better: 'up', hk: [`${Q}WalkingStepLength`], hae: ['walking_step_length'] },
  { key: 'walking_asymmetry', label: 'Асимметрия ходьбы', unit: '%', unitLabel: '%', agg: 'avg', category: 'mobility', decimals: 1, better: 'down', fraction: true, hk: [`${Q}WalkingAsymmetryPercentage`], hae: ['walking_asymmetry_percentage'] },
  { key: 'double_support', label: 'Двойная опора', unit: '%', unitLabel: '%', agg: 'avg', category: 'mobility', decimals: 1, better: 'down', fraction: true, hk: [`${Q}WalkingDoubleSupportPercentage`], hae: ['walking_double_support_percentage'] },
  { key: 'walking_steadiness', label: 'Устойчивость при ходьбе', unit: '%', unitLabel: '%', agg: 'last', category: 'mobility', decimals: 0, better: 'up', fraction: true, hk: [`${Q}AppleWalkingSteadiness`], hae: ['walking_steadiness', 'apple_walking_steadiness'] },
  { key: 'six_min_walk', label: 'Тест 6-минутной ходьбы', unit: 'm', unitLabel: 'м', agg: 'last', category: 'mobility', decimals: 0, better: 'up', hk: [`${Q}SixMinuteWalkTestDistance`], hae: ['six_minute_walking_test_distance'] },
  { key: 'stair_up_speed', label: 'Скорость подъёма по лестнице', unit: 'm/s', unitLabel: 'м/с', agg: 'avg', category: 'mobility', decimals: 2, better: 'up', hk: [`${Q}StairAscentSpeed`], hae: ['stair_speed_up'] },
  { key: 'stair_down_speed', label: 'Скорость спуска по лестнице', unit: 'm/s', unitLabel: 'м/с', agg: 'avg', category: 'mobility', decimals: 2, better: 'up', hk: [`${Q}StairDescentSpeed`], hae: ['stair_speed_down'] },

  // ---------- Environment / hearing ----------
  { key: 'headphone_audio', label: 'Громкость в наушниках', unit: 'dB', unitLabel: 'дБ', agg: 'avg', category: 'environment', decimals: 0, better: 'down', hk: [`${Q}HeadphoneAudioExposure`], hae: ['headphone_audio', 'headphone_audio_exposure'] },
  { key: 'env_audio', label: 'Шум окружения', unit: 'dB', unitLabel: 'дБ', agg: 'avg', category: 'environment', decimals: 0, better: 'down', hk: [`${Q}EnvironmentalAudioExposure`], hae: ['environmental_audio', 'environmental_audio_exposure'] },
];

export const METRIC_BY_KEY: Map<string, MetricDef> = new Map(METRICS.map((m) => [m.key, m]));

export const METRIC_BY_HK: Map<string, MetricDef> = new Map(
  METRICS.flatMap((m) => (m.hk ?? []).map((id) => [id, m] as const)),
);

const normName = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

export const METRIC_BY_HAE: Map<string, MetricDef> = new Map(
  METRICS.flatMap((m) => (m.hae ?? []).map((n) => [normName(n), m] as const)),
);

/** Resolves any external name (our key, HAE name, HK identifier, alias) to a metric. */
export function resolveMetric(name: string): MetricDef | undefined {
  if (METRIC_BY_KEY.has(name)) return METRIC_BY_KEY.get(name);
  if (METRIC_BY_HK.has(name)) return METRIC_BY_HK.get(name);
  const n = normName(name);
  return (
    METRIC_BY_KEY.get(n) ??
    METRIC_BY_HAE.get(n) ??
    METRICS.find((m) => m.aliases?.includes(n)) ??
    METRIC_BY_HK.get(`HKQuantityTypeIdentifier${name}`)
  );
}

/** HealthKit category types we read (handled specially by the importers). */
export const HK_SLEEP = 'HKCategoryTypeIdentifierSleepAnalysis';
export const HK_STAND_HOUR = 'HKCategoryTypeIdentifierAppleStandHour';
export const HK_MINDFUL = 'HKCategoryTypeIdentifierMindfulSession';
