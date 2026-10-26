import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Apple, Bell, Check, Copy, Dumbbell, FileArchive, HeartPulse, History, KeyRound, RefreshCw, Scale, Smartphone, Terminal, Trash2, Upload, Utensils, Watch } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { dayNum } from '@shared/time.ts';
import { PageHeader } from '../app/AppLayout.tsx';
import { useHealthData, useInvalidateData } from '../app/hooks.ts';
import { useSession, useStore } from '../app/session.tsx';
import { Button, Card, CardTitle, Input, Label, Meter, Modal, StatusBadge, type Tone } from '../components/ui/primitives.tsx';
import type { HealthData } from '../lib/data/dataset.ts';
import { fmt, fmtDate, fmtDateTime, fmtRelativeDay } from '../lib/format.ts';
import { importFile, type ImportProgress, type ImportResult } from '../lib/import/runImport.ts';
import { nativeApp, postNative, useNativeStatus, type NativeStatus } from '../lib/native.ts';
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
  const ringDates = [...data.rings.values()].filter((r) => !r.estimated).map((r) => r.date).sort();
  const sources: { icon: ReactNode; name: string; how: string; last: string | null; stat: string; okDays?: number }[] = [
    { icon: <Smartphone className="size-5" />, name: 'Apple Health', how: 'шаги, дистанция, пульс, сон, мобильность', last: lastOf('steps'), stat: `${data.dates('steps').length} дн. шагов` },
    { icon: <Watch className="size-5" />, name: 'Apple Watch', how: 'HRV, пульс покоя, VO₂ max, стадии сна', last: lastOf('hrv') ?? data.sleep.at(-1)?.date ?? null, stat: `${data.sleep.length} ночей сна` },
    { icon: <Apple className="size-5" />, name: 'Apple Fitness', how: 'кольца и тренировки с часов', last: ringDates.at(-1) ?? null, stat: `${ringDates.length} дн. колец` },
    { icon: <Utensils className="size-5" />, name: 'FatSecret', how: 'через Apple Health: только питание — КБЖУ и приёмы пищи', last: lastFood, stat: `${data.food.length} записей` },
    { icon: <Scale className="size-5" />, name: 'Умные весы', how: 'через Apple Health (OKOK и др.): вес, % жира', last: lastOf('weight'), stat: `${data.dates('weight').length} взвешиваний`, okDays: 7 },
    { icon: <Dumbbell className="size-5" />, name: 'Strong', how: 'только тренировки; подходы — CSV через «Поделиться» → HealthTrack', last: strong.at(-1)?.date ?? null, stat: `${strong.length} тренировок, ${fmt(data.sets.length)} подходов`, okDays: 7 },
  ];
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">Состояние источников</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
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
            Автоматическую выгрузку делает приложение HealthTrack для iPhone: оно читает «Здоровье» и отправляет данные в ваш аккаунт Supabase. В локальном режиме доступна только ручная загрузка файлов.
          </p>
        </Card>
      </section>
    );
  }
  return (
    <section>
      <h2 className="mb-1 text-lg font-semibold">Автоматическая выгрузка</h2>
      <p className="mb-3 max-w-3xl text-sm text-muted">
        Приложение HealthTrack для iPhone читает «Здоровье» и само отправляет данные в фоне — со всеми тренировками, продуктами и кольцами, без экспорта и сторонних приложений.
      </p>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {nativeApp ? <NativeSync /> : <IphoneApp />}
        <Card>
          <CardTitle sub="Каждое приложение даёт только то, в чём оно источник правды">Что берём из каждого источника</CardTitle>
          <ul className="space-y-3 text-[13px] text-ink-2">
            <li>
              <span className="font-medium text-ink">Apple Watch и iPhone</span> — шаги, калории, упражнения, пульс, HRV, сон, тренировки, мобильность. Дубли часов и телефона убирает сам HealthKit.
            </li>
            <li>
              <span className="font-medium text-ink">Весы (OKOK и др.)</span> — вес, % жира, безжировая масса, ИМТ. В настройках приложения весов разрешите запись в «Здоровье».
            </li>
            <li>
              <span className="font-medium text-ink">FatSecret</span> — только питание: продукты, приёмы пищи, калории и БЖУ. Вес из FatSecret не учитывается.
            </li>
            <li>
              <span className="font-medium text-ink">Strong</span> — только тренировки: упражнения, подходы, веса. Его оценка калорий не учитывается — калории и пульс берутся с Apple Watch.
            </li>
          </ul>
        </Card>
        <Tokens />
        <Card>
          <CardTitle sub="Для полной истории или выгрузки с компьютера">
            <span className="inline-flex items-center gap-2">
              <Terminal className="size-4" /> CLI
            </span>
          </CardTitle>
          <p className="mb-3 text-[13px] text-ink-2">Полный экспорт «Здоровья» загружается выше, в «Загрузить файлы». С компьютера то же самое делает CLI:</p>
          <pre className="overflow-x-auto rounded-xl bg-surface-2 p-3 text-[12px] leading-relaxed text-ink">{`export HEALTHTRACK_INGEST_URL=${ingestUrl}
export HEALTHTRACK_TOKEN=ht_…
npm run import:apple-health -- ~/Downloads/export.zip
npm run import:strong -- ~/Downloads/strong.csv`}</pre>
        </Card>
      </div>
    </section>
  );
}

/** Inside the iPhone app: connect Health and control the sync. */
function NativeSync() {
  const status = useNativeStatus();
  const store = useStore();
  const qc = useQueryClient();
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function connect() {
    if (!ingestUrl) return;
    setConnecting(true);
    setError(null);
    try {
      const token = await store.createToken('iPhone · приложение HealthTrack');
      postNative({ type: 'connect', token, ingestUrl });
      void qc.invalidateQueries({ queryKey: ['tokens'] });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setConnecting(false);
    }
  }

  return (
    <Card className="xl:col-span-2">
      <CardTitle sub={status ? `Приложение ${status.version}` : undefined}>
        <span className="inline-flex items-center gap-2">
          <Smartphone className="size-4" /> Синхронизация с «Здоровьем»
        </span>
      </CardTitle>
      {!status ? (
        <p className="text-sm text-muted">Загрузка…</p>
      ) : !status.connected ? (
        <div className="space-y-3 text-[13px] text-ink-2">
          <p>
            Нажмите «Подключить»: приложение создаст себе токен, а iOS спросит доступ к «Здоровью» — выберите «Включить все». Сразу загрузятся последние 30 дней, дальше данные будут приходить сами.
          </p>
          <Button variant="primary" onClick={connect} loading={connecting}>
            <HeartPulse className="size-4" /> Подключить «Здоровье»
          </Button>
        </div>
      ) : (
        <div className="space-y-3 text-[13px] text-ink-2">
          <div className="flex flex-wrap items-center gap-2">
            {status.syncing ? (
              <StatusBadge tone="info">{status.progress ?? 'Синхронизация…'}</StatusBadge>
            ) : status.lastError ? (
              <StatusBadge tone="critical">ошибка</StatusBadge>
            ) : (
              <StatusBadge tone="good">подключено</StatusBadge>
            )}
            {status.lastSyncAt && <span>Последняя синхронизация {fmtDateTime(status.lastSyncAt)}</span>}
          </div>
          {status.lastMessage && !status.syncing && <p>{status.lastMessage}</p>}
          {status.lastError && <p className="text-critical-ink">{status.lastError}</p>}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => postNative({ type: 'syncNow' })} disabled={status.syncing}>
              <RefreshCw className="size-4" /> Синхронизировать сейчас
            </Button>
            <Button onClick={() => postNative({ type: 'syncHistory' })} disabled={status.syncing}>
              <History className="size-4" /> Загрузить всю историю
            </Button>
            <Button variant="ghost" onClick={() => postNative({ type: 'disconnect' })} disabled={status.syncing}>
              Отключить
            </Button>
          </div>
          <MorningAlerts status={status} />
          <p className="text-xs text-muted">
            {status.historySyncedAt
              ? `Вся история загружена ${fmtDateTime(status.historySyncedAt)}.`
              : 'Вся история загружается по месяцам за несколько минут: держите приложение открытым, экран не погаснет. Если прервать, загрузка продолжится при следующем открытии.'}
          </p>
          {status.log?.length ? (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted">Журнал синхронизации</summary>
              <ul className="mt-2 space-y-1 font-mono text-[11px] text-ink-2">
                {[...status.log].reverse().slice(0, 20).map((line, i) => (
                  <li key={i} className="break-words">
                    {line}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      )}
      {error && <p className="mt-3 text-sm text-critical-ink">{error}</p>}
      <p className="mt-4 rounded-xl bg-surface-2 p-3 text-xs text-ink-2">
        iOS будит приложение, когда в «Здоровье» появляются новые данные (обычно не чаще раза в час), и каждый раз отправляет последние дни целиком. Пока iPhone заблокирован, «Здоровье» зашифровано — синхронизация продолжится после разблокировки. Не закрывайте приложение смахиванием: тогда фоновая синхронизация остановится до следующего запуска. Strong: Профиль → ⚙︎ → «Экспорт данных» → «Поделиться» → HealthTrack.
      </p>
    </Card>
  );
}

/** Permission for the morning notification about signs of illness or poor recovery. */
function MorningAlerts({ status }: { status: NativeStatus }) {
  if (!status.notifications) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line px-3 py-2.5">
      <Bell className="size-4 shrink-0 text-muted" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-ink">Утренние предупреждения</p>
        <p className="text-xs text-muted">
          {status.notifications === 'authorized'
            ? 'Включены: если ночные показатели похожи на начало болезни или плохое восстановление, утром придёт уведомление.'
            : status.notifications === 'denied'
              ? 'Уведомления выключены в настройках iPhone.'
              : 'Уведомление утром, если ночные показатели похожи на начало болезни или плохое восстановление.'}
        </p>
      </div>
      {status.notifications === 'authorized' ? (
        <Button size="sm" variant="ghost" onClick={() => postNative({ type: 'testNotification' })}>
          Проверить
        </Button>
      ) : (
        <Button size="sm" onClick={() => postNative({ type: 'enableNotifications' })}>
          {status.notifications === 'denied' ? 'Открыть настройки' : 'Включить'}
        </Button>
      )}
    </div>
  );
}

/** In a regular browser: how to get the iPhone app. */
function IphoneApp() {
  const store = useStore();
  const runs = useQuery({ queryKey: ['imports'], queryFn: () => store.listImports() });
  const last = runs.data?.find((r) => r.source === 'ios_app' && r.status === 'success');
  return (
    <Card className="xl:col-span-2">
      <CardTitle sub="Автоматическая выгрузка «Здоровья» работает через приложение">
        <span className="inline-flex items-center gap-2">
          <Smartphone className="size-4" /> Приложение HealthTrack для iPhone
        </span>
      </CardTitle>
      <p className="mb-3 text-[13px] text-ink-2">
        {last ? `Последняя синхронизация с iPhone: ${fmtDateTime(last.finished_at ?? last.started_at)}.` : 'iPhone ещё не присылал данных.'}
      </p>
      <ol className="space-y-3 text-[13px] text-ink-2">
        <Step n={1}>
          На Mac откройте <code className="text-ink">ios/HealthTrack.xcodeproj</code> в Xcode, в Signing &amp; Capabilities выберите свою команду (Apple ID), подключите iPhone и нажмите Run. Подробно — в <code className="text-ink">docs/ios.md</code>.
        </Step>
        <Step n={2}>В приложении войдите тем же email и паролем и откройте «Источники» → «Подключить «Здоровье»».</Step>
        <Step n={3}>Разрешите доступ ко всем данным. Дальше синхронизация идёт сама, а CSV из Strong отправляется через «Поделиться» → HealthTrack.</Step>
      </ol>
    </Card>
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
      <CardTitle sub="Для CLI и своих скриптов. Приложение для iPhone создаёт себе токен само">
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
  ios_app: 'Приложение iPhone',
  json: 'JSON',
  strong_csv: 'Strong CSV',
  batch_json: 'JSON из CLI',
  cli: 'CLI',
};

function runWarnings(stats: unknown): string[] {
  const w = stats && typeof stats === 'object' ? (stats as { warnings?: unknown }).warnings : null;
  return Array.isArray(w) ? w.slice(0, 3).map(String) : [];
}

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
                    {SOURCE_LABEL[r.source] ?? r.source}{' '}
                    <span className="font-normal text-muted">· {r.method === 'webhook' || r.method === 'app' ? 'автоматически' : r.method === 'cli' ? 'CLI' : 'вручную'}</span>
                  </div>
                  <div className="text-xs text-muted">
                    {fmtDateTime(r.started_at)}
                    {r.stats && typeof r.stats === 'object' && 'from' in r.stats && r.stats.from ? ` · данные ${fmtDate(String(r.stats.from))} — ${fmtDate(String(r.stats.to))}` : ''}
                  </div>
                  {r.error && <div className="text-xs text-critical-ink">{r.error}</div>}
                  {runWarnings(r.stats).map((w) => (
                    <div key={w} className="text-xs text-warning-ink">
                      {w}
                    </div>
                  ))}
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
