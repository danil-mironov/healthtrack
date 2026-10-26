// Small, dependency-free statistics toolkit used by every analytics module.

export interface Point {
  date: string;
  value: number;
}

export function sum(xs: readonly number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

export function mean(xs: readonly number[]): number | null {
  return xs.length ? sum(xs) / xs.length : null;
}

export function median(xs: readonly number[]): number | null {
  return quantile(xs, 0.5);
}

export function quantile(xs: readonly number[], q: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

export function sd(xs: readonly number[]): number | null {
  if (xs.length < 2) return null;
  const m = sum(xs) / xs.length;
  let v = 0;
  for (const x of xs) v += (x - m) ** 2;
  return Math.sqrt(v / (xs.length - 1));
}

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

export interface Regression {
  slope: number;
  intercept: number;
  r2: number;
  n: number;
}

export function linearRegression(xs: readonly number[], ys: readonly number[]): Regression | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return null;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i];
    sy += ys[i];
  }
  const mx = sx / n;
  const my = sy / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  return { slope, intercept: my - slope * mx, r2: syy === 0 ? 1 : (sxy * sxy) / (sxx * syy), n };
}

export interface Correlation {
  r: number;
  n: number;
  /** Two-sided p-value (Fisher z approximation). */
  p: number;
}

export function pearson(xs: readonly number[], ys: readonly number[]): Correlation | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 4) return null;
  const mx = sum(xs.slice(0, n)) / n;
  const my = sum(ys.slice(0, n)) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null;
  const r = clamp(sxy / Math.sqrt(sxx * syy), -1, 1);
  const z = Math.atanh(Math.min(0.999999, Math.abs(r))) * Math.sqrt(n - 3);
  return { r, n, p: 2 * (1 - normalCdf(z)) };
}

/** Standard normal CDF (Abramowitz–Stegun 7.1.26). */
export function normalCdf(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
      Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/**
 * Exponential moving average over irregular daily points. The smoothing factor adapts to gaps,
 * so a week without weigh-ins does not get the same weight as a single day.
 */
export function ema(points: readonly Point[], halfLifeDays: number, dayNum: (d: string) => number): Point[] {
  const out: Point[] = [];
  let prev: { n: number; v: number } | null = null;
  for (const p of points) {
    const n = dayNum(p.date);
    if (!prev) prev = { n, v: p.value };
    else {
      const dt = Math.max(1, n - prev.n);
      const alpha = 1 - Math.exp((-Math.LN2 * dt) / halfLifeDays);
      prev = { n, v: prev.v + alpha * (p.value - prev.v) };
    }
    out.push({ date: p.date, value: prev.v });
  }
  return out;
}

/** Trailing rolling mean over a dense array (nulls are skipped). */
export function rollingMean(values: readonly (number | null)[], window: number, minPoints = 1): (number | null)[] {
  const out: (number | null)[] = [];
  let s = 0;
  let n = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v !== null) {
      s += v;
      n++;
    }
    if (i >= window) {
      const old = values[i - window];
      if (old !== null) {
        s -= old;
        n--;
      }
    }
    out.push(n >= minPoints ? s / n : null);
  }
  return out;
}

export function pctChange(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) return null;
  return (current - previous) / Math.abs(previous);
}

/** Circular mean/sd for clock times (minutes of day), robust around midnight. */
export function circularStats(minutes: readonly number[]): { mean: number; sd: number } | null {
  if (!minutes.length) return null;
  let s = 0;
  let c = 0;
  for (const m of minutes) {
    const a = (m / 1440) * 2 * Math.PI;
    s += Math.sin(a);
    c += Math.cos(a);
  }
  s /= minutes.length;
  c /= minutes.length;
  const meanAngle = Math.atan2(s, c);
  const R = Math.min(1, Math.sqrt(s * s + c * c));
  const sdAngle = Math.sqrt(-2 * Math.log(Math.max(R, 1e-9)));
  return { mean: (((meanAngle / (2 * Math.PI)) * 1440) % 1440 + 1440) % 1440, sd: (sdAngle / (2 * Math.PI)) * 1440 };
}
