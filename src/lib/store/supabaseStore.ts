import type { SupabaseClient } from '@supabase/supabase-js';
import { persistBatch, persistStrong, type DbLike, type PersistResult } from '@shared/persist.ts';
import type { StrongWorkout } from '@shared/strong.ts';
import type { NormalizedBatch } from '@shared/types.ts';
import type {
  AiReport,
  ApiToken,
  DailyTuple,
  DataStore,
  Experiment,
  ExperimentDraft,
  ImportRun,
  JournalEntry,
  Profile,
  ProgressFn,
  RawDataset,
  StrengthSet,
} from '../data/types.ts';
import { DEFAULT_PROFILE } from '../data/types.ts';

const PAGE = 1000;

function fail(error: { message: string } | null, what: string): void {
  if (error) throw new Error(`${what}: ${error.message}`);
}

async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const b64 = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `ht_${b64}`;
}

type SetTuple = [string, string, string, number, number, StrengthSet['set_type'], number | null, number | null, number | null, number | null, number | null];

export class SupabaseStore implements DataStore {
  readonly kind = 'supabase' as const;
  private readonly db: SupabaseClient;
  private readonly userId: string;

  constructor(db: SupabaseClient, userId: string) {
    this.db = db;
    this.userId = userId;
  }

  /** Reads a whole table in pages (the Data API caps responses at max_rows). */
  private async selectAll<T>(table: string, order: string): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await this.db.from(table).select('*').order(order).range(from, from + PAGE - 1);
      fail(error, table);
      out.push(...((data ?? []) as T[]));
      if (!data || data.length < PAGE) return out;
    }
  }

  async loadAll(): Promise<RawDataset> {
    const [daily, sets, sleep, workouts, rings, food, journal, profileRes] = await Promise.all([
      this.db.rpc('get_daily_metrics'),
      this.db.rpc('get_strength_sets'),
      this.selectAll<RawDataset['sleep'][number]>('sleep_nights', 'date'),
      this.selectAll<RawDataset['workouts'][number]>('workouts', 'start_at'),
      this.selectAll<RawDataset['rings'][number]>('activity_rings', 'date'),
      this.selectAll<RawDataset['food'][number]>('food_entries', 'date'),
      this.selectAll<JournalEntry>('journal_entries', 'date'),
      this.db.from('profiles').select('*').eq('id', this.userId).maybeSingle(),
    ]);
    fail(daily.error, 'daily_metrics');
    fail(sets.error, 'strength_sets');
    fail(profileRes.error, 'profiles');

    const profile: Profile = { ...DEFAULT_PROFILE, ...(profileRes.data ?? {}), id: this.userId };
    for (const k of ['height_cm', 'goal_weight_kg', 'goal_sleep_hours'] as const) {
      if (profile[k] !== null && profile[k] !== undefined) (profile as unknown as Record<string, number>)[k] = Number(profile[k]);
    }
    // First visit: adopt the browser's time zone instead of the UTC default.
    const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (profileRes.data && profile.timezone === 'UTC' && browserTz && browserTz !== 'UTC') {
      profile.timezone = browserTz;
      void this.saveProfile({ timezone: browserTz });
    }

    return {
      daily: (daily.data ?? []) as DailyTuple[],
      sets: ((sets.data ?? []) as SetTuple[]).map((t) => ({
        workout_id: t[0],
        performed_at: t[1],
        exercise: t[2],
        exercise_order: t[3],
        set_order: t[4],
        set_type: t[5],
        weight_kg: t[6],
        reps: t[7],
        distance_km: t[8],
        seconds: t[9],
        rpe: t[10],
      })),
      sleep,
      workouts,
      rings,
      food,
      journal: journal.map((j) => ({ ...j, tags: j.tags ?? [] })),
      profile,
    };
  }

  persistBatch(batch: NormalizedBatch, onProgress?: ProgressFn): Promise<PersistResult> {
    return persistBatch(this.db as unknown as DbLike, this.userId, batch, onProgress);
  }

  persistStrong(workouts: StrongWorkout[], timeZone: string, onProgress?: ProgressFn) {
    return persistStrong(this.db as unknown as DbLike, this.userId, workouts, timeZone, onProgress);
  }

  async saveProfile(patch: Partial<Profile>): Promise<void> {
    const { id: _id, ...rest } = patch;
    const { error } = await this.db.from('profiles').upsert({ ...rest, id: this.userId });
    fail(error, 'profiles');
  }

  async saveJournal(entry: JournalEntry): Promise<void> {
    const { error } = await this.db.from('journal_entries').upsert({ ...entry, user_id: this.userId }, { onConflict: 'user_id,date' });
    fail(error, 'journal');
  }

  async listExperiments(): Promise<Experiment[]> {
    const { data, error } = await this.db.from('experiments').select('*').order('start_date', { ascending: false });
    fail(error, 'experiments');
    return (data ?? []) as Experiment[];
  }

  async saveExperiment(experiment: ExperimentDraft): Promise<Experiment> {
    const { data, error } = await this.db
      .from('experiments')
      .upsert({ ...experiment, user_id: this.userId })
      .select()
      .single();
    fail(error, 'experiments');
    return data as Experiment;
  }

  async deleteExperiment(id: string): Promise<void> {
    const { error } = await this.db.from('experiments').delete().eq('id', id);
    fail(error, 'experiments');
  }

  async listImports(): Promise<ImportRun[]> {
    const { data, error } = await this.db.from('import_runs').select('*').order('started_at', { ascending: false }).limit(50);
    fail(error, 'import_runs');
    return (data ?? []) as ImportRun[];
  }

  async logImport(run: Omit<ImportRun, 'id'>): Promise<void> {
    const { error } = await this.db.from('import_runs').insert({ ...run, user_id: this.userId });
    fail(error, 'import_runs');
  }

  async listTokens(): Promise<ApiToken[]> {
    const { data, error } = await this.db
      .from('api_tokens')
      .select('id, name, token_prefix, created_at, last_used_at, revoked_at')
      .order('created_at', { ascending: false });
    fail(error, 'api_tokens');
    return (data ?? []) as ApiToken[];
  }

  async createToken(name: string): Promise<string> {
    const token = randomToken();
    const { error } = await this.db.from('api_tokens').insert({
      user_id: this.userId,
      name,
      token_hash: await sha256Hex(token),
      token_prefix: token.slice(0, 10),
    });
    fail(error, 'api_tokens');
    return token;
  }

  async revokeToken(id: string): Promise<void> {
    const { error } = await this.db.from('api_tokens').update({ revoked_at: new Date().toISOString() }).eq('id', id);
    fail(error, 'api_tokens');
  }

  async listReports(): Promise<AiReport[]> {
    const { data, error } = await this.db.from('ai_reports').select('*').order('created_at', { ascending: false }).limit(20);
    fail(error, 'ai_reports');
    return (data ?? []) as AiReport[];
  }

  async generateReport(summary: unknown): Promise<AiReport> {
    const { data, error } = await this.db.functions.invoke('ai-coach', { body: { summary } });
    if (error) {
      let message = error.message;
      try {
        const body = await (error as { context?: Response }).context?.json();
        if (body?.error) message = body.error;
      } catch {
        // keep the generic message
      }
      throw new Error(message);
    }
    return (data as { report: AiReport }).report;
  }

  async deleteAll(): Promise<void> {
    const { error } = await this.db.rpc('delete_my_data', { p_scope: 'all' });
    fail(error, 'delete');
  }
}
