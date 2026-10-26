// HealthTrack ingest webhook.
//
// POST https://<project>.supabase.co/functions/v1/ingest
//   Authorization: Bearer ht_…   (or X-API-Key: ht_…) — personal token from the web app
//
// Accepted bodies (auto-detected):
//   * Health Auto Export REST API JSON (v2): { data: { metrics: [...], workouts: [...] } }
//   * iOS Shortcuts / custom JSON:           { days: [{ date, steps, weight, sleep_hours, … }] }
//   * Strong CSV export:                     text/csv, multipart file, or ?format=strong
//   * HealthTrack CLI batches:               { format: "healthtrack.batch.v1", batch: {…} }

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { isHaePayload, normalizeHae } from '../_shared/hae.ts';
import { persistBatch, persistStrong, type DbLike } from '../_shared/persist.ts';
import { isShortcutPayload, normalizeShortcut } from '../_shared/shortcut.ts';
import { parseStrongCsv } from '../_shared/strong.ts';
import { isValidTimeZone } from '../_shared/time.ts';
import { emptyMeta, type NormalizedBatch } from '../_shared/types.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-api-key, content-type, x-client-info, apikey',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

const MAX_BODY_BYTES = 50 * 1024 * 1024;

function json(body: unknown, status = 200): Response {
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
  const type = (req.headers.get('content-type') ?? '').toLowerCase();
  const isCsv = format === 'strong' || type.includes('text/csv') || type.includes('multipart/form-data') || type.includes('text/plain');
  if (isCsv) {
    const text = await readText(req);
    if (/exercise name/i.test(text.slice(0, 500)) || format === 'strong') return { kind: 'strong', text };
    throw new HttpError(400, 'Неизвестный CSV: поддерживается экспорт Strong');
  }

  // deno-lint-ignore no-explicit-any
  let body: any;
  try {
    body = await req.json();
  } catch {
    throw new HttpError(400, 'Ожидался JSON или CSV');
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
  if (isShortcutPayload(body)) return { kind: 'batch', source: 'shortcut', batch: normalizeShortcut(body) };
  throw new HttpError(400, 'Неизвестный формат JSON. Поддерживаются Health Auto Export, iOS Shortcuts ({days:[…]}) и HealthTrack CLI.');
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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method === 'GET') {
    return json({ ok: true, service: 'healthtrack-ingest', formats: ['health-auto-export', 'shortcut-json', 'strong-csv', 'healthtrack.batch.v1'] });
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const length = Number(req.headers.get('content-length') ?? 0);
  if (length > MAX_BODY_BYTES) return json({ error: 'Слишком большой запрос: включите Batch Requests в Health Auto Export' }, 413);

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
    const { data: run } = await admin
      .from('import_runs')
      .insert({ user_id: userId, source, method: detected.kind === 'batch' && source === 'cli' ? 'cli' : 'webhook' })
      .select('id')
      .single();
    runId = run?.id ?? null;

    let stats: Record<string, unknown>;
    if (detected.kind === 'strong') {
      const parsed = parseStrongCsv(detected.text);
      if (!parsed.workouts.length) throw new HttpError(400, parsed.warnings.join('; ') || 'В CSV нет тренировок');
      const tz = await userTimeZone(admin, userId);
      const res = await persistStrong(admin as unknown as DbLike, userId, parsed.workouts, tz);
      stats = { ...res, warnings: parsed.warnings, from: parsed.workouts[0].local_start.slice(0, 10), to: parsed.workouts.at(-1)!.local_start.slice(0, 10) };
    } else {
      const res = await persistBatch(admin as unknown as DbLike, userId, detected.batch);
      const m = detected.batch.meta;
      stats = { ...res, from: m.firstDate, to: m.lastDate, records: m.records, skipped: m.skippedTypes, warnings: m.warnings };
    }

    await Promise.all([
      runId && admin.from('import_runs').update({ status: 'success', finished_at: new Date().toISOString(), stats }).eq('id', runId),
      admin.from('api_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', tok.id),
    ]);
    return json({ ok: true, ...stats });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    const message = e instanceof Error ? e.message : String(e);
    if (runId) await admin.from('import_runs').update({ status: 'error', finished_at: new Date().toISOString(), error: message }).eq('id', runId);
    return json({ ok: false, error: message }, status);
  }
});
