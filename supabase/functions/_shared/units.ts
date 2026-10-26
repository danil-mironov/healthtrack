// Unit normalisation for HealthKit export units, Health Auto Export units and user input.
// Every metric in the catalog has one canonical unit; values are converted on ingest.

type Family = 'energy' | 'mass' | 'length' | 'time' | 'speed' | 'volume' | 'glucose' | 'temperature';

// factor converts a value in the given unit into the family's base unit
const UNITS: Record<string, [Family, number]> = {
  // energy, base = kcal. NB: HealthKit "Cal" is a kilocalorie, "cal" is a small calorie.
  Cal: ['energy', 1],
  kcal: ['energy', 1],
  cal: ['energy', 0.001],
  kJ: ['energy', 1 / 4.184],
  kj: ['energy', 1 / 4.184],
  J: ['energy', 1 / 4184],
  // mass, base = kg
  kg: ['mass', 1],
  g: ['mass', 1e-3],
  mg: ['mass', 1e-6],
  mcg: ['mass', 1e-9],
  µg: ['mass', 1e-9],
  lb: ['mass', 0.45359237],
  lbs: ['mass', 0.45359237],
  oz: ['mass', 0.028349523125],
  st: ['mass', 6.35029318],
  // length, base = m
  km: ['length', 1000],
  m: ['length', 1],
  cm: ['length', 0.01],
  mm: ['length', 0.001],
  mi: ['length', 1609.344],
  ft: ['length', 0.3048],
  in: ['length', 0.0254],
  yd: ['length', 0.9144],
  // time, base = min
  s: ['time', 1 / 60],
  sec: ['time', 1 / 60],
  ms: ['time', 1 / 60000],
  min: ['time', 1],
  hr: ['time', 60],
  h: ['time', 60],
  d: ['time', 1440],
  // speed, base = km/h
  'km/hr': ['speed', 1],
  'km/h': ['speed', 1],
  kmph: ['speed', 1],
  'm/s': ['speed', 3.6],
  'mi/hr': ['speed', 1.609344],
  mph: ['speed', 1.609344],
  // volume, base = mL
  mL: ['volume', 1],
  ml: ['volume', 1],
  L: ['volume', 1000],
  l: ['volume', 1000],
  fl_oz_us: ['volume', 29.5735295625],
  'fl oz': ['volume', 29.5735295625],
  cup_us: ['volume', 236.5882365],
  // blood glucose, base = mmol/L
  'mmol/L': ['glucose', 1],
  'mg/dL': ['glucose', 1 / 18.0156],
};

export function unitFamily(unit: string | undefined | null): Family | null {
  if (!unit) return null;
  if (unit in UNITS) return UNITS[unit][0];
  if (unit.startsWith('mmol<')) return 'glucose'; // HealthKit: "mmol<180.15588000005408>/L"
  if (/^deg[CF]$|^°[CF]$/.test(unit)) return 'temperature';
  return null;
}

/**
 * Converts `value` from unit `from` into unit `to`. Unknown or incompatible units are
 * passed through unchanged (counts, bpm, ms of HRV, dB, %, etc. need no conversion).
 */
export function convertUnit(value: number, from: string | undefined | null, to: string): number {
  if (!from || from === to) return value;
  // Temperature is affine
  const isF = from === 'degF' || from === '°F';
  const isC = from === 'degC' || from === '°C';
  if (isF || isC) {
    const toF = to === 'degF' || to === '°F';
    if (isF && !toF) return ((value - 32) * 5) / 9;
    if (isC && toF) return (value * 9) / 5 + 32;
    return value;
  }
  let src = UNITS[from];
  if (!src && from.startsWith('mmol<')) src = UNITS['mmol/L'];
  const dst = UNITS[to];
  if (!src || !dst || src[0] !== dst[0]) return value;
  return (value * src[1]) / dst[1];
}

/** Parses "10.2425 kcal/hr·kg" or "123 cm" style HealthKit metadata quantities. */
export function parseQuantity(s: string | undefined | null): { value: number; unit: string } | null {
  if (!s) return null;
  const m = /^\s*(-?[\d.]+(?:e[+-]?\d+)?)\s*(.*)$/i.exec(s);
  if (!m) return null;
  const value = Number(m[1]);
  return Number.isFinite(value) ? { value, unit: m[2].trim() } : null;
}

/** Lenient number parsing for user/Shortcuts input: "12 345", "7,5", "82.4 kg". */
export function parseLooseNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const cleaned = v.replace(/[\s  ]/g, '').replace(',', '.');
  const m = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/i.exec(cleaned);
  return m ? Number(m[0]) : null;
}
