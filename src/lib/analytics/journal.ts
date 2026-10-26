import { addDays, dateRange } from '@shared/time.ts';
import type { HealthData } from '../data/dataset.ts';
import { metricMeta } from '../data/dataset.ts';
import { mean } from './stats.ts';

export const TAGS: { key: string; label: string }[] = [
  { key: 'alcohol', label: 'Алкоголь' },
  { key: 'late_meal', label: 'Поздний ужин' },
  { key: 'late_caffeine', label: 'Кофе после 16:00' },
  { key: 'work_stress', label: 'Стрессовый день' },
  { key: 'screens', label: 'Экраны перед сном' },
  { key: 'sick', label: 'Болею' },
  { key: 'travel', label: 'Поездка' },
  { key: 'sauna', label: 'Баня / сауна' },
  { key: 'meditation', label: 'Медитация' },
  { key: 'nap', label: 'Дневной сон' },
  { key: 'stretching', label: 'Растяжка' },
  { key: 'cold_shower', label: 'Холодный душ' },
];

export function tagLabel(key: string): string {
  return TAGS.find((t) => t.key === key)?.label ?? key;
}

/** Metrics compared on the day after a tagged day (sleep that night, recovery next morning). */
export const IMPACT_METRICS = ['sleep_hours', 'sleep_deep', 'hrv', 'resting_hr', 'mood', 'energy_level'];

export interface TagImpact {
  tag: string;
  label: string;
  taggedDays: number;
  effects: { metric: string; label: string; with: number; without: number; diffPct: number; better: boolean | null }[];
}

export function tagImpacts(data: HealthData, from: string, to: string): TagImpact[] {
  const days = dateRange(from, to).filter((d) => data.journal.has(d));
  const tags = new Map<string, string[]>();
  for (const d of days) for (const t of data.journal.get(d)!.tags) tags.set(t, [...(tags.get(t) ?? []), d]);
  const out: TagImpact[] = [];
  for (const [tag, tagged] of tags) {
    if (tagged.length < 3) continue;
    const set = new Set(tagged);
    const untagged = days.filter((d) => !set.has(d));
    if (untagged.length < 3) continue;
    const effects: TagImpact['effects'] = [];
    for (const metric of IMPACT_METRICS) {
      const w = tagged.map((d) => data.value(metric, addDays(d, 1))).filter((x): x is number => x !== null);
      const wo = untagged.map((d) => data.value(metric, addDays(d, 1))).filter((x): x is number => x !== null);
      if (w.length < 3 || wo.length < 3) continue;
      const a = mean(w)!;
      const b = mean(wo)!;
      if (b === 0) continue;
      const diffPct = ((a - b) / Math.abs(b)) * 100;
      const better = metricMeta(metric).better;
      effects.push({
        metric,
        label: metricMeta(metric).label,
        with: a,
        without: b,
        diffPct,
        better: better ? (better === 'up' ? diffPct > 0 : diffPct < 0) : null,
      });
    }
    if (effects.length) out.push({ tag, label: tagLabel(tag), taggedDays: tagged.length, effects });
  }
  return out.sort((a, b) => b.taggedDays - a.taggedDays);
}
