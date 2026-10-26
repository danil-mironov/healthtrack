// What we take from third-party apps that also write to Apple Health.
//
// FatSecret writes weight next to the food diary, and Strong writes its own estimate of active
// energy for every session. Each app is trusted only for what it is the source of truth for:
// meals from FatSecret, workouts (exercises, sets, weights) from Strong. Weight comes from the
// scales, activity from Apple Watch and iPhone.

import { METRIC_BY_KEY } from './metrics.ts';

type Policy = 'nutrition' | 'workouts';

interface App {
  name: string;
  test: RegExp;
  keeps: Policy;
}

const APPS: App[] = [
  { name: 'FatSecret', test: /fat\s*secret/i, keeps: 'nutrition' },
  { name: 'Strong', test: /^strong\b/i, keeps: 'workouts' },
];

function appOf(source: string): App | undefined {
  return APPS.find((a) => a.test.test(source.trim()));
}

/** Display name of a restricted app ("FatSecret", "Strong") or null for regular sources. */
export function restrictedApp(source: string): string | null {
  return appOf(source)?.name ?? null;
}

export function isStrongSource(source: string): boolean {
  return appOf(source)?.name === 'Strong';
}

/** Whether food diary entries (HealthKit Food correlations) from `source` are imported. */
export function acceptsFood(source: string): boolean {
  const app = appOf(source);
  return !app || app.keeps === 'nutrition';
}

/** Whether a HealthKit record of `hkType` written by `source` is imported. */
export function acceptsHkRecord(source: string, hkType: string): boolean {
  const app = appOf(source);
  if (!app) return true;
  return app.keeps === 'nutrition' && hkType.startsWith('HKQuantityTypeIdentifierDietary');
}

/**
 * The same rule for our metric keys (Shortcuts and Health Auto Export payloads). Sleep, stand
 * hours and other categories pass `null` and are accepted from regular sources only.
 * HAE merges sources of summarised points ("Apple Watch|Strong"); such points cannot be split,
 * so they are dropped only when every listed source is restricted.
 */
export function acceptsMetric(source: string, metricKey: string | null): boolean {
  const parts = source.split('|').map((s) => s.trim()).filter(Boolean);
  if (parts.length > 1) return parts.some((p) => acceptsMetric(p, metricKey));
  const app = appOf(source);
  if (!app) return true;
  return app.keeps === 'nutrition' && metricKey !== null && METRIC_BY_KEY.get(metricKey)?.category === 'nutrition';
}

/** Counts what the policy dropped, for the import report: { "Strong: active_energy": 524 }. */
export function countIgnored(ignored: Record<string, number>, source: string, what: string, n = 1): void {
  const key = `${restrictedApp(source) ?? source}: ${what}`;
  ignored[key] = (ignored[key] ?? 0) + n;
}
