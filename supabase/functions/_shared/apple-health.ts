// Streaming parser for the Apple Health export (export.xml, hundreds of MB).
// Feed decoded text chunks with write(); call finish() to get normalised rows.
// Runs in a browser Web Worker and in Node (scripts/import-apple-health.ts).

import { SaxesParser } from 'saxes';
import { coveredLength, DailyAggregator } from './aggregate.ts';
import { HK_MINDFUL, HK_SLEEP, HK_STAND_HOUR, METRIC_BY_HK, METRIC_BY_KEY } from './metrics.ts';
import { buildSleepNights, stageFromHk, type SleepSegment } from './sleep.ts';
import { acceptsFood, acceptsHkRecord, countIgnored, isStrongSource } from './source-policy.ts';
import { localDateFromMs, parseTs, toIso } from './time.ts';
import {
  emptyMeta,
  normalizeMeal,
  type ActivityRingRow,
  type FoodEntryRow,
  type HrZone,
  type NormalizedBatch,
  type ProfileHints,
  type WorkoutRow,
} from './types.ts';
import { convertUnit, parseQuantity } from './units.ts';
import { normalizeActivityType } from './workout-types.ts';

type Attrs = Record<string, string>;

interface StatAttrs {
  sum?: number;
  average?: number;
  minimum?: number;
  maximum?: number;
  unit?: string;
}

interface WorkoutCtx {
  a: Attrs;
  meta: Attrs;
  stats: Map<string, StatAttrs>;
  activityStats: Map<string, StatAttrs>;
  zones: HrZone[];
}

interface FoodCtx {
  a: Attrs;
  meta: Attrs;
  recordMeta: Attrs;
  nutrients: Partial<Record<keyof FoodEntryRow, number>>;
}

const FOOD_FIELDS: Record<string, [keyof FoodEntryRow, string]> = {
  HKQuantityTypeIdentifierDietaryEnergyConsumed: ['kcal', 'kcal'],
  HKQuantityTypeIdentifierDietaryProtein: ['protein_g', 'g'],
  HKQuantityTypeIdentifierDietaryFatTotal: ['fat_g', 'g'],
  HKQuantityTypeIdentifierDietaryCarbohydrates: ['carbs_g', 'g'],
  HKQuantityTypeIdentifierDietaryFiber: ['fiber_g', 'g'],
  HKQuantityTypeIdentifierDietarySugar: ['sugar_g', 'g'],
  HKQuantityTypeIdentifierDietaryFatSaturated: ['saturated_fat_g', 'g'],
  HKQuantityTypeIdentifierDietarySodium: ['sodium_mg', 'mg'],
  HKQuantityTypeIdentifierDietaryCholesterol: ['cholesterol_mg', 'mg'],
};

const MEAL_KEYS = ['Еда', 'Прием пищи', 'Приём пищи', 'Meal', 'meal', 'HKFoodMeal', 'MealType'];

function num(v: string | undefined): number | undefined {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** Growable (time, value) series used to derive workout heart rate from raw samples. */
class SampleSeries {
  private t = new Float64Array(1 << 16);
  private v = new Float32Array(1 << 16);
  private n = 0;

  push(ms: number, value: number): void {
    if (this.n === this.t.length) {
      const t = new Float64Array(this.n * 2);
      t.set(this.t);
      this.t = t;
      const v = new Float32Array(this.n * 2);
      v.set(this.v);
      this.v = v;
    }
    this.t[this.n] = ms;
    this.v[this.n++] = value;
  }

  sort(): void {
    const idx = Array.from({ length: this.n }, (_, i) => i).sort((a, b) => this.t[a] - this.t[b]);
    const t = new Float64Array(this.n);
    const v = new Float32Array(this.n);
    idx.forEach((k, i) => {
      t[i] = this.t[k];
      v[i] = this.v[k];
    });
    this.t = t;
    this.v = v;
  }

  /** min/avg/max of samples within [from, to]; requires sort() first. */
  stats(from: number, to: number): { n: number; min: number; avg: number; max: number } | null {
    let lo = 0;
    let hi = this.n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.t[mid] < from) lo = mid + 1;
      else hi = mid;
    }
    let n = 0;
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    for (let i = lo; i < this.n && this.t[i] <= to; i++) {
      const x = this.v[i];
      n++;
      sum += x;
      if (x < min) min = x;
      if (x > max) max = x;
    }
    return n ? { n, min, avg: sum / n, max } : null;
  }
}

const HK_ACTIVE_ENERGY = 'HKQuantityTypeIdentifierActiveEnergyBurned';

/** Share of a workout the watch must have recorded energy for to trust its total. */
export const MIN_WATCH_COVERAGE = 0.5;

/** Short name of a HealthKit type for reports: "HKQuantityTypeIdentifierBodyMass" → "BodyMass". */
const shortType = (type: string) => type.replace(/^HK(Quantity|Category|Correlation)TypeIdentifier/, '');

const r = (v: number | null | undefined, d = 1) =>
  v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d;

export class AppleHealthParser {
  private readonly sax = new SaxesParser({ position: false });
  private readonly agg = new DailyAggregator('interval');
  private readonly sleepSegs: SleepSegment[] = [];
  private readonly standHours = new Map<string, Set<string>>();
  private readonly workouts: WorkoutRow[] = [];
  private readonly rings: ActivityRingRow[] = [];
  private readonly food = new Map<string, FoodEntryRow>();
  private readonly profile: ProfileHints = {};
  private readonly meta = emptyMeta();
  private readonly sources = new Set<string>();
  private readonly heartRate = new SampleSeries();
  /** Strong's own active-energy estimates: dropped, but Apple's Move ring may include them. */
  private readonly strongEnergy: { date: string; startMs: number; endMs: number; kcal: number }[] = [];
  private lastHeight: { ms: number; cm: number } | null = null;
  private firstDate = '9999-12-31';
  private lastDate = '0000-01-01';

  private depth = 0;
  private workout: WorkoutCtx | null = null;
  private inWorkoutActivity = false;
  private hrZoneGroup = false;
  private correlation: FoodCtx | null = null;
  private inFoodRecord = false;
  private errors = 0;

  constructor() {
    this.sax.on('opentag', (node) => this.open(node.name, node.attributes as Attrs));
    this.sax.on('closetag', (node) => this.close(node.name));
    this.sax.on('error', (err) => {
      // Keep going: some iOS versions produce slightly malformed exports.
      if (this.errors++ < 5) this.meta.warnings.push(`XML: ${err.message.slice(0, 160)}`);
    });
  }

  write(chunk: string): void {
    this.sax.write(chunk);
  }

  private open(name: string, a: Attrs): void {
    const depth = ++this.depth;
    switch (name) {
      case 'Record':
        if (depth === 2) this.onRecord(a);
        else if (this.correlation && depth === 3) this.onFoodRecord(a);
        return;
      case 'MetadataEntry':
        if (this.inFoodRecord && this.correlation) this.correlation.recordMeta[a.key] = a.value;
        else if (this.correlation && depth === 3) this.correlation.meta[a.key] = a.value;
        else if (this.workout && depth === 3) this.workout.meta[a.key] = a.value;
        return;
      case 'Workout':
        this.workout = { a, meta: {}, stats: new Map(), activityStats: new Map(), zones: [] };
        return;
      case 'WorkoutStatistics':
        if (!this.workout) return;
        if (depth === 3) this.workout.stats.set(a.type, statAttrs(a));
        else if (this.inWorkoutActivity) mergeStat(this.workout.activityStats, a.type, statAttrs(a));
        return;
      case 'WorkoutActivity':
        this.inWorkoutActivity = true;
        return;
      case 'WorkoutZoneGroup':
        this.hrZoneGroup = !!this.workout && depth === 3 && a.type === 'HKQuantityTypeIdentifierHeartRate';
        return;
      case 'WorkoutZone':
        if (this.hrZoneGroup && this.workout) {
          this.workout.zones.push({
            min: num(a.minimum) ?? null,
            max: num(a.maximum) ?? null,
            minutes: r(convertUnit(num(a.duration) ?? 0, a.durationUnit, 'min'), 2) ?? 0,
          });
        }
        return;
      case 'Correlation':
        if (depth === 2 && a.type === 'HKCorrelationTypeIdentifierFood') {
          if (acceptsFood(a.sourceName || '')) this.correlation = { a, meta: {}, recordMeta: {}, nutrients: {} };
          else countIgnored(this.meta.ignored, a.sourceName || '', 'Food');
        }
        return;
      case 'ActivitySummary':
        this.onActivitySummary(a);
        return;
      case 'Me':
        this.onMe(a);
        return;
      case 'ExportDate':
        this.meta.exportDate = a.value;
        return;
    }
  }

  private close(name: string): void {
    const depth = this.depth--;
    switch (name) {
      case 'Workout':
        if (this.workout) this.finishWorkout(this.workout);
        this.workout = null;
        return;
      case 'WorkoutActivity':
        this.inWorkoutActivity = false;
        return;
      case 'WorkoutZoneGroup':
        this.hrZoneGroup = false;
        return;
      case 'Correlation':
        if (this.correlation && depth === 2) this.finishFood(this.correlation);
        if (depth === 2) this.correlation = null;
        return;
      case 'Record':
        if (this.inFoodRecord && depth === 3) this.inFoodRecord = false;
        return;
    }
  }

  private trackDate(date: string): void {
    if (date < this.firstDate) this.firstDate = date;
    if (date > this.lastDate) this.lastDate = date;
  }

  private onRecord(a: Attrs): void {
    const start = parseTs(a.startDate);
    if (!start) return;
    this.meta.records++;
    const source = a.sourceName || 'Unknown';
    this.sources.add(source);
    const type = a.type;
    if (!acceptsHkRecord(source, type)) {
      countIgnored(this.meta.ignored, source, shortType(type));
      if (type === HK_ACTIVE_ENERGY) {
        const end = parseTs(a.endDate) ?? start;
        const kcal = convertUnit(Number(a.value), a.unit, 'kcal');
        if (Number.isFinite(kcal)) this.strongEnergy.push({ date: start.date, startMs: start.ms, endMs: end.ms, kcal });
      }
      return;
    }
    const def = METRIC_BY_HK.get(type);
    if (def) {
      let v = Number(a.value);
      if (!Number.isFinite(v)) return;
      const end = parseTs(a.endDate) ?? start;
      v = convertUnit(v, a.unit, def.unit);
      if (def.fraction) v *= 100;
      this.agg.add(def, start.date, start.ms, end.ms, v, source);
      if (def.key === 'heart_rate') this.heartRate.push(start.ms, v);
      this.trackDate(start.date);
      if (def.key === 'height' && (!this.lastHeight || start.ms > this.lastHeight.ms)) this.lastHeight = { ms: start.ms, cm: v };
      return;
    }
    if (type === HK_SLEEP) {
      const end = parseTs(a.endDate);
      const stage = stageFromHk(a.value);
      if (end && stage) this.sleepSegs.push({ startMs: start.ms, endMs: end.ms, stage, source, offsetMin: start.offsetMin });
      this.trackDate(start.date);
      return;
    }
    if (type === HK_STAND_HOUR) {
      if (a.value === 'HKCategoryValueAppleStandHourStood') {
        let hours = this.standHours.get(start.date);
        if (!hours) this.standHours.set(start.date, (hours = new Set()));
        hours.add(a.startDate.slice(11, 13));
      }
      return;
    }
    if (type === HK_MINDFUL) {
      const end = parseTs(a.endDate);
      if (end && end.ms > start.ms) {
        this.agg.add(METRIC_BY_KEY.get('mindful_min')!, start.date, start.ms, end.ms, (end.ms - start.ms) / 60_000, source);
      }
      return;
    }
    this.meta.skippedTypes[type] = (this.meta.skippedTypes[type] ?? 0) + 1;
  }

  private onFoodRecord(a: Attrs): void {
    const ctx = this.correlation!;
    this.inFoodRecord = true;
    const field = FOOD_FIELDS[a.type];
    const v = num(a.value);
    if (!field || v === undefined) return;
    const [key, unit] = field;
    ctx.nutrients[key] = (ctx.nutrients[key] ?? 0) + convertUnit(v, a.unit, unit);
  }

  private finishFood(ctx: FoodCtx): void {
    const start = parseTs(ctx.a.startDate);
    if (!start) return;
    const rm = ctx.recordMeta;
    const mealRaw = MEAL_KEYS.map((k) => rm[k] ?? ctx.meta[k]).find(Boolean) ?? null;
    const foodName = rm.HKFoodType ?? ctx.meta.HKFoodType ?? null;
    const n = ctx.nutrients;
    const source = (ctx.a.sourceName || 'unknown').toLowerCase();
    const externalId =
      ctx.meta.HKExternalUUID ?? ctx.meta.HKMetadataKeySyncIdentifier ?? `${ctx.a.startDate}|${foodName ?? ''}|${r(n.kcal ?? 0, 0)}`;
    this.food.set(`${source}|${externalId}`, {
      source,
      external_id: externalId,
      date: start.date,
      eaten_at: toIso(start.ms),
      meal: normalizeMeal(mealRaw),
      food_name: foodName,
      kcal: r(n.kcal, 1),
      protein_g: r(n.protein_g, 2),
      fat_g: r(n.fat_g, 2),
      carbs_g: r(n.carbs_g, 2),
      fiber_g: r(n.fiber_g, 2),
      sugar_g: r(n.sugar_g, 2),
      saturated_fat_g: r(n.saturated_fat_g, 2),
      sodium_mg: r(n.sodium_mg, 1),
      cholesterol_mg: r(n.cholesterol_mg, 1),
    });
  }

  private onActivitySummary(a: Attrs): void {
    const date = a.dateComponents;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const unit = a.activeEnergyBurnedUnit || 'kcal';
    const move = num(a.activeEnergyBurned);
    const moveGoal = num(a.activeEnergyBurnedGoal);
    this.rings.push({
      date,
      move_kcal: move === undefined ? null : r(convertUnit(move, unit, 'kcal'), 1),
      move_goal: moveGoal === undefined ? null : r(convertUnit(moveGoal, unit, 'kcal'), 0),
      exercise_min: num(a.appleExerciseTime) ?? null,
      exercise_goal: num(a.appleExerciseTimeGoal) ?? null,
      stand_hours: num(a.appleStandHours) ?? null,
      stand_goal: num(a.appleStandHoursGoal) ?? null,
    });
  }

  private onMe(a: Attrs): void {
    const dob = a.HKCharacteristicTypeIdentifierDateOfBirth;
    if (dob && /^\d{4}-\d{2}-\d{2}$/.test(dob)) this.profile.birth_date = dob;
    const sex = a.HKCharacteristicTypeIdentifierBiologicalSex;
    if (sex === 'HKBiologicalSexMale') this.profile.sex = 'male';
    else if (sex === 'HKBiologicalSexFemale') this.profile.sex = 'female';
  }

  private finishWorkout(w: WorkoutCtx): void {
    const a = w.a;
    const start = parseTs(a.startDate);
    if (!start) return;
    const end = parseTs(a.endDate);
    this.meta.records++;
    this.trackDate(start.date);
    const source = a.sourceName || 'Unknown';
    this.sources.add(source);
    // Strong only knows exercises and sets: its energy figure is an estimate we do not take.
    // Calories and heart rate for its sessions are measured by the watch (see finish()).
    const isStrong = isStrongSource(source);
    const activity = normalizeActivityType(a.workoutActivityType);
    const stat = (type: string) => w.stats.get(type) ?? w.activityStats.get(type);

    const energyStat = stat(HK_ACTIVE_ENERGY);
    const energy = isStrong
      ? null
      : energyStat?.sum !== undefined
        ? convertUnit(energyStat.sum, energyStat.unit, 'kcal')
        : num(a.totalEnergyBurned) !== undefined
          ? convertUnit(num(a.totalEnergyBurned)!, a.totalEnergyBurnedUnit, 'kcal')
          : null;
    let distance: number | null = null;
    for (const t of ['DistanceWalkingRunning', 'DistanceCycling', 'DistanceSwimming', 'DistanceDownhillSnowSports', 'DistanceWheelchair']) {
      const s = stat(`HKQuantityTypeIdentifier${t}`);
      if (s?.sum !== undefined) {
        distance = convertUnit(s.sum, s.unit, 'km');
        break;
      }
    }
    if (distance === null && num(a.totalDistance) !== undefined) distance = convertUnit(num(a.totalDistance)!, a.totalDistanceUnit, 'km');
    const hr = stat('HKQuantityTypeIdentifierHeartRate');
    const mets = parseQuantity(w.meta.HKAverageMETs);
    const elevation = parseQuantity(w.meta.HKElevationAscended);
    const temperature = parseQuantity(w.meta.HKWeatherTemperature);
    const humidity = parseQuantity(w.meta.HKWeatherHumidity);
    const durationMin = num(a.duration) !== undefined ? convertUnit(num(a.duration)!, a.durationUnit || 'min', 'min') : end ? (end.ms - start.ms) / 60_000 : null;
    const localStart = a.startDate.slice(0, 19);
    const syncId = w.meta.HKMetadataKeySyncIdentifier;

    this.workouts.push({
      start_at: toIso(start.ms),
      end_at: end ? toIso(end.ms) : null,
      local_start: localStart,
      tz_offset_min: start.offsetMin,
      source: isStrong ? 'strong' : 'apple_health',
      source_name: source,
      external_id: isStrong ? `strong:${localStart}` : syncId ? `hk:${syncId}` : `hk:${activity}|${a.startDate}`,
      activity_type: activity,
      name: w.meta.HKWorkoutBrandName ?? null,
      duration_min: r(durationMin, 2),
      distance_km: r(distance, 3),
      active_kcal: r(energy, 1),
      avg_hr: r(hr?.average),
      min_hr: r(hr?.minimum),
      max_hr: r(hr?.maximum),
      avg_mets: r(mets?.value, 2),
      elevation_m: elevation ? r(convertUnit(elevation.value, elevation.unit, 'm'), 1) : null,
      indoor: w.meta.HKIndoorWorkout === undefined ? null : w.meta.HKIndoorWorkout === '1',
      hr_zones: w.zones.length ? w.zones : null,
      metadata: {
        ...(temperature ? { temperature_c: r(convertUnit(temperature.value, temperature.unit, 'degC'), 1) } : {}),
        ...(humidity ? { humidity_pct: r(humidity.value > 100 ? humidity.value / 100 : humidity.value, 0) } : {}),
        ...(syncId ? { sync_id: syncId } : {}),
      },
    });
  }

  finish(): NormalizedBatch {
    this.sax.close();
    // Apple's Move ring counts Strong's estimates where no Apple device measured anything at the
    // same time. Take that part out so active energy stays device-measured.
    const strongExtra = new Map<string, number>();
    for (const e of this.strongEnergy) {
      const len = e.endMs - e.startMs;
      if (len <= 0) continue;
      const free = len - coveredLength(this.agg.coverage('active_energy', e.date), e.startMs, e.endMs);
      if (free > 0) strongExtra.set(e.date, (strongExtra.get(e.date) ?? 0) + (e.kcal * free) / len);
    }
    // Official Activity ring totals are already de-duplicated by Apple — prefer them.
    for (const ring of this.rings) {
      if (ring.move_kcal && ring.move_kcal > 0) {
        const value = r(Math.max(0, ring.move_kcal - (strongExtra.get(ring.date) ?? 0)), 1)!;
        this.agg.override({ date: ring.date, metric: 'active_energy', value, source: 'Activity' });
      }
      if (ring.exercise_min && ring.exercise_min > 0) {
        this.agg.override({ date: ring.date, metric: 'exercise_min', value: ring.exercise_min, source: 'Activity' });
      }
    }
    const daily = this.agg.result();
    const ringStand = new Map(this.rings.filter((x) => (x.stand_goal ?? 0) > 0 || (x.stand_hours ?? 0) > 0).map((x) => [x.date, x.stand_hours ?? 0]));
    const standDates = new Set([...this.standHours.keys(), ...ringStand.keys()]);
    for (const date of standDates) {
      const value = ringStand.get(date) ?? this.standHours.get(date)!.size;
      daily.push({ date, metric: 'stand_hours', value, source: ringStand.has(date) ? 'Activity' : 'Apple Watch' });
    }
    const sleep = buildSleepNights(this.sleepSegs);
    // Apps like Strong do not measure heart rate or energy — take what the watch recorded during
    // the session.
    this.heartRate.sort();
    for (const w of this.workouts) {
      if (!w.end_at) continue;
      const from = Date.parse(w.start_at);
      const to = Date.parse(w.end_at);
      if (w.avg_hr === null) {
        const hr = this.heartRate.stats(from, to);
        if (hr && hr.n >= 5) {
          w.avg_hr = r(hr.avg);
          w.min_hr = r(hr.min);
          w.max_hr = r(hr.max);
          w.metadata = { ...w.metadata, hr_derived: true };
        }
      }
      if (w.active_kcal === null) {
        const offset = w.tz_offset_min ?? 0;
        const dates = [localDateFromMs(from, offset), localDateFromMs(to, offset)];
        const kcal = this.agg.windowTotal('active_energy', dates, from, to);
        // a watch worn for only part of the session would understate it — leave it unknown
        if (kcal && kcal.coverage >= MIN_WATCH_COVERAGE && kcal.value > 0) {
          w.active_kcal = r(kcal.value, 1);
          w.metadata = { ...w.metadata, kcal_derived: true };
        }
      }
    }
    if (this.lastHeight) this.profile.height_cm = Math.round(this.lastHeight.cm);

    for (const row of daily) this.meta.metrics[row.metric] = (this.meta.metrics[row.metric] ?? 0) + 1;
    this.meta.metrics.sleep = sleep.length;
    this.meta.metrics.workouts = this.workouts.length;
    this.meta.metrics.food = this.food.size;
    this.meta.sources = [...this.sources].sort();
    if (this.firstDate <= this.lastDate) {
      this.meta.firstDate = this.firstDate;
      this.meta.lastDate = this.lastDate;
    }
    return {
      daily,
      sleep,
      workouts: this.workouts.sort((x, y) => x.start_at.localeCompare(y.start_at)),
      rings: this.rings,
      food: [...this.food.values()],
      profile: this.profile,
      meta: this.meta,
    };
  }
}

function statAttrs(a: Attrs): StatAttrs {
  return { sum: num(a.sum), average: num(a.average), minimum: num(a.minimum), maximum: num(a.maximum), unit: a.unit };
}

function mergeStat(map: Map<string, StatAttrs>, type: string, s: StatAttrs): void {
  const prev = map.get(type);
  if (!prev) {
    map.set(type, s);
    return;
  }
  map.set(type, {
    unit: prev.unit ?? s.unit,
    sum: prev.sum !== undefined || s.sum !== undefined ? (prev.sum ?? 0) + (s.sum ?? 0) : undefined,
    average: prev.average ?? s.average,
    minimum: prev.minimum !== undefined && s.minimum !== undefined ? Math.min(prev.minimum, s.minimum) : (prev.minimum ?? s.minimum),
    maximum: prev.maximum !== undefined && s.maximum !== undefined ? Math.max(prev.maximum, s.maximum) : (prev.maximum ?? s.maximum),
  });
}

/**
 * Whether a zip entry can be the main export file. Its name is localised on some devices
 * (export.xml / экспорт.xml), so accept any XML except the clinical CDA document.
 */
export function isAppleHealthXmlEntry(name: string): boolean {
  const base = (name.split('/').pop() ?? name).toLowerCase();
  return base.endsWith('.xml') && !base.includes('cda') && !name.startsWith('__MACOSX');
}
