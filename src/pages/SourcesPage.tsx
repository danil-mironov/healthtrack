import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Apple, Check, Copy, Dumbbell, FileArchive, KeyRound, Scale, Smartphone, Terminal, Trash2, Upload, Utensils, Watch } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { dayNum } from '@shared/time.ts';
import { PageHeader } from '../app/AppLayout.tsx';
import { useHealthData, useInvalidateData } from '../app/hooks.ts';
import { useSession, useStore } from '../app/session.tsx';
import { Button, Card, CardTitle, Input, Label, Meter, Modal, StatusBadge, type Tone } from '../components/ui/primitives.tsx';
import type { HealthData } from '../lib/data/dataset.ts';
import { fmt, fmtDate, fmtDateTime, fmtRelativeDay } from '../lib/format.ts';
import { importFile, type ImportProgress, type ImportResult } from '../lib/import/runImport.ts';
import { ingestUrl } from '../lib/supabase.ts';
import { cn } from '../lib/utils.ts';

export default function SourcesPage() {
  const q = useHealthData();
  return (
    <>
      <PageHeader title="Источники и импорт" sub="Откуда берутся данные и как настроить автоматическую выгрузку" period={false} />
      <div className="space-y-8">
        {q.data && <SourceStatus data={q.data} />}
        <UploadCard />
        <Automation />
        <ImportHistory />
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Status of every source
// ---------------------------------------------------------------------------

/** `okDays`: how long a gap is normal for the source (daily sync vs. workouts a few times a week). */
function freshness(date: string | null, today: string, okDays = 2): { tone: Tone; text: string } {
  if (!date) return { tone: 'neutral', text: 'нет данных' };
  const lag = dayNum(today) - dayNum(date);
  return { tone: lag <= okDays ? 'good' : lag <= okDays * 4 ? 'warning' : 'serious', text: fmtRelativeDay(date, today) };
}

function SourceStatus({ data }: { data: HealthData }) {
  const lastOf = (metric: string) => data.dates(metric).at(-1) ?? null;
  const lastFood = data.food.at(-1)?.date ?? lastOf('calories_in');
  const strong = data.workouts.filter((w) => w.source === 'strong');
  const ringDates = [...data.rings.keys()].sort();
  const sources: { icon: ReactNode; name: string; how: string; last: string | null; stat: string; okDays?: number }[] = [
    { icon: <Smartphone className="size-5" />, name: 'Apple Health', how: 'шаги, дистанция, пульс, сон, мобильность', last: lastOf('steps'), stat: `${data.dates('steps').length} дн. шагов` },
    { icon: <Watch className="size-5" />, name: 'Apple Watch', how: 'HRV, пульс покоя, VO₂ max, стадии сна', last: lastOf('hrv') ?? data.sleep.at(-1)?.date ?? null, stat: `${data.sleep.length} ночей сна` },
    { icon: <Apple className="size-5" />, name: 'Apple Fitness', how: 'кольца и тренировки с часов', last: ringDates.at(-1) ?? null, stat: `${ringDates.length} дн. колец` },
    { icon: <Utensils className="size-5" />, name: 'FatSecret', how: 'через Apple Health: КБЖУ и продукты', last: lastFood, stat: `${data.food.length} записей` },
    { icon: <Scale className="size-5" />, name: 'Умные весы', how: 'через Apple Health (OKOK и др.): вес, % жира', last: lastOf('weight'), stat: `${data.dates('weight').length} взвешиваний`, okDays: 7 },
    { icon: <Dumbbell className="size-5" />, name: 'Strong', how: 'CSV-экспорт: подходы, веса, повторы', last: strong.at(-1)?.date ?? null, stat: `${strong.length} тренировок, ${fmt(data.sets.length)} подходов`, okDays: 7 },
  ];
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">Состояние источников</h2>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {sources.map((s) => {
          const f = freshness(s.last, data.today, s.okDays);
          return (
            <div key={s.name} className="flex gap-3 rounded-2xl border border-line bg-surface p-4">
              <div className="mt-0.5 text-ink-2">{s.icon}</div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-ink">{s.name}</span>
                  <StatusBadge tone={f.tone}>{f.text}</StatusBadge>
                </div>
                <div className="mt-0.5 text-xs text-muted">{s.how}</div>
                <div className="mt-1 text-xs text-ink-2">{s.stat}</div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Manual upload
// ---------------------------------------------------------------------------

function UploadCard() {
  const store = useStore();
  const data = useHealthData().data;
  const invalidate = useInvalidateData();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tz = data?.profile.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  async function run(files: FileList | File[]) {
    setError(null);
    setResult(null);
    for (const file of Array.from(files)) {
      try {
        setProgress({ phase: 'parse', fraction: 0, label: `Открываем ${file.name}` });
        const r = await importFile(file, store, tz, setProgress);
        setResult(r);
      } catch (e) {
        setError(`${file.name}: ${e instanceof Error ? e.message : String(e)}`);
        break;
      }
    }
    setProgress(null);
    await invalidate();
    await qc.invalidateQueries({ queryKey: ['imports'] });
  }

  // Dev helper: lets automated browser checks import a fetched file.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as { __htImport?: (f: File) => Promise<void> }).__htImport = (f: File) => run([f]);
  });

  const busy = progress !== null;
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">Загрузить файлы</h2>
      <Card>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            if (!busy && e.dataTransfer.files.length) void run(e.dataTransfer.files);
          }}
          className={cn(
            'flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors',
            drag ? 'border-accent bg-accent-soft/40' : 'border-line',
          )}
        >
          <FileArchive className="size-10 text-muted" aria-hidden />
          <div>
            <p className="font-medium text-ink">Перетащите файлы сюда</p>
            <p className="mt-1 text-sm text-muted">export.zip из Apple Health · CSV из Strong · JSON из CLI</p>
          </div>
          <Button variant="primary" onClick={() => input.current?.click()} disabled={busy}>
            <Upload className="size-4" /> Выбрать файлы
          </Button>
          <input ref={input} type="file" multiple accept=".zip,.xml,.csv,.json" className="hidden" onChange={(e) => e.target.files && run(e.target.files)} />
        </div>
        {progress && (
          <div className="mt-4">
            <div className="mb-1.5 flex justify-between text-[13px] text-ink-2">
              <span>{progress.label}</span>
              <span className="tabular">{Math.round(progress.fraction * 100)} %</span>
            </div>
            <Meter value={progress.fraction} label="Прогресс импорта" />
          </div>
        )}
        {result && (
          <div className="mt-4 rounded-xl bg-surface-2 p-3 text-sm">
            <div className="flex items-center gap-2 font-medium text-good-ink">
              <Check className="size-4" /> Импорт завершён
            </div>
            <p className="mt-1 text-ink-2">{result.summary}</p>
            {result.warnings.map((w) => (
              <p key={w} className="mt-1 text-xs text-warning-ink">
                {w}
              </p>
            ))}
          </div>
        )}
        {error && <p className="mt-4 text-sm text-critical-ink">{error}</p>}
        <div className="mt-5 grid gap-4 text-[13px] text-ink-2 md:grid-cols-2">
          <div>
            <p className="font-medium text-ink">Как выгрузить Apple Health</p>
            <p className="mt-1">iPhone → «Здоровье» → фото профиля → «Экспортировать все данные медицинских записей». Полученный export.zip (сотни МБ) обрабатывается прямо в браузере — сырые данные никуда не уходят, сохраняются только дневные итоги.</p>
          </div>
          <div>
            <p className="font-medium text-ink">Как выгрузить Strong</p>
            <p className="mt-1">Strong → Профиль → ⚙︎ Настройки → «Экспорт данных» → CSV. Загружайте полную историю хоть каждый день — повторы не задвоятся.</p>
          </div>
        </div>
      </Card>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Automation: tokens + guides
// ---------------------------------------------------------------------------

function CopyField({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink" title={value}>
        {value}
      </code>
      <Button
        size="sm"
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
        aria-label={label ?? 'Скопировать'}
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </Button>
    </div>
  );
}

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-xs font-semibold text-ink-2">{n}</span>
      <div className="min-w-0 pt-0.5">{children}</div>
    </li>
  );
}

function Automation() {
  const { mode } = useSession();
  if (mode !== 'supabase' || !ingestUrl) {
    return (
      <section>
        <h2 className="mb-3 text-lg font-semibold">Автоматическая выгрузка</h2>
        <Card>
          <p className="text-sm text-muted">
            Автоматизация работает через Supabase: данные с iPhone отправляются в Edge Function <code>ingest</code>. В локальном режиме доступна только ручная загрузка файлов.
          </p>
        </Card>
      </section>
    );
  }
  return (
    <section>
      <h2 className="mb-1 text-lg font-semibold">Автоматическая выгрузка</h2>
      <p className="mb-3 max-w-3xl text-sm text-muted">
        FatSecret, весы OKOK, Strong и Apple Watch пишут данные в Apple Health — поэтому достаточно одного моста «Apple Health → HealthTrack». Подходы и веса из Strong в Apple Health не попадают, их отправляет быстрая команда «Поделиться».
      </p>
      <div className="grid gap-4 xl:grid-cols-2">
        <Tokens />
        <Card>
          <CardTitle sub="Сначала разрешите приложениям писать в «Здоровье»">Подготовка источников</CardTitle>
          <ul className="space-y-3 text-[13px] text-ink-2">
            <li>
              <span className="font-medium text-ink">FatSecret</span> — Профиль → Настройки → Apple Health: включите запись питания и веса.
            </li>
            <li>
              <span className="font-medium text-ink">Весы (OKOK International и др.)</span> — Настройки приложения → Apple Health: разрешите вес, ИМТ, % жира, безжировую массу.
            </li>
            <li>
              <span className="font-medium text-ink">Strong</span> — Настройки → Apple Health: включите запись тренировок (калории и время попадут в «Здоровье»).
            </li>
            <li>
              <span className="font-medium text-ink">Apple Watch / Fitness</span> — всё пишется автоматически.
            </li>
          </ul>
        </Card>

        <Card className="xl:col-span-2">
          <CardTitle sub="Рекомендуемый способ: приложение отправляет данные из «Здоровья» по расписанию">1. Health Auto Export → HealthTrack</CardTitle>
          <ol className="space-y-3 text-[13px] text-ink-2">
            <Step n={1}>
              Установите <span className="font-medium text-ink">Health Auto Export – JSON+CSV</span> из App Store (автоматизации доступны в Premium) и выдайте доступ ко всем данным «Здоровья».
            </Step>
            <Step n={2}>
              Automations → «+» → <span className="font-medium text-ink">REST API</span>. URL:
              <div className="mt-1.5 max-w-xl">
                <CopyField value={ingestUrl} />
              </div>
            </Step>
            <Step n={3}>
              Headers → Add Header: <code className="text-ink">Authorization</code> = <code className="text-ink">Bearer ht_…</code> (ваш токен слева).
            </Step>
            <Step n={4}>
              Data Type: <b>Health Metrics</b>, выберите все нужные метрики (шаги, калории, пульс, HRV, сон, вес, % жира, БЖУ…). Export Format: <b>JSON</b>, Export Version: <b>Version 2</b>, Summarize Data: <b>On</b>, Time Grouping: <b>Days</b>.
            </Step>
            <Step n={5}>
              Date Range: <b>Previous 7 Days</b> — каждая выгрузка целиком перезаписывает последние 7 дней, поэтому нет ни дублей, ни потерь. Sync Cadence: раз в 1–3 часа, Batch Requests: <b>On</b>.
            </Step>
            <Step n={6}>
              Создайте вторую автоматизацию с Data Type: <b>Workouts</b> (тот же URL и заголовок, Version 2, Previous 7 Days) — тренировки с часов и сводки Strong.
            </Step>
            <Step n={7}>Добавьте виджет Health Auto Export на экран «Домой» — так iOS чаще разрешает фоновую выгрузку. Проверить можно кнопкой «Run Now»: запись появится в истории импорта ниже.</Step>
          </ol>
        </Card>

        <Card>
          <CardTitle sub="Подходы, веса и повторы — одним нажатием">2. Strong → HealthTrack (Команды iOS)</CardTitle>
          <ol className="space-y-3 text-[13px] text-ink-2">
            <Step n={1}>Откройте «Команды» → «+» → назовите «HealthTrack: Strong». В настройках команды включите «Показывать в меню „Поделиться“», типы входных данных — «Файлы».</Step>
            <Step n={2}>
              Добавьте действие «Получить содержимое URL»: URL
              <div className="mt-1.5">
                <CopyField value={`${ingestUrl}?format=strong`} />
              </div>
              Метод <b>POST</b>, заголовок <code>Authorization</code> = <code>Bearer ht_…</code>, тело запроса — <b>Файл</b> → «Ввод команды».
            </Step>
            <Step n={3}>Добавьте «Показать уведомление» с результатом.</Step>
            <Step n={4}>В Strong: Профиль → ⚙︎ → «Экспорт данных» → в меню «Поделиться» выберите «HealthTrack: Strong». Можно отправлять всю историю — подходы каждой тренировки заменяются, а не дублируются.</Step>
          </ol>
        </Card>

        <Card>
          <CardTitle sub="Бесплатная альтернатива Health Auto Export">3. Команды iOS по расписанию</CardTitle>
          <div className="space-y-3 text-[13px] text-ink-2">
            <p>
              «Команды» → «Автоматизация» → «Время суток» (например, 23:50, «Запускать сразу»). В команде соберите показатели через «Найти образцы здоровья» (группировка «по дням»), сложите их в «Словарь» и отправьте «Получить содержимое URL» методом POST с телом JSON и тем же заголовком <code>Authorization</code> на URL:
            </p>
            <CopyField value={ingestUrl} />
            <p>Формат тела (ключи — названия показателей, значения в кг, км, ккал, минутах; сон — в часах):</p>
            <pre className="overflow-x-auto rounded-xl bg-surface-2 p-3 text-[12px] text-ink">{`{
  "days": [{
    "date": "2026-10-26",
    "steps": 12345,
    "active_energy": 640,
    "weight": 72.4,
    "resting_hr": 58,
    "sleep_hours": 7.4
  }]
}`}</pre>
          </div>
        </Card>

        <Card className="xl:col-span-2">
          <CardTitle sub="Для полной истории или выгрузки с компьютера">
            <span className="inline-flex items-center gap-2">
              <Terminal className="size-4" /> 4. CLI
            </span>
          </CardTitle>
          <pre className="overflow-x-auto rounded-xl bg-surface-2 p-3 text-[12px] leading-relaxed text-ink">{`export HEALTHTRACK_INGEST_URL=${ingestUrl}
export HEALTHTRACK_TOKEN=ht_…
npm run import:apple-health -- ~/Downloads/export.zip
npm run import:strong -- ~/Downloads/strong.csv`}</pre>
        </Card>
      </div>
    </section>
  );
}

function Tokens() {
  const store = useStore();
  const qc = useQueryClient();
  const tokens = useQuery({ queryKey: ['tokens'], queryFn: () => store.listTokens() });
  const [name, setName] = useState('iPhone');
  const [created, setCreated] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => store.createToken(name.trim() || 'Токен'),
    onSuccess: (t) => {
      setCreated(t);
      void qc.invalidateQueries({ queryKey: ['tokens'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => store.revokeToken(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tokens'] }),
  });
  const active = (tokens.data ?? []).filter((t) => !t.revoked_at);
  return (
    <Card>
      <CardTitle sub="Токен заменяет пароль для автоматизаций — храните его только в настройках iPhone">
        <span className="inline-flex items-center gap-2">
          <KeyRound className="size-4" /> API-токены
        </span>
      </CardTitle>
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <Label htmlFor="tname">Название</Label>
          <Input id="tname" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        </div>
        <Button variant="primary" onClick={() => create.mutate()} loading={create.isPending}>
          Создать токен
        </Button>
      </div>
      {create.error && <p className="mt-2 text-sm text-critical-ink">{(create.error as Error).message}</p>}
      <ul className="mt-4 divide-y divide-line">
        {active.map((t) => (
          <li key={t.id} className="flex items-center justify-between gap-3 py-2.5 text-[13px]">
            <div className="min-w-0">
              <div className="font-medium text-ink">{t.name}</div>
              <div className="text-xs text-muted">
                {t.token_prefix}… · создан {fmtDate(t.created_at.slice(0, 10))} · {t.last_used_at ? `использован ${fmtDateTime(t.last_used_at)}` : 'ещё не использовался'}
              </div>
            </div>
            <Button size="sm" variant="danger" onClick={() => revoke.mutate(t.id)} aria-label={`Отозвать ${t.name}`}>
              <Trash2 className="size-3.5" /> Отозвать
            </Button>
          </li>
        ))}
        {!active.length && !tokens.isLoading && <li className="py-3 text-sm text-muted">Активных токенов нет.</li>}
      </ul>
      <Modal open={created !== null} onClose={() => setCreated(null)} title="Новый токен">
        <p className="mb-3 text-sm text-ink-2">Скопируйте токен сейчас — он показывается только один раз. В заголовке запроса укажите его так: Authorization: Bearer токен.</p>
        {created && <CopyField value={created} label="Скопировать токен" />}
        <div className="mt-4 flex justify-end">
          <Button variant="primary" onClick={() => setCreated(null)}>
            Готово
          </Button>
        </div>
      </Modal>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

const SOURCE_LABEL: Record<string, string> = {
  apple_health_export: 'Экспорт Apple Health',
  health_auto_export: 'Health Auto Export',
  shortcut: 'Команды iOS',
  strong_csv: 'Strong CSV',
  batch_json: 'JSON из CLI',
  cli: 'CLI',
};

function ImportHistory() {
  const store = useStore();
  const runs = useQuery({ queryKey: ['imports'], queryFn: () => store.listImports() });
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">История импорта</h2>
      <Card>
        {runs.data?.length ? (
          <ul className="divide-y divide-line">
            {runs.data.slice(0, 25).map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[13px]">
                <div className="min-w-0">
                  <div className="font-medium text-ink">
                    {SOURCE_LABEL[r.source] ?? r.source} <span className="font-normal text-muted">· {r.method === 'webhook' ? 'автоматически' : r.method === 'cli' ? 'CLI' : 'вручную'}</span>
                  </div>
                  <div className="text-xs text-muted">
                    {fmtDateTime(r.started_at)}
                    {r.stats && typeof r.stats === 'object' && 'from' in r.stats && r.stats.from ? ` · данные ${fmtDate(String(r.stats.from))} — ${fmtDate(String(r.stats.to))}` : ''}
                  </div>
                  {r.error && <div className="text-xs text-critical-ink">{r.error}</div>}
                </div>
                <StatusBadge tone={r.status === 'success' ? 'good' : r.status === 'error' ? 'critical' : 'info'}>
                  {r.status === 'success' ? 'успешно' : r.status === 'error' ? 'ошибка' : 'в процессе'}
                </StatusBadge>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{runs.isLoading ? 'Загрузка…' : 'Импортов ещё не было.'}</p>
        )}
      </Card>
    </section>
  );
}
