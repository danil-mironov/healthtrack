import { isoWeekday } from '@shared/time.ts';
import { PageHeader } from '../app/AppLayout.tsx';
import { NoPeriodData, WithData, type PageCtx } from '../app/WithData.tsx';
import { ChartCard } from '../components/charts/ChartCard.tsx';
import { HBarList } from '../components/charts/HBarList.tsx';
import { DOMAIN, STAGE_COLORS } from '../components/charts/palette.ts';
import { TimeChart } from '../components/charts/TimeChart.tsx';
import { MetricMini, SleepStagesChart } from '../components/domain/charts.tsx';
import { Card, CardTitle } from '../components/ui/primitives.tsx';
import { StatTile } from '../components/ui/StatTile.tsx';
import { WEEKDAYS } from '../lib/analytics/activity.ts';
import { STAGE_NORMS, bedtimeMinutes, sleepScore, summarizeSleep, wakeMinutes } from '../lib/analytics/sleep.ts';
import { median } from '../lib/analytics/stats.ts';
import { rangeText } from '../lib/data/rows.ts';
import { fmt, fmtClock, fmtDate, fmtDuration, fmtPct } from '../lib/format.ts';

export default function SleepPage() {
  return (
    <>
      <PageHeader title="Сон" sub="Длительность, стадии, режим и показатели во время сна" />
      <WithData>{(ctx) => <Sleep {...ctx} />}</WithData>
    </>
  );
}

/** Clock minutes → hours after 18:00 (so a night is one continuous range). */
const fromSix = (min: number) => ((min - 18 * 60 + 1440) % 1440) / 60;

function Sleep({ data, range, prev }: PageCtx) {
  const s = summarizeSleep(data, range.from, range.to);
  const p = summarizeSleep(data, prev.from, prev.to);
  const goal = data.profile.goal_sleep_hours;

  const windows = s.nights
    .map((n) => {
      const b = bedtimeMinutes(n);
      const w = wakeMinutes(n);
      return b === null || w === null ? null : { date: n.date, window: [fromSix(b), fromSix(w)] as [number, number] };
    })
    .filter((x): x is { date: string; window: [number, number] } => x !== null);
  const lo = Math.floor(Math.min(...windows.map((w) => w.window[0]), 4) - 0.5);
  const hi = Math.ceil(Math.max(...windows.map((w) => w.window[1]), 13) + 0.5);
  const clock = (h: number) => fmtClock(h * 60 + 18 * 60);

  const byWeekday: number[][] = [[], [], [], [], [], [], []];
  for (const n of s.nights) byWeekday[isoWeekday(n.date) - 1].push(n.asleep_min);

  const scores = s.nights.map((n) => ({ date: n.date, v: sleepScore(n, goal, s.avgBedtime) }));
  const temps = data.series('wrist_temp', range.from, range.to);
  const tempMedian = median(temps.map((t) => t.value));
  const tempRows = temps.map((t) => ({ date: t.date, dev: tempMedian === null ? null : t.value - tempMedian }));

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        <StatTile
          label="Сон за ночь"
          value={s.avgAsleepMin === null ? '—' : fmtDuration(s.avgAsleepMin)}
          delta={{ value: s.avgAsleepMin !== null && p.avgAsleepMin !== null ? s.avgAsleepMin - p.avgAsleepMin : null, suffix: ' мин', better: 'up', vs: 'к пред. периоду' }}
        />
        <StatTile label="Цель выполнена" value={fmtPct(s.goalHitRate === null ? null : s.goalHitRate * 100)} foot={`ночей с ≥ ${fmt(goal, 1)} ч`} />
        <StatTile label="Отход ко сну" value={fmtClock(s.avgBedtime)} foot={s.bedtimeSdMin !== null ? `разброс ±${fmtDuration(s.bedtimeSdMin)}` : undefined} />
        <StatTile label="Подъём" value={fmtClock(s.avgWake)} foot={s.wakeSdMin !== null ? `разброс ±${fmtDuration(s.wakeSdMin)}` : undefined} />
        <StatTile label="Недосып за 2 недели" value={s.debt14Min === null ? '—' : fmtDuration(s.debt14Min)} foot="сумма нехватки до цели" />
        <StatTile
          label="Оценка сна"
          value={fmt(s.avgScore)}
          unit="/100"
          delta={{ value: s.avgScore !== null && p.avgScore !== null ? s.avgScore - p.avgScore : null, better: 'up', vs: 'к пред. периоду' }}
        />
      </div>

      <SleepStagesChart data={data} from={range.from} to={range.to} title={`Сон ${rangeText(range.days)}`} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ChartCard
          title="Режим сна"
          sub="Каждая полоса — от засыпания до пробуждения"
          table={{
            columns: [
              { key: 'date', label: 'Ночь на', render: (r) => fmtDate(r.date, 'weekday') },
              { key: 'b', label: 'Уснул', align: 'right', render: (r) => clock(r.window[0]) },
              { key: 'w', label: 'Проснулся', align: 'right', render: (r) => clock(r.window[1]) },
            ],
            rows: [...windows].reverse(),
          }}
        >
          {windows.length ? (
            <TimeChart
              rows={windows}
              series={[{ key: 'window', label: 'Сон', kind: 'range', color: DOMAIN.sleep, format: clock }]}
              yDomain={[lo, hi]}
              yFormat={clock}
              yTicks={Array.from({ length: Math.floor((hi - lo) / 2) + 1 }, (_, i) => lo + i * 2)}
              reversedY
              tooltipTitle={(d) => `Ночь на ${fmtDate(d, 'weekday')}`}
            />
          ) : (
            <NoPeriodData what="записей сна" />
          )}
        </ChartCard>
        <Card>
          <CardTitle sub="Доля времени в постели · пунктир — типичный диапазон для взрослых">Структура сна</CardTitle>
          {s.stagePct ? (
            <HBarList
              color={DOMAIN.sleep}
              max={70}
              bandLabel="Типичный диапазон"
              items={[
                { key: 'deep', label: <StageLabel color={STAGE_COLORS.deep} text="Глубокий" />, value: s.stagePct.deep, display: fmtPct(s.stagePct.deep), band: [...STAGE_NORMS.deep] },
                { key: 'core', label: <StageLabel color={STAGE_COLORS.core} text="Базовый" />, value: s.stagePct.core, display: fmtPct(s.stagePct.core), band: [...STAGE_NORMS.core] },
                { key: 'rem', label: <StageLabel color={STAGE_COLORS.rem} text="REM" />, value: s.stagePct.rem, display: fmtPct(s.stagePct.rem), band: [...STAGE_NORMS.rem] },
                { key: 'awake', label: <StageLabel color={STAGE_COLORS.awake} text="Бодрствование" />, value: s.stagePct.awake, display: fmtPct(s.stagePct.awake), band: [...STAGE_NORMS.awake] },
              ]}
            />
          ) : (
            <p className="py-6 text-sm text-muted">Стадии сна записывает Apple Watch (watchOS 9+).</p>
          )}
          {s.efficiency !== null && (
            <p className="mt-4 text-[13px] text-ink-2">
              Эффективность сна: <span className="font-semibold text-ink">{fmtPct(s.efficiency)}</span> времени в постели (норма — от 85 %).
            </p>
          )}
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card>
          <CardTitle sub={`Средняя длительность ${rangeText(range.days)}`}>По дням недели</CardTitle>
          <HBarList
            color={DOMAIN.sleep}
            items={WEEKDAYS.map((d, i) => {
              const v = byWeekday[i].length ? byWeekday[i].reduce((a, b) => a + b, 0) / byWeekday[i].length : 0;
              return { key: d, label: `ночь на ${d.toLowerCase()}`, value: v, display: v ? fmtDuration(v) : '—' };
            })}
          />
          {s.socialJetlagMin !== null && (
            <p className="mt-3 text-xs text-muted">Социальный джетлаг: середина сна в выходные смещена на {fmtDuration(s.socialJetlagMin)}.</p>
          )}
        </Card>
        <ChartCard
          title="Оценка сна по ночам"
          sub="Длительность, эффективность, глубокий + REM и регулярность"
          table={{
            columns: [
              { key: 'date', label: 'Ночь на', render: (r) => fmtDate(r.date, 'weekday') },
              { key: 'v', label: 'Оценка', align: 'right', render: (r) => fmt(r.v) },
            ],
            rows: [...scores].reverse(),
          }}
          className="lg:col-span-2"
        >
          {scores.length ? (
            <TimeChart
              rows={scores}
              height={200}
              yDomain={[0, 100]}
              series={[{ key: 'v', label: 'Оценка', kind: scores.length > 60 ? 'line' : 'bar', color: DOMAIN.sleep, format: (v) => `${fmt(v)}/100` }]}
              tooltipTitle={(d) => `Ночь на ${fmtDate(d, 'weekday')}`}
            />
          ) : (
            <NoPeriodData what="записей сна" />
          )}
        </ChartCard>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <MetricMini data={data} from={range.from} to={range.to} metric="respiratory_rate" title="Частота дыхания" unit="вд/мин" color={DOMAIN.sleep} decimals={1} />
        <ChartCard
          title="Температура запястья"
          sub="Отклонение от медианы за период, °C"
          table={{
            columns: [
              { key: 'date', label: 'Ночь', render: (r) => fmtDate(r.date, 'weekday') },
              { key: 'dev', label: '°C', align: 'right', render: (r) => fmt(r.dev, 2) },
            ],
            rows: [...tempRows].reverse(),
          }}
        >
          {tempRows.length ? (
            <TimeChart
              rows={tempRows}
              height={160}
              series={[{ key: 'dev', label: 'Отклонение', kind: tempRows.length > 60 ? 'line' : 'bar', color: DOMAIN.sleep, format: (v) => `${v > 0 ? '+' : ''}${fmt(v, 2)} °C` }]}
              yFormat={(v) => fmt(v, 1)}
            />
          ) : (
            <NoPeriodData />
          )}
        </ChartCard>
        <MetricMini data={data} from={range.from} to={range.to} metric="spo2" title="Кислород в крови" unit="%" color={DOMAIN.sleep} decimals={1} />
      </div>
    </div>
  );
}

function StageLabel({ color, text }: { color: string; text: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-block size-2.5 rounded-[3px]" style={{ background: color }} />
      {text}
    </span>
  );
}
