// Early signs of illness or poor recovery (supabase/functions/_shared/early-warning.ts) over the
// loaded dataset: the same verdict the iPhone app turns into a morning notification.

import { assessNight, SIGNAL_METRICS, signalEpisodes, type Assessment, type NightlySeries, type SignalEpisode } from '@shared/early-warning.ts';
import { addDays, dateRange } from '@shared/time.ts';
import type { HealthData } from '../data/dataset.ts';
import { acwr } from './training.ts';

const cache = new WeakMap<HealthData, NightlySeries>();

export function nightlySeries(data: HealthData): NightlySeries {
  let series = cache.get(data);
  if (!series) {
    series = {};
    for (const metric of SIGNAL_METRICS) {
      const points = data.series(metric);
      if (points.length) series[metric] = new Map(points.map((p) => [p.date, p.value]));
    }
    cache.set(data, series);
  }
  return series;
}

/** The verdict for the night that ended on `date`, or the night before while it is not synced yet. */
export function latestAssessment(data: HealthData, date: string = data.today): Assessment | null {
  const series = nightlySeries(data);
  const options = { loadRatio: acwr(data, date)?.ratio ?? null };
  return assessNight(series, date, options) ?? assessNight(series, addDays(date, -1), options);
}

/** Episodes of the last `days` days, most recent first. */
export function recentEpisodes(data: HealthData, days = 180): SignalEpisode[] {
  return signalEpisodes(nightlySeries(data), dateRange(addDays(data.today, -(days - 1)), data.today)).reverse();
}
