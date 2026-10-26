// Normalised rows produced by every importer (Apple Health export, Health Auto Export,
// iOS Shortcuts, Strong CSV). Field names match the database columns.

export interface DailyMetricRow {
  date: string;
  metric: string;
  value: number;
  min?: number | null;
  max?: number | null;
  samples?: number | null;
  source?: string | null;
}

export interface SleepNightRow {
  /** Night is attributed to the day you wake up on. */
  date: string;
  sleep_start: string | null;
  sleep_end: string | null;
  in_bed_start: string | null;
  in_bed_end: string | null;
  asleep_min: number;
  in_bed_min: number | null;
  deep_min: number | null;
  core_min: number | null;
  rem_min: number | null;
  awake_min: number | null;
  unspecified_min: number | null;
  nap_min: number | null;
  /** UTC offset at bedtime, used to render local clock times. */
  tz_offset_min: number | null;
  source: string | null;
}

export interface HrZone {
  min: number | null;
  max: number | null;
  minutes: number;
}

export type WorkoutSource = 'apple_health' | 'strong' | 'hae' | 'shortcut' | 'manual';

export interface WorkoutRow {
  start_at: string;
  end_at: string | null;
  /** Local wall-clock start "YYYY-MM-DD HH:MM:SS" — matches Strong CSV timestamps. */
  local_start: string | null;
  tz_offset_min: number | null;
  source: WorkoutSource;
  source_name: string | null;
  external_id: string | null;
  activity_type: string;
  name: string | null;
  duration_min: number | null;
  distance_km: number | null;
  active_kcal: number | null;
  avg_hr: number | null;
  min_hr: number | null;
  max_hr: number | null;
  avg_mets: number | null;
  elevation_m: number | null;
  indoor: boolean | null;
  hr_zones: HrZone[] | null;
  metadata: Record<string, unknown>;
}

export interface ActivityRingRow {
  date: string;
  move_kcal: number | null;
  move_goal: number | null;
  exercise_min: number | null;
  exercise_goal: number | null;
  stand_hours: number | null;
  stand_goal: number | null;
}

export type Meal = 'breakfast' | 'lunch' | 'dinner' | 'snack';

export interface FoodEntryRow {
  source: string;
  external_id: string;
  date: string;
  eaten_at: string | null;
  meal: string | null;
  food_name: string | null;
  kcal: number | null;
  protein_g: number | null;
  fat_g: number | null;
  carbs_g: number | null;
  fiber_g: number | null;
  sugar_g: number | null;
  saturated_fat_g: number | null;
  sodium_mg: number | null;
  cholesterol_mg: number | null;
}

export interface ProfileHints {
  birth_date?: string;
  sex?: 'male' | 'female';
  height_cm?: number;
}

export interface ImportMeta {
  exportDate?: string;
  firstDate?: string;
  lastDate?: string;
  records: number;
  sources: string[];
  /** Days with data per metric key. */
  metrics: Record<string, number>;
  /** HealthKit types we saw but do not import. */
  skippedTypes: Record<string, number>;
  /** Records dropped by the source policy, e.g. { "Strong: active_energy": 524 } (see source-policy.ts). */
  ignored: Record<string, number>;
  warnings: string[];
}

export interface NormalizedBatch {
  daily: DailyMetricRow[];
  sleep: SleepNightRow[];
  workouts: WorkoutRow[];
  rings: ActivityRingRow[];
  food: FoodEntryRow[];
  profile?: ProfileHints;
  meta: ImportMeta;
}

export function emptyMeta(): ImportMeta {
  return { records: 0, sources: [], metrics: {}, skippedTypes: {}, ignored: {}, warnings: [] };
}

export function normalizeMeal(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.toLowerCase();
  if (/завтрак|breakfast/.test(s)) return 'breakfast';
  if (/обед|lunch/.test(s)) return 'lunch';
  if (/ужин|dinner|supper/.test(s)) return 'dinner';
  if (/перекус|snack|другое|other/.test(s)) return 'snack';
  return raw;
}
