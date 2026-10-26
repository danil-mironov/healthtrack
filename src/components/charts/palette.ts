// Chart color roles. Values are CSS variables so light/dark steps swap automatically.

export const C = {
  blue: 'var(--s-blue)',
  orange: 'var(--s-orange)',
  aqua: 'var(--s-aqua)',
  yellow: 'var(--s-yellow)',
  magenta: 'var(--s-magenta)',
  green: 'var(--s-green)',
  violet: 'var(--s-violet)',
  red: 'var(--s-red)',
  deemph: 'var(--deemph)',
  ink: 'var(--ink-2)',
  muted: 'var(--muted)',
  good: 'var(--good)',
  warning: 'var(--warning)',
  critical: 'var(--critical)',
} as const;

/** One accent per domain for single-series charts. */
export const DOMAIN = {
  activity: C.orange,
  heart: C.red,
  sleep: C.violet,
  body: C.green,
  nutrition: C.aqua,
  training: C.blue,
  journal: C.magenta,
} as const;

/** Sleep stages (stack order deep → core → REM → awake), validated as adjacent pairs in both modes. */
export const STAGE_COLORS = { deep: C.violet, core: C.aqua, rem: C.blue, awake: C.orange } as const;

/** Macronutrients: categorical slots 1–3 (validated all-pairs). */
export const MACRO_COLORS = { protein: C.blue, fat: C.orange, carbs: C.aqua } as const;

/** Activity rings, concentric (adjacent pairs validated). */
export const RING_COLORS = { move: C.orange, exercise: C.aqua, stand: C.blue } as const;

export const SEQ = ['var(--seq-1)', 'var(--seq-2)', 'var(--seq-3)', 'var(--seq-4)', 'var(--seq-5)', 'var(--seq-6)'];
