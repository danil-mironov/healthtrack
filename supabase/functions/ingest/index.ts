// HealthTrack ingest webhook.
//
// POST https://<project>.supabase.co/functions/v1/ingest
//   Authorization: Bearer ht_…   (or X-API-Key: ht_…) — personal token from the web app
//
// Accepted bodies (auto-detected):
//   * HealthTrack iPhone app:                { format: "healthtrack.app.v1", range, daily, samples, … }
//   * Strong CSV export:                     text/csv, multipart file, or ?format=strong
//   * Simple JSON for scripts:               { days: [{ date, steps, weight, sleep_hours, … }] }
//   * Health Auto Export REST API JSON (v2): { data: { metrics: [...], workouts: [...] } }
//   * HealthTrack CLI batches:               { format: "healthtrack.batch.v1", batch: {…} }
//
// Every response carries a short Russian `message` the app shows to the user. A sync from the
// iPhone app that brings this morning's data may also carry `alert`: early signs of illness or
// poor recovery, which the app shows as a notification.

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { isAppPayload, normalizeAppPayload } from '../_shared/app-sync.ts';
import { assessNight, SIGNAL_METRICS, type NightlySeries, type SignalMetric } from '../_shared/early-warning.ts';
import { isHaePayload, normalizeHae } from '../_shared/hae.ts';
import { persistBatch, persistStrong, type DbLike, type PersistResult } from '../_shared/persist.ts';
import { isShortcutPayload, normalizeShortcut } from '../_shared/shortcut.ts';
import { parseStrongCsv } from '../_shared/strong.ts';
import { addDays, isValidTimeZone, todayKey } from '../_shared/time.ts';
import { emptyMeta, type NormalizedBatch } from '../_shared/types.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-api-key, content-type, x-client-info, apikey, x-healthtrack-client',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

const MAX_BODY_BYTES = 50 * 1024 * 1024;

function json(body: Record<string, unknown>, status = 200): Response {
  if (!('message' in body) && typeof body.error === 'string') body = { ...body, message: `Ошибка: ${body.error}` };
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function serviceKey(): string {
  const keys = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (keys) {
    try {
      const key = JSON.parse(keys).default;
      if (key) return key;
    } catch {
      // fall through to the legacy variable
    }
  }
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!legacy) throw new Error('Service role key is not available to the function');
  return legacy;
}

async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function extractToken(req: Request): string | null {
  const auth = req.headers.get('authorization');
  if (auth && /^bearer\s+/i.test(auth)) {
    const t = auth.replace(/^bearer\s+/i, '').trim();
    if (t.startsWith('ht_')) return t;
  }
  return req.headers.get('x-api-key')?.trim() || req.headers.get('x-ingest-token')?.trim() || null;
}

async function readText(req: Request): Promise<string> {
  const type = req.headers.get('content-type') ?? '';
  if (type.includes('multipart/form-data')) {
    const form = await req.formData();
    for (const value of form.values()) {
      if (typeof value !== 'string') return await value.text();
    }
    const first = [...form.values()][0];
    return typeof first === 'string' ? first : '';
  }
  return await req.text();
}

type Detected =
  | { kind: 'strong'; text: string }
  | { kind: 'batch'; source: string; batch: NormalizedBatch };

async function detect(req: Request, url: URL): Promise<Detected> {
  const format = (url.searchParams.get('format') ?? '').toLowerCase();
  // Files shared from other apps may arrive with any content type: look at the content itself.
  const text = await readText(req);
  if (format === 'strong' || /exercise name|упражнение/i.test(text.slice(0, 500))) return { kind: 'strong', text };

  // deno-lint-ignore no-explicit-any
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Неизвестный формат: ожидались данные приложения HealthTrack, CSV из Strong или JSON');
  }
  if (isAppPayload(body)) {
    try {
      return { kind: 'batch', source: 'ios_app', batch: normalizeAppPayload(body) };
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : String(e));
    }
  }
  if (body?.format === 'healthtrack.batch.v1' && body.batch) {
    const b = body.batch as Partial<NormalizedBatch>;
    return {
      kind: 'batch',
      source: String(body.source ?? 'cli'),
      batch: {
        daily: b.daily ?? [],
        sleep: b.sleep ?? [],
        workouts: b.workouts ?? [],
        rings: b.rings ?? [],
        food: b.food ?? [],
        profile: b.profile,
        meta: b.meta ?? emptyMeta(),
      },
    };
  }
  if (isHaePayload(body)) {
    const aggregation = (req.headers.get('automation-aggregation') ?? url.searchParams.get('aggregation') ?? '').toLowerCase();
    const summarized = !/^(none|off|false|no|raw)$/.test(aggregation);
    return { kind: 'batch', source: 'health_auto_export', batch: normalizeHae(body, { summarized }) };
  }
  if (isShortcutPayload(body)) return { kind: 'batch', source: 'json', batch: normalizeShortcut(body) };
  throw new HttpError(400, 'Неизвестный формат JSON. Поддерживаются {days:[…]}, Health Auto Export и HealthTrack CLI.');
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function userTimeZone(admin: SupabaseClient, userId: string): Promise<string> {
  const { data } = await admin.from('profiles').select('timezone').eq('id', userId).maybeSingle();
  const tz = data?.timezone;
  return tz && isValidTimeZone(tz) ? tz : 'UTC';
}

const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10;
  const m100 = n % 100;
  return `${n} ${m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many}`;
};

function appMessage(batch: NormalizedBatch, saved: PersistResult): string {
  const days = new Set(batch.daily.map((d) => d.date)).size;
  if (!days && !saved.sleep && !saved.workouts && !saved.food) return 'Новых данных нет';
  const parts = [plural(days, 'день', 'дня', 'дней')];
  if (saved.sleep) parts.push(plural(saved.sleep, 'ночь сна', 'ночи сна', 'ночей сна'));
  if (saved.workouts) parts.push(plural(saved.workouts, 'тренировка', 'тренировки', 'тренировок'));
  if (saved.food) parts.push(plural(saved.food, 'запись питания', 'записи питания', 'записей питания'));
  return `Синхронизировано: ${parts.join(', ')}`;
}

/**
 * After a sync that brought this morning's data: a notification-worthy sign of illness or poor
 * recovery for the night that ended today (see _shared/early-warning.ts), or null.
 */
async function morningAlert(admin: SupabaseClient, userId: string, lastDate: string | undefined) {
  const tz = await userTimeZone(admin, userId);
  const today = todayKey(tz);
  if (lastDate !== today) return null;
  const [{ data: rows, error }, { data: workouts }] = await Promise.all([
    admin.from('daily_metrics').select('metric, date, value').eq('user_id', userId).in('metric', SIGNAL_METRICS).gte('date', addDays(today, -70)).lte('date', today),
    admin.from('workouts').select('local_start, duration_min').eq('user_id', userId).gte('local_start', addDays(today, -27)),
  ]);
  if (error || !rows) return null;
  const series: NightlySeries = {};
  for (const r of rows) {
    const m = (series[r.metric as SignalMetric] ??= new Map()) as Map<string, number>;
    m.set(String(r.date), Number(r.value));
  }
  let loadRatio: number | null = null;
  if (workouts?.length) {
    const minutes = (from: string) => workouts.filter((w) => String(w.local_start).slice(0, 10) >= from).reduce((a, w) => a + (Number(w.duration_min) || 0), 0);
    const chronicWeek = minutes(addDays(today, -27)) / 4;
    if (chronicWeek > 0) loadRatio = minutes(addDays(today, -6)) / chronicWeek;
  }
  const a = assessNight(series, today, { loadRatio });
  return a && a.level === 'warning' ? { date: a.date, kind: a.kind, title: a.title, body: a.body } : null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method === 'GET') {
    return json({ ok: true, service: 'healthtrack-ingest', formats: ['healthtrack.app.v1', 'strong-csv', 'json-days', 'health-auto-export', 'healthtrack.batch.v1'] });
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const length = Number(req.headers.get('content-length') ?? 0);
  if (length > MAX_BODY_BYTES) return json({ error: 'Слишком большой запрос: отправляйте меньше дней за раз' }, 413);

  const token = extractToken(req);
  if (!token) return json({ error: 'Нужен токен: Authorization: Bearer ht_… или X-API-Key' }, 401);

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: tok, error: tokErr } = await admin
    .from('api_tokens')
    .select('id, user_id, revoked_at')
    .eq('token_hash', await sha256Hex(token))
    .maybeSingle();
  if (tokErr) return json({ error: tokErr.message }, 500);
  if (!tok || tok.revoked_at) return json({ error: 'Недействительный токен' }, 401);
  const userId: string = tok.user_id;
  const url = new URL(req.url);

  let runId: string | null = null;
  try {
    const detected = await detect(req, url);
    const source = detected.kind === 'strong' ? 'strong_csv' : detected.source;
    const fromApp = source === 'ios_app' || /^ios/i.test(req.headers.get('x-healthtrack-client') ?? '');
    const { data: run } = await admin
      .from('import_runs')
      .insert({ user_id: userId, source, method: source === 'cli' ? 'cli' : fromApp ? 'app' : 'webhook' })
      .select('id')
      .single();
    runId = run?.id ?? null;

    let stats: Record<string, unknown>;
    let message: string;
    let alert: Awaited<ReturnType<typeof morningAlert>> = null;
    if (detected.kind === 'strong') {
      const parsed = parseStrongCsv(detected.text);
      if (!parsed.workouts.length) throw new HttpError(400, parsed.warnings.join('; ') || 'В CSV нет тренировок');
      const tz = await userTimeZone(admin, userId);
      const res = await persistStrong(admin as unknown as DbLike, userId, parsed.workouts, tz);
      stats = { ...res, warnings: parsed.warnings, from: parsed.workouts[0].local_start.slice(0, 10), to: parsed.workouts.at(-1)!.local_start.slice(0, 10) };
      message = `Strong: ${plural(res.workouts, 'тренировка', 'тренировки', 'тренировок')}, ${plural(res.sets, 'подход', 'подхода', 'подходов')}`;
    } else {
      const app = detected.source === 'ios_app';
      const res = await persistBatch(admin as unknown as DbLike, userId, detected.batch, undefined, { replaceFoodDays: app });
      const m = detected.batch.meta;
      stats = { ...res, from: m.firstDate, to: m.lastDate, records: m.records, sources: m.sources, ignored: m.ignored, skipped: m.skippedTypes, warnings: m.warnings };
      message = app ? appMessage(detected.batch, res) : `Сохранено: ${plural(res.daily, 'значение', 'значения', 'значений')}`;
      if (app) {
        try {
          alert = await morningAlert(admin, userId, m.lastDate);
        } catch (e) {
          console.warn('morning alert failed', e);
        }
      }
    }

    await Promise.all([
      runId && admin.from('import_runs').update({ status: 'success', finished_at: new Date().toISOString(), stats }).eq('id', runId),
      admin.from('api_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', tok.id),
    ]);
    return json({ ok: true, message, ...stats, ...(alert ? { alert } : {}) });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    const message = e instanceof Error ? e.message : String(e);
    if (runId) await admin.from('import_runs').update({ status: 'error', finished_at: new Date().toISOString(), error: message }).eq('id', runId);
    return json({ ok: false, error: message, message: `Ошибка: ${message}` }, status);
  }
});
