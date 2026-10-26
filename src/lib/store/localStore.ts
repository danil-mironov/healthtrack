// Local mode: everything lives in the browser (IndexedDB). Handy for trying the app without a
// Supabase project, and the data never leaves the device.

import type { PersistResult } from '@shared/persist.ts';
import { strongWorkoutRow, type StrongWorkout } from '@shared/strong.ts';
import type { NormalizedBatch } from '@shared/types.ts';
import type {
  ActivityRing,
  AiReport,
  ApiToken,
  DailyTuple,
  DataStore,
  Experiment,
  ExperimentDraft,
  FoodEntry,
  ImportRun,
  JournalEntry,
  Profile,
  ProgressFn,
  RawDataset,
  SleepNight,
  StrengthSet,
  Workout,
} from '../data/types.ts';
import { DEFAULT_PROFILE } from '../data/types.ts';
import { mergeWorkout } from './merge.ts';

export interface KeyValueStorage {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
}

interface Snapshot {
  version: 1;
  daily: DailyTuple[];
  sleep: SleepNight[];
  rings: ActivityRing[];
  food: FoodEntry[];
  workouts: Workout[];
  sets: StrengthSet[];
  journal: JournalEntry[];
  experiments?: Experiment[];
  profile: Profile;
  imports: ImportRun[];
}

const KEY = 'healthtrack:local:v1';

// crypto.randomUUID is missing outside secure contexts (e.g. the dev server opened via a LAN IP)
const uuid = () =>
  typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;

export class LocalStore implements DataStore {
  readonly kind = 'local' as const;
  private readonly storage: KeyValueStorage;
  private state: {
    daily: Map<string, DailyTuple>;
    sleep: Map<string, SleepNight>;
    rings: Map<string, ActivityRing>;
    food: Map<string, FoodEntry>;
    workouts: Map<string, Workout>;
    sets: Map<string, StrengthSet[]>;
    journal: Map<string, JournalEntry>;
    experiments: Map<string, Experiment>;
    profile: Profile;
    imports: ImportRun[];
  } | null = null;

  constructor(storage: KeyValueStorage) {
    this.storage = storage;
  }

  private async load() {
    if (this.state) return this.state;
    const snap = await this.storage.get<Snapshot>(KEY);
    this.state = {
      daily: new Map((snap?.daily ?? []).map((t) => [`${t[0]}|${t[1]}`, t])),
      sleep: new Map((snap?.sleep ?? []).map((s) => [s.date, s])),
      rings: new Map((snap?.rings ?? []).map((r) => [r.date, r])),
      food: new Map((snap?.food ?? []).map((f) => [`${f.source}|${f.external_id}`, f])),
      workouts: new Map((snap?.workouts ?? []).map((w) => [w.id, w])),
      sets: new Map(),
      journal: new Map((snap?.journal ?? []).map((j) => [j.date, j])),
      experiments: new Map((snap?.experiments ?? []).map((e) => [e.id, e])),
      profile: { ...DEFAULT_PROFILE, ...(snap?.profile ?? {}) },
      imports: snap?.imports ?? [],
    };
    for (const s of snap?.sets ?? []) {
      const arr = this.state.sets.get(s.workout_id) ?? [];
      arr.push(s);
      this.state.sets.set(s.workout_id, arr);
    }
    return this.state;
  }

  private async save(): Promise<void> {
    const s = await this.load();
    const snap: Snapshot = {
      version: 1,
      daily: [...s.daily.values()],
      sleep: [...s.sleep.values()],
      rings: [...s.rings.values()],
      food: [...s.food.values()],
      workouts: [...s.workouts.values()],
      sets: [...s.sets.values()].flat(),
      journal: [...s.journal.values()],
      experiments: [...s.experiments.values()],
      profile: s.profile,
      imports: s.imports.slice(0, 100),
    };
    await this.storage.set(KEY, snap);
  }

  async loadAll(): Promise<RawDataset> {
    const s = await this.load();
    return {
      daily: [...s.daily.values()],
      sleep: [...s.sleep.values()],
      workouts: [...s.workouts.values()],
      sets: [...s.sets.values()].flat(),
      rings: [...s.rings.values()],
      food: [...s.food.values()],
      journal: [...s.journal.values()],
      profile: s.profile,
    };
  }

  async persistBatch(batch: NormalizedBatch, onProgress?: ProgressFn): Promise<PersistResult> {
    const s = await this.load();
    for (const r of batch.daily) s.daily.set(`${r.metric}|${r.date}`, [r.metric, r.date, r.value, r.min ?? null, r.max ?? null]);
    for (const r of batch.sleep) s.sleep.set(r.date, r);
    for (const r of batch.rings) s.rings.set(r.date, r);
    for (const r of batch.food) s.food.set(`${r.source}|${r.external_id}`, r);
    for (const w of batch.workouts) mergeWorkout(s.workouts, w, uuid);
    const p = batch.profile;
    if (p) {
      s.profile = {
        ...s.profile,
        birth_date: s.profile.birth_date ?? p.birth_date ?? null,
        sex: s.profile.sex ?? p.sex ?? null,
        height_cm: s.profile.height_cm ?? p.height_cm ?? null,
      };
    }
    await this.save();
    const total = batch.daily.length + batch.sleep.length + batch.rings.length + batch.food.length + batch.workouts.length;
    onProgress?.({ step: 'Сохранение', done: total, total });
    return { daily: batch.daily.length, sleep: batch.sleep.length, rings: batch.rings.length, food: batch.food.length, workouts: batch.workouts.length };
  }

  async persistStrong(workouts: StrongWorkout[], timeZone: string, onProgress?: ProgressFn): Promise<{ workouts: number; sets: number }> {
    const s = await this.load();
    let sets = 0;
    let n = 0;
    for (const w of workouts) {
      const row = strongWorkoutRow(w, timeZone);
      if (!row) continue;
      const id = mergeWorkout(s.workouts, row, uuid);
      const start = s.workouts.get(id)!.start_at;
      s.sets.set(
        id,
        w.sets.map((x) => ({
          workout_id: id,
          performed_at: start,
          exercise: x.exercise,
          exercise_order: x.exercise_order,
          set_order: x.set_order,
          set_type: x.set_type,
          weight_kg: x.weight_kg,
          reps: x.reps,
          distance_km: x.distance_km,
          seconds: x.seconds,
          rpe: x.rpe,
        })),
      );
      sets += w.sets.length;
      n++;
    }
    await this.save();
    onProgress?.({ step: 'Strong', done: n, total: n });
    return { workouts: n, sets };
  }

  async saveProfile(patch: Partial<Profile>): Promise<void> {
    const s = await this.load();
    s.profile = { ...s.profile, ...patch };
    await this.save();
  }

  async saveJournal(entry: JournalEntry): Promise<void> {
    const s = await this.load();
    s.journal.set(entry.date, entry);
    await this.save();
  }

  async listExperiments(): Promise<Experiment[]> {
    return [...(await this.load()).experiments.values()].sort((a, b) => b.start_date.localeCompare(a.start_date));
  }

  async saveExperiment(experiment: ExperimentDraft): Promise<Experiment> {
    const s = await this.load();
    const id = experiment.id ?? uuid();
    const saved: Experiment = { ...experiment, id, created_at: s.experiments.get(id)?.created_at ?? new Date().toISOString() };
    s.experiments.set(id, saved);
    await this.save();
    return saved;
  }

  async deleteExperiment(id: string): Promise<void> {
    const s = await this.load();
    s.experiments.delete(id);
    await this.save();
  }

  async listImports(): Promise<ImportRun[]> {
    return (await this.load()).imports;
  }

  async logImport(run: Omit<ImportRun, 'id'>): Promise<void> {
    const s = await this.load();
    s.imports.unshift({ ...run, id: uuid() });
    await this.save();
  }

  async listTokens(): Promise<ApiToken[]> {
    return [];
  }

  async createToken(): Promise<string> {
    throw new Error('API-токены доступны только с аккаунтом Supabase');
  }

  async revokeToken(): Promise<void> {}

  async listReports(): Promise<AiReport[]> {
    return [];
  }

  async generateReport(): Promise<AiReport> {
    throw new Error('ИИ-разбор работает через Supabase Edge Function — войдите в аккаунт');
  }

  async deleteAll(): Promise<void> {
    await this.storage.del(KEY);
    this.state = null;
  }
}
