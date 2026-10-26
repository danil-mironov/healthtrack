// HealthTrack ingest webhook.
//
// POST https://<project>.supabase.co/functions/v1/ingest
//   Authorization: Bearer ht_…   (or X-API-Key: ht_…) — personal token from the web app
//
// Accepted bodies (auto-detected):
//   * HealthTrack iOS shortcut (text):       "HEALTHTRACK/1" + blocks of Health samples
//   * Strong CSV export:                     text/csv, multipart file, or ?format=strong
//   * Simple JSON for scripts:               { days: [{ date, steps, weight, sleep_hours, … }] }
//   * Health Auto Export REST API JSON (v2): { data: { metrics: [...], workouts: [...] } }
//   * HealthTrack CLI batches:               { format: "healthtrack.batch.v1", batch: {…} }
//
// Every response carries a short Russian `message` the shortcut shows as a notification.

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { isHaePayload, normalizeHae } from '../_shared/hae.ts';
import { persistBatch, persistStrong, type DbLike, type PersistResult } from '../_shared/persist.ts';
import { isShortcutPayload, normalizeShortcut } from '../_shared/shortcut.ts';
import { isShortcutText, parseShortcutText, type ShortcutSync } from '../_shared/shortcut-text.ts';
import { parseStrongCsv } from '../_shared/strong.ts';
import { isValidTimeZone } from '../_shared/time.ts';
import { emptyMeta, type NormalizedBatch } from '../_shared/types.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-api-key, content-type, x-client-info, apikey',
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
  | { kind: 'sync'; text: string }
  | { kind: 'batch'; source: string; batch: NormalizedBatch };

async function detect(req: Request, url: URL): Promise<Detected> {
  const format = (url.searchParams.get('format') ?? '').toLowerCase();
  // Shortcuts may label a text body as a file of any type, so look at the content itself.
  const text = await readText(req);
  if (isShortcutText(text)) return { kind: 'sync', text };
  if (format === 'strong' || /exercise name|упражнение/i.test(text.slice(0, 500))) return { kind: 'strong', text };

  // deno-lint-ignore no-explicit-any
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Неизвестный формат: ожидались данные Быстрой команды HealthTrack, CSV из Strong или JSON');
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

/**
 * Strong sessions arrive as CSV without heart rate or calories. Once the phone sends the watch
 * samples of those hours, fill them in for workouts inside the shortcut's window.
 */
async function fillWorkoutStats(admin: SupabaseClient, userId: string, sync: ShortcutSync): Promise<number> {
  if (!sync.since) return 0;
  const { data, error } = await admin
    .from('workouts')
    .select('id, start_at, end_at, tz_offset_min, avg_hr, active_kcal, metadata')
    .eq('user_id', userId)
    .gte('start_at', new Date(sync.since.ms).toISOString())
    .lte('start_at', new Date(sync.now?.ms ?? Date.now()).toISOString())
    .or('avg_hr.is.null,active_kcal.is.null');
  if (error) throw new Error(`workouts: ${error.message}`);
  let filled = 0;
  for (const w of data ?? []) {
    if (!w.end_at) continue;
    const stats = sync.workoutStats(Date.parse(w.start_at), Date.parse(w.end_at), w.tz_offset_min ?? 0);
    const patch: Record<string, unknown> = {};
    const metadata = { ...(w.metadata ?? {}) };
    if (w.avg_hr === null && stats.avg_hr !== null) {
      Object.assign(patch, { avg_hr: stats.avg_hr, min_hr: stats.min_hr, max_hr: stats.max_hr });
      metadata.hr_derived = true;
    }
    if (w.active_kcal === null && stats.active_kcal !== null) {
      patch.active_kcal = stats.active_kcal;
      metadata.kcal_derived = true;
    }
    if (!Object.keys(patch).length) continue;
    const { error: upErr } = await admin.from('workouts').update({ ...patch, metadata }).eq('id', w.id).eq('user_id', userId);
    if (upErr) throw new Error(`workouts: ${upErr.message}`);
    filled++;
  }
  return filled;
}

const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10;
  const m100 = n % 100;
  return `${n} ${m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many}`;
};

function syncMessage(sync: ShortcutSync, saved: PersistResult, filled: number): string {
  const days = new Set(sync.batch.daily.map((d) => d.date)).size;
  if (!days && !saved.sleep && !saved.food) return 'Новых данных нет';
  const parts = [plural(days, 'день', 'дня', 'дней')];
  if (saved.sleep) parts.push(plural(saved.sleep, 'ночь сна', 'ночи сна', 'ночей сна'));
  if (saved.food) parts.push(plural(saved.food, 'приём пищи', 'приёма пищи', 'приёмов пищи'));
  if (filled) parts.push(`пульс и калории для ${plural(filled, 'тренировки', 'тренировок', 'тренировок')}`);
  const warn = sync.batch.meta.warnings.length ? '. Есть предупреждения — см. «Источники»' : '';
  return `Синхронизировано: ${parts.join(', ')}${warn}`;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method === 'GET') {
    return json({ ok: true, service: 'healthtrack-ingest', formats: ['healthtrack-shortcut', 'strong-csv', 'json-days', 'health-auto-export', 'healthtrack.batch.v1'] });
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
    const source = detected.kind === 'strong' ? 'strong_csv' : detected.kind === 'sync' ? 'shortcut' : detected.source;
    const { data: run } = await admin
      .from('import_runs')
      .insert({ user_id: userId, source, method: detected.kind === 'batch' && source === 'cli' ? 'cli' : 'webhook' })
      .select('id')
      .single();
    runId = run?.id ?? null;

    let stats: Record<string, unknown>;
    let message: string;
    if (detected.kind === 'strong') {
      const parsed = parseStrongCsv(detected.text);
      if (!parsed.workouts.length) throw new HttpError(400, parsed.warnings.join('; ') || 'В CSV нет тренировок');
      const tz = await userTimeZone(admin, userId);
      const res = await persistStrong(admin as unknown as DbLike, userId, parsed.workouts, tz);
      stats = { ...res, warnings: parsed.warnings, from: parsed.workouts[0].local_start.slice(0, 10), to: parsed.workouts.at(-1)!.local_start.slice(0, 10) };
      message = `Strong: ${plural(res.workouts, 'тренировка', 'тренировки', 'тренировок')}, ${plural(res.sets, 'подход', 'подхода', 'подходов')}`;
    } else if (detected.kind === 'sync') {
      const sync = parseShortcutText(detected.text, { timeZone: await userTimeZone(admin, userId) });
      const res = await persistBatch(admin as unknown as DbLike, userId, sync.batch);
      const filled = await fillWorkoutStats(admin, userId, sync);
      const m = sync.batch.meta;
      stats = {
        ...res,
        workouts_filled: filled,
        from: m.firstDate,
        to: m.lastDate,
        since: sync.since ? new Date(sync.since.ms).toISOString() : null,
        records: m.records,
        sources: m.sources,
        blocks: sync.blocks,
        ignored: m.ignored,
        skipped: m.skippedTypes,
        warnings: m.warnings,
      };
      message = syncMessage(sync, res, filled);
    } else {
      const res = await persistBatch(admin as unknown as DbLike, userId, detected.batch);
      const m = detected.batch.meta;
      stats = { ...res, from: m.firstDate, to: m.lastDate, records: m.records, ignored: m.ignored, skipped: m.skippedTypes, warnings: m.warnings };
      message = `Сохранено: ${plural(res.daily, 'значение', 'значения', 'значений')}`;
    }

    await Promise.all([
      runId && admin.from('import_runs').update({ status: 'success', finished_at: new Date().toISOString(), stats }).eq('id', runId),
      admin.from('api_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', tok.id),
    ]);
    return json({ ok: true, message, ...stats });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    const message = e instanceof Error ? e.message : String(e);
    if (runId) await admin.from('import_runs').update({ status: 'error', finished_at: new Date().toISOString(), error: message }).eq('id', runId);
    return json({ ok: false, error: message, message: `Ошибка: ${message}` }, status);
  }
});
