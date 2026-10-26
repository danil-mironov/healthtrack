import type { ActivityRingRow, FoodEntryRow, NormalizedBatch, SleepNightRow, WorkoutRow } from '@shared/types.ts';
import type { PersistProgress, PersistResult } from '@shared/persist.ts';
import type { StrongWorkout } from '@shared/strong.ts';

export interface Profile {
  id: string | null;
  display_name: string | null;
  birth_date: string | null;
  sex: 'male' | 'female' | null;
  height_cm: number | null;
  timezone: string;
  goal_weight_kg: number | null;
  goal_steps: number;
  goal_sleep_hours: number;
  goal_exercise_min: number;
  goal_active_kcal: number | null;
  goal_kcal: number | null;
  goal_protein_g: number | null;
  goal_workouts_per_week: number;
}

export const DEFAULT_PROFILE: Profile = {
  id: null,
  display_name: null,
  birth_date: null,
  sex: null,
  height_cm: null,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  goal_weight_kg: null,
  goal_steps: 10000,
  goal_sleep_hours: 8,
  goal_exercise_min: 30,
  goal_active_kcal: null,
  goal_kcal: null,
  goal_protein_g: null,
  goal_workouts_per_week: 3,
};

export interface Workout extends WorkoutRow {
  id: string;
}

export interface StrengthSet {
  workout_id: string;
  performed_at: string;
  exercise: string;
  exercise_order: number;
  set_order: number;
  set_type: 'normal' | 'warmup' | 'drop' | 'failure';
  weight_kg: number | null;
  reps: number | null;
  distance_km: number | null;
  seconds: number | null;
  rpe: number | null;
}

export type FoodEntry = FoodEntryRow;
export type SleepNight = SleepNightRow;
/** `estimated`: rebuilt from daily metrics for days the shortcut synced (it cannot read rings). */
export type ActivityRing = ActivityRingRow & { estimated?: boolean };

export interface JournalEntry {
  date: string;
  mood: number | null;
  energy: number | null;
  stress: number | null;
  tags: string[];
  note: string | null;
}

/** A rule kept for a few weeks, compared with the same number of days before it. */
export interface Experiment {
  id: string;
  title: string;
  hypothesis: string | null;
  /** Key of the template it was made from. */
  template: string | null;
  start_date: string;
  end_date: string;
  metrics: string[];
  /** Days the rule was broken: left out of the comparison. */
  skip_dates: string[];
  status: 'active' | 'finished' | 'abandoned';
  created_at: string;
}

export type ExperimentDraft = Omit<Experiment, 'id' | 'created_at'> & { id?: string };

export interface ImportRun {
  id: string;
  source: string;
  method: 'upload' | 'webhook' | 'cli' | 'app';
  status: 'running' | 'success' | 'error';
  started_at: string;
  finished_at: string | null;
  stats: Record<string, unknown>;
  error: string | null;
}

export interface ApiToken {
  id: string;
  name: string;
  token_prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface AiReport {
  id: string;
  created_at: string;
  period_start: string;
  period_end: string;
  model: string;
  content: string;
}

/** Compact daily metric tuple: [metric, date, value, min, max] */
export type DailyTuple = [string, string, number, number | null, number | null];

export interface RawDataset {
  daily: DailyTuple[];
  sleep: SleepNight[];
  workouts: Workout[];
  sets: StrengthSet[];
  rings: ActivityRing[];
  food: FoodEntry[];
  journal: JournalEntry[];
  profile: Profile;
}

export type ProgressFn = (p: PersistProgress) => void;

/** Persistence backend: Supabase (account) or the browser (local mode). */
export interface DataStore {
  readonly kind: 'supabase' | 'local';
  loadAll(): Promise<RawDataset>;
  persistBatch(batch: NormalizedBatch, onProgress?: ProgressFn): Promise<PersistResult>;
  persistStrong(workouts: StrongWorkout[], timeZone: string, onProgress?: ProgressFn): Promise<{ workouts: number; sets: number }>;
  saveProfile(patch: Partial<Profile>): Promise<void>;
  saveJournal(entry: JournalEntry): Promise<void>;
  listExperiments(): Promise<Experiment[]>;
  saveExperiment(experiment: ExperimentDraft): Promise<Experiment>;
  deleteExperiment(id: string): Promise<void>;
  listImports(): Promise<ImportRun[]>;
  logImport(run: Omit<ImportRun, 'id'>): Promise<void>;
  listTokens(): Promise<ApiToken[]>;
  createToken(name: string): Promise<string>;
  revokeToken(id: string): Promise<void>;
  listReports(): Promise<AiReport[]>;
  generateReport(summary: unknown): Promise<AiReport>;
  deleteAll(): Promise<void>;
}
