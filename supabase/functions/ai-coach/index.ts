// AI weekly review: turns the aggregated health summary (built in the browser — no raw samples)
// into a personal review with priorities for the next week, and stores it in ai_reports.
//
// Secrets: supabase secrets set ANTHROPIC_API_KEY=sk-ant-…
// Optional: AI_COACH_MODEL (default claude-opus-5-5), AI_COACH_EFFORT (default medium),
//           AI_COACH_DAILY_LIMIT (default 5).

import Anthropic from 'npm:@anthropic-ai/sdk@^1.3.0';
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const MODEL = Deno.env.get('AI_COACH_MODEL') ?? 'claude-opus-5-5';
const EFFORT = (Deno.env.get('AI_COACH_EFFORT') ?? 'medium') as 'low' | 'medium' | 'high' | 'xhigh' | 'max';
const DAILY_LIMIT = Number(Deno.env.get('AI_COACH_DAILY_LIMIT') ?? 5);
const MAX_SUMMARY_BYTES = 40_000;

const SYSTEM = `Ты — персональный тренер и специалист по восстановлению. Тебе передают сводку данных человека из Apple Health, Apple Watch, FatSecret, умных весов и приложения Strong: средние за последнюю неделю и за предыдущие 4 недели, тренды веса, готовность к нагрузке, силовые тренировки по мышечным группам, найденные корреляции и автоматические рекомендации.

Напиши еженедельный разбор на русском языке, обращаясь на «вы». Цель — чтобы человек за 2 минуты понял, как прошла неделя, и знал 3–5 конкретных действий на следующую.

Структура (Markdown):
## Итог недели — 2–3 предложения с главным.
## Что получилось — 2–4 пункта с цифрами из сводки.
## Что улучшить — 2–4 пункта: проблема → почему важно → что сделать.
## План на неделю — 3–5 приоритетных действий с измеримыми целями (шаги, часы сна, граммы белка, подходы на группу мышц, время отбоя и т. п.).
## На что обратить внимание — только если есть тревожные сигналы (резкий рост пульса покоя, падение HRV вместе с температурой, слишком быстрая потеря веса и т. п.); подскажи, когда стоит обратиться к врачу.

Опирайся только на данные из сводки и не выдумывай цифры. Если данных мало или они противоречивы (например, неполный дневник питания), скажи об этом прямо. Связывай показатели между собой: сон ↔ HRV и пульс покоя, нагрузка ↔ восстановление, питание ↔ вес и силовой прогресс. Не предлагай калорийность ниже базового обмена. Объём — до 450 слов. Это не медицинская консультация.`;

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
      // fall back to the legacy variable
    }
  }
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!legacy) throw new Error('Service role key is not available to the function');
  return legacy;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const jwt = (req.headers.get('authorization') ?? '').replace(/^bearer\s+/i, '').trim();
  if (!jwt) return json({ error: 'Нужна авторизация' }, 401);

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
  const user = userData?.user;
  if (userErr || !user) return json({ error: 'Сессия недействительна — войдите заново' }, 401);

  if (!Deno.env.get('ANTHROPIC_API_KEY')) {
    return json({ error: 'ИИ-разбор не настроен: добавьте секрет ANTHROPIC_API_KEY (supabase secrets set ANTHROPIC_API_KEY=…)' }, 503);
  }

  const raw = await req.text();
  if (raw.length > MAX_SUMMARY_BYTES) return json({ error: 'Слишком большая сводка' }, 413);
  let summary: Record<string, unknown>;
  try {
    summary = JSON.parse(raw).summary;
    if (!summary || typeof summary !== 'object') throw new Error('no summary');
  } catch {
    return json({ error: 'Ожидалось тело { "summary": { … } }' }, 400);
  }

  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { count } = await admin.from('ai_reports').select('id', { count: 'exact', head: true }).eq('user_id', user.id).gte('created_at', since);
  if ((count ?? 0) >= DAILY_LIMIT) return json({ error: `Лимит — ${DAILY_LIMIT} разборов в сутки. Попробуйте завтра.` }, 429);

  const anthropic = new Anthropic();
  try {
    const response = await anthropic.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      // Thinking stays adaptive (always on for this model); effort sets its depth.
      output_config: { effort: EFFORT },
      // If a safety classifier declines, retry server-side on Anthropic's recommended fallback.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      messages: [{ role: 'user', content: `Сводка данных (JSON):\n${JSON.stringify(summary)}` }],
    });

    if (response.stop_reason === 'refusal') {
      return json({ error: 'Модель отказалась отвечать на этот запрос. Попробуйте позже.' }, 422);
    }
    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    if (!text) return json({ error: 'Пустой ответ модели' }, 502);

    const today = typeof summary.date === 'string' ? summary.date : new Date().toISOString().slice(0, 10);
    const start = new Date(Date.parse(today) - 6 * 86_400_000).toISOString().slice(0, 10);
    const { data: report, error } = await admin
      .from('ai_reports')
      .insert({
        user_id: user.id,
        period_start: start,
        period_end: today,
        model: response.model,
        content: response.stop_reason === 'max_tokens' ? `${text}\n\n_(ответ обрезан)_` : text,
        usage: response.usage,
      })
      .select('id, created_at, period_start, period_end, model, content')
      .single();
    if (error) return json({ error: error.message }, 500);
    return json({ report });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return json({ error: 'Anthropic API: превышен лимит запросов, попробуйте через минуту' }, 429);
    if (e instanceof Anthropic.AuthenticationError) return json({ error: 'Неверный ANTHROPIC_API_KEY' }, 500);
    if (e instanceof Anthropic.APIError) return json({ error: `Anthropic API ${e.status ?? ''}: ${e.message}` }, 502);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
