import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { addDays } from '@shared/time.ts';
import { PageHeader } from '../app/AppLayout.tsx';
import { NoPeriodData, WithData, type PageCtx } from '../app/WithData.tsx';
import { ChartCard, DataTable, LegendKey } from '../components/charts/ChartCard.tsx';
import { HBarList } from '../components/charts/HBarList.tsx';
import { C, DOMAIN, MACRO_COLORS } from '../components/charts/palette.ts';
import { TimeChart, legendFor, type SeriesSpec } from '../components/charts/TimeChart.tsx';
import { Card, CardTitle, StatusBadge } from '../components/ui/primitives.tsx';
import { StatTile } from '../components/ui/StatTile.tsx';
import { MEAL_LABELS, NUTRIENT_TARGETS, adaptiveTdee, calorieFloor, caloriesForRate, isTdeeSuspicious, mealSplit, summarizeNutrition, topFoods } from '../lib/analytics/nutrition.ts';
import { dailyRows } from '../lib/data/rows.ts';
import { fmt, fmtDate, fmtPct, fmtSigned } from '../lib/format.ts';

export default function NutritionPage() {
  return (
    <>
      <PageHeader title="Питание" sub="FatSecret через Apple Health: калории, БЖУ, энергобаланс и реальный расход" />
      <WithData>{(ctx) => <Nutrition {...ctx} />}</WithData>
    </>
  );
}

function Nutrition({ data, range }: PageCtx) {
  const { from, to } = range;
  const n = summarizeNutrition(data, from, to);
  const tdee = adaptiveTdee(data, to);

  if (!data.has('calories_in')) {
    return (
      <Card>
        <CardTitle>Нет данных о питании</CardTitle>
        <p className="text-sm text-muted">
          Включите в FatSecret синхронизацию с Apple Health (Профиль → Настройки → Приложение «Здоровье»), и питание попадёт сюда вместе с экспортом или автоматической выгрузкой.
        </p>
      </Card>
    );
  }

  const energyRows = dailyRows(data, from, to, { intake: 'calories_in', out: 'energy_out' });
  const energySeries: SeriesSpec[] = [
    { key: 'intake', label: 'Съедено', kind: 'bar', color: DOMAIN.nutrition, format: (v) => `${fmt(v)} ккал` },
    { key: 'out', label: 'Расход (по данным часов)', kind: 'line', color: C.ink, format: (v) => `${fmt(v)} ккал` },
  ];
  const macroRows = dailyRows(data, from, to, { p: 'protein', f: 'fat', c: 'carbs' }).map((r) => ({
    date: r.date,
    protein: r.p === null ? null : (r.p as number) * 4,
    fat: r.f === null ? null : (r.f as number) * 9,
    carbs: r.c === null ? null : (r.c as number) * 4,
    pg: r.p as number | null,
    fg: r.f as number | null,
    cg: r.c as number | null,
  }));
  const macroSeries: SeriesSpec[] = [
    { key: 'protein', label: 'Белки', kind: 'bar', stack: 'm', color: MACRO_COLORS.protein, format: (v) => `${fmt(v)} ккал` },
    { key: 'fat', label: 'Жиры', kind: 'bar', stack: 'm', color: MACRO_COLORS.fat, format: (v) => `${fmt(v)} ккал` },
    { key: 'carbs', label: 'Углеводы', kind: 'bar', stack: 'm', color: MACRO_COLORS.carbs, format: (v) => `${fmt(v)} ккал` },
  ];
  const ppk = dailyRows(data, from, to, { v: 'protein_per_kg' });
  const meals = mealSplit(data, from, to);
  const foods = topFoods(data, from, to);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        <StatTile label="Калорий в день" value={fmt(n.kcal)} unit="ккал" foot={`по ${n.loggedDays} заполненным дням`} />
        <StatTile label="Белок" value={fmt(n.protein)} unit="г" foot={n.proteinPerKg !== null ? `${fmt(n.proteinPerKg, 1)} г на кг веса` : undefined} />
        <StatTile label="Жиры / углеводы" value={`${fmt(n.fat)} / ${fmt(n.carbs)}`} unit="г" />
        <StatTile label="Дневник заполнен" value={fmtPct(n.coverage * 100)} foot={`${n.loggedDays} из ${n.days} дней`} />
        <StatTile label="Энергобаланс" value={fmtSigned(n.energyBalance)} unit="ккал/день" foot="съедено − расход по часам" />
        <StatTile label="Реальный расход" value={tdee ? fmt(Math.round(tdee.tdee / 10) * 10) : '—'} unit="ккал" foot={tdee ? 'по весу и питанию за 28 дней' : 'нужно ≥ 10 дней записей и взвешиваний'} />
      </div>

      <ChartCard
        title="Съедено и потрачено"
        sub="Расход = активные калории + калории покоя по данным Apple Watch"
        legend={legendFor(energySeries)}
        table={{
          columns: [
            { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date, 'weekday') },
            { key: 'intake', label: 'Съедено', align: 'right', render: (r) => fmt(r.intake as number | null) },
            { key: 'out', label: 'Расход', align: 'right', render: (r) => fmt(r.out as number | null) },
          ],
          rows: [...energyRows].reverse(),
        }}
      >
        <TimeChart rows={energyRows} series={energySeries} goal={data.profile.goal_kcal ? { value: data.profile.goal_kcal, label: 'цель' } : undefined} />
      </ChartCard>

      <div className="grid gap-4 lg:grid-cols-3">
        <ChartCard
          className="lg:col-span-2"
          title="Белки, жиры и углеводы"
          sub="Вклад в калорийность, ккал"
          legend={legendFor(macroSeries)}
          table={{
            columns: [
              { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date, 'weekday') },
              { key: 'pg', label: 'Б, г', align: 'right', render: (r) => fmt(r.pg) },
              { key: 'fg', label: 'Ж, г', align: 'right', render: (r) => fmt(r.fg) },
              { key: 'cg', label: 'У, г', align: 'right', render: (r) => fmt(r.cg) },
            ],
            rows: macroRows.filter((r) => r.pg !== null).reverse(),
          }}
        >
          <TimeChart rows={macroRows} series={macroSeries} />
        </ChartCard>
        <Card>
          <CardTitle sub="Доля калорий в среднем за период">Соотношение БЖУ</CardTitle>
          {n.split ? (
            <>
              <div className="flex h-4 w-full overflow-hidden rounded-full" role="img" aria-label={`Белки ${fmt(n.split.protein)} %, жиры ${fmt(n.split.fat)} %, углеводы ${fmt(n.split.carbs)} %`}>
                <div style={{ width: `${n.split.protein}%`, background: MACRO_COLORS.protein }} />
                <div style={{ width: `${n.split.fat}%`, background: MACRO_COLORS.fat, borderLeft: '2px solid var(--surface)' }} />
                <div style={{ width: `${n.split.carbs}%`, background: MACRO_COLORS.carbs, borderLeft: '2px solid var(--surface)' }} />
              </div>
              <ul className="mt-4 space-y-2 text-sm">
                <MacroLine color={MACRO_COLORS.protein} label="Белки" pct={n.split.protein} grams={n.protein} />
                <MacroLine color={MACRO_COLORS.fat} label="Жиры" pct={n.split.fat} grams={n.fat} />
                <MacroLine color={MACRO_COLORS.carbs} label="Углеводы" pct={n.split.carbs} grams={n.carbs} />
              </ul>
              <div className="mt-4 space-y-1.5 border-t border-line pt-4 text-[13px]">
                <NutrientLine label="Клетчатка" value={n.fiber} unit="г" ok={n.fiber === null ? null : n.fiber >= NUTRIENT_TARGETS.fiberMin} target={`от ${NUTRIENT_TARGETS.fiberMin} г`} />
                <NutrientLine label="Сахар" value={n.sugar} unit="г" ok={n.sugar === null ? null : n.sugar <= NUTRIENT_TARGETS.sugarMax} target={`до ${NUTRIENT_TARGETS.sugarMax} г`} />
                <NutrientLine label="Натрий" value={n.sodium} unit="мг" ok={n.sodium === null ? null : n.sodium <= NUTRIENT_TARGETS.sodiumMax} target={`до ${NUTRIENT_TARGETS.sodiumMax} мг`} />
              </div>
            </>
          ) : (
            <NoPeriodData />
          )}
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <ChartCard
          title="Белок на кг веса"
          sub="Зелёная зона — 1,6–2,2 г/кг для тренирующихся"
          table={{
            columns: [
              { key: 'date', label: 'Дата', render: (r) => fmtDate(r.date, 'weekday') },
              { key: 'v', label: 'г/кг', align: 'right', render: (r) => fmt(r.v as number | null, 2) },
            ],
            rows: ppk.filter((r) => r.v !== null).reverse(),
          }}
        >
          {ppk.some((r) => r.v !== null) ? (
            <TimeChart
              rows={ppk}
              height={180}
              series={[{ key: 'v', label: 'Белок', kind: 'bar', color: MACRO_COLORS.protein, format: (v) => `${fmt(v, 2)} г/кг` }]}
              bands={[{ y1: NUTRIENT_TARGETS.proteinPerKgMin, y2: NUTRIENT_TARGETS.proteinPerKgMax }]}
              yFormat={(v) => fmt(v, 1)}
            />
          ) : (
            <NoPeriodData what="данных о весе и белке" />
          )}
        </ChartCard>
        <Card>
          <CardTitle sub="Средняя калорийность приёма пищи в день">Приёмы пищи</CardTitle>
          {meals.length ? <HBarList color={DOMAIN.nutrition} items={meals.map((m) => ({ key: m.meal, label: m.label, value: m.kcal, display: `${fmt(m.kcal)} ккал` }))} /> : <NoPeriodData />}
        </Card>
        <TdeeCard data={data} tdee={tdee} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardTitle sub="По суммарной калорийности за период">Главные продукты</CardTitle>
          {foods.length ? (
            <DataTable
              columns={[
                { key: 'name', label: 'Продукт', render: (r) => <span className="line-clamp-1">{r.name}</span> },
                { key: 'count', label: 'Раз', align: 'right', render: (r) => r.count },
                { key: 'kcal', label: 'ккал', align: 'right', render: (r) => fmt(r.kcal) },
                { key: 'protein', label: 'Белок, г', align: 'right', render: (r) => fmt(r.protein) },
              ]}
              rows={foods}
            />
          ) : (
            <NoPeriodData what="записей о продуктах" />
          )}
        </Card>
        <FoodDiary data={data} />
      </div>
    </div>
  );
}

function MacroLine({ color, label, pct, grams }: { color: string; label: string; pct: number; grams: number | null }) {
  return (
    <li className="flex items-center justify-between">
      <span className="flex items-center gap-2 text-ink-2">
        <LegendKey color={color} />
        {label}
      </span>
      <span className="tabular">
        <span className="font-semibold text-ink">{fmt(pct)} %</span> <span className="text-muted">· {fmt(grams)} г</span>
      </span>
    </li>
  );
}

function NutrientLine({ label, value, unit, ok, target }: { label: string; value: number | null; unit: string; ok: boolean | null; target: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-ink-2">
        {label} <span className="text-muted">({target})</span>
      </span>
      {value === null ? (
        <span className="text-muted">—</span>
      ) : (
        <StatusBadge tone={ok ? 'good' : 'warning'}>
          {fmt(value)} {unit}
        </StatusBadge>
      )}
    </div>
  );
}

function TdeeCard({ data, tdee }: { data: PageCtx['data']; tdee: ReturnType<typeof adaptiveTdee> }) {
  const deviceOut = tdee ? data.avg('energy_out', addDays(data.today, -(tdee.windowDays - 1)), data.today) : null;
  const suspicious = tdee ? isTdeeSuspicious(tdee, deviceOut) : false;
  const floor = calorieFloor(data, data.latest('weight')?.value ?? null);
  const r50 = (v: number) => Math.round(v / 50) * 50;
  const targets = tdee
    ? [
        { label: 'Снижение 0,5 кг/нед', kcal: r50(caloriesForRate(tdee.tdee, -0.5)) },
        { label: 'Поддержание', kcal: r50(tdee.tdee) },
        { label: 'Набор 0,25 кг/нед', kcal: r50(caloriesForRate(tdee.tdee, 0.25)) },
      ]
    : [];
  return (
    <Card>
      <CardTitle sub="Адаптивная оценка по реальному весу и записям питания">Сколько вы тратите</CardTitle>
      {tdee ? (
        <div className="space-y-3 text-sm">
          <div className="text-3xl font-semibold tracking-tight">
            {fmt(Math.round(tdee.tdee / 10) * 10)} <span className="text-base font-normal text-muted">ккал/день</span>
          </div>
          <p className="text-ink-2">
            Съедено в среднем {fmt(tdee.intake)} ккал, тренд веса {fmtSigned(tdee.weightChange, 1)} кг за {tdee.windowDays} дней ({tdee.loggedDays} дней с записями).
          </p>
          {deviceOut !== null && (
            <p className="text-ink-2">
              Часы оценивают расход в {fmt(deviceOut)} ккал. {suspicious ? 'Большая разница — вероятно, в дневник попадает не вся еда.' : 'Оценки близки — данным можно доверять.'}
            </p>
          )}
          {suspicious ? (
            <StatusBadge tone="warning">Сначала проверьте полноту дневника</StatusBadge>
          ) : (
            <>
              <ul className="space-y-1 border-t border-line pt-3 text-[13px]">
                {targets.map((t) => (
                  <li key={t.label} className="flex justify-between">
                    <span className="text-ink-2">{t.label}</span>
                    <span className="tabular font-medium">{t.kcal < floor ? `не ниже ${fmt(floor)}` : fmt(t.kcal)} ккал</span>
                  </li>
                ))}
              </ul>
              <StatusBadge tone={tdee.confidence === 'high' ? 'good' : tdee.confidence === 'medium' ? 'info' : 'warning'}>
                Точность: {tdee.confidence === 'high' ? 'высокая' : tdee.confidence === 'medium' ? 'средняя' : 'низкая'}
              </StatusBadge>
            </>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted">Нужно минимум 10 дней с записями питания и 4 взвешивания за последние 4 недели.</p>
      )}
    </Card>
  );
}

function FoodDiary({ data }: { data: PageCtx['data'] }) {
  const days = [...data.foodByDate.keys()].sort();
  const [date, setDate] = useState(days.at(-1) ?? data.today);
  const entries = data.foodByDate.get(date) ?? [];
  const idx = days.indexOf(date);
  const total = entries.reduce((a, e) => a + (e.kcal ?? 0), 0);
  const groups = Object.keys(MEAL_LABELS)
    .map((meal) => ({ meal, label: MEAL_LABELS[meal], items: entries.filter((e) => (e.meal && MEAL_LABELS[e.meal] ? e.meal : 'snack') === meal) }))
    .filter((g) => g.items.length);
  return (
    <Card>
      <CardTitle
        sub={entries.length ? `${fmt(total)} ккал · ${entries.length} записей` : undefined}
        right={
          <div className="flex items-center gap-1">
            <button className="rounded-lg p-1.5 text-muted hover:bg-surface-2 disabled:opacity-30" disabled={idx <= 0} onClick={() => setDate(days[idx - 1])} aria-label="Предыдущий день">
              <ChevronLeft className="size-4" />
            </button>
            <span className="min-w-24 text-center text-[13px] text-ink-2">{fmtDate(date, 'weekday')}</span>
            <button className="rounded-lg p-1.5 text-muted hover:bg-surface-2 disabled:opacity-30" disabled={idx === -1 || idx >= days.length - 1} onClick={() => setDate(days[idx + 1])} aria-label="Следующий день">
              <ChevronRight className="size-4" />
            </button>
          </div>
        }
      >
        Дневник питания
      </CardTitle>
      {groups.length ? (
        <div className="space-y-4">
          {groups.map((g) => (
            <div key={g.meal}>
              <div className="mb-1 flex justify-between text-[13px] font-medium text-ink-2">
                <span>{g.label}</span>
                <span className="tabular">{fmt(g.items.reduce((a, e) => a + (e.kcal ?? 0), 0))} ккал</span>
              </div>
              <ul className="divide-y divide-line rounded-xl border border-line">
                {g.items.map((e) => (
                  <li key={e.external_id} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
                    <span className="min-w-0 flex-1 truncate text-ink">
                      {e.food_name ?? (e.external_id.startsWith('meal:') ? 'Весь приём (названия продуктов — после загрузки экспорта)' : 'Без названия')}
                    </span>
                    <span className="shrink-0 tabular text-ink-2">
                      {fmt(e.kcal)} ккал · Б {fmt(e.protein_g)} · Ж {fmt(e.fat_g)} · У {fmt(e.carbs_g)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <p className="py-6 text-center text-sm text-muted">Нет записей за этот день</p>
      )}
    </Card>
  );
}
